import type { Harness } from "@novadeck/harness-core/harness"
import { header } from "@novadeck/harness-core/header"
import type { KeptFlags } from "@novadeck/harness-core/kept-flags"
import { cmdLaunch, posixLaunch } from "@novadeck/harness-core/launch-mark"

const programNames = ["agent", "cursor-agent"]

export const print: readonly string[] = ["-p", "--single"]

/** Subcommands that do not start an interactive agent session (`agent --help`). */
export const commands = [
  "plugin",
  "sessions",
  "memory",
  "usage",
  "export",
  "trace",
  "persist",
  "help",
  "generate-rule",
]

export const valued = [
  "-m",
  "--model",
  "-r",
  "--resume",
  "-c",
  "--continue",
  "-s",
  "--session-id",
  "--cwd",
  "--agent",
  "-p",
  "--single",
  "--prompt-file",
  "--system-prompt",
  "--system-prompt-file",
  "--append-system-prompt",
]

export const info = ["-h", "--help", "-V", "--version", "version"]

export const kept: KeptFlags = {
  valued: {
    "-m": "--model",
    "--model": "--model",
    "-s": "--session-id",
    "--session-id": "--session-id",
  },
  forgets: [],
  bare: {
    "-c": "--continue",
    "--continue": "--continue",
    "--fork-session": "--fork-session",
    "--always-approve": "--always-approve",
    "--no-plan": "--no-plan",
    "--no-subagents": "--no-subagents",
    "--append-system-prompt": "--append-system-prompt",
  },
  takesValue: valued,
  takesMany: [],
  print,
  sets: (flag) => (flag === "--model" || flag === "-m" ? "model" : undefined),
}

const findReal = `
novadeck_is_agent() {
  "$1" --version 2>/dev/null | head -n 1 | grep -Eiq 'grok[[:space:]]+[0-9]+[.][0-9]+[.][0-9]+'
}
novadeck_real=
novadeck_ifs=$IFS
IFS=:
set -f
for novadeck_dir in $PATH; do
  [ -n "$novadeck_dir" ] || continue
  for novadeck_name in ${programNames.join(" ")}; do
    novadeck_candidate=$novadeck_dir/$novadeck_name
    if [ -f "$novadeck_candidate" ] && [ -x "$novadeck_candidate" ] && ! [ "$novadeck_candidate" -ef "$0" ] &&
      ! head -c 256 "$novadeck_candidate" 2>/dev/null | grep -qi "novadeck shim for cursor" &&
      novadeck_is_agent "$novadeck_candidate"; then
      novadeck_real=$novadeck_candidate
      break 2
    fi
  done
done
if [ -z "$novadeck_real" ]; then
  for novadeck_candidate in "\${HOME:-}/.local/bin/agent" "\${HOME:-}/.local/bin/cursor-agent"; do
    if [ -f "$novadeck_candidate" ] && [ -x "$novadeck_candidate" ] && ! [ "$novadeck_candidate" -ef "$0" ] &&
      ! head -c 256 "$novadeck_candidate" 2>/dev/null | grep -qi "novadeck shim for cursor" &&
      novadeck_is_agent "$novadeck_candidate"; then
      novadeck_real=$novadeck_candidate
      break
    fi
  done
fi
set +f
IFS=$novadeck_ifs
if [ -z "$novadeck_real" ]; then
  echo "agent: command not found" >&2
  exit 127
fi
`

/** POSIX shim on PATH as `agent` or `cursor-agent`, the names Grok Build uses. */
export const posixShim = (): string => `#!/bin/sh
${header("#", "shim for cursor")}
# Runs Grok Build (agent) so Novadeck's hooks and MCP plugin can bind this terminal.
${findReal}
[ -n "\${NOVADECK_TERMINAL_ID:-}" ] || exec "$novadeck_real" "$@"
case " \${NOVADECK_SHIMS:-} " in *" cursor "*) ;; *) exec "$novadeck_real" "$@" ;; esac
case \${1:-} in
  ${commands.join(" | ")}) exec "$novadeck_real" "$@" ;;
esac
novadeck_value=
for novadeck_arg in "$@"; do
  if [ -n "$novadeck_value" ]; then
    novadeck_value=
    continue
  fi
  case $novadeck_arg in
    --) break ;;
    ${info.join(" | ")}) exec "$novadeck_real" "$@" ;;
    ${print.join(" | ")}) exec "$novadeck_real" "$@" ;;
    ${valued.join(" | ")}) novadeck_value=1 ;;
  esac
done
${posixLaunch("cursor")}
exec "$novadeck_real" "$@"
`

export const makeCmdShim = (): string => `@echo off
${header("rem", "shim for cursor")}
setlocal
set "novadeck_here=%~dp0"
set "novadeck_real="
for /f "delims=" %%i in ('where $PATH:agent 2^>nul') do call :consider "%%~fi"
if not defined novadeck_real for /f "delims=" %%i in ('where $PATH:cursor-agent 2^>nul') do call :consider "%%~fi"
if not defined novadeck_real (
  echo agent: command not found 1>&2
  exit /b 9009
)
if not defined NOVADECK_TERMINAL_ID goto plain
echo " %NOVADECK_SHIMS% " | findstr /c:" cursor " >nul || goto plain
for %%c in (${commands.join(" ")}) do if "%~1"=="%%c" goto plain
for %%h in (${[...info, ...print].join(" ")}) do if "%~1"=="%%h" goto plain
${cmdLaunch("cursor")}
"%novadeck_real%" %*
exit /b %ERRORLEVEL%
:plain
"%novadeck_real%" %*
exit /b %ERRORLEVEL%
:consider
if defined novadeck_real exit /b
if /i "%~dp1"=="%~dp0" exit /b
if /i "%~x1"==".cmd" findstr /b /i /c:"rem novadeck shim for cursor" "%~1" >nul && exit /b
if /i "%~x1"==".exe" set "novadeck_real=%~1"
if /i "%~x1"==".cmd" set "novadeck_real=%~1"
if /i "%~x1"==".bat" set "novadeck_real=%~1"
exit /b
`

/** Novadeck's Grok Build shims, only active in terminals while Cursor is connected. */
export const shims: NonNullable<Harness["shims"]> = (platform) => {
  const content = posixShim()
  const cmd = makeCmdShim()
  return platform !== "win32"
    ? [
        { path: "agent", content, mode: 0o700 },
        { path: "cursor-agent", content, mode: 0o700 },
      ]
    : [
        { path: "agent.cmd", content: cmd },
        { path: "cursor-agent.cmd", content: cmd },
      ]
}
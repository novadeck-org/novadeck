import type { Machine } from "@novadeck/harness-core/harness"
import { header } from "@novadeck/harness-core/header"
import { cmdLaunch, posixLaunch } from "@novadeck/harness-core/launch-mark"
import { cmdValue, shQuote } from "@novadeck/harness-core/shim-root"

import { takesMany, takesValue } from "./options.js"
import { rootsFile } from "./plugin.js"
import { titleSetting } from "./title.js"

// Interactive Codex runs its sessions, and their hooks, in a shared background server
// that knows nothing of the terminal it was started from. While Codex is connected,
// Novadeck's shells run it through this shim, which adds --no-daemon so the session and
// its hook run in the terminal. `codex agents` and --remote need the server, so they go
// unchanged, as does anything outside Novadeck's shells. It also names its terminal
// title's items, so the title tells Novadeck once its prompt shows (`title.ts`), and lets the
// session run Novadeck's own tools without asking (`approveNovadeck`), fresh at every start
// and resume. And once the folder where agents' worktrees live exists, it gives that folder to
// the session to write, as the setting Novadeck wrote for it (`rootsFile`, `rootsSetting`): its
// writable roots with the person's own, ahead of any command (`resume` and `exec` take it too).
// Not as --add-dir, which Codex 0.163.0 and later exit at under a read-only sandbox (its default
// in a folder not yet trusted). Where the person names a profile, which may set roots of its own
// that the setting would replace, it passes none (probed 2026-11-17, e2e/probes/codex-roots.e2e.ts).
// Codex writes what its commands print nowhere Novadeck can read while they run, so where the
// terminal names a folder to capture to (NOVADECK_CAPTURE), the shim has Codex give its commands
// Novadeck's capture (backend/runner/src/shell/capture.ts): on Linux and macOS through the
// environment their shell starts with (BASH_ENV, ZDOTDIR, with the person's own passed on), on
// Windows through Novadeck's PowerShell first on PATH, as Codex finds its shell there. As a
// session starts, with or without --no-daemon, it tells Novadeck so (`posixLaunch`, `cmdLaunch`).
// Where the person's Codex sets its commands' environment itself, the POSIX shim has it give them
// the terminal's name again (`posixTerminal`), which macOS ends what an agent left detached by.
// From Codex 0.178.0 a thread keeps its own permissions and folders, which a resume's or a fork's
// launch roots would replace or have refused, so for a `resume` or a `fork` the shim asks the real
// codex its version first, and gives such a Codex none (`keepsFrom`, `posixThreads`).

/**
 * What lets a session run Novadeck's own tools without asking, a word for `-c`: its plugin's
 * server approves its tools by default, for this launch alone, written to no file. The key is
 * dotted bare, as the app server's `config/batchWrite` takes it. Probed 2026-11-15 (0.167.0 and
 * 0.169.0, e2e/probes/tools-unasked.e2e.ts), with no setting approving them: a bare session
 * asked before `describe`; with this it ran unasked, with `--sandbox read-only` too; with the
 * key's plugin in TOML's quotes (`plugins."novadeck@novadeck"`) it still asked. It is one plain
 * word, as the title's is, so every shell passes it whole.
 */
export const approveNovadeck =
  "plugins.novadeck@novadeck.mcp_servers.novadeck.default_tools_approval_mode=approve"

/**
 * The word that ends what Novadeck's resume of a session gives as its own (`launch.resume` in
 * `index.ts`): the value of its `-c` that keeps the working-directory question away. What follows
 * it but the session, the last word, are the flags given back from the launch that a thread keeps
 * itself from 0.178.0 (`threadKeeps`). An agent's own flags can't hold it (`owned`).
 */
export const resumeMark = "tui.resume_cwd=session"

/**
 * The first minor release of Codex 0 whose threads keep their permissions and folders: a resume
 * that gives `--add-dir` with launch roots or permissions is refused ("Cannot confirm --add-dir in
 * the current workspace before resuming."), launch roots on a resume replace the thread's own, and
 * a fork with any (`-c sandbox_workspace_write…`, `--add-dir`) is refused ("Cannot verify custom
 * rules or additional directories when forking a saved thread."). Probed 2026-12-17 on 0.178.0
 * (e2e/probes/codex-fork-roots.e2e.ts), against 0.177.3, which forgets them on a bare resume.
 */
export const keepsFrom = 178

/**
 * What the POSIX shim does for a `resume` or a `fork` (`novadeck_thread`), once the real codex
 * says it is 0.178.0 or later (`keepsFrom`): it gives no roots of its own, which would replace
 * the thread's, or be refused at a fork; and on Novadeck's own resume (`resumeMark`) it leaves
 * out the words after that mark but the session, the flags a thread of such a Codex keeps.
 * A fork then has the roots its parent saved but those its launch gave with `-c`, the worktrees
 * folder and the person's own among them, which a fork of 0.178.0 doesn't carry (probed
 * 2026-12-17: a bare `codex fork` of a session launched with roots couldn't write them). An older
 * Codex, or one whose version can't be read, runs as before.
 */
const posixThreads = `
# From 0.178.0 a thread keeps its own permissions and folders, which a resume's or a fork's
# launch roots would replace, or have refused: such a Codex is given none.
novadeck_keeps=
if [ -n "$novadeck_thread" ]; then
  novadeck_version=$("$novadeck_real" --version 2>/dev/null | head -n 1)
  novadeck_version=\${novadeck_version##* }
  case \${novadeck_version#v} in
    0.*)
      novadeck_minor=\${novadeck_version#*0.}
      novadeck_minor=\${novadeck_minor%%[!0-9]*}
      [ -n "$novadeck_minor" ] && [ "$novadeck_minor" -ge ${keepsFrom} ] && novadeck_keeps=1
      ;;
    [1-9]*) novadeck_keeps=1 ;;
  esac
fi
if [ -n "$novadeck_keeps" ]; then
  novadeck_roots=
  # Novadeck's own resume: the flags it gave back after its mark, but the session, are the
  # thread's own now.
  if [ "$novadeck_thread" = resume ] && [ -n "$novadeck_mark" ]; then
    novadeck_count=$#
    novadeck_past=
    while [ "$novadeck_count" -gt 0 ]; do
      novadeck_arg=$1
      shift
      novadeck_count=$((novadeck_count - 1))
      if [ -z "$novadeck_past" ] || [ "$novadeck_count" -eq 0 ]; then
        set -- "$@" "$novadeck_arg"
      fi
      [ "$novadeck_arg" = ${resumeMark} ] && novadeck_past=1
    done
  fi
fi`

// Codex's options that take one value, and those that take a list, as its shims read them.
const takesOne = takesValue.filter((flag) => !takesMany.includes(flag))

/**
 * How the POSIX shim finds the subcommand (`novadeck_thread`): the first word that is neither an
 * option nor an option's value (`takesValue`; every word after one that `takesMany`, up to the
 * next option), as Codex reads its line: 0.178.0 took `codex -C resume` and `codex --add-dir fork`
 * for a fresh session, `codex -i x.png fork` for one with two images, and `codex -c model=o3
 * resume` for a resume (probed 2026-12-17, its `--help` after each). After `--` comes a prompt.
 */
const posixCommand = `
  [ -z "$novadeck_first" ] || continue
  case $novadeck_arg in
    --) novadeck_first=1 ;;
    ${takesOne.join(" | ")}) novadeck_value=one ;;
    ${takesMany.join(" | ")}) novadeck_value=many ;;
    -?*) novadeck_value= ;;
    *)
      if [ "$novadeck_value" = one ]; then
        novadeck_value=
      elif [ "$novadeck_value" != many ]; then
        novadeck_first=1
        case $novadeck_arg in resume | fork) novadeck_thread=$novadeck_arg ;; esac
      fi
      ;;
  esac`

/** The setting giving Codex's commands `name` as `value`, a word for `-c`. */
const commandsGet = (name: string, value: string): string =>
  `shell_environment_policy.set.${name}=${value}`

/**
 * What the POSIX shim adds ahead of Codex's own words where the terminal captures: its
 * commands' shell loads the capture, and the person's own BASH_ENV and ZDOTDIR after it. Where
 * the person's Codex config (theirs, or the project's) sets its commands' environment
 * (\`shell_environment_policy\`), which an \`include_only\` or their own BASH_ENV there would
 * fight with, it adds nothing, and their commands go uncaptured.
 * Each value stays a plain string: Codex reads a `-c` value as TOML only where it is TOML.
 */
const posixCapture = (capture: NonNullable<Machine["capture"]>): string => `
# Codex's commands capture what they print where this terminal names a folder for it, unless
# the person's Codex sets its commands' environment itself, which the capture would change.
if [ -n "\${NOVADECK_CAPTURE:-}" ] &&
  ! grep -qs shell_environment_policy "\${CODEX_HOME:-$HOME/.codex}/config.toml" .codex/config.toml; then
  set -- -c ${commandsGet("BASH_ENV", shQuote(capture.bashEnv))} \\
    -c ${commandsGet("ZDOTDIR", shQuote(capture.zdotdir))} \\
    -c "${commandsGet("NOVADECK_CAPTURE", "$NOVADECK_CAPTURE")}" \\
    -c "${commandsGet("NOVADECK_USER_BASH_ENV", "${BASH_ENV:-}")}" \\
    -c "${commandsGet("NOVADECK_USER_ZDOTDIR", "${ZDOTDIR:-}")}" "$@"
fi`

/**
 * What the POSIX shim adds ahead of Codex's own words where the person's Codex sets its
 * commands' environment (\`shell_environment_policy\`, in their config, the project's or a
 * \`-c\` of theirs): the terminal's name, which an \`inherit = "core"\` drops and macOS finds
 * what an agent left detached by (the terminal library's \`TaggedScopes\`). Probed with Codex
 * 0.171.0 (2026-11-23): with \`inherit = "core"\` a detached command no longer named its
 * terminal; with this it did. Codex's own default passes it on, so nothing is added then; an
 * \`include_only\` of theirs that leaves it out still does, as before.
 */
const posixTerminal = `
# Codex's commands name this terminal, also where the person's Codex sets their environment.
grep -qs shell_environment_policy "\${CODEX_HOME:-$HOME/.codex}/config.toml" .codex/config.toml &&
  novadeck_policy=1
[ -z "$novadeck_policy" ] ||
  set -- -c "${commandsGet("NOVADECK_TERMINAL_ID", '\\"$NOVADECK_TERMINAL_ID\\"')}" "$@"`

export const posixShim = (root?: string, capture?: Machine["capture"]): string => `#!/bin/sh
${header("#", "shim for codex")}
# Runs the real codex with --no-daemon, so its hooks can tell Novadeck which session runs
# in this terminal, with a title that tells Novadeck once its prompt shows, with Novadeck's
# own tools approved, and with access to the folder where agents' worktrees live.
novadeck_root=${root === undefined ? "" : shQuote(root)}
novadeck_real=
novadeck_ifs=$IFS
IFS=:
set -f
for novadeck_dir in $PATH; do
  [ -n "$novadeck_dir" ] || continue
  novadeck_candidate=$novadeck_dir/codex
  # Another Novadeck's shim, as from a runner started in a Novadeck terminal, would call
  # this one back: only the program itself counts.
  if [ -f "$novadeck_candidate" ] && [ -x "$novadeck_candidate" ] && ! [ "$novadeck_candidate" -ef "$0" ] &&
    ! head -c 256 "$novadeck_candidate" 2>/dev/null | grep -qi "novadeck shim for codex"; then
    novadeck_real=$novadeck_candidate
    break
  fi
done
set +f
IFS=$novadeck_ifs
if [ -z "$novadeck_real" ]; then
  echo "codex: command not found" >&2
  exit 127
fi
[ -n "\${NOVADECK_TERMINAL_ID:-}" ] || exec "$novadeck_real" "$@"
# Only while Codex is connected: Novadeck's shells name the harnesses whose shims apply.
case " \${NOVADECK_SHIMS:-} " in *" codex "*) ;; *) exec "$novadeck_real" "$@" ;; esac
novadeck_daemon=--no-daemon
novadeck_roots=
novadeck_policy=
novadeck_thread=
novadeck_mark=
novadeck_value=
novadeck_first=
novadeck_file=$(dirname "$0")/../plugins/codex/${rootsFile}
[ -n "$novadeck_root" ] && [ -d "$novadeck_root" ] && [ -f "$novadeck_file" ] &&
  novadeck_roots=$(cat "$novadeck_file")
for novadeck_arg in "$@"; do
  case $novadeck_arg in
    agents | --remote | --remote=*) exec "$novadeck_real" "$@" ;;
    # Its help and version flags start no session: it runs as it is, saying none starts.
    -h | --help | -V | --version) exec "$novadeck_real" "$@" ;;
    # Already without the shared server: only the title is added.
    --no-daemon) novadeck_daemon= ;;
    # A profile's own roots stand, which the setting would replace.
    -p* | --profile | --profile=*) novadeck_roots= ;;
    # The person's own setting of its commands' environment (\`posixTerminal\`).
    *shell_environment_policy*) novadeck_policy=1 ;;
    # Novadeck's own resume (\`posixThreads\`).
    ${resumeMark}) novadeck_mark=1 ;;
  esac
  # What continues a saved thread (\`posixThreads\`): its subcommand.${posixCommand}
done${posixThreads}${capture ? posixCapture(capture) : ""}${posixTerminal}
${posixLaunch("codex")}
exec "$novadeck_real" \${novadeck_daemon:+"$novadeck_daemon"} \${novadeck_roots:+-c} \${novadeck_roots:+"$novadeck_roots"} -c "${titleSetting}" -c ${approveNovadeck} "$@"
`

// `where` lists matches in PATH order, including this shim, and on npm installs an
// extensionless script that only other shells run; the first other runnable one wins.
// `$PATH:` keeps the search to PATH: a plain `where` looks in the current folder first,
// where a cloned repo's `codex.cmd` would be taken for the real one (as Antigravity's shim).
// Its words are walked as Claude Code's are, for the reasons there (`harnesses/claude/src/shim.ts`):
// `for %%a in (%*)` loses its closing bracket to an odd count of quotes, and ends the batch.
// Where Novadeck's PowerShell pass-through is installed, a session's Codex finds it first on
// PATH, and its commands capture through it; `agents` and --remote run as they would. A real
// codex that is itself a batch file, as npm's codex.cmd is, is called: started without `call`
// it would end this one, and with it the `setlocal` that holds PATH, before codex starts (seen
// on CI: Codex ran Microsoft's pwsh). `%%*` hands its words on only at call's second reading,
// after call has doubled the carets of the line, so they arrive as typed. A codex.exe runs as
// before, while this file still holds PATH.
// Novadeck's own resume trimmed for a Codex of 0.178.0 or later (`cmdThreads`) runs with its
// words as `novadeck_words` holds them, in place of `%*`, read at call's second reading as
// `%%*` is.
const launchLine = (
  args: string,
  pwshShimDir: string | undefined,
  label: string,
  trimmed = false,
): string => {
  const words = trimmed ? "%novadeck_words%" : "%*"
  const called = trimmed ? "%%novadeck_words%%" : "%%*"
  return pwshShimDir === undefined
    ? `"%novadeck_real%" ${args} ${words}`
    : `set "PATH=${pwshShimDir};%PATH%"
if /i "%novadeck_real:~-4%"==".exe" goto ${label}_exe
call "%novadeck_real%" ${args} ${called}
exit /b %ERRORLEVEL%
:${label}_exe
"%novadeck_real%" ${args} ${words}`
}

/** The launch, whole or as Novadeck's resume trimmed for its Codex (`cmdThreads`). */
const cmdLaunchLines = (args: string, pwshShimDir: string | undefined, label: string): string =>
  `${cmdLaunch("codex")}
if defined novadeck_words goto ${label}_trimmed
${launchLine(args, pwshShimDir, label)}
exit /b %ERRORLEVEL%
:${label}_trimmed
${launchLine(args, pwshShimDir, `${label}_trimmed`, true)}
exit /b %ERRORLEVEL%`

// The same as `posixThreads`, on Windows. Its version is read with the command in quotes of its
// own (`^"…^"`), which the `cmd /c` under `for /f` strips, leaving the program's quoted whole,
// a codex.exe's or a codex.cmd's: without them it would strip the program's first quote, and with
// `call` a `^` in its folder would come doubled. cmd splits a word at `=`, so Novadeck's mark
// arrives as `tui.resume_cwd` and `session`; the trim cuts the line as typed instead, read delayed
// so that no quote in it can expose a command separator: up to the mark, and its session, the last
// word. The cut's length is counted, as `:~0,-n` takes it, since a search can hold no `=`, and the
// flags after the mark do. The length's test reads each character through a variable, where a
// quote in an `if "…"` would end it. The words go back past `endlocal` as a `for /f` variable,
// read after cmd has found its quotes, redirections and separators, so none in them acts; set
// from `%novadeck_words%`, their own quotes would turn cmd's, and a `<` or `>` in a quoted word
// before the mark redirect. A line `for /f` reads no words of (one starting with `;`) runs whole.
const cmdThreads = `rem From 0.178.0 a thread keeps its own permissions and folders, which a resume's or
rem a fork's launch roots would replace, or have refused: such a Codex is given none.
if not defined novadeck_thread goto threads_done
set "novadeck_version="
for /f "tokens=2" %%v in ('^""%novadeck_real%" --version 2^>nul^"') do if not defined novadeck_version set "novadeck_version=%%v"
if not defined novadeck_version goto threads_done
set "novadeck_major=0"
set "novadeck_minor=0"
for /f "tokens=1,2 delims=.-v" %%a in ("%novadeck_version%") do set /a "novadeck_major=%%a, novadeck_minor=%%b" 2>nul
set "novadeck_keeps="
if %novadeck_major% GTR 0 set "novadeck_keeps=1"
if %novadeck_minor% GEQ ${keepsFrom} set "novadeck_keeps=1"
if not defined novadeck_keeps goto threads_done
set "novadeck_add="
rem Novadeck's own resume: the flags it gave back after its mark, but the session, are the
rem thread's own now.
if not "%novadeck_thread%"=="resume" goto threads_done
if not defined novadeck_mark goto threads_done
>nul set novadeck_line=""%*
setlocal enabledelayedexpansion
set "novadeck_tail=!novadeck_line:*tui.resume_cwd=!"
set "novadeck_session="
for %%w in (!novadeck_tail!) do set "novadeck_session=%%w"
set "novadeck_rest=!novadeck_tail!#"
set "novadeck_cut=0"
for %%n in (4096 2048 1024 512 256 128 64 32 16 8 4 2 1) do (
  set "novadeck_char=!novadeck_rest:~%%n,1!"
  if defined novadeck_char (
    set /a "novadeck_cut+=%%n"
    set "novadeck_rest=!novadeck_rest:~%%n!"
  )
)
set "novadeck_head=!novadeck_line:~2,-%novadeck_cut%!"
set "novadeck_words=!novadeck_head!=session !novadeck_session!"
for /f "delims=" %%l in ("!novadeck_words!") do endlocal & set "novadeck_words=%%l" & goto threads_line
endlocal
set "novadeck_words="
:threads_line
set "novadeck_line="
:threads_done`

// `posixCommand` on Windows, where cmd splits each word at `=`: an option written with its value
// joined on (`--cd=resume`) arrives as the option and its value, and a setting (`-c`, `--config`,
// `-ck=v`) not in quotes of its own as its key and its value, both read as the setting's. A
// setting's value with a second `=` not in quotes is read as one word short.
const cmdCommand = `rem What continues a saved thread (\`cmdThreads\`): its subcommand, the first word that is
rem neither an option nor an option's value.
if defined novadeck_first goto words_mark
if "%novadeck_arg%"=="--" (set "novadeck_first=1" & goto words_mark)
if not "%novadeck_arg%"=="-" if "%novadeck_arg:~0,1%"=="-" goto words_option
if "%novadeck_value%"=="config" goto words_config
if "%novadeck_value%"=="one" (set "novadeck_value=" & goto words_mark)
if "%novadeck_value%"=="many" goto words_mark
set "novadeck_first=1"
if "%novadeck_arg%"=="resume" set "novadeck_thread=resume"
if "%novadeck_arg%"=="fork" set "novadeck_thread=fork"
goto words_mark
:words_option
set "novadeck_value="
for %%o in (${takesOne.join(" ")}) do if "%novadeck_arg%"=="%%o" set "novadeck_value=one"
for %%o in (${takesMany.join(" ")}) do if "%novadeck_arg%"=="%%o" set "novadeck_value=many"
for %%o in (-c --config) do if "%novadeck_arg%"=="%%o" set "novadeck_value=config"
if "%novadeck_arg:~0,2%"=="-c" if not "%novadeck_arg%"=="-c" goto words_config
goto words_mark
:words_config
rem A setting's key: one with no = in it had its value split off, the next word.
set "novadeck_value=one"
for /f "delims==" %%k in ("%novadeck_arg%") do if not "%%k"=="%novadeck_arg%" set "novadeck_value="
goto words_mark`

export const cmdShim = (root?: string, pwshShimDir?: string): string => {
  return `@echo off
${header("rem", "shim for codex")}
rem Runs the real codex with --no-daemon, so its hooks can tell Novadeck which session
rem runs in this terminal, with a title that tells Novadeck once its prompt shows, with
rem Novadeck's own tools approved, and with access to the folder where agents' worktrees live.
setlocal
set "novadeck_real="
for /f "delims=" %%i in ('where $PATH:codex 2^>nul') do call :consider "%%~fi"
if not defined novadeck_real (
  echo codex: command not found 1>&2
  exit /b 9009
)
if not defined NOVADECK_TERMINAL_ID goto plain
rem Only while Codex is connected: Novadeck's shells name the harnesses whose shims apply.
echo " %NOVADECK_SHIMS% " | findstr /c:" codex " >nul || goto plain
set "novadeck_add="
set "novadeck_roots="
set "novadeck_titled="
set "novadeck_thread="
set "novadeck_mark="
set "novadeck_words="
set "novadeck_value="
set "novadeck_first="
${
  root === undefined
    ? ""
    : `set "novadeck_root=${cmdValue(root)}"
set "novadeck_file=%~dp0..\\plugins\\codex\\${rootsFile}"
rem The test with a trailing backslash is one only a directory passes. The setting holds no
rem double quote (\`rootsSetting\`), so it goes whole in one.
if exist "%novadeck_root%\\" if exist "%novadeck_file%" set /p novadeck_roots=<"%novadeck_file%"
if defined novadeck_roots set novadeck_add=-c "%novadeck_roots%"
`
}rem A word that needs the shared server leaves codex alone.
:words
set novadeck_arg=""%1
if "%novadeck_arg:"=#%"=="##" goto session
set "novadeck_arg=%novadeck_arg:"=%"
shift
if /i "%novadeck_arg%"=="agents" goto plain
if /i "%novadeck_arg%"=="--remote" goto plain
for %%h in (-h --help -V --version) do if "%novadeck_arg%"=="%%h" goto plain
rem A profile's own roots stand, which the setting would replace, wherever it is named.
if "%novadeck_arg:~0,2%"=="-p" set "novadeck_add="
if /i "%novadeck_arg%"=="--profile" set "novadeck_add="
if /i "%novadeck_arg%"=="--no-daemon" set "novadeck_titled=1"
${cmdCommand}
:words_mark
rem Novadeck's own resume (\`cmdThreads\`), its mark split at =.
if "%novadeck_arg%"=="tui.resume_cwd" set "novadeck_mark=1"
goto words
:session
set "novadeck_arg="
${cmdThreads}
if defined novadeck_titled goto titled
${cmdLaunchLines(`--no-daemon %novadeck_add% -c "${titleSetting}" -c ${approveNovadeck}`, pwshShimDir, "session")}
rem Already without the shared server: only the title is added.
:titled
${cmdLaunchLines(`%novadeck_add% -c "${titleSetting}" -c ${approveNovadeck}`, pwshShimDir, "titled")}
:plain
"%novadeck_real%" %*
exit /b %ERRORLEVEL%
:consider
if defined novadeck_real exit /b
if /i "%~dp1"=="%~dp0" exit /b
rem Another Novadeck's shim would call this one back: only the program itself counts.
if /i "%~x1"==".cmd" findstr /b /i /c:"rem novadeck shim for codex" "%~1" >nul && exit /b
if /i "%~x1"==".exe" set "novadeck_real=%~1"
if /i "%~x1"==".cmd" set "novadeck_real=%~1"
if /i "%~x1"==".bat" set "novadeck_real=%~1"
exit /b
`
}

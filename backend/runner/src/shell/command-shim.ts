// `novadeck` on the PATH of Novadeck's terminals: the commands the runner answers go to it
// through the relay; anything else is the `novadeck` found later on PATH, as on Linux the app's
// own command, which opens it. It names its own runner's data folder, so in a second Novadeck's
// terminals it reaches that one.
import { header } from "@novadeck/harness-core/header"

import { runnerCommands } from "../command-line/commands.js"

const marked = "novadeck shim for novadeck"

// A path in single quotes, for sh.
const quoted = (path: string): string => `'${path.replaceAll("'", `'\\''`)}'`

const posix = (relay: string, data: string): string => `#!/bin/sh
${header("#", "shim for novadeck")}
# The running Novadeck's commands; anything else is the next novadeck on PATH.
case "\${1-}" in
  ${runnerCommands.join("|")}) exec ${quoted(relay)} command ${quoted(data)} "$@" ;;
esac
IFS=:
set -f
for novadeck_dir in $PATH; do
  [ -n "$novadeck_dir" ] || continue
  novadeck_candidate=$novadeck_dir/novadeck
  if [ -f "$novadeck_candidate" ] && [ -x "$novadeck_candidate" ] && ! [ "$novadeck_candidate" -ef "$0" ] &&
    ! head -c 256 "$novadeck_candidate" 2>/dev/null | grep -aqi "${marked}"; then
    exec "$novadeck_candidate" "$@"
  fi
done
[ $# -gt 0 ] || set -- help
exec ${quoted(relay)} command ${quoted(data)} "$@"
`

// Windows' app puts no novadeck on PATH, so there's no other to look for. The paths are from its own
// folder, in the shell folder in the data folder: cmd reads a batch file in the console's code
// page, where a person's name with other letters in it would be garbled.
const cmd = `@echo off
${header("rem", "shim for novadeck")}
setlocal
if "%~1"=="" goto help
"%~dp0..\\novadeck-relay.exe" command "%~dp0..\\.." %*
exit /b %ERRORLEVEL%
:help
"%~dp0..\\novadeck-relay.exe" command "%~dp0..\\.." help
exit /b %ERRORLEVEL%
`

/** `novadeck`'s file for `platform`, which starts `relay` against the runner on `data`. */
export const commandShim = (
  platform: NodeJS.Platform,
  { relay, data }: { readonly relay: string; readonly data: string },
): { readonly path: string; readonly content: string } =>
  platform === "win32"
    ? { path: "novadeck.cmd", content: cmd }
    : { path: "novadeck", content: posix(relay, data) }

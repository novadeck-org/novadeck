import { accessSync, constants, lstatSync, readFileSync, statSync } from "node:fs"
import { posix } from "node:path"

import type { TerminalShell, TerminalShells } from "@novadeck/protocol"
import { shellName } from "@novadeck/terminal/shell"

import { findProgram } from "../programs.js"

/** A shell the person may pick for new terminals, by its id: every one but the system's. */
export type PickedShell = Exclude<TerminalShell, "system">

/**
 * The shells Preferences offers on `platform`, in its order: only those Novadeck's shell
 * integration starts commands in (`startsCommands`), so agents start and resume in each.
 */
export const shellsOn = (platform: NodeJS.Platform): readonly PickedShell[] =>
  platform === "win32" ? ["cmd", "powershell", "pwsh"] : ["bash", "zsh", "fish", "pwsh"]

/**
 * The system shell, which new terminals start in until the person picks another: `$SHELL` on
 * Linux and macOS, `%COMSPEC%` (cmd) on Windows.
 */
export const systemShell = (
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string =>
  platform === "win32" ? (env.COMSPEC ?? env.ComSpec ?? "cmd.exe") : (env.SHELL ?? "/bin/sh")

export type ShellSearch = {
  /** The environment whose PATH is searched. */
  readonly env: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform | undefined
  /** What /etc/shells holds; read from there when omitted, and nothing where it can't be. */
  readonly shellsFile?: string | undefined
}

// Whether `path` is a file this process may run (on Windows, any file).
const runnable = (path: string, platform: NodeJS.Platform): boolean => {
  try {
    if (!statSync(path).isFile()) return false
    if (platform !== "win32") accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

// The absolute paths /etc/shells lists, as `text` holds them, comments and blank lines left out.
const listedShells = (text: string | undefined): readonly string[] => {
  let read = text
  if (read === undefined)
    try {
      read = readFileSync("/etc/shells", "utf8")
    } catch {
      return []
    }
  return read
    .split("\n")
    .map((line) => line.replace(/#.*/, "").trim())
    .filter((line) => posix.isAbsolute(line))
}

// A variable of a Windows environment by name, whatever its case.
const variable = (env: NodeJS.ProcessEnv, name: string): string | undefined =>
  Object.entries(env).find(([key]) => key.toUpperCase() === name)?.[1]

// A program the Microsoft Store installed, by the alias it puts in WindowsApps: a link only
// Windows starts, which reads as no file, so it counts where it's there at all.
const storeAlias = (env: NodeJS.ProcessEnv, name: string): string | undefined => {
  const local = variable(env, "LOCALAPPDATA")
  if (local === undefined) return undefined
  const path = `${local}\\Microsoft\\WindowsApps\\${name}`
  try {
    lstatSync(path)
    return path
  } catch {
    return undefined
  }
}

/**
 * Where the shell `id` is installed, as an absolute path; undefined where it isn't. On Linux and
 * macOS it is the first of its name on PATH, else one /etc/shells lists, as a Homebrew fish an
 * app's PATH may lack. On Windows cmd and Windows PowerShell are the ones in System32 (not
 * `%COMSPEC%`, which may name another program), and PowerShell 7 the first on PATH, else where
 * its installer puts it, else the Microsoft Store's alias for it.
 */
export const findShell = (
  id: PickedShell,
  { env, platform = process.platform, shellsFile }: ShellSearch,
): string | undefined => {
  // Only the shells offered on this system: cmd on Linux would start whatever goes by its name.
  if (!shellsOn(platform).includes(id)) return undefined
  const at = (path: string): string | undefined => (runnable(path, platform) ? path : undefined)
  if (platform !== "win32")
    return (
      findProgram(id, { env, platform }) ??
      listedShells(shellsFile).find(
        (path) => posix.basename(path) === id && runnable(path, platform),
      )
    )
  const root = variable(env, "SYSTEMROOT") ?? "C:\\Windows"
  switch (id) {
    case "cmd":
      return at(`${root}\\System32\\cmd.exe`)
    case "powershell":
      return (
        at(`${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`) ??
        findProgram("powershell", { env, platform, extensions: [".exe"] })
      )
    case "pwsh":
      return (
        findProgram("pwsh", { env, platform, extensions: [".exe"] }) ??
        at(`${variable(env, "PROGRAMFILES") ?? "C:\\Program Files"}\\PowerShell\\7\\pwsh.exe`) ??
        storeAlias(env, "pwsh.exe")
      )
    default:
      return undefined
  }
}

/**
 * What Preferences offers for new terminals' shell where the runner runs: the system shell's
 * name (`system`, the program a new terminal starts while nothing else is picked) and the
 * shells installed beside it.
 */
export const terminalShells = (system: string, search: ShellSearch): TerminalShells => ({
  system: shellName(system).slice(0, 64) || "sh",
  offered: shellsOn(search.platform ?? process.platform).filter(
    (id) => findShell(id, search) !== undefined,
  ),
})

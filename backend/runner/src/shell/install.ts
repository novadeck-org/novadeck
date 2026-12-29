import { execFile, spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, dirname, join } from "node:path"
import { promisify } from "node:util"

import { theirRoots } from "@novadeck/harness-codex/roots"
import { cmdShimName, pwshShimName, relayPath } from "@novadeck/relay"

import { logs } from "../log.js"
import { setAgyPreToolUse } from "../shipping/hooks.js"
import { withoutInherited } from "./inherited.js"
import { mcpStart, shellFiles, shellPaths, staleShellFiles, type ShellPaths } from "./scripts.js"

const log = logs.for("shell")

/** The person's Codex config, in its home (`CODEX_HOME`, else `~/.codex`). */
export const codexConfig = (env: NodeJS.ProcessEnv = process.env): string =>
  join(env.CODEX_HOME || join(homedir(), ".codex"), "config.toml")

/**
 * The shell files as written, with the launchers as Novadeck's shells name them: the
 * hook's in NOVADECK_HOOK, on Windows by its short name, which holds no spaces or
 * brackets, so cmd runs it unquoted; and on Linux and macOS the MCP server's in
 * NOVADECK_MCP, which agents' plugins start in its place (see `mcpStart`), only once the
 * relay it starts is installed. Windows' plugins start the relay itself, without a shell
 * to read the variable, so it is unset.
 */
export type InstalledShell = ShellPaths & {
  readonly launcher: string
  readonly mcpLauncher: string | undefined
  /**
   * Where cmd prints and Novadeck's cmd.exe pass-through is installed, byte for byte what this
   * Novadeck ships: its folder by a path cmd reads unquoted, which Antigravity's shim puts
   * first on PATH in Novadeck's terminals, so their hooks' answers are read. Absent elsewhere.
   */
  readonly cmdShimDir?: string
  /**
   * On Windows, where Novadeck's PowerShell pass-through is installed, byte for byte what this
   * Novadeck ships: its folder by a path cmd reads unquoted, which Codex's shim puts first on
   * PATH in Novadeck's terminals, so its commands' output is captured. Absent elsewhere.
   */
  readonly pwshShimDir?: string
}

export type InstallOptions = {
  /** The relay to copy in for the launchers; the one `@novadeck/relay` built by default. */
  readonly relay?: string
  /**
   * The cmd.exe pass-through to install (Windows only); the one beside the relay by default.
   */
  readonly cmdShim?: string
  /**
   * The PowerShell pass-through to install (Windows only); the one beside the relay by default.
   */
  readonly pwshShim?: string
  /**
   * Whether to install it: on Windows only while Codex, whose commands capture through it, is
   * connected. Off, one installed before is taken away. A program named `pwsh.exe` that isn't
   * Microsoft's is one a machine's security software may question, so none sits there unused.
   * `kept` leaves it as an earlier writing left it, for a start that can't yet tell whether
   * Codex is connected: writing Codex's shim without it, then again with it moments later,
   * would rename it under a terminal starting Codex just then.
   */
  readonly pwsh?: boolean | "kept"
  /**
   * Whether this is the runner's first writing, before any of its shells start: only then
   * does it empty the allow rules launches before took (`ShellPaths.allow`). A later writing,
   * as when Codex connects, leaves them, as sessions running then may read theirs again.
   */
  readonly fresh?: boolean
  /** For tests: how to tell whether cmd prints (the machine's own check by default). */
  readonly prints?: typeof cmdPrints
  /** Where agents' worktrees live, for the shims to pass on (`~/.novadeck/worktrees` by default). */
  readonly worktrees?: string
  /** Whether the Experimental shipping gate is on, which Claude's and Codex's plugin files carry. */
  readonly gate?: boolean
  /** The person's Codex config, whose own writable roots go with the worktrees' (`codexConfig()`). */
  readonly codexConfig?: string
  /** For tests: the platform to write the files for, and how a path is shortened. */
  readonly platform?: NodeJS.Platform
  readonly short?: (path: string) => Promise<string>
}

/**
 * Writes the shell integration, hook, relay and agent plugins into Novadeck's own
 * directory, each only when it changed, replacing it whole so a shell starting at that
 * moment reads the old or the new file.
 *
 * It is also how the shell files are rewritten on demand: it is safe to call again, and
 * changes only what differs.
 */
export const installShellFiles = async (
  directory: string,
  {
    relay = relayPath,
    cmdShim = join(dirname(relay), cmdShimName),
    pwshShim = join(dirname(relay), pwshShimName),
    pwsh = false,
    fresh = false,
    prints: printing = cmdPrints,
    worktrees,
    gate = false,
    codexConfig: codexConfigPath = codexConfig(),
    platform = process.platform,
    short = shortName,
  }: InstallOptions = {},
): Promise<InstalledShell> => {
  const paths = shellPaths(directory, platform)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  // Without its relay an agent's hooks and MCP server can't start; shells still work, and
  // their agents' MCP server is the connecting build's, as NOVADECK_MCP is left unset.
  const relayed = await installRelay(relay, paths.relay).then(
    () => true,
    (error: unknown) => {
      log.error("relay.unavailable", "Novadeck's relay is unavailable", { err: error })
      return false
    },
  )
  await Promise.all(staleShellFiles(directory).map((stale) => rm(stale, { force: true })))
  // An agent that runs its hooks in cmd reads nothing they answer after cmd's own output.
  const prints = platform === "win32" ? await printing() : undefined
  // Where cmd prints, Antigravity's hooks run through Novadeck's own cmd.exe, which starts the
  // real one with /d for them and so skips the AutoRun: once that is installed and is the
  // shipped one, with a path to put on PATH. Without it, as before.
  const cmdShimDir = prints !== undefined ? await installCmdShim(cmdShim, paths, short) : undefined
  const covered = cmdShimDir !== undefined
  // There Antigravity's plugin, which is global, registers no PreToolUse hook, which the shipping
  // gate needs, so its shim adds the folder holding that hook to sessions in Novadeck's terminals,
  // where its answer is read through the pass-through.
  const hooksFolder = covered ? await agyHooksFolder(paths.agyHooks, short) : undefined
  const hooked = hooksFolder !== undefined
  if (!hooked) await rm(paths.agyHooks, { recursive: true, force: true }).catch(() => {})
  setAgyPreToolUse(prints === undefined || hooked)
  // On Windows Codex's commands capture through Novadeck's PowerShell, while Codex is connected,
  // once it is installed and is the shipped one. Without it, they run as before, uncaptured.
  const pwshWanted = pwsh === "kept" ? existsSync(join(paths.pwshDir, "pwsh.exe")) : pwsh
  const pwshShimDir =
    platform === "win32" && pwshWanted ? await installPwshShim(pwshShim, paths, short) : undefined
  if (pwshShimDir === undefined)
    await rm(paths.pwshDir, { recursive: true, force: true }).catch(() => {})
  if (prints === "prints")
    log.warn(
      "shell.cmd-prints",
      `Novadeck: cmd prints something of its own before every command, as an AutoRun (HKLM or HKCU\\Software\\Microsoft\\Command Processor\\AutoRun) that doesn't send its output to nul does. Antigravity can read none of its hooks' answers then outside Novadeck's terminals, so Novadeck's plugin for it (which is global) registers no PreToolUse hook, and is installed again where it is connected; outside Novadeck's terminals its own policy asks before each tool.${
        hooked
          ? " In Novadeck's terminals its hooks, PreToolUse included, run through Novadeck's own cmd.exe, which skips the AutoRun for them, so messaging and the shipping gate work there."
          : covered
            ? " In Novadeck's terminals its other hooks run through Novadeck's own cmd.exe, which skips the AutoRun for them, so messaging works there, but its PreToolUse hook couldn't be put in place, so the shipping gate doesn't cover it."
            : " Messaging with it won't work until that output goes, and the shipping gate doesn't cover it."
      }`,
    )
  if (prints === "slow")
    log.warn(
      "shell.cmd-slow",
      `Novadeck: cmd took more than 5 seconds to run a command, as a slow AutoRun (HKLM or HKCU\\Software\\Microsoft\\Command Processor\\AutoRun) may on a cold start, so whether it prints anything of its own isn't known. In case it does, which would let Antigravity's tools run unasked outside Novadeck's terminals, Novadeck's plugin for it registers no PreToolUse hook this time; Antigravity's own policy asks before each tool there.${
        hooked
          ? " In Novadeck's terminals its hooks, PreToolUse included, run through Novadeck's own cmd.exe, which skips the AutoRun, so the shipping gate covers it there."
          : covered
            ? " In Novadeck's terminals its other hooks run through Novadeck's own cmd.exe; the shipping gate doesn't cover it."
            : " The shipping gate doesn't cover it."
      } It looks again at the next start.`,
    )
  // Read, never written: Codex's shim passes its roots on with the worktrees' folder.
  const codexRoots = theirRoots(
    await readFile(codexConfigPath, "utf8").catch(() => ""),
    dirname(codexConfigPath),
  )
  // The launcher as the shells name it, which is only written below.
  const hook = join(await short(directory), basename(paths.hook))
  const files = shellFiles(
    paths,
    platform,
    { mcp: mcpStart(paths, platform), hook },
    {
      cmdPrints: prints !== undefined,
      codexRoots,
      ...(worktrees !== undefined && { worktreesRoot: worktrees }),
      // Only while on: with it off every file is written as it always was.
      ...(gate && { shippingGate: true }),
      ...(cmdShimDir !== undefined && { cmdShimDir }),
      ...(hooksFolder !== undefined && { hooksFolder }),
      ...(pwshShimDir !== undefined && { pwshShimDir }),
    },
  )
  // Antigravity's Windows shim a start left is gone once nothing needs it.
  if (!files.some((file) => file.path === join(paths.bin, "agy.cmd")))
    await rm(join(paths.bin, "agy.cmd"), { force: true })
  for (const file of files) {
    // eslint-disable-next-line no-await-in-loop -- A few small files, one after another.
    await mkdir(dirname(file.path), { recursive: true, mode: 0o700 })
    // eslint-disable-next-line no-await-in-loop -- Unchanged files are left alone.
    const current = await readFile(file.path, "utf8").catch(() => undefined)
    if (current === file.content) {
      // eslint-disable-next-line no-await-in-loop -- Keeps the launcher runnable.
      await chmod(file.path, file.mode).catch(() => {})
      continue
    }
    const temporary = `${file.path}.${process.pid}.tmp`
    // eslint-disable-next-line no-await-in-loop -- As above.
    await writeFile(temporary, file.content, { mode: file.mode })
    // eslint-disable-next-line no-await-in-loop -- As above; held a moment on Windows, tried again.
    await settled(() => rename(temporary, file.path))
  }
  // The allow rules launches of a runner before took (Antigravity's shim,
  // harnesses/agy/src/shim.ts), whose sessions ended with it.
  if (fresh) await rm(paths.allow, { recursive: true, force: true })
  // A resume command left by a runner that stopped before its shell took it is stale.
  await rm(paths.resume, { recursive: true, force: true })
  await mkdir(paths.resume, { recursive: true, mode: 0o700 })
  return {
    ...paths,
    launcher: await short(paths.hook),
    mcpLauncher: platform !== "win32" && relayed ? paths.mcp : undefined,
    ...(cmdShimDir !== undefined && { cmdShimDir }),
    ...(pwshShimDir !== undefined && { pwshShimDir }),
  }
}

/** Whether the file at `path` is byte for byte the `shipped` one. */
const sameFile = async (shipped: string, path: string): Promise<boolean> => {
  try {
    const [ours, theirs] = await Promise.all([readFile(shipped), readFile(path)])
    return ours.equals(theirs)
  } catch {
    return false
  }
}

/**
 * Installs the cmd.exe pass-through as `cmd.exe` in a folder of its own, as the relay is (an
 * upgrade replaces a copy a previous runner's Antigravity still runs: it is moved aside, so
 * the shim stays in use), and returns that folder by a path cmd reads unquoted when the
 * installed copy is the shipped one byte for byte; else undefined, and Antigravity's hooks
 * run as they did. The folder holds nothing else, so putting it first on PATH shadows no
 * other program.
 */
const installCmdShim = async (
  shipped: string,
  paths: ShellPaths,
  short: (path: string) => Promise<string>,
): Promise<string | undefined> => {
  try {
    await mkdir(paths.agyCmdDir, { recursive: true, mode: 0o700 })
    await installRelay(shipped, paths.agyCmd)
    if (!(await sameFile(shipped, paths.agyCmd))) {
      log.warn("shell.cmd-shim-differs", "Novadeck's cmd.exe pass-through is not the shipped one")
      return undefined
    }
    const folder = await short(paths.agyCmdDir)
    return /^[\w.:\\~-]+$/.test(folder) ? folder : undefined
  } catch (error) {
    log.warn("shell.cmd-shim-unavailable", "Novadeck's cmd.exe pass-through is unavailable", {
      err: error,
    })
    return undefined
  }
}

/**
 * Makes the folder that holds Antigravity's PreToolUse hook as a workspace's (`ShellPaths.agyHooks`,
 * whose file `shellFiles` writes), and returns it by a path cmd reads unquoted; else undefined, and
 * Antigravity goes without that hook, as before.
 */
const agyHooksFolder = async (
  folder: string,
  short: (path: string) => Promise<string>,
): Promise<string | undefined> => {
  try {
    await mkdir(folder, { recursive: true, mode: 0o700 })
    const named = await short(folder)
    return /^[\w.:\\~-]+$/.test(named) ? named : undefined
  } catch (error) {
    log.warn("shell.agy-hooks-unavailable", "Antigravity's hooks folder is unavailable", {
      err: error,
    })
    return undefined
  }
}

/**
 * Installs the PowerShell pass-through as `pwsh.exe` and `powershell.exe` in a folder of its
 * own, as the cmd.exe one is (`installCmdShim`): it stands in for the shell its file name says.
 * Returns that folder by a path cmd reads unquoted when both copies are the shipped one byte
 * for byte; else undefined, and Codex's commands run uncaptured. The folder holds nothing
 * else, so putting it first on PATH shadows no other program.
 */
const installPwshShim = async (
  shipped: string,
  paths: ShellPaths,
  short: (path: string) => Promise<string>,
): Promise<string | undefined> => {
  try {
    await mkdir(paths.pwshDir, { recursive: true, mode: 0o700 })
    const copies = ["pwsh.exe", "powershell.exe"].map((name) => join(paths.pwshDir, name))
    for (const copy of copies) {
      // eslint-disable-next-line no-await-in-loop -- Two copies, one after another.
      await installRelay(shipped, copy)
      // eslint-disable-next-line no-await-in-loop -- As above.
      if (!(await sameFile(shipped, copy))) {
        log.warn(
          "shell.pwsh-shim-differs",
          "Novadeck's PowerShell pass-through is not the shipped one",
        )
        return undefined
      }
    }
    const folder = await short(paths.pwshDir)
    return /^[\w.:\\~-]+$/.test(folder) ? folder : undefined
  } catch (error) {
    log.warn("shell.pwsh-shim-unavailable", "Novadeck's PowerShell pass-through is unavailable", {
      err: error,
    })
    return undefined
  }
}

/**
 * Copies the relay to `path` when it differs. Agents run the copy for as long as their
 * sessions last, so it is replaced, never written over: where it runs, the new copy is
 * renamed over it, which POSIX allows, and Windows once the running one is moved aside;
 * copies moved aside earlier go once nothing runs them.
 */
export const installRelay = async (
  relay: string,
  path: string,
  { platform = process.platform, files = relayFiles }: RelayInstall = {},
): Promise<void> => {
  const [binary, current] = await Promise.all([
    files.readFile(relay),
    files.readFile(path).catch(() => undefined),
  ])
  const folder = dirname(path)
  const aside = `${basename(path)}.old-`
  for (const name of await files.readdir(folder)) {
    if (!name.startsWith(aside)) continue
    // eslint-disable-next-line no-await-in-loop -- Rarely more than one; a running one stays.
    await files.rm(join(folder, name), { force: true }).catch(() => {})
  }
  if (current !== undefined && Buffer.from(current).equals(binary)) {
    await files.chmod(path, 0o700)
    return
  }
  const temporary = `${path}.${process.pid}.tmp`
  await files.writeFile(temporary, binary, { mode: 0o700 })
  const moved =
    platform === "win32" && current !== undefined && join(folder, `${aside}${Date.now()}`)
  if (moved) await files.rename(path, moved)
  try {
    await settled(() => files.rename(temporary, path))
  } catch (error) {
    // The running copy goes back, so agents keep a relay until the next start.
    if (moved) await files.rename(moved, path).catch(() => {})
    await files.rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

/** What installing the relay touches, for tests. */
type RelayFiles = {
  readFile(path: string): Promise<Uint8Array>
  readdir(path: string): Promise<string[]>
  rm(path: string, options: { force: true }): Promise<void>
  chmod(path: string, mode: number): Promise<void>
  writeFile(path: string, data: Uint8Array, options: { mode: number }): Promise<void>
  rename(from: string, to: string): Promise<void>
}

type RelayInstall = { readonly platform?: NodeJS.Platform; readonly files?: RelayFiles }

const relayFiles: RelayFiles = { readFile, readdir, rm, chmod, writeFile, rename }

// Windows refuses a rename for a moment while something, as a virus scanner, holds the
// file just written; a few tries a little apart see it through.
const settled = async (move: () => Promise<void>, tries = 5): Promise<void> => {
  try {
    await move()
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (tries <= 1 || !["EPERM", "EBUSY", "EACCES"].includes(code ?? "")) throw error
    await new Promise((resolve) => setTimeout(resolve, 100))
    await settled(move, tries - 1)
  }
}

/**
 * Whether cmd prints something of its own before a command, as it runs a hook: `rem`,
 * which prints nothing, run without `/d`, as an agent runs it, so the machine's and the
 * person's AutoRun runs first. "prints" where anything came out, whatever cmd exited with,
 * as an AutoRun that leaves an error level; "slow" where cmd ran past `timeoutMs`, which
 * may yet print; undefined where it printed nothing, or didn't start, and runs no hook
 * either. It answers once cmd's output closes, or by `timeoutMs` whatever cmd leaves
 * running: "slow" where a process the AutoRun started holds that output open, as what
 * cmd printed can't be known to have been read whole. It gets the runner's environment
 * without what
 * children never inherit, as the AutoRun is the person's own code. `program` and `args`
 * are for tests.
 */
export const cmdPrints = ({
  program = process.env.COMSPEC || "cmd.exe",
  args = ["/c", "rem"],
  timeoutMs = 5_000,
}: {
  readonly program?: string
  readonly args?: readonly string[]
  readonly timeoutMs?: number
} = {}): Promise<"prints" | "slow" | undefined> =>
  new Promise((resolve) => {
    let printed = false
    const child = spawn(program, args, {
      env: withoutInherited(process.env),
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    })
    const timer = setTimeout(() => {
      child.kill()
      resolve(printed ? "prints" : "slow")
    }, timeoutMs)
    const done = () => {
      clearTimeout(timer)
      resolve(printed ? "prints" : undefined)
    }
    child.stdout.on("data", () => {
      printed = true
    })
    // Not started: no hook runs either.
    child.on("error", () => {
      clearTimeout(timer)
      resolve(undefined)
    })
    child.on("close", done)
  })

// cmd's `for` gives a path's short name, as Windows keeps one on most volumes; a path
// that still needs quoting stays as it is.
const shortName = async (path: string): Promise<string> => {
  if (process.platform !== "win32" || /^[\w.:\\-]+$/.test(path)) return path
  try {
    // Verbatim, as Node would escape the inner quotes in a way cmd does not read.
    const { stdout } = await promisify(execFile)(
      process.env.COMSPEC || "cmd.exe",
      ["/d", "/s", "/c", `"for %A in ("${path}") do @echo %~sA"`],
      { windowsHide: true, windowsVerbatimArguments: true },
    )
    const short = stdout.trim()
    return /^[\w.:\\~-]+$/.test(short) ? short : path
  } catch {
    return path
  }
}

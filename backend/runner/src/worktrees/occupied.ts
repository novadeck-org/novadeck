import { execFile } from "node:child_process"
import { readdir, readFile, readlink, realpath } from "node:fs/promises"
import { resolve, sep } from "node:path"
import { promisify } from "node:util"

/** Who is in a worktree. */
export type Presence = {
  /**
   * `here`, where removing it would pull the folder from under someone (an agent working in it, a
   * terminal or a program whose folder it is); `last`, where nobody is, but it is among the last
   * places an agent worked, so it may go on there; undefined where nobody is.
   */
  readonly who: "here" | "last" | undefined
  /** When an agent that worked there lately last began or ended a turn, so a visit between two looks shows. */
  readonly at?: number
}

/** What a terminal says of where it is (`Terminals.whereabouts`). */
export type Place = {
  readonly terminalId: string
  /** The top of the checkout its agent works in now, or last did; its folder's without an agent. */
  readonly root: string | null
  readonly working: boolean
  /** Its own folder, and the one its agent's session wakes in. */
  readonly folders: readonly string[]
  /**
   * The folders of its agent's latest tool calls: `root` moves only once most of them are elsewhere,
   * so an agent that has just begun in a worktree shows here first.
   */
  readonly recent: readonly string[]
  /** When its agent last began or ended a turn. */
  readonly activeAt: number | null
  /** Whether a background shell its agent started still runs. */
  readonly shells: boolean
}

type Held = { readonly path: string; readonly terminalId: string | null }

/** Git's own short runs, the runner's reads of the worktree among them, hold no folder for long. */
const passing = (name: string): boolean => /^git(?:$|[-.])/i.test(name)

/** `lsof -F pcn` output: a process' `p`, `c` (its name), then `n` (its folder) per file. */
export const parseLsof = (output: string): string[] => {
  let name = ""
  return output.split("\n").flatMap((line) => {
    if (line.startsWith("c")) name = line.slice(1)
    return line.startsWith("n") && !passing(name) ? [unescaped(line.slice(1))] : []
  })
}

/** A name as lsof prints it where its locale can't show a character: each byte of it as `\xc5`. */
const unescaped = (name: string): string =>
  name.replace(/(?:\\x[0-9a-f]{2})+/g, (bytes) =>
    Buffer.from(bytes.replaceAll("\\x", ""), "hex").toString("utf8"),
  )

const procFolders = async (): Promise<string[]> => {
  const pids = (await readdir("/proc")).filter((name) => /^\d+$/.test(name))
  const found = await Promise.all(
    pids.map(async (pid) => {
      // Another user's process can't be read, and one may end meanwhile.
      const folder = await readlink(`/proc/${pid}/cwd`).catch(() => undefined)
      if (folder === undefined) return []
      const name = await readFile(`/proc/${pid}/comm`, "utf8").catch(() => "")
      return passing(name.trim()) ? [] : [folder]
    }),
  )
  return found.flat()
}

const lsofFolders = async (): Promise<string[]> => {
  const run = promisify(execFile)("lsof", ["-w", "-n", "-P", "-a", "-d", "cwd", "-F", "pcn"], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "en_US.UTF-8" },
    maxBuffer: 16 * 1024 * 1024,
    timeout: 20_000,
  })
  // It exits 1 where it couldn't read some process, and lists the rest.
  const output = await run.then(
    ({ stdout }) => stdout,
    (error: { stdout?: string; killed?: boolean }) =>
      error.killed === true ? "" : (error.stdout ?? ""),
  )
  if (output === "") throw new Error("lsof listed no process")
  return parseLsof(output)
}

/**
 * The folders the machine's programs run in; undefined on Windows, which has no way to ask. It
 * throws where the listing fails: nobody found is not nobody there.
 */
export const programFolders = async (
  platform: NodeJS.Platform = process.platform,
): Promise<readonly string[] | undefined> => {
  if (platform === "win32") return undefined
  return platform === "linux" ? procFolders() : lsofFolders()
}

/**
 * Who is in each worktree, as the terminals and the machine's programs stand now. `programs` is
 * undefined where the programs' folders can't be told: then a terminal of the worktree whose agent
 * left a background shell running may have left it there.
 */
export const occupancy = async (
  places: readonly Place[],
  programs: readonly string[] | undefined,
  platform: NodeJS.Platform = process.platform,
): Promise<(worktree: Held) => Presence> => {
  // macOS may spell one name two ways: with its accents joined to the letters, or apart.
  const plain = (path: string): string =>
    platform === "win32" ? resolve(path).toLowerCase() : resolve(path).normalize("NFC")
  // A terminal's folder may be spelled through a link; a worktree's is real.
  const real = async (path: string): Promise<string> =>
    plain(await realpath(path).catch(() => path))
  const folders = new Set([
    ...(programs ?? []).map(plain),
    ...(await Promise.all(places.flatMap((each) => each.folders).map(real))),
  ])
  const visits = await Promise.all(
    places.map(async (each) => ({
      ...each,
      recent: await Promise.all(
        [...(each.root === null ? [] : [each.root]), ...each.recent].map(real),
      ),
    })),
  )
  return ({ path, terminalId }) => {
    const top = plain(path)
    const inside = (folder: string): boolean => folder === top || folder.startsWith(top + sep)
    const mine = visits.filter(({ recent }) => recent.some(inside))
    const shells =
      programs === undefined &&
      (mine.some((each) => each.shells) ||
        places.some((each) => each.shells && each.terminalId === terminalId))
    const here = shells || mine.some(({ working }) => working) || [...folders].some(inside)
    return {
      who: here ? "here" : mine.length > 0 ? "last" : undefined,
      ...(mine.length > 0 && { at: Math.max(...mine.map(({ activeAt }) => activeAt ?? 0)) }),
    }
  }
}

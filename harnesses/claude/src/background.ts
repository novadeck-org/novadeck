import { readdir, readFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"

import type { ApartProcess, BackgroundSessions } from "@novadeck/harness-core/harness"

// Claude Code's background sessions, each a folder of its own under `<home>/jobs`, which every
// process it starts names in CLAUDE_JOB_DIR (documented). ← at a prompt moves the terminal's
// conversation into one, a new session whose id starts with the folder's name, and keeps the
// terminal's first process as the view that shows it. That process's file,
// `<home>/sessions/<pid>.json`, then names the folder as `parkedJobId` (probed 2.1.358). The
// file isn't documented, so what it says is a hint that may go: e2e/moved-session.e2e.ts fails
// once it does. It says where the conversation went, never what the view shows now.

type Parked = {
  readonly pid: number
  readonly sessionId: string
  readonly parkedJobId: string
  readonly procStart: string
}

/** A session file that names where its conversation went; undefined for any other. */
export const parseParked = (raw: string): Parked | undefined => {
  let value: Partial<Parked> | null
  try {
    value = JSON.parse(raw) as Partial<Parked> | null
  } catch {
    return undefined
  }
  const { pid, sessionId, parkedJobId, procStart } = value ?? {}
  return typeof pid === "number" &&
    typeof sessionId === "string" &&
    typeof parkedJobId === "string" &&
    typeof procStart === "string"
    ? { pid, sessionId, parkedJobId, procStart }
    : undefined
}

/** What the session file of a terminal's own process says of where its conversation went. */
const parkedOf = async (
  home: string,
  { pid, sessionId }: { readonly pid: string; readonly sessionId: string },
): Promise<Parked | undefined> => {
  if (!/^\d+$/.test(pid)) return undefined
  const said = parseParked(
    await readFile(join(home, "sessions", `${pid}.json`), "utf8").catch(() => ""),
  )
  return said?.sessionId === sessionId && String(said.pid) === pid ? said : undefined
}

const parked: BackgroundSessions["parked"] = async (
  job,
  session,
  next,
): Promise<ApartProcess | undefined> => {
  const jobs = dirname(job)
  const id = basename(job)
  // A run nested in the session has its folder too, but a session id of its own.
  if (basename(jobs) !== "jobs" || id === "" || !next.startsWith(id)) return undefined
  const said = await parkedOf(dirname(jobs), session)
  return said?.parkedJobId === id ? { pid: said.pid, start: said.procStart } : undefined
}

/** Claude Code's folder, from a transcript's path or a job's folder in it. */
const homeOf = (path: string): string | undefined => {
  for (let at = path; at !== dirname(at); at = dirname(at))
    if (["jobs", "projects"].includes(basename(at))) return dirname(at)
  return undefined
}

const moved: BackgroundSessions["moved"] = async (path, session) => {
  const home = homeOf(path)
  return home === undefined ? undefined : (await parkedOf(home, session))?.parkedJobId
}

/** The process of a session the service runs, by the job its own file names. */
export const parseRunning = (raw: string, id: string): ApartProcess | undefined => {
  let value: { pid?: unknown; jobId?: unknown; procStart?: unknown } | null
  try {
    value = JSON.parse(raw) as typeof value
  } catch {
    return undefined
  }
  const { pid, jobId, procStart } = value ?? {}
  return typeof pid === "number" && jobId === id && typeof procStart === "string"
    ? { pid, start: procStart }
    : undefined
}

// A plain `--resume` refuses a session the service runs, and says to attach to it; once it
// doesn't, an attach only says it has exited (probed 2.1.358).
const running: BackgroundSessions["running"] = async (job) => {
  const sessions = join(dirname(dirname(job)), "sessions")
  const names = await readdir(sessions).catch(() => [])
  const files = names.filter((name) => /^\d+\.json$/.test(name))
  const read = (name: string) => readFile(join(sessions, name), "utf8").catch(() => "")
  const all = await Promise.all(files.map(read))
  return all.map((raw) => parseRunning(raw, basename(job))).find(Boolean)
}

/** Claude Code's background sessions (see above). */
export const claudeBackground: BackgroundSessions = {
  parked,
  moved,
  running,
  attach: (job) => ["claude", "attach", basename(job)],
  showing: (stdout, terminalSequence) => {
    if (stdout.trim() === "") return JSON.stringify({ terminalSequence })
    try {
      return JSON.stringify({ ...(JSON.parse(stdout) as object), terminalSequence })
    } catch {
      return stdout
    }
  },
}

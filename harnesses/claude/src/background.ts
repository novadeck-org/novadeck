import { readFile } from "node:fs/promises"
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

const parked: BackgroundSessions["parked"] = async (
  job,
  session,
  next,
): Promise<ApartProcess | undefined> => {
  const jobs = dirname(job)
  const id = basename(job)
  // A run nested in the session has its folder too, but a session id of its own.
  if (basename(jobs) !== "jobs" || id === "" || !next.startsWith(id)) return undefined
  if (!/^\d+$/.test(session.pid)) return undefined
  const file = join(dirname(jobs), "sessions", `${session.pid}.json`)
  const said = parseParked(await readFile(file, "utf8").catch(() => ""))
  return said?.parkedJobId === id &&
    said.sessionId === session.sessionId &&
    String(said.pid) === session.pid
    ? { pid: said.pid, start: said.procStart }
    : undefined
}

/** Claude Code's background sessions (see above). */
export const claudeBackground: BackgroundSessions = {
  parked,
  stop: (job) => ["stop", basename(job)],
  showing: (stdout, terminalSequence) => {
    if (stdout.trim() === "") return JSON.stringify({ terminalSequence })
    try {
      return JSON.stringify({ ...(JSON.parse(stdout) as object), terminalSequence })
    } catch {
      return stdout
    }
  },
}

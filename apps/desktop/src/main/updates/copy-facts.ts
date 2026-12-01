import { randomUUID } from "node:crypto"
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"

/**
 * How long this copy has been in use, in the person's own calendar days: the launch's check
 * says it (`x-novadeck-age`), so the website can count whether new copies come back. `old` is
 * a copy that was in use before the app kept its first day, whose first day is unknowable.
 */
export type CopyAge = "0" | "1" | "2-7" | "8-30" | "31+" | "old"

/**
 * How far this copy got with agents, as the launch's check says it (`x-novadeck-setup`):
 * `none`, no agent Novadeck supports is installed on this computer; `found`, one or more is,
 * and Novadeck has never started one; `started`, an agent has run in one of its terminals,
 * ever, which never goes back.
 */
export type AgentSetup = "none" | "found" | "started"

/**
 * What the day's first launch check adds to the copy's facts. `sent` marks the day as told,
 * once the check reached novadeck.dev, so later launches that day add nothing.
 */
export type LaunchFacts = {
  readonly age: CopyAge
  /** Undefined where the runner never said what it found in time. */
  readonly setup: AgentSetup | undefined
  readonly sent: () => void
}

// A day as the app keeps it: the local calendar date, YYYY-MM-DD.
const dayPattern = /^(\d{4})-(\d{2})-(\d{2})$/u

/** The local calendar day `date` falls on, as YYYY-MM-DD. */
export const localDay = (date: Date): string =>
  [
    String(date.getFullYear()).padStart(4, "0"),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-")

// The day's number since the epoch, counted on calendar dates alone, so a daylight-saving
// change, whose day is 23 or 25 hours long, still counts as one day.
const dayNumber = (day: string): number | undefined => {
  const match = dayPattern.exec(day)
  if (!match) return undefined
  const [, year, month, date] = match.map(Number) as [number, number, number, number]
  const time = Date.UTC(year, month - 1, date)
  // A date that doesn't exist, as 2026-02-30, isn't a day the app wrote.
  return localDay(new Date(year, month - 1, date)) === day ? time / 86_400_000 : undefined
}

/**
 * The copy's age on `today` for a copy first run on `firstRun` (both local days), or `old`.
 * A first day after today, as after the clock moved back, counts as today.
 */
export const copyAge = (firstRun: string | "old", today: string): CopyAge => {
  if (firstRun === "old") return "old"
  const first = dayNumber(firstRun)
  const now = dayNumber(today)
  if (first === undefined || now === undefined) return "old"
  const days = now - first
  if (days <= 0) return "0"
  if (days === 1) return "1"
  if (days <= 7) return "2-7"
  if (days <= 30) return "8-30"
  return "31+"
}

/**
 * What the app keeps in its file: the copy's first day, whether an agent ever started, and the
 * last day a launch check told the copy's age and setup.
 */
export type CopyFacts = {
  readonly firstRun: string | "old" | undefined
  readonly agentStarted: boolean
  readonly lastSent: string | undefined
}

const unset: CopyFacts = { firstRun: undefined, agentStarted: false, lastSent: undefined }

// A day the app wrote, else undefined.
const dayOf = (value: unknown): string | undefined =>
  typeof value === "string" && dayNumber(value) !== undefined ? value : undefined

/**
 * The facts in a file's text. The file is the app's own, but a damaged or edited one must not
 * break launching, so each field that isn't a known value reads as unset on its own.
 */
export const copyFactsOf = (text: string): CopyFacts => {
  let kept: unknown
  try {
    kept = JSON.parse(text)
  } catch {
    return unset
  }
  if (typeof kept !== "object" || kept === null) return unset
  const { firstRun, agentStarted, lastSent } = kept as Record<string, unknown>
  return {
    firstRun: firstRun === "old" ? "old" : dayOf(firstRun),
    agentStarted: agentStarted === true,
    lastSent: dayOf(lastSent),
  }
}

/**
 * The copy's facts kept in `file`, a JSON file in the data folder, written as update.json is:
 * a temporary file beside it renamed over it, so a failed write leaves the file whole.
 *
 * `settleFirstRun` keeps the first day once: today's, or `old` where the data folder was
 * used before this launch (`ranBefore`), so a copy updated to this build never reads as new.
 * It runs before the runner makes its database, which is what `ranBefore` reads.
 */
export const keepCopyFacts = (file: string) => {
  const read = (): CopyFacts => {
    try {
      return copyFactsOf(readFileSync(file, "utf8"))
    } catch {
      return unset
    }
  }
  const change = (patch: Partial<CopyFacts>): void => {
    const temporary = `${file}.${randomUUID()}.tmp`
    try {
      writeFileSync(temporary, JSON.stringify({ ...read(), ...patch }))
      renameSync(temporary, file)
    } catch (error) {
      rmSync(temporary, { force: true })
      throw error
    }
  }
  return {
    read,
    /** Keeps the copy's first day, unless one is kept already; returns the one kept. */
    settleFirstRun: (ranBefore: boolean, today: string): string | "old" => {
      const kept = read().firstRun
      if (kept !== undefined) return kept
      const firstRun = ranBefore ? "old" : today
      change({ firstRun })
      return firstRun
    },
    /** Marks that an agent started, for good. */
    recordAgentStarted: (): void => {
      if (!read().agentStarted) change({ agentStarted: true })
    },
    /** Marks `day` as the last one a launch check told the copy's age and setup. */
    recordSent: (day: string): void => change({ lastSent: day }),
  }
}

/**
 * How long the launch's check waits for the runner to say whether agents are installed, past
 * the check's own start: the runner reads the person's login environment first, which may
 * take up to its own 10 s timeout, so a fresh copy's first check says `none` or `found` from
 * the real lookup rather than a guess.
 */
export const setupWaitMs = 20_000

/**
 * Follows what the runner tells of agents (`found`, `started`) for the launch's check: `setup`
 * resolves to `started` once one ever started, else to what the runner last found, waiting up
 * to `waitMs` for its first answer, and to undefined if none came by then. `started` is kept by
 * `record`, so it holds at every later launch.
 */
export const followSetup = ({
  started,
  record,
  waitMs = setupWaitMs,
}: {
  readonly started: boolean
  readonly record: () => void
  readonly waitMs?: number
}) => {
  let everStarted = started
  let found: boolean | undefined
  const waiting = new Set<() => void>()
  const wake = () => {
    for (const resolve of waiting) resolve()
    waiting.clear()
  }
  const current = (): AgentSetup | undefined =>
    everStarted ? "started" : found === undefined ? undefined : found ? "found" : "none"
  return {
    /** The runner found agents installed, or none. */
    found: (value: boolean): void => {
      found = value
      wake()
    },
    /** An agent ran in one of the runner's terminals. */
    started: (): void => {
      if (!everStarted) {
        everStarted = true
        record()
      }
      wake()
    },
    setup: async (): Promise<AgentSetup | undefined> => {
      const now = current()
      if (now !== undefined) return now
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          waiting.delete(done)
          resolve()
        }, waitMs)
        const done = () => {
          clearTimeout(timer)
          resolve()
        }
        waiting.add(done)
      })
      return current()
    },
  }
}

/**
 * What the launch's check adds, on the first of each local day only: each count on the website
 * is then one copy on one day, however often it is restarted. Undefined on a day already told.
 * The age is the one on the day the check runs, from `firstRun` as `settleFirstRun` kept it;
 * the setup waits for the runner as `followSetup` does. The day is marked once `sent` is
 * called, after the check reached novadeck.dev, so a check that fell back to GitHub leaves the
 * day for the next launch to tell.
 */
export const launchFactsOf =
  ({
    firstRun,
    kept,
    setup,
    now = () => new Date(),
    warn,
  }: {
    readonly firstRun: string | "old"
    readonly kept: Pick<ReturnType<typeof keepCopyFacts>, "read" | "recordSent">
    readonly setup: () => Promise<AgentSetup | undefined>
    readonly now?: () => Date
    readonly warn: (message: string, error: unknown) => void
  }) =>
  async (): Promise<LaunchFacts | undefined> => {
    if (kept.read().lastSent === localDay(now())) return undefined
    const found = await setup()
    // The day as the check goes out, which the wait may have crossed into.
    const today = localDay(now())
    if (kept.read().lastSent === today) return undefined
    return {
      age: copyAge(firstRun, today),
      setup: found,
      sent: () => {
        try {
          kept.recordSent(today)
        } catch (error) {
          warn("The day the launch check told was not kept.", error)
        }
      },
    }
  }

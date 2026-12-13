import type { TerminalStatus } from "../types"

// How long what an agent reports waits before the app shows it: a request (`!`, `?`), a turn's
// end (done or failed), its `done` report, a screen that holds it. Its harness reports most of
// them as its hooks fire, before its chat or screen shows what they are about, and some take
// themselves back within moments (a request Codex's auto-review decides). Held this long, the
// person reads the agent's own words first, and a report gone by then never shows.
export const statusHoldMs = 1000

// What a running agent's status reports that the app marks, each by a key that names it: a
// request waiting on the person, by its kind; a turn that completed or failed, by when; its done
// report; a screen that holds it. A count of requests is none: one more of a kind already shown
// changes no mark. Nor is an interrupted end, which marks nothing: the person stopped it.
const reportsOf = (status: TerminalStatus): readonly string[] => {
  if (status.state !== "running" || !status.agent) return []
  const { attention, lastTurn, reported, startup } = status.agent
  const marks = lastTurn?.outcome === "completed" || lastTurn?.outcome === "failed"
  return [
    ...(attention ? [`attention:${attention.kind}`] : []),
    ...(lastTurn && marks ? [`turn:${lastTurn.at}`] : []),
    ...(reported ? ["reported"] : []),
    ...(startup ? [`startup:${startup}`] : []),
  ]
}

// What `next` reports that `shown` doesn't, by key (see `reportsOf`): none when `next` reports
// nothing new; when it takes back a report `shown` makes, as a request the person answered,
// which shows at once with whatever came along; or when it leaves the agent's run, which shows
// at once, as an exit or a sleep does.
export const newReports = (shown: TerminalStatus, next: TerminalStatus): readonly string[] => {
  if (shown.state !== "running" || next.state !== "running") return []
  const known = reportsOf(shown)
  const reports = new Set(reportsOf(next))
  // A turn's end gives way to the next one's: no report taken back.
  if (known.some((key) => !key.startsWith("turn:") && !reports.has(key))) return []
  return [...reports].filter((key) => !known.includes(key))
}

// A status held back from the store: the latest the runner reported, and since when each of
// its new reports stood (on the app's clock).
export type HeldStatus = {
  readonly status: TerminalStatus
  readonly since: ReadonlyMap<string, number>
}

// The hold after `next` came, over the status shown: undefined when it reports nothing new, so
// it shows at once (and a report taken back before its time never shows); else `next`, each new
// report keeping when it first came.
export const holdStatus = (
  held: HeldStatus | undefined,
  shown: TerminalStatus,
  next: TerminalStatus,
  now: number,
): HeldStatus | undefined => {
  const news = newReports(shown, next)
  if (news.length === 0) return undefined
  return {
    status: next,
    since: new Map(news.map((key) => [key, held?.since.get(key) ?? now] as const)),
  }
}

// How long the hold has left: until its newest report has stood `statusHoldMs`.
export const holdLeft = ({ since }: HeldStatus, now: number): number =>
  Math.max(0, Math.max(...since.values()) + statusHoldMs - now)

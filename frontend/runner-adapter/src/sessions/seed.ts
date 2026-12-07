import { noTelemetry, setUsage, type Telemetry } from "@novadeck/core/agents/telemetry"
import type { SessionSeed, WorkspaceSeed } from "@novadeck/core/seed"
import { isShellProcess } from "@novadeck/core/terminals/process"
import type { TerminalMetadata, TerminalStatus } from "@novadeck/core/types"
import type {
  CompanionItem,
  CompanionWindow,
  Project,
  TerminalSummary,
  WorkspaceSession,
} from "@novadeck/protocol"

import { itemOf, windowOf } from "../companions/content"
import { defaultQuickExitMs, restartable, terminalActivity } from "../terminals/activity"
import { decodeSession } from "./state"
import { windowSession, withDeviceView } from "./views"

// What a session's terminals' companions hold: the items agents showed and the person
// attached, and the windows undocked from them.
export type ListedCompanions = {
  readonly items: readonly CompanionItem[]
  readonly windows: readonly CompanionWindow[]
}

// Everything the runner reported at startup, one entry per project. A session listed
// without companions has none.
export type RunnerListing = readonly {
  readonly project: Project
  readonly sessions: readonly {
    readonly session: WorkspaceSession
    readonly terminals: readonly TerminalSummary[]
    readonly companions?: ListedCompanions
  }[]
}[]

// A terminal the UI has just asked for, before the runner reports on it: named as asked,
// or with a placeholder until the runner gives it its session's next default title.
export const startingTerminal = (
  id: string,
  directory: string,
  title?: string,
): TerminalMetadata => ({
  id,
  name: title ?? newTerminalName,
  directory,
  command: "",
  process: "",
  state: "starting",
})

// What a new terminal shows until the runner names it.
export const newTerminalName = "New terminal"

// The program a fresh shell resumes in a terminal whose shell was lost or ended.
const restored = (summary: TerminalSummary): Pick<TerminalMetadata, "restoredProcess"> =>
  summary.lastProgram && !isShellProcess(summary.lastProgram)
    ? { restoredProcess: summary.lastProgram }
    : {}

// The status of a terminal the runner keeps asleep: no shell, its agent's session saved. Only
// one that is not already waking (a `create` for it is coming) sleeps.
export const sleeper = (summary: TerminalSummary): TerminalStatus | undefined =>
  !summary.started && summary.sleeping && summary.restingAgent
    ? {
        state: "sleeping",
        agent: summary.restingAgent,
        ...(summary.reported ? { reported: true as const } : {}),
        ...(summary.lastTurnFailed ? { failed: true as const } : {}),
        ...(summary.lastTurnAt !== null ? { endedAt: summary.lastTurnAt } : {}),
      }
    : undefined

// A terminal as the runner keeps it, or undefined once its shell exited cleanly, which
// closes it. One the runner has no shell for, as after it restarted, needs a fresh one.
// A shell that exited sooner than `quickExitMs` after starting failed to start.
export const runnerTerminal = (
  summary: TerminalSummary,
  quickExitMs = defaultQuickExitMs,
): TerminalMetadata | undefined => {
  const identity = {
    id: summary.id,
    name: summary.title,
    directory: summary.cwd,
    command: summary.command ?? "",
    handle: summary.handle,
    ...(summary.handleGivenAt ? { handleGivenAt: summary.handleGivenAt } : {}),
    ...(summary.ledBy ? { ledBy: summary.ledBy } : {}),
    ...(summary.openedBy ? { openedBy: summary.openedBy } : {}),
    ...(summary.agentRan ? { agentRan: true } : {}),
    ...(summary.restorable ? { restorable: true } : {}),
    ...(summary.busy ? { busy: true } : {}),
    ...(summary.nova ? { nova: true } : {}),
    titleSource: summary.titleSource,
  }
  if (!summary.started) {
    const asleep = sleeper(summary)
    return asleep
      ? { ...identity, ...restored(summary), process: "", ...asleep }
      : { ...identity, ...restored(summary), process: "", state: "starting" }
  }
  const { status, process, argv } = terminalActivity(summary, quickExitMs)
  if (status === "clean") return undefined
  return {
    ...identity,
    ...(restartable(status) ? restored(summary) : {}),
    process: process ?? "",
    ...(argv ? { argv } : {}),
    ...status,
  }
}

// A session's seed and when it was last visited; null if never.
type Visited = { readonly seed: SessionSeed; readonly visitedAt: number | null }

// The session's terminals, windows and items are the runner's, terminals in the order
// they were created; how the UI showed them, as it saved that, lays them out again. A
// shell that exited sooner than `quickExitMs` after starting failed to start.
const sessionSeed = (
  session: WorkspaceSession,
  summaries: readonly TerminalSummary[],
  quickExitMs: number,
  companions: ListedCompanions = { items: [], windows: [] },
): Visited => {
  // Where this device looks in it, where it kept that, over what the shared state says.
  const saved = withDeviceView(session.id, decodeSession(session.state))
  const terminals = summaries.flatMap((summary) => {
    const terminal = runnerTerminal(summary, quickExitMs)
    return terminal ? [terminal] : []
  })
  const listed = {
    id: session.id,
    name: session.name,
    terminals,
    items: companions.items.map(itemOf),
    // A window shows once its item is known; the adapter holds back the others.
    windows: companions.windows
      .filter((window) => companions.items.some((item) => item.id === window.itemId))
      .map(windowOf),
  }
  const { visitedAt } = session
  return {
    seed: { ...listed, visitedAt, ...(saved ? { restored: saved.state } : {}) },
    visitedAt,
  }
}

// Visit times are epoch milliseconds, so -1 sorts a session never visited last.
const later = (a: Visited | undefined, b: Visited | undefined): number =>
  (a?.visitedAt ?? -1) - (b?.visitedAt ?? -1)

// Terminals whose shells exited cleanly while the app was away: the seed leaves them
// out, and the adapter closes what the runner still keeps of them.
export const cleanlyExited = (listing: RunnerListing): readonly string[] =>
  listing.flatMap(({ sessions }) =>
    sessions.flatMap(({ terminals }) =>
      terminals.flatMap((terminal) =>
        terminalActivity(terminal).status === "clean" ? [terminal.id] : [],
      ),
    ),
  )

// The run each terminal is on, so a later report about an earlier run is ignored.
export const terminalRuns = (listing: RunnerListing): ReadonlyMap<string, number> =>
  new Map(
    listing.flatMap(({ sessions }) =>
      sessions.flatMap(({ terminals }) => terminals.map((terminal) => [terminal.id, terminal.run])),
    ),
  )

// Terminals the runner keeps without a shell, as after it restarted: they need a fresh one.
export const lostTerminals = (listing: RunnerListing): ReadonlySet<string> =>
  new Set(
    listing.flatMap(({ sessions }) =>
      sessions.flatMap(({ terminals }) =>
        terminals.flatMap((terminal) => (terminal.started ? [] : [terminal.id])),
      ),
    ),
  )

// What the agents in the listed terminals say of their tokens and quotas.
export const runnerTelemetry = (
  listing: RunnerListing,
  quickExitMs = defaultQuickExitMs,
): Telemetry =>
  listing.reduce(
    (all, { project, sessions }) =>
      sessions.reduce(
        (inProject, { session, terminals }) =>
          terminals.reduce((inSession, terminal) => {
            const { usage } = terminalActivity(terminal, quickExitMs)
            return usage
              ? setUsage(inSession, `${project.id}/${session.id}`, terminal.id, usage)
              : inSession
          }, inProject),
        all,
      ),
    noTelemetry,
  )

// The workspace as the runner left it: sessions in the order the person arranged them,
// and the project visited last opens.
export const runnerSeed = (
  listing: RunnerListing,
  quickExitMs = defaultQuickExitMs,
): WorkspaceSeed => {
  const ranked = listing.map(({ project, sessions }) => {
    const seeds = sessions.map(({ session, terminals, companions }) =>
      sessionSeed(session, terminals, quickExitMs, companions),
    )
    // The session visited last, which the project opens (workspaceFromSeed).
    const last = seeds.reduce<Visited | undefined>(
      (best, seed) => (later(seed, best) > 0 ? seed : best),
      undefined,
    )
    return { project, sessions: seeds, last }
  })
  const latest = ranked.reduce<(typeof ranked)[number] | undefined>(
    (best, item) => (best?.last && later(item.last, best.last) <= 0 ? best : item),
    undefined,
  )
  const projects = ranked.map(({ project, sessions }) => {
    // The session this window showed in the project, where it kept one: two windows on one
    // project each reopen their own. Else the session visited last opens.
    const own = windowSession(project.id)
    return {
      id: project.id,
      name: project.name,
      directory: project.cwd,
      pinned: project.pinned,
      sessions: sessions.map((session) => session.seed),
      ...(own !== undefined && sessions.some((session) => session.seed.id === own)
        ? { openSessionId: own }
        : {}),
    }
  })
  return latest?.last && latest.last.visitedAt !== null
    ? { projects, activeProjectId: latest.project.id }
    : { projects }
}

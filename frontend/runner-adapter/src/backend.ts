import { holdLeft, holdStatus, type HeldStatus } from "@novadeck/core/agents/status-hold"
import { createTelemetryStore, dropTerminal, setUsage } from "@novadeck/core/agents/telemetry"
import { entryKey, withSnoozes, type Inbox } from "@novadeck/core/inbox"
import type { OpenInFileManager } from "@novadeck/core/items"
import type {
  Backend,
  BackendAction,
  BackendConnectionState,
  BackendSink,
  Approval,
  AgentMode,
  TerminalKey,
  ThemeSource,
} from "@novadeck/core/port"
import type { NovaFetchState, TourRun } from "@novadeck/core/port"
import { sameArgv } from "@novadeck/core/roster"
import { projectFromSeed } from "@novadeck/core/seed"
import type { ServerUpdate } from "@novadeck/core/server-update"
import type { TerminalShell, TerminalShells } from "@novadeck/core/shells"
import { createStore, type Store } from "@novadeck/core/store"
import { handleText } from "@novadeck/core/terminals/handle"
import { createTerminalRegistry } from "@novadeck/core/terminals/registry"
import { sameTitleSource } from "@novadeck/core/terminals/title-source"
import type {
  AgentUsage,
  TerminalMetadata,
  TerminalStatus,
  TitleSource,
  Workspace,
  WorkspaceProject,
  WorkspaceSession,
} from "@novadeck/core/types"
import {
  busyShells,
  maxInboxHistoryLength,
  maxInboxOrder,
  maxInboxHistoryRows,
  maxInboxEntryIdLength,
  newer,
  type AgentName,
  type AgentIntegration,
  type ForgeIntegration,
  type Approval as RunnerApproval,
  type TerminalExit,
  type PageLook,
  type RunnerSettingsChange,
  type RunnerSettingsState,
  type TerminalRequest,
  type TerminalRequestAnswer,
  type TerminalSummary,
  type WorkAnswer,
  type WorkspaceSession as RunnerSession,
} from "@novadeck/protocol"
import {
  hasCode,
  type AttachedTerminal,
  type Runner,
  type TerminalWatchItem,
} from "@novadeck/runner-client"
import { createTerminalMount } from "@novadeck/terminal-views/mount"
import { createTerminalScreens } from "@novadeck/terminal/view"
import { readTolerantly } from "@novadeck/wire"
import type { WireStatus } from "@novadeck/wire/client"

import { createRunnerAccounts } from "./accounts"
import { createRunnerMurmur } from "./addons/murmur"
import { createRunnerVoice } from "./addons/voice"
import { createRunnerConversations } from "./agents/conversations"
import { runnerFeedback } from "./agents/feedback"
import { createRunnerInbox } from "./agents/inbox"
import { createRunnerMessages } from "./agents/messages"
import { takeBackCall } from "./agents/permits"
import { createRunnerWakes } from "./agents/wakes"
import { createRunnerCompanions } from "./companions/content"
import { createRunnerItems } from "./companions/items"
import { answerLook, type Looks } from "./companions/looks"
import { runnerComputer } from "./computer"
import { createRunnerFiles } from "./files"
import { createRunnerHistory } from "./history"
import { createRunnerMachineLinks } from "./machine-links"
import { runnerPreferences, type StampedPreferences } from "./person"
import { compositeBackend } from "./runners/composite"
import { recordOf } from "./runners/projection"
import { createRunnerServerUpdates } from "./server-updates"
import { listProject } from "./sessions/listing"
import { followProjects, type ProjectArrangement } from "./sessions/projects-feed"
import { createSessionSaves } from "./sessions/saves"
import {
  cleanlyExited,
  lostTerminals,
  runnerSeed,
  runnerTelemetry,
  runnerTerminal,
  sleeper,
  startingTerminal,
  terminalRuns,
  type RunnerListing,
} from "./sessions/seed"
import { createSessionSharing } from "./sessions/sharing"
import { consume, reportCaught } from "./streams"
import { runnerSwitches } from "./switches"
import {
  defaultQuickExitMs,
  exitStatus,
  restartable,
  sameStatus,
  terminalActivity,
} from "./terminals/activity"
import { createBootProgress } from "./terminals/boot-progress"
import { failedToCreate, launchFailure, lostStatus } from "./terminals/failures"
import { terminalsInSight } from "./terminals/in-sight"
import { terminalInUse } from "./terminals/in-use"
import { crashLoop, restartingTooOften, restartWindowMs } from "./terminals/restarts"
import { resumableProgram } from "./terminals/resumable"
import { screensOptions } from "./terminals/screens-options"
import { createRunnerWorks } from "./works"

/** Resolves after `ms` milliseconds. */
export const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

// The part of the runner client the adapter uses.
export type RunnerApi = Pick<
  Runner,
  | "watch"
  | "supports"
  | "projects"
  | "sessions"
  | "terminals"
  | "agents"
  | "messages"
  | "inbox"
  | "feedback"
  | "voice"
  | "murmur"
  | "settings"
  | "companions"
  | "history"
  | "works"
> &
  // Not every runner has them (an older one doesn't): none are offered without.
  Partial<
    Pick<
      Runner,
      "computer" | "forges" | "tour" | "preferences" | "machines" | "listener" | "tunnel" | "server"
    >
  >

// What a terminal says while another window controls it and this one waits its turn.
const openElsewhere: TerminalStatus = { state: "failed", message: "Open in another window" }

// How long settling a window's saves and creates waits at most.
const settleLimitMs = 3_000

// The tour as the runner readies it, each call held as work the backend waits for.
export const runnerTour = (
  tour: Runner["tour"],
  track: <T>(work: Promise<T>) => Promise<T>,
  // Where the download of Nova, the tour's agent, stands (the runner's settings).
  agent: Store<NovaFetchState>,
  // Wraps each prepare, which removes the tours before on the runner itself.
  preparing: (work: Promise<TourRun>) => Promise<TourRun> = (work) => work,
  // Whether the runner starts Nova's download as the tour is offered (revision 33): one before it
  // downloads it as its Nova switch goes on.
  downloads = false,
): NonNullable<Backend["tour"]> => ({
  agent,
  ...(downloads && {
    download: () => void track(tour.fetch()).catch(() => {}),
  }),
  // A runner before revision 34 refuses it: the tour is offered there as before. Not tracked as
  // the backend's work: it changes nothing, so nothing should wait on it.
  available: () => tour.available().catch(() => true),
  prepare: () => preparing(track(tour.prepare())),
  brief: (terminalId) => track(tour.brief(terminalId)),
  nudge: (terminalId) => track(tour.nudge(terminalId)),
  artist: (terminalId) => track(tour.artist(terminalId)),
  keep: () => track(tour.keep()),
})

export type RunnerBackendOptions = {
  readonly newId?: () => string
  // How long saving waits for more changes, in milliseconds.
  readonly saveDelay?: number
  // How long a close waits for the runner's answer before the terminal comes back, still
  // closing, in milliseconds.
  readonly closeAnswerMs?: number
  // A shell that exits sooner than this after starting counts as failing to start, in
  // milliseconds.
  readonly quickExitMs?: number
  readonly openInFileManager?: OpenInFileManager
  readonly pickDirectory?: () => Promise<string | null>
  // Where the app's window follows the page's appearance.
  readonly showAppearance?: Backend["showAppearance"]
  // Where the app's windows follow the person's scale.
  readonly showScale?: Backend["showScale"]
  // Where the app keeps the computer awake while agents work.
  readonly keepAwake?: Backend["keepAwake"]
  // Where the app takes what the person wishes of it (how long, whatever agents do), and says
  // whether it holds now.
  readonly keepAwakeFor?: Backend["keepAwakeFor"]
  readonly keepAwakeHolding?: Backend["keepAwakeHolding"]
  // Where the app shows desktop notifications.
  readonly notices?: Backend["notices"]
  // Where the app shows the Inbox count on the app icon.
  readonly badge?: Backend["badge"]
  readonly windowFocus?: Backend["windowFocus"]
  // Where the app can open a project in a window of its own.
  readonly projectWindows?: Backend["projectWindows"]
  // Where the window's own controls sit over the page's header (macOS).
  readonly windowControls?: Backend["windowControls"]
  readonly screenReader?: Backend["screenReader"]
  readonly panePicture?: Backend["panePicture"]
  // Where the app offers the update it has downloaded.
  readonly updates?: Backend["updates"]
  readonly version?: Backend["version"]
  readonly openLogs?: Backend["openLogs"]
  // The phone this page runs on, over the tunnel.
  readonly thisPhone?: Backend["thisPhone"]
  // Where the app sends the person's feedback notes.
  readonly feedback?: Backend["feedback"]
  readonly sandbox?: Backend["sandbox"]
  readonly whatsNew?: Backend["whatsNew"]
  readonly portable?: Backend["portable"]
  readonly uninstall?: Backend["uninstall"]
  // Where the app lets the page finish its saves before its window closes or the app
  // quits; returns the undo.
  readonly beforeQuit?: (save: () => Promise<void>) => () => void
  // Whether the app can load web pages in the pane, as the desktop app can, how it takes
  // a picture of one, for it to rest as, and how it makes one a phone's.
  readonly livePages?: boolean
  readonly pagePicture?: NonNullable<Backend["companions"]>["picture"]
  // Where the app loads a page afresh, out of sight, to picture it for an agent's look.
  readonly pageLook?: Looks["fresh"]
  readonly pagePhone?: NonNullable<Backend["companions"]>["phone"]
  readonly pageZoom?: NonNullable<Backend["companions"]>["zoom"]
  readonly now?: () => number
  // Whether the app may link this computer to others (Preferences > Machines): not over the
  // tunnel, where a page reaches its one computer only (architecture/tunnel-design.md, §6).
  // Offered when absent, where the runner links.
  readonly machineLinks?: boolean
  // Whether the runner keeps transcripts, as it said at startup; unknown when absent.
  readonly transcripts?: boolean
  // Whether it can keep them at all, as it said at startup: they are saved only
  // encrypted, and with nothing to keep the key safe it keeps none. Available when absent.
  readonly transcriptsAvailable?: boolean
  // After how many idle minutes the runner stops an agent, null for never, as it said at
  // startup; not offered when absent.
  readonly hibernateAfterMinutes?: number | null
  // How agents work with each other, as the runner said at startup; not offered when absent.
  readonly agentMode?: AgentMode
  // Whether the shipping gate is on (an Experimental switch), as the runner said at startup;
  // not offered when absent.
  readonly shippingGate?: boolean
  // This machine’s Experimental switch, absent before revision 58.
  readonly computerUse?: boolean
  // Whether Nova is on (an Experimental switch), and where its download stands, as
  // the runner said at startup; not offered when absent, as from a runner before revision 16.
  readonly nova?: boolean
  readonly novaFetch?: RunnerSettingsState["novaFetch"]
  // Whether the footer's Help menu shows (an Experimental switch), as the runner said at startup;
  // absent from a runner before revision 33, whose Nova switch held it.
  readonly tourHelp?: boolean
  // Whether Murmur may run (an Experimental switch), as the runner said at startup; absent from
  // a runner before revision 20, whose Murmur has no switch.
  readonly murmur?: boolean
  // Whether the runner keeps main current in the repositories of open projects, as it said at
  // startup; absent from a runner before revision 24, which does so always.
  readonly keepMain?: boolean
  // The shell new terminals start in, and the shells the runner can start them in, as it said at
  // startup; absent from a runner before revision 44, which starts the system shell always.
  readonly shell?: TerminalShell
  readonly shells?: TerminalShells
  // Whether the runner lets agents open worktrees, as it said at startup; not offered when
  // absent.
  readonly worktrees?: boolean
  // The agents the runner can connect, and whether the person has seen the first-run
  // choice, as it said at startup; agents are not offered when absent.
  readonly agents?: readonly AgentIntegration[]
  // Where each forge stands, as the runner said at startup; forges are not offered when absent
  // (an older runner has none).
  readonly forges?: readonly ForgeIntegration[]
  readonly welcomed?: boolean
  // The order the person dragged the Inbox's entries into, as the runner said at startup; the
  // rows keep the Inbox's own order, and can't be dragged, when absent.
  readonly inboxOrder?: readonly string[]
  // The Inbox's entries the person snoozed, as the runner said at startup; none can be snoozed
  // when absent.
  readonly inboxSnoozed?: readonly string[]
  // The Inbox's entries that ended and the runner can't tell of, as the runner kept them; none
  // when absent.
  readonly inboxHistory?: readonly string[]
  // The page's theme, which its terminals draw in; tests pass `noTheme`.
  readonly theme: ThemeSource
  // Whether this backend writes a project's record: creates the project and its sessions,
  // renames them, keeps their order, saves their layouts and removes them, and lays in what
  // other clients did to them (session/shared, session/arrived, session/gone, sessions/arranged,
  // project/renamed, project/gone, project/sync). One that doesn't, a host of a project another
  // runner keeps, does its terminals alone. Every project, where absent, as with one runner
  // (architecture/multi-runner-frontend.md, "The projected workspace").
  readonly records?: (projectId: string) => boolean
  // Whether this backend joins a page that already rendered, as a runner reached after the first
  // render: its projects aren't in the page's seed, so as it starts it lays them in itself
  // (project/sync), and its terminals in a project the page already has (terminal/add). False
  // where absent: its listing is the seed.
  readonly late?: boolean
  // The word of the machine this runner runs on, where that isn't this page's (one the desktop app
  // follows): dropped and pasted files are uploaded, as a path here names nothing there, and a page
  // its agents show on that machine's own loopback can't load here, nor be looked at from here
  // (architecture/multi-runner-frontend.md, "Things that make sense only on the own machine").
  readonly elsewhere?: () => string
}

type TerminalSize = { readonly cols: number; readonly rows: number }

// Where a terminal an agent asked for starts and what it runs, from `newTerminal` on, and
// why its creation failed, once it did.
type Launch = {
  readonly cwd: string
  readonly command?: string
  /** The agent's request it opens for, which names it as that agent asked. */
  readonly requestId?: string
  /** The History row it restores, which sets its directory, title and handle. */
  readonly closed?: string
  failure?: unknown
}

// One terminal the workspace holds, whichever view shows it.
type RunnerEntry = {
  // Its session's changes when the terminal moves to another (`registry`'s `move`).
  key: TerminalKey
  // True once the runner has the terminal; false when it could not be created or
  // started again. Replaced whenever a fresh shell starts.
  ready: Promise<boolean>
  // The runner does not have it, as after a runner restart; it needs a fresh shell.
  lost: boolean
  // A fresh shell is starting for it.
  starting: boolean
  // The run of its current shell (1 at creation, +1 per restart), so a late report
  // about an earlier run is ignored. Undefined when the UI does not know it.
  run: number | undefined
  // Reports about this run or earlier ones are stale, as while a restart replaces it.
  floor: number
  // The size its surface last fitted, which a fresh shell starts with.
  size: TerminalSize
  // Resolves when a fresh shell starts, so a surface attaches again.
  revived: Promise<void>
  revive: () => void
  // The runner has reported or created it, so its absence from a listing means it ended.
  confirmed: boolean
  // The watch round in which it was confirmed; a round only speaks for terminals
  // confirmed before it began. Seeded terminals count from before the first.
  confirmedIn: number
  // A create or restart was sent, so the runner may hold a shell even if its answer
  // never came; closing must then still end it.
  requested: boolean
  // Exited or failed, which later activity reports must not undo until it restarts.
  settled: boolean
  // How many surfaces want it (see `SurfaceRuntime.seen`), and the dwell a sleeper's wake
  // waits out first.
  seen: number
  dwell: ReturnType<typeof setTimeout> | undefined
  closed: boolean
  // The surface's attachment while one is mounted.
  attachment: AttachedTerminal | undefined
  // It has waited for another window to let go of it, and says so (`SurfaceRuntime.elsewhere`).
  elsewhere?: boolean
  // What the adapter last reported, so each change reaches the store once.
  status: TerminalStatus
  // A status the runner reported that waits to show, for what it reports new (see
  // `statusHoldMs`), and the timer that shows it.
  held?: { status: HeldStatus; timer: ReturnType<typeof setTimeout> } | undefined
  process: string
  argv: readonly string[] | undefined
}

// What a mounted surface needs from the adapter. The surface only reads the entry;
// what it learns goes back through `resized` and `attached`.
export type SurfaceRuntime = {
  readonly entry: (
    key: TerminalKey,
  ) => Readonly<Pick<RunnerEntry, "ready" | "revived" | "closed" | "size">> | undefined
  // The size the surface fitted, which a fresh shell starts with.
  readonly resized: (key: TerminalKey, size: TerminalSize) => void
  // The surface's attachment, until the returned release; releasing leaves one that
  // took its place, as another surface's, alone.
  readonly attached: (key: TerminalKey, attachment: AttachedTerminal) => () => void
  // Attaches taking control where it is free, else observing, where the runner supports it
  // (`terminals.controls`); otherwise as control alone.
  readonly attach: (terminalId: string) => Promise<AttachedTerminal>
  // Whether the runner hands control between clients (`terminals.controls`): a terminal another
  // client controls is observed, never refused as in use.
  readonly observes?: () => boolean
  // Saves a file pasted into a terminal on the runner's machine; resolves with its path.
  readonly upload: Runner["terminals"]["upload"]
  // Resolves once the runner is reachable again, or closed for good.
  readonly connected: () => Promise<void>
  // Reports why the surface could not follow its terminal.
  readonly lost: (key: TerminalKey, error: unknown) => void
  // Starts a fresh shell in an exited or failed terminal, as Enter asks for.
  readonly restart: (key: TerminalKey) => void
  // The attached stream saw the shell exit, in order with its output.
  readonly exited: (key: TerminalKey, exit: TerminalExit) => void
  // How the link is doing; surfaces lock their input while it is down.
  readonly connection: Backend["connection"] & {}
  // Counts the promise as outstanding I/O until it settles.
  readonly track: <T>(work: Promise<T>) => Promise<T>
  // The surface's screen for boot progress: mounted, first screen drawn, or gone.
  readonly screen: (key: TerminalKey, state: "mounted" | "shown" | "gone") => void
  // A surface wants the terminal seen: really in sight and legible, the screen it is on
  // showing. Called again to let go. A sleeping terminal wakes once it has been wanted for a
  // moment (`dwellMs`); any other is unaffected.
  readonly seen: (key: TerminalKey) => () => void
  // Whether the terminal still exists and its session is the one on screen, so a screen
  // no view shows right now is kept for the next; one off screen is kept for a while.
  readonly shown: (key: TerminalKey) => boolean
  // Whether this window shares the runner's terminals with others by project (project windows
  // on): a terminal another window still controls, as it lets go of the project, is waited for
  // rather than failed. Absent, or false, a terminal another window controls is failed.
  readonly sharing?: () => boolean
  // The terminal has waited some seconds for another window to let go of it: the surface shows
  // that it is open in another window, and attaches once it is, its normal status returning.
  readonly elsewhere?: (key: TerminalKey) => void
}

export type RunnerBackend = {
  readonly backend: Backend
  // What the composite over several runners keeps in step across them (runners/person.ts):
  // the person's preferences and settings, stamped, and the Inbox's order whole. Absent over
  // the composite itself.
  readonly person?: SlicePerson
  // For tests: whether the adapter holds the terminal, and a wait for its I/O to land
  // (pending saves are sent at once).
  readonly holds: (key: TerminalKey) => boolean
  readonly idle: () => Promise<void>
  // What Enter does in an exited or failed terminal.
  readonly restart: (key: TerminalKey) => void
  // For tests: what a mount's seen terminal tells the adapter, and the release.
  readonly seen: (key: TerminalKey) => () => void
}

/** The person's preferences and settings on one runner, for the composite over several. */
export type SlicePerson = {
  readonly preferences?: StampedPreferences
  readonly settings?: {
    // The runner's settings, each time it tells them. Returns what stops it.
    readonly watch: (listener: (settings: RunnerSettingsState) => void) => () => void
    readonly set: (change: RunnerSettingsChange) => Promise<unknown>
  }
  // Keeps the Inbox's order as given, every runner's entries in it, not only this one's.
  readonly arrangeInbox?: (keys: readonly string[]) => void
  // From now on, the person's changes of their settings here carry when they were made (`at`),
  // as their preferences do, rather than taking the runner's clock.
  readonly stamp?: () => void
}

const connectionState = (status: WireStatus): BackendConnectionState => {
  if (status.state === "connected") return "connected"
  return status.state === "reconnecting" ? "reconnecting" : "unavailable"
}

const target = ({ projectId, workspaceSessionId }: TerminalKey) => ({
  projectId,
  workspaceSessionId,
})

const defaultSaveDelay = 800
// A runner that takes a close answers within this, but for a shell slow to end; one that
// stays silent this long is taken not to have it.
const defaultCloseAnswerMs = 15_000
const defaultSize: TerminalSize = { cols: 80, rows: 24 }

// The runner keeps dying while the work waits on it.
class CrashLoop extends Error {}
// The work is no longer wanted: its terminal closed or the backend stopped.
class Cancelled extends Error {}

const revival = (): Pick<RunnerEntry, "revived" | "revive"> => {
  let resolve: (() => void) | undefined
  const revived = new Promise<void>((done) => {
    resolve = done
  })
  return { revived, revive: () => resolve?.() }
}

// The person's order as the runner keeps it: every row still listed (the landing rule's hidden
// ones among them), and of those not listed, which may be back (a waiting agent's row while it
// works, a request while its stream reconnects), as many as room is left for, those nearest
// the end first, where the rows put off sit; the rest, gone for good mostly, go.
export const trimmed = (keys: readonly string[], listed: ReadonlySet<string>): string[] => {
  let room = maxInboxOrder - keys.filter((key) => listed.has(key)).length
  const away = new Set(
    keys
      .filter((key) => !listed.has(key))
      .toReversed()
      .filter(() => room-- > 0),
  )
  return keys.filter((key) => listed.has(key) || away.has(key))
}

// Inbox entries as the runner keeps them: as many as it takes, from the top (the rows below
// keep the Inbox's own order), each of an id it can take.
const fitted = (ids: readonly string[]): string[] =>
  ids.filter((id) => id.length > 0 && id.length <= maxInboxEntryIdLength).slice(0, maxInboxOrder)

// A backend over a connected runner and what it listed at startup: the app's, a composite over
// this one runner's (runners/composite.ts), which is that runner's own backend in all it does.
// Creating it starts nothing: I/O begins with the first commit that changes the workspace, or
// `start`.
export const runnerBackend = (
  runner: RunnerApi,
  listing: RunnerListing,
  options: RunnerBackendOptions,
): RunnerBackend =>
  compositeBackend([
    { id: "here", name: "this computer", runner: runnerSlice(runner, listing, options) },
  ])

// One runner's backend (a slice): what it holds, as the composite over the runners hands it its
// part of the workspace.
export const runnerSlice = (
  runner: RunnerApi,
  listing: RunnerListing,
  options: RunnerBackendOptions,
): RunnerBackend => {
  const newId = options.newId ?? (() => crypto.randomUUID())
  const now = options.now ?? Date.now
  // Whether the person's settings changes carry this page's time (`SlicePerson.stamp`).
  let stamping = false
  const lostAtStart = new Set(lostTerminals(listing))
  const runs = new Map(terminalRuns(listing))
  const leftovers = [...cleanlyExited(listing)]
  // When the runner came back as a new process, to spot one that keeps crashing.
  const restarts: number[] = []
  const restartingOften = (): boolean => restartingTooOften(restarts, now())
  const saveDelay = options.saveDelay ?? defaultSaveDelay
  const closeAnswerMs = options.closeAnswerMs ?? defaultCloseAnswerMs
  const quickExitMs = options.quickExitMs ?? defaultQuickExitMs
  const seed = runnerSeed(listing, quickExitMs)
  const telemetry = createTelemetryStore(runnerTelemetry(listing, quickExitMs))
  const connection = createStore<BackendConnectionState>("connected")
  // Created before anything can settle a terminal, since settling checks it.
  const boot = createBootProgress({ entry: (id) => entries.get(id), now })
  const checkBoot = boot.check
  const pending = new Set<Promise<unknown>>()
  const track = <T>(work: Promise<T>): Promise<T> => {
    pending.add(work)
    const settled = (): void => void pending.delete(work)
    work.then(settled, settled)
    return work
  }
  const inUse = terminalInUse((terminalId) => runner.terminals.active(terminalId))
  // The project this window shows, told to the runner so an agent's request reaches the window
  // that shows its project (see `terminals.showing`).
  // The project this window told the runner it shows, where the app opens project windows.
  let shownProject: string | null = null
  const showing = terminalInUse((projectId) => runner.terminals.showing(projectId))
  const inSight = terminalsInSight((terminalIds) => runner.terminals.seen(terminalIds))
  // Every terminal a surface wants seen, told to the runner as it changes (see `terminals.seen`).
  const tellSight = (): void =>
    inSight.report(
      new Set(
        [...entries.values()]
          .filter((each) => each.seen > 0 && !each.closed)
          .map((each) => each.key.terminalId),
      ),
    )
  const created = Promise.resolve(true)
  // Whether each project and session exists on the runner yet; seeded ones already do.
  const projects = new Map(seed.projects.map((project) => [project.id, created]))
  const sessions = new Map(
    seed.projects.flatMap((project) => project.sessions.map((session) => [session.id, created])),
  )
  const entries = new Map<string, RunnerEntry>()
  const launches = new Map<string, Launch>()
  // Terminals the runner reported that this window didn't ask for, as another window's or
  // an agent's, on their way into the workspace: they exist, so nothing creates them.
  const adopted = new Map<string, TerminalSummary>()
  // Terminals closed here, which nothing the runner still says of them brings back.
  const closedHere = new Set<string>()
  // Names the person gave terminals, until the runner reports them as theirs.
  const renamed = new Map<string, string>()
  // Titles the person gave terminals, which a terminal is created with; the runner names
  // the others, as one an agent asked for.
  const titles = new Map<string, string>()
  // The agent's request being opened, while the app adds its terminal.
  let opening: string | undefined
  // Each terminal's title, and who it is from, as the runner last reported them.
  const runnerTitles = new Map<string, string>()
  const runnerSources = new Map<string, TitleSource>()
  // Every terminal the runner holds, as it last reported it, until it reports it removed.
  const runnerSummaries = new Map(
    listing.flatMap(({ sessions: listed }) =>
      listed.flatMap(({ terminals }) => terminals.map((each) => [each.id, each] as const)),
    ),
  )
  let sink: BackendSink | undefined
  let epoch: string | undefined
  // The latest runner status.
  let lastStatus: WireStatus | undefined
  const showConnection = (): void => {
    connection.update(() => (lastStatus ? connectionState(lastStatus) : "connected"))
  }
  // Counts watch rounds: each `synced`, and each disconnection, starts a new one.
  let round = 0
  let latest: Workspace | undefined

  const records = options.records ?? (() => true)
  // The workspace with only the projects whose record this backend writes, whose layouts it saves.
  const recorded = (workspace: Workspace): Workspace =>
    options.records && workspace.projects.some(({ id }) => !records(id))
      ? { ...workspace, projects: workspace.projects.filter(({ id }) => records(id)) }
      : workspace
  // What other clients did to a project's record is laid in only by the backend that writes it.
  const dispatch = (actions: readonly BackendAction[]): void => {
    const kept = options.records
      ? actions.filter((action) => {
          const projectId = recordOf(action)
          return projectId === undefined || records(projectId)
        })
      : actions
    if (kept.length) sink?.dispatch(kept)
  }
  // Keeps what the terminal's agent says of its tokens and quotas, or, with none, forgets
  // it. A report of the same usage changes nothing, so a status line's tick that moves
  // nothing leaves the roster and everything reading the telemetry alone.
  const noteUsage = ({ key }: RunnerEntry, usage: AgentUsage | undefined): void => {
    const context = `${key.projectId}/${key.workspaceSessionId}`
    telemetry.update((held) =>
      usage
        ? setUsage(held, context, key.terminalId, usage)
        : dropTerminal(held, context, key.terminalId),
    )
  }
  const showStatus = (entry: RunnerEntry, status: TerminalStatus): BackendAction[] => {
    if (sameStatus(entry.status, status)) return []
    entry.status = status
    const { terminalId } = entry.key
    return [{ type: "terminal/status", target: target(entry.key), terminalId, status }]
  }
  const unhold = (entry: RunnerEntry): void => {
    if (entry.held) clearTimeout(entry.held.timer)
    entry.held = undefined
  }
  // Shows the held status once its newest report has stood its time, unless one came since.
  const holdUntil = (entry: RunnerEntry, status: HeldStatus): void => {
    const timer = setTimeout(
      () => {
        if (entry.held?.timer !== timer) return
        const waiting = entry.held.status
        if (entry.closed) return unhold(entry)
        if (holdLeft(waiting, now()) > 0) return holdUntil(entry, waiting)
        entry.held = undefined
        dispatch(showStatus(entry, waiting.status))
      },
      holdLeft(status, now()),
    )
    entry.held = { status, timer }
  }
  // What an agent reports new waits `statusHoldMs` before it shows; anything else shows at
  // once, and a status that no longer reports what waited drops it.
  const statusAction = (entry: RunnerEntry, status: TerminalStatus): BackendAction[] => {
    // Only a running terminal has an agent.
    if (status.state !== "running") noteUsage(entry, undefined)
    const held = holdStatus(entry.held?.status, entry.status, status, now())
    if (!held) {
      unhold(entry)
      return showStatus(entry, status)
    }
    if (entry.held) entry.held = { ...entry.held, status: held }
    else holdUntil(entry, held)
    return []
  }
  // The runner refuses to start a terminal closed for good, as by another window while
  // this one was away: it goes here too, rather than linger as failed.
  const closedElsewhere = (entry: RunnerEntry): false => {
    if (!entry.closed)
      dispatch([
        { type: "terminal/close", target: target(entry.key), terminalId: entry.key.terminalId },
      ])
    return false
  }
  const settle = (entry: RunnerEntry, status: TerminalStatus): void => {
    if (entry.closed) return
    entry.settled = true
    dispatch(statusAction(entry, status))
    checkBoot()
  }
  // Lets a mounted surface attach again, as to a shell it has no stream for.
  const reviveSurface = (entry: RunnerEntry): void => {
    const { revive } = entry
    Object.assign(entry, revival())
    revive()
  }
  const activityActions = (entry: RunnerEntry, summary: TerminalSummary): BackendAction[] => {
    // A report about an earlier run is stale; a later run, as another client's
    // restart, starts over.
    if (summary.run <= entry.floor) return []
    if (entry.run !== undefined && summary.run < entry.run) return []
    if (summary.run !== entry.run) {
      entry.run = summary.run
      if (!entry.starting) {
        entry.settled = false
        if (!entry.attachment) reviveSurface(entry)
      }
    }
    if (entry.settled) return []
    const activity = terminalActivity(summary, quickExitMs)
    const { terminalId } = entry.key
    // A shell that ended cleanly takes its terminal with it.
    if (activity.status === "clean")
      return [{ type: "terminal/close", target: target(entry.key), terminalId }]
    if (restartable(activity.status)) entry.settled = true
    const actions = statusAction(entry, activity.status)
    if (activity.status.state === "running") noteUsage(entry, activity.usage)
    const { process, argv } = activity
    if (process === undefined || (entry.process === process && sameArgv(entry.argv, argv)))
      return actions
    entry.process = process
    entry.argv = argv
    return [
      ...actions,
      {
        type: "terminal/process",
        target: target(entry.key),
        terminalId,
        process,
        ...(argv ? { argv } : {}),
      },
    ]
  }

  // Notes each new runner process, from whichever status watch sees it first.
  const noteRunner = (status: WireStatus): void => {
    if (status.state !== "connected") return
    if (epoch !== undefined && epoch !== status.epoch) {
      restarts.push(now())
      // A new runner counts runs from 1 again.
      for (const entry of entries.values()) {
        entry.run = undefined
        entry.floor = 0
      }
      noteCrashLoop()
    }
    epoch = status.epoch
  }

  // The crashes behind the guard, for the footer and the crash-loop dialog: counted
  // while the guard holds, 0 once the restarts that tripped it fall out of the window.
  const crashLooping = createStore(0)
  const approvals = createStore<readonly Approval[]>([])
  const wakes = createRunnerWakes(runner, {
    send: (call) =>
      track(untilAnswered(call)).catch((error: unknown) => {
        if (!(error instanceof Cancelled)) throw error
      }),
    // What was held asleep while it was asked about may wake as a surface wants it.
    settled: () => entries.forEach(wake),
  })
  let crashLoopTimer: ReturnType<typeof setTimeout> | undefined
  const noteCrashLoop = (): void => {
    clearTimeout(crashLoopTimer)
    const recent = restarts.filter((time) => now() - time < restartWindowMs)
    const tripped = restartingOften()
    crashLooping.update(() => (tripped ? recent.length : 0))
    if (!tripped) return
    crashLoopTimer = setTimeout(noteCrashLoop, Math.min(...recent) + restartWindowMs - now() + 50)
  }
  // "Try again" after a crash loop: forget the crashes and start fresh shells for the
  // lost or failed terminals on screen, a few at a time like any burst.
  const retryAfterCrashLoop = (): void => {
    restarts.length = 0
    noteCrashLoop()
    for (const entry of entries.values()) {
      // A sleeper goes back to sleep, and wakes at once if a surface wants it.
      const asleep = entry.lost ? sleeperOf(entry.key.terminalId) : undefined
      if (asleep) {
        sleep(entry, asleep)
        continue
      }
      if (!onScreen(entry)) {
        // Off screen, a tile the crash loop stopped waits again for its session.
        if (entry.lost && sameStatus(entry.status, crashLoop)) {
          entry.settled = false
          dispatch(statusAction(entry, { state: "starting" }))
        }
        continue
      }
      if (entry.lost || entry.status.state === "failed") freshShell(entry)
    }
  }

  // Resolves once the runner is reachable again, or closed for good, or once `signal` aborts.
  const connected = async (signal?: AbortSignal): Promise<void> => {
    // The status can still say connected for a moment after the link dropped.
    await pause(250)
    if (signal?.aborted) return
    const statuses = runner.watch()
    const stop = (): void => void statuses.return?.()
    signal?.addEventListener("abort", stop, { once: true })
    try {
      for await (const status of statuses) {
        noteRunner(status)
        if (status.state !== "reconnecting") return
      }
    } finally {
      signal?.removeEventListener("abort", stop)
    }
  }

  // Stopped between `start`s, so retries end with the app instead of outliving it.
  let halted = false
  // Waits for the runner to come back, in short slices so a cancelled wait ends soon.
  // A cancelled wait stops watching the runner's status too.
  const reconnected = async (cancelled: () => boolean): Promise<void> => {
    const waiting = new AbortController()
    const back = connected(waiting.signal).then(() => true)
    try {
      // eslint-disable-next-line no-await-in-loop -- Each slice checks for cancellation.
      while (!(await Promise.race([back, pause(500).then(() => false)])))
        if (cancelled()) throw new Cancelled()
    } finally {
      waiting.abort()
    }
  }

  type Retry = {
    // Errors that mean it already happened, such as CONFLICT for a create whose
    // response was lost; the call then resolves undefined.
    readonly done?: readonly Parameters<typeof hasCode>[1][]
    // May give up after a reconnection by throwing.
    readonly stillWanted?: () => void
    // Whether the work is still wanted; checked before every attempt.
    readonly cancelled?: () => boolean
    // Errors that pass, such as CLOSING from a runner on its way to a restart;
    // the call is tried again after a pause, as while too many calls are in flight.
    readonly again?: readonly Parameters<typeof hasCode>[1][]
  }
  // Repeats `operation` until the runner answers: after each reconnection, and with a
  // growing pause while too many calls are in flight. It stops, rejecting with
  // Cancelled, once the work is no longer wanted or the backend stopped. Any other
  // error rejects.
  const untilAnswered = async <T>(
    operation: () => Promise<T>,
    { done = [], stillWanted = () => {}, cancelled = () => false, again = [] }: Retry = {},
  ): Promise<T | undefined> => {
    const unwanted = (): boolean => halted || cancelled()
    for (let attempt = 0; ; attempt += 1) {
      if (unwanted()) throw new Cancelled()
      try {
        // eslint-disable-next-line no-await-in-loop -- One attempt at a time.
        return await operation()
      } catch (error) {
        if (done.length && hasCode(error, ...done)) return undefined
        if (hasCode(error, "RESOURCE_LIMIT", ...again)) {
          // eslint-disable-next-line no-await-in-loop -- Back off before trying again.
          await pause(Math.min(200 * 2 ** Math.min(attempt, 4), 3_000))
          continue
        }
        if (!hasCode(error, "DISCONNECTED")) throw error
        // eslint-disable-next-line no-await-in-loop -- Wait for the runner to come back.
        await reconnected(unwanted)
        stillWanted()
      }
    }
  }

  // Starting shells shares the runner with everything else, so a session with many
  // lost terminals starts them a few at a time.
  const startLimit = 8
  // The gap between one start and the next, so a hundred sleepers waking at once reach the
  // runner as a trickle: it launches whatever it is asked for as soon as it is asked.
  const startGapMs = 150
  let starting = 0
  const queued: (() => void)[] = []
  let gate: Promise<void> = Promise.resolve()
  const throttled = async <T>(work: () => Promise<T>): Promise<T> => {
    // A finishing call hands its slot straight to the next in line, so the count
    // never passes the limit.
    if (starting < startLimit) starting += 1
    else await new Promise<void>((resolve) => queued.push(resolve))
    try {
      const turn = gate
      gate = turn.then(() => pause(startGapMs))
      await turn
      return await work()
    } finally {
      const next = queued.shift()
      if (next) next()
      else starting -= 1
    }
  }

  // Runs `operation` once `ready` settles well; resolves whether both succeeded.
  // A refusal is reported, once per `what`: it is asked for again, and may be refused again.
  const refusedOnce = new Set<string>()
  const after = (
    ready: Promise<boolean>,
    operation: () => Promise<unknown>,
    what?: string,
  ): Promise<boolean> =>
    track(
      ready.then((ok) =>
        ok
          ? untilAnswered(operation, { done: ["CONFLICT"] }).then(
              () => true,
              (error: unknown) => {
                if (what !== undefined && !(error instanceof Cancelled) && !refusedOnce.has(what)) {
                  refusedOnce.add(what)
                  reportCaught(error)
                }
                return false
              },
            )
          : false,
      ),
    )

  // The projects and sessions this window asked the runner to create. A commit asks for each
  // new one once; an attempt that didn't take, as one the runner refused or a stop cut off,
  // is forgotten, and asked for again only where it is needed: by a terminal, a save or an
  // item in it, or as the backend starts.
  const asked = new Set<string>()
  const attempt = (
    known: Map<string, Promise<boolean>>,
    id: string,
    made: Promise<boolean>,
  ): Promise<boolean> => {
    asked.add(id)
    known.set(id, made)
    void made.then((ok) => {
      if (!ok && known.get(id) === made) known.delete(id)
    })
    return made
  }
  // Whether the project, and the session, exist on the runner, creating them there unless
  // they do or an attempt is under way.
  // A project another runner keeps the record of is there already as far as this one goes: its
  // host makes nothing of it.
  const projectReady = (project: WorkspaceProject): Promise<boolean> =>
    (records(project.id) ? undefined : created) ??
    projects.get(project.id) ??
    attempt(
      projects,
      project.id,
      after(
        created,
        () =>
          runner.projects.create({ id: project.id, name: project.name, cwd: project.directory }),
        project.id,
      ),
    )
  const sessionReady = (project: WorkspaceProject, session: WorkspaceSession): Promise<boolean> =>
    (records(project.id) ? undefined : created) ??
    sessions.get(session.id) ??
    attempt(
      sessions,
      session.id,
      after(
        projectReady(project),
        () => runner.sessions.create({ id: session.id, projectId: project.id, name: session.name }),
        session.id,
      ),
    )
  // The same by the session's id; undefined for one the workspace doesn't hold.
  const sessionById = (id: string): Promise<boolean> | undefined => {
    const known = sessions.get(id)
    if (known) return known
    const project = latest?.projects.find((each) => each.history.some((held) => held.id === id))
    const session = project?.history.find((held) => held.id === id)
    return project && session ? sessionReady(project, session) : undefined
  }
  // Waits for a terminal's session on the runner; throws when it can't be there.
  const sessionThere = async (id: string): Promise<void> => {
    if (await (sessionById(id) ?? created)) return
    // Cut off by a stop, it is asked for again as the backend starts.
    throw halted ? new Cancelled() : new Error("The runner could not create this session.")
  }

  // Projects the person removed, whose terminals the runner closes as it removes them.
  const removedProjects = new Set<string>()
  // Removals on their way to the runner, which a quit waits for, as it does for saves.
  const removals = new Set<Promise<void>>()
  // Removes the project on the runner once it has it, retrying while the runner is
  // unreachable or restarting. One already gone, as removed from another window, is left
  // as it is. Retries end with the backend: a reload or quit before the runner answers
  // leaves the project there, and it comes back with the next listing.
  const removeOnRunner = (projectId: string): Promise<void> => {
    const removal = (async () => {
      if (!(await (projects.get(projectId) ?? created))) return
      await untilAnswered(() => runner.projects.remove({ projectId }), {
        done: ["NOT_FOUND"],
        again: ["CLOSING"],
      }).catch((error: unknown) => {
        // Cancelled only as the backend stops; anything else was the runner refusing it.
        if (!(error instanceof Cancelled))
          console.error("Novadeck could not remove the project on the runner:", error)
      })
    })()
    removals.add(removal)
    void removal.finally(() => removals.delete(removal))
    return track(removal)
  }
  // Sessions the person deleted, whose terminals the runner closes as it removes them.
  const removedSessions = new Set<string>()
  // Terminals the runner reported gone, as another window closed them, until their close here.
  const endedThere = new Set<string>()
  // Removes the session on the runner once it has it, as a project's removal does. One
  // already gone, as removed from another window, is left as it is, and so is a project's
  // last session, which the runner keeps (the workspace never removes it).
  const removeSessionOnRunner = (sessionId: string): Promise<void> => {
    // Its terminals close with it, so what was said of theirs goes with the removal.
    const answers = [...said.keys()].flatMap(taken)
    const removal = (async () => {
      if (!(await (sessions.get(sessionId) ?? created))) return
      await untilAnswered(
        async () => {
          await tellAnswers(answers)
          await runner.sessions.remove({ sessionId })
        },
        { done: ["NOT_FOUND", "CONFLICT"], again: ["CLOSING"] },
      ).catch((error: unknown) => {
        if (!(error instanceof Cancelled))
          console.error("Novadeck could not remove the session on the runner:", error)
      })
    })()
    removals.add(removal)
    void removal.finally(() => removals.delete(removal))
    return track(removal)
  }
  // Keeps the project's sessions in the order the workspace lists them, once the runner
  // has each; a later order sent meanwhile stands in its place.
  const arranging = new Map<string, readonly string[]>()
  const arrangeOnRunner = async (project: WorkspaceProject): Promise<void> => {
    const order = project.history.map((session) => session.id)
    arranging.set(project.id, order)
    const ready = await Promise.all(
      project.history.map((session) => sessionReady(project, session)),
    )
    if (arranging.get(project.id) !== order || !ready.every(Boolean)) return
    await untilAnswered(() => runner.sessions.arrange({ projectId: project.id, order }), {
      done: ["NOT_FOUND"],
      cancelled: () => arranging.get(project.id) !== order,
    }).catch((error: unknown) => {
      if (!(error instanceof Cancelled))
        console.error("Novadeck could not keep the sessions' order on the runner:", error)
    })
    if (arranging.get(project.id) === order) arranging.delete(project.id)
  }
  // Renames the session on the runner once it has it; a later name stands in its place.
  const sessionNames = new Map<string, string>()
  const renameSessionOnRunner = async (
    project: WorkspaceProject,
    session: WorkspaceSession,
  ): Promise<void> => {
    const { id, name } = session
    sessionNames.set(id, name)
    const stale = (): boolean => sessionNames.get(id) !== name
    if (!(await sessionReady(project, session)) || stale()) return
    await untilAnswered(() => runner.sessions.rename({ sessionId: id, name }), {
      done: ["NOT_FOUND"],
      cancelled: stale,
    })
      .finally(() => {
        if (!stale()) sessionNames.delete(id)
      })
      .catch((error: unknown) => {
        if (!(error instanceof Cancelled))
          console.error("Novadeck could not rename the session on the runner:", error)
      })
  }

  // Shells being ended on the runner, which a quit waits for too: it stops the runner
  // right after, and a close it hasn't heard of by then leaves the terminal saved, to
  // come back with the next listing.
  const closes = new Set<Promise<void>>()
  // What a quit waits for: the last saves, and the removals and closes under way,
  // including those the person starts while it waits.
  const beforeQuit = async (): Promise<void> => {
    for (;;) {
      // eslint-disable-next-line no-await-in-loop -- Settled work may start more.
      await saves.settle()
      if (removals.size === 0 && closes.size === 0) return
      // eslint-disable-next-line no-await-in-loop -- Settled work may start more.
      await Promise.allSettled([...removals, ...closes])
    }
  }

  // What the person said of the worktrees a close leaves, by its terminal, until that close takes it.
  const said = new Map<string, readonly WorkAnswer[]>()
  const taken = (terminalId: string): readonly WorkAnswer[] => {
    const answers = said.get(terminalId) ?? []
    said.delete(terminalId)
    return answers
  }
  // Tells the runner, right before each try of the close: it keeps an answer only for a moment, and
  // one lost with the link would leave it to decide alone. Where it refuses, the close goes on.
  const tellAnswers = async (answers: readonly WorkAnswer[]): Promise<void> => {
    if (answers.length === 0) return
    try {
      await runner.works.answerLeaving(answers)
    } catch (error) {
      if (hasCode(error, "DISCONNECTED", "RESOURCE_LIMIT", "CLOSING")) throw error
      console.error("Novadeck could not say what becomes of a closed terminal's worktrees:", error)
    }
  }

  // Terminals closed here that the runner has yet to confirm gone, by answering the close
  // or reporting them removed, and whether a close for each is under way. One the runner
  // still reports with none under way, as one a stop cancelled, is closed again; one its
  // listing no longer has needs no close.
  // `back` once the terminal came back as the runner was slow to answer.
  const closedPending = new Map<
    string,
    {
      readonly entry: RunnerEntry
      readonly answers: readonly WorkAnswer[]
      closing: boolean
      back: boolean
    }
  >()
  // Ends the shell, retrying while the runner is unreachable or restarting, whatever
  // window controls it: a closed terminal is gone for good. One already gone is left as it is.
  // A lost terminal is closed too, so the runner forgets what would restore it, at once:
  // a restore still queued is cancelled, one under way the runner refuses, and waiting
  // behind the queue could let a quit come first. One the runner refuses comes back, as
  // does one it hasn't answered for `closeAnswerMs`, while that close waits on: a runner
  // that takes a close tells its watchers the terminal is gone at once.
  const endShell = (
    entry: RunnerEntry,
    answers: readonly WorkAnswer[] = taken(entry.key.terminalId),
  ): Promise<void> => {
    const { terminalId } = entry.key
    const close = { entry, answers, closing: true, back: false }
    closedPending.set(terminalId, close)
    // Whether this is still the terminal's latest close: one the person started since, as
    // after this one brought it back, decides what happens to it.
    const current = (): boolean => closedPending.get(terminalId) === close
    const confirm = (): void => {
      if (current()) closedPending.delete(terminalId)
    }
    // However long it waits, for the shell's creation, the link or the runner's answer.
    const late = setTimeout(() => {
      if (!current()) return
      close.back = true
      void keepRunning(entry, "The runner didn't answer.")
    }, closeAnswerMs)
    const closing = (async () => {
      const waits = !entry.lost
      if (waits && !(await entry.ready) && !entry.requested && !entry.lost) {
        // Never created on the runner: there is nothing there to end.
        confirm()
        return
      }
      try {
        await untilAnswered(
          async () => {
            // A later close of it has the person's latest answer.
            if (current()) await tellAnswers(answers)
            await runner.terminals.close(terminalId)
          },
          { done: ["TERMINAL_NOT_FOUND", "TERMINAL_EXITED", "NOT_FOUND"], again: ["CLOSING"] },
        )
        confirm()
        // Back here while the runner was slow, and gone there after all, whether or not its
        // report that it went arrives: it goes here too.
        const back = close.back ? entries.get(terminalId) : undefined
        if (back && !back.closed)
          dispatch([{ type: "terminal/close", target: target(back.key), terminalId }])
      } catch (error) {
        // Cancelled only as the backend stops; the close is tried again once it starts.
        if (error instanceof Cancelled) return
        console.error("Novadeck could not close the terminal on the runner:", error)
        if (!current()) return
        closedPending.delete(terminalId)
        await keepRunning(entry, error instanceof Error ? error.message : "")
      }
    })().finally(() => {
      clearTimeout(late)
      close.closing = false
    })
    closes.add(closing)
    void closing.finally(() => closes.delete(closing))
    return closing
  }
  // The runner refused to close the terminal, or hasn't answered, so it still runs there:
  // it comes back to its session here, where it can be closed again, and the person hears
  // why. One back already says nothing more. A stopped backend says nothing, and the
  // runner's next listing brings the terminal back.
  const keepRunning = async (entry: RunnerEntry, why: string): Promise<void> => {
    const { terminalId, workspaceSessionId } = entry.key
    if (entries.has(terminalId)) return
    if (!sink) return void closedHere.delete(terminalId)
    // As the runner last reported it, should it be unable to list it now: it said it keeps it.
    let summary = runnerSummaries.get(terminalId)
    try {
      const listed = await runner.terminals.list({ sessionId: workspaceSessionId })
      summary = listed.find((each) => each.id === terminalId)
      // Gone after all, as closed meanwhile from another window.
      if (!summary) return
    } catch {
      // Brought back from its last report.
    }
    if (!summary || entries.has(terminalId)) return
    closedHere.delete(terminalId)
    // Stopped meanwhile: the next listing brings it back.
    if (!adopt(summary)) return
    const named = `${summary.handle ? `${handleText(summary.handle)} · ` : ""}“${summary.title}”`
    options.notices?.show({
      id: terminalId,
      title: `Novadeck couldn't close ${named}`,
      body: `It's still running, so it stays in its session.${why ? ` ${why}` : ""}`,
    })
  }

  // The terminal as the workspace last committed it.
  const terminalOf = (key: TerminalKey): TerminalMetadata | undefined =>
    latest?.projects
      .find((project) => project.id === key.projectId)
      ?.history.find((session) => session.id === key.workspaceSessionId)
      ?.state.roster.terminals.find((terminal) => terminal.id === key.terminalId)
  // A terminal the runner moved to another session of its project: the workspace moves it,
  // with the handle and lead it has there. A session this workspace doesn't hold, as one
  // another window just made, comes with the next listing; until then it stays.
  const moveEntry = (entry: RunnerEntry, summary: TerminalSummary): void => {
    const current = terminalOf(entry.key)
    const project = latest?.projects.find((each) => each.id === entry.key.projectId)
    if (!current || !project?.history.some((session) => session.id === summary.sessionId)) return
    dispatch([
      {
        type: "terminal/move",
        projectId: entry.key.projectId,
        from: entry.key.workspaceSessionId,
        to: summary.sessionId,
        terminal: {
          ...current,
          handle: summary.handle,
          ...(summary.handleGivenAt ? { handleGivenAt: summary.handleGivenAt } : {}),
          ledBy: summary.ledBy,
        },
      },
    ])
  }
  // The title a terminal is created with: the one the person gave it; the runner names
  // the others.
  const titled = (key: TerminalKey): { title?: string } => {
    const title = titles.get(key.terminalId)
    return title === undefined ? {} : { title }
  }
  // What the runner says of a terminal that the workspace shows otherwise: its title,
  // unless the person renamed it since and the runner has yet to hear, and its directory.
  const factActions = (entry: RunnerEntry, summary: TerminalSummary): BackendAction[] => {
    const current = terminalOf(entry.key)
    if (!current) return []
    const { terminalId } = entry.key
    runnerTitles.set(terminalId, summary.title)
    runnerSources.set(terminalId, summary.titleSource)
    const unconfirmed = renamed.get(terminalId)
    if (unconfirmed === summary.title) renamed.delete(terminalId)
    // The person's title was taken away, as by a reset: it is never given again.
    if (summary.titleSource.kind !== "person" && !renamed.has(terminalId)) titles.delete(terminalId)
    const name =
      unconfirmed === undefined && current.name !== summary.title ? summary.title : undefined
    const directory = current.directory !== summary.cwd ? summary.cwd : undefined
    const handle = current.handle !== summary.handle ? summary.handle : undefined
    const handleGivenAt =
      (current.handleGivenAt ?? 0) !== (summary.handleGivenAt ?? 0)
        ? (summary.handleGivenAt ?? 0)
        : undefined
    const ledBy = (current.ledBy ?? null) !== summary.ledBy ? summary.ledBy : undefined
    const openedBy = (current.openedBy ?? null) !== summary.openedBy ? summary.openedBy : undefined
    const agentRan = (current.agentRan ?? false) !== summary.agentRan ? summary.agentRan : undefined
    const restorable =
      (current.restorable ?? false) !== (summary.restorable ?? false)
        ? (summary.restorable ?? false)
        : undefined
    const busy =
      (current.busy ?? false) !== (summary.busy ?? false) ? (summary.busy ?? false) : undefined
    const nova =
      (current.nova ?? false) !== (summary.nova ?? false) ? (summary.nova ?? false) : undefined
    // While the person's name is on its way, it is theirs, whatever the runner said before.
    const titleSource =
      unconfirmed === undefined && !sameTitleSource(current.titleSource, summary.titleSource)
        ? summary.titleSource
        : undefined
    if (
      [
        name,
        directory,
        handle,
        handleGivenAt,
        ledBy,
        openedBy,
        agentRan,
        restorable,
        busy,
        nova,
        titleSource,
      ].every((fact) => fact === undefined)
    )
      return []
    return [
      {
        type: "terminal/update",
        target: target(entry.key),
        terminalId,
        ...(name !== undefined && { name }),
        ...(directory !== undefined && { directory }),
        ...(handle !== undefined && { handle }),
        ...(handleGivenAt !== undefined && { handleGivenAt }),
        ...(ledBy !== undefined && { ledBy }),
        ...(openedBy !== undefined && { openedBy }),
        ...(agentRan !== undefined && { agentRan }),
        ...(restorable !== undefined && { restorable }),
        ...(busy !== undefined && { busy }),
        ...(nova !== undefined && { nova }),
        ...(titleSource !== undefined && { titleSource }),
      },
    ]
  }
  // Tells the runner the name the person gave a terminal, whether or not it has a
  // shell. One the runner doesn't have yet, as while it is created, gets it once it does.
  // The pending name goes once the runner took it, or refused it; refused for any reason
  // but not having the terminal, the terminal shows the runner's title again.
  const renameOnRunner = async (key: TerminalKey, name: string): Promise<void> => {
    const { terminalId } = key
    renamed.set(terminalId, name)
    titles.set(terminalId, name)
    const rename = () =>
      untilAnswered(() => runner.terminals.rename(terminalId, name), {
        cancelled: () => renamed.get(terminalId) !== name,
      })
    let refused = false
    try {
      await rename()
    } catch (error) {
      const entry = entries.get(terminalId)
      if (!hasCode(error, "TERMINAL_NOT_FOUND")) refused = !(error instanceof Cancelled)
      else if (entry && (await entry.ready))
        await rename().catch((again: unknown) => {
          refused = !hasCode(again, "TERMINAL_NOT_FOUND") && !(again instanceof Cancelled)
        })
    }
    if (renamed.get(terminalId) !== name) return
    renamed.delete(terminalId)
    const title = runnerTitles.get(terminalId)
    const titleSource = runnerSources.get(terminalId)
    if (refused && title !== undefined)
      dispatch([
        {
          type: "terminal/update",
          target: target(key),
          terminalId,
          name: title,
          ...(titleSource && { titleSource }),
        },
      ])
  }
  // A terminal the runner has that this window didn't ask for joins its session, unless
  // the workspace doesn't hold that session or its shell already ended cleanly, or the
  // backend is stopped, when the runner's next listing brings it. Says whether it joined.
  const adopt = (summary: TerminalSummary): boolean => {
    const project = latest?.projects.find((each) =>
      each.history.some((session) => session.id === summary.sessionId),
    )
    const terminal = runnerTerminal(summary, quickExitMs)
    if (!sink || !project || !terminal || adopted.has(summary.id) || closedHere.has(summary.id))
      return false
    adopted.set(summary.id, summary)
    dispatch([
      {
        type: "terminal/add",
        target: { projectId: project.id, workspaceSessionId: summary.sessionId },
        terminal,
        select: false,
      },
    ])
    return true
  }

  // A runner that keeps dying while a shell starts is a crash loop; stop creating
  // into it.
  const stillWanted = (): void => {
    if (restartingOften()) throw new CrashLoop()
  }

  // Terminals whose creation a stop cut off, with what they were to launch: created again
  // as the backend starts.
  const cutOff = new Map<RunnerEntry, Launch | undefined>()
  // Starts the shell once its session exists; a failure shows on the terminal's tab.
  const createTerminal = (
    entry: RunnerEntry,
    launch = launches.get(entry.key.terminalId),
  ): Promise<boolean> => {
    const { terminalId, workspaceSessionId } = entry.key
    // A restore says nothing else about the terminal: the row has it all.
    const started = launch?.closed
      ? { closed: launch.closed }
      : launch
        ? {
            cwd: launch.cwd,
            ...(launch.command !== undefined && { command: launch.command }),
            ...(launch.requestId !== undefined && { requestId: launch.requestId }),
          }
        : {}
    return track(
      sessionThere(workspaceSessionId).then(async () => {
        const summary = await untilAnswered(
          () => {
            entry.requested = true
            return runner.terminals.create({
              id: terminalId,
              sessionId: workspaceSessionId,
              ...started,
              ...(launch?.closed === undefined && titled(entry.key)),
              cols: 80,
              rows: 24,
            })
          },
          {
            // A refused restore must fail visibly; the runner answers a retried create of
            // the same id with the terminal it has, not CONFLICT.
            done: launch?.closed === undefined ? ["CONFLICT"] : [],
            stillWanted,
            cancelled: () => entry.closed,
          },
        )
        entry.run = summary?.run
        entry.confirmed = true
        entry.confirmedIn = round
        if (summary) dispatch(factActions(entry, summary))
        return true
      }),
    ).catch((error: unknown) => {
      if (launch) launch.failure = error
      if (error instanceof Cancelled) {
        if (!entry.closed) cutOff.set(entry, launch)
        return false
      }
      if (hasCode(error, "TERMINAL_NOT_FOUND")) return closedElsewhere(entry)
      settle(entry, error instanceof CrashLoop ? crashLoop : (lostStatus(error) ?? failedToCreate))
      return false
    })
  }

  const reply = (answer: TerminalRequestAnswer) =>
    runner.terminals.answerRequest(answer).catch(() => {})

  // Tells the runner how an agent's request went: the terminal the app added, once the
  // runner started it, or why not. One that couldn't start closes again, as the agent
  // hears why. A runner that no longer waits for the answer needs none.
  const answerRequest = async (
    request: TerminalRequest,
    result: { readonly terminalId: string } | { readonly reason: string },
  ): Promise<void> => {
    const { requestId } = request
    if ("reason" in result) return reply({ requestId, reason: result.reason })
    const { terminalId } = result
    const entry = entries.get(terminalId)
    const ok = entry ? await entry.ready : false
    const launch = launches.get(terminalId)
    launches.delete(terminalId)
    if (ok) return reply({ requestId, terminalId })
    if (entry && !entry.closed)
      dispatch([{ type: "terminal/close", target: target(entry.key), terminalId }])
    return reply({ requestId, reason: launchFailure(launch) })
  }

  // Starts a fresh shell for the terminal, keeping its id: a restart when the runner
  // still has the exited record, a create that restores the runner's saved record when
  // it does not, in the terminal's last directory (or, resuming, where its session bound).
  // Its surface attaches again.
  //
  // Every replacement shell starts here, while the terminal's `sleeping` status or its
  // `restoredProcess` still names the program it lost, which resumes when the runner knows
  // its agent session.
  // The program is read first, as the fresh shell's first idle report drops it from the
  // store. It goes with the create or restart as `resume`, and the runner resumes the
  // session that agent last reported there, from the fresh shell's own startup, so the
  // agent simply comes back: nothing is typed, and it can never land in a live process.
  // A CONFLICT, as while the old shell lives on (a failed attach, "Another window
  // controls it", captures a restore without losing the shell), refuses the call and
  // the resume with it. Without a session, or with the agent disconnected, the runner
  // starts a plain shell with the terminal's transcript above it instead.
  const freshShell = (entry: RunnerEntry, how: { readonly seen?: boolean } = {}): void => {
    if (entry.closed || entry.starting) return
    // Looked at: the person's own start, or a surface wanting the terminal now.
    const seen = how.seen ?? entry.seen > 0
    clearTimeout(entry.dwell)
    entry.dwell = undefined
    const { terminalId, workspaceSessionId } = entry.key
    const { cols, rows } = entry.size
    const agent = resumeAgent(entry)
    // An agent of a harness a newer Novadeck integrates is never woken from here: without its
    // resume the runner would start a plain shell in its place. It stays asleep, its session kept.
    if (agent === newer) return
    const retry: Retry = { done: ["CONFLICT"], stillWanted, cancelled: () => entry.closed }
    const resume = agent ? { resume: agent } : {}
    const create = async () => {
      // Its session too, should its creation not have taken.
      await sessionThere(workspaceSessionId)
      // A new record counts runs afresh.
      entry.floor = 0
      entry.run = undefined
      return untilAnswered(() => {
        entry.requested = true
        return runner.terminals.create({
          id: terminalId,
          sessionId: workspaceSessionId,
          cols,
          rows,
          restore: true,
          ...resume,
          // Whether the person is looking: a wake that can't resume then starts a plain shell
          // saying why, where an unseen one leaves the sleeper asleep.
          ...(seen ? { seen: true } : {}),
        })
      }, retry)
    }
    entry.starting = true
    entry.settled = false
    // Until the restart answers, reports about the run it replaces are stale.
    entry.floor = Math.max(entry.floor, entry.run ?? 0)
    dispatch(statusAction(entry, { state: "starting" }))
    const wasLost = entry.lost
    entry.ready = track(
      throttled(async () => {
        const summary = wasLost
          ? await create()
          : await untilAnswered(() => {
              entry.requested = true
              return runner.terminals.restart(terminalId, { cols, rows, ...resume })
            }, retry).catch((error: unknown) => {
              // Never created, or evicted since it exited: start it anew.
              if (hasCode(error, "TERMINAL_NOT_FOUND", "NOT_FOUND")) return create()
              throw error
            })
        // Unknown when the create or restart had already landed; the floor still holds.
        entry.run = summary?.run
        entry.lost = false
        entry.confirmed = true
        entry.confirmedIn = round
        return true
      }),
    )
      .then((ok) => {
        // A shell that was already there has no fresh screen coming on its own.
        if (ok) reviveSurface(entry)
        return ok
      })
      .catch((error: unknown) => {
        entry.starting = false
        if (error instanceof Cancelled) return false
        if (hasCode(error, "TERMINAL_NOT_FOUND")) return closedElsewhere(entry)
        // The runner left the sleeper as it was, if the wake was not looked at: so does the
        // terminal, as the runner's kept summary says. A seen wake that fails is failed.
        if (hasCode(error, "SPAWN_FAILED") && !seen) {
          // The runner's word may still be on its way: what it rests as is enough.
          const kept = runnerSummaries.get(terminalId)
          const asleep = kept && sleeper({ ...kept, started: false, sleeping: true })
          if (asleep) {
            sleep(entry, asleep)
            return false
          }
        }
        settle(
          entry,
          error instanceof CrashLoop ? crashLoop : (lostStatus(error) ?? failedToCreate),
        )
        return false
      })
      .then((ok) => {
        entry.starting = false
        return ok
      })
    const { revive } = entry
    Object.assign(entry, revival())
    revive()
    followWhenReady(entry)
  }

  // The runner no longer has the terminal: start a fresh shell in place once its
  // session is on screen, or at once when it has a program to resume, unless the runner
  // keeps restarting.
  const markLost = (entry: RunnerEntry): void => {
    if (entry.closed || entry.starting) return
    entry.lost = true
    entry.confirmed = false
    // A sleeper stays asleep: no crash settles it, as nothing is started for it yet.
    const asleep = sleeperOf(entry.key.terminalId)
    if (asleep) return sleep(entry, asleep)
    if (entry.settled) return
    if (restartingOften()) return settle(entry, crashLoop)
    dispatch(statusAction(entry, { state: "starting" }))
    if (wanted(entry)) freshShell(entry)
  }

  const onScreen = (entry: RunnerEntry): boolean => {
    const project = latest?.projects.find((item) => item.id === latest?.activeProjectId)
    return (
      project?.id === entry.key.projectId &&
      project.activeSessionId === entry.key.workspaceSessionId
    )
  }
  // The program the terminal waits to restore, as the workspace last committed it.
  const restoredOf = ({ key }: RunnerEntry): string | undefined => terminalOf(key)?.restoredProcess
  // The agent a fresh shell resumes: a sleeper's own, else the program the terminal lost.
  const resumeAgent = (entry: RunnerEntry): AgentName | typeof newer | undefined =>
    entry.status.state === "sleeping"
      ? entry.status.agent
      : (runnerSummaries.get(entry.key.terminalId)?.restingAgent ??
        resumableProgram(restoredOf(entry)))
  // The agent the runner is waking for a terminal it has no shell for: not asleep, and wanted.
  const restingOf = (entry: RunnerEntry): AgentName | typeof newer | undefined => {
    const summary = runnerSummaries.get(entry.key.terminalId)
    return summary && !summary.started && !summary.sleeping
      ? (summary.restingAgent ?? undefined)
      : undefined
  }
  // The status the runner's last summary gives a terminal it keeps asleep, if it does.
  const sleeperOf = (terminalId: string): TerminalStatus | undefined => {
    const summary = runnerSummaries.get(terminalId)
    return summary ? sleeper(summary) : undefined
  }
  // How long a surface must want a sleeper before it wakes, so a flick past it wakes nothing.
  const dwellMs = 250
  // Shows the terminal asleep, and wakes it at once if a surface has wanted it long enough.
  const sleep = (entry: RunnerEntry, asleep: TerminalStatus): void => {
    entry.settled = false
    dispatch(statusAction(entry, asleep))
    // It counts as attached while it sleeps, and a wake that failed may end the boot.
    checkBoot()
    wake(entry)
  }
  // Wakes a sleeper a surface wants, after the dwell; letting go first cancels it.
  const wake = (entry: RunnerEntry): void => {
    if (entry.dwell !== undefined || entry.seen === 0 || entry.status.state !== "sleeping") return
    entry.dwell = setTimeout(() => {
      entry.dwell = undefined
      if (entry.seen === 0 || entry.status.state !== "sleeping") return
      // The person is being asked whether it wakes: their answer comes first.
      if (wakes.asked(entry.key.terminalId)) return
      if (entry.closed || entry.starting || entry.settled) return
      if (restartingOften()) settle(entry, crashLoop)
      else freshShell(entry, { seen: true })
    }, dwellMs)
  }
  // A lost terminal gets its fresh shell once its session shows, but one whose program
  // resumes starts at once, in any session and hidden or not, so the agent is back
  // when the person looks; the start throttle spaces their launches out. A sleeper waits
  // to be wanted (see `wake`), on screen or not.
  const wanted = (entry: RunnerEntry): boolean =>
    entry.status.state !== "sleeping" &&
    (onScreen(entry) ||
      restingOf(entry) !== undefined ||
      resumableProgram(restoredOf(entry)) !== undefined)
  // Lost terminals of the session on screen, and those with a program to resume, get
  // their fresh shells.
  const reviveOnScreen = (): void => {
    // The session on screen goes first; the start throttle then holds back only the others.
    const ordered = [...entries.values()].toSorted(
      (a, b) => Number(onScreen(b)) - Number(onScreen(a)),
    )
    for (const entry of ordered)
      if (entry.lost && !entry.settled && !entry.starting && wanted(entry)) {
        if (restartingOften()) settle(entry, crashLoop)
        else freshShell(entry)
      }
  }

  // What agents show and the person attaches, and the windows undocked from them: kept in
  // step with the runner, each change the person makes sent once its session exists there.
  const items = createRunnerItems({
    runner: runner.companions,
    listing,
    latest: () => latest,
    ready: (sessionId) => sessionById(sessionId) ?? created,
    // A terminal this window created exists on the runner once its create answered.
    terminalReady: (terminalId) => entries.get(terminalId)?.ready ?? created,
    call: (operation, done) => track(untilAnswered(operation, { done })),
    dispatch: (actions) => dispatch(actions),
    consume,
  })
  // The messages between their agents, followed once each terminal's shell is there.
  const messages = createRunnerMessages(
    {
      watch: (terminalId) => runner.messages.watch(terminalId),
      rings: (terminalId, since) => runner.messages.rings(terminalId, since),
      pause: (paused) => runner.messages.pause(paused),
      release: (thread) => runner.messages.release(thread),
      stop: (thread) => runner.messages.stop(thread),
    },
    track,
  )
  const {
    take: takeSettings,
    followAgents,
    stopAgents,
    novaDownload,
    ...switches
  } = runnerSwitches(
    {
      agents: runner.agents,
      ...(typeof runner.supports === "function" && { supports: runner.supports.bind(runner) }),
      ...(runner.forges && { forges: runner.forges }),
      settings: {
        set: (change) => runner.settings.set(stamping ? { ...change, at: now() } : change),
      },
    },
    options,
    track,
  )
  // Whether the runner has the call, as one from before it has none: the shipping gate's
  // standing permits are neither shown nor taken back there.
  const takeBack = takeBackCall(runner)
  const conversations = createRunnerConversations(
    {
      detail: (terminalId) => runner.agents.detail(terminalId),
      slice: (terminalId, screen) => runner.agents.slice(terminalId, screen),
      transcript: (terminalId, actor) => runner.agents.transcript(terminalId, actor),
      transcriptImage: (terminalId, image) => runner.agents.transcriptImage(terminalId, image),
      prompt: (terminalId, text, given) => runner.agents.prompt(terminalId, text, given),
      upload: (terminalId, file) => runner.terminals.upload(terminalId, file),
      interrupt: (terminalId, given) => runner.agents.interrupt(terminalId, given),
      keys: (terminalId, keys) => runner.agents.keys(terminalId, keys),
      takeBox: (terminalId) => runner.agents.takeBox(terminalId),
      putBox: (terminalId, text) => runner.agents.putBox(terminalId, text),
      clearBox: (terminalId, seen) => runner.agents.clearBox(terminalId, seen),
      answer: (terminalId, request, answer) => runner.agents.answer(terminalId, request, answer),
      saveDialog: (terminalId, request) => runner.agents.saveDialog(terminalId, request),
      ...(takeBack && { takeBack }),
    },
    track,
    messages.state,
    () => connected(),
  )
  // The Inbox: built from the terminals' statuses, the messages and the requests of the
  // agents that ask, once the app binds it to its workspace. Every runner backend has it.
  // The person's answer to an approval, from its Inbox entry or its dialog.
  // The requests the person answered whose answer is still on its way: the runner may send one
  // again meanwhile, raised as its agent asked again, which is answered already.
  const answering = new Set<string>()
  const answerApproval = (requestId: string, approved: boolean, failed?: () => void): void => {
    const shown = approvals.getSnapshot().find((each) => each.requestId === requestId)
    approvals.update((waiting) => waiting.filter((each) => each.requestId !== requestId))
    answering.add(requestId)
    // Sent again while too many calls are in flight, as a quit waits for it. A runner that
    // no longer waits for the answer, as once the link dropped, needs none.
    void track(
      untilAnswered(() => runner.terminals.answerApproval({ requestId, approved }), {
        done: ["NOT_FOUND"],
      }),
    )
      .finally(() => answering.delete(requestId))
      .catch((error: unknown) => {
        if (error instanceof Cancelled) return
        reportCaught(error)
        // Refused, and still waiting on the person: it is theirs to answer again.
        if (shown && lastStatus?.state === "connected") {
          approvals.update((waiting) =>
            waiting.some((each) => each.requestId === requestId) ? waiting : [...waiting, shown],
          )
          failed?.()
        }
      })
  }
  const inbox = createRunnerInbox(
    {
      inbox: runner.inbox,
      detail: (terminalId) => runner.agents.detail(terminalId),
      ...(takeBack && switches.shippingGate && { takeBack, gate: switches.shippingGate.enabled }),
      approvals: { pending: approvals, answer: answerApproval },
      answer: (key, request, answer) => conversations.answer(key, request, answer),
      send: (key, text, sending) => conversations.send(key, text, sending),
      interrupt: async (key) => (await conversations.interrupt(key)).words,
      release: messages.release,
      stop: messages.stop,
    },
    messages.state,
    {
      track,
      history: options.inboxHistory ?? [],
      status: () => runner.watch(),
      saveHistory: (rows) => {
        // A row too long for the runner to keep is not kept, whatever the rest are.
        const kept = rows.filter((row) => row.length <= maxInboxHistoryLength)
        void track(runner.settings.set({ inboxHistory: kept.slice(-maxInboxHistoryRows) })).catch(
          reportCaught,
        )
      },
    },
  )
  // The chat answers a dialog too: the Inbox entry it resolves says what with.
  const answeringChat: typeof conversations = {
    ...conversations,
    answer: (key, requestId, answer) => {
      const request = conversations
        .conversation(key)
        .getSnapshot()
        .requests.find((each) => each.id === requestId)
      if (request) inbox.answered(requestId, request, answer)
      return conversations.answer(key, requestId, answer)
    },
    // A permit the chat takes back resolves its Inbox entry as taken back, not as lapsed.
    ...(conversations.takeBack && {
      takeBack: (key, permit) => {
        inbox.takenBack(key.terminalId, permit)
        return conversations.takeBack!(key, permit).catch((error: unknown) => {
          inbox.takenBack(key.terminalId, permit, true)
          throw error
        })
      },
    }),
  }
  // The person's order of the Inbox's entries and their snoozes: shown at once, kept by the
  // runner (`fitted`).
  const inboxOrder = options.inboxOrder && createStore(options.inboxOrder)
  // Both follow another device's as the runner tells (`settings.watch`); a change of this
  // one's own under way stands until it is sent.
  let takeSnoozes: ((keys: readonly string[]) => void) | undefined
  let ordering = 0
  let snoozing = 0
  const snoozable = (shown: Inbox): Inbox =>
    options.inboxSnoozed
      ? withSnoozes(
          shown,
          options.inboxSnoozed,
          (ids) => {
            snoozing += 1
            void track(runner.settings.set({ inboxSnoozed: fitted(ids) }))
              .catch(() => {})
              .finally(() => (snoozing -= 1))
          },
          (take) => (takeSnoozes = take),
        )
      : shown
  const takeInbox = (settings: {
    readonly inboxOrder: readonly string[]
    readonly inboxSnoozed: readonly string[]
  }): void => {
    if (inboxOrder && ordering === 0) {
      const order = inboxOrder.getSnapshot()
      if (order.join("\n") !== settings.inboxOrder.join("\n"))
        inboxOrder.update(() => settings.inboxOrder)
    }
    if (snoozing === 0) takeSnoozes?.(settings.inboxSnoozed)
  }
  // The voice input addon, followed from `start` like the messages.
  const voice = createRunnerVoice(runner.voice, track)
  // Murmur, followed the same way.
  const murmur = createRunnerMurmur(runner.murmur, track)
  // History, followed the same way.
  const history = createRunnerHistory(runner.history, track)
  // Works, read once at the start and followed while the Worktrees panel is watched.
  const supports = (call: Parameters<typeof runner.supports>[0]) => () =>
    typeof (runner as Partial<typeof runner>).supports === "function" && runner.supports(call)
  const works = createRunnerWorks(
    {
      ...runner.works,
      // Kept for the closes that follow at once, each telling the runner its own.
      answerLeaving: async (answers) => {
        for (const { terminalId } of answers)
          said.set(
            terminalId,
            answers.filter((each) => each.terminalId === terminalId),
          )
      },
    },
    track,
    supports("works.origins"),
    supports("works.leaving"),
  )
  // The agents' account limits, followed from `start` where the runner reads them.
  const accounts = createRunnerAccounts(runner)
  let following = false
  // Follows a terminal's messages once the runner has it: it answers "not found" before
  // then. Called whenever a shell is created or started afresh.
  const followWhenReady = (entry: RunnerEntry): void => {
    const { ready } = entry
    void ready.then((ok) => {
      if (!ok || !following || entry.closed || entry.ready !== ready) return
      messages.follow(entry.key)
      conversations.ready(entry.key)
    })
  }

  const registry = createTerminalRegistry<RunnerEntry>({
    open: (key, terminal: TerminalMetadata, added) => {
      // One the runner reported first already exists there.
      const reported = adopted.get(key.terminalId)
      adopted.delete(key.terminalId)
      const isNew = added && !reported
      const lost = reported ? !reported.started : !isNew && lostAtStart.has(key.terminalId)
      const entry: RunnerEntry = {
        key,
        ready: Promise.resolve(!lost),
        lost,
        starting: false,
        run: reported ? reported.run : isNew ? undefined : runs.get(key.terminalId),
        floor: 0,
        size: defaultSize,
        ...revival(),
        confirmed: !isNew && !lost,
        confirmedIn: -1,
        requested: false,
        settled: restartable(terminal),
        seen: 0,
        dwell: undefined,
        closed: false,
        attachment: undefined,
        status: terminal,
        process: terminal.process,
        argv: terminal.argv,
      }
      if (isNew) entry.ready = createTerminal(entry)
      entries.set(key.terminalId, entry)
      // What the runner reported of its agent comes with it; it says nothing again until
      // it changes.
      if (reported) noteUsage(entry, terminalActivity(reported, quickExitMs).usage)
      followWhenReady(entry)
      return entry
    },
    // Moved to another session: the same shell carries on, filed under its new key, and
    // what follows its messages and usage follows it there.
    move: (entry, from, to) => {
      entry.key = to
      // Once this commit is done, as for a close: what the stores tell their readers never
      // stands inside it.
      queueMicrotask(() => {
        // Its usage goes with it, unless the agent has reported anew under the new key.
        const held = telemetry.getSnapshot()
        const at = (key: typeof from) => held[`${key.projectId}/${key.workspaceSessionId}`]
        const carried = at(from)?.[from.terminalId]
        if (carried && !at(entry.key)?.[entry.key.terminalId]) noteUsage(entry, carried)
        noteUsage({ ...entry, key: from }, undefined)
        messages.unfollow(from)
        conversations.moved(entry.key)
        followWhenReady(entry)
      })
      return entry
    },
    close: (entry, key) => {
      entry.closed = true
      clearTimeout(entry.dwell)
      unhold(entry)
      // Left out of a project read again, a terminal is gone or filed elsewhere now, not
      // closed here: its shell, if it lives, is not ours to end, and its new entry stays.
      if (!reading) closedHere.add(key.terminalId)
      if (entries.get(key.terminalId) === entry) entries.delete(key.terminalId)
      // A removed project's terminals are closed by the runner, as it removes the project.
      // A deleted session's are too, as it removes the session.
      // One the runner reported gone was closed there.
      const ended = endedThere.delete(key.terminalId)
      if (
        !reading &&
        !ended &&
        !removedProjects.has(key.projectId) &&
        !removedSessions.has(key.workspaceSessionId)
      )
        void track(endShell(entry))
      // After the shell's end is under way, and once this commit is done: what it tells
      // its stores' readers, who may start a transaction of their own, as the companion's
      // messages do, must never stand between a close and the runner.
      queueMicrotask(() => {
        noteUsage(entry, undefined)
        messages.unfollow(key)
      })
      checkBoot()
    },
  })

  // Sends what changed and resolves once the runner has all of it and every create this window
  // started has landed, within a few seconds, as before another window reads a project: a read
  // over a terminal still being created would drop it from the layout.
  const settleSaves = async (): Promise<void> => {
    const landed = (async () => {
      await saves.settle()
      // eslint-disable-next-line no-await-in-loop -- Work started meanwhile is waited for too.
      while (pending.size) await Promise.allSettled(pending)
    })()
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      landed,
      new Promise<void>((resolve) => (timer = setTimeout(resolve, settleLimitMs))),
    ])
    clearTimeout(timer)
  }
  const listedStates = listing.flatMap(({ sessions: listed }) =>
    listed.flatMap(({ session }) =>
      session.state === null
        ? []
        : [
            [
              session.id,
              { state: session.state, visitedAt: session.visitedAt, revision: session.revision },
            ] as const,
          ],
    ),
  )
  // The runner's settings and the person's preferences as another client changes them, where
  // the runner tells (`settings.watch`, `preferences.watch`).
  const has = (
    path:
      | "computer.watch"
      | "computer.stop"
      | "settings.watch"
      | "preferences.get"
      | "machines.list"
      | "listener.get"
      | "tunnel.get"
      | "tunnel.watch"
      | "server.state",
  ): boolean =>
    typeof (runner as Partial<typeof runner>).supports === "function" && runner.supports(path)
  const computer =
    runner.computer && has("computer.watch") && has("computer.stop")
      ? runnerComputer(runner.computer)
      : undefined
  let settingsStream: AsyncIterableIterator<unknown> | undefined
  const followSettings = (): void => {
    if (settingsStream || !has("settings.watch")) return
    const changes = runner.settings.watch()
    settingsStream = changes
    void consume(changes, (settings) => {
      if (settingsStream !== changes) return
      takeSettings(settings)
      takeInbox(settings)
      for (const tap of settingsTaps) tap(settings)
    })
  }
  // The composite over several runners reads the settings too (runners/person.ts), and has
  // the person's changes of them carry when they were made here (`stamp`).
  const settingsTaps = new Set<(settings: RunnerSettingsState) => void>()
  const stopSettings = (): void => {
    const ended = settingsStream
    settingsStream = undefined
    void ended?.return?.()?.catch(() => {})
  }
  // The runners this one is linked to, from revision 35.
  const machineLinks =
    options.machineLinks !== false && runner.machines && has("machines.list")
      ? createRunnerMachineLinks(
          runner.machines,
          track,
          runner.listener && has("listener.get") ? runner.listener : undefined,
          runner.tunnel && has("tunnel.get")
            ? { calls: runner.tunnel, watches: has("tunnel.watch") }
            : undefined,
          runner.supports,
        )
      : undefined
  // A server's updates (revision 49): the own runner's where it's a server, and the linked ones
  // its machines list tells.
  const serverUpdates =
    runner.server && has("server.state")
      ? createRunnerServerUpdates({
          own: runner.server,
          linked: machineLinks?.servers ?? createStore<Readonly<Record<string, ServerUpdate>>>({}),
        })
      : undefined
  const person =
    runner.preferences && has("preferences.get")
      ? runnerPreferences(runner as Pick<Runner, "preferences">, track)
      : undefined
  // Sessions shared with the runner's other clients: this one's changes as patches, theirs as
  // they arrive (sessions/sharing.ts).
  // How what another client made opens here, where it has no view of its own: as this
  // window's open session is shown.
  const seedDefaults = () => {
    const project = latest?.projects.find(({ id }) => id === latest?.activeProjectId)
    const shown = project?.history.find(({ id }) => id === project.activeSessionId)?.state
    return {
      view: shown?.view ?? ("grid" as const),
      windowedView: shown?.windowedView ?? ("grid" as const),
      now: now(),
    }
  }
  // A session another client made in a project this window holds: listed here, unopened, as
  // the runner has it, and never created again; its terminals the runner already told of
  // join it, as those of a session this window knew do.
  const arrive = (session: RunnerSession): boolean => {
    const project = latest?.projects.find(({ id }) => id === session.projectId)
    // A session in a project another runner keeps the record of is that runner's to lay in.
    if (!project || !records(project.id) || removedSessions.has(session.id)) return false
    if (project.history.some(({ id }) => id === session.id)) return false
    asked.add(session.id)
    sessions.set(session.id, created)
    const listed: RunnerListing = [
      {
        project: { id: project.id, name: project.name, cwd: project.directory, pinned: false },
        sessions: [{ session, terminals: [] }],
      },
    ]
    const seeded = runnerSeed(listed, quickExitMs).projects[0]
    const made = seeded && projectFromSeed(seeded, seedDefaults()).history[0]
    if (!made) return false
    dispatch([{ type: "session/arrived", projectId: project.id, session: made }])
    queueMicrotask(() => {
      for (const summary of runnerSummaries.values())
        if (summary.sessionId === session.id) adopt(summary)
    })
    return true
  }
  // Who hears how the runner has the projects arranged, as another client arranges them.
  const arrangedListeners = new Set<(arrangement: ProjectArrangement) => void>()
  // Tour runs being prepared from this window, and the projects feed while it's followed.
  let tourPreparing = 0
  let liveProjects: ReturnType<typeof followProjects> | undefined
  const sharing = createSessionSharing({
    runner,
    saves: () => saves,
    latest: () => latest,
    dispatch: (actions) => dispatch(actions),
    track,
    arrive,
    now,
  })
  // Every changed session is sent after a quiet spell, or at once on pagehide.
  const saves = createSessionSaves({
    save: sharing.save,
    ready: sessionById,
    // A host saves no layout of a project another runner keeps the record of.
    latest: () => latest && recorded(latest),
    track,
    halted: () => halted,
    delay: saveDelay,
    saved: listedStates,
  })
  // What the runner held of every session as this window loaded.
  sharing.listed(listing.flatMap(({ sessions: listed }) => listed.map(({ session }) => session)))
  const { flush } = saves
  // Whether the first commit, which renders the page, has happened.
  let initialized = false

  // Whether the commit under way puts a project the runner holds in place of this window's copy.
  let reading = false

  const commit: Backend["commit"] = (workspace, actions) => {
    const initial = !initialized
    initialized = true
    latest = workspace
    // A late backend started before the page's first commit joins once it knows the page.
    if (!joined) queueMicrotask(join)
    reading = actions.some((action) => action.type === "project/sync")
    for (const project of workspace.projects) {
      if (!asked.has(project.id)) void projectReady(project)
      for (const session of project.history)
        if (!asked.has(session.id)) void sessionReady(project, session)
    }
    // The reducer keeps the last project, so only one gone from the workspace is removed.
    const removed = actions.flatMap((action) =>
      action.type === "project/remove" &&
      !workspace.projects.some((project) => project.id === action.projectId)
        ? [action.projectId]
        : [],
    )
    for (const projectId of removed) removedProjects.add(projectId)
    // The same for a session, which the reducer keeps as its project's last.
    const deleted = actions.flatMap((action) =>
      action.type === "session/remove" &&
      workspace.projects.some(
        (project) =>
          project.id === action.projectId &&
          !project.history.some((session) => session.id === action.workspaceSessionId),
      )
        ? [action.workspaceSessionId]
        : [],
    )
    for (const sessionId of deleted) removedSessions.add(sessionId)
    // What another client removed is gone on the runner already, its terminals closed there:
    // nothing of it is closed or removed again from here.
    for (const action of actions) {
      if (action.type === "project/gone") removedProjects.add(action.projectId)
      if (action.type === "session/gone") removedSessions.add(action.workspaceSessionId)
    }
    registry.reconcile(workspace, actions)
    reading = false
    // Only the backend that writes a project's record removes, renames or arranges it there.
    for (const projectId of removed) if (records(projectId)) void removeOnRunner(projectId)
    for (const action of actions)
      if (
        action.type === "session/remove" &&
        deleted.includes(action.workspaceSessionId) &&
        records(action.projectId)
      )
        void removeSessionOnRunner(action.workspaceSessionId)
    // The person's renames and arrangements of sessions, as the workspace has them now.
    for (const action of actions) {
      if (action.type !== "session/rename" && action.type !== "session/move") continue
      if (!records(action.projectId)) continue
      const project = workspace.projects.find((each) => each.id === action.projectId)
      const session = project?.history.find((each) => each.id === action.workspaceSessionId)
      if (!project || !session) continue
      if (action.type === "session/rename") void track(renameSessionOnRunner(project, session))
      else void track(arrangeOnRunner(project))
    }
    saves.note(recorded(workspace))
    sharing.seen(
      initial,
      actions.flatMap((action) => (action.type === "project/sync" ? [action.project.id] : [])),
    )
    // What the person did to items and windows, renames of windows among it.
    items.commit(actions)
    for (const action of actions) {
      // The person's renames go to the runner, which owns every terminal's title.
      if (action.type === "terminal/rename" && !items.holdsWindow(action.target, action.terminalId))
        void track(renameOnRunner({ ...action.target, terminalId: action.terminalId }, action.name))
    }
    // The first commit renders the page and must start nothing; `start` covers it.
    // Reviving reports to the store, which cannot take a transaction inside its
    // commit, so it runs once the commit is done.
    if (!initial) queueMicrotask(reviveOnScreen)
  }

  // Reads a project from the runner again, as a window that takes it on from another holds
  // what the runner has now rather than the copy it loaded: what it keeps of the runner's terminals
  // and sessions is brought up to date, and the project is handed back as a seed, for the page to
  // put in place (`project/sync`). Undefined for a project the runner no longer has.
  const syncProject: NonNullable<Backend["syncProject"]> = async (projectId) => {
    // What this window has yet to send or create is not read over.
    await settleSaves()
    const project = (await runner.projects.list()).find((each) => each.id === projectId)
    if (!project || halted) return undefined
    const entry = await listProject(runner, project, newId, now, records(project.id))
    // A host with no session of the project here has nothing of it to lay in.
    if (!entry?.sessions.length || halted) return undefined
    const one: RunnerListing = [entry]
    const terminals = entry.sessions.flatMap((each) => each.terminals)
    for (const { id } of terminals) lostAtStart.delete(id)
    for (const id of lostTerminals(one)) lostAtStart.add(id)
    for (const [id, run] of terminalRuns(one)) runs.set(id, run)
    for (const summary of terminals) runnerSummaries.set(summary.id, summary)
    telemetry.update((held) => ({ ...held, ...runnerTelemetry(one, quickExitMs) }))
    // It and its sessions exist on the runner: nothing creates them.
    asked.add(project.id)
    projects.set(project.id, created)
    for (const { session } of entry.sessions) {
      asked.add(session.id)
      sessions.set(session.id, created)
    }
    sharing.listed(entry.sessions.map(({ session }) => session))
    return runnerSeed(one, quickExitMs).projects[0]
  }

  const runtime: SurfaceRuntime = {
    entry: (key) => registry.get(key)?.entry,
    resized: (key, size) => {
      const entry = registry.get(key)?.entry
      if (entry) entry.size = size
    },
    elsewhere: (key) => {
      const entry = registry.get(key)?.entry
      if (!entry || entry.closed || entry.elsewhere) return
      entry.elsewhere = true
      dispatch(statusAction(entry, openElsewhere))
    },
    attached: (key, attachment) => {
      const entry = registry.get(key)?.entry
      if (entry) entry.attachment = attachment
      // It was open in another window until now: its own status comes back.
      if (entry?.elsewhere) {
        entry.elsewhere = false
        const summary = runnerSummaries.get(key.terminalId)
        const back = summary && terminalActivity(summary, quickExitMs).status
        if (back && back !== "clean") dispatch(statusAction(entry, back))
      }
      return () => {
        if (entry?.attachment === attachment) entry.attachment = undefined
      }
    },
    attach: (terminalId) =>
      runner.terminals.attach(
        terminalId,
        runner.supports("terminals.controls") ? { mode: "control-else-observe" } : undefined,
      ),
    observes: () => runner.supports("terminals.controls"),
    upload: (terminalId, file) => track(runner.terminals.upload(terminalId, file)),
    connected,
    lost: (key, error) => {
      const entry = registry.get(key)?.entry
      if (!entry) return
      if (hasCode(error, "TERMINAL_NOT_FOUND")) return markLost(entry)
      const status = lostStatus(error)
      if (status) settle(entry, status)
    },
    exited: (key, exit) => {
      const entry = registry.get(key)?.entry
      if (!entry || entry.closed || entry.settled || entry.starting) return
      const status = exitStatus(exit, quickExitMs)
      if (status === "clean")
        return dispatch([
          { type: "terminal/close", target: target(key), terminalId: key.terminalId },
        ])
      settle(entry, status)
    },
    restart: (key) => {
      const entry = registry.get(key)?.entry
      // The person's Enter: a wake it starts is looked at.
      if (entry?.settled) freshShell(entry, { seen: true })
    },
    connection,
    track,
    screen: boot.screen,
    seen: (key) => {
      const entry = registry.get(key)?.entry
      if (!entry) return () => {}
      entry.seen += 1
      if (entry.seen === 1) tellSight()
      wake(entry)
      let released = false
      return () => {
        if (released) return
        released = true
        entry.seen -= 1
        if (entry.seen > 0) return
        tellSight()
        clearTimeout(entry.dwell)
        entry.dwell = undefined
      }
    },
    // A shown project is told only where the app opens project windows.
    sharing: () => shownProject !== null,
    shown: (key) => {
      const entry = registry.get(key)?.entry
      return entry !== undefined && !entry.closed && onScreen(entry)
    },
  }

  // What a backend that joins a rendered page lays in of its listing as it first starts: a
  // project the page lacks whole, a session it lacks in a project it has, and its terminals in
  // a session it has, as terminals the runner holds (`adopt`), never made again. Once only, and
  // only once the page's workspace is known (the first commit): what the runner says after
  // comes as it does for any backend. The page is the part of it the composite hands this
  // backend, so a project another runner owns is the composite's to keep or drop.
  let joined = !options.late
  const join = (): void => {
    if (joined || !latest || !sink) return
    joined = true
    const held = latest.projects
    const synced: BackendAction[] = []
    for (const listed of seed.projects) {
      const project = projectFromSeed(listed, seedDefaults())
      const there = held.find(({ id }) => id === listed.id)
      if (!there) synced.push({ type: "project/sync", project })
      else
        for (const session of project.history)
          if (!there.history.some(({ id }) => id === session.id))
            synced.push({ type: "session/arrived", projectId: project.id, session })
    }
    const shown = new Set(
      held.flatMap((project) =>
        project.history.flatMap(({ state }) => state.roster.terminals.map(({ id }) => id)),
      ),
    )
    for (const summary of runnerSummaries.values()) if (!shown.has(summary.id)) adopt(summary)
    dispatch(synced)
  }
  const start: NonNullable<Backend["start"]> = (next) => {
    sink = next
    halted = false
    join()
    let live = true
    // Terminals the runner reported since its last `synced`, which lists them all.
    const reported = new Set<string>()
    const onChange = (change: TerminalWatchItem): void => {
      if (!live) return
      // A fresh sequence lists every terminal again before its `synced`: start a round.
      if (change.type === "reset") {
        reported.clear()
        round += 1
        return
      }
      if (change.type === "removed") {
        closedPending.delete(change.terminalId)
        runnerSummaries.delete(change.terminalId)
        // Closed, as by another window: it is gone from its session here too, and its shell, gone
        // on the runner already, isn't ended again from here.
        const entry = entries.get(change.terminalId)
        if (entry && !entry.closed) endedThere.add(change.terminalId)
        if (entry && !entry.closed)
          dispatch([
            { type: "terminal/close", target: target(entry.key), terminalId: change.terminalId },
          ])
        // Gone for good there, so nothing more is said of it.
        closedHere.delete(change.terminalId)
        runnerTitles.delete(change.terminalId)
        runnerSources.delete(change.terminalId)
        return
      }
      if (change.type === "changed") {
        const summary = change.terminal
        const entry = entries.get(summary.id)
        reported.add(summary.id)
        runnerSummaries.set(summary.id, summary)
        // Closed here, and still running there with no close on its way: closed again.
        const closed = closedPending.get(summary.id)
        if (!entry && closed && !closed.closing)
          return void track(endShell(closed.entry, closed.answers))
        if (!entry) return void adopt(summary)
        if (entry.closed) return
        if (!entry.confirmed) entry.confirmedIn = round
        entry.confirmed = true
        // A shell the runner started on its own while no client was connected, as one an
        // agent's message woke: the listing brings it as started, and it is no longer lost.
        if (summary.started && entry.lost && !entry.starting) {
          entry.lost = false
          entry.ready = Promise.resolve(true)
          clearTimeout(entry.dwell)
          entry.dwell = undefined
          followWhenReady(entry)
          checkBoot()
        }
        // Moved to another session, as the person asked here or in another window: it goes
        // there with its shell, under its new key, before what else it says applies.
        if (summary.sessionId !== entry.key.workspaceSessionId) moveEntry(entry, summary)
        dispatch([
          ...factActions(entry, summary),
          ...(summary.started ? activityActions(entry, summary) : []),
        ])
        // Kept without a shell, as once its exited record was let go: it needs a fresh one.
        if (summary.started || entry.starting) return
        if (!entry.lost) return markLost(entry)
        const asleep = sleeper(summary)
        if (asleep) {
          // Asleep, whatever it showed before, even a crash whose record the runner let go:
          // it wakes if a surface wants it, or a message does.
          // Its standing report too, which changes while it sleeps.
          if (!sameStatus(entry.status, asleep) || entry.settled) sleep(entry, asleep)
        } else if (entry.settled) return
        else if (entry.status.state === "sleeping" || restingOf(entry)) {
          // Woken by the runner (a message came for it): the summary alone changes nothing
          // here, so the fresh shell starts from this report.
          if (restartingOften()) settle(entry, crashLoop)
          else freshShell(entry)
        }
        return
      }
      // Terminals confirmed during this round may have been created after the runner
      // listed its terminals for it, so only earlier ones can be missing.
      const ended = [...entries.values()].filter(
        (entry) =>
          entry.confirmed && entry.confirmedIn < round && !reported.has(entry.key.terminalId),
      )
      for (const [terminalId, close] of closedPending)
        if (!close.closing && !reported.has(terminalId)) closedPending.delete(terminalId)
      for (const terminalId of runnerSummaries.keys())
        if (!reported.has(terminalId)) runnerSummaries.delete(terminalId)
      reported.clear()
      round += 1
      for (const entry of ended) markLost(entry)
    }
    const onStatus = (status: WireStatus): void => {
      if (!live) return
      lastStatus = status
      // What waits is cleared while the link is down, as nothing can be answered then: the
      // runner keeps a client's approval requests and sends them again once one follows.
      if (status.state !== "connected")
        approvals.update((waiting) => (waiting.length ? [] : waiting))
      showConnection()
      noteRunner(status)
      if (status.state === "connected") {
        saves.schedule()
        inUse.connected()
        showing.connected()
        inSight.connected()
      }
    }
    const changes = runner.terminals.watch()
    const statuses = runner.watch()
    const requests = runner.terminals.requests()
    const approvalChanges = runner.terminals.approvals()
    const looks = runner.companions.looks()
    const stopWakes = wakes.follow()
    // Each request goes to the app, which adds the terminal and answers once.
    const onRequest = (request: TerminalRequest): void => {
      if (!live) return
      let answered = false
      const answer = (result: Parameters<typeof answerRequest>[1]): void => {
        if (answered) return
        answered = true
        void track(answerRequest(request, result))
      }
      // The app adds the terminal as it is asked to, so it is created for this request.
      opening = request.requestId
      try {
        next.open({
          from: request.from,
          directory: request.cwd,
          ...(request.command !== undefined && { command: request.command }),
          focus: request.focus,
          answer,
        })
      } catch (error) {
        // The agent hears at once rather than wait out its time limit; the stream goes on. A
        // terminal the app added before it threw may well start, so the answer follows it.
        const added = [...launches].find(([, launch]) => launch.requestId === request.requestId)
        answer(
          added
            ? { terminalId: added[0] }
            : {
                reason: launchFailure({
                  ...(request.command !== undefined && { command: request.command }),
                }),
              },
        )
        throw error
      } finally {
        opening = undefined
      }
    }
    // An agent's look at a page is answered with a picture of it, or why there is none; one the
    // runner no longer waits for needs no answer.
    const onLook = (look: PageLook): void => {
      if (!live) return
      void track(
        answerLook(look, {
          fresh: options.pageLook,
          ...(options.elsewhere && { servedOn: options.elsewhere }),
        })
          .then((answer) => runner.companions.answerLook(answer))
          .catch(() => {}),
      )
    }
    // A request waits on the person until they answer or the runner takes it back.
    const onApproval = (item: RunnerApproval): void => {
      if (!live) return
      // One still on its way as the link dropped is sent again once a client follows: not now.
      if (item.type === "request" && lastStatus && lastStatus.state !== "connected") return
      // One the person answered, raised again before the runner had the answer: answered.
      if (item.type === "request" && answering.has(item.requestId)) return
      if (item.type === "withdrawn") {
        approvals.update((waiting) => waiting.filter((each) => each.requestId !== item.requestId))
        return
      }
      // A runner before revision 56 asks only in the dialog, and says nothing of when.
      const approval: Approval = {
        requestId: item.requestId,
        from: item.from,
        terminalId: item.terminalId,
        action:
          item.action.type === "computer" && options.elsewhere
            ? { type: "computer", machine: options.elsewhere() }
            : item.action,
        stage: item.stage ?? "confirm",
        ...(item.why !== undefined && { why: item.why }),
        at: item.at ?? now(),
      }
      // The same request again is raised to the dialog: it keeps its place.
      approvals.update((waiting) =>
        waiting.some((each) => each.requestId === item.requestId)
          ? waiting.map((each) => (each.requestId === item.requestId ? approval : each))
          : [...waiting, approval],
      )
    }
    // What a stop cut off, or the runner refused, is asked for again.
    for (const project of latest?.projects ?? [])
      for (const session of project.history) void sessionReady(project, session)
    for (const [entry, launch] of cutOff) {
      if (entry.closed) continue
      // The agent that asked for it heard it didn't open: it goes.
      if (launch?.requestId !== undefined) {
        dispatch([
          { type: "terminal/close", target: target(entry.key), terminalId: entry.key.terminalId },
        ])
        continue
      }
      entry.ready = createTerminal(entry, launch)
      reviveSurface(entry)
      followWhenReady(entry)
    }
    cutOff.clear()
    reviveOnScreen()
    boot.begin([...entries.values()].filter(onScreen).map((entry) => entry.key.terminalId))
    // What the runner keeps of shells that exited cleanly while the app was away.
    for (const terminalId of leftovers.splice(0))
      void track(
        untilAnswered(() => runner.terminals.close(terminalId), {
          done: ["TERMINAL_NOT_FOUND", "NOT_FOUND"],
        }).catch(() => {}),
      )
    void consume(changes, onChange)
    const stopItems = items.watch()
    void consume(statuses, onStatus)
    void consume(requests, onRequest)
    void consume(approvalChanges, onApproval)
    void consume(looks, onLook)
    following = true
    for (const entry of entries.values()) if (!entry.closed) followWhenReady(entry)
    voice.follow()
    murmur.follow()
    computer?.follow()
    history.follow()
    works.readOnce()
    inbox.follow()
    sharing.follow()
    liveProjects = followProjects({
      runner,
      latest: () => latest,
      dispatch,
      now,
      holding: () => tourPreparing > 0,
      read: async (projectId) => {
        const read = await syncProject(projectId)
        return read && projectFromSeed(read, seedDefaults())
      },
      removedHere: (projectId) => removedProjects.has(projectId),
      arranged: (arrangement) => {
        for (const listener of arrangedListeners) listener(arrangement)
      },
      sessionsArranged: sharing.arranged,
      listed: listing.map(({ project }) => project.id),
    })
    followSettings()
    followAgents()
    accounts.follow()
    person?.follow()
    machineLinks?.follow()
    serverUpdates?.follow()
    window.addEventListener("pagehide", flush)
    // The app waits for these saves, removals and closes before a close or quit can end
    // the shells, so they name what still runs.
    const stopQuit = options.beforeQuit?.(beforeQuit)
    return () => {
      live = false
      if (sink === next) sink = undefined
      // What waits to show is let go: the next start's listing reports it again.
      for (const entry of entries.values()) unhold(entry)
      void changes.return?.()
      void statuses.return?.()
      void requests.return?.()
      void approvalChanges.return?.()
      void looks.return?.()
      stopWakes()
      approvals.update(() => [])
      window.removeEventListener("pagehide", flush)
      stopQuit?.()
      following = false
      stopItems()
      messages.end()
      conversations.stop()
      inbox.end()
      voice.stop()
      murmur.stop()
      computer?.end()
      history.stop()
      works.stop()
      sharing.stop()
      liveProjects?.stop()
      liveProjects = undefined
      stopSettings()
      stopAgents()
      accounts.stop()
      person?.stop()
      machineLinks?.stop()
      serverUpdates?.stop()
      // The last changes are saved; nothing retries after this.
      flush()
      halted = true
    }
  }

  const screenOptions = screensOptions(runtime, {
    theme: options.theme,
    messages: messages.state,
    elsewhere: options.elsewhere !== undefined,
  })
  const screens = createTerminalScreens(screenOptions)
  const backend: Backend = {
    seed,
    newTerminal: ({ directory, launch, title, closed }) => {
      const terminal = startingTerminal(newId(), directory, title)
      if (title !== undefined) titles.set(terminal.id, title)
      if (closed !== undefined) launches.set(terminal.id, { cwd: directory, closed })
      else if (launch)
        launches.set(terminal.id, {
          cwd: directory,
          ...(launch.command !== undefined && { command: launch.command }),
          ...(opening !== undefined && { requestId: opening }),
        })
      return terminal
    },
    commit,
    mountTerminal: createTerminalMount(screens, runtime.seen),
    setFont: screens.setFont,
    telemetry,
    accountLimits: accounts.readings,
    voice: voice.voice,
    murmur: murmur.murmur,
    ...(computer && { computer: computer.port }),
    typeInto: screens.typeInto,
    observing: screens.observing,
    takeControl: screens.take,
    activeTerminal: inUse.report,
    showingProject: (projectId, others) => {
      // A project this window stops showing is let go of at once where another window may take
      // it over: its screens detach, so that window can control its terminals, rather than the
      // screens parking and keeping control for seconds or minutes. Alone, they stay warm.
      if (
        others === true &&
        projectId !== null &&
        shownProject !== null &&
        shownProject !== projectId
      )
        screens.release((key) => key.projectId === shownProject)
      shownProject = projectId
      showing.report(projectId)
    },
    syncProject,
    start,
    companions: createRunnerCompanions(runner.companions, {
      openInFileManager: options.openInFileManager,
      livePages: options.livePages === true,
      ...(options.elsewhere && { servedOn: options.elsewhere }),
      ...(options.pagePicture ? { picture: options.pagePicture } : {}),
      ...(options.pagePhone ? { phone: options.pagePhone } : {}),
      ...(options.pageZoom ? { zoom: options.pageZoom } : {}),
      inOrder: items.inOrder,
    }),
    messages,
    conversations: answeringChat,
    inbox: snoozable(
      inboxOrder
        ? {
            ...inbox,
            order: inboxOrder,
            arrange: (keys) => {
              const kept = trimmed(keys, new Set(inbox.state.getSnapshot().items.map(entryKey)))
              inboxOrder.update(() => kept)
              ordering += 1
              void track(runner.settings.set({ inboxOrder: fitted(kept) }))
                .catch(() => {})
                .finally(() => (ordering -= 1))
            },
          }
        : inbox,
    ),
    approvals: {
      pending: approvals,
      // The dialog's answer: the Inbox entry it resolves says how it ended.
      answer: (requestId, approved) => {
        inbox.approved(requestId, approved)
        answerApproval(requestId, approved, () => inbox.approved(requestId, approved, true))
      },
    },
    wakes: wakes.wakes,
    releaseLead: ({ terminalId }) => {
      void track(
        untilAnswered(() => runner.terminals.release(terminalId), {
          done: ["TERMINAL_NOT_FOUND", "NOT_FOUND"],
        }),
      ).catch(() => {})
    },
    // After the projects the person just added exist on the runner, or the arrangement
    // would name ones it doesn't have yet.
    arranged: (listener) => {
      arrangedListeners.add(listener)
      return () => void arrangedListeners.delete(listener)
    },
    arrange: (arrangement) =>
      track(
        Promise.allSettled(projects.values()).then(async () => {
          await untilAnswered(() => runner.projects.arrange(arrangement))
        }),
      ),
    files: createRunnerFiles(
      runner.projects,
      (path) =>
        typeof (runner as Partial<typeof runner>).supports !== "function" || runner.supports(path),
    ),
    history: history.history,
    // Once the session it goes to exists on the runner, as one the person just made does
    // after a moment; the runner's `changed` then moves it here (`moveEntry`).
    moveTerminal: (key, sessionId, undo) =>
      track(
        (async () => {
          await sessionThere(sessionId)
          return runner.terminals.move({
            terminalId: key.terminalId,
            to: { sessionId },
            ...(undo && { handles: undo.handles }),
            ...(undo?.lead !== undefined && { lead: undo.lead }),
          })
        })(),
      ),
    works: works.works,
    resetTitle: (key) => {
      const { terminalId } = key
      if (items.holdsWindow(target(key), terminalId))
        return items.resetWindow(target(key), terminalId)
      // The person's name goes here too, so nothing sends it to the runner again, and a
      // rename still on its way is called off.
      titles.delete(terminalId)
      renamed.delete(terminalId)
      void track(
        untilAnswered(() => runner.terminals.resetTitle(terminalId), {
          done: ["TERMINAL_NOT_FOUND"],
        }),
      ).catch(() => {})
    },
    // An answer of another shape, from a runner that means something else by the call, is none:
    // unavailable, never "nothing busy".
    busyTerminals: (only) =>
      runner.terminals.busy(only).then(
        // Keys a newer runner added are dropped, not taken for another shape.
        (answer) => readTolerantly(busyShells, answer),
        () => undefined,
      ),
    connection,
    crashLoop: { crashes: crashLooping, retry: retryAfterCrashLoop },
    boot: boot.store,
    ...switches,
    ...(person && { preferences: person.preferences }),
    ...(machineLinks && { machineLinks: machineLinks.links }),
    ...(serverUpdates && { serverUpdates: serverUpdates.updates }),
    // Only from a runner with Nova's switch (revision 26), which the tour runs on and is offered
    // with: one before it runs the tour on its own.
    ...(runner.tour &&
      switches.nova && {
        // The tours it removes are this window's to remove, as it opens the new one: the projects
        // feed holds what goes meanwhile, and lets go only of what the run didn't remove.
        tour: runnerTour(
          runner.tour,
          track,
          novaDownload,
          async (work) => {
            tourPreparing += 1
            let removed: readonly string[] = []
            try {
              const run = await work
              removed = run.removed
              return run
            } finally {
              tourPreparing -= 1
              for (const projectId of removed) removedProjects.add(projectId)
              liveProjects?.released()
            }
          },
          // A runner that reports the Help menu's switch (revision 33) has no Nova switch.
          switches.tourHelp !== undefined,
        ),
      }),
    ...(options.pickDirectory ? { pickDirectory: options.pickDirectory } : {}),
    ...(options.showAppearance ? { showAppearance: options.showAppearance } : {}),
    ...(options.showScale ? { showScale: options.showScale } : {}),
    ...(options.keepAwake ? { keepAwake: options.keepAwake } : {}),
    ...(options.keepAwakeFor ? { keepAwakeFor: options.keepAwakeFor } : {}),
    ...(options.keepAwakeHolding ? { keepAwakeHolding: options.keepAwakeHolding } : {}),
    ...(options.notices ? { notices: options.notices } : {}),
    ...(options.badge ? { badge: options.badge } : {}),
    ...(options.windowFocus ? { windowFocus: options.windowFocus } : {}),
    ...(options.projectWindows ? { projectWindows: options.projectWindows } : {}),
    ...(options.windowControls ? { windowControls: options.windowControls } : {}),
    ...(options.screenReader ? { screenReader: options.screenReader } : {}),
    ...(options.panePicture ? { panePicture: options.panePicture } : {}),
    ...(options.updates ? { updates: options.updates } : {}),
    ...(options.version ? { version: options.version } : {}),
    ...(options.openLogs ? { openLogs: options.openLogs } : {}),
    ...(options.thisPhone ? { thisPhone: options.thisPhone } : {}),
    // The app's sender with the runner's routes: asking and the drafts exist only where a
    // draft could then be sent.
    ...(options.feedback
      ? { feedback: runnerFeedback(options.feedback, runner.feedback, track) }
      : {}),
    ...(options.sandbox ? { sandbox: options.sandbox } : {}),
    ...(options.whatsNew ? { whatsNew: options.whatsNew } : {}),
    ...(options.portable ? { portable: options.portable } : {}),
    ...(options.uninstall ? { uninstall: options.uninstall } : {}),
  }
  const busy = (): boolean => saves.busy() || pending.size > 0
  return {
    backend,
    person: {
      stamp: () => {
        stamping = true
      },
      ...(person && { preferences: person.stamped }),
      ...(has("settings.watch") && {
        settings: {
          watch: (listener) => {
            settingsTaps.add(listener)
            return () => settingsTaps.delete(listener)
          },
          set: (change) => track(runner.settings.set(change)),
        },
      }),
      ...(inboxOrder && {
        arrangeInbox: (keys) => {
          const kept = fitted(keys)
          inboxOrder.update(() => kept)
          ordering += 1
          void track(runner.settings.set({ inboxOrder: kept, at: now() }))
            .catch(() => {})
            .finally(() => (ordering -= 1))
        },
      }),
    },
    holds: (key) => registry.get(key) !== undefined,
    restart: runtime.restart,
    seen: runtime.seen,
    idle: async () => {
      while (busy()) {
        flush()
        // eslint-disable-next-line no-await-in-loop -- Settled work may start more.
        await Promise.allSettled(pending)
      }
    },
  }
}

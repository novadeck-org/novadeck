import type { ChatItem, Conversation, Conversations } from "@novadeck/core/conversation"
import type { PortableInstall } from "@novadeck/core/desktop/portable"
import type { SandboxState } from "@novadeck/core/desktop/sandbox"
import type { InboxEntry, InboxSource } from "@novadeck/core/inbox"
import type { Machine } from "@novadeck/core/machines"
import type {
  Approval,
  Approvals,
  Backend,
  BackendSink,
  Notice,
  OwedWake,
  OwedWakes,
} from "@novadeck/core/port"
import { createStore, type Store } from "@novadeck/core/store"
import { terminalKeyOfPath } from "@novadeck/core/types"
import { closeDemoScreens, createDemoBackend } from "@novadeck/demo"
import { createDemoKeepAwake } from "@novadeck/demo-debug/desktop/keep-awake"
import {
  createDemoPortable,
  type DemoPortable,
  type PortableSchedule,
} from "@novadeck/demo-debug/desktop/portable"
import {
  createDemoProjectWindows,
  type DemoProjectWindows,
} from "@novadeck/demo-debug/desktop/project-windows"
import { createDemoSandbox, sampleFix } from "@novadeck/demo-debug/desktop/sandbox"
import {
  portableScenarios,
  updateScenarios,
  type PortableScenarioKey,
  type UpdateScenario,
  type UpdateScenarioKey,
} from "@novadeck/demo-debug/desktop/scenarios"
import { createDemoScreenReader } from "@novadeck/demo-debug/desktop/screen-reader"
import { createDemoUninstall, uninstallScenarios } from "@novadeck/demo-debug/desktop/uninstall"
import { createDemoUpdates } from "@novadeck/demo-debug/desktop/updates"
import {
  clearDemoWindowControls,
  createDemoWindowControls,
  type DemoWindowControls,
} from "@novadeck/demo-debug/desktop/window-controls"
import { isDemoAccounts, type AccountsScenario } from "@novadeck/demo/accounts"
import { addressParams } from "@novadeck/demo/address"
import { demoTurns } from "@novadeck/demo/agents/turns"
import { demoComputer } from "@novadeck/demo/computer"
import { isDemoInbox } from "@novadeck/demo/inbox"
import { demoInboxEntriesAll } from "@novadeck/demo/inbox/fixtures"
import { demoResolved, demoResolvedEntries } from "@novadeck/demo/inbox/resolved"
import { demoLaptop, isDemoMachines } from "@novadeck/demo/machines"
import { isDemoMessages } from "@novadeck/demo/messages"
import { isDemoNova } from "@novadeck/demo/nova"
import { demoTerminalId } from "@novadeck/demo/samples"
import { isDemoShells } from "@novadeck/demo/shells"
import type { SampleArtifact } from "@novadeck/demo/showcase/artifacts"
import { createShowcaseDemo } from "@novadeck/demo/showcase/demo"
import { isShowcase } from "@novadeck/demo/showcase/simulation"
import { createDemo } from "@novadeck/demo/variants"
import { babciaCuesOf, type BabciaCues } from "@novadeck/demo/videos/babcia"
import { visitorDemo } from "@novadeck/demo/visitor/index"
import { isDemoWorks } from "@novadeck/demo/works"
import { pageTheme } from "@novadeck/ui/theme/source"
import { onTestFinished } from "vitest"

// The demo's variants a spec asks for in its address, and the backend that offers them:
// the one place specs and tests reach the demo, kept out of the file that chooses
// the backend so the demo stays one folder.

// Specs open the showcase demo, with its agents' plans and artifacts, by adding
// `?demo=showcase` to the address's hash. The address is read when the workspace mounts,
// since each spec sets its own.
const showcaseRequested = (): boolean => addressParams().get("demo") === "showcase"

// Specs open the demo as an app that has an update with `?update=` one of the debug
// panel's update scenarios (see @novadeck/demo-debug/desktop/scenarios), beside any other variant.
const requestedUpdate = (): UpdateScenario | undefined => {
  const key = addressParams().get("update")
  return key && Object.hasOwn(updateScenarios, key)
    ? updateScenarios[key as UpdateScenarioKey]
    : undefined
}

// Specs open the demo as an app that follows experimental builds, which turns IS_EXPERIMENTAL on,
// with `?channel=experimental`, beside any other variant and the showcase.
const experimentalRequested = (): boolean => addressParams().get("channel") === "experimental"

// The updates a spec asks for: an explicit `?update=` wins, else the release a portable
// scenario has waiting (as the debug panel offers it); `?channel=experimental` alone has an app
// with no update waiting.
const demoWithUpdate = (
  scenario: UpdateScenario | undefined,
  portable: DemoPortable | undefined,
  demo: ReturnType<typeof createDemoBackend>,
): ReturnType<typeof createDemoBackend> => {
  const experimental = experimentalRequested()
  if (!scenario && !portable?.offer && !experimental) return demo
  // A restart is counted, not done: it would reload the page the spec is looking at.
  const controls = createDemoUpdates(() => void (restarts += 1))
  if (experimental) controls.updates?.channel?.set("experimental")
  if (scenario) scenario.play(controls, "0.0.80")
  else if (portable?.offer) controls.offer(portable.offer)
  made.push(controls)
  return { ...demo, updates: controls.updates, whatsNew: controls.whatsNew }
}

// The updates of every backend made since the page opened: StrictMode makes two and keeps
// one, so what the spec does reaches each, and what the page asked of the app is counted
// across them.
const made: ReturnType<typeof createDemoUpdates>[] = []

// How many times the page has asked the app to restart into an update since it opened.
let restarts = 0
export const restartsAsked = (): number => restarts

/** Has the app's update download begin, in the backend the page uses (and its twin). */
export const startDownload = (version: string): void =>
  made.forEach((each) => each.download(version))

/** Has the app's update channel read as stable, in the backend the page uses (and its twin), as the debug panel's Experimental off does. */
export const setChannelStable = (): void =>
  made.forEach((each) => each.updates?.channel?.set("stable"))

/** Has the app report this download progress, in the backend the page uses (and its twin). */
export const reportProgress = (version: string, percent: number): void =>
  made.forEach((each) => each.offer({ kind: "downloading", version, percent }))

/** How many times the page has asked the app what is new since the page opened. */
export const whatsNewAsked = (): number =>
  made.reduce((sum, each) => sum + each.whatsNewCalls.asked, 0)

/** What the page has asked of the app about what's new since the page opened. */
export const whatsNewCalls = (): { readonly dismissed: number } => ({
  dismissed: made.reduce((sum, each) => sum + each.whatsNewCalls.dismissed, 0),
})

// Specs open the demo as an app running without its security sandbox with `?sandbox=off`,
// or `?sandbox=off-unfixed` for one with no command to offer.
const requestedSandbox = (): SandboxState | undefined => {
  const sandbox = addressParams().get("sandbox")
  if (sandbox === "off") return { sandboxed: false, fix: sampleFix }
  if (sandbox === "off-unfixed") return { sandboxed: false, fix: "" }
  return undefined
}

// Specs open the demo as a desktop app that says whether a screen reader runs with
// `?screenReader=running` or `?screenReader=none`; without it, nothing tells, as in a browser.
// The stand-ins the page's backends were made with, which `setScreenReaderRunning` drives: a
// page may make more than one backend.
const screenReaderStandIns: ReturnType<typeof createDemoScreenReader>[] = []

/** Says to the page that a screen reader started or stopped, as the desktop app does. */
export const setScreenReaderRunning = (running: boolean): void => {
  if (!screenReaderStandIns.length) throw new Error("Open the workspace with ?screenReader= first")
  for (const standIn of screenReaderStandIns) standIn.set(running)
}

const requestedScreenReader = (): boolean | undefined => {
  const reader = addressParams().get("screenReader")
  if (reader === "running") return true
  if (reader === "none") return false
  return undefined
}

// Specs open the demo as a desktop app that keeps the computer awake with `?awake=desktop`: it
// takes the page's wish and says whether it holds, as the footer's coffee cup shows. The
// stand-ins the page's backends were made with, which `setAgentsWorking` drives, as the runner
// does when an agent starts or stops work.
const keepAwakeStandIns: ReturnType<typeof createDemoKeepAwake>[] = []

/** Says to the app that an agent is at work or none is, as the runner does. */
export const setAgentsWorking = (working: boolean): void => {
  if (!keepAwakeStandIns.length) throw new Error("Open the workspace with ?awake=desktop first")
  for (const standIn of keepAwakeStandIns) standIn.setWorking(working)
}

// Specs open the demo as a desktop app that scales its windows with `?scale=desktop`; the
// scales it was told, as fractions, are `scalesShown`. Without it, nothing scales, as in a browser.
export const scalesShown: number[] = []

// Specs open the demo on a portable copy with `?portable=` one of the debug panel's
// portable scenarios (see @novadeck/demo-debug/desktop/scenarios). Installing takes no time there,
// unless `&installMs=` says how long, or `&installMs=stepped` holds each step for the spec
// to take with `portableInstall.advanceTo`, as a slow machine would otherwise pass a step
// before the spec reads it.
const requestedPortable = (): DemoPortable | undefined => {
  const query = addressParams()
  const key = query.get("portable")
  if (!key || !Object.hasOwn(portableScenarios, key)) return undefined
  const portable = portableScenarios[key as PortableScenarioKey].setup("0.0.80")
  if (!portable) return undefined
  const installMs = query.get("installMs") === "stepped" ? 3000 : Number(query.get("installMs"))
  return { ...portable, installAfterMs: installMs > 0 ? installMs : 0 }
}

// The steps of a stepped install, in the order their waits would have run them.
const held: { readonly at: number; readonly next: PortableInstall; readonly apply: () => void }[] =
  []
const stepped = (): boolean => {
  const on = addressParams().get("installMs") === "stepped"
  // Each workspace a spec opens is a new backend, whose install starts with nothing held.
  if (on) held.length = 0
  return on
}
const hold: PortableSchedule = (apply, next, at) => void held.push({ at, next, apply })

/** A stepped install (`&installMs=stepped`), which moves only when the spec says. */
export const portableInstall = {
  /** Takes the held steps in order until one leaves the install in `phase`. */
  advanceTo: (phase: PortableInstall["phase"]): void => {
    held.sort((a, b) => a.at - b.at)
    for (let step = held.shift(); step; step = held.shift()) {
      step.apply()
      if (step.next.phase === phase) return
    }
    throw new Error(`No step of the install left that reaches ${phase}`)
  },
}

// Specs open the demo as an app that offers uninstalling with `?uninstall=` one of the
// debug panel's scenarios (see @novadeck/demo-debug/desktop/uninstall).
const requestedUninstall = (): Backend["uninstall"] => {
  const name = addressParams().get("uninstall")
  return name && Object.hasOwn(uninstallScenarios, name)
    ? createDemoUninstall(uninstallScenarios[name as keyof typeof uninstallScenarios]).uninstall
    : undefined
}

// Specs open the demo as the desktop app holding its window's controls over the page with
// `?controls=` `inset` (macOS's buttons at the start), `fullScreen` (macOS's, in the menu bar)
// or `caption` (Windows' at the end), drawn as the debug panel draws them; without it, the
// window has its own title bar, as in a browser.
const requestedWindowControls = (): Backend["windowControls"] => {
  const mode = addressParams().get("controls")
  const modes: readonly DemoWindowControls[] = ["inset", "fullScreen", "caption"]
  const known = modes.find((each) => each === mode)
  return known ? createDemoWindowControls(known) : undefined
}

// `&version=dev` makes the app a development build, which carries 0.0.0, and
// `&version=none` one that gives no version and keeps no logs, as a browser.
const requestedVersion = (
  backend: ReturnType<typeof createDemoBackend>,
): ReturnType<typeof createDemoBackend> => {
  const version = addressParams().get("version")
  if (version === "dev") return { ...backend, version: () => Promise.resolve("0.0.0") }
  if (version !== "none") return backend
  const { version: _given, openLogs: _logs, ...rest } = backend
  return rest
}

// `&transcripts=unavailable` makes the app one that cannot keep transcripts encrypted.
const requestedTranscripts = (
  backend: ReturnType<typeof createDemoBackend>,
): ReturnType<typeof createDemoBackend> => {
  return addressParams().get("transcripts") === "unavailable" && backend.transcripts
    ? { ...backend, transcripts: { ...backend.transcripts, available: false } }
    : backend
}

// `&gap=on` makes every agent's record hold a part of the conversation the runner can't read,
// as one a harness release added inside a message: the runner gives the chat a gap there, which
// the demo's own transcripts never need.
const requestedGap = (
  backend: ReturnType<typeof createDemoBackend>,
): ReturnType<typeof createDemoBackend> => {
  const { conversations } = backend
  if (addressParams().get("gap") !== "on" || !conversations) return backend
  return { ...backend, conversations: gappedConversations(conversations) }
}

const gapItem: ChatItem = {
  id: "gap",
  at: null,
  role: "note",
  kind: "text",
  text: '{"type":"hologram"}',
  truncated: false,
  tool: null,
  call: null,
  author: null,
  run: null,
  outcome: null,
  scripted: false,
  interrupted: false,
  ring: null,
  note: { type: "gap" },
}

const gappedConversations = (conversations: Conversations): Conversations => ({
  ...conversations,
  conversation: (key) => {
    const store = conversations.conversation(key)
    // The same snapshot for the same conversation, as a store gives.
    let from: Conversation | undefined
    let shown: Conversation | undefined
    const snapshot = (): Conversation => {
      const next = store.getSnapshot()
      if (next !== from || !shown) {
        from = next
        shown = next.session === null ? next : { ...next, items: [...next.items, gapItem] }
      }
      return shown
    }
    const gapped: Store<Conversation> = { subscribe: store.subscribe, getSnapshot: snapshot }
    return gapped
  },
})

// Specs open the demo as a visitor's, with `?visitor=on`: what the app shows for one.
// `&turnMs=` and `&nudgeMs=` shorten its agents' turns and the wait before Codex asks;
// `&readingMs=` has Claude Code read that long before its plan comes, and none without. What
// goes on at the desk by itself stays out of specs.
const visitorRequested = (): boolean => addressParams().get("visitor") === "on"

const visitorTimings = (): {
  turnMs?: number
  nudgeMs?: number
  readingMs: number
  ambient: false
} => {
  const params = addressParams()
  const turnMs = timerMs(params.get("turnMs"))
  const nudgeMs = timerMs(params.get("nudgeMs"))
  return {
    ...(turnMs > 0 && { turnMs }),
    ...(nudgeMs > 0 && { nudgeMs }),
    readingMs: timerMs(params.get("readingMs")),
    ambient: false,
  }
}

// The longest wait a timer keeps: a longer one, Infinity among them, fires at once.
const longestTimerMs = 2_147_483_647

// A wait the address gives, in milliseconds, as a timer keeps it: 0 for none or nonsense.
const timerMs = (value: string | null): number => {
  const ms = Number(value)
  return ms > 0 ? Math.min(ms, longestTimerMs) : 0
}

// Specs open the Babcia demo with `?demo=babcia`, and ring its cues, as the debug panel does.
const babciaRequested = (): boolean => addressParams().get("demo") === "babcia"

// The cues of every Babcia demo made (StrictMode makes two and keeps one; a cue acts only in
// the one the page started).
const babciaCues: BabciaCues[] = []

/** The Babcia demo's seasonal-specials agent shows its page in the pane, with no click. */
export const agentShowsPage = (): void => babciaCues.forEach((cues) => cues.show())

// Specs open the demo as a desktop-like app with `&desktop=on`: one that reports whether its
// window has the system's focus, which the spec moves with `desktopWindow.focus`, and keeps the
// OS notifications it was asked to show, which the spec reads with `desktopWindow.notices`.
const desktopRequested = (): boolean => addressParams().get("desktop") === "on"

type DesktopWindow = {
  readonly inbox: ReturnType<typeof createDemoBackend>["inbox"]
  readonly focusListeners: Set<(focused: boolean) => void>
  readonly shown: Notice[]
}

// The desktop windows of every backend made since the page opened: StrictMode makes two
// and keeps one, so what the spec does reaches each, and what the page did is read from them all.
const desktops: DesktopWindow[] = []

const asDesktop = (
  demo: ReturnType<typeof createDemoBackend>,
): ReturnType<typeof createDemoBackend> => {
  const desktop: DesktopWindow = {
    inbox: demo.inbox,
    focusListeners: new Set(),
    shown: [],
  }
  desktops.push(desktop)
  return {
    ...demo,
    windowFocus: (listener) => {
      desktop.focusListeners.add(listener)
      listener(true)
      return () => void desktop.focusListeners.delete(listener)
    },
    notices: {
      show: (notice) => void desktop.shown.push(notice),
      onClick: () => () => undefined,
    },
  }
}

// The demo's Inbox entries (by fixture id) join every window's Inbox now, in the order given,
// waiting from now, as `change` makes them.
const arriving = (
  ids: readonly string[],
  change: (entry: InboxEntry) => InboxEntry = (entry) => entry,
): void => {
  const now = Date.now()
  for (const each of desktops) {
    if (!isDemoInbox(each.inbox)) continue
    for (const id of ids) {
      const found = demoInboxEntriesAll(now).find((entry) => entry.id === id)
      if (!found) throw new Error(`No Inbox fixture ${id}`)
      each.inbox.add(change({ ...found, at: now }))
    }
  }
}

/** The window of the desktop-like app of `&desktop=on`, and the Inbox behind it. */
export const desktopWindow = {
  /** The system gives the app's window its focus, or takes it away. */
  focus: (focused: boolean): void =>
    desktops.forEach((each) => each.focusListeners.forEach((listener) => listener(focused))),
  /** The OS notifications the page has shown, by title. */
  notices: (): string[] => desktops.flatMap((each) => each.shown.map((notice) => notice.title)),
  /** The demo's Inbox entries (by fixture id) join it now, in the order given, waiting from now. */
  arrive: (...ids: readonly string[]): void => arriving(ids),
  /** A resolved entry of every way an entry ends (the debug panel's 17) joins it now. */
  arriveResolved: (): void => {
    const now = Date.now()
    for (const each of desktops)
      if (isDemoInbox(each.inbox))
        for (const group of Object.values(demoResolved))
          for (const entry of demoResolvedEntries(now, group)) each.inbox.add(entry)
  },
  /** A demo Inbox entry (by fixture id) joins it now as `agent`'s, for a harness the demo's own
   * entries don't come from. */
  arriveAs: (id: string, agent: InboxSource["agent"]): void =>
    arriving([id], (entry) => ({ ...entry, source: { ...entry.source, agent } })),
  /** The ids of the entries the page's backend Inbox holds, whether or not it lists them (the
   * first window is the page's: StrictMode's second is dropped and never answered). */
  entryIds: (): string[] =>
    desktops[0]?.inbox?.state.getSnapshot().items.map((entry) => entry.id) ?? [],
  // The ids of the entries that are still open: those that resolved stay, as history.
  openEntryIds: (): string[] =>
    desktops[0]?.inbox?.state
      .getSnapshot()
      .items.filter((entry) => !entry.settled)
      .map((entry) => entry.id) ?? [],
  /** The ids of the entries the page's backend Inbox holds resolved, as history. */
  settledIds: (): string[] =>
    desktops[0]?.inbox?.state
      .getSnapshot()
      .items.filter((entry) => entry.settled)
      .map((entry) => entry.id) ?? [],
  /** An ask is settled as withdrawn by its agent, and stays listed. */
  withdraw: (id: string): void =>
    desktops.forEach((each) =>
      isDemoInbox(each.inbox) ? each.inbox.resolve(id, "withdrawn") : undefined,
    ),
}

// Specs open the messages demo with a nested team with `&nested=on`: @moth (Checkout
// implementation) leads @owl (Tests) and Runtime, and @owl leads @crow (Checkout review, which
// needs permission) in turn, a team inside @moth's.
const nestedRequested = (): boolean => addressParams().get("nested") === "on"

// The id of the terminal with this handle, which a lead is named by.
const idOfHandle = (terminals: readonly { id: string; handle?: string }[], handle: string) =>
  terminals.find((each) => each.handle === handle)?.id ?? null

const withNestedTeam = (
  backend: ReturnType<typeof createDemoBackend>,
): ReturnType<typeof createDemoBackend> => ({
  ...backend,
  seed: {
    ...backend.seed,
    projects: backend.seed.projects.map((project) => ({
      ...project,
      sessions: project.sessions.map((session) => ({
        ...session,
        terminals: session.terminals.map((terminal) =>
          terminal.handle === "owl" || terminal.name === "Runtime"
            ? { ...terminal, ledBy: idOfHandle(session.terminals, "moth") }
            : terminal.handle === "crow"
              ? { ...terminal, ledBy: idOfHandle(session.terminals, "owl") }
              : terminal,
        ),
      })),
    })),
  },
})

// Specs open the demo as a desktop app that opens a project in a window of its own with
// `&windows=on`, whose other windows (pretended) a spec reads and moves with `projectWindows`;
// `&windows=extra` makes this window one that is not the app's first.
const windowsRequested = (): "first" | "extra" | undefined => {
  const asked = addressParams().get("windows")
  return asked === "on" ? "first" : asked === "extra" ? "extra" : undefined
}

// The project windows of every backend made since the page opened, as with `desktops`.
const windowsMade: DemoProjectWindows[] = []

const withWindows = (
  backend: ReturnType<typeof createDemoBackend>,
  kind: "first" | "extra",
): ReturnType<typeof createDemoBackend> => {
  const windows = createDemoProjectWindows({ extra: kind === "extra" })
  windowsMade.push(windows)
  return { ...backend, projectWindows: windows.windows }
}

/** The other windows of the app of `&windows=on`, pretended: what they show, the voice, and what
 * the page asked of them. */
export const projectWindows = {
  /** The projects (by id) other windows show now. */
  pretend: (ids: readonly string[]): void => windowsMade.forEach((each) => each.pretend(ids)),
  /** Whether this window has the voice. */
  voice: (voice: boolean): void => windowsMade.forEach((each) => each.setVoice(voice)),
  /** Another window sends this one to a project. */
  send: (projectId: string): void => windowsMade.forEach((each) => each.send({ projectId })),
  /** The places the page handed to another window. */
  handedOff: (): string[] =>
    windowsMade.flatMap((each) => each.handedOff().map((place) => place.projectId)),
}

// The demo a spec opens, as its address's hash asks.
export const createSpecBackend = (): ReturnType<typeof createDemoBackend> => {
  const source = plainSpecBackend()
  const desktop = addressParams().get("computer") === "on" ? demoComputer() : undefined
  if (desktop) computers.push(desktop)
  const plain = desktop
    ? { ...source, computer: desktop.computer, computerUse: desktop.computerUse }
    : source
  const demo = {
    ...(nestedRequested() ? withNestedTeam(plain) : plain),
    wakes: specWakes(),
  }
  // The Inbox lists them first, as the app's does, and says how each ended.
  const withApprovals = approvalsRequested()
    ? {
        ...demo,
        approvals: isDemoInbox(demo.inbox)
          ? demo.inbox.followApprovals(specApprovals())
          : specApprovals(),
      }
    : demo
  // Keeps no arrangement, as a demo doesn't, but takes the one a spec leaves in storage
  // (`novadeck.project-arrangement`) as an earlier client's, which the app imports.
  const desktopLike = desktopRequested() ? asDesktop(withApprovals) : withApprovals
  const kind = windowsRequested()
  const backend = kind ? withWindows(desktopLike, kind) : desktopLike
  // The screens a test's terminals opened outlive its unmounted app, and an output still on its
  // way writes to them after the test's window is gone (xterm's timers then fail on it, and
  // Vitest fails the run on the unhandled error): they close once the test, and its app, ends.
  try {
    onTestFinished(() => closeDemoScreens(backend))
  } catch (error) {
    // Not inside a test (a `beforeAll`): the page goes with the file.
    if (!(error instanceof Error && error.message.includes("can only be called inside a test")))
      throw error
  }
  return {
    ...backend,
    arrange: async () => {},
    // Keeps what it reports to, so a spec can report a change the demo makes on its own.
    start: (sink) => {
      started.push({ sink, seed: backend.seed, backend })
      return backend.start?.(sink) ?? (() => {})
    },
  }
}

// Every backend the page started and what it reports to: StrictMode makes two and keeps one,
// and a change a spec reports reaches whichever the app kept.
const started: {
  readonly sink: BackendSink
  readonly seed: Backend["seed"]
  readonly backend: Backend
}[] = []

/**
 * Lets the demo's Pi download go on (`on: false`), which `&tourPi=held` holds once some of it
 * is in, or holds it again: a spec reads its progress there, not against its few seconds.
 */
export const holdPiDownload = (on: boolean): void => {
  for (const { backend } of started) if (isDemoNova(backend.nova)) backend.nova.hold(on)
}

/**
 * The runner finds only bash installed now, as when a shell picked for new terminals is
 * uninstalled: the debug panel's "Only the system shell".
 */
export const onlySystemShell = (): void => {
  for (const { backend } of started)
    if (isDemoShells(backend.terminalShell)) backend.terminalShell.scenario("system-only")
}

/** The runner has read the accounts' limits, as the debug panel's Account limits group says. */
export const accountsRead = (scenario: AccountsScenario): void => {
  for (const { backend } of started)
    if (isDemoAccounts(backend.accountLimits)) backend.accountLimits.scenario(scenario)
}

/**
 * The showcase's Build Studio agent shows `sample` in its pane, as its `show` would (the debug
 * panel's way of showing a sample): it opens at once.
 */
export const buildStudioShows = (sample: SampleArtifact): void => {
  const session = { projectId: "studio", workspaceSessionId: "initial" }
  for (const { backend } of started)
    if (backend.companions && isShowcase(backend.companions))
      backend.companions.present(
        { ...session, terminalId: demoTerminalId(session, 1) },
        "moth",
        sample,
      )
}

/** The backend reports that the worktree on `branch` now heads to `to`, another's branch (its
 * home and its pull request's target), so the Worktrees panel hangs it under that one. */
export const worktreeHeadsTo = (branch: string, to: string): void => {
  for (const { backend } of started) {
    const { works } = backend
    if (!works || !isDemoWorks(works)) continue
    for (const work of works.state.getSnapshot().works)
      if (work.branch === branch && work.terminalId !== null)
        works.setHome(
          { projectId: work.projectId, terminalId: work.terminalId, root: work.root },
          to,
        )
  }
}

/** The backend reports `count` more worktrees of the project of the one on `branch`, each merged
 * and so safe to trash. */
export const worktreesPileUp = (branch: string, count: number): void => {
  // StrictMode's two backends can share one demo's works: each piles up once.
  const piled = new Set<unknown>()
  for (const { backend } of started) {
    const { works } = backend
    if (!works || !isDemoWorks(works) || piled.has(works.state)) continue
    piled.add(works.state)
    const beside = works.state.getSnapshot().works.find((work) => work.branch === branch)
    if (beside && beside.terminalId !== null)
      works.pileUp(
        { projectId: beside.projectId, terminalId: beside.terminalId, root: beside.root },
        count,
      )
  }
}

/** The demo's agent `from` messages the one `to`, by their handles, in the session that has the
 * receiver: it lands once the doorbell has rung it, as the demo's messages deliver. */
export const agentWrites = (from: string, to: string, text: string): void => {
  // StrictMode's two backends can share one demo's messages: each is written to once, or the
  // agent would send the message twice.
  const written = new Set<unknown>()
  for (const { backend } of started) {
    const { messages } = backend
    if (!isDemoMessages(messages) || written.has(messages)) continue
    written.add(messages)
    const path = Object.entries(messages.state.getSnapshot().terminals).find(
      ([, listing]) => listing.handle === to,
    )?.[0]
    if (!path) continue
    const { projectId, workspaceSessionId } = terminalKeyOfPath(path)
    messages.send({ projectId, workspaceSessionId }, from, to, text)
  }
}

/** The backend reports that the terminal named `name` now works for the one named `lead`, in
 * the session that has both: it joins that lead's team, or forms one with it. */
export const joinTeam = (name: string, lead: string): void => {
  for (const { sink, seed } of started)
    for (const project of seed.projects)
      for (const session of project.sessions) {
        const worker = session.terminals.find((each) => each.name === name)
        const leader = session.terminals.find((each) => each.name === lead)
        if (!worker || !leader) continue
        sink.dispatch([
          {
            type: "terminal/update",
            target: { projectId: project.id, workspaceSessionId: session.id },
            terminalId: worker.id,
            ledBy: leader.id,
          },
        ])
      }
}

/** The backend reports the agent of the terminal `terminalId` (of the project's first session
 * that has it) as working, with the time it last wrote words where `wordsAt` is given. */
export const agentWorks = (terminalId: string, wordsAt?: number): void => {
  for (const { sink, seed } of started)
    for (const project of seed.projects)
      for (const session of project.sessions) {
        if (!session.terminals.some((each) => each.id === terminalId)) continue
        sink.dispatch([
          {
            type: "terminal/status",
            target: { projectId: project.id, workspaceSessionId: session.id },
            terminalId,
            status: {
              state: "running",
              agent: { working: true, ...(wordsAt === undefined ? {} : { wordsAt }) },
            },
          },
        ])
      }
}

const computers: ReturnType<typeof demoComputer>[] = []

export const offerComputer = (available: boolean): void =>
  computers.forEach((desktop) => desktop.offer(available))

export const holdComputer = ({
  handle = "moth",
  ...options
}: { handle?: string; failOnce?: boolean; stopKey?: string } = {}): void =>
  computers.forEach((desktop) =>
    desktop.hold({ terminalId: "storefront-initial-01", handle }, options),
  )

// Specs open the demo with a backend that has agents ask the person's approval with
// `&approvals=on`: the spec makes an agent ask with `approvals.ask`, and reads the person's
// answers with `approvals.answers`.
const approvalsRequested = (): boolean => addressParams().get("approvals") === "on"

type SpecApprovals = Approvals & {
  readonly pending: ReturnType<typeof createStore<readonly Approval[]>>
  readonly answered: { readonly requestId: string; readonly approved: boolean }[]
}

// The approvals of every backend made since the page opened: StrictMode makes two and keeps
// one, so an ask reaches each, and the page's answers are read from them all.
const approvalBackends: SpecApprovals[] = []

const specApprovals = (): Approvals => {
  const pending = createStore<readonly Approval[]>([])
  const answered: SpecApprovals["answered"] = []
  const asked: SpecApprovals = {
    pending,
    answered,
    answer: (requestId, approved) => {
      if (!pending.getSnapshot().some((each) => each.requestId === requestId)) return
      answered.push({ requestId, approved })
      pending.update((waiting) => waiting.filter((each) => each.requestId !== requestId))
    },
  }
  approvalBackends.push(asked)
  return asked
}

/** What agents ask the person to allow, in the app of `&approvals=on`. */
export const approvals = {
  /** An agent asks, queued behind the approvals already waiting. */
  ask: (approval: Approval): void =>
    approvalBackends.forEach((each) => each.pending.update((waiting) => [...waiting, approval])),
  /** The agent asks again for what waits in the Inbox: the dialog asks for it now. */
  raise: (requestId: string): void =>
    approvalBackends.forEach((each) =>
      each.pending.update((waiting) =>
        waiting.map((one) => (one.requestId === requestId ? { ...one, stage: "confirm" } : one)),
      ),
    ),
  /** The person's answers, in the order given. */
  answers: (): { readonly requestId: string; readonly approved: boolean }[] =>
    approvalBackends.flatMap((each) => each.answered),
}

// The agents a stop cut short, in every app a spec opens: the spec says which with `wakes.ask`,
// and reads the person's answers with `wakes.answers`.
type SpecWakes = OwedWakes & {
  readonly pending: ReturnType<typeof createStore<readonly OwedWake[]>>
  readonly answered: { readonly terminalIds: readonly string[]; readonly wake: boolean }[]
}
const wakeBackends: SpecWakes[] = []
const specWakes = (): OwedWakes => {
  const pending = createStore<readonly OwedWake[]>([])
  const answered: SpecWakes["answered"] = []
  const asked: SpecWakes = {
    pending,
    answered,
    answer: (terminalIds, wake) => {
      answered.push({ terminalIds, wake })
      pending.update((before) => before.filter((each) => !terminalIds.includes(each.terminalId)))
    },
  }
  wakeBackends.push(asked)
  return asked
}

/** The agents Novadeck cut short as it stopped, which it asks the person about. */
export const wakes = {
  ask: (agents: readonly OwedWake[]): void =>
    wakeBackends.forEach((each) => each.pending.update(() => agents)),
  answers: (): SpecWakes["answered"] => wakeBackends.flatMap((each) => each.answered),
}

// Specs open the demo as a backend that takes no feedback with `&feedback=off`, so the footer
// has no feedback button.
const withoutFeedback = (
  demo: ReturnType<typeof createDemoBackend>,
): ReturnType<typeof createDemoBackend> => {
  if (addressParams().get("feedback") !== "off") return demo
  const { feedback, ...rest } = demo
  void feedback
  return rest
}

const plainSpecBackend = (): ReturnType<typeof createDemoBackend> => {
  if (babciaRequested()) {
    const demo = createDemo("babcia", { theme: pageTheme }, demoTurns())
    const cues = babciaCuesOf(demo)
    if (cues) babciaCues.push(cues)
    return demo
  }
  if (visitorRequested()) return visitorDemo({ ...visitorTimings(), theme: pageTheme })
  // `?channel=experimental` too, for the experimental features beside what the showcase's agents showed.
  if (showcaseRequested())
    return demoWithUpdate(undefined, undefined, createShowcaseDemo({ theme: pageTheme }))
  const update = requestedUpdate()
  const sandbox = requestedSandbox()
  const portable = requestedPortable()
  const demo = requestedGap(
    requestedTranscripts(
      requestedVersion(
        withoutFeedback(demoWithUpdate(update, portable, createDemoBackend({ theme: pageTheme }))),
      ),
    ),
  )
  const uninstall = requestedUninstall()
  const withSandbox = sandbox ? { ...demo, sandbox: createDemoSandbox(sandbox) } : demo
  const reader = requestedScreenReader()
  const standIn = reader === undefined ? undefined : createDemoScreenReader(reader)
  if (standIn) screenReaderStandIns.push(standIn)
  const withReader = standIn ? { ...withSandbox, screenReader: standIn.screenReader } : withSandbox
  const withScale =
    addressParams().get("scale") === "desktop"
      ? { ...withReader, showScale: (scale: number) => void scalesShown.push(scale) }
      : withReader
  const awake = addressParams().get("awake") === "desktop" ? createDemoKeepAwake() : undefined
  if (awake) keepAwakeStandIns.push(awake)
  const withAwake = awake
    ? {
        ...withScale,
        keepAwake: awake.keepAwake,
        keepAwakeFor: awake.keepAwakeFor,
        keepAwakeHolding: awake.keepAwakeHolding,
      }
    : withScale
  const withUninstall = uninstall ? { ...withAwake, uninstall } : withAwake
  const windowControls = requestedWindowControls()
  const withControls = windowControls ? { ...withUninstall, windowControls } : withUninstall
  return portable
    ? {
        ...withControls,
        portable: createDemoPortable(portable, stepped() ? { schedule: hold } : {}).portable,
      }
    : withControls
}

/**
 * Forgets what earlier pages' backends left (their updates, desktop windows, window controls,
 * approvals and Babcia cues), as the workspace opens: what a spec reads and drives is then the
 * page it has open, though an earlier spec or an earlier page of its own made more.
 */
export const forgetEarlierPages = (): void => {
  clearDemoWindowControls()
  screenReaderStandIns.length = 0
  keepAwakeStandIns.length = 0
  scalesShown.length = 0
  computers.length = 0
  approvalBackends.length = 0
  wakeBackends.length = 0
  made.length = 0
  desktops.length = 0
  babciaCues.length = 0
}

/** The backend opens a new terminal that works for the one named `lead`, in its session, as an
 * agent opens a teammate: it comes with its own tab and tile already in the team. */
export const addTeammate = (lead: string): void => {
  for (const { sink, seed, backend } of started)
    for (const project of seed.projects)
      for (const session of project.sessions) {
        const leader = session.terminals.find((each) => each.name === lead)
        if (!leader) continue
        const target = { projectId: project.id, workspaceSessionId: session.id }
        const terminal = backend.newTerminal({ target, directory: "~" })
        sink.dispatch([
          {
            type: "terminal/add",
            target,
            terminal: { ...terminal, ledBy: leader.id },
            select: false,
          },
        ])
      }
}

/** The backend lists `others` as the other machines a terminal can run on, beside this one,
 * laptop (none at first, as on every runner yet). */
export const listMachines = (others: readonly Machine[]): void => {
  for (const { backend } of started)
    if (isDemoMachines(backend.machines))
      backend.machines.set(others.length ? [demoLaptop, ...others] : [])
}

/** The backend says `machine` can't be reached, and lists `projects` from its kept roster. */
export const awayProjects = (
  machine: string,
  projects: readonly { readonly id: string; readonly name: string }[],
): void => {
  for (const { sink } of started) sink.dispatch([{ type: "machine/away", machine, projects }])
}

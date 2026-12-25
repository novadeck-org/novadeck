import type { Backend, BackendAction, BackendSink } from "@novadeck/core/port"
import { workspaceFromSeed } from "@novadeck/core/seed"
import type { TerminalShell, TerminalShells } from "@novadeck/core/shells"
import { createTerminalState, workspaceReducer, type WorkspaceAction } from "@novadeck/core/state"
import type { CanvasLayout, Workspace } from "@novadeck/core/types"
import type {
  AccountLimits,
  AgentIntegration,
  ComputerState,
  FeedbackDraft,
  ForgeIntegration,
  InboxEntry,
  PreferenceChange,
  Project,
  RunnerSettingsState,
  TerminalRequest,
  TerminalSummary,
} from "@novadeck/protocol"
import type { CompanionWatchItem, Runner, TerminalWatchItem } from "@novadeck/runner-client"
import { noTheme } from "@novadeck/terminal-views/theme"
import type { WireStatus } from "@novadeck/wire/client"

import { runnerBackend, type RunnerApi, type RunnerBackendOptions } from "../backend"
import { startingTerminal, type ListedCompanions, type RunnerListing } from "../sessions/seed"
import { encodeSession } from "../sessions/state"
import { channel } from "./channel"

// Test support: a runner adapter over a runner the test scripts step by step.

// A runner whose History holds nothing and never changes.
export const noHistory = {
  list: async () => [],
  watch: () => channel<never>().iterator,
}

// A runner whose terminals have no work against main and never change.
export const noWorks = {
  watch: () => channel<never>().iterator,
  made: () => channel<never>().iterator,
  look: async () => {},
  show: async () => ({ itemId: "none" }),
}

// A runner whose terminals' companions hold nothing and never change.
export const noCompanions = {
  watch: () => channel<never>().iterator,
  looks: () => channel<never>().iterator,
}

const unused = (): never => {
  throw new Error("not used here")
}

export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`

type Saved = { readonly id: string; readonly lastProcess: string }
type Call = { readonly call: string; readonly input: unknown }

// A saved session laying out the terminals: in Grid, or in Canvas where a layout says.
export const savedSession = (
  saved: readonly Saved[],
  visitedAt: number,
  name: string,
  canvasLayout?: CanvasLayout,
) => ({
  id: name,
  name,
  visitedAt,
  state: createTerminalState(
    saved.map((terminal) => startingTerminal(terminal.id, "/tmp")),
    canvasLayout ? "canvas" : "grid",
    canvasLayout ? "canvas" : "grid",
    canvasLayout ? { canvasLayout } : {},
  ),
})

// A terminal the runner keeps without a shell, as after it restarted.
export const keptSummary = (
  terminalId: string,
  sessionId: string,
  change: Partial<TerminalSummary> = {},
): TerminalSummary => ({
  id: terminalId,
  sessionId,
  title: "Terminal",
  titleSource: { kind: "default" },
  handle: "moth",
  ledBy: null,
  openedBy: null,
  agentRan: false,
  restorable: false,
  busy: false,
  started: false,
  sleeping: false,
  restingAgent: null,
  lastTurnAt: null,
  command: null,
  lastProgram: null,
  cwd: "/tmp",
  cols: 80,
  rows: 24,
  run: 0,
  exit: null,
  process: null,
  agent: null,
  ready: null,
  startup: null,
  activity: null,
  shellCommand: null,
  telemetry: null,
  reported: null,
  ...change,
})

// The runner's terminals of a session: those it lists live, and the rest kept.
const terminalsOf = (
  saved: readonly Saved[],
  listed: readonly TerminalSummary[],
  sessionId: string,
): TerminalSummary[] =>
  saved.map(
    (terminal, index) =>
      listed.find((summary) => summary.id === terminal.id) ??
      keptSummary(terminal.id, sessionId, {
        title: "Terminal",
        handle: ["moth", "fox", "owl", "crow", "kite", "raven"][index] ?? `moth${index + 1}`,
        lastProgram: terminal.lastProcess || null,
      }),
  )

type ScriptedParams = Parameters<typeof scriptedRunner>[0]

// A runner the test scripts, under a backend over it alone that has started: each session's
// saved terminals, what the runner still lists. Every call that could start a shell is noted.
export const scripted = (params: ScriptedParams) => {
  const { api, listing, options, probes } = scriptedRunner(params)
  const { apply = false, workspace: initial, open = () => {}, startFirst = false } = params
  const received: BackendAction[] = []
  const created = runnerBackend(api, listing, options)
  let workspace =
    initial ??
    workspaceFromSeed(created.backend.seed, {
      view: "grid",
      windowedView: "grid",
      now: 1,
    })
  // Commits as the store would, with the backend seeing each commit.
  const commit = (...actions: WorkspaceAction[]): Workspace => {
    workspace = actions.reduce(workspaceReducer, workspace)
    created.backend.commit(workspace, actions)
    return workspace
  }
  const begin = () =>
    created.backend.start!({
      dispatch: (actions) => {
        received.push(...actions)
        if (apply) commit(...actions)
      },
      open,
    })
  const early = startFirst ? begin() : undefined
  created.backend.commit(workspace, [])
  const stop = early ?? begin()
  probes.statuses.push({ state: "connected", epoch: "runner-1" })
  return {
    ...created,
    ...probes,
    received,
    stop,
    listing,
    commit,
    workspace: () => workspace,
  }
}

// A runner the test scripts, and what a backend over it takes: its api, listing and options,
// and what the test pushes through it and reads of it. Its one project is `project`.
export const scriptedRunner = ({
  project = "p",
  shown,
  background = [],
  listed = [],
  restart = () => new Promise<TerminalSummary>(() => {}),
  create = () => new Promise<TerminalSummary>(() => {}),
  saveSettings = async () => {},
  connect = async (agent: string, connected: boolean) => ({ agent, available: true, connected }),
  listAgents = async () => [],
  listForges = async () => [],
  switchForge = async (forge: string, enabled: boolean) => ({
    forge,
    available: true,
    enabled,
    hosts: [],
  }),
  companions = { items: [], windows: [] },
  respond = async () => undefined,
  content = () => channel<never>().iterator,
  createSession = unused,
  transcriptsAvailable = true,
  forges,
  inboxOrder,
  inboxSnoozed,
  inboxHistory,
  feedback,
  feedbackCalls = {},
  requests = channel<never>().iterator,
  answerRequest = async () => {},
  createProject = unused,
  move = () => new Promise<never>(() => {}),
  follows = false,
  nova,
  tourHelp,
  tour,
  computerUse,
  murmur,
  keepMain,
  shells,
  records,
  late,
  runnerProjects,
}: {
  // The id of the runner's one project.
  project?: string
  // Whether the backend starts before the page's first commit, as a composite may start it
  // (`scripted` reads it).
  startFirst?: boolean
  // The projects the runner lists (`projects.list`), each with no session, terminal or item;
  // unused where absent.
  runnerProjects?: readonly Project[]
  // Which projects' records the backend writes, as a slice of a page over several runners
  // does; every project where absent.
  records?: (projectId: string) => boolean
  // Whether the backend joins a page that already rendered `workspace`, rather than seeding it.
  late?: boolean
  // The workspace the page holds as the backend starts; its own seed's where absent.
  workspace?: Workspace
  // Whether the runner has a tour; absent, as a runner without one.
  tour?: boolean
  shown: readonly Saved[]
  // Whether Nova is on, as a runner from revision 26 says; absent, as one before it.
  nova?: boolean
  // Whether the Help menu is on, as a runner from revision 33 says; absent, as one before it.
  tourHelp?: boolean
  // Whether Murmur's Experimental switch is on, as a runner from revision 20 says; absent, as one before it.
  murmur?: boolean
  computerUse?: boolean
  // Whether Keep main current is on, as a runner from revision 24 says; absent, as one before it.
  keepMain?: boolean
  // The shell picked for new terminals and those offered, as a runner from revision 44 says;
  // absent, as one before it.
  shells?: { readonly shell: TerminalShell; readonly shells: TerminalShells }
  background?: readonly Saved[]
  listed?: readonly TerminalSummary[]
  restart?: () => Promise<TerminalSummary>
  // How the runner answers a create; by default it never does, and a fresh shell stays starting.
  create?: () => Promise<TerminalSummary>
  saveSettings?: () => Promise<void>
  connect?: (agent: string, connected: boolean) => Promise<unknown>
  // What the runner says of its agents when asked again (`agents.list`).
  listAgents?: (options?: { fresh?: boolean }) => Promise<readonly unknown[]>
  // The forges the runner offers at startup, if it has any; what it says of them when asked
  // again (`forges.list`), and how it answers switching one (`forges.set`).
  forges?: readonly ForgeIntegration[]
  listForges?: (options?: { fresh?: boolean }) => Promise<readonly unknown[]>
  switchForge?: (forge: string, enabled: boolean) => Promise<unknown>
  // What the shown session's terminals hold as the runner lists it.
  companions?: ListedCompanions
  // How the runner answers each change to an item or window, by the call's name.
  respond?: (call: string, input: unknown) => Promise<unknown>
  content?: Runner["companions"]["content"]
  // How the runner answers creating a session this window adds.
  createSession?: () => Promise<unknown>
  // Whether what the backend reports reaches the workspace it sees, as in the app.
  apply?: boolean
  // Whether the runner can keep transcripts encrypted.
  transcriptsAvailable?: boolean
  // The Inbox's order and snoozes as the runner keeps them; none kept where absent.
  inboxOrder?: readonly string[]
  inboxSnoozed?: readonly string[]
  inboxHistory?: readonly string[]
  // The app's feedback, where it has one.
  feedback?: Backend["feedback"]
  // How the runner answers `feedback.settle` and `feedback.ask` (they take by default).
  feedbackCalls?: { settle?: (id: string) => Promise<void> }
  // The agents' requests for a terminal, which the app's `open` is handed, and how the
  // runner takes the answers.
  requests?: AsyncIterableIterator<TerminalRequest, undefined>
  open?: BackendSink["open"]
  answerRequest?: (answer: unknown) => Promise<unknown>
  // How the runner answers creating a project this window adds.
  createProject?: () => Promise<unknown>
  // How the runner answers a move of a terminal to another session; by default it never does.
  move?: () => Promise<unknown>
  // Whether the runner tells of its settings and the person's preferences as they change
  // (`settings.watch`, `preferences.*`), which the test pushes.
  follows?: boolean
}) => {
  // How the runner answers `preferences.set`, which a test may change as it goes.
  const answers: { preference: () => Promise<number> } = { preference: async () => 1 }
  const computerChanges = channel<ComputerState>()
  const settingsChanges = channel<RunnerSettingsState>()
  const agentChanges = channel<AgentIntegration[]>()
  const limitChanges = channel<AccountLimits[]>()
  const preferenceChanges = channel<PreferenceChange>()
  const changes = channel<TerminalWatchItem>()
  const items = channel<CompanionWatchItem>()
  const inbox = channel<InboxEntry[]>()
  // Each `feedback.watch` opens its own stream, the last of which the test pushes drafts to.
  const watches: ReturnType<typeof channel<FeedbackDraft[]>>[] = []
  const statuses = channel<WireStatus>()
  const calls: Call[] = []
  // The terminals whose messages are followed, in order.
  const followed: string[] = []
  // What the backend saved of its sessions' views (`sessions.save`).
  const sessionSaves: unknown[] = []
  const note =
    <T>(call: string, answer: (input: unknown) => Promise<T>) =>
    (...input: unknown[]) => {
      calls.push({ call, input: input.length === 1 ? input[0] : input })
      return answer(input)
    }
  const api = {
    watch: () => statuses.iterator,
    supports: (path: string) =>
      (computerUse !== undefined && (path === "computer.watch" || path === "computer.stop")) ||
      (follows &&
        (path === "settings.watch" ||
          path === "preferences.get" ||
          path === "agents.watch" ||
          path === "agents.limits")),
    preferences: {
      get: unused,
      set: note("preference", () => answers.preference()),
      watch: () => preferenceChanges.iterator,
    },
    projects: {
      list: runnerProjects ? async () => runnerProjects : unused,
      create: note("create project", createProject),
      rename: unused,
      remove: note("remove project", async () => {}),
      arrange: unused,
    },
    sessions: {
      list: runnerProjects ? async () => [] : unused,
      create: note("create session", createSession),
      rename: note("rename session", async () => {}),
      remove: note("remove session", async () => {}),
      arrange: note("arrange sessions", async () => {}),
      // Kept apart from `calls`, which the tests read as what a terminal or item asked for.
      save: async (input: unknown) => void sessionSaves.push(input),
    },
    computer: {
      watch: () => computerChanges.iterator,
      stop: note("stop computer", async () => {}),
    },
    settings: {
      get: unused,
      set: note("settings", saveSettings),
      watch: () => settingsChanges.iterator,
    },
    // Each `inbox.watch` reads the one stream the test pushes listings to.
    inbox: {
      watch: () => inbox.iterator,
      answer: unused,
      answerQuestions: unused,
      read: async () => {},
      dismiss: unused,
    },
    agents: {
      list: listAgents as never,
      watch: () => agentChanges.iterator,
      limits: () => limitChanges.iterator,
      // No agent is followed here; `prompt`, `interrupt` and `answer` are noted and take.
      detail: () => channel<never>().iterator,
      transcript: () => channel<never>().iterator,
      prompt: note("prompt", async () => {}),
      interrupt: note("interrupt", async () => {}),
      answer: note("answer", async () => {}),
      set: note("agents", (input) => {
        const [agent, connected] = input as [string, boolean]
        return connect(agent, connected)
      }),
    },
    ...(tour === true && {
      tour: {
        prepare: unused,
        fetch: note("tour.fetch", () => Promise.resolve()),
        brief: unused,
        nudge: unused,
        artist: unused,
        keep: unused,
      },
    }),
    forges: {
      list: listForges as never,
      set: note("forges", (input) => {
        const [forge, enabled] = input as [string, boolean]
        return switchForge(forge, enabled)
      }) as never,
    },
    terminals: {
      list: runnerProjects ? async () => [] : unused,
      watch: () => changes.iterator,
      requests: () => requests,
      answerRequest: note("answer request", answerRequest),
      approvals: () => channel<never>().iterator,
      create: note("create", create),
      close: note("close", async () => {}),
      rename: note("rename", async () => {}),
      seen: note("seen", async () => {}),
      // Which project the page shows, which the runner hands its agents' requests by.
      showing: note("showing", async () => {}),
      move: note("move", move),
      restart: note("restart", restart),
      attach: () => new Promise(() => {}),
    },
    // Each terminal's messages are followed with a stream that says nothing.
    messages: {
      watch: (terminalId: string) => {
        followed.push(terminalId)
        return channel<never>().iterator
      },
    },
    history: noHistory,
    works: noWorks,
    feedback: {
      watch: () => {
        const next = channel<FeedbackDraft[]>()
        watches.push(next)
        return next.iterator
      },
      settle: note("settle feedback", (input) =>
        (feedbackCalls.settle ?? (async () => {}))((input as [string, string])[0]),
      ),
      ask: note("ask feedback", async () => {}),
    },
    companions: {
      list: runnerProjects ? async () => ({ items: [], windows: [] }) : unused,
      watch: () => items.iterator,
      content: (...input: Parameters<typeof content>) => {
        calls.push({ call: "content", input })
        return content(...input)
      },
      changeFile: note("change file", (input) => respond("change file", input)),
      changeRange: note("change range", (input) => respond("change range", input)),
      changeRead: note("change read", (input) => respond("change read", input)),
      attach: note("attach", (input) => respond("attach", input)),
      folders: note("folders", (input) => respond("folders", input)),
      wroteTo: note("wrote to", (input) => respond("wrote to", input)),
      repoint: note("repoint", (input) => respond("repoint", input)),
      openInProject: note("open in project", (input) => respond("open in project", input)),
      move: note("move", (input) => respond("move", input)),
      undock: note("undock", (input) => respond("undock", input)),
      close: note("close item", (input) => respond("close item", input)),
      renameWindow: note("rename window", (input) => respond("rename window", input)),
      resetWindowTitle: note("reset window", (input) => respond("reset window", input)),
      // No agent looks at a page here.
      looks: () => channel<never>().iterator,
      answerLook: note("answer look", (input) => respond("answer look", input)),
    },
  } as unknown as RunnerApi
  const listing: RunnerListing = [
    {
      project: { id: project, name: project.toUpperCase(), cwd: "/tmp", pinned: false },
      sessions: [
        {
          session: {
            id: id(8),
            projectId: project,
            name: "Shown",
            visitedAt: 5,
            state: encodeSession(savedSession(shown, 5, id(8))),
          },
          terminals: terminalsOf(shown, listed, id(8)),
          companions,
        },
        {
          session: {
            id: id(9),
            projectId: project,
            name: "Background",
            visitedAt: 1,
            state: encodeSession(savedSession(background, 1, id(9))),
          },
          terminals: terminalsOf(background, [], id(9)),
        },
      ],
    },
  ]
  const options: RunnerBackendOptions = {
    theme: noTheme,
    saveDelay: 10,
    transcripts: true,
    transcriptsAvailable,
    hibernateAfterMinutes: 60,
    agentMode: "herd",
    shippingGate: false,
    worktrees: true,
    ...(nova !== undefined && {
      nova,
      novaFetch: { state: nova ? ("ready" as const) : ("off" as const) },
    }),
    ...(tourHelp !== undefined && { tourHelp }),
    ...(computerUse !== undefined && { computerUse }),
    ...(murmur !== undefined && { murmur }),
    ...(keepMain !== undefined && { keepMain }),
    ...(shells && { shell: shells.shell, shells: shells.shells }),
    ...(forges ? { forges } : {}),
    agents: [
      { agent: "claude", available: true, connected: false },
      { agent: "agy", available: false, connected: false },
    ],
    welcomed: false,
    ...(inboxOrder ? { inboxOrder } : {}),
    ...(inboxSnoozed ? { inboxSnoozed } : {}),
    ...(inboxHistory ? { inboxHistory } : {}),
    ...(feedback ? { feedback } : {}),
    ...(records ? { records } : {}),
    ...(late ? { late } : {}),
  }
  const of = (call: string) => calls.filter((item) => item.call === call).map((item) => item.input)
  const key = (terminalId: string) => ({
    projectId: project,
    workspaceSessionId: id(8),
    terminalId,
  })
  return {
    api,
    listing,
    options,
    probes: {
      changes,
      items,
      inbox,
      statuses,
      computerChanges,
      settingsChanges,
      // What the test pushes as `agents.watch` (with `follows`).
      agentChanges,
      // What the test pushes as `agents.limits` (with `follows`).
      limitChanges,
      preferenceChanges,
      // Changes how the runner answers `preferences.set` from now on.
      answerPreference: (answer: () => Promise<number>) => {
        answers.preference = answer
      },
      watches,
      calls,
      sessionSaves,
      followed,
      of,
      key,
    },
  }
}

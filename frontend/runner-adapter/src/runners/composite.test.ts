import type { ClosedTerminal } from "@novadeck/core/history"
import type { InboxEntry, InboxState } from "@novadeck/core/inbox"
import { noMessages, type MessagesState } from "@novadeck/core/messages"
import type {
  Approval,
  Backend,
  BackendAction,
  BackendConnectionState,
  TerminalRequest,
} from "@novadeck/core/port"
import { workspaceFromSeed } from "@novadeck/core/seed"
import {
  createTerminalState,
  createWorkspaceSession,
  workspaceReducer,
  type WorkspaceAction,
} from "@novadeck/core/state"
import { createStore } from "@novadeck/core/store"
import type { Workspace } from "@novadeck/core/types"
import type {
  PersonSettingsStamps,
  RunnerSettingsState,
  TerminalRequest as RunnerRequest,
} from "@novadeck/protocol"
import { afterEach, vi } from "vitest"

import { runnerSlice, type RunnerBackend } from "../backend"
import { startingTerminal } from "../sessions/seed"
import { context, describe, expect, it } from "../test"
import { channel } from "../testing/channel"
import { id, scriptedRunner } from "../testing/scripted"
import { compositeBackend, type RunnerSlice } from "./composite"

vi.setConfig({ testTimeout: 10_000 })

// The composite over several runners' backends (architecture/multi-runner-frontend.md, 3.3):
// first over two scripted runners, each under its own real backend, then over backends that
// report only what a merge reads.

const vps = "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a"
const takes = async () => {}
// Lets what a commit started reach the runner.
const settled = () => new Promise((resolve) => setTimeout(resolve, 50))

afterEach(() => {
  vi.restoreAllMocks()
})

// This computer's runner with project "home" (terminal 1), and vps's with project "web"
// (terminal 2), or with `there` as vps's project; the page over both, started. With `follows`,
// each tells of its settings and the person's preferences as the test pushes them.
const twoRunners = ({
  there = "web",
  openInFileManager,
  follows = false,
  inboxOrder,
  asks,
}: {
  there?: string
  openInFileManager?: () => Promise<boolean>
  follows?: boolean
  inboxOrder?: readonly string[]
  // vps's agents' requests for a terminal.
  asks?: AsyncIterableIterator<RunnerRequest, undefined>
} = {}) => {
  const here = scriptedRunner({
    shown: [{ id: id(1), lastProcess: "" }],
    project: "home",
    create: () => new Promise(() => {}),
    createSession: takes,
    follows,
    ...(inboxOrder && { inboxOrder }),
  })
  const away = scriptedRunner({
    shown: [{ id: id(2), lastProcess: "" }],
    project: there,
    create: () => new Promise(() => {}),
    createSession: takes,
    follows,
    ...(inboxOrder && { inboxOrder }),
    ...(asks && { requests: asks }),
  })
  const desktop = openInFileManager ? { openInFileManager } : {}
  const composite = compositeBackend([
    {
      id: "laptop",
      name: "this computer",
      runner: runnerSlice(here.api, here.listing, { ...here.options, ...desktop }),
    },
    {
      id: vps,
      name: "vps",
      runner: runnerSlice(away.api, away.listing, {
        ...away.options,
        ...desktop,
        elsewhere: () => "vps",
      }),
    },
  ])
  const { backend } = composite
  let workspace = workspaceFromSeed(backend.seed, { view: "grid", windowedView: "grid", now: 1 })
  backend.commit(workspace, [])
  const commit = (...actions: WorkspaceAction[]): Workspace => {
    workspace = actions.reduce(workspaceReducer, workspace)
    backend.commit(workspace, actions)
    return workspace
  }
  const received: BackendAction[] = []
  const opened: TerminalRequest[] = []
  const stop = backend.start!({
    dispatch: (actions) => received.push(...actions),
    open: (request) => opened.push(request),
  })
  here.probes.statuses.push({ state: "connected", epoch: "here-1" })
  away.probes.statuses.push({ state: "connected", epoch: "vps-1" })
  return {
    ...composite,
    here: here.probes,
    away: away.probes,
    commit,
    received,
    opened,
    stop,
    workspace: () => workspace,
  }
}

const inProject = (projectId: string, terminalId: string) => ({
  projectId,
  workspaceSessionId: id(8),
  terminalId,
})

describe("a page over two runners", () => {
  it("lists both runners' projects, the own runner's first, and the other's terminals on its machine", () => {
    const app = twoRunners()
    const terminals = (projectId: string) =>
      app.backend.seed.projects
        .find((project) => project.id === projectId)!
        .sessions.flatMap((session) => session.terminals)
    expect(app.backend.seed.projects.map((project) => project.id)).toEqual(["home", "web"])
    expect(terminals("home").map((terminal) => terminal.machine)).toEqual([undefined])
    expect(terminals("web").map((terminal) => terminal.machine)).toEqual([vps])
    app.stop()
  })

  it("offers the desktop file manager only to this computer's projects", () => {
    const openInFileManager = async () => true
    const app = twoRunners({ openInFileManager })
    const manager = app.backend.companions!.fileManager!
    expect(manager(inProject("home", id(1)))).toBe(openInFileManager)
    expect(manager(inProject("web", id(2)))).toBeUndefined()
    app.stop()
  })

  it("opens a new terminal on its project's runner, saying which machine it runs on", async () => {
    const app = twoRunners()
    const terminal = app.backend.newTerminal({
      target: { projectId: "web", workspaceSessionId: id(8) },
      directory: "/srv/web",
    })
    expect(terminal.machine).toBe(vps)
    app.commit({
      type: "terminal/add",
      target: { projectId: "web", workspaceSessionId: id(8) },
      terminal,
    })
    await settled()
    const made = (calls: unknown[]) =>
      calls.filter((input) => (input as { id?: string }).id === terminal.id)
    expect(made(app.away.of("create"))).toHaveLength(1)
    expect(made(app.here.of("create"))).toEqual([])
    app.stop()
  })

  it("sends what the person does to a terminal to its own runner alone", async () => {
    const app = twoRunners()
    app.commit({
      type: "terminal/rename",
      target: { projectId: "web", workspaceSessionId: id(8) },
      terminalId: id(2),
      name: "api",
    })
    app.restart(inProject("web", id(2)))
    await settled()
    expect(app.away.of("rename")).toEqual([[id(2), "api"]])
    expect(app.here.of("rename")).toEqual([])
    expect(app.here.of("restart")).toEqual([])
    expect(app.holds(inProject("web", id(2)))).toBe(true)
    expect(app.holds(inProject("home", id(2)))).toBe(false)
    app.stop()
  })

  it("makes a session on its project's runner alone", async () => {
    const app = twoRunners()
    app.commit({
      type: "session/add",
      projectId: "web",
      session: createWorkspaceSession(
        { name: "Second", state: createTerminalState([], "grid", "grid") },
        { id: id(30), now: 2 },
      ),
    })
    await settled()
    expect(app.away.of("create session")).toHaveLength(1)
    expect(app.here.of("create session")).toEqual([])
    app.stop()
  })

  context("where both runners hold a project of one id", () => {
    it("takes the own runner's, and says so in the log", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
      const app = twoRunners({ there: "home" })
      expect(app.backend.seed.projects.map((project) => project.id)).toEqual(["home"])
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("project home"))
      const terminal = app.backend.newTerminal({
        target: { projectId: "home", workspaceSessionId: id(8) },
        directory: "/tmp",
      })
      expect(terminal.machine).toBeUndefined()
      app.stop()
    })
  })
})

// A backend over one runner that has `parts`, with one project, `projectId`.
const slice = (projectId: string, parts: Partial<Backend> = {}): RunnerBackend => ({
  backend: {
    seed: {
      projects: [
        {
          id: projectId,
          name: projectId,
          directory: "/tmp",
          sessions: [{ id: `${projectId}-s`, name: "S", terminals: [], windows: [], items: [] }],
        },
      ],
    },
    newTerminal: () =>
      ({ id: "t", name: "t", directory: "/tmp", status: { state: "starting" } }) as never,
    commit: () => {},
    mountTerminal: () => ({}) as never,
    setFont: () => {},
    telemetry: { ...createStore({}), entry: () => createStore(undefined) },
    ...parts,
  } as Backend,
  holds: () => false,
  idle: async () => {},
  restart: () => {},
  seen: () => () => {},
})

const over = (own: RunnerBackend, other: RunnerBackend) =>
  compositeBackend([
    { id: "laptop", name: "this computer", runner: own },
    { id: vps, name: "vps", runner: other },
  ] satisfies RunnerSlice[] as [RunnerSlice, RunnerSlice]).backend

const entry = (entryId: string, at: number): InboxEntry =>
  ({
    id: entryId,
    at,
    kind: "ask",
    seen: false,
    stopped: false,
    source: {},
  }) as unknown as InboxEntry

const inboxOf = (items: InboxEntry[]) => {
  const answered: string[] = []
  return {
    answered,
    inbox: {
      state: createStore<InboxState>({ items, answering: {}, failed: {} }),
      answer: (entryId: string) => void answered.push(entryId),
      see: () => {},
    },
  }
}

describe("merged views", () => {
  it("lists every runner's account limits, another machine's saying which it is", () => {
    const read = (at: number) => ({ program: "codex", limits: [], at })
    const here = createStore([read(1)])
    const there = createStore([read(2)])
    const backend = over(
      slice("home", { accountLimits: here }),
      slice("web", { accountLimits: there }),
    )
    const readings = backend.accountLimits!
    expect(readings.getSnapshot()).toEqual([read(1), { ...read(2), machine: vps }])
    expect(readings.getSnapshot()).toBe(readings.getSnapshot())
    let heard = 0
    const stop = readings.subscribe(() => (heard += 1))
    there.update(() => [read(3)])
    expect(heard).toBe(1)
    expect(readings.getSnapshot()).toEqual([read(1), { ...read(3), machine: vps }])
    stop()
  })

  it("lists one Inbox, newest first, and answers an entry on the runner that listed it", () => {
    const here = inboxOf([entry("a", 1)])
    const there = inboxOf([entry("b", 3), entry("c", 2)])
    const backend = over(slice("home", { inbox: here.inbox }), slice("web", { inbox: there.inbox }))
    expect(backend.inbox!.state.getSnapshot().items.map((each) => each.id)).toEqual(["b", "c", "a"])
    backend.inbox!.answer("c", { kind: "dismiss" } as never)
    backend.inbox!.answer("a", { kind: "dismiss" } as never)
    expect(there.answered).toEqual(["c"])
    expect(here.answered).toEqual(["a"])
  })

  it("keeps the own runner's entry where two runners list one id", () => {
    const mine = entry("same", 1)
    const backend = over(
      slice("home", { inbox: inboxOf([mine]).inbox }),
      slice("web", { inbox: inboxOf([entry("same", 9)]).inbox }),
    )
    expect(backend.inbox!.state.getSnapshot().items).toEqual([mine])
  })

  it("keeps a merged store's snapshot until a runner's changes", () => {
    const here = inboxOf([entry("a", 1)])
    const backend = over(
      slice("home", { inbox: here.inbox }),
      slice("web", { inbox: inboxOf([]).inbox }),
    )
    const state = backend.inbox!.state
    const first = state.getSnapshot()
    expect(state.getSnapshot()).toBe(first)
    const woken = vi.fn<() => void>()
    state.subscribe(woken)
    here.inbox.state.update((was) => ({ ...was, items: [entry("a", 1), entry("d", 4)] }))
    expect(woken).toHaveBeenCalled()
    expect(state.getSnapshot().items.map((each) => each.id)).toEqual(["d", "a"])
  })

  it("lists one History, newest first, and restores a row on the runner that kept it", () => {
    const row = (rowId: string, projectId: string, closedAt: number) =>
      ({ id: rowId, projectId, closedAt }) as ClosedTerminal
    const restored: string[] = []
    const historyOf = (rows: ClosedTerminal[]) => ({
      state: createStore({ rows }),
      list: async () => rows,
    })
    const backend = over(
      slice("home", {
        history: historyOf([row("h1", "home", 5)]),
        newTerminal: (input) => {
          restored.push(`here ${input.closed}`)
          return { id: "x" } as never
        },
      }),
      slice("web", {
        history: historyOf([row("w1", "web", 7), row("w2", "web", 1)]),
        newTerminal: (input) => {
          restored.push(`vps ${input.closed}`)
          return { id: "y" } as never
        },
      }),
    )
    expect(backend.history!.state.getSnapshot().rows.map((each) => each.id)).toEqual([
      "w1",
      "h1",
      "w2",
    ])
    const restore = backend.newTerminal({
      target: { projectId: "web", workspaceSessionId: "web-s" },
      directory: "/tmp",
      closed: "w2",
    })
    expect(restored).toEqual(["vps w2"])
    expect(restore.machine).toBe(vps)
  })

  it("lists every runner's approvals and answers one on the runner that asked", () => {
    const answered: string[] = []
    const approvalsOf = (who: string, requestIds: string[]) => ({
      pending: createStore(
        requestIds.map((requestId) => ({ requestId, from: "t", terminalId: "t" }) as Approval),
      ),
      answer: (requestId: string) => void answered.push(`${who} ${requestId}`),
    })
    const backend = over(
      slice("home", { approvals: approvalsOf("here", ["r1"]) }),
      slice("web", { approvals: approvalsOf("vps", ["r2"]) }),
    )
    expect(backend.approvals!.pending.getSnapshot().map((each) => each.requestId)).toEqual([
      "r1",
      "r2",
    ])
    backend.approvals!.answer("r2", true)
    expect(answered).toEqual(["vps r2"])
  })

  it("merges messages, pauses every runner, and releases a thread on the runner that has it", () => {
    const told: string[] = []
    const messagesOf = (who: string, state: MessagesState) => ({
      state: createStore(state),
      pause: (paused: boolean) => void told.push(`${who} pause ${paused}`),
      release: (thread: string) => void told.push(`${who} release ${thread}`),
      stop: (thread: string) => void told.push(`${who} stop ${thread}`),
    })
    const backend = over(
      slice("home", { messages: messagesOf("here", noMessages) }),
      slice("web", {
        messages: messagesOf("vps", { ...noMessages, releasing: { "t-1": "asked" } }),
      }),
    )
    expect(backend.messages!.state.getSnapshot().releasing).toEqual({ "t-1": "asked" })
    backend.messages!.pause(true)
    backend.messages!.release("t-1")
    expect(told).toEqual(["here pause true", "vps pause true", "vps release t-1"])
  })

  it("lists a project's folder, and syncs its checkout, on the project's runner", async () => {
    const asked: string[] = []
    const filesOf = (who: string) => ({
      state: createStore({ projects: {} }),
      list: async (projectId: string, folder: string) => {
        asked.push(`${who} list ${projectId} ${folder}`)
        return { entries: [] } as never
      },
      sync: async (projectId: string) => {
        asked.push(`${who} sync ${projectId}`)
        return {} as never
      },
    })
    const backend = over(
      slice("home", { files: filesOf("here") }),
      slice("web", { files: filesOf("vps") }),
    )
    await backend.files!.list("web", "src")
    await backend.files!.sync!("web")
    await backend.files!.list("home", "")
    expect(asked).toEqual(["vps list web src", "vps sync web", "here list home "])
  })

  it("says the worst of the runners' connections", () => {
    const vpsConnection = createStore<BackendConnectionState>("connected")
    const backend = over(
      slice("home", { connection: createStore<BackendConnectionState>("connected") }),
      slice("web", { connection: vpsConnection }),
    )
    expect(backend.connection!.getSnapshot()).toBe("connected")
    vpsConnection.update(() => "reconnecting")
    expect(backend.connection!.getSnapshot()).toBe("reconnecting")
  })

  it("lists every runner's busy terminals, and none where a runner can't say", async () => {
    const both = over(
      slice("home", { busyTerminals: async () => ({ busy: ["1"], unknown: [] }) }),
      slice("web", { busyTerminals: async () => ({ busy: ["2"], unknown: ["3"] }) }),
    )
    expect(await both.busyTerminals!()).toEqual({ busy: ["1", "2"], unknown: ["3"] })
    const one = over(
      slice("home", { busyTerminals: async () => ({ busy: ["1"], unknown: [] }) }),
      slice("web", { busyTerminals: async () => undefined }),
    )
    expect(await one.busyTerminals!()).toBeUndefined()
  })

  it("arranges the switcher on every runner, each with its own projects", async () => {
    const arranged: string[] = []
    const arranging = (who: string) => async (arrangement: { order: readonly string[] }) =>
      void arranged.push(`${who} ${arrangement.order.join(",")}`)
    const backend = over(
      slice("home", { arrange: arranging("here") }),
      slice("web", { arrange: arranging("vps") }),
    )
    await backend.arrange!({ order: ["web", "home"], pinned: [] })
    expect(arranged).toEqual(["here home", "vps web"])
  })

  it("tells every runner which project and terminal the person uses", () => {
    const told: string[] = []
    const telling = (who: string): Partial<Backend> => ({
      showingProject: (projectId) => void told.push(`${who} shows ${projectId}`),
      activeTerminal: (terminalId) => void told.push(`${who} uses ${terminalId}`),
    })
    const backend = over(slice("home", telling("here")), slice("web", telling("vps")))
    backend.showingProject!("web", true)
    backend.activeTerminal!("t2")
    expect(told).toEqual(["here shows web", "vps shows web", "here uses t2", "vps uses t2"])
  })
})

describe("a page over one runner", () => {
  it("is that runner's backend: its seed and stores, unmerged", () => {
    const connection = createStore<BackendConnectionState>("connected")
    const inbox = inboxOf([entry("a", 1)]).inbox
    const own = slice("home", { connection, inbox })
    const { backend } = compositeBackend([{ id: "laptop", name: "this computer", runner: own }])
    expect(backend.seed).toBe(own.backend.seed)
    expect(backend.telemetry).toBe(own.backend.telemetry)
    expect(backend.connection).toBe(connection)
    expect(backend.inbox!.state).toBe(inbox.state)
  })

  it("hands its runner the workspace and actions as they are", () => {
    const commits: [Workspace, readonly WorkspaceAction[]][] = []
    const own = slice("home", {
      commit: (workspace, actions) => void commits.push([workspace, actions]),
    })
    const { backend } = compositeBackend([{ id: "laptop", name: "this computer", runner: own }])
    const workspace = workspaceFromSeed(backend.seed, {
      view: "grid",
      windowedView: "grid",
      now: 1,
    })
    const actions: WorkspaceAction[] = [
      { type: "project/renamed", projectId: "home", name: "Home" },
    ]
    backend.commit(workspace, actions)
    expect(commits[0]![0]).toBe(workspace)
    expect(commits[0]![1]).toBe(actions)
  })
})

// A backend over one runner, with project `projectId`, whose every call with a key notes
// `who` and the call's name in `log`, and whose Inbox, History, works and messages hold
// `entry`, `row`, `root` and `thread`.
const recording = (
  who: string,
  projectId: string,
  log: string[],
  {
    entry: entryId,
    row,
    root,
    thread,
  }: { entry: string; row: string; root: string; thread: string },
): RunnerBackend => {
  const noted =
    <R>(name: string, answer?: R) =>
    (): R => {
      log.push(`${who} ${name}`)
      return answer as R
    }
  const store = slice(projectId, {
    mountTerminal: noted("mount", {} as never),
    typeInto: noted("typeInto", true),
    observing: noted("observing", true),
    takeControl: noted("takeControl", Promise.resolve()),
    releaseLead: noted("releaseLead"),
    resetTitle: noted("resetTitle"),
    moveTerminal: noted("moveTerminal", Promise.resolve({} as never)),
    syncProject: noted("syncProject", Promise.resolve(undefined)),
    telemetry: { ...createStore({}), entry: noted("telemetry.entry", createStore(undefined)) },
    conversations: {
      conversation: noted("conversation", createStore({} as never)),
      send: noted("send", Promise.resolve()),
      interrupt: noted("interrupt", Promise.resolve({} as never)),
      answer: noted("answer", Promise.resolve()),
      refused: () => false,
    } as never,
    companions: {
      follow: noted("follow", () => {}),
      save: noted("save", Promise.resolve({} as never)),
      trouble: noted("trouble"),
    } as never,
    messages: {
      state: createStore({ ...noMessages, failed: { [thread]: "no" } }),
      pause: () => {},
      release: noted("release"),
      stop: noted("stop"),
      waits: noted("waits", true),
    },
    inbox: {
      state: createStore<InboxState>({ items: [entry(entryId, 1)], answering: {}, failed: {} }),
      answer: noted("inbox.answer"),
      see: noted("inbox.see"),
      read: noted("inbox.read"),
      dismiss: noted("inbox.dismiss"),
      snooze: noted("inbox.snooze"),
      order: createStore<readonly string[]>([]),
      arrange: noted("inbox.arrange"),
      readFinishes: noted("inbox.readFinishes"),
    },
    history: {
      state: createStore({ rows: [{ id: row, projectId, closedAt: 1 } as ClosedTerminal] }),
      list: noted("history.list", Promise.resolve([])),
    },
    works: {
      state: createStore({
        works: [{ root, projectId } as never],
        synced: true,
        reported: true,
      }),
      watch: () => () => {},
      look: noted("works.look"),
      show: noted("works.show", Promise.resolve(null)),
      close: noted("works.close", Promise.resolve({} as never)),
      fetch: noted("works.fetch", Promise.resolve()),
      origins: noted("works.origins", Promise.resolve([])),
      // Each runner knows its own terminal alone.
      leaving: async () => [{ root, terminalId: who, branch: "b", holds: "1 commit" }],
      answerLeaving: noted("works.answerLeaving", Promise.resolve()),
      preview: noted("works.preview", Promise.resolve({} as never)),
    },
  })
  return {
    ...store,
    holds: () => {
      log.push(`${who} holds`)
      return true
    },
    restart: noted("restart"),
    seen: noted("seen", () => {}),
  }
}

describe("calls over two runners", () => {
  it("send every call with a key to the runner that owns what it names", async () => {
    const log: string[] = []
    const { backend, holds, restart, seen } = compositeBackend([
      {
        id: "laptop",
        name: "this computer",
        runner: recording("here", "home", log, {
          entry: "e1",
          row: "r1",
          root: "/a",
          thread: "t1",
        }),
      },
      {
        id: vps,
        name: "vps",
        runner: recording("vps", "web", log, { entry: "e2", row: "r2", root: "/b", thread: "t2" }),
      },
    ])
    const key = { projectId: "web", workspaceSessionId: "web-s", terminalId: "t" }
    const element = {} as HTMLElement
    backend.mountTerminal(element, key, {} as never)
    backend.typeInto!(key, "x")
    backend.observing!(key)
    await backend.takeControl!(key)
    backend.releaseLead!(key)
    backend.resetTitle!(key)
    await backend.moveTerminal!(key, "web-s2")
    await backend.syncProject!("web")
    backend.telemetry.entry({ context: "web/web-s", terminalId: "t" })
    backend.conversations!.conversation(key)
    await backend.conversations!.send(key, "hi")
    await backend.conversations!.interrupt(key)
    await backend.conversations!.answer(key, "q", {} as never)
    backend.companions!.follow(key, "i" as never, { reveal: undefined }, () => {})
    await backend.companions!.save(key, "i" as never, "text", 1 as never)
    backend.companions!.trouble(key, "i" as never, 0, [])
    backend.messages!.release("t2")
    backend.messages!.stop("t2")
    backend.messages!.waits!(key, null)
    backend.inbox!.answer("e2", {} as never)
    backend.inbox!.see("e2")
    backend.inbox!.read!(["e2"])
    backend.inbox!.dismiss!("e2")
    backend.inbox!.snooze!("e2", true)
    backend.inbox!.arrange!(["e2@1"])
    backend.inbox!.readFinishes!([{ context: "web/web-s", terminalId: "t" }])
    await backend.history!.list("web")
    backend.works!.look("/b")
    await backend.works!.show("/b")
    await backend.works!.close("/b")
    await backend.works!.fetch!("web")
    await backend.works!.origins!("web")
    await backend.works!.leaving!("web", ["t"])
    await backend.works!.answerLeaving!("web", [], false)
    await backend.works!.preview("web", "a.ts")
    holds(key)
    restart(key)
    seen(key)
    // Every call reached vps alone, but the own runner's Inbox order, which it keeps empty.
    expect(log.filter((line) => !line.startsWith("vps "))).toEqual(["here inbox.arrange"])
    expect(log.filter((line) => line.startsWith("vps "))).toHaveLength(37)
  })

  it("leaves out a call some runner lacks, as a backend without it does", () => {
    const own = slice("home", {
      conversations: {
        send: async () => {},
        takeBack: async () => {},
        refused: () => false,
      } as never,
    })
    const older = slice("web", {
      conversations: { send: async () => {}, refused: () => false } as never,
    })
    const backend = over(own, older)
    expect(backend.conversations!.send).toBeDefined()
    expect(backend.conversations!.takeBack).toBeUndefined()
    expect(
      compositeBackend([{ id: "laptop", name: "this computer", runner: own }]).backend
        .conversations!.takeBack,
    ).toBeDefined()
  })
})

describe("what the runners report", () => {
  // Two runners whose backends report what the test dispatches through `report`.
  const reporting = () => {
    const sinks: { dispatch: (actions: readonly BackendAction[]) => void }[] = []
    const starting: Partial<Backend> = {
      start: (sink) => {
        sinks.push(sink)
        return () => {}
      },
    }
    const backend = over(slice("home", starting), slice("web", starting))
    const received: (readonly BackendAction[])[] = []
    backend.start!({ dispatch: (actions) => void received.push(actions), open: () => {} })
    return { backend, received, report: { here: sinks[0]!, vps: sinks[1]! } }
  }
  const session = (terminalId: string) =>
    createWorkspaceSession(
      {
        name: "S",
        state: createTerminalState([startingTerminal(terminalId, "/tmp")], "grid", "grid"),
      },
      { id: "s", now: 1 },
    )
  const project = (projectId: string, terminalId: string) => ({
    id: projectId,
    name: projectId,
    directory: "/tmp",
    activeSessionId: "s",
    history: [session(terminalId)],
  })
  const machines = (action: BackendAction): (string | undefined)[] => {
    if (action.type === "terminal/add") return [action.terminal.machine]
    if (action.type === "session/arrived")
      return action.session.state.roster.terminals.map((terminal) => terminal.machine)
    if (action.type === "project/sync")
      return action.project.history.flatMap((each) =>
        each.state.roster.terminals.map((terminal) => terminal.machine),
      )
    return []
  }

  it("puts another runner's terminals on its machine, however they arrive", () => {
    const { received, report } = reporting()
    report.vps.dispatch([
      { type: "project/sync", project: project("web", "t1") },
      { type: "session/arrived", projectId: "web", session: session("t2") },
      {
        type: "terminal/add",
        target: { projectId: "web", workspaceSessionId: "s" },
        terminal: startingTerminal("t3", "/tmp"),
      },
    ])
    expect(received.flat().flatMap(machines)).toEqual([vps, vps, vps])
  })

  it("hands on the own runner's reports as they are", () => {
    const { received, report } = reporting()
    const actions: BackendAction[] = [
      {
        type: "terminal/add",
        target: { projectId: "home", workspaceSessionId: "s" },
        terminal: startingTerminal("t1", "/tmp"),
      },
    ]
    report.here.dispatch(actions)
    expect(received).toEqual([actions])
    expect(received[0]).toBe(actions)
  })

  it("keeps the own runner's project where another runner lays in one of its id", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const { received, report } = reporting()
    report.vps.dispatch([
      { type: "project/sync", project: project("home", "t9") },
      {
        type: "terminal/add",
        target: { projectId: "home", workspaceSessionId: "s" },
        terminal: startingTerminal("t8", "/tmp"),
      },
    ])
    expect(received).toEqual([])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("project home"))
  })

  it("says which machine a project synced from another runner runs on", async () => {
    const seeded = await over(
      slice("home", { syncProject: async () => undefined }),
      slice("web", {
        syncProject: async () => ({
          id: "web",
          name: "web",
          directory: "/tmp",
          sessions: [
            {
              id: "s",
              name: "S",
              terminals: [startingTerminal("t1", "/tmp")],
              windows: [],
              items: [],
            },
          ],
        }),
      }),
    ).syncProject!("web")
    expect(seeded!.sessions[0]!.terminals[0]!.machine).toBe(vps)
  })
})

// Stamps for each of the person's settings, 0 where not given.
const stamps = (given: Partial<PersonSettingsStamps>): PersonSettingsStamps => ({
  welcomed: 0,
  inboxOrder: 0,
  worktrees: 0,
  agentMode: 0,
  shippingGate: 0,
  ...given,
})

// The runner's settings as a device left them.
const settingsWith = (changed: Partial<RunnerSettingsState> = {}): RunnerSettingsState => ({
  transcripts: true,
  transcriptsAvailable: true,
  welcomed: false,
  inboxOrder: [],
  inboxSnoozed: [],
  inboxHistory: [],
  hibernateAfterMinutes: 60,
  agentModes: true,
  agentMode: "herd",
  shippingGate: false,
  worktrees: false,
  ...changed,
})

// What a runner was asked to keep of the person's preferences: key, value and stamp.
const preferenceSets = (calls: unknown[]) =>
  calls.map((input) => {
    const [key, value, , stamp] = input as [string, string | null, string, unknown]
    return { key, value, stamp }
  })

describe("the person's settings over two runners (3.6)", () => {
  it("shows the newest of each preference, carried to the runner that differs", async () => {
    const app = twoRunners({ follows: true })
    const heard: Record<string, string | null>[] = []
    app.backend.preferences!.subscribe((values) => heard.push({ ...values }))
    app.here.preferenceChanges.push({
      values: { appearance: '"dusk"' },
      at: { appearance: 10 },
      revision: 1,
      writer: null,
    })
    await settled()
    expect(heard).toEqual([{ appearance: '"dusk"' }])
    // vps comes back with what another device chose later.
    app.away.preferenceChanges.push({
      values: { appearance: '"noon"' },
      at: { appearance: 20 },
      revision: 4,
      writer: null,
    })
    await settled()
    expect(heard.at(-1)).toEqual({ appearance: '"noon"' })
    expect(preferenceSets(app.here.of("preference"))).toEqual([
      { key: "appearance", value: '"noon"', stamp: { at: 20, carried: true } },
    ])
    expect(app.away.of("preference")).toEqual([])
    app.stop()
  })

  it("sends the person's own change to every runner", async () => {
    const app = twoRunners({ follows: true })
    for (const runner of [app.here, app.away])
      runner.preferenceChanges.push({ values: {}, revision: 1, writer: null })
    await settled()
    app.backend.preferences!.set("appearance", '"dawn"')
    const [here] = preferenceSets(app.here.of("preference"))
    expect(here).toMatchObject({ key: "appearance", value: '"dawn"' })
    expect(preferenceSets(app.away.of("preference"))).toEqual([here])
    app.stop()
  })

  it("sends a change of agent mode, the gate and worktrees to every runner, and carries the newest", async () => {
    const app = twoRunners({ follows: true })
    app.backend.agentMode!.set("solo")
    app.backend.worktrees!.set(false)
    app.backend.shippingGate!.set(true)
    app.backend.agents!.finishWelcome()
    // Each as the person changed it here, when (`at`).
    for (const runner of [app.here, app.away])
      expect(runner.of("settings")).toEqual([
        { agentMode: "solo", at: expect.any(Number) },
        { worktrees: false, at: expect.any(Number) },
        { shippingGate: true, at: expect.any(Number) },
        { welcomed: true, at: expect.any(Number) },
      ])
    app.here.settingsChanges.push(
      settingsWith({ agentMode: "solo", at: stamps({ agentMode: 50 }) }),
    )
    app.away.settingsChanges.push(
      settingsWith({ agentMode: "herd", at: stamps({ agentMode: 20 }) }),
    )
    await settled()
    expect(app.away.of("settings").at(-1)).toEqual({ agentMode: "solo", at: 50, carried: true })
    app.stop()
  })

  it("keeps the person's project order and pins as one preference", async () => {
    const app = twoRunners({ follows: true })
    app.here.preferenceChanges.push({
      values: { "projects-order": JSON.stringify({ order: ["web"], pinned: ["web"] }) },
      at: { "projects-order": 5 },
      revision: 1,
      writer: null,
    })
    await settled()
    // Each runner is sent its own projects' order too, which this one never answers.
    void app.backend.arrange!({ order: ["home", "web"], pinned: [] }).catch(() => {})
    const sent = preferenceSets(app.here.of("preference")).find(
      (each) => each.key === "projects-order",
    )
    expect(JSON.parse(sent!.value!)).toEqual({ order: ["home", "web"], pinned: [] })
    app.stop()
  })

  it("keeps the Inbox's order whole on every runner", async () => {
    const app = twoRunners({ follows: true, inboxOrder: [] })
    app.backend.inbox!.arrange!(["x@1", "y@2"])
    await settled()
    for (const runner of [app.here, app.away])
      expect(runner.of("settings")).toContainEqual({
        inboxOrder: ["x@1", "y@2"],
        at: expect.any(Number),
      })
    expect(app.backend.inbox!.order!.getSnapshot()).toEqual(["x@1", "y@2"])
    app.stop()
  })

  it("pauses a runner that comes back as the person last asked", async () => {
    const told: string[] = []
    const connection = createStore<BackendConnectionState>("connected")
    const messagesOf = (who: string) => ({
      state: createStore(noMessages),
      pause: (paused: boolean) => void told.push(`${who} pause ${paused}`),
      release: () => {},
      stop: () => {},
    })
    const backend = over(
      slice("home", { messages: messagesOf("here") }),
      slice("web", { messages: messagesOf("vps"), connection }),
    )
    const stop = backend.start!({ dispatch: () => {}, open: () => {} })
    backend.messages!.pause(true)
    connection.update(() => "reconnecting")
    connection.update(() => "connected")
    expect(told).toEqual(["here pause true", "vps pause true", "vps pause true"])
    stop()
  })
})

describe("an agent on another machine asking for a terminal", () => {
  it("tells that runner which project this page shows, and opens the terminal there", async () => {
    const asks = channel<RunnerRequest>()
    const app = twoRunners({ asks: asks.iterator })
    app.backend.showingProject!("web")
    await settled()
    // vps learns this page shows its project, so its agents' requests come here.
    expect(app.away.of("showing")).toContain("web")
    asks.push({
      requestId: "r-1",
      from: "agent-on-vps",
      sessionId: id(8),
      cwd: "/srv/web",
      focus: false,
    })
    await vi.waitFor(() => expect(app.opened).toHaveLength(1))
    // The app adds it where its "+" would: the project it shows, which runs on vps.
    const terminal = app.backend.newTerminal({
      target: { projectId: "web", workspaceSessionId: id(8) },
      directory: app.opened[0]!.directory,
    })
    expect(terminal.machine).toBe(vps)
    app.commit({
      type: "terminal/add",
      target: { projectId: "web", workspaceSessionId: id(8) },
      terminal,
    })
    await settled()
    expect(app.away.of("create")).toContainEqual(expect.objectContaining({ id: terminal.id }))
    expect(app.here.of("create")).not.toContainEqual(expect.objectContaining({ id: terminal.id }))
    app.stop()
  })
})

describe("a page over one runner, as every page is with Machines off", () => {
  it("is that runner's own in every setting of the person's", () => {
    const one = scriptedRunner({ shown: [], follows: true, inboxOrder: [] })
    const own = runnerSlice(one.api, one.listing, one.options)
    const { backend } = compositeBackend([{ id: "here", name: "this computer", runner: own }])
    expect(backend.preferences).toBe(own.backend.preferences)
    expect(backend.agentMode).toBe(own.backend.agentMode)
    expect(backend.shippingGate).toBe(own.backend.shippingGate)
    expect(backend.worktrees).toBe(own.backend.worktrees)
    expect(backend.agents).toBe(own.backend.agents)
    expect(backend.arranged).toBe(own.backend.arranged)
    expect(backend.arrange).toBe(own.backend.arrange)
    expect(backend.inbox!.order).toBe(own.backend.inbox!.order)
    // The Inbox's order goes as it did: trimmed to the runner's own entries.
    backend.inbox!.arrange!(["gone@1"])
    expect(one.probes.of("settings")).toEqual([{ inboxOrder: ["gone@1"] }])
  })
})

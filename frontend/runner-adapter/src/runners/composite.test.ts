import type { ClosedTerminal } from "@novadeck/core/history"
import type { InboxEntry, InboxState } from "@novadeck/core/inbox"
import { noMessages, type MessagesState } from "@novadeck/core/messages"
import type { Approval, Backend, BackendAction, BackendConnectionState } from "@novadeck/core/port"
import { workspaceFromSeed } from "@novadeck/core/seed"
import {
  createTerminalState,
  createWorkspaceSession,
  workspaceReducer,
  type WorkspaceAction,
} from "@novadeck/core/state"
import { createStore } from "@novadeck/core/store"
import type { Workspace } from "@novadeck/core/types"
import { afterEach, vi } from "vitest"

import { runnerSlice, type RunnerBackend } from "../backend"
import { context, describe, expect, it } from "../test"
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
// (terminal 2), or with `there` as vps's project; the page over both, started.
const twoRunners = ({ there = "web" }: { there?: string } = {}) => {
  const here = scriptedRunner({
    shown: [{ id: id(1), lastProcess: "" }],
    project: "home",
    create: () => new Promise(() => {}),
    createSession: takes,
  })
  const away = scriptedRunner({
    shown: [{ id: id(2), lastProcess: "" }],
    project: there,
    create: () => new Promise(() => {}),
    createSession: takes,
  })
  const composite = compositeBackend([
    {
      id: "laptop",
      name: "this computer",
      runner: runnerSlice(here.api, here.listing, here.options),
    },
    { id: vps, name: "vps", runner: runnerSlice(away.api, away.listing, away.options) },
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
  const stop = backend.start!({ dispatch: (actions) => received.push(...actions), open: () => {} })
  here.probes.statuses.push({ state: "connected", epoch: "here-1" })
  away.probes.statuses.push({ state: "connected", epoch: "vps-1" })
  return {
    ...composite,
    here: here.probes,
    away: away.probes,
    commit,
    received,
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

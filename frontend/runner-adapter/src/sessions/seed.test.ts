import { setTerminalProcess, setTerminalStatus } from "@novadeck/core/roster"
import { workspaceFromSeed } from "@novadeck/core/seed"
import { createTerminalState } from "@novadeck/core/state"
import { showsHandle } from "@novadeck/core/terminals/handle"
import type {
  TerminalStatus,
  WorkspaceSession as Session,
  WorkspaceState,
} from "@novadeck/core/types"
import type { Project, TerminalSummary, WorkspaceSession } from "@novadeck/protocol"
import { afterEach, vi } from "vitest"

import { context, describe, expect, it } from "../test"
import {
  cleanlyExited,
  lostTerminals,
  runnerSeed,
  runnerTerminal,
  type RunnerListing,
} from "./seed"
import { encodeSession } from "./state"

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const project = (n: number): Project => ({
  id: uuid(n),
  name: `Project ${n}`,
  cwd: `/work/${n}`,
  pinned: false,
})
// A terminal as the runner reports it: live, unless `started` says it keeps it only saved.
const summary = (
  n: number,
  session: number,
  change: Partial<TerminalSummary> = {},
): TerminalSummary => ({
  id: uuid(n),
  sessionId: uuid(session),
  title: "Terminal",
  titleSource: { kind: "default" },
  handle: `t${n}`,
  ledBy: null,
  openedBy: null,
  agentRan: false,
  restorable: false,
  busy: false,
  started: true,
  sleeping: false,
  restingAgent: null,
  lastTurnAt: null,
  command: null,
  lastProgram: null,
  cwd: "/work/1",
  cols: 80,
  rows: 24,
  exit: null,
  run: 1,
  process: { name: "zsh", argv: null },
  agent: null,
  ready: null,
  startup: null,
  activity: null,
  shellCommand: null,
  telemetry: null,
  reported: null,
  ...change,
})
const kept = (n: number, session: number, change: Partial<TerminalSummary> = {}) =>
  summary(n, session, { started: false, run: 0, process: null, ...change })
const foreground = (name: string) => ({ process: { name, argv: null } })
// A session the UI saved, having laid out these terminals.
const saved = (
  id: number,
  visitedAt: number | null,
  ids: readonly number[],
  change: Partial<WorkspaceState> = {},
): WorkspaceSession => {
  const metadata = ids.map((n) => ({
    id: uuid(n),
    name: "",
    directory: "/work/1",
    command: "",
    process: "",
    state: "idle" as const,
  }))
  const state = createTerminalState(metadata, "grid", "grid")
  return {
    id: uuid(id),
    projectId: uuid(1),
    name: `Session ${id}`,
    visitedAt,
    state: encodeSession({
      id: uuid(id),
      name: `Session ${id}`,
      visitedAt,
      state: { ...state, ...change },
    }),
  }
}
const fresh = (id: number, projectId = 1): WorkspaceSession => ({
  id: uuid(id),
  projectId: uuid(projectId),
  name: `Session ${id}`,
  visitedAt: null,
  state: null,
})
const defaults = { view: "focus", windowedView: "grid", now: 99 } as const

// The first terminal after the backend reports `status`, then `process`, as it does.
const run = (current: Session, status: TerminalStatus, process: string): Session => {
  const id = current.state.roster.terminals[0]!.id
  const roster = setTerminalProcess(
    setTerminalStatus(current.state.roster, id, status),
    id,
    process,
  )
  return { ...current, state: { ...current.state, roster } }
}
const first = (current: Session) => current.state.roster.terminals[0]!
const seeded = (session: WorkspaceSession, terminals: TerminalSummary[]) =>
  workspaceFromSeed(
    runnerSeed([{ project: project(1), sessions: [{ session, terminals }] }]),
    defaults,
  ).projects[0]!.history[0]!

afterEach(() => {
  localStorage.clear()
  vi.unstubAllGlobals()
})

describe("the session a window opens in a project", () => {
  const key = "0b0f6a5e-1c3d-4e8f-9a7b-2d4c6e8f0a1b"
  const listing: RunnerListing = [
    {
      project: project(1),
      sessions: [
        { session: saved(10, 100, [20]), terminals: [] },
        { session: saved(11, 900, [21]), terminals: [] },
      ],
    },
  ]
  const opened = () => {
    const [one] = workspaceFromSeed(runnerSeed(listing), defaults).projects
    return one!.activeSessionId
  }

  it("is the one the window showed last, where it kept one", () => {
    vi.stubGlobal("novadeck", { windowKey: key })
    localStorage.setItem(`novadeck:window-session:${key}:${uuid(1)}`, uuid(10))
    expect(opened()).toBe(uuid(10))
  })

  it("is the one visited last without one, in a browser, or for a session that is gone", () => {
    expect(opened()).toBe(uuid(11))
    localStorage.setItem(`novadeck:window-session:${key}:${uuid(1)}`, uuid(10))
    expect(opened()).toBe(uuid(11))
    vi.stubGlobal("novadeck", { windowKey: key })
    localStorage.setItem(`novadeck:window-session:${key}:${uuid(1)}`, uuid(99))
    expect(opened()).toBe(uuid(11))
  })
})

describe("runner seed", () => {
  context("on a first run", () => {
    const listing: RunnerListing = [
      { project: project(1), sessions: [{ session: fresh(10), terminals: [] }] },
    ]

    it("seeds the projects in the runner's order, each with its pin, and none in the workspace", () => {
      const arranged: RunnerListing = [2, 1].map((n) => ({
        project: { ...project(n), pinned: n === 1 },
        sessions: [{ session: fresh(10 * n), terminals: [] }],
      }))
      const seed = runnerSeed(arranged)
      expect(seed.projects.map(({ id, pinned }) => [id, pinned])).toEqual([
        [uuid(2), false],
        [uuid(1), true],
      ])
      expect(workspaceFromSeed(seed, defaults).projects.map((each) => each)).not.toContainEqual(
        expect.objectContaining({ pinned: expect.anything() }),
      )
    })

    it("opens the only project with an empty session in the default views", () => {
      const workspace = workspaceFromSeed(runnerSeed(listing), defaults)
      expect(workspace.activeProjectId).toBe(uuid(1))
      expect(workspace.projects[0]).toMatchObject({
        directory: "/work/1",
        activeSessionId: uuid(10),
      })
      expect(workspace.projects[0]!.history[0]!.state).toMatchObject({
        view: "focus",
        roster: { terminals: [] },
      })
    })
  })

  context("with a saved view and the runner's terminals", () => {
    const listing: RunnerListing = [
      {
        project: project(1),
        sessions: [
          {
            // The view laid out 20, 21 and 24, and selected 24, which the runner no longer has.
            session: saved(10, 500, [20, 21, 24], { selected: uuid(24), view: "canvas" }),
            terminals: [
              summary(20, 10, { ...foreground("node"), title: "server", cwd: "/work/1/api" }),
              kept(21, 10, { title: "gone" }),
              summary(22, 10, { ...foreground("vim"), command: "vim" }),
              summary(23, 10, { exit: { code: 1, signal: null, ranMs: 9_000 }, process: null }),
            ],
          },
        ],
      },
    ]
    const state = workspaceFromSeed(runnerSeed(listing), defaults).projects[0]!.history[0]!.state

    it("shows the runner's terminals with its names, directories and live status", () => {
      expect(state.view).toBe("canvas")
      expect(state.roster.terminals[0]).toMatchObject({
        id: uuid(20),
        name: "server",
        directory: "/work/1/api",
        state: "running",
        process: "node",
      })
    })

    it("keeps a terminal the runner has no shell for in place, waiting for a fresh one", () => {
      expect(state.roster.terminals[1]).toMatchObject({
        id: uuid(21),
        name: "gone",
        state: "starting",
      })
      expect([...lostTerminals(listing)]).toEqual([uuid(21)])
    })

    it("lists terminals the view didn't know after the others, as the runner names them", () => {
      expect(state.roster.terminals.slice(2)).toMatchObject([
        { id: uuid(22), name: "Terminal", command: "vim", state: "running" },
        { id: uuid(23), name: "Terminal", state: "exited", exitCode: 1 },
      ])
    })

    it("drops what it kept of a terminal the runner no longer has, handing selection on", () => {
      expect(state.roster.terminals.map((terminal) => terminal.id)).not.toContain(uuid(24))
      expect(state.layout.canvas.geometry[uuid(24)]).toBeUndefined()
      expect(state.selected).toBe(uuid(20))
    })
  })

  context("with terminals the runner says can be restored or run a program", () => {
    const listing: RunnerListing = [
      {
        project: project(1),
        sessions: [
          {
            session: fresh(10),
            terminals: [
              summary(40, 10, { restorable: true, busy: true }),
              summary(41, 10, { restorable: false, busy: false }),
              summary(42, 10),
            ],
          },
        ],
      },
    ]
    const { terminals } = workspaceFromSeed(runnerSeed(listing), defaults).projects[0]!.history[0]!
      .state.roster

    it("keeps both where they are true, and nothing where they are false or absent", () => {
      expect(terminals[0]).toMatchObject({ restorable: true, busy: true })
      for (const terminal of terminals.slice(1)) {
        expect(terminal).not.toHaveProperty("restorable")
        expect(terminal).not.toHaveProperty("busy")
      }
    })
  })

  context("with a terminal whose agent is Nova", () => {
    const listing: RunnerListing = [
      {
        project: project(1),
        sessions: [
          {
            session: fresh(10),
            terminals: [
              summary(40, 10, { nova: true, ...foreground("pi") }),
              kept(41, 10, { nova: true, sleeping: true, restingAgent: "pi" }),
              summary(42, 10, foreground("pi")),
            ],
          },
        ],
      },
    ]
    const { terminals } = workspaceFromSeed(runnerSeed(listing), defaults).projects[0]!.history[0]!
      .state.roster

    it("keeps it, running or asleep, and nothing where it is not", () => {
      expect(terminals.map((terminal) => terminal.nova)).toEqual([true, true, undefined])
    })
  })

  context("with terminals agents name by handle", () => {
    const listing: RunnerListing = [
      {
        project: project(1),
        sessions: [
          {
            session: fresh(10),
            terminals: [
              summary(30, 10, { openedBy: "id-moth", ...foreground("vite") }),
              summary(31, 10, { agentRan: true }),
              kept(32, 10, { agentRan: true }),
              summary(33, 10),
            ],
          },
        ],
      },
    ]
    const { terminals } = workspaceFromSeed(runnerSeed(listing), defaults).projects[0]!.history[0]!
      .state.roster

    it("keeps who opened each terminal and whether an agent ran there", () => {
      expect(terminals).toMatchObject([
        { id: uuid(30), openedBy: "id-moth" },
        { id: uuid(31), agentRan: true },
        { id: uuid(32), agentRan: true },
        { id: uuid(33) },
      ])
      expect(terminals[3]).not.toHaveProperty("openedBy")
      expect(terminals[3]).not.toHaveProperty("agentRan")
    })

    it("keeps when each was given its handle, where the runner says", () => {
      const given = workspaceFromSeed(
        runnerSeed([
          {
            project: project(1),
            sessions: [
              {
                session: fresh(10),
                terminals: [
                  summary(40, 10, { handleGivenAt: 1_700_000_000_000 }),
                  summary(41, 10, { handleGivenAt: 0 }),
                  summary(42, 10),
                ],
              },
            ],
          },
        ]),
        defaults,
      ).projects[0]!.history[0]!.state.roster.terminals
      expect(given[0]).toMatchObject({ handleGivenAt: 1_700_000_000_000 })
      // Long ago, or not said: nothing, as the same as before.
      expect(given[1]).not.toHaveProperty("handleGivenAt")
      expect(given[2]).not.toHaveProperty("handleGivenAt")
    })

    it("shows the handle on their tabs, not on a shell no agent touched", () => {
      expect(terminals.map(showsHandle)).toEqual([true, true, true, false])
    })
  })

  context("with a program to resume", () => {
    const session = saved(10, 500, [20])

    it("restores the program the runner last saw where it has no shell, or its shell ended", () => {
      const lost = kept(20, 10, { lastProgram: "codex" })
      expect(first(seeded(session, [lost]))).toMatchObject({
        restoredProcess: "codex",
        state: "starting",
      })
      const killed = { exit: { code: null, signal: "SIGKILL", ranMs: 9_000 }, process: null }
      const failed = { exit: { code: 1, signal: null, ranMs: 10 }, process: null }
      for (const ended of [killed, failed])
        expect(
          first(seeded(session, [summary(20, 10, { ...ended, lastProgram: "codex" })]))
            .restoredProcess,
        ).toBe("codex")
    })

    it("has nothing to restore in a shell still live, or where the last program was the shell", () => {
      expect(
        first(seeded(session, [summary(20, 10, { lastProgram: "claude" })])),
      ).not.toHaveProperty("restoredProcess")
      expect(first(seeded(session, [kept(20, 10, { lastProgram: "zsh" })]))).not.toHaveProperty(
        "restoredProcess",
      )
    })
  })

  context("when a running program loses its shell", () => {
    const running = seeded(saved(10, 500, [20]), [summary(20, 10, foreground("claude"))])
    const lost = run(running, { state: "starting" }, "claude")

    it("keeps it to resume when the runner loses the shell, or it is killed or fails", () => {
      const ends: TerminalStatus[] = [
        { state: "starting" },
        { state: "exited", exitCode: null, signal: "SIGKILL" },
        { state: "failed", message: "Runner restarting" },
      ]
      for (const status of ends)
        expect(first(run(running, status, "claude")).restoredProcess).toBe("claude")
    })

    it("keeps it while the replacement shell starts or ends again", () => {
      const ended = run(lost, { state: "exited", exitCode: 1, signal: null }, "claude")
      expect(first(ended).restoredProcess).toBe("claude")
    })

    it("drops it once a shell is live again, at its prompt or running a program", () => {
      expect(first(run(lost, { state: "idle" }, "bash"))).not.toHaveProperty("restoredProcess")
      expect(first(run(lost, { state: "running" }, "fastfetch"))).not.toHaveProperty(
        "restoredProcess",
      )
    })
  })

  context("with a terminal whose shell exited cleanly", () => {
    it("closes it, as it would have closed on screen", () => {
      const listing: RunnerListing = [
        {
          project: project(1),
          sessions: [
            {
              session: saved(10, 1, [20]),
              terminals: [
                summary(20, 10, { exit: { code: 0, signal: null, ranMs: 9_000 }, process: null }),
              ],
            },
          ],
        },
      ]
      expect(runnerSeed(listing).projects[0]!.sessions[0]!.terminals).toEqual([])
      expect(cleanlyExited(listing)).toEqual([uuid(20)])
    })
  })

  context("with a view saved before the runner kept terminals", () => {
    it("reads none of it, and shows the runner's terminals", () => {
      const state = JSON.stringify({
        version: 2,
        state: {
          roster: {
            terminals: [{ id: uuid(20), name: "old name", directory: "/old", lastProcess: "" }],
            order: [uuid(20)],
            nextNumber: 9,
          },
          layout: createTerminalState(
            [{ id: uuid(20), name: "", directory: "", command: "", process: "", state: "idle" }],
            "grid",
            "grid",
          ).layout,
          view: "grid",
          windowedView: "grid",
          selected: uuid(20),
        },
      })
      const session = { ...fresh(10), state }
      const current = seeded(session, [summary(20, 10, { title: "runner name" })])
      expect(current.state.roster).toMatchObject({
        terminals: [{ id: uuid(20), name: "runner name", directory: "/work/1" }],
      })
    })
  })

  context("with a session never visited, though its state was saved", () => {
    it("keeps its place and leaves its project's visit to the others", () => {
      const listing: RunnerListing = [
        {
          project: project(1),
          sessions: [
            { session: saved(10, null, []), terminals: [] },
            { session: saved(11, 500, []), terminals: [] },
          ],
        },
        {
          project: project(2),
          sessions: [{ session: { ...saved(12, null, []), projectId: uuid(2) }, terminals: [] }],
        },
      ]
      const seed = runnerSeed(listing)
      expect(seed.projects[0]!.sessions.map((session) => session.id)).toEqual([uuid(10), uuid(11)])
      expect(seed.activeProjectId).toBe(uuid(1))
      const workspace = workspaceFromSeed(seed, defaults)
      expect(workspace.projects[0]!.history.map((session) => session.visitedAt)).toEqual([
        null,
        500,
      ])
      expect(workspace.projects[0]!.activeSessionId).toBe(uuid(11))
      expect(workspace.projects[1]!.history[0]!.visitedAt).toBeNull()
    })
  })

  context("with nothing ever visited", () => {
    it("names no project to open, and stamps no session", () => {
      const listing: RunnerListing = [
        { project: project(1), sessions: [{ session: saved(10, null, []), terminals: [] }] },
      ]
      const seed = runnerSeed(listing)
      expect(seed.activeProjectId).toBeUndefined()
      expect(workspaceFromSeed(seed, defaults).projects[0]!.history[0]!.visitedAt).toBeNull()
    })
  })

  context("with several projects and sessions", () => {
    const listing: RunnerListing = [
      {
        project: project(1),
        sessions: [
          { session: fresh(10), terminals: [summary(30, 10), summary(31, 10)] },
          { session: saved(11, 100, []), terminals: [] },
          { session: saved(12, 300, []), terminals: [] },
        ],
      },
      {
        project: project(2),
        sessions: [{ session: { ...saved(13, 400, []), projectId: uuid(2) }, terminals: [] }],
      },
    ]
    const seed = runnerSeed(listing)

    it("keeps the runner's order, the person's", () => {
      expect(seed.projects[0]!.sessions.map((session) => session.id)).toEqual([
        uuid(10),
        uuid(11),
        uuid(12),
      ])
    })

    it("opens each project's session visited last", () => {
      const workspace = workspaceFromSeed(seed, defaults)
      expect(workspace.projects.map((each) => each.activeSessionId)).toEqual([uuid(12), uuid(13)])
    })

    it("opens the project visited most recently", () => {
      expect(seed.activeProjectId).toBe(uuid(2))
    })

    it("names the terminals of an unsaved session as the runner does, in its order", () => {
      expect(seed.projects[0]!.sessions[0]!.terminals.map((terminal) => terminal.name)).toEqual([
        "Terminal",
        "Terminal",
      ])
    })
  })
})

describe("a sleeper the runner keeps", () => {
  it("carries when its agent's last turn ended", () => {
    const asleep = summary(1, 1, {
      started: false,
      sleeping: true,
      restingAgent: "claude",
      lastTurnAt: 1234,
    })
    expect(runnerTerminal(asleep)).toMatchObject({
      state: "sleeping",
      agent: "claude",
      endedAt: 1234,
    })
    expect(runnerTerminal({ ...asleep, lastTurnAt: null })).not.toHaveProperty("endedAt")
  })

  it("carries that its agent rests on a failed turn, and nothing from a runner that doesn't say", () => {
    const asleep = summary(1, 1, { started: false, sleeping: true, restingAgent: "claude" })
    expect(runnerTerminal({ ...asleep, lastTurnFailed: true })).toMatchObject({
      state: "sleeping",
      failed: true,
    })
    expect(runnerTerminal({ ...asleep, lastTurnFailed: false })).not.toHaveProperty("failed")
    expect(runnerTerminal(asleep)).not.toHaveProperty("failed")
  })
})

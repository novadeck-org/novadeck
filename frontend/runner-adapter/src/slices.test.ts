import { createTerminalState, createWorkspaceSession } from "@novadeck/core/state"
import type { TerminalMetadata, Workspace } from "@novadeck/core/types"
import { vi } from "vitest"

import { listProject } from "./sessions/listing"
import { startingTerminal } from "./sessions/seed"
import { context, describe, expect, it } from "./test"
import { id, keptSummary, scripted } from "./testing/scripted"

vi.setConfig({ testTimeout: 10_000 })

// One backend per runner, a slice, as a page over several runners holds them
// (architecture/multi-runner-frontend.md, "The projected workspace").

const takes = async () => {}
// Lets what a commit started reach the runner.
const settled = () => new Promise((resolve) => setTimeout(resolve, 50))

// The page with project "p"'s shown session (id 8) holding `terminals`.
const pageWith = (terminals: TerminalMetadata[]): Workspace => ({
  projects: [
    {
      id: "p",
      name: "p",
      directory: "/tmp",
      activeSessionId: id(8),
      history: [
        createWorkspaceSession(
          { name: "Shown", state: createTerminalState(terminals, "grid", "grid") },
          { id: id(8), now: 1 },
        ),
      ],
    },
  ],
  activeProjectId: "p",
})

describe("a slice that joins a page already rendered", () => {
  context("whose project the page lacks", () => {
    it("lays the project in whole, as the runner holds it, and creates nothing", async () => {
      const app = scripted({
        shown: [{ id: id(1), lastProcess: "" }],
        late: true,
        // What the page over several runners hands this slice of a page it lacks: none of its
        // projects, the open one another runner's.
        workspace: { projects: [], activeProjectId: "elsewhere" },
        apply: true,
        createProject: takes,
        createSession: takes,
      })
      const synced = app.received.filter((action) => action.type === "project/sync")
      expect(synced).toEqual([
        expect.objectContaining({ project: expect.objectContaining({ id: "p" }) }),
      ])
      await settled()
      expect(app.of("create project")).toEqual([])
      expect(app.of("create session")).toEqual([])
      expect(app.of("create")).toEqual([])
      app.stop()
    })
  })

  context("whose project the page has", () => {
    it("adds its terminals the page lacks, as ones the runner holds, never made again", async () => {
      const app = scripted({
        shown: [
          { id: id(1), lastProcess: "" },
          { id: id(2), lastProcess: "" },
        ],
        // Both run there now.
        listed: [
          keptSummary(id(1), id(8), { started: true }),
          keptSummary(id(2), id(8), { started: true }),
        ],
        late: true,
        workspace: pageWith([startingTerminal(id(1), "/tmp")]),
        apply: true,
      })
      expect(app.received).toEqual([
        expect.objectContaining({
          type: "terminal/add",
          target: { projectId: "p", workspaceSessionId: id(8) },
          terminal: expect.objectContaining({ id: id(2) }),
          select: false,
        }),
      ])
      await settled()
      expect(app.of("create")).toEqual([])
      app.stop()
    })
  })

  context("as one built before the first render", () => {
    it("lays in nothing of its listing: it is the page's seed", () => {
      const app = scripted({ shown: [{ id: id(1), lastProcess: "" }], workspace: pageWith([]) })
      expect(app.received.filter((action) => action.type !== "terminal/status")).toEqual([])
      app.stop()
    })
  })
})

describe("a slice that hosts a project another runner keeps the record of", () => {
  it("creates, renames and removes none of its sessions", async () => {
    const app = scripted({
      shown: [],
      records: () => false,
      createProject: takes,
      createSession: takes,
    })
    const fresh = id(30)
    app.commit({
      type: "session/add",
      projectId: "p",
      activate: false,
      session: createWorkspaceSession(
        { name: "Fresh", state: createTerminalState([], "grid", "grid") },
        { id: fresh, now: 2 },
      ),
    })
    app.commit({ type: "session/rename", projectId: "p", workspaceSessionId: id(8), name: "Hm" })
    app.commit({ type: "session/move", projectId: "p", workspaceSessionId: fresh, index: 0 })
    app.commit({ type: "session/remove", projectId: "p", workspaceSessionId: fresh, now: 3 })
    // A change to the shown session's view, which a record's writer saves after a quiet spell.
    app.commit({
      type: "view/change",
      target: { projectId: "p", workspaceSessionId: id(8) },
      view: "canvas",
      enabledViews: ["focus", "grid", "canvas"],
    })
    await settled()
    await app.idle()
    expect(app.of("create project")).toEqual([])
    expect(app.of("create session")).toEqual([])
    expect(app.of("rename session")).toEqual([])
    expect(app.of("arrange sessions")).toEqual([])
    expect(app.of("remove session")).toEqual([])
    expect(app.sessionSaves).toEqual([])
    app.stop()
  })

  it("still creates its terminals, in the session the host has", async () => {
    const app = scripted({ shown: [], records: () => false })
    const terminal = startingTerminal(id(31), "/tmp")
    app.commit({
      type: "terminal/add",
      target: { projectId: "p", workspaceSessionId: id(8) },
      terminal,
    })
    await vi.waitFor(() =>
      expect(app.of("create")).toEqual([expect.objectContaining({ id: terminal.id })]),
    )
    expect(app.of("create session")).toEqual([])
    app.stop()
  })
})

describe("a slice that writes the records", () => {
  it("creates and removes its sessions on the runner, as with one runner", async () => {
    const app = scripted({ shown: [], createSession: takes })
    const fresh = id(32)
    app.commit({
      type: "session/add",
      projectId: "p",
      activate: false,
      session: createWorkspaceSession(
        { name: "Fresh", state: createTerminalState([], "grid", "grid") },
        { id: fresh, now: 2 },
      ),
    })
    app.commit({ type: "session/remove", projectId: "p", workspaceSessionId: fresh, now: 3 })
    await vi.waitFor(() => expect(app.of("remove session")).toEqual([{ sessionId: fresh }]))
    expect(app.of("create session")).toEqual([expect.objectContaining({ id: fresh })])
    app.stop()
  })
})

describe("listing a project", () => {
  const project = { id: "p", name: "p", directory: "/tmp", pinned: false } as never
  const runner = () => {
    const created: unknown[] = []
    return {
      created,
      api: {
        sessions: {
          list: async () => [],
          create: async (input: { id: string; projectId: string; name: string }) => {
            created.push(input)
            return { ...input, visitedAt: null, state: null }
          },
        },
        terminals: { list: async () => [] },
        companions: { list: async () => ({ items: [], windows: [] }) },
      } as never,
    }
  }

  it("gives a project with no session one, where this client writes its record", async () => {
    const { created, api } = runner()
    const listed = await listProject(
      api,
      project,
      () => "s1",
      () => 1,
    )
    expect(created).toEqual([expect.objectContaining({ id: "s1", projectId: "p" })])
    expect(listed?.sessions).toHaveLength(1)
  })

  it("creates no session in a project another runner keeps the record of", async () => {
    const { created, api } = runner()
    const listed = await listProject(
      api,
      project,
      () => "s1",
      () => 1,
      false,
    )
    expect(created).toEqual([])
    expect(listed?.sessions).toEqual([])
  })
})

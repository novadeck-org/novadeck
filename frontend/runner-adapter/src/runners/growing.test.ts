import type { BackendAction } from "@novadeck/core/port"
import { workspaceFromSeed } from "@novadeck/core/seed"
import { createTerminalState, workspaceReducer, type WorkspaceAction } from "@novadeck/core/state"
import { WireError } from "@novadeck/wire"
import { vi } from "vitest"

import { runnerBackend, runnerSlice } from "../backend"
import { context, describe, expect, it } from "../test"
import { id, scriptedRunner } from "../testing/scripted"
import { compositeBackend } from "./composite"

vi.setConfig({ testTimeout: 10_000 })

// A composite whose slices change after it is made, as the desktop app's page is while it follows
// other machines (architecture/multi-runner-frontend.md, step 3.5): a machine reached later joins,
// one unlinked leaves.

const vps = "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a"
const takes = async () => {}

const runnerAt = (project: string, terminal: number) =>
  scriptedRunner({
    shown: [{ id: id(terminal), lastProcess: "" }],
    project,
    create: () => new Promise(() => {}),
    createSession: takes,
    createProject: takes,
  })

// This computer's runner with project "home", under a growing composite, started.
const growing = () => {
  const here = runnerAt("home", 1)
  const composite = compositeBackend(
    [
      {
        id: "laptop",
        name: "this computer",
        runner: runnerSlice(here.api, here.listing, here.options),
      },
    ],
    { growing: true, now: () => 7 },
  )
  const { backend } = composite
  const workspace = workspaceFromSeed(backend.seed, { view: "grid", windowedView: "grid", now: 1 })
  backend.commit(workspace, [])
  const received: BackendAction[] = []
  const stop = backend.start!({ dispatch: (actions) => received.push(...actions), open: () => {} })
  here.probes.statuses.push({ state: "connected", epoch: "here-1" })
  return { composite, backend, received, stop, here }
}

describe("a composite that grows", () => {
  context("over this computer's runner alone", () => {
    it("is that runner's backend in all it shows, as the backend over one runner is", () => {
      const { backend, stop } = growing()
      const plain = (() => {
        const here = runnerAt("home", 1)
        return runnerBackend(here.api, here.listing, here.options).backend
      })()
      expect(backend.seed).toEqual(plain.seed)
      expect(backend.inbox?.state.getSnapshot()).toEqual(plain.inbox?.state.getSnapshot())
      expect(backend.history?.state.getSnapshot()).toEqual(plain.history?.state.getSnapshot())
      expect(backend.connection?.getSnapshot()).toBe("connected")
      expect(Object.keys(backend).toSorted()).toEqual(Object.keys(plain).toSorted())
      stop()
    })
  })

  context("as a machine's runner joins after the first render", () => {
    it("lays its project in, its terminals on that machine, and routes them to it", async () => {
      const { composite, received, stop } = growing()
      const away = runnerAt("web", 2)
      composite.add({
        id: vps,
        name: "vps",
        runner: runnerSlice(away.api, away.listing, { ...away.options, late: true }),
      })
      await Promise.resolve()
      away.probes.statuses.push({ state: "connected", epoch: "vps-1" })
      const synced = received.flatMap((action) =>
        action.type === "project/sync" ? [action.project] : [],
      )
      expect(synced.map((project) => project.id)).toEqual(["web"])
      const terminals = synced[0]!.history.flatMap((session) => session.state.roster.terminals)
      expect(terminals.map((terminal) => terminal.machine)).toEqual([vps])
      expect(composite.ids()).toEqual(["laptop", vps])
      // A terminal made in its project opens on its machine.
      const made = composite.backend.newTerminal({
        target: { projectId: "web", workspaceSessionId: synced[0]!.activeSessionId },
        directory: "/srv/web",
      })
      expect(made.machine).toBe(vps)
      stop()
    })

    it("tells what it learned before the page started once it starts", () => {
      const here = runnerAt("home", 1)
      const composite = compositeBackend(
        [
          {
            id: "laptop",
            name: "this computer",
            runner: runnerSlice(here.api, here.listing, here.options),
          },
        ],
        { growing: true },
      )
      composite.tell([
        { type: "machine/away", machine: vps, projects: [{ id: "web", name: "web" }] },
      ])
      const received: BackendAction[] = []
      const stop = composite.backend.start!({
        dispatch: (actions) => received.push(...actions),
        open: () => {},
      })
      expect(received).toContainEqual({
        type: "machine/away",
        machine: vps,
        projects: [{ id: "web", name: "web" }],
      })
      stop()
    })
  })

  context("as a machine's runner leaves", () => {
    it("takes its projects out of the page, and keeps this computer's", () => {
      const { composite, received, stop } = growing()
      const away = runnerAt("web", 2)
      composite.add({
        id: vps,
        name: "vps",
        runner: runnerSlice(away.api, away.listing, { ...away.options, late: true }),
      })
      received.length = 0
      composite.remove(vps)
      expect(received).toEqual([{ type: "project/gone", projectId: "web", now: 7, on: "vps" }])
      expect(composite.ids()).toEqual(["laptop"])
      // This computer's runner never leaves.
      composite.remove("laptop")
      expect(composite.ids()).toEqual(["laptop"])
      stop()
    })
  })

  context("when a machine is reached again over a new connection", () => {
    it("puts the new slice in its place quietly, and takes out only projects it no longer has", () => {
      const { composite, received, stop } = growing()
      const first = runnerAt("web", 2)
      composite.add({
        id: vps,
        name: "vps",
        runner: runnerSlice(first.api, first.listing, { ...first.options, late: true }),
      })
      received.length = 0
      const again = runnerAt("web", 2)
      composite.add({
        id: vps,
        name: "vps",
        runner: runnerSlice(again.api, again.listing, { ...again.options, late: true }),
      })
      expect(received.filter((action) => action.type === "project/gone")).toEqual([])
      expect(composite.ids()).toEqual(["laptop", vps])
      stop()
    })
  })

  context("putting a new project on a machine (step 3.7)", () => {
    it("makes a project placed on vps there, and says so, the own runner never asked", async () => {
      const { composite, backend, stop, here } = growing()
      const away = runnerAt("web", 2)
      composite.add({
        id: vps,
        name: "vps",
        runner: runnerSlice(away.api, away.listing, { ...away.options, late: true }),
      })
      // Its link down: a project put there now would be lost once it is back.
      away.probes.statuses.push({
        state: "reconnecting",
        error: new WireError("DISCONNECTED", "lost"),
      })
      const link = () => composite.backendOf(vps)?.connection?.getSnapshot()
      await vi.waitFor(() => expect(link()).toBe("reconnecting"))
      expect(composite.place("api", vps)).toBe(false)
      expect(composite.projectOf("api")).toBeUndefined()
      away.probes.statuses.push({ state: "connected", epoch: "vps-1" })
      await vi.waitFor(() => expect(link()).toBe("connected"))
      expect(composite.place("api", vps)).toBe(true)
      expect(composite.projectOf("api")).toBe(vps)
      expect(composite.projectOf("home")).toBeUndefined()
      expect(composite.backendOf(vps)).toBe(composite.backendOf(vps))
      expect(composite.backendOf("nowhere")).toBeUndefined()
      // Not a machine followed: nothing placed.
      expect(composite.place("other", "nowhere")).toBe(false)
      expect(composite.projectOf("other")).toBeUndefined()
      let workspace = workspaceFromSeed(backend.seed, {
        view: "grid",
        windowedView: "grid",
        now: 1,
      })
      const project = { id: "api", name: "api", directory: "/srv/api" }
      const initialSession = {
        id: id(9),
        name: "First",
        visitedAt: 1,
        state: createTerminalState([], "grid", "grid"),
      }
      const add: WorkspaceAction = { type: "project/add", project, activate: true, initialSession }
      workspace = workspaceReducer(workspace, add)
      backend.commit(workspace, [add])
      const target = { projectId: "api", workspaceSessionId: id(9) }
      const terminal = backend.newTerminal({ target, directory: "/srv/api" })
      expect(terminal.machine).toBe(vps)
      const opened: WorkspaceAction = { type: "terminal/add", target, terminal }
      workspace = workspaceReducer(workspace, opened)
      backend.commit(workspace, [opened])
      await new Promise((resolve) => setTimeout(resolve, 50))
      const created = (calls: { call: string; input: unknown }[]) =>
        calls.filter(({ call }) => call === "create project").map(({ input }) => input)
      expect(created(away.probes.calls)).toEqual([{ id: "api", name: "api", cwd: "/srv/api" }])
      expect(created(here.probes.calls)).toEqual([])
      stop()
    })
  })
})

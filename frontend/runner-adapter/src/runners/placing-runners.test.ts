import { mkdtemp, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { Machine } from "@novadeck/core/machines"
import type { BackendAction } from "@novadeck/core/port"
import { workspaceFromSeed } from "@novadeck/core/seed"
import { createTerminalState, workspaceReducer, type WorkspaceAction } from "@novadeck/core/state"
import { createStore } from "@novadeck/core/store"
import type { Workspace } from "@novadeck/core/types"
import { noTheme } from "@novadeck/terminal-views/theme"
import { afterAll, vi } from "vitest"

import { runnerSlice } from "../backend"
import { describe, expect, it } from "../test"
import { startTestRunner } from "../testing/runner"
import { compositeBackend } from "./composite"
import { machinePlacing } from "./placing"

// Putting a project on a machine (architecture/multi-runner-frontend.md, 5; step 3.7) over two
// whole runners: this computer's and vps's, the page over both. A project placed on vps is made
// there, in the folder typed, and a terminal in it, as an agent's installer, runs there; this
// computer's runner never hears of either.

vi.setConfig({ testTimeout: 30_000 })
const eventually = { timeout: 10_000, interval: 50 }

const [here, vps] = await Promise.all([startTestRunner(), startTestRunner()])
// As the runner keeps it: its real path (on Windows, the temp folder's long name, not 8.3's).
const folder = await realpath(await mkdtemp(join(tmpdir(), "novadeck-placing-")))
afterAll(async () => {
  await Promise.all([here.close(), vps.close()])
  await rm(folder, { recursive: true, force: true })
})

describe("a project put on another machine, over two runners", () => {
  it("is made on that machine, in the folder typed, and its terminals run there", async () => {
    // Each slice starts from its runner's own agents, as the app loads a machine followed.
    const options = { saveDelay: 10, theme: noTheme }
    const [ourAgents, theirAgents] = await Promise.all([
      here.client.agents.list(),
      vps.client.agents.list(),
    ])
    const composite = compositeBackend(
      [
        {
          id: "laptop",
          name: "this computer",
          runner: runnerSlice(here.client, here.listing, { ...options, agents: ourAgents }),
        },
        {
          id: "vps",
          name: "vps",
          runner: runnerSlice(vps.client, vps.listing, { ...options, agents: theirAgents }),
        },
      ],
      { growing: true },
    )
    const { backend } = composite
    let workspace: Workspace = workspaceFromSeed(backend.seed, {
      view: "grid",
      windowedView: "grid",
      now: 1,
    })
    backend.commit(workspace, [])
    const received: BackendAction[] = []
    const stop = backend.start!({
      dispatch: (actions) => received.push(...actions),
      open: () => {},
    })
    const commit = (...actions: WorkspaceAction[]) => {
      workspace = actions.reduce(workspaceReducer, workspace)
      backend.commit(workspace, actions)
    }

    // The person opens the folder typed on vps.
    const project = { id: crypto.randomUUID(), name: "api", directory: folder }
    const session = {
      id: crypto.randomUUID(),
      name: "First",
      visitedAt: 1,
      state: createTerminalState([], "grid", "grid"),
    }
    const placing = machinePlacing({
      composite,
      reached: () => [{ id: "vps", runner: vps.client }],
      machines: createStore<readonly Machine[]>([
        { id: "vps", word: "vps", name: "vps", state: "connected" },
      ]),
    })
    // A folder vps doesn't have is refused there, and nothing is listed or made.
    const missing = { id: crypto.randomUUID(), name: "nope", directory: join(folder, "nope") }
    await expect(placing.place(missing, "vps")).rejects.toThrow(
      `There's no folder ${missing.directory} on vps. Check the path.`,
    )
    expect(placing.projectOf(missing.id)).toBeUndefined()
    expect((await vps.client.projects.list()).some(({ id }) => id === missing.id)).toBe(false)
    // One it has is made there before the page lists it.
    await placing.place(project, "vps")
    expect(placing.projectOf(project.id)).toBe("vps")
    commit({ type: "project/add", project, activate: true, initialSession: session })
    // An installer's terminal in it.
    const target = { projectId: project.id, workspaceSessionId: session.id }
    const terminal = backend.newTerminal({
      target,
      directory: folder,
      title: "Install Codex",
      launch: {},
    })
    expect(terminal.machine).toBe("vps")
    commit({ type: "terminal/add", target, terminal })

    await vi.waitFor(async () => {
      const there = await vps.client.projects.list()
      expect(there.find(({ id }) => id === project.id)).toMatchObject({ name: "api", cwd: folder })
      const terminals = await vps.client.terminals.list({ sessionId: session.id })
      expect(terminals.map(({ id }) => id)).toContain(terminal.id)
    }, eventually)
    // Nothing of it reached this computer's runner.
    const mine = await here.client.projects.list()
    expect(mine.some(({ id }) => id === project.id)).toBe(false)
    // vps's harnesses are its own backend's, as Preferences > Agents shows them there.
    expect(composite.backendOf("vps")?.agents).toBeDefined()
    expect(composite.backendOf("vps")?.agents).not.toBe(backend.agents)
    stop()
  })
})

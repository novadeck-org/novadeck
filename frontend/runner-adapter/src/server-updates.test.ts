import type { ServerUpdate } from "@novadeck/core/server-update"
import { createStore } from "@novadeck/core/store"
import type { Machine, ServerState, ServerUpdateAnswer } from "@novadeck/protocol"
import type { Runner } from "@novadeck/runner-client"
import { vi } from "vitest"

import { createRunnerMachineLinks } from "./machine-links"
import {
  createRunnerServerUpdates,
  followServedVersion,
  reloadOnNewVersion,
  serverUpdateOf,
  withLinkedRunners,
} from "./server-updates"
import { describe, expect, it } from "./test"
import { channel } from "./testing/channel"

const behind: ServerState = {
  version: "1.21.2",
  channel: "stable",
  blocked: null,
  newest: { version: "1.21.4", checkedAt: 10 },
  available: true,
  update: { phase: "idle", since: 1 },
}

const server = (answer: ServerUpdateAnswer = { ok: true }) => {
  const watched = channel<ServerState | null>()
  type Calls = Runner["server"]
  const calls = {
    state: vi.fn<Calls["state"]>(async () => behind),
    watch: vi.fn<Calls["watch"]>(() => watched.iterator),
    check: vi.fn<Calls["check"]>(async () => behind),
    update: vi.fn<Calls["update"]>(async () => answer),
  } satisfies Calls
  return { calls, watched }
}

const noLinked = () => createStore<Readonly<Record<string, ServerUpdate>>>({})

describe("a server's update from the runner's state", () => {
  it("keeps what the seam shows: the newest found, its steps, and how the last one ended", () => {
    expect(serverUpdateOf(behind)).toEqual({
      version: "1.21.2",
      channel: "stable",
      blocked: false,
      newest: "1.21.4",
      available: true,
      checkedAt: 10,
      checkFailed: null,
      running: null,
      last: null,
    })
    expect(
      serverUpdateOf({
        ...behind,
        blocked: "no-service",
        newest: { version: null, checkedAt: 20, failed: { reason: "unreachable", words: "x" } },
        update: { phase: "verifying", since: 2, to: "1.21.4" },
        last: { at: 3, from: "1.21.0", to: "1.21.2", ok: false, words: "no space left" },
      }),
    ).toMatchObject({
      blocked: true,
      newest: null,
      checkFailed: "x",
      running: { step: "verifying", to: "1.21.4" },
      last: { ok: false, from: "1.21.0", to: "1.21.2", why: "no space left", at: 3 },
    })
    // A failed phase is no step: its ending is in `last`.
    expect(serverUpdateOf({ ...behind, update: { phase: "failed", since: 2 } }).running).toBeNull()
  })
})

describe("the runner's server updates", () => {
  it("follows the own runner's state, a desktop app's as none", async () => {
    const { calls, watched } = server()
    const made = createRunnerServerUpdates({ own: calls, linked: noLinked() })
    made.follow()
    made.follow()
    expect(calls.watch).toHaveBeenCalledTimes(1)
    watched.push(behind)
    await vi.waitFor(() => expect(made.updates.here.getSnapshot()?.newest).toBe("1.21.4"))
    watched.push(null)
    await vi.waitFor(() => expect(made.updates.here.getSnapshot()).toBeNull())
    made.stop()
    expect(watched.returned()).toBe(1)
  })

  it("starts the own runner's update, and says a refusal in the server's words", async () => {
    const started = server()
    await createRunnerServerUpdates({ own: started.calls, linked: noLinked() }).updates.update()
    expect(started.calls.update).toHaveBeenCalledOnce()
    const refused = server({ ok: false, refused: "updating", words: "" })
    await expect(
      createRunnerServerUpdates({ own: refused.calls, linked: noLinked() }).updates.update(),
    ).rejects.toThrow("An update is already running there.")
    const worded = server({ ok: false, refused: "other", words: "The disk is full." })
    await expect(
      createRunnerServerUpdates({ own: worded.calls, linked: noLinked() }).updates.update(),
    ).rejects.toThrow("The disk is full.")
  })

  it("asks a linked server itself to update, where this app reaches it", async () => {
    const own = server()
    const there = server()
    const base = createRunnerServerUpdates({ own: own.calls, linked: noLinked() }).updates
    const reached = { supports: () => true, server: there.calls } as unknown as Runner
    const updates = withLinkedRunners(base, (id) => (id === "vps" ? reached : undefined))
    await updates.update("vps")
    expect(there.calls.update).toHaveBeenCalledOnce()
    expect(own.calls.update).not.toHaveBeenCalled()
    await expect(updates.update("gone")).rejects.toThrow("This app can't reach it now.")
  })
})

describe("the linked servers, from the machines list", () => {
  it("keeps each linked machine's server state, and none for a machine that isn't one", async () => {
    const watched = channel<Machine[]>()
    const vps: Machine = {
      id: "vps",
      name: "vps",
      word: "vps",
      url: "wss://vps.example/api/link",
      state: "connected",
      since: 1,
      server: behind,
    }
    const links = createRunnerMachineLinks({
      watch: () => watched.iterator,
    } as unknown as Runner["machines"])
    links.follow()
    watched.push([vps, { ...vps, id: "box", server: null }])
    await vi.waitFor(() => expect(Object.keys(links.servers.getSnapshot())).toEqual(["vps"]))
    expect(links.servers.getSnapshot().vps?.newest).toBe("1.21.4")
    links.stop()
  })
})

describe("a server's page after its server updated", () => {
  it("loads again once its server runs another version, not on a restart into the same one", () => {
    const here = createStore<ServerUpdate | null>(null)
    const reload = vi.fn<() => void>()
    const stop = followServedVersion(here, reloadOnNewVersion(reload))
    here.update(() => serverUpdateOf(behind))
    // Gone for a restart, and back on the same version: nothing to load.
    here.update(() => null)
    here.update(() => serverUpdateOf(behind))
    expect(reload).not.toHaveBeenCalled()
    here.update(() => serverUpdateOf({ ...behind, version: "1.21.4" }))
    expect(reload).toHaveBeenCalledOnce()
    stop()
  })

  it("still loads again when the app reconnected from scratch, with a new backend", () => {
    // One watch for the page's life; each connection's backend tells it what it hears.
    const reload = vi.fn<() => void>()
    const served = reloadOnNewVersion(reload)
    const before = createStore<ServerUpdate | null>(serverUpdateOf(behind))
    followServedVersion(before, served)()
    const after = createStore<ServerUpdate | null>(serverUpdateOf({ ...behind, version: "1.21.4" }))
    const stop = followServedVersion(after, served)
    expect(reload).toHaveBeenCalledOnce()
    stop()
  })
})

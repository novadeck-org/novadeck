import type { BackendAction } from "@novadeck/core/port"
import type { Machine as LinkedMachine } from "@novadeck/protocol"
import type { MachineAccess } from "@novadeck/protocol/bridge"
import type { Runner } from "@novadeck/runner-client"
import { WireError } from "@novadeck/wire"
import type { Transport, WireStatus } from "@novadeck/wire/client"
import { vi } from "vitest"

import { context, describe, expect, it } from "../test"
import type { GrowingBackend, RunnerSlice } from "./composite"
import { followMachines, ownWord, type FollowOptions } from "./follow"

// Following the machines the own runner links to (architecture/multi-runner-frontend.md, step 3.5),
// over fakes: the own runner's `machines.watch`, each machine's connection, and the page's
// composite.

const laptop = "0b9d6c43-6d2e-4b8a-9f51-3c2a7e1d5f60"
const vps = "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a"
const gpu = "a4e2b7c9-1d3f-4e6a-8b5c-7d9e0f1a2b3c"

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

// An async iterator fed by hand, as a runner's watch is.
const feed = <T>() => {
  const queued: T[] = []
  let waiting: ((result: IteratorResult<T>) => void) | undefined
  let ended = false
  const iterator: AsyncIterableIterator<T> = {
    [Symbol.asyncIterator]: () => iterator,
    next: () =>
      queued.length
        ? Promise.resolve({ value: queued.shift()!, done: false })
        : ended
          ? Promise.resolve({ value: undefined, done: true })
          : new Promise((resolve) => (waiting = resolve)),
    return: () => {
      ended = true
      waiting?.({ value: undefined, done: true })
      return Promise.resolve({ value: undefined, done: true })
    },
  }
  return {
    iterator,
    push: (value: T) => {
      if (waiting) {
        const resolve = waiting
        waiting = undefined
        resolve({ value, done: false })
      } else queued.push(value)
    },
  }
}

const linked = (id: string, word: string, extra: Partial<LinkedMachine> = {}): LinkedMachine => ({
  id,
  name: word,
  word,
  url: `wss://${word}.example.com/api/link`,
  state: "connected",
  since: 1,
  ...extra,
})

// A machine's runner as the follower reaches it: its statuses fed by hand.
const machineRunner = (id: string, name: string) => {
  const statuses = feed<WireStatus>()
  const runner = {
    identity: { id, name },
    status: { state: "connected", epoch: `${name}-1` } as WireStatus,
    watch: () => statuses.iterator,
    close: vi.fn<() => void>(),
  }
  return { runner: runner as unknown as Runner, statuses, close: runner.close }
}

// The follower over a fake own runner; `reach` says how each machine answers, by id.
const following = (
  reach: (id: string) => Promise<Runner>,
  options: Partial<FollowOptions<string>> = {},
) => {
  const watch = feed<readonly LinkedMachine[]>()
  const accessFeed = new Set<(access: Readonly<Record<string, MachineAccess>>) => void>()
  const connect = vi.fn<(transport: Transport) => Promise<Runner>>((transport) =>
    reach((transport as unknown as { id: string }).id),
  )
  const follower = followMachines<string>({
    own: {
      identity: { id: laptop, name: "Laptop" },
      supports: () => true,
      machines: { watch: () => watch.iterator } as unknown as Runner["machines"],
    },
    transport: (id) => ({ id }) as unknown as Transport,
    load: async (runner) => `listing of ${runner.identity?.name}`,
    connect,
    access: (listener) => {
      accessFeed.add(listener)
      return () => accessFeed.delete(listener)
    },
    retryMs: () => 5,
    incompatibleRetryMs: 60_000,
    ...options,
  })
  const added: string[] = []
  const removed: string[] = []
  const told: BackendAction[] = []
  const ids = ["laptop"]
  const composite = {
    add: (slice: RunnerSlice) => {
      added.push(slice.id)
      ids.push(slice.id)
    },
    remove: (id: string) => {
      removed.push(id)
      ids.splice(ids.indexOf(id), 1)
    },
    tell: (actions: readonly BackendAction[]) => told.push(...actions),
    ids: () => ids,
  } as unknown as GrowingBackend
  follower.attach(composite, (reached) => ({ id: reached.id, name: reached.word() }) as RunnerSlice)
  return {
    follower,
    list: () => follower.machines.list.getSnapshot(),
    states: () =>
      Object.fromEntries(
        follower.machines.list.getSnapshot().map((each) => [each.word, each.state]),
      ),
    machines: (each: readonly LinkedMachine[]) => watch.push(each),
    access: (each: Readonly<Record<string, MachineAccess>>) => {
      for (const listener of accessFeed) listener(each)
    },
    connect,
    added,
    removed,
    told,
  }
}

describe("following other machines", () => {
  context("while the switch is off", () => {
    it("reaches none and lists none", async () => {
      const app = following(() => Promise.reject(new Error("never asked")))
      app.machines([linked(vps, "vps")])
      await tick()
      expect(app.connect).not.toHaveBeenCalled()
      expect(app.list()).toEqual([])
      expect(app.told).toEqual([])
    })
  })

  context("with a machine that answers", () => {
    it("lists it connected beside this computer and adds its slice to the page", async () => {
      const there = machineRunner(vps, "vps-fra-1")
      const app = following(async () => there.runner)
      app.follower.follow(true)
      app.machines([linked(vps, "vps", { waiting: 2 })])
      await app.follower.settled(1_000)
      expect(app.list()).toEqual([
        { id: laptop, word: "laptop", name: "Laptop", state: "connected" },
        { id: vps, word: "vps", name: "vps", state: "connected", waiting: 2 },
      ])
      expect(app.added).toEqual([vps])
      expect(app.follower.reached().map((each) => each.loaded)).toEqual(["listing of vps-fra-1"])
      // Reached, its kept projects are no longer listed in its place.
      expect(app.told).toContainEqual({ type: "machine/away", machine: vps, projects: [] })
    })

    it("shows it unreachable while its connection is lost, and connected once back", async () => {
      const there = machineRunner(vps, "vps")
      const app = following(async () => there.runner)
      app.follower.follow(true)
      app.machines([linked(vps, "vps")])
      await app.follower.settled(1_000)
      there.statuses.push({ state: "reconnecting", error: new WireError("DISCONNECTED", "lost") })
      await tick()
      expect(app.states().vps).toBe("unreachable")
      expect(app.removed).toEqual([])
      there.statuses.push({ state: "connected", epoch: "vps-1" })
      await tick()
      expect(app.states().vps).toBe("connected")
    })
  })

  context("with a machine that can't be reached", () => {
    it("lists its kept projects in the page and tries again", async () => {
      let tries = 0
      const app = following(() => {
        tries += 1
        return Promise.reject(new WireError("DISCONNECTED", "Could not reach the server."))
      })
      app.follower.follow(true)
      app.machines([
        linked(vps, "vps", { state: "unreachable", projects: [{ id: "web", name: "web" }] }),
      ])
      await app.follower.settled(1_000)
      expect(app.states().vps).toBe("unreachable")
      expect(app.told).toContainEqual({
        type: "machine/away",
        machine: vps,
        projects: [{ id: "web", name: "web" }],
      })
      await vi.waitFor(() => expect(tries).toBeGreaterThan(2))
      app.follower.close()
    })

    it("doesn't hold the start past its wait", async () => {
      const app = following(() => new Promise(() => {}))
      app.follower.follow(true)
      app.machines([linked(vps, "vps")])
      const started = Date.now()
      await app.follower.settled(50)
      expect(Date.now() - started).toBeLessThan(1_000)
      expect(app.states().vps).toBe("connecting")
    })
  })

  context("with a machine that signed this app out", () => {
    it("shows it signed out, tries no more, and reaches it again once the person signs in", async () => {
      let revoked = true
      const there = machineRunner(vps, "vps")
      const signIn = vi.fn<(id: string) => Promise<boolean>>(async () => {
        revoked = false
        return true
      })
      const app = following(
        () =>
          revoked
            ? Promise.reject(
                new WireError("UNAUTHORIZED", "Refused.", { data: { reason: "revoked" } }),
              )
            : Promise.resolve(there.runner),
        { signIn },
      )
      app.follower.follow(true)
      app.machines([linked(vps, "vps")])
      await app.follower.settled(1_000)
      expect(app.states().vps).toBe("signed-out")
      await tick()
      expect(app.connect).toHaveBeenCalledTimes(1)
      expect(await app.follower.machines.signIn!(vps)).toBe(true)
      await vi.waitFor(() => expect(app.states().vps).toBe("connected"))
      expect(signIn).toHaveBeenCalledWith(vps)
    })

    it("keeps a connection under way when the person signs in from another window", async () => {
      const there = machineRunner(vps, "vps")
      const app = following(() => Promise.resolve(there.runner), { signIn: async () => true })
      app.follower.follow(true)
      app.machines([linked(vps, "vps")])
      await app.follower.settled(1_000)
      // Another window's reconnect was refused, so the app knows this machine signed it out,
      // while this window's connection is still trying again.
      there.statuses.push({
        state: "reconnecting",
        error: new WireError("DISCONNECTED", "Lost."),
      })
      app.access({ [vps]: "signed-out" })
      await tick()
      expect(app.states().vps).toBe("signed-out")
      expect(await app.follower.machines.signIn!(vps)).toBe(true)
      app.access({})
      there.statuses.push({ state: "connected", epoch: "vps-2" })
      await vi.waitFor(() => expect(app.states().vps).toBe("connected"))
      // The one slice stays, over the connection that came back: none was dropped or added again.
      expect(app.removed).toEqual([])
      expect(app.connect).toHaveBeenCalledTimes(1)
      expect(there.close).not.toHaveBeenCalled()
    })

    it("keeps its slice while a refused credential is made again, then swaps in the new connection", async () => {
      const first = machineRunner(vps, "vps")
      const second = machineRunner(vps, "vps")
      const runners = [first.runner, second.runner]
      const app = following(() => Promise.resolve(runners.shift()!), { retryMs: () => 0 })
      app.follower.follow(true)
      app.machines([linked(vps, "vps")])
      await app.follower.settled(1_000)
      first.statuses.push({
        state: "closed",
        error: new WireError("UNAUTHORIZED", "Refused.", { data: { reason: "expired" } }),
      })
      await vi.waitFor(() => expect(app.connect).toHaveBeenCalledTimes(2))
      await vi.waitFor(() => expect(app.states().vps).toBe("connected"))
      expect(app.removed).toEqual([])
      expect(app.added).toEqual([vps, vps])
      expect(first.close).toHaveBeenCalled()
    })

    it("shows it signed out where the app knows so, without dialling it", async () => {
      const app = following(() => Promise.reject(new Error("never asked")))
      app.follower.follow(true)
      app.access({ [vps]: "signed-out" })
      app.machines([linked(vps, "vps")])
      await tick()
      expect(app.states().vps).toBe("signed-out")
      expect(app.connect).not.toHaveBeenCalled()
    })

    it("ends a connection refused for good later, takes its slice out, and says why", async () => {
      const there = machineRunner(vps, "vps")
      let calls = 0
      const app = following(() => {
        calls += 1
        return calls === 1
          ? Promise.resolve(there.runner)
          : Promise.reject(
              new WireError("UNAUTHORIZED", "Refused.", { data: { reason: "revoked" } }),
            )
      })
      app.follower.follow(true)
      app.machines([linked(vps, "vps")])
      await app.follower.settled(1_000)
      there.statuses.push({
        state: "closed",
        error: new WireError("UNAUTHORIZED", "Refused.", { data: { reason: "revoked" } }),
      })
      await vi.waitFor(() => expect(app.states().vps).toBe("signed-out"))
      expect(app.removed).toEqual([vps])
      expect(there.close).toHaveBeenCalled()
    })
  })

  context("where the frontend dials by tickets, as a page does", () => {
    it("dials each machine at its link address and tells of each refusal", async () => {
      const there = machineRunner(vps, "vps")
      const refused = vi.fn<(machine: string, reason: string | undefined) => void>()
      const urls: string[] = []
      let calls = 0
      const app = following(
        () => {
          calls += 1
          return calls === 1
            ? Promise.resolve(there.runner)
            : Promise.reject(new WireError("UNAUTHORIZED", "Refused."))
        },
        {
          transport: (id, url) => {
            urls.push(url)
            return { id, token: `ndd_${calls}` } as unknown as Transport
          },
          refused,
        },
      )
      app.follower.follow(true)
      app.machines([linked(vps, "vps")])
      await app.follower.settled(1_000)
      expect(urls[0]).toBe("wss://vps.example.com/api/link")
      there.statuses.push({
        state: "closed",
        error: new WireError("UNAUTHORIZED", "Refused.", { data: { reason: "revoked" } }),
      })
      await vi.waitFor(() => expect(refused).toHaveBeenCalledWith(vps, "revoked"))
    })
  })

  context("with machines this app can't follow", () => {
    it("says which side needs an update", async () => {
      const app = following((id) =>
        Promise.reject(
          new WireError("INCOMPATIBLE_PROTOCOL", "Too old.", {
            data: { behind: id === vps ? "server" : "client", server: 30, client: 37 },
          }),
        ),
      )
      app.follower.follow(true)
      app.machines([linked(vps, "vps"), linked(gpu, "gpu")])
      await app.follower.settled(1_000)
      expect(
        app
          .list()
          .slice(1)
          .map(({ state, update }) => ({ state, update })),
      ).toEqual([
        { state: "incompatible", update: "there" },
        { state: "incompatible", update: "app" },
      ])
      app.follower.close()
    })

    it("shows one with no address it can dial as not from here", async () => {
      const app = following(() => Promise.reject(new Error("never asked")))
      app.follower.follow(true)
      app.machines([linked(vps, "vps", { url: null })])
      await app.follower.settled(1_000)
      expect(app.states().vps).toBe("not-from-here")
      expect(app.connect).not.toHaveBeenCalled()
    })

    it("shows one whose Novadeck is too old to give this app a credential as needing an update there", async () => {
      const app = following(() => Promise.reject(new WireError("DISCONNECTED", "No credential.")))
      app.follower.follow(true)
      app.access({ [vps]: "outdated" })
      app.machines([linked(vps, "vps")])
      await app.follower.settled(1_000)
      expect(app.list()[1]).toMatchObject({ state: "incompatible", update: "there" })
      app.follower.close()
    })
  })

  context("as following ends", () => {
    it("takes an unlinked machine's slice out of the page", async () => {
      const there = machineRunner(vps, "vps")
      const app = following(async () => there.runner)
      app.follower.follow(true)
      app.machines([linked(vps, "vps")])
      await app.follower.settled(1_000)
      app.machines([])
      await tick()
      expect(app.removed).toEqual([vps])
      expect(app.list()).toEqual([])
    })

    it("takes every slice out once the switch goes off", async () => {
      const there = machineRunner(vps, "vps")
      const app = following(async () => there.runner)
      app.follower.follow(true)
      app.machines([linked(vps, "vps")])
      await app.follower.settled(1_000)
      app.follower.follow(false)
      expect(app.removed).toEqual([vps])
      expect(app.list()).toEqual([])
    })
  })

  it("words this computer by its runner's name", () => {
    expect(ownWord("Sam's MacBook Pro")).toBe("sam-s-macbook-pro")
    expect(ownWord("Zażółć")).toBe("zażółć")
    expect(ownWord("!!!")).toBe("this-computer")
  })
})

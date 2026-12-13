import { createECDH } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  linkTunnelInput,
  linkTunnelAnswer,
  type PoolView,
  type LinkTunnelInput,
  type LinkTunnelAnswer,
} from "@novadeck/protocol"
import type { Session } from "@novadeck/wire/server"
import { vi } from "vitest"

import { Devices } from "../devices/devices.js"
import { keyId } from "../devices/key.js"
import type { Links, LinkSession } from "../links/links.js"
import { describe, expect, it } from "../test.js"
import { fakeClock } from "../testing/clock.js"
import type { Resources } from "../testing/resources.js"
import { WorkspaceStore } from "../workspaces/store.js"
import { dropHash, proposalDigest, removePool, snapshotOf } from "./graph.js"
import { PoolJournal } from "./journal.js"
import { hostKeyOf, newKeys, slotKeyOf, slotOf } from "./keys.js"
import { Pool } from "./pool.js"
import { fullPoolHistory } from "./pruning.js"
import { poolNonce } from "./state.js"
import type { Tunnel } from "./tunnel.js"

const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0")
const sender = (n: number) =>
  ({
    principal: { link: { runnerId: id(n) } },
    authenticated: true,
    closed: false,
  }) as unknown as Session
const owner = (callerRevision = 52) =>
  ({
    principal: { owner: true },
    id: poolNonce(),
    authenticated: true,
    closed: false,
    callerRevision,
  }) as unknown as Session
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
type Call = { from: number; to: number; input: LinkTunnelInput }
type Node = {
  devices: Devices
  pool: Pool
  journal: PoolJournal
  store: WorkspaceStore
  reconnect: () => void
  changed: () => void
  fence: ReturnType<typeof vi.fn>
}

// Real Pool, staging, journal, changes, revokes and route receipts. Replace the
// authenticated duplex link with an addressable packet switch for fault injection.
const network = (resources: Resources, ring = false) => {
  fakeClock(resources, ["setTimeout", "clearTimeout", "Date"])
  const directory = mkdtempSync(join(tmpdir(), "pool-network-"))
  resources.defer(() => rmSync(directory, { recursive: true, force: true }))
  const numbers = ring ? [1, 2, 3, 4] : [1, 2, 3]
  const { slotKey } = newKeys()
  const keys = numbers.map(() => newKeys().hostKey)
  const edges: [number, number, string][] = ring
    ? [
        [0, 1, poolNonce()],
        [0, 3, poolNonce()],
        [1, 2, poolNonce()],
        [2, 3, poolNonce()],
      ]
    : [
        [0, 1, poolNonce()],
        [1, 2, poolNonce()],
      ]
  const base = snapshotOf({
    head: { slot: slotOf(slotKeyOf(slotKey).publicKey), born: 1, founder: id(1) },
    version: poolNonce(),
    members: numbers.map((n) => ({
      member: poolNonce(),
      runnerId: id(n),
      name: "machine " + n,
      revision: 52,
      hostKey: Buffer.from(hostKeyOf(keys[n - 1]!).publicKey).toString("base64url"),
    })),
    edges,
    drops: 0,
    dropHash: dropHash([]),
  })
  const nodes = new Map<number, Node>()
  const node = (n: number) => nodes.get(n)!
  const calls: Call[] = []
  const dormant = new Set<number>()
  const oldPeers = new Set<number>()
  const sync: number[] = []
  const faults: {
    lose?: (call: Call) => boolean
    after?: (call: Call, reply: LinkTunnelAnswer) => void
  } = {}
  const close = (n: number) => {
    const held = nodes.get(n)
    if (!held) return
    nodes.delete(n)
    held.pool.close()
    held.store.close()
  }
  resources.defer(() => numbers.forEach(close))
  const connect = (a: number, b: number, edge: string) => {
    const store = node(a).store
    store.links.add({
      runnerId: id(b),
      name: "machine " + b,
      word: "machine" + b,
      createdAt: a,
      securePair: true,
      reach: { dials: false, keyId: edge, secretHash: new Uint8Array(32) },
    })
  }
  const boot = (n: number) => {
    const store = new WorkspaceStore(join(directory, n + ".sqlite"))
    const journal = new PoolJournal(store.queries)
    const here = id(n)
    if (!store.queries.get`SELECT 1 FROM settings WHERE key='identity.id'`) {
      void store.queries.run`INSERT INTO settings (key,value) VALUES ('identity.id',${here})`
      store.tunnel.keys({ hostKey: keys[n - 1]!, slotKey }, 1, id(1))
      journal.install(base)
    }
    const sessions = new Map<string, LinkSession>()
    const session = (runner: string) => {
      const to = numbers.find((i) => id(i) === runner)
      if (!to || !nodes.has(to) || !store.links.find(runner)) return undefined
      if (!sessions.has(runner))
        sessions.set(runner, {
          revision: oldPeers.has(to) ? 51 : 52,
          channel: { open: true },
          client: {
            link: {
              tunnel: async (raw: LinkTunnelInput) => {
                const input = linkTunnelInput.parse(raw)
                const call = { from: n, to, input }
                calls.push(call)
                if (faults.lose?.(call)) throw new Error("Dropped")
                const answer = linkTunnelAnswer.parse(await node(to).pool.receive(sender(n), input))
                faults.after?.(call, answer)
                return answer
              },
            },
          },
        } as unknown as LinkSession)
      return sessions.get(runner)
    }
    let changed = () => {}
    let cut = (_runner: string) => false
    const links = {
      attachPool: (
        _status: unknown,
        notify: () => void,
        restricted: (runner: string) => boolean,
      ) => {
        changed = notify
        cut = restricted
      },
      refreshPool: () => {},
      clearInvites: () => {},
      retire: () => {},
      session,
      poolSession: (runner: string) => (cut(runner) ? undefined : session(runner)),
      recoverySession: session,
      recoverySessionOn: (s: Session) =>
        !!(s.principal && "link" in s.principal && session(s.principal.link.runnerId)),
      restricted: (s: Session) =>
        s.principal && "link" in s.principal && cut(s.principal.link.runnerId),
      runners: () => store.links.all().map((r) => r.runnerId),
    } as unknown as Links
    const fence = vi.fn<() => void>()
    const tunnel = {
      fence,
      attachPool: () => {},
      refreshPins: () => {},
      resume: () => {},
      reload: () => {},
      start: () => {},
      suspend: () => {},
      confirmed: () => false,
      hosting: () => "pending",
      status: () => ({ phones: 0, mode: "open" }),
    } as unknown as Tunnel
    let pool: Pool
    const devices = new Devices(store.devices, {
      pool: {
        current: () => pool.state.devicePool(),
        recordRevoke: (item) => {
          sync.push(Number(store.queries.get`PRAGMA synchronous`!.synchronous))
          pool.handoffs.record(item)
        },
        afterCommit: (effect) => journal.afterCommit(effect),
      },
    })
    pool = new Pool({
      self: { id: here, name: "machine " + n },
      store,
      journal,
      links,
      tunnel,
      devices,
      adoption: !dormant.has(n),
      enabled: () => true,
    })
    nodes.set(n, {
      devices,
      pool,
      store,
      journal,
      changed,
      fence,
      reconnect: () => {
        sessions.clear()
        changed()
      },
    })
  }
  numbers.forEach(boot)
  for (const [a, b, edge] of edges) {
    connect(a + 1, b + 1, edge)
    connect(b + 1, a + 1, edge)
  }
  const restart = (n: number) => {
    close(n)
    boot(n)
  }
  const pending = (n: number) =>
    node(n).store.queries
      .all`SELECT tx FROM tunnel_routes WHERE json_extract(payload,'$.released')=0`
  return {
    node,
    base,
    close,
    restart,
    boot,
    connect,
    dormant,
    faults,
    calls,
    pending,
    sync,
    oldPeers,
  }
}

describe("membership recovery through real pool participants", () => {
  it("keeps indirect members and a committed split visible until the last subtree receipt", async ({
    resources,
  }) => {
    const { node, faults, restart, calls } = network(resources)
    const { pool } = node(1)
    const session = owner(53)
    const views = pool.views.watch(session)
    const initial = (await views.next()).value as PoolView
    expect(initial.members.map(({ runner, direct }) => [runner.id, direct])).toEqual([
      [id(1), false],
      [id(2), true],
      [id(3), false],
    ])
    expect(initial).toEqual(pool.views.read(session))
    const events: PoolView[] = []
    const observe = (async () => {
      for await (const event of views) {
        events.push(event)
        if (!event.change && event.lastChange) return
      }
    })()
    faults.lose = ({ from, to, input }) => from === 2 && to === 1 && input.kind === "receipt"
    const caller = pool.session(session)
    const plan = pool.removals.removePlan(caller, id(2))
    const operation = pool.removals.removePool(caller, id(2), plan.tx)
    await tick(1_000)
    await operation
    expect(calls.some(({ input }) => input.kind === "receipt")).toBe(true)
    const delayed = pool.views.read(session)
    expect(delayed.members).toHaveLength(1)
    expect(delayed.change).toMatchObject({
      tx: plan.tx,
      action: "split",
      phase: "delivering",
      outcome: "committed",
      target: { id: id(2) },
      cut: [{ id: id(3) }],
      pending: expect.arrayContaining([expect.objectContaining({ id: id(2) })]),
    })
    expect(delayed.lastChange).toBeNull()
    expect(events.at(-1)).toEqual(delayed)
    delete faults.lose
    await tick(32_000)
    expect(events.at(-2)?.change).toMatchObject({
      tx: plan.tx,
      phase: "finished",
      outcome: "committed",
      pending: [],
    })
    expect(events.at(-1)).toMatchObject({ change: null, lastChange: events.at(-2)?.change })
    expect(
      events.some((view) => view.change?.phase === "preparing" && view.change.outcome === null),
    ).toBe(true)
    expect(events.every((view, i) => JSON.stringify(view) !== JSON.stringify(events[i - 1]))).toBe(
      true,
    )
    await observe
    restart(1)
    const fresh = node(1).pool.views.watch(owner(53))
    expect((await fresh.next()).value).toMatchObject({
      change: null,
      lastChange: events.at(-1)?.lastChange,
    })
    await fresh.return(undefined)
  })

  it("checks a direct device again on each wake and ends on a replacement principal", async ({
    resources,
  }) => {
    const { node } = network(resources)
    const { pool, devices } = node(1)
    const signIn = devices.mint("Direct", owner())
    const session = {
      ...owner(53),
      principal: devices.verify(signIn.credential) as Session["principal"],
    }
    const via = devices.ticketFor(
      { runner: id(2), device: poolNonce() },
      "Via",
      false,
      "https://page.example",
    )!
    const ticket = {
      ...session,
      principal: devices.verify(via.ticket, {
        origin: "https://page.example",
      }) as Session["principal"],
    }
    expect(() => pool.views.read(ticket)).toThrow()
    expect(() => pool.views.watch(ticket)).toThrow()
    const direct = pool.views.watch(session)
    expect((await direct.next()).value).toMatchObject({ requests: [], members: expect.any(Array) })
    const waiting = direct.next()
    devices.revoke(signIn.device.id, owner())
    pool.views.changed()
    await expect(waiting).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    expect(() => pool.views.read(session)).toThrow()
    const other = { ...owner(53) }
    const following = pool.views.watch(other)
    await following.next()
    const ending = following.next()
    other.principal = { owner: true }
    pool.views.changed()
    await expect(ending).rejects.toMatchObject({ code: "UNAUTHORIZED" })
  })

  for (const admitted of [true, false]) {
    it(`commits incoming revokes at FULL sync before replying with relay admission ${admitted}`, ({
      resources,
    }) => {
      const { node, base, restart, sync } = network(resources)
      const { pool, store } = node(2)
      const slot = base.roster.head!.slot
      const origin = "https://" + slot + ".example"
      const epoch = admitted ? store.tunnel.admitted(origin) : poolNonce()
      const key = createECDH("prime256v1").generateKeys()
      const device = { id: keyId(key), name: "Phone" }
      const request = {
        device,
        revoke: true as const,
        key: {
          kind: "revoke" as const,
          slot,
          epoch,
          origin,
          publicKey: key.toString("base64url"),
          pairedBy: id(1),
        },
      }
      expect(!!pool.state.devicePool()).toBe(admitted)
      expect(pool.key(sender(1), request)).toEqual({ credential: null, keyResult: "revoked" })
      expect(sync).toEqual([2])
      expect(store.queries.get`PRAGMA synchronous`!.synchronous).toBe(1)
      restart(2)
      expect(node(2).store.devices.find(device.id)?.revokedAt).toEqual(expect.any(Number))
      expect(node(2).pool.handoffs.journal(slot)).toEqual([request])
    })
  }
  it("never sends capabilities, candidate participants or an abort route to revision 51", async ({
    resources,
  }) => {
    const { node, base, calls, oldPeers } = network(resources)
    oldPeers.add(2)
    const tx = poolNonce()
    const { roster } = base
    const coordinator = id(1)
    const to = id(2)
    const { proposal } = removePool({ base, coordinator, target: id(3), version: poolNonce() })
    const payloads: LinkTunnelInput[] = [
      { kind: "offer", tx, roster, capabilities: [[0, 52]] },
      {
        kind: "candidate",
        tx,
        coordinator,
        to,
        head: roster.head!,
        version: roster.version,
        participants: proposal.participants,
      },
      {
        kind: "abort",
        tx,
        coordinator,
        to,
        digest: proposalDigest(tx, coordinator, proposal),
        route: { proposal, roster },
      },
    ]
    const send = (input: LinkTunnelInput) => node(1).pool["send"](to, linkTunnelInput.parse(input))
    const blocked = await Promise.all(payloads.map(send))
    expect(blocked).toEqual(payloads.map(() => ({ result: "pending" })))
    expect(calls).toEqual([])
    oldPeers.clear()
    node(1).reconnect()
    await Promise.all(payloads.map(send))
    for (const input of payloads)
      expect(calls.some((call) => call.input.kind === input.kind)).toBe(true)
  })
  it("uses the surviving side of a ring after the target leaves, a commit is lost and the far voter restarts", async ({
    resources,
  }) => {
    const { node, close, restart, faults, calls } = network(resources, true)
    faults.lose = ({ to, input }) => to === 3 && input.kind === "commit"
    let removed = false
    faults.after = ({ to, input }, reply) => {
      if (to === 2 && input.kind === "commit" && reply.result === "committed") {
        removed = true
        close(2)
      }
    }
    const removal = node(1).pool.legacyRemove(owner(), id(2))
    await tick(31_000)
    await removal
    expect(removed).toBe(true)
    const work = node(3).journal.locked()!
    expect(work.tree.find((r) => r.runnerId === id(3))?.parent).toBe(id(4))
    restart(3)
    expect(node(3).pool.views.read(owner(53)).change).toMatchObject({
      tx: work.tx,
      phase: "uncertain",
      outcome: null,
    })
    await tick(16_000)
    expect(
      calls.some(
        ({ from, to, input }) =>
          from === 3 && to === 4 && input.kind === "status" && input.tx === work.tx,
      ),
    ).toBe(true)
    for (const n of [1, 3, 4]) {
      expect(node(n).journal.work(work.tx)?.phase).toBe("committed")
      expect(
        node(n)
          .journal.current()
          ?.roster.members.map((m) => m.runnerId),
      ).toEqual([id(1), id(3), id(4)])
    }
  })
  it("refuses a decision through the target and checks a forwarded abort against the coordinator", async ({
    resources,
  }) => {
    const { node, faults, calls } = network(resources, true)
    faults.lose = ({ input }) => input.kind === "commit"
    const removal = node(1).pool.legacyRemove(owner(), id(2))
    await tick(31_000)
    await removal
    const voter = node(3)
    const { tx, coordinator, digest } = voter.journal.locked()!
    const abort = { kind: "abort" as const, to: id(3), tx, coordinator, digest }
    await expect(voter.pool.receive(sender(2), abort)).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(voter.pool.receive(sender(4), { ...abort, coordinator: id(4) })).resolves.toEqual({
      result: "conflict",
    })
    await expect(voter.pool.receive(sender(4), abort)).resolves.toEqual({ result: "pending" })
    await tick()
    expect(
      calls.some(
        ({ from, to, input }) =>
          from === 4 && to === 1 && input.kind === "status" && input.tx === tx,
      ),
    ).toBe(true)
    expect(voter.journal.locked()?.tx).toBe(tx)
    expect(node(1).journal.work(tx)?.phase).toBe("committed")
    delete faults.lose
    await tick(31_000)
    expect(voter.journal.work(tx)?.phase).toBe("committed")
  })
  it("serializes two simultaneous local changes before staging", async ({ resources }) => {
    const { node } = network(resources, true)
    const first = node(1).pool.legacyRemove(owner(), id(2))
    const second = node(1).pool.legacyRemove(owner(), id(4))
    await expect(second).rejects.toMatchObject({ code: "CONFLICT" })
    await tick(31_000)
    await first
    expect(
      node(1)
        .journal.current()
        ?.roster.members.map((m) => m.runnerId),
    ).toEqual([id(1), id(3), id(4)])
  })
  it("resolves competing coordinators and releases the loser's never-prepared routes", async ({
    resources,
  }) => {
    const { node, calls, faults, pending } = network(resources)
    let probes = 0
    faults.lose = ({ to, input }) =>
      to === 3 && input.kind === "prepare" && input.coordinator === id(1) && ++probes > 1
    const first = node(1).pool.legacyRemove(owner(), id(3))
    await tick(1_000)
    const winner = node(1).journal.locked()!.tx
    expect(node(2).journal.locked()?.tx).toBe(winner)
    expect(node(3).journal.locked()).toBeUndefined()
    const second = node(3)
      .pool.legacyRemove(owner(), id(1))
      .catch((error: unknown) => error)
    await tick(2_000)
    const loser = calls.find(
      ({ input }) => input.kind === "abort" && input.coordinator === id(3),
    )!.input
    if (loser.kind !== "abort") throw new Error("Missing abort")
    expect(await second).toMatchObject({ code: "CONFLICT" })
    expect(node(3).journal.work(loser.tx)?.phase).toBe("aborted")
    expect(node(1).journal.locked()?.tx).toBe(winner)
    expect(node(1).journal.rejected(loser.tx)).toBeDefined()
    await expect(node(3).pool.legacyRemove(owner(), id(1))).rejects.toMatchObject({
      code: "CONFLICT",
    })
    delete faults.lose
    await tick(46_000)
    await first
    expect(node(1).journal.work(winner)?.phase).toBe("committed")
    for (const n of [1, 2, 3]) {
      expect(node(n).journal.outstanding()).toEqual([])
      expect(pending(n).filter((row) => row.tx === loser.tx)).toEqual([])
    }
  })
  it("retires an abort even when a voter missed every prepare after its probe and restarted", async ({
    resources,
  }) => {
    const { node, calls, faults, restart, pending } = network(resources)
    let targetProbed = false
    faults.lose = ({ to, input }) => {
      if (to !== 3 || input.kind !== "prepare") return false
      if (targetProbed) return true
      targetProbed = true
      return false
    }
    const outcome = node(1)
      .pool.legacyRemove(owner(), id(3))
      .catch((error: unknown) => error)
    await tick(30_000)
    const tx = node(1).journal.locked()!.tx
    expect(node(3).journal.work(tx)).toBeUndefined()
    restart(3)
    const previous = faults.lose!
    faults.lose = (call) => previous(call) || (call.to === 3 && call.input.kind === "abort")
    await tick(45_000)
    const { journal, pool } = node(2)
    const original = journal.work(tx)!
    expect(original.phase).toBe("aborted")
    expect(pending(2)).toEqual([])
    // Advance the intermediate's compacted-history boundary while its
    // coordinator still needs to send a decision to a different participant.
    journal.atomic(() => {
      for (let i = 0; i < fullPoolHistory; i++) {
        const newer = poolNonce()
        const digest = proposalDigest(newer, original.coordinator, original.proposal)
        for (const hash of [...original.proposal.before, ...original.proposal.after])
          journal.stage(newer, journal.snapshot(tx, hash)!)
        journal.save({ ...original, tx: newer, digest })
        const batch = {
          tx: newer,
          digest,
          voter: id(2),
          slot: journal.current()!.roster.head!.slot,
          recipient: id(1),
          members: original.proposal.participants,
          survivors: [id(1), id(2)],
        }
        pool.handoffs.freeze(batch, "vote", [])
        pool.handoffs.freeze(batch, "final", [])
      }
    })
    journal.prune()
    expect(journal.finished(tx)?.phase).toBe("aborted")
    delete faults.lose
    await tick(65_000)
    expect(await outcome).toMatchObject({ code: "CONFLICT" })
    expect(node(3).journal.rejected(tx)).toMatchObject({ coordinator: id(1) })
    expect(
      calls.some(
        ({ from, to, input }) =>
          from === 3 && to === 2 && input.kind === "status" && input.tx === tx,
      ),
    ).toBe(true)
    for (const n of [1, 2, 3]) {
      expect(node(n).journal.outstanding()).toEqual([])
      expect(pending(n)).toEqual([])
    }
    const before = calls.filter((c) => c.input.kind === "abort").length
    await tick(75_000)
    expect(calls.filter((c) => c.input.kind === "abort")).toHaveLength(before)
  })
  it("stops a refused shortcut before any fence or staging and waits for a new session", async ({
    resources,
  }) => {
    const { node, connect, dormant, restart, calls } = network(resources)
    dormant.add(3)
    restart(3)
    const edge = poolNonce()
    connect(1, 3, edge)
    connect(3, 1, edge)
    node(1).changed()
    await tick(300_000)
    expect(calls.filter((c) => c.to === 3 && c.input.kind === "prepare")).toHaveLength(1)
    for (const n of [1, 2, 3]) {
      expect(node(n).fence).not.toHaveBeenCalled()
      expect(node(n).store.queries.all`SELECT tx FROM tunnel_work`).toEqual([])
      expect(node(n).store.queries.all`SELECT tx FROM tunnel_snapshots`).toEqual([])
    }
    dormant.delete(3)
    restart(3)
    node(1).reconnect()
    await tick(31_000)
    for (const n of [1, 2, 3]) expect(node(n).journal.current()?.roster.edges).toHaveLength(3)
  })
  it("explains how to retry a failed Forget after leaving a prepared vote", async ({
    resources,
  }) => {
    const { node, faults, close } = network(resources)
    let probes = 0
    faults.lose = ({ to, input }) =>
      to === 3 && input.kind === "prepare" && input.coordinator === id(1) && ++probes > 1
    const first = node(1)
      .pool.legacyRemove(owner(), id(3))
      .catch((error: unknown) => error)
    await tick(1_000)
    const voter = node(2)
    expect(voter.journal.locked()?.coordinator).toBe(id(1))
    const retry = owner()
    const failed = voter.pool.forget(retry).catch((error: unknown) => error)
    await tick(20_000)
    expect(await failed).toMatchObject({ code: "CONFLICT" })
    expect(voter.pool.canHost()).toBe(false)
    expect(voter.pool.updateRequired()).toBe(
      "Run Forget every phone again to finish leaving the old pool.",
    )
    await tick(60_000)
    expect(await first).toMatchObject({ code: "CONFLICT" })
    close(1)
    close(3)
    const session = voter.pool.session(retry)
    const plan = voter.pool.removals.forgetPlan(session, [])
    expect(plan.away).toHaveLength(2)
    await voter.pool.removals.forgetPool(session, plan.tx)
    expect(voter.pool.canHost()).toBe(true)
    expect(voter.pool.updateRequired()).toBeUndefined()
  })
  it("guides a revision 51 desktop when Forget needs a choice about an absent machine", async ({
    resources,
  }) => {
    const { node, close } = network(resources)
    close(2)
    await expect(node(1).pool.forget(owner(51))).rejects.toThrow(
      "Update Novadeck to choose which machines keep access.",
    )
  })
  it("keeps a durable vote through 130 lock collisions and accepts the next valid proposal", async ({
    resources,
  }) => {
    const { node, base, faults } = network(resources)
    let probes = 0
    faults.lose = ({ to, input }) =>
      to === 3 && input.kind === "prepare" && input.coordinator === id(1) && ++probes > 1
    const winner = node(1).pool.legacyRemove(owner(), id(3))
    await tick(1_000)
    const voter = node(2)
    const held = voter.journal.locked()!
    const coordinator = id(3)
    const plan = removePool({ base, coordinator, target: id(1), version: poolNonce() })
    const collide = async (i: number) => {
      const bytes = Buffer.alloc(16, 255)
      bytes.writeUInt32BE(i, 12)
      const tx = bytes.toString("base64url")
      const input = {
        kind: "prepare" as const,
        tx,
        coordinator,
        to: id(2),
        proposal: plan.proposal,
        digest: proposalDigest(tx, coordinator, plan.proposal),
      }
      expect((await voter.pool.receive(sender(3), input)).result).toBe("pending")
      voter.journal.atomic(() => {
        for (const snapshot of [...plan.before, ...plan.after]) voter.journal.stage(tx, snapshot)
      })
      const answer = await voter.pool.receive(sender(3), input)
      expect(answer).toMatchObject({ result: "conflict", held: { tx: held.tx } })
    }
    for (let i = 0; i < 130; i++) {
      // eslint-disable-next-line no-await-in-loop -- The next contender arrives after the previous lock conflict.
      await collide(i)
    }
    expect(voter.journal.locked()?.tx).toBe(held.tx)
    delete faults.lose
    await tick(80_000)
    await winner
    expect(voter.journal.locked()).toBeUndefined()
    expect(voter.store.queries.all`SELECT tx FROM tunnel_snapshots WHERE tx!=${held.tx}`).toEqual(
      [],
    )
    const next = node(1).pool.legacyRemove(owner(), id(2))
    await tick(30_000)
    await next
    expect(node(1).journal.current()?.roster.members).toHaveLength(1)
  }, 15_000)
  it("retires more than 128 abandoned probes without exhausting staging or vote capacity", async ({
    resources,
  }) => {
    const { node, base } = network(resources)
    const { proposal } = removePool({
      base,
      coordinator: id(1),
      target: id(3),
      version: poolNonce(),
    })
    const probe = async () => {
      const tx = poolNonce()
      const coordinator = id(1)
      const input = {
        tx,
        coordinator,
        to: id(2),
        digest: proposalDigest(tx, coordinator, proposal),
      }
      const answer = await node(2).pool.receive(sender(1), { ...input, kind: "prepare", proposal })
      expect(answer.result).toBe("pending")
      return input
    }
    for (let i = 0; i < 130; i++) {
      // eslint-disable-next-line no-await-in-loop -- Exercise sequential rejected transactions on the same live peer.
      const input = await probe()
      // eslint-disable-next-line no-await-in-loop -- The durable rejection must precede the next probe.
      const answer = await node(2).pool.receive(sender(1), { ...input, kind: "abort" })
      expect(answer.result).toBe("unknown")
    }
    await Promise.all(Array.from({ length: 128 }, probe))
    await tick(76_000)
    const removal = node(1).pool.legacyRemove(owner(), id(3))
    await tick(31_000)
    await removal
    expect(node(1).journal.current()?.roster.members).toHaveLength(2)
  })
})

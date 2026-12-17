import { generateKeyPairSync, randomBytes } from "node:crypto"
import { setImmediate } from "node:timers/promises"

import {
  linkTunnelInput,
  linkTunnelAnswer,
  poolId,
  poolRoster,
  poolSurrenderSince,
  type LinkTunnelInput,
  type LinkTunnelPayload,
  type PoolMember,
} from "@novadeck/protocol"
import { vi } from "vitest"
import { z } from "zod"

import { Devices } from "../devices/devices.js"
import { keyId } from "../devices/key.js"
import { SignIns } from "../devices/sign-in.js"
import type { LinkSession } from "../links/links.js"
import { describe, expect, it } from "../test.js"
import type { Resources } from "../testing/resources.js"
import { WorkspaceStore } from "../workspaces/store.js"
import { PoolCapabilities } from "./capabilities.js"
import { PoolDelivery } from "./delivery.js"
import { PoolExchange, type ExchangeOptions } from "./exchange.js"
import { digest, dropHash, snapshotOf, type PoolDrop } from "./graph.js"
import { PoolJournal } from "./journal.js"
import { hostKeyOf, slotKeyOf, slotOf, slotPlace } from "./keys.js"
import { PoolReports } from "./reports.js"
import { poolNonce, PoolState } from "./state.js"
import type { Tunnel } from "./tunnel.js"

type Packet = Parameters<PoolExchange["receive"]>[1]
type State = LinkTunnelPayload<"state">
type Sent = {
  from: string
  to: string
  input: LinkTunnelInput | { kind: "key"; id: string; revoke: boolean }
}
const runner = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const encode = (key: Uint8Array) => Buffer.from(key).toString("base64url")

const network = (resources: Resources, count = 2, withDrop = false, revision = 52) => {
  const seed = randomBytes(32)
  const slot = slotOf(slotKeyOf(seed).publicKey)
  const epoch = poolNonce()
  const relay = "https://relay.example"
  const origin = slotPlace(relay, slot)!.origin
  const privateKeys = Array.from({ length: count }, () => randomBytes(32))
  const members: PoolMember[] = privateKeys.map((key, index) => ({
    runnerId: runner(index + 1),
    member: poolNonce(),
    hostKey: encode(hostKeyOf(key).publicKey),
    name: `M${index + 1}`,
    revision,
  }))
  const drops: PoolDrop[] = withDrop
    ? [
        {
          slot,
          member: poolNonce(),
          runnerId: runner(99),
          hostKey: encode(hostKeyOf(randomBytes(32)).publicKey),
        },
      ]
    : []
  const snapshot = snapshotOf(
    {
      head: { slot, born: 1, founder: runner(1) },
      version: poolNonce(),
      members,
      edges: members.slice(1).map((_, index) => [index, index + 1, poolNonce()]),
      drops: drops.length,
      dropHash: dropHash(drops),
    },
    drops,
  )
  const sent: Sent[] = []
  const running = new Set<Promise<unknown>>()
  let hook: ((event: Sent) => Promise<void> | void) | undefined
  let replyHook: typeof hook
  let reorder = false
  const track = <T>(work: () => T | Promise<T>): Promise<T> => {
    if (sent.length > 500) throw new Error("An exchange kept sending without waiting for a retry.")
    const promise = Promise.resolve().then(work)
    running.add(promise)
    void promise.finally(() => running.delete(promise)).catch(() => {})
    return promise
  }
  const nodes: {
    id: string
    store: WorkspaceStore
    journal: PoolJournal
    state: PoolState
    devices: Devices
    exchange: PoolExchange
    delivery: PoolDelivery
    sessions: Map<string, LinkSession>
    admitted: boolean
    fenced: boolean
    options: ExchangeOptions
    blockedSlots: Set<string>
  }[] = []
  for (let index = 0; index < count; index += 1) {
    const id = members[index]!.runnerId
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    store.tunnel.keys({ slotKey: seed, hostKey: privateKeys[index]! }, 1, runner(1))
    void store.queries.run`UPDATE tunnel SET enabled=1,enabled_at=10,relay=${relay},relay_at=10,
      origin=${origin},epoch=${epoch},roster_version=${snapshot.roster.version} WHERE id=1`
    const journal = new PoolJournal(store.queries)
    journal.install(snapshot)
    const state = new PoolState(store, journal, { id, name: `M${index + 1}` }, relay)
    const devices = new Devices(store.devices, {
      pool: {
        current: () => state.devicePool(),
        afterCommit: (effect) => journal.afterCommit(effect),
      },
    })
    const sessions = new Map<string, LinkSession>()
    const node = {
      id,
      store,
      journal,
      state,
      devices,
      sessions,
      admitted: index === 0,
      fenced: false,
      blockedSlots: new Set<string>(),
    } as (typeof nodes)[number]
    const tunnel = { confirmed: () => node.admitted, reload: () => {} } as unknown as Tunnel
    node.delivery = new PoolDelivery({
      atomic: (work) => journal.atomic(work),
      devices,
      current: () => state.devicePool(),
      session: (peer, input) =>
        input && node.blockedSlots.has(input.key.slot) ? undefined : sessions.get(peer),
      ready: (peer) => node.exchange.ready(peer, "revoked"),
      fenced: () => node.fenced,
      changed: () => {},
    })
    const options: ExchangeOptions = {
      store,
      self: id,
      journal,
      state,
      devices,
      tunnel,
      delivery: node.delivery,
      session: (peer) => sessions.get(peer),
      fenced: () => node.fenced,
      changed: () => {},
      send: (to, input) =>
        track(async () => {
          const event = { from: id, to, input }
          sent.push(event)
          await hook?.(event)
          const remote = nodes.find((other) => other.id === to)!
          const packet =
            reorder && input.kind === "state"
              ? (Object.fromEntries(Object.entries(input).toReversed()) as State)
              : input
          const answer = remote.exchange.receive(id, packet as Packet)
          await replyHook?.(event)
          return answer
        }),
    }
    node.options = options
    node.exchange = new PoolExchange(options)
    nodes.push(node)
    resources.defer(() => {
      node.exchange.close()
      node.delivery.close()
    })
  }
  const connect = (a: (typeof nodes)[number], b: (typeof nodes)[number]) => {
    const session = (from: typeof a, to: typeof a): LinkSession =>
      ({
        revision,
        epoch: poolNonce(),
        channel: { open: true, closed: new Promise(() => {}) },
        client: {
          link: {
            device: (input: Parameters<PoolDelivery["receive"]>[1]) =>
              track(() => {
                sent.push({
                  from: from.id,
                  to: to.id,
                  input: { kind: "key", id: input.device.id, revoke: input.key.kind === "revoke" },
                })
                return to.delivery.receive(from.id, input)
              }),
            tunnel: (input: LinkTunnelPayload<"enrolled">) =>
              track(() => to.delivery.enrolled(from.id, input)),
          },
        },
      }) as unknown as LinkSession
    a.sessions.set(b.id, session(a, b))
    b.sessions.set(a.id, session(b, a))
  }
  for (let index = 1; index < nodes.length; index += 1) connect(nodes[index - 1]!, nodes[index]!)
  const sync = () => {
    for (const node of nodes) for (const peer of node.sessions.keys()) node.exchange.sync(peer)
  }
  const drain = async () => {
    do {
      // eslint-disable-next-line no-await-in-loop -- Replies can schedule the next barrier round.
      await Promise.allSettled(running)
      // eslint-disable-next-line no-await-in-loop -- Drain the resulting callbacks before checking active work.
      await setImmediate()
    } while (running.size > 0)
  }
  const signIn = (node = nodes[0]!) => {
    const key = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({
      format: "jwk",
    })
    const publicKey = Buffer.concat([
      Buffer.from([4]),
      Buffer.from(key.x!, "base64url"),
      Buffer.from(key.y!, "base64url"),
    ])
    const codes = new SignIns()
    const id = keyId(publicKey)
    expect(
      node.devices.signInKey(
        { publicKey, deviceId: id, name: "Phone", code: codes.make(origin).code },
        origin,
        codes,
        { slot, epoch, pairedBy: node.id },
      ),
    ).toEqual({ device: id })
    return id
  }
  return {
    nodes,
    sent,
    snapshot,
    drops,
    slot,
    epoch,
    origin,
    connect,
    sync,
    drain,
    signIn,
    hook: (value: typeof hook) => {
      hook = value
    },
    replyHook: (value: typeof hook) => {
      replyHook = value
    },
    reorder: () => {
      reorder = true
    },
  }
}

const ready = (net: ReturnType<typeof network>) =>
  net.nodes.every((node) => [...node.sessions.keys()].every((id) => node.exchange.ready(id)))

describe("confirmed pool exchange", () => {
  it("classifies a shared enable as automatic while keeping local manual intent", async ({
    resources,
  }) => {
    const net = network(resources)
    const [a, b] = net.nodes
    a!.store.tunnel.set({ enabled: false }, undefined, { now: 20, relayChanged: false })
    b!.store.tunnel.set({ enabled: false }, undefined, { now: 20, relayChanged: false })
    net.sync()
    await net.drain()
    a!.store.tunnel.manage(true)
    a!.store.tunnel.set({ enabled: true }, undefined, { now: 30, relayChanged: false })
    net.sync()
    await net.drain()
    expect(b!.store.tunnel.get()?.enabled).toBe(true)
    expect(b!.store.tunnel.automatic()).toBe(true)
    b!.store.tunnel.control()
    a!.store.tunnel.set({ enabled: false }, undefined, { now: 40, relayChanged: false })
    net.sync()
    await net.drain()
    a!.store.tunnel.set({ enabled: true }, undefined, { now: 50, relayChanged: false })
    net.sync()
    await net.drain()
    expect(b!.store.tunnel.get()?.enabled).toBe(true)
    expect(b!.store.tunnel.manual()).toBe(true)
    expect(b!.store.tunnel.automatic()).toBe(false)
  })

  it("keeps recovery at 52 without announcing or inferring surrender", async ({ resources }) => {
    const net = network(resources)
    net.sync()
    await net.drain()
    expect(ready(net)).toBe(true)
    const [a, b] = net.nodes
    expect(a!.exchange.supportsSurrender(b!.id)).toBe(false)
    expect(b!.exchange.supportsSurrender(a!.id)).toBe(false)
    const offers = net.sent.filter((event) => event.input.kind === "offer")
    expect(offers.length).toBeGreaterThan(0)
    expect(offers.every((event) => !("surrender" in event.input))).toBe(true)
    expect(
      a!.exchange.receive(b!.id, {
        kind: "offer",
        tx: poolNonce(),
        roster: net.snapshot.roster,
        surrender: true,
      }).result,
    ).toBe("stale")
    expect(ready(net)).toBe(true)
  })

  it("announces surrender only on verified direct sessions at 53 and binds proof to both offers", async ({
    resources,
  }) => {
    const net = network(resources, 2, false, poolSurrenderSince)
    const [a, b] = net.nodes
    expect(a!.exchange.supportsSurrender(b!.id)).toBe(false)
    net.sync()
    await net.drain()
    expect(ready(net)).toBe(true)
    expect(a!.exchange.supportsSurrender(b!.id)).toBe(true)
    expect(b!.exchange.supportsSurrender(a!.id)).toBe(true)
    for (const node of [a!, b!]) {
      const offers = net.sent.filter(
        (event) => event.from === node.id && event.input.kind === "offer",
      )
      expect(offers[0]!.input).not.toHaveProperty("surrender")
      expect(
        offers.some((event) => "surrender" in event.input && event.input.surrender === true),
      ).toBe(true)
    }
    a!.exchange.close()
    expect(a!.exchange.supportsSurrender(b!.id)).toBe(false)
  })

  it("keeps drops, revokes and state syncing with a strict view-only revision 53 peer", async ({
    resources,
  }) => {
    const net = network(resources, 2, true, poolSurrenderSince)
    const [a, b] = net.nodes
    const strictOffer = z.strictObject({
      kind: z.literal("offer"),
      tx: poolId,
      roster: poolRoster,
      capabilities: z.array(z.tuple([z.number(), z.number()])).optional(),
    })
    const receive = b!.exchange.receive.bind(b!.exchange)
    vi.spyOn(b!.exchange, "receive").mockImplementation((from, input) => {
      if (input.kind === "offer") strictOffer.parse(input)
      const answer = receive(from, input)
      return input.kind === "offer" && answer.result === "kept" ? { result: "kept" } : answer
    })
    // The old implementation originates plain offers and returns only a bare kept.
    const send = b!.options.send
    b!.options.send = (to, input) => {
      if (input.kind !== "offer") return send(to, input)
      const { surrender: _surrender, ...plain } = input
      return send(to, plain)
    }
    const revoked = net.signIn(a!)
    a!.devices.signOutKey(revoked)
    const live = net.signIn(a!)
    net.sync()
    await net.drain()
    expect(ready(net)).toBe(true)
    expect(b!.store.devices.find(revoked)?.revokedAt).not.toBeNull()
    expect(b!.store.devices.find(live)?.revokedAt).toBeNull()
    expect(net.sent.some((event) => event.input.kind === "state")).toBe(true)
    expect(
      net.sent
        .filter((event) => event.input.kind === "offer")
        .every((event) => !("surrender" in event.input)),
    ).toBe(true)
    expect(a!.exchange.supportsSurrender(b!.id)).toBe(false)
    expect(b!.exchange.supportsSurrender(a!.id)).toBe(false)
  })

  it("acknowledges a plain capability probe with the exact existing identity fields", async ({
    resources,
  }) => {
    const net = network(resources, 2, false, poolSurrenderSince)
    const [a, b] = net.nodes
    const tx = poolNonce()
    const answer = b!.exchange.receive(a!.id, { kind: "offer", tx, roster: net.snapshot.roster })
    expect(answer).toEqual({
      result: "kept",
      tx,
      coordinator: a!.id,
      by: b!.id,
      version: net.snapshot.roster.version,
      digest: digest(["pool-surrender", tx, a!.id, b!.id, net.snapshot.hash]),
    })
    expect(linkTunnelAnswer.safeParse(answer).success).toBe(true)
    expect(b!.exchange.supportsSurrender(a!.id)).toBe(false)
    await net.drain()
  })

  it("does not announce surrender for a reflected, stale, partial or mismatched probe acknowledgement", async ({
    resources,
  }) => {
    const invalid = [
      { tx: poolNonce() },
      { coordinator: runner(99) },
      { by: runner(99) },
      { version: poolNonce() },
      { digest: digest(["wrong roster"]) },
      { digest: undefined },
    ]
    for (const patch of invalid) {
      const net = network(resources, 2, false, poolSurrenderSince)
      const [a, b] = net.nodes
      const send = a!.options.send
      a!.options.send = async (to, input) => {
        const answer = await send(to, input)
        return input.kind === "offer" ? { ...answer, ...patch } : answer
      }
      net.sync()
      // eslint-disable-next-line no-await-in-loop -- Each proof identity is tested on its own live session.
      await net.drain()
      expect(ready(net)).toBe(true)
      expect(
        net.sent
          .filter((event) => event.from === a!.id && event.input.kind === "offer")
          .every((event) => !("surrender" in event.input)),
      ).toBe(true)
      expect(a!.exchange.supportsSurrender(b!.id)).toBe(false)
    }
  })

  it("withdraws surrender evidence on an omitted announcement and notifies without a roster change", async ({
    resources,
  }) => {
    const net = network(resources, 2, false, poolSurrenderSince)
    const [a, b] = net.nodes
    net.sync()
    await net.drain()
    const changed = vi.fn<() => void>()
    a!.options.changed = changed
    const event = net.sent.find(
      (entry) =>
        entry.from === b!.id &&
        entry.to === a!.id &&
        entry.input.kind === "offer" &&
        entry.input.surrender === true,
    )!
    const offer = event.input as LinkTunnelPayload<"offer">
    const { surrender: _surrender, ...without } = offer
    expect(a!.exchange.receive(b!.id, without).result).toBe("kept")
    expect(a!.exchange.supportsSurrender(b!.id)).toBe(false)
    expect(changed).toHaveBeenCalledOnce()
    expect(a!.exchange.receive(b!.id, offer).result).toBe("kept")
    expect(a!.exchange.supportsSurrender(b!.id)).toBe(true)
    expect(changed).toHaveBeenCalledTimes(2)
  })

  it("withdraws surrender after a live peer announces a different committed roster", async ({
    resources,
  }) => {
    const net = network(resources, 2, false, poolSurrenderSince)
    const [a, b] = net.nodes
    net.sync()
    await net.drain()
    expect(a!.exchange.supportsSurrender(b!.id)).toBe(true)
    expect(
      a!.exchange.receive(b!.id, {
        kind: "offer",
        tx: poolNonce(),
        roster: { ...net.snapshot.roster, version: poolNonce() },
        surrender: true,
      }).result,
    ).toBe("stale")
    expect(a!.exchange.supportsSurrender(b!.id)).toBe(false)
    expect(a!.exchange.ready(b!.id)).toBe(true)
  })

  it("requires fresh proof after session replacement, disconnect and roster replacement", async ({
    resources,
  }) => {
    const net = network(resources, 2, false, poolSurrenderSince)
    const [a, b] = net.nodes
    net.sync()
    await net.drain()
    expect(a!.exchange.supportsSurrender(b!.id)).toBe(true)
    net.connect(a!, b!)
    expect(a!.exchange.supportsSurrender(b!.id)).toBe(false)
    net.sync()
    await net.drain()
    expect(a!.exchange.supportsSurrender(b!.id)).toBe(true)
    const live = a!.sessions.get(b!.id)!
    a!.sessions.delete(b!.id)
    expect(a!.exchange.supportsSurrender(b!.id)).toBe(false)
    a!.sessions.set(b!.id, live)
    expect(a!.exchange.supportsSurrender(b!.id)).toBe(true)
    a!.journal.install(snapshotOf({ ...net.snapshot.roster, version: poolNonce() }))
    expect(a!.exchange.supportsSurrender(b!.id)).toBe(false)
  })

  it("does not announce surrender on a connected session outside the committed direct graph", async ({
    resources,
  }) => {
    const net = network(resources, 3, false, poolSurrenderSince)
    const [a, , c] = net.nodes
    net.connect(a!, c!)
    net.sync()
    await net.drain()
    expect(a!.exchange.supportsSurrender(c!.id)).toBe(false)
    expect(c!.exchange.supportsSurrender(a!.id)).toBe(false)
    const extra = net.sent.filter(
      (event) => event.from === a!.id && event.to === c!.id && event.input.kind === "offer",
    )
    expect(extra.length).toBeGreaterThan(0)
    expect(extra.every((event) => !("surrender" in event.input))).toBe(true)
    expect(
      a!.exchange.receive(c!.id, {
        kind: "offer",
        tx: poolNonce(),
        roster: net.snapshot.roster,
        surrender: true,
      }).result,
    ).toBe("stale")
  })

  it("rejects stale capability hints as surrender proof when a hidden bridge greets at 52", async ({
    resources,
  }) => {
    const net = network(resources, 3, false, poolSurrenderSince)
    const [a, b, c] = net.nodes
    const front = new PoolCapabilities(a!.store.queries, a!.id)
    const bridge = new PoolCapabilities(b!.store.queries, b!.id)
    const roster = net.snapshot.roster
    bridge.local(
      roster,
      () => poolSurrenderSince,
      () => true,
    )
    front.receive(roster, b!.id, bridge.offer(roster, a!.id), true)
    net.sync()
    await net.drain()
    expect(a!.exchange.supportsSurrender(b!.id)).toBe(true)
    expect(a!.exchange.supportsSurrender(c!.id)).toBe(false)
    expect(b!.exchange.supportsSurrender(c!.id)).toBe(true)
    Object.assign(b!.sessions.get(c!.id)!, { revision: 52 })
    expect(b!.exchange.supportsSurrender(c!.id)).toBe(false)
    expect(front.blocker(roster)).toBeUndefined()
    expect(a!.exchange.supportsSurrender(c!.id)).toBe(false)
    expect(b!.exchange.ready(c!.id)).toBe(true)
  })

  it("forwards a host report only from the committed parent and withdraws it on connection loss", async ({
    resources,
  }) => {
    const net = network(resources, 3)
    const roster = net.snapshot.roster
    const a = net.nodes[0]!,
      b = net.nodes[1]!,
      c = net.nodes[2]!
    const sent: LinkTunnelPayload<"host">[] = []
    const reports = new PoolReports({
      here: b.id,
      paths: new PoolCapabilities(b.store.queries, b.id),
      session: (id) => b.sessions.get(id),
      changed: () => {},
      send: async (to, input) => {
        if (to === a.id && input.runnerId === c.id) sent.push(input)
        return { result: "kept" }
      },
    })
    resources.defer(() => reports.close())
    const member = roster.members[2]!
    const report: LinkTunnelPayload<"host"> = {
      kind: "host",
      tx: poolNonce(),
      slot: roster.head!.slot,
      version: roster.version,
      runnerId: c.id,
      member: member.member,
      hostKey: member.hostKey!,
      hosting: "ready",
    }
    expect(reports.receive(roster, a.id, report).result).toBe("stale")
    expect(reports.receive(roster, c.id, { ...report, member: poolNonce() }).result).toBe("stale")
    expect(reports.receive(roster, c.id, report).result).toBe("kept")
    reports.sync(roster, "pending")
    await setImmediate()
    reports.sync(roster, "pending")
    expect(sent.map((row) => row.hosting)).toEqual(["ready"])
    b.sessions.delete(c.id)
    reports.sync(roster, "pending")
    expect(reports.get(roster, c.id)).toBeUndefined()
    expect(sent.map((row) => row.hosting)).toEqual(["ready", "pending"])
  })

  it("reports a bridge downgrade without changing the voting roster and keeps it across sleep", ({
    resources,
  }) => {
    const net = network(resources, 3)
    const roster = net.snapshot.roster
    const a = net.nodes[0]!,
      b = net.nodes[1]!,
      c = net.nodes[2]!
    const front = new PoolCapabilities(a.store.queries, a.id)
    const bridge = new PoolCapabilities(b.store.queries, b.id)
    expect(
      bridge.local(
        roster,
        (id) => (id === c.id ? 51 : 52),
        () => false,
      ),
    ).toBe(true)
    expect(bridge.offer(roster, c.id)).not.toContainEqual([2, 51])
    expect(front.receive(roster, c.id, [[2, 51]], true)).toBe(false)
    expect(front.receive(roster, b.id, [[1, 12]], true)).toBe(false)
    expect(front.receive(roster, b.id, bridge.offer(roster, a.id), false)).toBe(true)
    expect(front.blocker(roster)?.id).toBe(c.id)
    expect(a.journal.current()).toEqual(net.snapshot)
    a.journal.install(snapshotOf({ ...roster, version: poolNonce() }))
    const reopened = new PoolCapabilities(a.store.queries, a.id)
    reopened.local(
      roster,
      () => undefined,
      () => false,
    )
    expect(reopened.blocker(roster)?.id).toBe(c.id)
    expect(
      bridge.local(
        roster,
        () => 52,
        () => false,
      ),
    ).toBe(false)
    expect(bridge.blocker(roster)?.id).toBe(c.id)
    expect(
      bridge.local(
        roster,
        () => 52,
        () => true,
      ),
    ).toBe(true)
    const upgrade = bridge.offer(roster, a.id)
    expect(reopened.receive(roster, b.id, upgrade, false)).toBe(false)
    expect(reopened.blocker(roster)?.id).toBe(c.id)
    expect(reopened.receive(roster, b.id, upgrade, true)).toBe(true)
    expect(reopened.blocker(roster)).toBeUndefined()
    const offer = {
      kind: "offer",
      tx: poolNonce(),
      roster,
      capabilities: bridge.offer(roster, a.id),
    }
    expect(linkTunnelInput.safeParse(offer).success).toBe(true)
    for (const capabilities of [
      [
        [2, 51],
        [2, 52],
      ],
      [[65, 51]],
      [[2, 0]],
      [
        [1, 51],
        [0, 52],
      ],
      Array.from({ length: 66 }, () => [0, 52]),
    ])
      expect(linkTunnelInput.safeParse({ ...offer, capabilities }).success).toBe(false)
  })

  it("ignores unavailable historical work at the new slot's barriers without forgetting it", async ({
    resources,
  }) => {
    const net = network(resources)
    const [a, b] = net.nodes as [(typeof net.nodes)[number], (typeof net.nodes)[number]]
    const device = net.signIn()
    const input = a.devices.pendingKeys(b.id)[0]!.input
    const old = {
      ...input,
      key: {
        ...input.key,
        kind: "revoke" as const,
        slot: net.slot === "2".repeat(26) ? "3".repeat(26) : "2".repeat(26),
      },
    }
    a.store.devices.queueKey({
      peer: b.id,
      slot: old.key.slot,
      id: old.device.id,
      kind: "revoke",
      payload: JSON.stringify(old),
    })
    a.blockedSlots.add(old.key.slot)
    net.sync()
    await net.drain()
    expect(ready(net)).toBe(true)
    expect(a.exchange.replayed(b.id)).toBe(true)
    expect(b.store.devices.find(device)?.revokedAt).toBeNull()
    expect(a.devices.pendingKeys(b.id)).toEqual([{ peer: b.id, input: old }])
  })

  it("keeps every current-slot revoke in the barrier even when that row has no session", async ({
    resources,
  }) => {
    const net = network(resources)
    const [a, b] = net.nodes as [(typeof net.nodes)[number], (typeof net.nodes)[number]]
    const device = net.signIn()
    a.devices.signOutKey(device)
    a.blockedSlots.add(net.slot)
    net.sync()
    await net.drain()
    expect(a.exchange.replayed(b.id)).toBe(false)
    expect(a.exchange.ready(b.id, "revoked")).toBe(false)
    expect(
      a.devices
        .pendingKeys(b.id)
        .some((row) => row.input.key.slot === net.slot && row.input.key.kind === "revoke"),
    ).toBe(true)
    expect(net.sent.some((event) => event.input.kind === "state")).toBe(false)
  })

  it("lets the smaller runner initiate each newly admitted connection", async ({ resources }) => {
    const net = network(resources)
    const [a, b] = net.nodes as [(typeof net.nodes)[number], (typeof net.nodes)[number]]
    b.exchange.sync(a.id)
    await net.drain()
    expect(net.sent).toEqual([])
    a.exchange.sync(b.id)
    await net.drain()
    expect(net.sent[0]?.from).toBe(a.id)
    expect(ready(net)).toBe(true)
  })

  it("replays drops and real revokes before state, then enrolments and readiness in both directions", async ({
    resources,
  }) => {
    const net = network(resources, 2, true)
    const a = net.nodes[0]!
    const revoked = net.signIn()
    a.devices.signOutKey(revoked)
    const live = net.signIn()
    net.sync()
    await net.drain()
    expect(ready(net)).toBe(true)
    expect(net.nodes[1]!.store.devices.find(revoked)?.revokedAt).not.toBeNull()
    expect(net.nodes[1]!.store.devices.find(live)?.revokedAt).toBeNull()
    const state = net.sent.findIndex((event) => event.input.kind === "state")
    expect(state).toBeGreaterThan(
      net.sent.findIndex((event) => event.input.kind === "key" && event.input.revoke),
    )
    for (const node of net.nodes) {
      expect(
        net.sent
          .slice(0, state)
          .some((event) => event.from === node.id && event.input.kind === "drop"),
      ).toBe(true)
      expect(
        net.sent
          .slice(0, state)
          .some(
            (event) =>
              event.from === node.id &&
              event.input.kind === "barrier" &&
              event.input.phase === "revoked",
          ),
      ).toBe(true)
    }
  })

  it("refreshes both offers and drop sets after a peer restarts its transaction, rejecting an old replay", async ({
    resources,
  }) => {
    const net = network(resources, 2, true)
    net.sync()
    await net.drain()
    const [a, b] = net.nodes as [(typeof net.nodes)[number], (typeof net.nodes)[number]]
    const old = net.sent.find((event) => event.from === b.id && event.input.kind === "offer")!
      .input as LinkTunnelPayload<"offer">
    const cut = net.sent.length
    b.exchange.reset()
    b.exchange.sync(a.id)
    await net.drain()
    expect(ready(net)).toBe(true)
    for (const node of net.nodes) {
      expect(
        net.sent.slice(cut).some((event) => event.from === node.id && event.input.kind === "offer"),
      ).toBe(true)
      expect(
        net.sent.slice(cut).some((event) => event.from === node.id && event.input.kind === "drop"),
      ).toBe(true)
    }
    expect(a.exchange.receive(b.id, old)).toEqual({ result: "stale" })
    await net.drain()
    expect(ready(net)).toBe(true)
  })

  it("relays identical confirmed state through an unadmitted bridge regardless of field order", async ({
    resources,
  }) => {
    const net = network(resources, 3)
    net.reorder()
    net.signIn()
    net.sync()
    await net.drain()
    expect(ready(net)).toBe(true)
    expect(
      net.sent.some(
        (event) =>
          event.from === net.nodes[1]!.id &&
          event.to === net.nodes[2]!.id &&
          event.input.kind === "state",
      ),
    ).toBe(true)
    const before = net.sent.length
    net.sync()
    await net.drain()
    expect(net.sent).toHaveLength(before)
  })

  it("waits for positive admission or authenticated receipt, including after process recovery", async ({
    resources,
  }) => {
    const net = network(resources)
    for (const node of net.nodes) node.admitted = false
    net.sync()
    await net.drain()
    expect(net.sent.some((event) => event.input.kind === "state")).toBe(false)
    expect(ready(net)).toBe(false)
    net.nodes[0]!.admitted = true
    net.sync()
    await net.drain()
    expect(ready(net)).toBe(true)
    const b = net.nodes[1]!
    b.exchange.close()
    b.exchange = new PoolExchange(b.options)
    b.sessions.delete(net.nodes[0]!.id)
    net.nodes[0]!.sessions.delete(b.id)
    net.sync()
    await net.drain()
    expect(b.exchange.ready(net.nodes[0]!.id)).toBe(false)
  })

  it("carries stamped switches both ways without trusting the other machine's clock", async ({
    resources,
  }) => {
    const net = network(resources)
    net.sync()
    await net.drain()
    const [a, b] = net.nodes as [(typeof net.nodes)[number], (typeof net.nodes)[number]]
    void b.store.queries.run`UPDATE tunnel SET enabled=0,enabled_at=100 WHERE id=1`
    b.exchange.sync(a.id)
    await net.drain()
    expect(a.store.tunnel.get()?.enabled).toBe(false)
    void a.store.queries.run`UPDATE tunnel SET enabled=1,enabled_at=101 WHERE id=1`
    net.sync()
    await net.drain()
    expect(b.store.tunnel.get()?.enabled).toBe(true)
    expect(b.store.tunnel.metadata()?.enabledAt).toBe(101)
  })

  it("rechecks settings before the private send and withholds pending rotation or a fence", async ({
    resources,
  }) => {
    const net = network(resources)
    const a = net.nodes[0]!
    let changed = false
    net.hook((event) => {
      if (!changed && event.from === a.id && event.input.kind === "switch") {
        changed = true
        void a.store.queries.run`UPDATE tunnel SET next_epoch=${poolNonce()} WHERE id=1`
      }
    })
    net.sync()
    await net.drain()
    expect(net.sent.some((event) => event.input.kind === "state")).toBe(false)
    expect(ready(net)).toBe(false)
    void a.store.queries.run`UPDATE tunnel SET next_epoch=NULL WHERE id=1`
    a.fenced = true
    net.sync()
    await net.drain()
    expect(net.sent.some((event) => event.input.kind === "state")).toBe(false)
    a.fenced = false
    net.sync()
    await net.drain()
    expect(ready(net)).toBe(true)
  })

  it("installs a newly adopted seed only into the committed member's staged host key", async ({
    resources,
  }) => {
    const net = network(resources)
    const [a, b] = net.nodes as [(typeof net.nodes)[number], (typeof net.nodes)[number]]
    const host = b.store.tunnel.get()!.hostKey
    b.store.tunnel.keys({ slotKey: randomBytes(32), hostKey: host }, 1, b.id)
    const member = net.snapshot.roster.members.find((entry) => entry.runnerId === b.id)!
    void b.store.queries
      .run`INSERT INTO tunnel_candidates (tx,member,slot,slot_key,host_key,payload)
      VALUES (${poolNonce()},${member.member},NULL,NULL,${host},'{}')`
    expect(b.state.local(net.snapshot)).toBe(false)
    expect(b.state.devicePool()).toBeUndefined()
    net.sync()
    await net.drain()
    expect(b.state.local(net.snapshot)).toBe(true)
    expect(Buffer.from(b.store.tunnel.get()!.slotKey)).toEqual(
      Buffer.from(a.store.tunnel.get()!.slotKey),
    )
    expect(Buffer.from(b.store.tunnel.get()!.hostKey)).toEqual(Buffer.from(host))
    expect(ready(net)).toBe(true)
  })

  it("rejects an old in-flight offer after reset without sending state on its superseded tx", async ({
    resources,
  }) => {
    const net = network(resources)
    const [a, b] = net.nodes as [(typeof net.nodes)[number], (typeof net.nodes)[number]]
    let release!: () => void
    const gate = new Promise<void>((done) => {
      release = done
    })
    let held = false
    let oldTx: string | undefined
    net.replyHook(async (event) => {
      if (!held && event.from === a.id && event.input.kind === "offer") {
        held = true
        oldTx = event.input.tx
        await gate
      }
    })
    net.sync()
    await setImmediate()
    expect(held).toBe(true)
    a.exchange.reset()
    net.connect(a, b)
    a.exchange.sync(b.id)
    b.exchange.sync(a.id)
    release()
    await net.drain()
    expect(ready(net)).toBe(true)
    expect(
      net.sent.some(
        (event) => event.from === a.id && event.input.kind === "state" && event.input.tx === oldTx,
      ),
    ).toBe(false)
  })

  it("keeps dropped and revoked barriers bound to the exact offer and complete exclusion set", async ({
    resources,
  }) => {
    const net = network(resources, 2, true)
    const [a, b] = net.nodes as [(typeof net.nodes)[number], (typeof net.nodes)[number]]
    const tx = poolNonce()
    expect(a.exchange.receive(b.id, { kind: "offer", tx, roster: net.snapshot.roster })).toEqual({
      result: "kept",
    })
    expect(a.exchange.receive(b.id, { kind: "barrier", tx, by: b.id, phase: "dropped" })).toEqual({
      result: "pending",
    })
    expect(a.exchange.receive(b.id, { kind: "barrier", tx, by: b.id, phase: "revoked" })).toEqual({
      result: "stale",
    })
    expect(
      a.exchange.receive(b.id, { kind: "barrier", tx: poolNonce(), by: b.id, phase: "dropped" }),
    ).toEqual({ result: "stale" })
    expect(a.exchange.ready(b.id, "dropped")).toBe(false)
    await net.drain()
  })

  it("backs off refused exchanges and stops checking a disconnected peer until its session changes", async ({
    resources,
  }) => {
    vi.useFakeTimers()
    try {
      const net = network(resources)
      const [a, b] = net.nodes as [(typeof net.nodes)[number], (typeof net.nodes)[number]]
      const session = vi.spyOn(a.options, "session")
      net.hook((event) => {
        if (event.input.kind === "offer") throw new Error("Unavailable reply")
      })
      net.sync()
      await net.drain()
      const attempts = () =>
        net.sent.filter((event) => event.from === a.id && event.input.kind === "offer").length
      expect(attempts()).toBe(1)
      for (const delay of [15_000, 30_000, 60_000, 120_000, 180_000, 180_000]) {
        const before = attempts()
        // eslint-disable-next-line no-await-in-loop -- Advance each successive retry deadline.
        await vi.advanceTimersByTimeAsync(delay - 1)
        net.sync()
        // eslint-disable-next-line no-await-in-loop -- Drain notifications before checking this deadline.
        await net.drain()
        expect(attempts()).toBe(before)
        // eslint-disable-next-line no-await-in-loop -- Complete the deadline before the next retry.
        await vi.advanceTimersByTimeAsync(1)
        // eslint-disable-next-line no-await-in-loop -- Replies schedule the next round asynchronously.
        await net.drain()
        expect(attempts()).toBe(before + 1)
      }
      a.sessions.delete(b.id)
      await vi.advanceTimersByTimeAsync(180_000)
      const checks = session.mock.calls.length
      await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
      expect(session).toHaveBeenCalledTimes(checks)
      net.hook(undefined)
      net.connect(a, b)
      net.sync()
      await net.drain()
      expect(ready(net)).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it("ignores a replaced socket's late reply and retries a refusal only after its deadline", async ({
    resources,
  }) => {
    vi.useFakeTimers()
    try {
      const net = network(resources)
      const [a, b] = net.nodes as [(typeof net.nodes)[number], (typeof net.nodes)[number]]
      let refuse = true
      net.hook((event) => {
        if (refuse && event.input.kind === "offer") throw new Error("Disconnected")
      })
      net.sync()
      await net.drain()
      const before = net.sent.length
      await vi.advanceTimersByTimeAsync(14_999)
      expect(net.sent).toHaveLength(before)
      refuse = false
      net.connect(a, b)
      net.sync()
      await net.drain()
      expect(ready(net)).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

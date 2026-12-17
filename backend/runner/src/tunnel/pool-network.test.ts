import { createECDH } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  linkTunnelInput,
  linkTunnelAnswer,
  type PoolView,
  type PoolDeviceInput,
  type LinkTunnelInput,
  type LinkTunnelAnswer,
} from "@novadeck/protocol"
import type { Session } from "@novadeck/wire/server"
import { vi } from "vitest"

import { linkCredential, mintCredential } from "../devices/credential.js"
import { Devices } from "../devices/devices.js"
import { keyId } from "../devices/key.js"
import type { Links, LinkSession } from "../links/links.js"
import { describe, expect, it } from "../test.js"
import { fakeClock } from "../testing/clock.js"
import type { Resources } from "../testing/resources.js"
import { WorkspaceStore } from "../workspaces/store.js"
import {
  dropHash,
  edgePool,
  PoolGraphError,
  proposalDigest,
  removePool,
  snapshotOf,
} from "./graph.js"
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
type JoinFixture = {
  multi?: boolean
  issuer?: 1 | 4
  born: number
  older?: number
  olderRevision?: 52 | 53
  revision?: 53 | 54 | 55
  insecure?: boolean
  pair?: boolean
  previousPeers?: 1 | 2
}
const network = (resources: Resources, ring = false, joiner?: JoinFixture) => {
  fakeClock(resources, ["setTimeout", "clearTimeout", "Date"])
  const directory = mkdtempSync(join(tmpdir(), "pool-network-"))
  resources.defer(() => rmSync(directory, { recursive: true, force: true }))
  const single = joiner && !joiner.multi
  const numbers = single ? [1] : ring ? [1, 2, 3, 4] : [1, 2, 3]
  const { slotKey } = newKeys()
  const keys = numbers.map(() => newKeys().hostKey)
  const edges: [number, number, string][] = single
    ? []
    : ring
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
  if (joiner) numbers.push(4)
  if (joiner?.previousPeers) numbers.push(5)
  if (joiner?.previousPeers === 2) numbers.push(6)
  const nodes = new Map<number, Node>()
  const node = (n: number) => nodes.get(n)!
  const calls: Call[] = []
  const dormant = new Set<number>()
  const oldPeers = new Set<number>()
  const sync: number[] = []
  const faults: {
    lose?: (call: Call) => boolean
    after?: (call: Call, reply: LinkTunnelAnswer) => void
    device?: (from: number, to: number, input: PoolDeviceInput) => void
  } = {}
  const close = (n: number) => {
    const held = nodes.get(n)
    if (!held) return
    nodes.delete(n)
    held.pool.close()
    held.store.close()
  }
  resources.defer(() => numbers.forEach(close))
  const connect = (a: number, b: number, edge: string, outbound?: string, secure = true) => {
    const store = node(a).store
    store.links.add({
      runnerId: id(b),
      name: "machine " + b,
      word: "machine" + b,
      createdAt: a,
      ...(secure && { securePair: true as const }),
      reach: outbound
        ? { dials: true, url: "https://linked.test", outbound }
        : { dials: false, keyId: edge, secretHash: new Uint8Array(32) },
    })
  }
  const boot = (n: number) => {
    const store = new WorkspaceStore(join(directory, n + ".sqlite"))
    const journal = new PoolJournal(store.queries)
    const here = id(n)
    if (!store.queries.get`SELECT 1 FROM settings WHERE key='identity.id'`) {
      void store.queries.run`INSERT INTO settings (key,value) VALUES ('identity.id',${here})`
      if (joiner && n >= 4) {
        const own = newKeys()
        store.tunnel.keys(own, joiner.born, here)
        const head = {
          slot: slotOf(slotKeyOf(own.slotKey).publicKey),
          born: joiner.born,
          founder: here,
        }
        const drops = [
          {
            member: poolNonce(),
            runnerId: id(9),
            slot: head.slot,
            hostKey: Buffer.from(hostKeyOf(newKeys().hostKey).publicKey).toString("base64url"),
          },
        ]
        journal.install(
          snapshotOf(
            {
              head,
              version: poolNonce(),
              members: [
                {
                  runnerId: here,
                  name: "machine 4",
                  member: poolNonce(),
                  revision: 52,
                  hostKey: Buffer.from(hostKeyOf(own.hostKey).publicKey).toString("base64url"),
                },
              ],
              edges: [],
              drops: drops.length,
              dropHash: dropHash(drops),
            },
            drops,
          ),
        )
      } else {
        store.tunnel.keys({ hostKey: keys[n - 1]!, slotKey }, 1, id(1))
        journal.install(base)
      }
    }
    const sessions = new Map<string, LinkSession>()
    const session = (runner: string) => {
      const to = numbers.find((i) => id(i) === runner)
      if (!to || !nodes.has(to) || !store.links.find(runner)) return undefined
      if (!sessions.has(runner))
        sessions.set(runner, {
          revision: oldPeers.has(to)
            ? 51
            : joiner
              ? to === joiner.older || n === joiner.older
                ? (joiner.olderRevision ?? 52)
                : (joiner.revision ?? 53)
              : 52,
          channel: { open: true },
          client: {
            link: {
              device: async (input: PoolDeviceInput) => {
                if (!faults.device) throw new Error("Unreachable device")
                faults.device(n, to, input)
                return node(to).pool.key(sender(n), input)
              },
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
      sharing: () => "ready",
      checkSharing: async () => {},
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
  const pair = (issuer: number, redeemer: number) => {
    const { id: edge, token } = mintCredential(linkCredential)
    const install = (from: number, to: number, outbound?: string) => {
      const records = node(from).store.links
      if (!records.find(id(to))) connect(from, to, edge, outbound)
      else
        records.reach(
          id(to),
          outbound
            ? { dials: true, url: "https://linked.test", outbound }
            : { dials: false, keyId: edge, secretHash: new Uint8Array(32) },
          true,
        )
    }
    install(issuer, redeemer)
    install(redeemer, issuer, token)
    return edge
  }
  numbers.forEach(boot)
  for (const [a, b, edge] of edges) {
    connect(a + 1, b + 1, edge)
    connect(b + 1, a + 1, edge)
  }
  if (joiner && joiner.pair !== false) {
    const { id: edge, token } = mintCredential(linkCredential)
    const issuer = joiner.issuer ?? 1
    const redeemer = issuer === 1 ? 4 : 1
    connect(issuer, redeemer, edge, undefined, !joiner.insecure)
    connect(redeemer, issuer, edge, token, !joiner.insecure)
    for (const n of numbers) node(n).changed()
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
    pair,
    dormant,
    faults,
    calls,
    pending,
    sync,
    oldPeers,
  }
}

const shareIssuerPool = (net: ReturnType<typeof network>) => {
  const { node, connect } = net
  const issuer = node(4),
    other = node(5)
  const single = issuer.journal.current()!
  const { slotKey } = issuer.store.tunnel.get()!
  const { hostKey } = other.store.tunnel.get()!
  other.store.tunnel.keys({ hostKey, slotKey }, 2, id(4))
  const edge = poolNonce()
  connect(4, 5, edge)
  connect(5, 4, edge)
  const line = snapshotOf(
    {
      ...single.roster,
      version: poolNonce(),
      members: [...single.roster.members, ...other.journal.current()!.roster.members],
      edges: [[0, 1, edge]],
    },
    single.drops,
  )
  for (const n of [4, 5]) {
    node(n).journal.install(line)
    node(n).changed()
  }
  return line
}

const phoneOn = ({ store, journal }: Node, runner: number) => {
  const publicKey = createECDH("prime256v1").generateKeys()
  const device = keyId(publicKey)
  const slot = journal.current()!.roster.head!.slot
  const origin = "https://" + slot + ".example"
  store.devices.add({
    id: device,
    name: "Phone",
    createdAt: 1,
    publicKey,
    origin,
    binding: { slot, epoch: store.tunnel.admitted(origin), pairedBy: id(runner) },
  })
  return device
}

const surrender = async (resources: Resources, fixture: JoinFixture) => {
  const net = network(resources, false, fixture)
  const { node, calls } = net
  const d = node(4)
  const a = node(1)
  if (fixture.previousPeers) {
    // A previous line 5—4—6. Leave its restriction and receipt exchange
    // outstanding when 4 becomes a singleton and joins 1.
    const single = d.journal.current()!
    const { slotKey } = d.store.tunnel.get()!
    const peers = fixture.previousPeers === 1 ? [5] : [5, 6]
    const edges: [number, number, string][] = peers.map((n, index) => {
      const other = node(n)
      const { hostKey } = other.store.tunnel.get()!
      other.store.tunnel.keys({ hostKey, slotKey }, fixture.born, id(4))
      const edge = poolNonce()
      net.connect(4, n, edge)
      net.connect(n, 4, edge)
      return [0, index + 1, edge]
    })
    const line = snapshotOf(
      {
        ...single.roster,
        version: poolNonce(),
        members: [
          ...single.roster.members,
          ...peers.flatMap((n) => node(n).journal.current()!.roster.members),
        ],
        edges,
      },
      single.drops,
    )
    for (const n of [4, ...peers]) {
      node(n).journal.install(line)
      node(n).changed()
    }
    await tick()
    net.faults.lose = ({ from, to, input }) =>
      (from >= 5 || to >= 5) && (input.kind === "receipt" || input.kind === "release")
    for (const n of peers) {
      const removed = d.pool.legacyRemove(owner(53), id(n))
      // eslint-disable-next-line no-await-in-loop -- Each removal starts from the previous committed roster.
      await tick(1_000)
      // eslint-disable-next-line no-await-in-loop -- Complete the decision before the next removal.
      await removed
    }
    expect(d.journal.current()!.roster.members).toHaveLength(1)
    expect(net.pending(4).length).toBeGreaterThanOrEqual(peers.length)
  }
  const old = d.journal.current()!
  const losing = phoneOn(d, 4)
  const retained = phoneOn(a, 1)
  const ended = vi.fn<Parameters<Devices["onEnded"]>[0]>()
  d.devices.onEnded(ended)
  const local = owner(53)
  const remote = owner(53)
  // Wire keeps both authenticated sessions alive until close. Pool only holds
  // weak references, and a machine link reconnect is independent of either UI.
  resources.defer(() => d.pool.endSession(local, "closed"))
  resources.defer(() => a.pool.endSession(remote, "closed"))
  const caller = d.pool.session(local)
  const approver = a.pool.session(remote)
  await tick()
  const joining = d.pool.joining()
  expect(() => joining.joinPlan(caller, id(1))).toThrow()
  await tick()
  const plan = joining.joinPlan(caller, id(1))
  expect(plan).toMatchObject({ slot: net.base.roster.head!.slot, phones: 1 })
  expect(
    calls.some(({ from, input }) => from === 4 && input.kind === "joinRequest" && input.surrender),
  ).toBe(true)
  await joining.joinPool(caller, plan.tx)
  await tick()
  const request = a.pool.admissions.admissions(approver).find((row) => row.tx === plan.tx)!
  expect(request).toBeDefined()
  const before = calls.filter(
    ({ from, to }) => (from === 4 && to === 1) || (to === 4 && from === 1),
  )
  expect(
    before.some(({ input }) =>
      ["offer", "drop", "surrender", "prepare", "state"].includes(input.kind),
    ),
  ).toBe(false)
  const approve = async () => {
    await a.pool.joining().approve(approver, { tx: plan.tx, digest: request.digest, allow: true })
    await tick(1_000)
  }
  return { ...net, local, remote, old, losing, retained, ended, approve, tx: plan.tx }
}

describe("configured singleton surrender", () => {
  for (const fixture of [
    { born: 0 },
    { born: 2 },
    { born: 0, multi: true, issuer: 4 as const },
    { born: 2, multi: true, issuer: 1 as const },
  ]) {
    it(`keeps the approved destination and signs out only the losing phones ${JSON.stringify(fixture)}`, async ({
      resources,
    }) => {
      const { node, calls, base, old, losing, retained, ended, approve, tx } = await surrender(
        resources,
        fixture,
      )
      await approve()
      const packets = calls.filter(({ input }) => "tx" in input && input.tx === tx)
      const ask = packets.findIndex(({ input }) => input.kind === "surrender")
      const offer = packets.findIndex(
        ({ from, input }) => from === 4 && input.kind === "offer" && input.surrender,
      )
      const drop = packets.findIndex(({ from, input }) => from === 4 && input.kind === "drop")
      const vote = packets.findIndex(({ input }) => input.kind === "prepare" && input.surrender)
      expect(ask).toBeGreaterThanOrEqual(0)
      expect(offer).toBeGreaterThan(ask)
      expect(drop).toBeGreaterThan(offer)
      expect(vote).toBeGreaterThan(drop)
      const current = node(1).journal.current()!
      expect(current.roster.head).toEqual(base.roster.head)
      expect(current.roster.members.slice(0, -1)).toEqual(base.roster.members)
      const joined = current.roster.members.at(-1)!
      expect(joined).toMatchObject({ runnerId: id(4), revision: 53 })
      expect(joined.member).not.toEqual(old.roster.members[0]!.member)
      expect(joined.hostKey).not.toEqual(old.roster.members[0]!.hostKey)
      expect(current.drops).toEqual([])
      for (const n of fixture.multi ? [2, 3, 4] : [4])
        expect(node(n).journal.current()).toEqual(current)
      expect(node(1).store.devices.find(retained)?.revokedAt).toBeNull()
      expect(node(4).store.devices.find(losing)).toMatchObject({
        localOnly: true,
        revokedAt: expect.any(Number),
      })
      expect(ended.mock.calls).toEqual([[losing, "moved"]])
      expect(
        node(4)
          .devices.pendingKeys()
          .some((row) => row.input.device.id === losing),
      ).toBe(false)
    })
  }
  it("retries the frozen request after a missing exclusion and does not probe early", async ({
    resources,
  }) => {
    const { node, calls, tx, approve, faults, old } = await surrender(resources, { born: 2 })
    faults.lose = ({ from, input }) => from === 4 && input.kind === "drop"
    await approve()
    expect(node(4).journal.current()).toEqual(old)
    expect(calls.some(({ input }) => input.kind === "prepare")).toBe(false)
    delete faults.lose
    await tick(31_000)
    const requests = calls.filter(({ input }) => input.kind === "surrender" && input.tx === tx)
    expect(requests.length).toBeGreaterThan(1)
    for (const request of requests) expect(request).toEqual(requests[0])
    expect(node(1).journal.current()!.roster.members).toHaveLength(2)
    expect(node(4).journal.current()).toEqual(node(1).journal.current())
  })

  it("keeps both confirmations when transport loses a surrender request and its retry reply", async ({
    resources,
  }) => {
    const { node, calls, tx, approve, faults } = await surrender(resources, { born: 2 })
    let lost = false
    faults.lose = ({ input }) => {
      if (!lost && input.kind === "surrender") {
        lost = true
        return true
      }
      return false
    }
    faults.after = ({ input }) => {
      if (input.kind === "surrender") throw new Error("Lost reply")
    }
    await approve()
    await tick(31_000)
    const requests = calls.filter(({ input }) => input.kind === "surrender" && input.tx === tx)
    expect(requests).toHaveLength(2)
    expect(requests[1]).toEqual(requests[0])
    expect(node(1).journal.current()!.roster.members).toHaveLength(2)
    expect(node(4).journal.current()).toEqual(node(1).journal.current())
  })

  it("delivers a queued real revoke on the retained old edge after switching slots and restarting", async ({
    resources,
  }) => {
    const { node, approve, faults, old, base, losing, restart, pending } = await surrender(
      resources,
      { born: 2, previousPeers: 1 },
    )
    const d = node(4)
    const slot = old.roster.head!.slot
    const key = createECDH("prime256v1").generateKeys()
    const revoke = {
      device: { id: keyId(key), name: "Already revoked" },
      revoke: true as const,
      key: {
        kind: "revoke" as const,
        slot,
        epoch: d.store.tunnel.get()!.epoch!,
        origin: "https://" + slot + ".example",
        publicKey: key.toString("base64url"),
        pairedBy: id(4),
      },
    }
    d.journal.atomic(() => d.devices.applyRevokes([revoke], [id(5)]))
    const queued = () =>
      node(4)
        .devices.pendingKeys(id(5))
        .map((row) => row.input)
    expect(queued()).toEqual([revoke])
    await approve()
    expect(node(4).journal.current()!.roster.head).toEqual(base.roster.head)
    expect(queued()).toEqual([revoke])
    expect(node(5).store.devices.find(revoke.device.id)).toBeUndefined()
    restart(4)
    expect(queued()).toEqual([revoke])
    const delivered: PoolDeviceInput[] = []
    faults.device = (from, to, input) => {
      if (from === 4 && to === 5) delivered.push(input)
    }
    delete faults.lose
    node(4).reconnect()
    await tick(32_000)
    expect(delivered).toEqual([{ ...revoke, device: { id: revoke.device.id, name: "Phone" } }])
    expect(node(5).store.devices.find(revoke.device.id)?.revokedAt).toEqual(expect.any(Number))
    expect(node(5).store.devices.find(losing)).toBeUndefined()
    expect(node(1).store.devices.find(revoke.device.id)).toBeUndefined()
    expect(queued()).toEqual([])
    expect(pending(4)).toEqual([])
  })

  it("relays a late revoke once across a retained old line after surrender, without its label", async ({
    resources,
  }) => {
    const { node, approve, faults, old, base, losing, restart } = await surrender(resources, {
      born: 2,
      previousPeers: 2,
    })
    await approve()
    expect(node(4).journal.current()!.roster.head).toEqual(base.roster.head)
    const slot = old.roster.head!.slot
    const key = createECDH("prime256v1").generateKeys()
    const revoke = {
      device: { id: keyId(key), name: "Private phone name" },
      revoke: true as const,
      key: {
        kind: "revoke" as const,
        slot,
        epoch: poolNonce(),
        origin: "https://" + slot + ".example",
        publicKey: key.toString("base64url"),
        pairedBy: id(5),
      },
    }
    const receive = () => node(4).pool.key(sender(5), revoke)
    expect(receive().keyResult).toBe("revoked")
    expect(receive().keyResult).toBe("revoked")
    const queued = () =>
      node(4)
        .devices.pendingKeys()
        .filter((item) => item.input.device.id === revoke.device.id)
    const expected = { ...revoke, device: { ...revoke.device, name: "Phone" } }
    expect(queued()).toEqual([{ peer: id(6), input: expected }])
    restart(4)
    expect(queued()).toEqual([{ peer: id(6), input: expected }])
    const delivered: PoolDeviceInput[] = []
    faults.device = (from, to, input) => {
      if (from === 4 && to === 6) delivered.push(input)
    }
    node(4).reconnect()
    await tick(3_000)
    expect(delivered).toEqual([expected])
    expect(node(6).store.devices.find(revoke.device.id)?.revokedAt).toEqual(expect.any(Number))
    expect(node(6).store.devices.find(losing)).toBeUndefined()
    expect(node(1).store.devices.find(revoke.device.id)).toBeUndefined()
    expect(queued()).toEqual([])
    expect(receive().keyResult).toBe("revoked")
    await tick(3_000)
    expect(queued()).toEqual([])
    expect(delivered).toEqual([expected])
  })

  it("aborts after consent without moving phones or changing the losing slot", async ({
    resources,
  }) => {
    const { node, tx, approve, faults, old, losing, ended, base } = await surrender(resources, {
      born: 2,
    })
    // Drop vote collection after the probe. D has already released its frozen input.
    let probes = 0
    faults.lose = ({ to, input }) => to === 4 && input.kind === "prepare" && ++probes > 1
    await approve()
    expect(probes).toBeGreaterThan(1)
    expect(node(1).journal.work(tx)).toMatchObject({ revision: 53, phase: "prepared" })
    await tick(65_000)
    expect(node(1).pool.views.read(owner(53)).lastChange).toMatchObject({ tx, outcome: "aborted" })
    expect(node(4).journal.rejected(tx)).toMatchObject({ revision: 53 })
    expect(node(1).journal.current()).toEqual(base)
    expect(node(4).journal.current()).toEqual(old)
    expect(node(4).store.devices.find(losing)?.revokedAt).toBeNull()
    expect(ended).not.toHaveBeenCalled()
  })

  it("aborts if the authenticated path changes while D returns its durable vote", async ({
    resources,
  }) => {
    const { node, tx, approve, faults, old, losing, ended, base } = await surrender(resources, {
      born: 0,
    })
    let replaced = false
    faults.after = ({ to, input }, reply) => {
      if (!replaced && to === 4 && input.kind === "prepare" && reply.result === "prepared") {
        replaced = true
        node(1).reconnect()
      }
    }
    await approve()
    expect(replaced).toBe(true)
    await tick(32_000)
    for (const n of [1, 4]) {
      expect(node(n).pool.views.read(owner(53)).lastChange).toMatchObject({
        tx,
        outcome: "aborted",
      })
      expect(node(n).journal.current()).toEqual(n === 4 ? old : base)
    }
    expect(node(4).store.devices.find(losing)?.revokedAt).toBeNull()
    expect(ended).not.toHaveBeenCalled()
  })

  it("recovers the exact durable commit with D still prepared and adoption disabled", async ({
    resources,
  }) => {
    const { node, tx, approve, faults, old, losing, dormant, restart } = await surrender(
      resources,
      { born: 0 },
    )
    faults.lose = ({ input }) => input.kind === "commit" || input.kind === "status"
    await approve()
    await tick(16_000)
    const committed = node(1).journal.work(tx)!
    expect(committed).toMatchObject({ revision: 53, phase: "committed" })
    const prepared = { revision: 53, phase: "prepared", digest: committed.digest }
    expect(node(4).journal.work(tx)).toMatchObject(prepared)
    expect(node(4).journal.current()).toEqual(old)
    for (const n of [1, 4]) {
      dormant.add(n)
      restart(n)
    }
    await tick(20_000)
    expect(node(4).journal.work(tx)).toMatchObject(prepared)
    expect(node(4).store.devices.find(losing)?.revokedAt).toBeNull()
    expect(node(4).fence).toHaveBeenCalled()
    const ended = vi.fn<Parameters<Devices["onEnded"]>[0]>()
    node(4).devices.onEnded(ended)
    delete faults.lose
    node(1).reconnect()
    node(4).reconnect()
    await tick(32_000)
    expect(node(4).journal.current()).toEqual(node(1).journal.current())
    expect(node(4).journal.current()!.roster.members).toHaveLength(2)
    expect(ended.mock.calls).toEqual([[losing, "moved"]])
    restart(4)
    await tick()
    expect(node(4).store.devices.find(losing)).toMatchObject({
      localOnly: true,
      revokedAt: expect.any(Number),
    })
    expect(node(4).journal.current()).toEqual(node(1).journal.current())
    expect(() => node(4).pool.joining()).toThrow()
  })

  it("blocks a 52 bridge even when its stored capability is 53", async ({ resources }) => {
    const { node, calls, base } = network(resources, false, { born: 2, multi: true, older: 2 })
    await tick()
    const sponsor = node(1)
    void sponsor.store.queries.run`UPDATE tunnel_members SET revision=53`
    const joining = node(4).pool
    const session = owner(53)
    const caller = joining.session(session)
    expect(() => joining.joining().joinPlan(caller, id(1))).toThrow()
    await tick()
    expect(calls.some(({ input }) => input.kind === "joinRequest" && input.surrender)).toBe(true)
    expect(calls.some(({ input, to }) => to === 2 && "surrender" in input && input.surrender)).toBe(
      false,
    )
    expect(calls.some(({ input }) => input.kind === "preview" || input.kind === "prepare")).toBe(
      false,
    )
    expect(sponsor.journal.current()).toEqual(base)
  })

  it("preserves both sides' decisions when the sponsor reconnects during review", async ({
    resources,
  }) => {
    const { node, approve, tx, base } = await surrender(resources, { born: 2, multi: true })
    const a = node(1)
    a.reconnect()
    a.pool.admissions.reconcile()
    expect(a.pool.views.read(owner(53)).admissions).toMatchObject([{ tx, phase: "review" }])
    await approve()
    // Allow two 15-second exchange/vote retries after credentials reconnect.
    await tick(31_000)
    expect(node(4).journal.current()?.roster.head).toEqual(base.roster.head)
    expect(node(4).pool.views.read(owner(53)).recent).toContainEqual(
      expect.objectContaining({ tx, outcome: "committed" }),
    )
  })

  it("withdraws consent when the joining owner's handshake is replaced during review", async ({
    resources,
  }) => {
    const { node, approve, local, tx, old, calls } = await surrender(resources, {
      born: 2,
      multi: true,
    })
    const d = node(4)
    d.pool.endSession(local, "replaced")
    await approve()
    expect(d.pool.views.read(owner(53)).requests).toMatchObject([{ tx, phase: "withdrawn" }])
    expect(
      calls.some(({ from, input }) => from === 4 && input.kind === "offer" && input.tx === tx),
    ).toBe(false)
    expect(d.journal.current()).toEqual(old)
  })

  it("recovers the rejection floor after the joining machine loses the probe on restart", async ({
    resources,
  }) => {
    const { node, approve, tx, restart, faults, calls } = await surrender(resources, { born: 2 })
    let probes = 0
    faults.lose = ({ to, input }) => to === 4 && input.kind === "prepare" && ++probes > 1
    await approve()
    expect(node(1).journal.work(tx)).toMatchObject({ revision: 53, phase: "prepared" })
    restart(4)
    await tick(65_000)
    expect(
      calls.some(({ to, input }) => to === 4 && input.kind === "abort" && input.route?.surrender),
    ).toBe(true)
    expect(node(4).journal.rejected(tx)).toMatchObject({ revision: 53 })
  })

  it("refuses a local probe and a queued forward when a 53 child withdraws its announcement", async ({
    resources,
  }) => {
    const { node, calls, approve, faults, tx } = await surrender(resources, {
      born: 2,
      multi: true,
    })
    // Capture the sponsor's real probe before the bridge can vote.
    faults.lose = ({ to, input }) => to === 2 && input.kind === "prepare"
    await approve()
    const bridge = node(2).pool
    const probe = calls.find(
      ({ to, input }) => to === 2 && input.kind === "prepare" && input.to === id(2),
    )!.input
    if (probe.kind !== "prepare") throw new Error("Missing probe")
    expect(probe.surrender).toBe(true)
    const source = sender(1)
    expect(await bridge.receive(source, probe)).toMatchObject({ result: "pending", tx })
    const offered = calls.findLast(
      ({ to, from, input }) => to === 2 && from === 3 && input.kind === "offer" && input.surrender,
    )?.input
    if (offered?.kind !== "offer") throw new Error("Missing child offer")
    const { surrender: _flag, ...plain } = offered
    expect(await bridge.receive(sender(3), plain)).toMatchObject({ result: "kept" })
    // Both checks matter: the first must fail before recording a new probe,
    // the second must still fail after an earlier probe was accepted.
    await expect(bridge.receive(source, probe)).rejects.toMatchObject({ code: "CONFLICT" })
    expect(await bridge["route"](id(3), { ...probe, to: id(3) }, id(1))).toEqual({
      result: "outdated",
    })
    expect(calls.some(({ to, input }) => to === 3 && input.kind === "prepare")).toBe(false)
    expect(node(2).journal.work(tx)).toBeUndefined()
  })

  it("stops at a 52 member behind an announcing neighbor before voting", async ({ resources }) => {
    const { node, calls, tx, approve, old, base, ended } = await surrender(resources, {
      born: 2,
      multi: true,
      older: 3,
    })
    await approve()
    expect(calls.some(({ to, input }) => to === 3 && "surrender" in input && input.surrender)).toBe(
      false,
    )
    expect(calls.some(({ input }) => input.kind === "snapshot" && input.tx === tx)).toBe(false)
    for (const n of [1, 2, 3, 4]) {
      expect(node(n).journal.work(tx)).toBeUndefined()
      expect(node(n).journal.current()).toEqual(n === 4 ? old : base)
    }
    expect(ended).not.toHaveBeenCalled()
  })

  it("will not release the losing input for an old frontend or a changed phone set", async ({
    resources,
  }) => {
    const { node, calls, tx, old, ended, remote } = await surrender(resources, { born: 2 })
    const d = node(4)
    const caller = d.pool.session(owner())
    expect(() => d.pool.joining().joinPlan(caller, id(1))).toThrow()
    await expect(d.pool.joining().joinPool(caller, tx)).rejects.toThrow()
    phoneOn(d, 4)
    const a = node(1)
    const approver = a.pool.session(remote)
    const request = a.pool.admissions.admissions(approver)[0]!
    await a.pool.joining().approve(approver, { tx, digest: request.digest, allow: true })
    await tick(32_000)
    expect(calls.some(({ input }) => input.kind === "offer" || input.kind === "prepare")).toBe(
      false,
    )
    expect(d.journal.current()).toEqual(old)
    expect(ended).not.toHaveBeenCalled()
  })
})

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
      "Run Forget paired devices again to finish leaving the old pool.",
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
  it("rejects a queued start after shutdown without opening the journal", async ({ resources }) => {
    const { node, base, close } = network(resources)
    const { pool } = node(1)
    const plan = removePool({ base, coordinator: id(1), target: id(3), version: poolNonce() })
    close(1)
    await expect(pool["start"](poolNonce(), plan)).rejects.toMatchObject({ code: "CONFLICT" })
  })

  it("stops before acting on late edge offers after shutdown", async ({ resources }) => {
    const { node, base, close } = network(resources)
    const { pool } = node(1)
    const plan = edgePool({
      base,
      coordinator: id(1),
      edge: { a: id(1), b: id(3), edge: poolNonce() },
      version: poolNonce(),
    })
    // An outdated voter would normally trigger a link refusal. The closed
    // coordinator must cancel instead of interpreting any of the offers.
    const offer = vi.fn<Pool["route"]>(async () => ({ result: "outdated" }))
    pool["route"] = offer
    const change = pool["start"](poolNonce(), plan)
    expect(offer).toHaveBeenCalledTimes(2)
    close(1)
    await expect(change).rejects.toMatchObject({ code: "CONFLICT" })
  })

  it("stops after staging before opening the vote transaction", async ({ resources }) => {
    const { node, close } = network(resources)
    const { pool } = node(1)
    const staging = pool["staging"]
    const stage = staging.stage.bind(staging)
    let staged = false
    staging.stage = async (tx, plan) => {
      await stage(tx, plan)
      staged = true
      close(1)
    }
    await expect(pool.legacyRemove(owner(), id(3))).rejects.toMatchObject({ code: "CONFLICT" })
    expect(staged).toBe(true)
  })

  it("stops a waiting removal before its coordinator's journal closes", async ({ resources }) => {
    const { node, faults, close } = network(resources)
    let probes = 0
    faults.lose = ({ to, input }) =>
      to === 3 && input.kind === "prepare" && input.coordinator === id(1) && ++probes > 1
    const coordinator = node(1)
    const removal = coordinator.pool.legacyRemove(owner(), id(3))
    await tick(1_000)
    const held = node(2).journal.locked()!
    expect(held.coordinator).toBe(id(1))
    expect(coordinator.journal.locked()?.tx).toBe(held.tx)

    // close() releases the waiter before its continuation runs. The store
    // can close in that same turn, while the other voter keeps its lock.
    close(1)
    // The failed start also retires its preview. Cleanup must stay safe even
    // if the bounded retired cache no longer remembers this transaction.
    expect(coordinator.pool.removals["retired"].delete(held.tx)).toBe(true)
    const work = vi.spyOn(coordinator.journal, "work")
    resources.defer(() => work.mockRestore())
    await expect(removal).rejects.toMatchObject({ code: "CONFLICT" })
    expect(work).not.toHaveBeenCalled()
    expect(node(2).journal.locked()?.tx).toBe(held.tx)
  })
  it("keeps a durable vote through 130 lock collisions and accepts the next valid proposal", async ({
    resources,
  }) => {
    const { node, base, faults } = network(resources)
    let probes = 0
    faults.lose = ({ to, input }) =>
      to === 3 && input.kind === "prepare" && input.coordinator === id(1) && ++probes > 1
    const winner = node(1)
      .pool.legacyRemove(owner(), id(3))
      .catch((error: unknown) => error)
    await tick(1_000)
    const voter = node(2)
    const held = voter.journal.locked()!
    const coordinator = id(3)
    const plan = removePool({ base, coordinator, target: id(1), version: poolNonce() })
    const contender = (i: number) => {
      const bytes = Buffer.alloc(16, 255)
      bytes.writeUInt32BE(i, 12)
      const tx = bytes.toString("base64url")
      return {
        kind: "prepare" as const,
        tx,
        coordinator,
        to: id(2),
        proposal: plan.proposal,
        digest: proposalDigest(tx, coordinator, plan.proposal),
      }
    }
    // Stay below the 128 live-probe limit and commit the fixture snapshots
    // together. Each contender still has to get its own lock conflict.
    const collide = async (offset: number) => {
      const inputs = Array.from({ length: 65 }, (_, i) => contender(offset + i))
      const send = () => Promise.all(inputs.map((input) => voter.pool.receive(sender(3), input)))
      for (const answer of await send()) expect(answer.result).toBe("pending")
      voter.journal.atomic(() => {
        for (const { tx } of inputs)
          for (const snapshot of [...plan.before, ...plan.after]) voter.journal.stage(tx, snapshot)
      })
      for (const answer of await send())
        expect(answer).toMatchObject({ result: "conflict", held: { tx: held.tx } })
    }
    await collide(0)
    await collide(65)
    expect(voter.journal.locked()?.tx).toBe(held.tx)
    delete faults.lose
    await tick(74_999)
    expect(await winner).toBeUndefined()
    expect(voter.journal.locked()).toBeUndefined()
    // All contenders arrived at the same instant. Batch just their synchronous
    // expiry callbacks, leaving both successful changes independently durable.
    expect(
      voter.store.queries.all`SELECT DISTINCT tx FROM tunnel_snapshots WHERE tx!=${held.tx}`,
    ).toHaveLength(130)
    voter.journal.atomic(() => {
      vi.advanceTimersByTime(1)
    })
    expect(voter.store.queries.all`SELECT tx FROM tunnel_snapshots WHERE tx!=${held.tx}`).toEqual(
      [],
    )
    await Promise.all([node(1).pool.legacyRemove(owner(), id(2)), tick(30_000)])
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

describe("automatic admission over a verified machine link", () => {
  it("wakes the same redeemer promptly when the issuer turns Machines on after repeated refusals", async ({
    resources,
  }) => {
    const { node, calls, base } = network(resources, false, { born: 2, revision: 55 })
    const issuer = node(1).pool["options"]
    const enabled = vi.spyOn(issuer, "enabled").mockReturnValue(false)
    resources.defer(() => enabled.mockRestore())
    const session = issuer.links.poolSession(id(4))
    const intents = () => calls.filter(({ input }) => input.kind === "linkIntent")
    const retries = () => calls.filter(({ input }) => input.kind === "linkRetry")
    // Refusals at 0, 15, 45 and 105 seconds. The next retry is at 225.
    await tick(110_000)
    expect(intents()).toHaveLength(4)
    expect(retries()).toEqual([])
    expect(node(4).pool["status"](id(1))).toMatchObject({ pool: "pending", machinesOff: true })
    expect(node(1).journal.current()).toEqual(base)

    enabled.mockReturnValue(true)
    node(1).changed()
    await tick(1_000)
    const intent = intents()[0]!.input
    if (intent.kind !== "linkIntent") throw new Error("Missing link intent")
    expect(retries()).toMatchObject([{ from: 1, to: 4, input: { edge: intent.edge } }])
    expect(intents()).toHaveLength(5)
    expect(issuer.links.poolSession(id(4))).toBe(session)
    const current = node(1).journal.current()!
    expect(current.roster.members.map((member) => member.runnerId)).toEqual([id(1), id(4)])
    expect(node(4).journal.current()).toEqual(current)
  })

  for (const change of ["connection", "credential"]) {
    it(`does not carry a Machines-off retry over a changed ${change}`, async ({ resources }) => {
      const { node, calls, pair } = network(resources, false, { born: 2, revision: 55 })
      const enabled = vi.spyOn(node(1).pool["options"], "enabled").mockReturnValue(false)
      resources.defer(() => enabled.mockRestore())
      await tick(1_000)
      expect(node(4).pool["status"](id(1)).machinesOff).toBe(true)
      if (change === "connection") node(1).reconnect()
      else pair(1, 4)
      enabled.mockReturnValue(true)
      node(1).changed()
      await tick(1_000)
      expect(calls.some(({ input }) => input.kind === "linkRetry")).toBe(false)
    })
  }

  it("keeps a revision 54 redeemer on 15-second pending retries while Machines is off", async ({
    resources,
  }) => {
    const { node, faults } = network(resources, false, { born: 2, revision: 54 })
    const enabled = vi.spyOn(node(1).pool["options"], "enabled").mockReturnValue(false)
    resources.defer(() => enabled.mockRestore())
    const answers: string[] = []
    faults.after = ({ input }, reply) => {
      if (input.kind === "linkIntent") answers.push(reply.result)
    }
    await tick(1_000)
    expect(answers).toEqual(["pending"])
    await tick(30_000)
    expect(answers).toEqual(["pending", "pending", "pending"])
    enabled.mockReturnValue(true)
    node(1).changed()
    await tick(13_000)
    expect(answers).toHaveLength(3)
    await tick(2_000)
    expect(answers.at(-1)).toBe("ready")
    expect(node(1).journal.current()!.roster.members).toHaveLength(2)
    expect(node(4).journal.current()).toEqual(node(1).journal.current())
  })

  for (const fixture of [
    { issuer: 1 as const },
    { issuer: 4 as const },
    { issuer: 1 as const, multi: true },
    { issuer: 4 as const, multi: true },
  ]) {
    it(`admits a zero-phone singleton in the original invite direction ${JSON.stringify(fixture)}`, async ({
      resources,
    }) => {
      const { node, calls, base } = network(resources, false, { ...fixture, born: 2, revision: 54 })
      const before = new Map([1, 4].map((n) => [n, node(n).journal.current()!]))
      const destination = fixture.multi || fixture.issuer === 1 ? 1 : 4
      const joining = destination === 1 ? 4 : 1
      for (const n of fixture.multi ? [1, 2, 3, 4] : [1, 4]) node(n).changed()
      await tick(32_000)
      const current = node(destination).journal.current()!
      expect(current.roster.head).toEqual(before.get(destination)!.roster.head)
      expect(current.roster.members.map((member) => member.runnerId)).toEqual(
        fixture.multi ? [id(1), id(2), id(3), id(4)] : [id(1), id(4)],
      )
      expect(current.drops).toEqual(before.get(destination)!.drops)
      const admitted = current.roster.members.find((member) => member.runnerId === id(joining))!
      const previous = before
        .get(joining)!
        .roster.members.find((member) => member.runnerId === id(joining))!
      expect(admitted.member).not.toBe(previous.member)
      expect(admitted.hostKey).not.toBe(previous.hostKey)
      for (const n of fixture.multi ? [1, 2, 3, 4] : [1, 4]) {
        expect(node(n).journal.current()).toEqual(current)
        expect(node(n).pool.views.read(owner(54)).confirmations ?? []).toEqual([])
      }
      expect(calls.some(({ input }) => input.kind === "linkIntent")).toBe(true)
      if (fixture.multi) {
        expect(current.roster.head).toEqual(base.roster.head)
        expect(
          node(1)
            .pool.views.read(owner(54))
            .members.find((member) => member.runner.id === id(3)),
        ).toMatchObject({ direct: false, through: id(2) })
        expect(
          node(1)
            .pool.views.read(owner(53))
            .members.every((member) => !Object.hasOwn(member, "through")),
        ).toBe(true)
      }
    })
  }

  for (const endpoint of [1, 4]) {
    it(`waits for the losing phones and accepts confirmation from endpoint ${endpoint}`, async ({
      resources,
    }) => {
      const { node, calls, base } = network(resources, false, { born: 2, revision: 54 })
      const losing = phoneOn(node(4), 4)
      const retained = phoneOn(node(1), 1)
      const old = node(4).journal.current()!
      const ended = vi.fn<Parameters<Devices["onEnded"]>[0]>()
      node(4).devices.onEnded(ended)
      await tick(1_000)
      const local = node(4).pool.views.read(owner(54)).confirmations
      const remote = node(1).pool.views.read(owner(54)).confirmations
      expect(local).toEqual([{ peer: id(1), joining: id(4), tx: expect.any(String), phones: 1 }])
      expect(remote).toEqual([{ peer: id(4), joining: id(4), tx: local![0]!.tx, phones: 1 }])
      expect(node(1).pool.views.read(owner(53))).not.toHaveProperty("confirmations")
      expect(node(4).pool.views.read(owner(53))).not.toHaveProperty("confirmations")
      expect(node(4).journal.current()).toEqual(old)
      expect(node(1).journal.current()).toEqual(base)
      expect(node(4).store.devices.find(losing)?.revokedAt).toBeNull()
      expect(ended).not.toHaveBeenCalled()
      const crossEdge = calls.filter(
        ({ from, to }) => (from === 1 && to === 4) || (from === 4 && to === 1),
      )
      expect(
        crossEdge.some(({ input }) =>
          ["offer", "drop", "surrender", "snapshot", "prepare", "state"].includes(input.kind),
        ),
      ).toBe(false)
      const selected = node(endpoint).pool
      const frontend = owner(54)
      resources.defer(() => selected.endSession(frontend, "closed"))
      const session = selected.session(frontend)
      const plan = selected.joining().linkPlan(session, id(endpoint === 1 ? 4 : 1))
      expect(plan.phones).toBe(1)
      expect(plan.request.joining.id).toBe(id(4))
      expect(plan.request.tx).toBe(local![0]!.tx)
      await selected.joining().confirmLink(session, plan.request.tx, plan.request.digest)
      await tick(32_000)
      expect(node(4).journal.current()).toEqual(node(1).journal.current())
      expect(node(1).journal.current()!.roster.head).toEqual(base.roster.head)
      expect(node(4).store.devices.find(losing)).toMatchObject({
        localOnly: true,
        revokedAt: expect.any(Number),
      })
      expect(node(1).store.devices.find(retained)?.revokedAt).toBeNull()
      expect(ended.mock.calls).toEqual([[losing, "moved"]])
    })
  }

  it("rejects a forged confirmation digest without consuming the reviewed plan", async ({
    resources,
  }) => {
    const { node } = network(resources, false, { born: 2, revision: 54 })
    const losing = phoneOn(node(4), 4)
    const old = node(4).journal.current()!
    await tick(1_000)
    const pool = node(1).pool
    const frontend = owner(54)
    resources.defer(() => pool.endSession(frontend, "closed"))
    const session = pool.session(frontend)
    const plan = pool.joining().linkPlan(session, id(4))
    await expect(
      pool
        .joining()
        .confirmLink(session, plan.request.tx, Buffer.alloc(32, 255).toString("base64url")),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    await tick(1_000)
    expect(node(4).journal.current()).toEqual(old)
    expect(node(4).store.devices.find(losing)?.revokedAt).toBeNull()
    await pool.joining().confirmLink(session, plan.request.tx, plan.request.digest)
    await tick(32_000)
    expect(node(4).journal.current()).toEqual(node(1).journal.current())
    expect(node(4).store.devices.find(losing)?.revokedAt).toEqual(expect.any(Number))
  })

  it("invalidates an affected-phone change and requires a fresh confirmation", async ({
    resources,
  }) => {
    const { node } = network(resources, false, { born: 2, revision: 54 })
    const first = phoneOn(node(4), 4)
    const old = node(4).journal.current()!
    await tick(1_000)
    const pool = node(4).pool
    const frontend = owner(54)
    resources.defer(() => pool.endSession(frontend, "closed"))
    const session = pool.session(frontend)
    const plan = pool.joining().linkPlan(session, id(1))
    const second = phoneOn(node(4), 4)
    await expect(
      pool.joining().confirmLink(session, plan.request.tx, plan.request.digest),
    ).rejects.toMatchObject({ code: "CONFLICT" })
    node(4).changed()
    node(1).changed()
    await tick(32_000)
    expect(node(4).journal.current()).toEqual(old)
    for (const device of [first, second])
      expect(node(4).store.devices.find(device)?.revokedAt).toBeNull()
    const fresh = pool.joining().linkPlan(session, id(1))
    expect(fresh.request.tx).not.toBe(plan.request.tx)
    expect(fresh.phones).toBe(2)
    await pool.joining().confirmLink(session, fresh.request.tx, fresh.request.digest)
    await tick(32_000)
    expect(node(4).journal.current()).toEqual(node(1).journal.current())
    for (const device of [first, second])
      expect(node(4).store.devices.find(device)?.revokedAt).toEqual(expect.any(Number))
  })

  it("recovers a committed automatic admission after the prepared peer and coordinator restart", async ({
    resources,
  }) => {
    const { node, faults, calls, restart } = network(resources, false, { born: 2, revision: 54 })
    const old = node(4).journal.current()!
    faults.lose = ({ input }) => input.kind === "commit" || input.kind === "status"
    await tick(16_000)
    const probe = calls.find(({ input }) => input.kind === "prepare")?.input
    if (!probe || probe.kind !== "prepare") throw new Error("Missing automatic admission probe")
    const work = node(1).journal.work(probe.tx)!
    expect(work).toMatchObject({ phase: "committed" })
    expect(node(4).journal.work(probe.tx)).toMatchObject({ phase: "prepared", digest: work.digest })
    expect(node(4).journal.current()).toEqual(old)
    restart(1)
    restart(4)
    delete faults.lose
    node(1).reconnect()
    node(4).reconnect()
    await tick(65_000)
    expect(node(4).journal.current()).toEqual(node(1).journal.current())
    expect(node(4).journal.current()!.roster.members).toHaveLength(2)
    for (const n of [1, 4])
      expect(node(n).journal.work(work.tx)).toMatchObject({
        phase: "committed",
        digest: work.digest,
      })
  })

  for (const lost of ["request", "reply"])
    it(`retries only the reviewed phone sign-outs after a lost ${lost}`, async ({ resources }) => {
      const { node, calls, faults } = network(resources, false, { born: 2, revision: 54 })
      const phone = phoneOn(node(4), 4)
      await tick(1_000)
      const pool = node(1).pool
      const frontend = owner(54)
      resources.defer(() => pool.endSession(frontend, "closed"))
      const session = pool.session(frontend)
      const plan = pool.joining().linkPlan(session, id(4))
      let delay = true
      faults.lose = ({ input }) =>
        delay &&
        (input.kind === "joinConsent" || (lost === "request" && input.kind === "confirmJoin"))
      faults.after = ({ input }) => {
        if (delay && input.kind === "confirmJoin") throw new Error("lost reply")
      }
      await pool.joining().confirmLink(session, plan.request.tx, plan.request.digest)
      expect(node(4).store.devices.find(phone)?.revokedAt).toBeNull()
      delay = false
      await tick(32_000)
      expect(node(1).journal.current()?.roster.members).toHaveLength(2)
      expect(node(4).journal.current()).toEqual(node(1).journal.current())
      for (const { input } of calls)
        if (input.kind === "confirmJoin") expect(input.tx).toBe(plan.request.tx)
    })

  it("does not revive a phone confirmation after the sponsor restarts", async ({ resources }) => {
    const { node, restart } = network(resources, false, { born: 2, revision: 54 })
    const losing = phoneOn(node(4), 4)
    const old = node(4).journal.current()!
    await tick(1_000)
    const original = node(1).pool
    const frontend = owner(54)
    resources.defer(() => original.endSession(frontend, "closed"))
    const previous = original.joining().linkPlan(original.session(frontend), id(4))
    restart(1)
    node(4).reconnect()
    node(1).reconnect()
    await tick(32_000)
    const pool = node(1).pool
    const replacement = owner(54)
    resources.defer(() => pool.endSession(replacement, "closed"))
    const session = pool.session(replacement)
    await expect(
      pool.joining().confirmLink(session, previous.request.tx, previous.request.digest),
    ).rejects.toMatchObject({ code: "CONFLICT" })
    expect(node(4).journal.current()).toEqual(old)
    expect(node(4).store.devices.find(losing)?.revokedAt).toBeNull()
    const fresh = pool.joining().linkPlan(session, id(4))
    expect(fresh.request.tx).not.toBe(previous.request.tx)
    await pool.joining().confirmLink(session, fresh.request.tx, fresh.request.digest)
    await tick(32_000)
    expect(node(4).journal.current()).toEqual(node(1).journal.current())
  })

  it("keeps revision 53 peers on the existing admission flow and omits new view fields", async ({
    resources,
  }) => {
    const { node, calls, base } = network(resources, false, {
      born: 2,
      revision: 54,
      older: 4,
      olderRevision: 53,
    })
    const old = node(4).journal.current()!
    await tick(65_000)
    expect(node(1).journal.current()).toEqual(base)
    expect(node(4).journal.current()).toEqual(old)
    expect(
      calls.some(({ input }) => input.kind === "linkIntent" || input.kind === "confirmJoin"),
    ).toBe(false)
    for (const n of [1, 4]) {
      const view = node(n).pool.views.read(owner(53))
      expect(view).not.toHaveProperty("confirmations")
      expect(view.members.every((member) => !Object.hasOwn(member, "through"))).toBe(true)
    }
  })

  it("reports an outdated bridge on both rows and backs off repeated refused proposals", async ({
    resources,
  }) => {
    const { node, calls, base } = network(resources, false, {
      born: 2,
      multi: true,
      revision: 54,
      older: 2,
    })
    const attempts = () => calls.filter(({ input }) => input.kind === "linkIntent").length
    const proposed = node(1).pool["options"].links.poolSession(id(4))!
    await tick(65_000)
    expect(attempts()).toBe(1)
    expect(calls.filter(({ input }) => input.kind === "joinRequest")).toHaveLength(1)
    expect(node(1).pool["status"](id(4)).pool).toBe("outdated")
    expect(node(4).pool["status"](id(1)).pool).toBe("outdated")
    expect(node(1).journal.current()).toEqual(base)
    await tick(26_000)
    expect(attempts()).toBe(2)
    expect(calls.filter(({ input }) => input.kind === "joinRequest")).toHaveLength(2)
    await tick(178_000)
    expect(attempts()).toBe(2)
    expect(node(1).journal.current()).toEqual(base)
    await tick(2_000)
    expect(attempts()).toBe(3)
    expect(calls.filter(({ input }) => input.kind === "joinRequest")).toHaveLength(3)
    expect(node(1).pool["status"](id(4)).pool).toBe("outdated")
    expect(node(4).pool["status"](id(1)).pool).toBe("outdated")
    expect(node(1).journal.current()).toEqual(base)
    expect(node(1).pool["options"].links.poolSession(id(4))).toBe(proposed)
  })

  it("uses the existing admission and vote protocol through a revision 53 member", async ({
    resources,
  }) => {
    const { node, calls, base } = network(resources, false, {
      born: 2,
      multi: true,
      revision: 54,
      older: 3,
      olderRevision: 53,
    })
    await tick(65_000)
    const current = node(1).journal.current()!
    expect(current.roster.head).toEqual(base.roster.head)
    expect(current.roster.members.map((member) => member.runnerId)).toEqual([
      id(1),
      id(2),
      id(3),
      id(4),
    ])
    for (const n of [2, 3, 4]) expect(node(n).journal.current()).toEqual(current)
    const packets = calls.filter(({ to }) => to === 3)
    expect(packets.some(({ input }) => input.kind === "prepare")).toBe(true)
    expect(
      packets.some(({ input }) => input.kind === "linkIntent" || input.kind === "confirmJoin"),
    ).toBe(false)
    for (const { input } of packets) {
      expect(input).not.toHaveProperty("linked")
      expect(input).not.toHaveProperty("attempt")
    }
    const oldView = node(3).pool.views.read(owner(53))
    expect(oldView).not.toHaveProperty("confirmations")
    expect(oldView.members.every((member) => !Object.hasOwn(member, "through"))).toBe(true)
  })

  it("refuses two multi-member pools without silently reversing the requested direction", async ({
    resources,
  }) => {
    const { node, connect, faults, calls, base } = network(resources, false, {
      born: 2,
      multi: true,
      revision: 54,
      previousPeers: 1,
    })
    const joining = node(4)
    const other = node(5)
    const single = joining.journal.current()!
    const { slotKey } = joining.store.tunnel.get()!
    const { hostKey } = other.store.tunnel.get()!
    other.store.tunnel.keys({ hostKey, slotKey }, 2, id(4))
    const edge = poolNonce()
    connect(4, 5, edge)
    connect(5, 4, edge)
    const line = snapshotOf(
      {
        ...single.roster,
        version: poolNonce(),
        members: [...single.roster.members, ...other.journal.current()!.roster.members],
        edges: [[0, 1, edge]],
      },
      single.drops,
    )
    for (const n of [4, 5]) {
      node(n).journal.install(line)
      node(n).changed()
    }
    const answers: LinkTunnelAnswer[] = []
    faults.after = (_call, reply) => {
      answers.push(reply)
    }
    await tick(65_000)
    expect(answers.some((reply) => reply.result === "merge-required")).toBe(true)
    expect(
      calls.filter(({ from, to, input }) => from === 4 && to === 1 && input.kind === "linkIntent"),
    ).toHaveLength(1)
    for (const n of [1, 2, 3]) expect(node(n).journal.current()).toEqual(base)
    for (const n of [4, 5]) expect(node(n).journal.current()).toEqual(line)
    for (const n of [1, 2, 3, 4, 5])
      expect(node(n).store.queries.all`SELECT tx FROM tunnel_work`).toEqual([])
  })

  for (const loseNudge of [false, true])
    it(`retries after the issuer Forgets its other member without reconnecting (lost nudge: ${loseNudge})`, async ({
      resources,
    }) => {
      const net = network(resources, false, {
        born: 2,
        multi: true,
        issuer: 4,
        revision: 54,
        previousPeers: 1,
      })
      const { node, calls, faults, base } = net
      const line = shareIssuerPool(net)
      await tick(1_000)
      expect(node(1).pool["status"](id(4)).pool).toBe("merge-required")
      expect(node(4).pool["status"](id(1)).pool).toBe("merge-required")
      expect(node(1).journal.current()).toEqual(base)
      expect(node(4).journal.current()).toEqual(line)
      const session = node(1).pool["options"].links.poolSession(id(4))!
      const issuerSession = node(4).pool["options"].links.poolSession(id(1))!
      const paired = node(4).store.links.find(id(1))!.reach
      if (paired.dials) throw new Error("Node 4 must be the original issuer")
      const cut = calls.length
      faults.lose = ({ from, to, input }) =>
        loseNudge && from === 4 && to === 1 && input.kind === "linkRetry"
      const started = Date.now()
      const frontend = owner(54),
        pool = node(4).pool
      resources.defer(() => pool.endSession(frontend, "closed"))
      const caller = pool.session(frontend)
      const plan = pool.removals.forgetPlan(caller, [id(5)])
      const prepared = pool.removals.prepareConfirmed(caller, plan.tx)
      await tick(1_000)
      await prepared
      const forgotten = pool.removals.forgetPool(caller, plan.tx)
      await tick(31_000)
      await forgotten
      const nudges = calls
        .slice(cut)
        .filter(({ from, to, input }) => from === 4 && to === 1 && input.kind === "linkRetry")
      expect(nudges.length).toBeGreaterThan(0)
      expect(nudges.every(({ input }) => "edge" in input && input.edge === paired.keyId)).toBe(true)
      if (loseNudge) {
        expect(node(1).journal.current()).toEqual(base)
        expect(
          node(4)
            .journal.current()!
            .roster.members.map((member) => member.runnerId),
        ).toEqual([id(4)])
        expect(
          calls
            .slice(cut)
            .some(({ from, to, input }) => from === 1 && to === 4 && input.kind === "linkIntent"),
        ).toBe(false)
        await tick(90_000)
      } else expect(Date.now() - started).toBeLessThan(60_000)
      const current = node(1).journal.current()!
      expect(current.roster.members.map((member) => member.runnerId)).toEqual([
        id(1),
        id(2),
        id(3),
        id(4),
      ])
      expect(current.roster.head).toEqual(base.roster.head)
      expect(node(4).journal.current()).toEqual(current)
      expect(node(5).journal.current()).toEqual(line)
      expect(node(1).pool["options"].links.poolSession(id(4))).toBe(session)
      expect(node(4).pool["options"].links.poolSession(id(1))).toBe(issuerSession)
    })

  it("retries a member-limit refusal when the destination actually shrinks", async ({
    resources,
  }) => {
    const { node, calls, base, pair } = network(resources, false, {
      born: 2,
      multi: true,
      revision: 54,
      pair: false,
    })
    // Establish the destination's capable graph before testing its capacity refusal.
    for (const n of [1, 2, 3]) node(n).changed()
    await tick(1_000)
    const options = node(1).pool.admissions["options"]
    const original = options.propose
    const sizes: number[] = []
    const limited = vi.spyOn(options, "propose").mockImplementation(async (peer, request) => {
      const size = node(1).journal.current()!.roster.members.length
      sizes.push(size)
      if (size >= 3) throw new PoolGraphError("full")
      return original(peer, request)
    })
    resources.defer(() => limited.mockRestore())
    pair(1, 4)
    node(1).changed()
    node(4).changed()
    await tick(1_000)
    expect(
      sizes,
      JSON.stringify({
        packets: calls
          .filter(({ input }) => ["linkIntent", "joinRequest"].includes(input.kind))
          .map(({ from, to, input }) => [from, to, input.kind]),
        sponsor: node(1).pool["status"](id(4)),
        joining: node(4).pool["status"](id(1)),
      }),
    ).toContain(3)
    expect(node(1).pool["status"](id(4))).toEqual({ pool: "conflict", poolProblem: "member-limit" })
    expect(node(4).pool["status"](id(1))).toEqual({ pool: "conflict", poolProblem: "member-limit" })
    const cut = calls.length,
      started = Date.now()
    const removed = node(1).pool.legacyRemove(owner(54), id(3))
    await tick(31_000)
    await removed
    expect(Date.now() - started).toBeLessThan(60_000)
    expect(sizes).toContain(2)
    expect(
      calls
        .slice(cut)
        .some(({ from, to, input }) => from === 1 && to === 4 && input.kind === "linkRetry"),
    ).toBe(true)
    const current = node(1).journal.current()!
    expect(current.roster.head).toEqual(base.roster.head)
    expect(current.roster.members.map((member) => member.runnerId)).toEqual([id(1), id(2), id(4)])
    expect(node(4).journal.current()).toEqual(current)
  })

  it("retries a busy admission queue after 15 seconds without reconnecting", async ({
    resources,
  }) => {
    const { node, pair, calls } = network(resources, false, { born: 2, revision: 54, pair: false })
    const busy = vi.spyOn(node(1).pool.admissions["pending"], "size", "get").mockReturnValue(64)
    resources.defer(() => busy.mockRestore())
    pair(1, 4)
    node(1).changed()
    node(4).changed()
    await tick(1_000)
    expect(node(4).pool["status"](id(1))).toEqual({
      pool: "conflict",
      poolProblem: "admission-full",
    })
    expect(calls.filter(({ input }) => input.kind === "linkIntent")).toHaveLength(1)
    await tick(13_000)
    expect(calls.filter(({ input }) => input.kind === "linkIntent")).toHaveLength(1)
    busy.mockRestore()
    await tick(18_000)
    expect(calls.filter(({ input }) => input.kind === "linkIntent")).toHaveLength(2)
    expect(
      node(1)
        .journal.current()!
        .roster.members.map((member) => member.runnerId),
    ).toEqual([id(1), id(4)])
    expect(node(4).journal.current()).toEqual(node(1).journal.current())
  })

  it("marks the same indirect machine away as Forget when its first hop goes offline", async ({
    resources,
  }) => {
    const { node, close } = network(resources, false, {
      multi: true,
      born: 2,
      revision: 54,
      pair: false,
    })
    const pool = node(1).pool
    const frontend = owner(55)
    const home = () => pool.views.read(frontend).members.find((m) => m.runner.id === id(3))
    expect(home()).toMatchObject({ through: id(2) })
    expect(home()).not.toHaveProperty("away")
    close(2)
    node(1).changed()
    await tick(1)
    expect(home()).toMatchObject({ through: id(2), away: true })
    expect(pool.views.read(owner(54)).members.every((m) => !("away" in m))).toBe(true)
    const plan = pool.removals.forgetPlan(pool.session(frontend), [])
    expect(plan.away.map((r) => r.id)).toEqual([id(2), id(3)])
  })

  it("reports unreadable automatic-sharing metadata locally and to the secure redeemer", async ({
    resources,
  }) => {
    const { node, faults, base } = network(resources, false, { born: 2, revision: 54 })
    const old = node(4).journal.current()!
    void node(1).store.queries.run`UPDATE settings SET value='not JSON' WHERE key='pool.auto-joins'`
    const answers: LinkTunnelAnswer[] = []
    faults.after = ({ from, to, input }, answer) => {
      if (from === 4 && to === 1 && input.kind === "linkIntent") answers.push(answer)
    }
    await tick(1_000)
    for (const [from, to] of [
      [1, 4],
      [4, 1],
    ] as const)
      expect(node(from).pool["status"](id(to))).toEqual({
        pool: "conflict",
        poolProblem: "sharing-settings",
        blocking: from === 1 ? node(1).pool["options"].self : { id: id(1), name: "machine 1" },
      })
    expect(answers.some((answer) => answer.result === "sharing-settings")).toBe(true)
    expect(node(1).journal.current()).toEqual(base)
    expect(node(4).journal.current()).toEqual(old)
    expect(
      node(1).store.queries.get`SELECT value FROM settings WHERE key='pool.auto-joins'`,
    ).toEqual({ value: "not JSON" })
  })

  it("leaves an insecure proposed link usable only for ordinary traffic", async ({ resources }) => {
    const { node, calls, base } = network(resources, false, {
      born: 2,
      revision: 54,
      insecure: true,
    })
    const old = node(4).journal.current()!
    await tick(65_000)
    expect(node(1).journal.current()).toEqual(base)
    expect(node(4).journal.current()).toEqual(old)
    expect(node(1).store.links.find(id(4))).toBeDefined()
    expect(node(4).store.links.find(id(1))).toBeDefined()
    expect(node(1).pool["status"](id(4)).pool).toBe("insecure-link")
    expect(
      calls.some(({ input }) =>
        ["linkIntent", "joinRequest", "surrender", "prepare", "state"].includes(input.kind),
      ),
    ).toBe(false)
  })
})

describe("automatic admission after membership exclusions", () => {
  it("fences a removed redeemer's non-roster link through restart until a fresh re-pair", async ({
    resources,
  }) => {
    const { node, pair, calls, faults, restart } = network(resources, false, {
      born: 2,
      multi: true,
      revision: 54,
      pair: false,
    })
    const outsider = node(4).journal.current()!
    const originalEdge = pair(4, 3)
    faults.lose = ({ from, to }) => (from === 3 && to === 4) || (from === 4 && to === 3)
    const removal = node(1).pool.legacyRemove(owner(54), id(3))
    await tick(31_000)
    await removal
    expect(
      node(1)
        .journal.current()!
        .roster.members.map((member) => member.runnerId),
    ).toEqual([id(1), id(2)])
    calls.length = 0
    delete faults.lose
    node(3).reconnect()
    node(4).reconnect()
    await tick(65_000)
    expect(node(3).pool["cut"](id(4))).toBeUndefined()
    expect(node(3).pool["peer"](id(4))).toMatchObject({
      active: true,
      revision: 54,
      securePair: true,
      verifiedWss: true,
      greeted: true,
    })
    expect(
      calls.some(({ from, to, input }) => from === 3 && to === 4 && input.kind === "linkIntent"),
    ).toBe(false)
    expect(node(3).pool["status"](id(4))).toEqual({ pool: "conflict", poolProblem: "link-again" })
    expect(node(2).pool["status"](id(3))).toEqual({ pool: "conflict", poolProblem: "link-again" })
    expect(node(4).journal.current()).toEqual(outsider)
    restart(3)
    restart(4)
    calls.length = 0
    node(3).reconnect()
    node(4).reconnect()
    await tick(65_000)
    expect(
      calls.some(({ from, to, input }) => from === 3 && to === 4 && input.kind === "linkIntent"),
    ).toBe(false)
    expect(node(3).pool["status"](id(4))).toEqual({ pool: "conflict", poolProblem: "link-again" })
    expect(node(4).journal.current()).toEqual(outsider)
    expect(pair(4, 3)).not.toBe(originalEdge)
    node(3).reconnect()
    node(4).reconnect()
    await tick(65_000)
    expect(node(3).journal.current()).toEqual(node(4).journal.current())
    expect(node(4).journal.current()!.roster.head).toEqual(outsider.roster.head)
    expect(
      node(4)
        .journal.current()!
        .roster.members.map((member) => member.runnerId),
    ).toEqual([id(3), id(4)])
  })

  it("captures an already-linked excluded machine when a later join installs the winning roster", async ({
    resources,
  }) => {
    const { node, pair, calls, faults, restart } = network(resources, false, {
      born: 2,
      multi: true,
      revision: 54,
      pair: false,
    })
    pair(4, 3)
    faults.lose = ({ from, to }) => (from === 3 && to === 4) || (from === 4 && to === 3)
    const removal = node(1).pool.legacyRemove(owner(54), id(3))
    await tick(31_000)
    await removal
    delete faults.lose
    node(3).reconnect()
    node(4).reconnect()
    expect(node(4).pool["status"](id(3)).pool).toBe("pending")
    pair(1, 4)
    node(1).reconnect()
    node(4).reconnect()
    await tick(65_000)
    const current = node(1).journal.current()!
    expect(current.roster.members.map((member) => member.runnerId)).toEqual([id(1), id(2), id(4)])
    expect(node(4).journal.current()).toEqual(current)
    expect(current.drops.some((drop) => drop.runnerId === id(3))).toBe(true)
    expect(node(4).pool["cut"](id(3))).toBeUndefined()
    expect(node(4).pool["status"](id(3))).toEqual({ pool: "conflict", poolProblem: "link-again" })
    restart(4)
    calls.length = 0
    node(3).reconnect()
    node(4).reconnect()
    await tick(65_000)
    expect(node(4).pool["status"](id(3))).toEqual({ pool: "conflict", poolProblem: "link-again" })
    expect(node(4).journal.current()).toEqual(current)
    expect(
      calls.some(({ from, to, input }) => from === 3 && to === 4 && input.kind === "linkIntent"),
    ).toBe(false)
  })

  for (const action of ["split", "forget"] as const) {
    it(`fences a non-roster shortcut after ${action} and restart`, async ({ resources }) => {
      const { node, pair, calls, restart, base } = network(resources, false, {
        born: 2,
        multi: true,
        revision: 54,
        pair: false,
      })
      await tick()
      pair(3, 1)
      const pool = node(1).pool
      const frontend = owner(54)
      resources.defer(() => pool.endSession(frontend, "closed"))
      const session = pool.session(frontend)
      const plan =
        action === "split"
          ? pool.removals.removePlan(session, id(2), true)
          : pool.removals.forgetPlan(session, [id(3)])
      const prepared = pool.removals.prepareConfirmed(
        session,
        plan.tx,
        action === "split" ? id(2) : undefined,
      )
      await tick(1_000)
      await prepared
      const decision =
        action === "split"
          ? pool.removals.removePool(session, id(2), plan.tx)
          : pool.removals.forgetPool(session, plan.tx)
      await tick(31_000)
      await decision
      const retained = node(1).journal.current()!
      expect(retained.roster.head!.slot).not.toBe(base.roster.head!.slot)
      expect(retained.roster.members.map((member) => member.runnerId)).toEqual(
        action === "split" ? [id(1)] : [id(1), id(2)],
      )
      expect(node(1).pool["cut"](id(3))).toBeUndefined()
      expect(node(1).pool["status"](id(3))).toEqual({ pool: "conflict", poolProblem: "link-again" })
      const cut: readonly [number, number] = action === "split" ? [1, 2] : [2, 3]
      expect(node(cut[0]).pool["status"](id(cut[1]))).toEqual({
        pool: "conflict",
        poolProblem: "link-again",
      })
      calls.length = 0
      node(1).reconnect()
      node(3).reconnect()
      await tick(65_000)
      expect(
        calls.some(({ from, to, input }) => from === 1 && to === 3 && input.kind === "linkIntent"),
      ).toBe(false)
      restart(1)
      restart(3)
      calls.length = 0
      node(1).reconnect()
      node(3).reconnect()
      await tick(65_000)
      expect(node(1).pool["status"](id(3))).toEqual({ pool: "conflict", poolProblem: "link-again" })
      expect(node(1).journal.current()).toEqual(retained)
      expect(
        calls.some(({ from, to, input }) => from === 1 && to === 3 && input.kind === "linkIntent"),
      ).toBe(false)
    })
  }
})

describe("automatic phone-move confirmation authority", () => {
  it("retries a remote update-relay refusal after relay readiness changes and clears its warning", async ({
    resources,
  }) => {
    const { node, calls } = network(resources, false, { born: 2, revision: 54 })
    const pool = node(1).pool
    const relay = vi.spyOn(pool["options"].tunnel, "sharing").mockReturnValue("update-relay")
    resources.defer(() => relay.mockRestore())
    const before = node(4).journal.current()
    await tick(1_000)
    expect(pool["status"](id(4)).pool).toBe("update-relay")
    expect(node(4).pool["status"](id(1)).pool).toBe("update-relay")
    expect(node(4).journal.current()).toEqual(before)
    expect(calls.filter(({ input }) => input.kind === "linkIntent")).toHaveLength(1)
    relay.mockReturnValue("ready")
    pool.hostingChanged()
    await tick(16_000)
    expect(node(1).journal.current()?.roster.members).toHaveLength(2)
    expect(node(4).journal.current()).toEqual(node(1).journal.current())
    expect(node(4).pool["status"](id(1)).pool).not.toBe("update-relay")
  })

  it("rechecks the admitted session after waiting for relay discovery", async ({ resources }) => {
    const { node, pair } = network(resources, false, { born: 2, revision: 54, pair: false })
    const pool = node(1).pool
    let release: (() => void) | undefined
    const waiting = new Promise<void>((resolve) => (release = resolve))
    const read = vi.spyOn(pool["options"].tunnel, "checkSharing").mockReturnValue(waiting)
    const receive = vi.spyOn(pool.admissions, "receive")
    const live = vi.spyOn(pool["options"].links, "recoverySessionOn")
    resources.defer(() => {
      read.mockRestore()
      receive.mockRestore()
      live.mockRestore()
    })
    const edge = pair(1, 4)
    const answer = pool.receive(sender(4), {
      kind: "linkIntent",
      edge,
      issuer: id(1),
      redeemer: id(4),
      configured: true,
      members: 1,
    })
    live.mockReturnValue(false)
    release!()
    await expect(answer).resolves.toEqual({ result: "insecure-link" })
    expect(receive).not.toHaveBeenCalled()
    expect(node(4).journal.current()?.roster.members).toHaveLength(1)
  })

  it("refuses a fresh join prepare when the relay no longer offers v1", async ({ resources }) => {
    const { node, faults } = network(resources, false, { born: 2, revision: 54 })
    const pool = node(4).pool
    const relay = vi.spyOn(pool["options"].tunnel, "sharing")
    resources.defer(() => relay.mockRestore())
    const before = node(4).journal.current()
    let reply: LinkTunnelAnswer | undefined
    faults.lose = ({ to, input }) => {
      if (to === 4 && input.kind === "prepare") relay.mockReturnValue("update-relay")
      return false
    }
    faults.after = ({ to, input }, answer) => {
      if (to === 4 && input.kind === "prepare") reply = answer
    }
    await tick(1_000)
    expect(reply).toEqual({ result: "update-relay" })
    expect(node(4).journal.current()).toEqual(before)
    expect(node(4).store.queries.all`SELECT tx FROM tunnel_work WHERE phase='committed'`).toEqual(
      [],
    )
  })

  for (const endpoint of [1, 4]) {
    it(`binds the correct digest to the reviewed owner session at endpoint ${endpoint}`, async ({
      resources,
    }) => {
      const { node } = network(resources, false, { born: 2, revision: 54 })
      const losing = phoneOn(node(4), 4)
      const old = node(4).journal.current()!
      await tick(1_000)
      const pool = node(endpoint).pool
      const first = owner(54)
      const second = owner(54)
      resources.defer(() => {
        pool.endSession(first, "closed")
        pool.endSession(second, "closed")
      })
      const reviewed = pool.session(first)
      const unrelated = pool.session(second)
      const plan = pool.joining().linkPlan(reviewed, id(endpoint === 1 ? 4 : 1))
      await expect(
        pool.joining().confirmLink(unrelated, plan.request.tx, plan.request.digest),
      ).rejects.toMatchObject({ code: "FORBIDDEN" })
      await tick()
      expect(node(4).journal.current()).toEqual(old)
      expect(node(4).store.devices.find(losing)?.revokedAt).toBeNull()
      await pool.joining().confirmLink(reviewed, plan.request.tx, plan.request.digest)
      await tick(32_000)
      expect(node(4).journal.current()).toEqual(node(1).journal.current())
    })

    it(`refuses a directly signed-in device reviewing or confirming phone sign-outs at endpoint ${endpoint}`, async ({
      resources,
    }) => {
      const { node } = network(resources, false, { born: 2, revision: 54 })
      const losing = phoneOn(node(4), 4)
      await tick(1_000)
      const current = node(endpoint)
      const minted = current.devices.mint("Direct desktop", owner(54))
      const direct = {
        ...owner(54),
        principal: current.devices.verify(minted.credential) as Session["principal"],
      }
      const frontend = owner(54)
      resources.defer(() => {
        current.pool.endSession(direct, "closed")
        current.pool.endSession(frontend, "closed")
      })
      expect(current.devices.approvalEligible(direct)).toBe(true)
      expect(current.pool.views.read(direct)).not.toHaveProperty("confirmations")
      expect(current.pool.views.read(frontend).confirmations).toHaveLength(1)
      const device = current.pool.session(direct)
      const plan = current.pool
        .joining()
        .linkPlan(current.pool.session(frontend), id(endpoint === 1 ? 4 : 1))
      expect(() => current.pool.joining().linkPlan(device, id(endpoint === 1 ? 4 : 1))).toThrow(
        expect.objectContaining({ code: "FORBIDDEN" }),
      )
      await expect(
        current.pool.joining().confirmLink(device, plan.request.tx, plan.request.digest),
      ).rejects.toMatchObject({ code: "FORBIDDEN" })
      expect(node(4).store.devices.find(losing)?.revokedAt).toBeNull()
      expect(current.devices.verify(minted.credential)).toBeTruthy()
    })
  }

  it("closes a confirmed phone move when its joining owner disappears before release", async ({
    resources,
  }) => {
    const { node, calls, faults } = network(resources, false, { born: 2, revision: 54 })
    const losing = phoneOn(node(4), 4)
    const old = node(4).journal.current()!
    await tick(1_000)
    const pool = node(4).pool,
      frontend = owner(54)
    resources.defer(() => pool.endSession(frontend, "closed"))
    const caller = pool.session(frontend)
    const plan = pool.joining().linkPlan(caller, id(1))
    faults.lose = ({ from, to, input }) => from === 1 && to === 4 && input.kind === "surrender"
    await pool.joining().confirmLink(caller, plan.request.tx, plan.request.digest)
    await tick()
    expect(
      calls.some(({ from, to, input }) => from === 1 && to === 4 && input.kind === "surrender"),
    ).toBe(true)
    const released = calls.length
    pool.endSession(frontend, "closed")
    await tick()
    delete faults.lose
    await tick(32_000)
    expect(node(4).journal.current()).toEqual(old)
    expect(node(4).store.devices.find(losing)?.revokedAt).toBeNull()
    expect(
      calls
        .slice(released)
        .some(
          ({ from, to, input }) =>
            from === 4 && to === 1 && ["offer", "drop", "snapshot"].includes(input.kind),
        ),
    ).toBe(false)
    expect(
      node(4)
        .pool.views.read(owner(54))
        .confirmations?.some((row) => row.tx === plan.request.tx) ?? false,
    ).toBe(false)
  })

  it("admits a zero-phone link without an owner confirmation and preserves the direct device credential", async ({
    resources,
  }) => {
    const { node } = network(resources, false, { born: 2, revision: 54 })
    const direct = node(4).devices.mint("Direct desktop", owner(54))
    await tick(32_000)
    expect(node(4).journal.current()).toEqual(node(1).journal.current())
    expect(node(4).journal.current()!.roster.members).toHaveLength(2)
    expect(node(4).devices.verify(direct.credential)).toBeTruthy()
    expect(node(4).store.devices.find(direct.device.id)?.revokedAt).toBeNull()
  })
})

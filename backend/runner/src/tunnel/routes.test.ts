import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { LinkTunnelAnswer, LinkTunnelPayload, PoolProposal } from "@novadeck/protocol"
import { vi } from "vitest"

import { describe, expect, it as base } from "../test.js"
import { fakeClock } from "../testing/clock.js"
import type { Resources } from "../testing/resources.js"
import { WorkspaceStore } from "../workspaces/store.js"
import { dropHash, proposalDigest, snapshotOf } from "./graph.js"
import { PoolJournal, type PoolWork } from "./journal.js"
import { PoolRoutes, type PoolRoutePeer } from "./routes.js"

type Input = LinkTunnelPayload<"receipt" | "release">
const id = (value: number): string => {
  const bytes = Buffer.alloc(16)
  bytes.writeUInt32BE(value, 12)
  return bytes.toString("base64url")
}
const runner = (value: number) => `00000000-0000-4000-8000-${value.toString().padStart(12, "0")}`
const slot = "a".repeat(26)
const edge = (one: number, other: number) => id(10 + Math.max(one, other))
const evidence = (one: number, other: number): PoolRoutePeer => ({
  runnerId: runner(other),
  edge: edge(one, other),
  slot,
  member: id(other),
  credential: { edge: edge(one, other) },
})
const change = (count: number, tx = id(100)): PoolWork => {
  const members = Array.from({ length: count }, (_, index) => ({
    runnerId: runner(index + 1),
    member: id(index + 1),
    name: `Machine ${index + 1}`,
    revision: 52,
    hostKey: null,
  }))
  const edges: [number, number, string][] =
    count === 2
      ? [[0, 1, edge(1, 2)]]
      : [
          [0, 1, edge(1, 2)],
          [1, 2, edge(2, 3)],
          [1, 3, edge(2, 4)],
        ]
  const before = snapshotOf({
    head: { slot, born: 1, founder: runner(1) },
    version: id(50),
    members,
    edges,
    drops: 0,
    dropHash: dropHash([]),
  })
  const after = snapshotOf({ ...before.roster, version: id(51) })
  const proposal: PoolProposal = {
    action: "edge",
    target: null,
    before: [before.hash],
    after: [after.hash],
    participants: members.map((member) => member.runnerId),
  }
  return {
    tx,
    coordinator: runner(1),
    digest: proposalDigest(tx, runner(1), proposal),
    revision: 52,
    input: id(50),
    phase: "preparing",
    proposal,
    tree: members.map(({ runnerId }, index) =>
      index === 0
        ? { runnerId, parent: null, edge: null }
        : {
            runnerId,
            parent: runner(index === 1 ? 1 : 2),
            edge: edge(index + 1, index === 1 ? 1 : 2),
          },
    ),
    pending: [],
    metadata: {},
  }
}

type Status = {
  applied: boolean
  drained: boolean
  live: boolean
  checks: number
  denyAt: number
  cleanupFailure: boolean
}
type Station = { store: WorkspaceStore; journal: PoolJournal; routes: PoolRoutes; status: Status }
type Sent = { from: number; to: number; input: Input; childReceipts: number }

const network = (resources: Resources, count = 4) => {
  const folder = mkdtempSync(join(tmpdir(), "novadeck-pool-routes-"))
  resources.defer(() => rmSync(folder, { recursive: true, force: true }))
  const nodes: Station[] = []
  const sent: Sent[] = []
  const cleanup: { node: number; edge: string; held: boolean }[] = []
  const errors: unknown[] = []
  const lost = new Set<string>()
  const hooks = new Map<string, (input: Input) => Promise<LinkTunnelAnswer>>()
  const initial = change(count)
  const neighbors = (index: number) =>
    initial.tree.flatMap((entry) => {
      if (entry.runnerId === runner(index) && entry.parent !== null)
        return [Number(entry.parent.slice(-12))]
      return entry.parent === runner(index) ? [Number(entry.runnerId.slice(-12))] : []
    })
  const make = (index: number, status: Status): Station => {
    const store = new WorkspaceStore(join(folder, `${index}.sqlite`))
    resources.defer(() => store.close())
    const journal = new PoolJournal(store.queries)
    const fresh = journal.work(initial.tx) === undefined
    if (fresh) {
      journal.begin(initial)
      journal.save({ ...initial, phase: "committed" })
    }
    const routes = new PoolRoutes(store.queries, journal, {
      runner: runner(index),
      live: () => {
        status.checks += 1
        return status.live && status.checks !== status.denyAt
      },
      applied: () => status.applied,
      drained: () => status.drained,
      release: (peer) => {
        if (status.cleanupFailure) throw new Error("cleanup unavailable")
        cleanup.push({
          node: index,
          edge: peer.edge,
          held: nodes[index - 1]!.routes.holding(peer.edge),
        })
      },
      failed: (error) => errors.push(error),
      send: async (peer, input) => {
        const to = Number(peer.runnerId.slice(-12))
        sent.push({
          from: index,
          to,
          input,
          childReceipts: Number(
            store.queries.get`
          SELECT count(*) AS count FROM tunnel_route_receipts WHERE tx = ${input.tx} AND phase = 'receipt' AND by <> ${runner(index)}`
              ?.count,
          ),
        })
        const key = `${index}-${to}-${input.kind}`
        const hook = hooks.get(key)
        if (hook !== undefined) return hook(input)
        const answer = nodes[to - 1]!.routes.receive(evidence(to, index), input)
        if (lost.delete(key)) throw new Error("reply lost")
        return answer
      },
    })
    resources.defer(() => routes.close())
    if (fresh)
      routes.retain(
        initial,
        neighbors(index).map((other) => evidence(index, other)),
      )
    return { store, journal, routes, status }
  }
  for (let index = 1; index <= count; index += 1)
    nodes.push(
      make(index, {
        applied: true,
        drained: true,
        live: true,
        checks: 0,
        denyAt: -1,
        cleanupFailure: false,
      }),
    )
  return {
    nodes,
    sent,
    cleanup,
    errors,
    lost,
    hooks,
    work: { ...initial, phase: "committed" } as PoolWork,
    restart: (index: number) => {
      const previous = nodes[index - 1]!
      previous.routes.close()
      previous.store.close()
      const next = make(index, previous.status)
      nodes[index - 1] = next
      return next
    },
  }
}

const it = base.extend<{ world: (count?: number) => ReturnType<typeof network> }>({
  world: async ({ resources }, use) => {
    fakeClock(resources, ["setTimeout", "clearTimeout", "Date"])
    await use((count) => network(resources, count))
  },
})

describe("durable pool routes and subtree receipts", () => {
  it("clears an early completion stamp when a terminal change retains or cuts a new route", ({
    world,
  }) => {
    const w = world(2)
    const node = w.nodes[0]!
    const held = change(2, id(101))
    node.journal.begin(held)
    node.journal.save({ ...held, phase: "committed" })
    const completed = () =>
      node.store.queries
        .get`SELECT json_extract(decision,'$.completed') AS value FROM tunnel_work WHERE tx=${held.tx}`
        ?.value
    expect(completed()).toBeTypeOf("number")
    node.routes.retain(held, [evidence(1, 2)])
    expect(completed()).toBeNull()
    node.journal.atomic(() => {
      void node.store.queries
        .run`UPDATE tunnel_routes SET payload=json_set(payload,'$.released',json('true')) WHERE tx=${held.tx}`
      node.journal.delivered(held.tx)
    })
    expect(completed()).toBeTypeOf("number")
    node.routes.cut({ ...held, phase: "committed" }, evidence(1, 2), true)
    expect(completed()).toBeNull()
  })

  it("waits for every child and the local handoff before acknowledging a subtree, then releases down the tree", async ({
    world,
  }) => {
    const w = world()
    const [, s, c, d] = w.nodes as [Station, Station, Station, Station]
    s.status.drained = false
    await Promise.all([c.routes.drive(w.work.tx), d.routes.drive(w.work.tx)])
    await s.routes.drive(w.work.tx)
    expect(w.sent.filter((call) => call.from === 2 && call.input.kind === "receipt")).toEqual([])
    expect(
      s.store.queries.all`SELECT by FROM tunnel_route_receipts WHERE phase = 'receipt' ORDER BY by`,
    ).toEqual([{ by: runner(3) }, { by: runner(4) }])
    s.status.drained = true
    await s.routes.drive(w.work.tx)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(
      w.sent.find((call) => call.from === 2 && call.to === 1 && call.input.kind === "receipt")
        ?.childReceipts,
    ).toBe(2)
    for (const node of w.nodes)
      for (const row of node.store.queries.all`SELECT edge FROM tunnel_routes`)
        expect(node.routes.holding(String(row.edge))).toBe(false)
    expect(w.cleanup).toHaveLength(6)
    expect(w.cleanup.every(({ held }) => !held)).toBe(true)
    expect(w.errors).toEqual([])
  })

  it("rejects wrong direction, digest, member, slot, edge and a credential replaced before commit", ({
    world,
  }) => {
    const w = world()
    const s = w.nodes[1]!
    const peer = evidence(2, 3)
    const receipt: Input = { kind: "receipt", tx: w.work.tx, digest: w.work.digest, by: runner(3) }
    for (const wrong of [
      { ...peer, member: id(99) },
      { ...peer, slot: "b".repeat(26) },
      { ...peer, edge: id(99) },
      { ...peer, credential: { edge: id(99) } },
    ])
      expect(s.routes.receive(wrong, receipt)).toEqual({ result: "conflict" })
    expect(s.routes.receive(peer, { ...receipt, digest: change(2).digest })).toEqual({
      result: "conflict",
    })
    expect(s.routes.receive(peer, { ...receipt, by: runner(4) })).toEqual({ result: "conflict" })
    expect(s.routes.receive(evidence(2, 1), { ...receipt, by: runner(1) })).toEqual({
      result: "conflict",
    })
    expect(
      s.routes.receive(peer, { kind: "release", tx: w.work.tx, digest: w.work.digest }),
    ).toEqual({ result: "conflict" })
    expect(
      s.routes.accepts(peer, { ...receipt, kind: "state" } as unknown as Parameters<
        PoolRoutes["accepts"]
      >[1]),
    ).toBe(false)
    expect(
      s.routes.accepts(peer, { kind: "handoff", tx: w.work.tx, digest: w.work.digest, slot }),
    ).toBe(true)
    expect(
      s.routes.accepts(peer, {
        kind: "handoff",
        tx: w.work.tx,
        digest: w.work.digest,
        slot: "b".repeat(26),
      }),
    ).toBe(false)
    s.status.denyAt = s.status.checks + 2
    expect(s.routes.receive(peer, receipt)).toEqual({ result: "conflict" })
    expect(s.store.queries.all`SELECT * FROM tunnel_route_receipts`).toEqual([])
    expect(s.routes.holding(peer.edge)).toBe(true)
  })

  it("replays a lost subtree receipt after restart beyond ordinary notice expiry", async ({
    world,
  }) => {
    const w = world()
    w.nodes[1]!.status.drained = false
    w.lost.add("3-2-receipt")
    await w.nodes[2]!.routes.drive(w.work.tx)
    expect(
      w.nodes[1]!.store.queries.get`SELECT by FROM tunnel_route_receipts WHERE by = ${runner(3)}`,
    ).toMatchObject({ by: runner(3) })
    const first = w.sent.find((call) => call.from === 3)!.input
    const c = w.restart(3)
    vi.setSystemTime(Date.now() + 31 * 24 * 60 * 60 * 1000)
    c.status.live = false
    c.routes.recover()
    await c.routes.drive(w.work.tx)
    expect(c.routes.holding(edge(2, 3))).toBe(true)
    expect(c.routes.retained(runner(2), w.work.tx)).toHaveLength(1)
    c.status.live = true
    await c.routes.drive(w.work.tx)
    expect(w.sent.filter((call) => call.from === 3).map(({ input }) => input)).toEqual([
      first,
      first,
    ])
    expect(
      c.store.queries
        .get`SELECT by FROM tunnel_route_receipts WHERE by = ${runner(3)} AND phase = 'receipt'`,
    ).toMatchObject({ by: runner(3) })
    expect(c.routes.holding(edge(2, 3))).toBe(true)
  })

  it("stops after validating a release reply but before recording it", async ({ world }) => {
    const w = world(2)
    const coordinator = w.nodes[0]!
    // Stop after send has accepted the reply, before drive resumes its transaction.
    const send = coordinator.routes["send"].bind(coordinator.routes)
    let accepted = false
    coordinator.routes["send"] = async (...args) => {
      accepted = await send(...args)
      coordinator.routes.close()
      coordinator.store.close()
      return accepted
    }
    // Hold both drives so the automatic kick cannot absorb a late failure.
    await Promise.all([w.nodes[1]!.routes.drive(w.work.tx), coordinator.routes.drive(w.work.tx)])
    expect(accepted).toBe(true)
  })

  it("stops a pending release before cleaning up a closed store", async ({ world }) => {
    const w = world(2)
    const coordinator = w.nodes[0]!
    w.hooks.set("1-2-release", async () => ({ result: "kept" }))
    await w.nodes[1]!.routes.drive(w.work.tx)
    const pending = coordinator.routes.drive(w.work.tx)
    expect(w.sent.at(-1)?.input.kind).toBe("release")
    const restarted = w.restart(1)
    await pending
    expect(restarted.routes.holding(edge(1, 2))).toBe(true)
  })

  it("keeps an identical release reply after a lost response and restart without restoring other rights", async ({
    world,
  }) => {
    const w = world(2)
    w.hooks.set("1-2-release", async (input) => {
      w.nodes[1]!.routes.receive(evidence(2, 1), input)
      throw new Error("release reply lost")
    })
    await w.nodes[1]!.routes.drive(w.work.tx)
    await w.nodes[0]!.routes.drive(w.work.tx)
    expect(w.nodes[0]!.routes.holding(edge(1, 2))).toBe(true)
    expect(w.nodes[1]!.routes.holding(edge(1, 2))).toBe(false)
    const s = w.restart(2)
    const release: Input = { kind: "release", tx: w.work.tx, digest: w.work.digest }
    expect(s.routes.receive(evidence(2, 1), release)).toEqual({ result: "kept" })
    s.status.live = false
    s.routes.retain(w.work, [evidence(2, 1)])
    s.status.live = true
    expect(s.routes.accepts(evidence(2, 1), { ...release, kind: "revoke" })).toBe(false)
    expect(s.routes.accepts(evidence(2, 1), { ...release, kind: "commit" })).toBe(false)
    w.hooks.delete("1-2-release")
    await w.nodes[0]!.routes.drive(w.work.tx)
    expect(w.nodes[0]!.routes.holding(edge(1, 2))).toBe(false)
    expect(s.routes.retained(runner(1), w.work.tx)).toHaveLength(1)
  })

  it("holds a release when a real revoke arrives after the subtree receipt", async ({ world }) => {
    const w = world(2)
    const s = w.nodes[1]!
    w.hooks.set("1-2-release", async (input) => {
      s.status.drained = false
      return s.routes.receive(evidence(2, 1), input)
    })
    await s.routes.drive(w.work.tx)
    await w.nodes[0]!.routes.drive(w.work.tx)
    expect(s.routes.holding(edge(1, 2))).toBe(true)
    expect(w.nodes[0]!.routes.holding(edge(1, 2))).toBe(true)
    expect(w.cleanup).toEqual([])
    w.hooks.delete("1-2-release")
    s.status.drained = true
    await s.routes.drive(w.work.tx)
    await w.nodes[0]!.routes.drive(w.work.tx)
    expect(s.routes.holding(edge(1, 2))).toBe(false)
    expect(w.nodes[0]!.routes.holding(edge(1, 2))).toBe(false)
  })

  it("does not remove an edge another transaction still needs", async ({ world }) => {
    const w = world(2)
    const second = change(2, id(101))
    for (let index = 0; index < 2; index += 1) {
      const node = w.nodes[index]!
      node.journal.begin(second)
      node.journal.save({ ...second, phase: "committed" })
      node.routes.retain(second, [evidence(index + 1, index === 0 ? 2 : 1)])
    }
    await w.nodes[1]!.routes.drive(w.work.tx)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(w.cleanup).toHaveLength(2)
    expect(w.cleanup.every(({ held }) => held)).toBe(true)
    expect(w.nodes[0]!.routes.holding(edge(1, 2))).toBe(true)
    await w.nodes[1]!.routes.drive(second.tx)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(w.cleanup).toHaveLength(4)
    expect(w.cleanup.slice(2).every(({ held }) => !held)).toBe(true)
  })

  it("retries failed ordinary cleanup from durable release evidence after restart", async ({
    world,
  }) => {
    const w = world(2)
    w.nodes[1]!.status.cleanupFailure = true
    await w.nodes[1]!.routes.drive(w.work.tx)
    await w.nodes[0]!.routes.drive(w.work.tx)
    expect(w.nodes[1]!.routes.holding(edge(1, 2))).toBe(false)
    expect(w.errors.length).toBeGreaterThan(0)
    const s = w.restart(2)
    s.status.cleanupFailure = false
    s.routes.recover()
    await s.routes.drive(w.work.tx)
    expect(w.cleanup.some(({ node }) => node === 2)).toBe(true)
    const row = s.store.queries.get`SELECT payload FROM tunnel_routes WHERE tx = ${w.work.tx}`!
    expect(JSON.parse(String(row.payload))).toMatchObject({ released: true, cleaned: true })
  })

  it("does not acknowledge an asynchronous reply from a replaced credential, and bounds a silent send", async ({
    world,
  }) => {
    const w = world(2)
    let resolve!: (answer: LinkTunnelAnswer) => void
    const reply = new Promise<LinkTunnelAnswer>((done) => {
      resolve = done
    })
    w.hooks.set("2-1-receipt", () => reply)
    const s = w.nodes[1]!
    const pending = s.routes.drive(w.work.tx)
    await Promise.resolve()
    await Promise.resolve()
    s.status.live = false
    resolve({ result: "kept" })
    await pending
    expect(s.store.queries.all`SELECT * FROM tunnel_route_receipts`).toEqual([])
    expect(s.routes.holding(edge(1, 2))).toBe(true)
    s.status.live = true
    w.hooks.set("2-1-receipt", () => new Promise(() => {}))
    const silent = s.routes.drive(w.work.tx)
    await vi.advanceTimersByTimeAsync(15_000)
    await silent
    expect(s.routes.holding(edge(1, 2))).toBe(true)
    expect(s.store.queries.all`SELECT * FROM tunnel_route_receipts`).toEqual([])
    expect(w.cleanup).toEqual([])
  })
})

import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { PoolMember } from "@novadeck/protocol"

import { describe, expect, it as base } from "../test.js"
import { WorkspaceStore } from "../workspaces/store.js"
import {
  digest,
  dropHash,
  edgePool,
  joinPool,
  proposalDigest,
  removePool,
  rotatePool,
  snapshotOf,
  type PoolPlan,
  type PoolSnapshot,
} from "./graph.js"
import { PoolHandoffs } from "./handoff.js"
import { PoolJournal, type PoolWork } from "./journal.js"
import { poolOutcomes } from "./outcomes.js"

const slot = "a".repeat(26)
const id = (value: number): string => {
  const bytes = Buffer.alloc(16)
  bytes.writeUInt32BE(value, 12)
  return bytes.toString("base64url")
}
const runner = (value: number): string =>
  `00000000-0000-4000-8000-${value.toString().padStart(12, "0")}`
const member = (value: number, fresh = false): PoolMember => ({
  runnerId: runner(value),
  member: id(value + (fresh ? 100 : 0)),
  name: value === 3 ? "遠い橋🌿" : "Machine " + value,
  revision: 52,
  hostKey: Buffer.alloc(32, value + (fresh ? 100 : 0)).toString("base64url"),
})
const snapshot = (): PoolSnapshot =>
  snapshotOf({
    head: { slot, born: 1, founder: runner(1) },
    version: id(50),
    members: [1, 2, 3, 4].map((value) => member(value)),
    edges: [
      [0, 1, id(10)],
      [1, 2, id(11)],
      [2, 3, id(12)],
    ],
    drops: 0,
    dropHash: dropHash([]),
  })
const plan = (): PoolPlan =>
  edgePool({
    base: snapshot(),
    coordinator: runner(1),
    edge: { a: runner(1), b: runner(4), edge: id(13) },
    remove: false,
    version: id(51),
  })
const it = base.extend<{ path: string; store: WorkspaceStore; journal: PoolJournal }>({
  path: async ({ resources }, use) => {
    const folder = mkdtempSync(join(tmpdir(), "novadeck-pool-outcomes-"))
    resources.defer(() => rmSync(folder, { recursive: true, force: true }))
    await use(join(folder, "workspace.sqlite"))
  },
  store: async ({ path, resources }, use) => {
    const store = new WorkspaceStore(path)
    resources.defer(() => store.close())
    await use(store)
  },
  journal: async ({ store }, use) => {
    await use(new PoolJournal(store.queries))
  },
})
const start = (
  journal: PoolJournal,
  value: number,
  options: {
    plan?: PoolPlan
    here?: number
    phase?: PoolWork["phase"]
    pending?: readonly string[]
    departed?: boolean
    revision?: number
  } = {},
): PoolWork => {
  const proposal = options.plan ?? plan()
  const input = proposal.before.find((held) =>
    held.roster.members.some((m) => m.runnerId === runner(options.here ?? 1)),
  )!
  const work: PoolWork = {
    tx: id(value),
    coordinator: runner(1),
    digest: proposalDigest(id(value), runner(1), proposal.proposal),
    revision: options.revision ?? 52,
    input: input.roster.version,
    phase: "preparing",
    proposal: proposal.proposal,
    tree: proposal.tree,
    pending: options.pending ?? [],
    metadata: {},
  }
  for (const held of [...proposal.before, ...proposal.after]) journal.stage(work.tx, held)
  journal.begin(work)
  const current = options.departed ? journal.leaveForForget(work.tx) : work
  const held = { ...current, phase: options.phase ?? "preparing" }
  journal.save(held)
  return held
}
const route = (
  store: WorkspaceStore,
  held: PoolWork,
  peer: number,
  released = false,
  cleaned = released,
): void => {
  const edge = held.tree.find((entry) => entry.runnerId === runner(peer))!.edge!
  void store.queries
    .run`INSERT INTO tunnel_routes(tx,edge,peer,slot,member,payload) VALUES(${held.tx},${edge},${runner(peer)},${slot},${id(peer)},${JSON.stringify({ credential: { edge }, released, cleaned })})`
}
const receipt = (store: WorkspaceStore, held: PoolWork, peer: number, phase = "receipt"): void => {
  const edge = held.tree.find((entry) => entry.runnerId === runner(peer))!.edge!
  void store.queries
    .run`INSERT INTO tunnel_route_receipts(tx,edge,by,phase,digest) VALUES(${held.tx},${edge},${runner(peer)},${phase},${held.digest})`
}

describe("durable pool outcomes", () => {
  it("reads an unconfigured runner without creating a pool or changing its database", ({
    journal,
    store,
  }) => {
    const before = store.queries.get`SELECT total_changes() AS count`
    expect(poolOutcomes(store.queries, journal, runner(1), undefined)).toEqual({
      change: null,
      lastChange: null,
      recent: [],
    })
    expect(journal.current()).toBeUndefined()
    expect(store.queries.get`SELECT total_changes() AS count`).toEqual(before)
  })
  it("prioritizes the current lock while retaining the latest finished outcome", ({
    journal,
    store,
  }) => {
    journal.install(snapshot())
    start(journal, 100, { phase: "aborted" })
    start(journal, 101, { phase: "committed", pending: [runner(3)] })
    start(journal, 102, { phase: "committed" })
    const current = start(journal, 103, { pending: [runner(4), runner(2), runner(2)] })
    const view = poolOutcomes(store.queries, journal, runner(1), undefined)
    expect(view.change).toMatchObject({
      tx: current.tx,
      phase: "preparing",
      outcome: null,
      pending: [
        { id: runner(2), name: "Machine 2" },
        { id: runner(4), name: "Machine 4" },
      ],
    })
    expect(view.recent).toEqual([
      { tx: id(103), action: "edge", phase: "preparing", outcome: null },
      { tx: id(101), action: "edge", phase: "delivering", outcome: "committed" },
      { tx: id(102), action: "edge", phase: "finished", outcome: "committed" },
      { tx: id(100), action: "edge", phase: "finished", outcome: "aborted" },
    ])
    expect(view.lastChange).toMatchObject({
      tx: id(102),
      phase: "finished",
      outcome: "committed",
      pending: [],
    })
  })
  it("remembers a delayed decision that finished after a more recent proposal, including on restart", ({
    journal,
    store,
    path,
    resources,
  }) => {
    const first = start(journal, 100, { phase: "committed", pending: [runner(3)] })
    const second = start(journal, 101, { phase: "aborted" })
    const view = () => poolOutcomes(store.queries, journal, runner(1), undefined)
    expect(view()).toMatchObject({ change: { tx: first.tx }, lastChange: { tx: second.tx } })
    journal.save({ ...first, pending: [] })
    journal.save(second)
    const expected = view()
    expect(expected).toMatchObject({
      change: null,
      lastChange: { tx: first.tx, outcome: "committed" },
    })
    store.close()
    const reopened = new WorkspaceStore(path)
    resources.defer(() => reopened.close())
    expect(
      poolOutcomes(reopened.queries, new PoolJournal(reopened.queries), runner(1), undefined),
    ).toEqual(expected)
  })

  it("orders finishes by the last required receipt, even across a newer decision and restart", async ({
    journal,
    store,
    path,
    resources,
  }) => {
    const x = start(journal, 100, { phase: "committed", pending: [runner(2)] })
    const handoffs = new PoolHandoffs(store.queries, {
      runner: runner(1),
      atomic: (fn) => journal.atomic(fn),
      context: () => undefined,
      apply: () => {},
      send: async (recipient, page) => ({
        result: "kept",
        tx: page.tx,
        digest: page.digest,
        phase: page.phase,
        slot: page.slot,
        voter: page.by,
        recipient,
        count: page.count,
        hash: page.hash,
      }),
    })
    handoffs.freeze(
      {
        tx: x.tx,
        digest: x.digest,
        slot,
        voter: runner(1),
        recipient: runner(3),
        members: [runner(1), runner(3)],
        survivors: [runner(3)],
      },
      "final",
      [],
    )
    journal.save({ ...x, pending: [] })
    const y = start(journal, 101, { phase: "committed" })
    const view = () => poolOutcomes(store.queries, journal, runner(1), undefined)
    expect(view()).toMatchObject({
      change: { tx: x.tx, phase: "delivering", pending: [{ id: runner(3) }] },
      lastChange: { tx: y.tx, phase: "finished" },
    })
    expect(await handoffs.deliver(x.tx, slot, runner(1), "final")).toMatchObject({ tx: x.tx })
    const expected = view()
    expect(expected).toMatchObject({
      change: null,
      lastChange: { tx: x.tx, phase: "finished" },
      recent: [
        { tx: x.tx, phase: "finished", outcome: "committed" },
        { tx: y.tx, phase: "finished", outcome: "committed" },
      ],
    })
    store.close()
    const reopened = new WorkspaceStore(path)
    resources.defer(() => reopened.close())
    expect(
      poolOutcomes(reopened.queries, new PoolJournal(reopened.queries), runner(1), undefined),
    ).toEqual(expected)
  })

  it("bounds coalesced history independently of outstanding deliveries", ({ journal, store }) => {
    for (let i = 0; i < 34; i++) start(journal, 100 + i, { phase: "committed" })
    for (let i = 0; i < 65; i++)
      start(journal, 200 + i, { phase: "committed", pending: [runner(2)] })
    const lock = start(journal, 300, { phase: "prepared" })
    const { recent, change, lastChange } = poolOutcomes(store.queries, journal, runner(1), lock.tx)
    expect(change?.tx).toBe(lock.tx)
    expect(lastChange?.tx).toBe(id(133))
    expect(recent).toHaveLength(96)
    expect(recent[0]).toMatchObject({ tx: lock.tx, phase: "uncertain", outcome: null })
    expect(recent[1]).toMatchObject({ tx: id(264), phase: "delivering" })
    expect(recent.slice(64).map((row) => row.tx)).toEqual(
      Array.from({ length: 32 }, (_, i) => id(133 - i)),
    )
  })

  it("shows a fenced uncertain transaction without inventing a decision", ({ journal, store }) => {
    const held = start(journal, 100, { phase: "prepared", pending: [runner(3)] })
    expect(poolOutcomes(store.queries, journal, runner(1), held.tx).change).toMatchObject({
      tx: held.tx,
      phase: "uncertain",
      outcome: null,
    })
    expect(poolOutcomes(store.queries, journal, runner(1), id(101)).change?.phase).toBe("prepared")
  })
  it("narrows prepare progress using durable votes while retained routes wait for a decision", ({
    journal,
    store,
  }) => {
    const held = start(journal, 100, { pending: [runner(1), runner(2), runner(3), runner(4)] })
    journal.save({
      ...held,
      phase: "prepared",
      metadata: {
        votes: {
          [runner(1)]: { revokes: { count: 0, hash: digest([]) }, handoff: null },
          [runner(2)]: { revokes: { count: 0, hash: digest([]) }, handoff: null },
        },
      },
    })
    route(store, held, 2)
    expect(
      poolOutcomes(store.queries, journal, runner(1), undefined).change?.pending.map(
        (ref) => ref.id,
      ),
    ).toEqual([runner(3), runner(4)])
  })
  it("projects a 53 losing join through preparation, final handoff and completed recovery", async ({
    journal,
    store,
    path,
    resources,
  }) => {
    const losing = "b".repeat(26)
    const joining = snapshotOf({
      head: { slot: losing, born: 2, founder: runner(5) },
      version: id(55),
      members: [member(5)],
      edges: [],
      drops: 0,
      dropHash: dropHash([]),
    })
    const joined = joinPool({
      destination: snapshot(),
      joining,
      candidate: member(5, true),
      edge: { a: runner(1), b: runner(5), edge: id(14) },
      issuer: runner(1),
      redeemer: runner(5),
      version: id(51),
    })
    journal.install(joining)
    const held = start(journal, 100, {
      plan: joined,
      here: 5,
      phase: "prepared",
      pending: [runner(5)],
      revision: 53,
    })
    const context = {
      tx: held.tx,
      digest: held.digest,
      slot: losing,
      voter: runner(5),
      recipient: runner(5),
      members: [runner(5)],
      survivors: [],
    }
    const handoffs = new PoolHandoffs(store.queries, {
      runner: runner(5),
      atomic: (work) => journal.atomic(work),
      context: () => context,
      apply: () => {},
      send: () => {
        throw new Error("Losing-slot evidence left its input roster.")
      },
    })
    handoffs.freeze(context, "vote", [])
    await handoffs.deliver(held.tx, losing, runner(5), "vote")
    expect(poolOutcomes(store.queries, journal, runner(5), held.tx).change).toMatchObject({
      tx: held.tx,
      action: "join",
      phase: "uncertain",
      target: { id: runner(5) },
      outcome: null,
    })
    journal.atomic(() => {
      handoffs.freeze(context, "final")
      journal.install(joined.after[0])
      journal.save({ ...held, phase: "committed", pending: [] })
    })
    expect(poolOutcomes(store.queries, journal, runner(5), undefined).change).toMatchObject({
      tx: held.tx,
      phase: "delivering",
      pending: [{ id: runner(5) }],
    })
    await handoffs.deliver(held.tx, losing, runner(5), "final")
    store.close()
    const reopened = new WorkspaceStore(path)
    resources.defer(() => reopened.close())
    const recovered = new PoolJournal(reopened.queries)
    expect(recovered.work(held.tx)?.revision).toBe(53)
    expect(poolOutcomes(reopened.queries, recovered, runner(5), undefined)).toMatchObject({
      change: null,
      lastChange: { tx: held.tx, phase: "finished", outcome: "committed" },
    })
    expect(recovered.current()?.roster.head?.slot).toBe(slot)
  })

  it("names the joining runner as the target from its frozen join proposal", ({
    journal,
    store,
  }) => {
    const joining = snapshotOf({
      head: null,
      version: id(55),
      members: [member(5)],
      edges: [],
      drops: 0,
      dropHash: dropHash([]),
    })
    const joined = joinPool({
      destination: snapshot(),
      joining,
      candidate: member(5, true),
      edge: { a: runner(1), b: runner(5), edge: id(14) },
      issuer: runner(1),
      redeemer: runner(5),
      version: id(51),
    })
    start(journal, 100, { plan: joined, phase: "prepared" })
    expect(poolOutcomes(store.queries, journal, runner(1), undefined).change).toMatchObject({
      action: "join",
      target: { id: runner(5), name: "Machine 5" },
    })
  })
  it("keeps committed subtree delivery visible and narrows it after a receipt", ({
    journal,
    store,
  }) => {
    // Use the original chain so the direct bridge covers two indirect descendants.
    const remove = removePool({
      base: snapshot(),
      coordinator: runner(1),
      target: runner(4),
      version: id(51),
    })
    const held = start(journal, 100, { plan: remove, phase: "committed" })
    route(store, held, 2)
    expect(
      poolOutcomes(store.queries, journal, runner(1), undefined).change?.pending.map(
        (ref) => ref.id,
      ),
    ).toEqual([runner(2), runner(3), runner(4)])
    receipt(store, held, 2)
    expect(poolOutcomes(store.queries, journal, runner(1), undefined).change).toMatchObject({
      phase: "delivering",
      outcome: "committed",
      pending: [{ id: runner(2), name: "Machine 2" }],
    })
    void store.queries
      .run`UPDATE tunnel_routes SET payload=${JSON.stringify({ credential: { edge: id(10) }, released: true, cleaned: true })} WHERE tx=${held.tx}`
    const done = poolOutcomes(store.queries, journal, runner(1), undefined)
    expect(done.change).toBeNull()
    expect(done.lastChange).toMatchObject({
      tx: held.tx,
      phase: "finished",
      pending: [],
      outcome: "committed",
    })
  })
  it("requires a committed final handoff acknowledgement even when decision replies have drained", ({
    journal,
    store,
  }) => {
    const held = start(journal, 100, { phase: "committed" })
    void store.queries
      .run`INSERT INTO tunnel_handoffs(tx,slot,by,phase,digest,recipient,count,hash) VALUES(${held.tx},${slot},${runner(1)},'final',${held.digest},${runner(3)},0,${digest([])})`
    expect(poolOutcomes(store.queries, journal, runner(1), undefined).change).toMatchObject({
      phase: "delivering",
      pending: [{ id: runner(3), name: "遠い橋🌿" }],
    })
    void store.queries
      .run`INSERT INTO tunnel_handoff_receipts(tx,slot,voter,recipient,phase,count,hash,digest) VALUES(${held.tx},${slot},${runner(1)},${runner(3)},'final',0,${digest([])},${held.digest})`
    expect(poolOutcomes(store.queries, journal, runner(1), undefined).lastChange?.tx).toBe(held.tx)
  })
  it("does not wait forever for an empty aborted handoff after its safe drain", ({
    journal,
    store,
  }) => {
    const held = start(journal, 100, { phase: "aborted" })
    void store.queries
      .run`INSERT INTO tunnel_handoffs(tx,slot,by,phase,digest,recipient,count,hash) VALUES(${held.tx},${slot},${runner(1)},'final',${held.digest},${runner(3)},0,${digest([])})`
    expect(poolOutcomes(store.queries, journal, runner(1), undefined)).toMatchObject({
      change: null,
      lastChange: { tx: held.tx, phase: "finished", outcome: "aborted" },
    })
  })
  it("retains the final outcome across restart while a new proposal prepares", ({
    journal,
    store,
    path,
    resources,
  }) => {
    start(journal, 100, { phase: "committed" })
    start(journal, 101, { phase: "aborted" })
    start(journal, 102, { phase: "prepared" })
    const expected = poolOutcomes(store.queries, journal, runner(1), undefined)
    store.close()
    const reopened = new WorkspaceStore(path)
    resources.defer(() => reopened.close())
    expect(
      poolOutcomes(reopened.queries, new PoolJournal(reopened.queries), runner(1), undefined),
    ).toEqual(expected)
    expect(expected.lastChange).toMatchObject({ tx: id(101), outcome: "aborted" })
    expect(JSON.stringify(expected)).not.toMatch(/hostKey|seed|credential|digest|publicKey/)
  })
  it("names a split's cut from the coordinator perspective even on the opposite side", ({
    journal,
    store,
  }) => {
    const split = removePool({
      base: snapshot(),
      coordinator: runner(1),
      target: runner(2),
      version: id(51),
      fresh: {
        head: { slot: "b".repeat(26), born: 2, founder: runner(1) },
        version: id(52),
        candidates: [member(1, true)],
      },
    })
    const held = start(journal, 100, {
      plan: split,
      here: 4,
      phase: "committed",
      pending: [runner(2)],
    })
    journal.install(
      split.after.find((s) => s.roster.members.some((m) => m.runnerId === runner(4)))!,
    )
    expect(poolOutcomes(store.queries, journal, runner(4), undefined).change).toMatchObject({
      tx: held.tx,
      action: "split",
      coordinator: { id: runner(1), name: "Machine 1" },
      target: { id: runner(2), name: "Machine 2" },
      cut: [
        { id: runner(3), name: "遠い橋🌿" },
        { id: runner(4), name: "Machine 4" },
      ],
    })
  })
  it("keeps a removed self's durable outcome with no remaining committed roster", ({
    journal,
    store,
  }) => {
    const remove = removePool({
      base: snapshot(),
      coordinator: runner(1),
      target: runner(4),
      version: id(51),
    })
    start(journal, 100, { plan: remove, here: 4, phase: "committed" })
    journal.install(undefined)
    expect(poolOutcomes(store.queries, journal, runner(4), undefined).lastChange).toMatchObject({
      action: "remove",
      target: { id: runner(4), name: "Machine 4" },
      outcome: "committed",
      cut: [],
    })
  })
  it("derives Forget exclusions from its frozen willing set", ({ journal, store }) => {
    const forget = rotatePool({
      base: snapshot(),
      coordinator: runner(1),
      action: "forget",
      keep: [runner(1), runner(2)],
      head: { slot: "b".repeat(26), born: 2, founder: runner(1) },
      version: id(51),
      candidates: [member(1, true), member(2, true)],
    })
    start(journal, 100, { plan: forget, phase: "prepared" })
    expect(poolOutcomes(store.queries, journal, runner(1), undefined).change?.cut).toEqual([
      { id: runner(3), name: "遠い橋🌿" },
      { id: runner(4), name: "Machine 4" },
    ])
  })
  it("ignores departed work for a previous slot after a fresh Forget completes", ({
    journal,
    store,
  }) => {
    start(journal, 100, { departed: true, phase: "committed", pending: [runner(3)] })
    const forget = rotatePool({
      base: snapshot(),
      coordinator: runner(1),
      action: "forget",
      head: { slot: "b".repeat(26), born: 2, founder: runner(1) },
      version: id(51),
      candidates: [1, 2, 3, 4].map((value) => member(value, true)),
    })
    start(journal, 101, { plan: forget, phase: "committed" })
    journal.install(forget.after[0]!)
    expect(poolOutcomes(store.queries, journal, runner(1), undefined)).toMatchObject({
      change: null,
      lastChange: { tx: id(101), action: "forget" },
    })
  })
  it("decodes rosters only for detail rows on repeated reads", ({ journal, store }) => {
    for (let value = 100; value < 124; value++) start(journal, value, { phase: "aborted" })
    start(journal, 124, { phase: "committed", pending: [runner(3)] })
    start(journal, 125, { phase: "prepared" })
    class ReadJournal extends PoolJournal {
      readonly reads: string[] = []
      override work(tx: string): PoolWork | undefined {
        this.reads.push(tx)
        return super.work(tx)
      }
    }
    const reader = new ReadJournal(store.queries)
    const projected = poolOutcomes(store.queries, reader, runner(1), undefined)
    expect(reader.reads).toEqual([id(125), id(123)])
    expect(projected.recent[1]).toMatchObject({
      tx: id(124),
      phase: "delivering",
      outcome: "committed",
    })
    expect(projected.lastChange?.tx).toBe(id(123))
  })
  it("ignores unknown aborts, rejections, compact replay records and future work without parsing them", ({
    journal,
    store,
  }) => {
    const held = start(journal, 100, { phase: "aborted" })
    journal.save({
      ...held,
      tx: id(101),
      digest: proposalDigest(id(101), held.coordinator, held.proposal),
    })
    journal.reject(id(102), runner(1), digest([]))
    const compact = JSON.stringify({
      finished: true,
      record: { unreadable: "private history removed" },
    })
    void store.queries
      .run`INSERT INTO tunnel_work(tx,coordinator,digest,required_revision,phase,graph,decision,pending) VALUES(${id(103)},${runner(1)},${digest([])},52,'committed',${compact},'{"phase":"committed"}','{"runners":[]}')`
    journal.stage(id(104), snapshot())
    void store.queries
      .run`INSERT INTO tunnel_work(tx,coordinator,digest,required_revision,phase,graph,decision,pending) VALUES(${id(104)},${runner(1)},${digest([])},54,'prepared','{"future":true}',NULL,'{"runners":[]}')`
    expect(poolOutcomes(store.queries, journal, runner(1), undefined)).toMatchObject({
      change: null,
      lastChange: { tx: held.tx, outcome: "aborted" },
    })
  })
})

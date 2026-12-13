import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { PoolMember, PoolRoster } from "@novadeck/protocol"

import { describe, expect, it as base } from "../test.js"
import { WorkspaceStore } from "../workspaces/store.js"
import { PoolAutoJoins } from "./auto-joins.js"
import {
  dropHash,
  removePool,
  rotatePool,
  snapshotOf,
  type PoolDrop,
  type PoolSnapshot,
} from "./graph.js"
import { PoolJournal } from "./journal.js"

const id = (value: number): string => {
  const bytes = Buffer.alloc(16)
  bytes.writeUInt32BE(value, 12)
  return bytes.toString("base64url")
}
const runner = (value: number): string =>
  `00000000-0000-4000-8000-${value.toString().padStart(12, "0")}`
const member = (value: number): PoolMember => ({
  runnerId: runner(value),
  member: id(value),
  name: `Machine ${value}`,
  revision: 53,
  hostKey: Buffer.alloc(32, value + 8).toString("base64url"),
})
const snapshot = (
  values: number[],
  edges: PoolRoster["edges"],
  drops: PoolDrop[] = [],
): PoolSnapshot =>
  snapshotOf(
    {
      head: { slot: "a".repeat(26), born: 1, founder: runner(1) },
      version: id(50),
      members: values.map(member),
      edges,
      drops: drops.length,
      dropHash: dropHash(drops),
    },
    drops,
  )
const linked = (store: WorkspaceStore, peer: number, edge = 100 + peer): void =>
  store.links.add({
    runnerId: runner(peer),
    name: `Machine ${peer}`,
    word: `peer-${peer}`,
    createdAt: 1,
    securePair: true,
    reach: { dials: false, keyId: id(edge), secretHash: Buffer.alloc(32, 1) },
  })
const identity = (store: WorkspaceStore, value: number): void => {
  void store.queries.run`INSERT INTO settings(key,value) VALUES('identity.id',${runner(value)})
    ON CONFLICT(key) DO UPDATE SET value=excluded.value`
}
const fresh = {
  head: { slot: "b".repeat(26), born: 2, founder: runner(1) },
  version: id(52),
  candidates: [
    { ...member(1), member: id(201), hostKey: Buffer.alloc(32, 20).toString("base64url") },
  ],
}
const it = base.extend<{ path: string; store: WorkspaceStore; journal: PoolJournal }>({
  path: async ({ resources }, use) => {
    const folder = mkdtempSync(join(tmpdir(), "novadeck-auto-joins-"))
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

describe("durable automatic pool admission exclusions", () => {
  it("fences a removed host's surviving external links before clearing membership and after restart", ({
    store,
    journal,
    path,
    resources,
  }) => {
    identity(store, 2)
    linked(store, 1)
    linked(store, 4) // An ordinary link outside the committed pool and its delivery tree.
    const before = snapshot(
      [1, 2, 3],
      [
        [0, 1, id(10)],
        [0, 2, id(11)],
      ],
    )
    const plan = removePool({
      base: before,
      coordinator: runner(1),
      target: runner(2),
      version: id(51),
    })
    journal.install(before)
    const fences = new PoolAutoJoins(store.queries)
    expect(fences.allowed(runner(4), id(104))).toBe(true)
    journal.atomic(() => {
      fences.decision(plan.before, plan.after, plan.proposal.action)
      expect(journal.current()).toEqual(before)
      expect(fences.allowed(runner(1), id(101))).toBe(false)
      expect(fences.allowed(runner(4), id(104))).toBe(false)
      journal.install(undefined)
    })
    store.close()
    const reopened = new WorkspaceStore(path)
    resources.defer(() => reopened.close())
    const restored = new PoolAutoJoins(reopened.queries)
    restored.restore()
    expect(restored.allowed(runner(4), id(104))).toBe(false)
    reopened.links.reach(
      runner(4),
      { dials: false, keyId: id(204), secretHash: Buffer.alloc(32, 2) },
      true,
    )
    expect(restored.allowed(runner(4), id(204))).toBe(true)
    expect(restored.allowed(runner(4), id(104))).toBe(false)
    restored.restore()
    expect(restored.allowed(runner(4), id(204))).toBe(true)
  })

  it("fences new installed exclusions and never recaptures a fresh invitation on duplicate history", ({
    store,
    journal,
  }) => {
    identity(store, 1)
    linked(store, 2)
    const before = snapshot([1, 2], [[0, 1, id(10)]])
    const plan = removePool({
      base: before,
      coordinator: runner(1),
      target: runner(2),
      version: id(51),
    })
    journal.install(before)
    const fences = new PoolAutoJoins(store.queries)
    journal.stage(id(99), plan.after[0]!)
    expect(fences.allowed(runner(2), id(102))).toBe(true)
    journal.install(plan.after[0])
    expect(fences.allowed(runner(2), id(102))).toBe(false)
    store.links.reach(
      runner(2),
      { dials: false, keyId: id(202), secretHash: Buffer.alloc(32, 2) },
      true,
    )
    journal.install(plan.after[0])
    expect(fences.allowed(runner(2), id(202))).toBe(true)
    expect(journal.current()).toEqual(plan.after[0])
  })

  for (const here of [1, 3])
    it(`retains the split fence on side ${here}, including non-tree links and restart`, ({
      store,
      journal,
      path,
      resources,
    }) => {
      identity(store, here)
      const other = here === 1 ? 3 : 1
      linked(store, other)
      linked(store, 2)
      const before = snapshot(
        [1, 2, 3],
        [
          [0, 1, id(10)],
          [1, 2, id(11)],
        ],
      )
      const plan = removePool({
        base: before,
        coordinator: runner(1),
        target: runner(2),
        version: id(51),
        fresh,
      })
      journal.install(before)
      const fences = new PoolAutoJoins(store.queries)
      journal.atomic(() => {
        fences.decision(plan.before, plan.after, plan.proposal.action)
        expect(journal.current()).toEqual(before)
        journal.install(
          plan.after.find((part) => part.roster.members.some((m) => m.runnerId === runner(here))),
        )
      })
      expect(fences.allowed(runner(other), id(100 + other))).toBe(false)
      expect(fences.allowed(runner(2), id(102))).toBe(here === 3)
      store.close()
      const reopened = new WorkspaceStore(path)
      resources.defer(() => reopened.close())
      const recovered = new PoolAutoJoins(reopened.queries)
      recovered.restore()
      expect(recovered.allowed(runner(other), id(100 + other))).toBe(false)
      expect(new PoolJournal(reopened.queries).current()).toBeDefined()
      reopened.links.reach(
        runner(other),
        { dials: false, keyId: id(300 + other), secretHash: Buffer.alloc(32, 3) },
        true,
      )
      expect(recovered.allowed(runner(other), id(300 + other))).toBe(true)
    })

  it("recognizes dialled credentials and keeps fences out of exported settings", ({
    store,
    journal,
  }) => {
    identity(store, 1)
    linked(store, 2)
    const token = (edge: number): string =>
      `ndl_${id(edge)}_${Buffer.alloc(32, 4).toString("base64url")}`
    store.links.reach(
      runner(2),
      { dials: true, url: "https://example.test", outbound: token(102) },
      true,
    )
    const before = snapshot([1, 2], [[0, 1, id(10)]])
    const plan = removePool({
      base: before,
      coordinator: runner(1),
      target: runner(2),
      version: id(51),
    })
    journal.install(before)
    journal.install(plan.after[0])
    const fences = new PoolAutoJoins(store.queries)
    expect(fences.allowed(runner(2), id(102))).toBe(false)
    store.links.reach(
      runner(2),
      { dials: true, url: "https://example.test", outbound: token(202) },
      true,
    )
    expect(fences.allowed(runner(2), id(202))).toBe(true)
    expect(store.settings.runner()).not.toHaveProperty("pool.auto-joins")
    expect(store.settings.personStamps()).not.toHaveProperty("pool.auto-joins")
    const row = store.queries.get`SELECT value FROM settings WHERE key='pool.auto-joins'`
    expect(JSON.stringify(row)).not.toContain(Buffer.alloc(32, 4).toString("base64url"))
  })

  it("records Forget omissions privately without inventing public exclusions", ({
    store,
    journal,
  }) => {
    identity(store, 1)
    linked(store, 2)
    const before = snapshot([1, 2], [[0, 1, id(10)]])
    const plan = rotatePool({
      base: before,
      coordinator: runner(1),
      action: "forget",
      keep: [runner(1)],
      ...fresh,
    })
    journal.install(before)
    const fences = new PoolAutoJoins(store.queries)
    journal.atomic(() => {
      fences.decision(plan.before, plan.after, plan.proposal.action)
      journal.install(plan.after[0])
    })
    expect(fences.allowed(runner(2), id(102))).toBe(false)
    expect(store.queries.all`SELECT * FROM tunnel_drops`).toEqual([])
  })

  it("upgrades preexisting exclusions once, including a departed host's external links", ({
    store,
    journal,
  }) => {
    identity(store, 2)
    linked(store, 1)
    linked(store, 4)
    const m = member(2)
    void store.queries.run`INSERT INTO tunnel_drops(member,slot,runner_id,host_key,notify_until)
      VALUES(${m.member},${"a".repeat(26)},${m.runnerId},${Buffer.from(m.hostKey!, "base64url")},0)`
    const fences = new PoolAutoJoins(store.queries)
    expect(fences.allowed(runner(4), id(104))).toBe(false)
    journal.atomic(() => fences.restore())
    expect(fences.allowed(runner(1), id(101))).toBe(false)
    expect(fences.allowed(runner(4), id(104))).toBe(false)
    store.links.reach(
      runner(4),
      { dials: false, keyId: id(204), secretHash: Buffer.alloc(32, 2) },
      true,
    )
    fences.restore()
    expect(fences.allowed(runner(4), id(204))).toBe(true)
  })

  it("rolls back fences with the exclusion and preserves fail-closed behavior for corrupt state", ({
    store,
    journal,
  }) => {
    identity(store, 1)
    linked(store, 2)
    const before = snapshot([1, 2], [[0, 1, id(10)]])
    const plan = removePool({
      base: before,
      coordinator: runner(1),
      target: runner(2),
      version: id(51),
    })
    journal.install(before)
    const fences = new PoolAutoJoins(store.queries)
    expect(() =>
      journal.atomic(() => {
        journal.install(plan.after[0])
        throw new Error("rollback")
      }),
    ).toThrow("rollback")
    expect(fences.allowed(runner(2), id(102))).toBe(true)
    expect(journal.current()).toEqual(before)
    void store.queries
      .run`UPDATE settings SET value='{"version":2,"blocked":[]}' WHERE key='pool.auto-joins'`
    expect(fences.allowed(runner(2), id(102))).toBe(false)
    expect(() => fences.restore()).toThrow()
  })
})

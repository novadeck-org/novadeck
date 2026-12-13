import { createECDH, createHash } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { PoolDeviceRevoke, PoolMember } from "@novadeck/protocol"

import { describe, expect, it as base } from "../test.js"
import { WorkspaceStore } from "../workspaces/store.js"
import { digest, dropHash, proposalDigest, snapshotOf } from "./graph.js"
import { PoolJournal, type PoolWork } from "./journal.js"
import { replayHistory } from "./pruning.js"

const slot = "a".repeat(26)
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
  revision: 52,
  hostKey: Buffer.alloc(32, value).toString("base64url"),
})
const snapshot = (version: number) =>
  snapshotOf({
    head: { slot, born: 1, founder: runner(1) },
    version: id(version),
    members: [member(1), member(2)],
    edges: [[0, 1, id(10)]],
    drops: 0,
    dropHash: dropHash([]),
  })
const work = (value: number): PoolWork => {
  const proposal = {
    action: "edge" as const,
    target: null,
    before: [snapshot(50).hash],
    after: [snapshot(51).hash],
    participants: [runner(1), runner(2)],
  }
  return {
    tx: id(value),
    coordinator: runner(1),
    digest: proposalDigest(id(value), runner(1), proposal),
    revision: 52,
    input: id(50),
    phase: "preparing",
    proposal,
    tree: [
      { runnerId: runner(1), parent: null, edge: null },
      { runnerId: runner(2), parent: runner(1), edge: id(10) },
    ],
    pending: [],
    metadata: { votes: "x".repeat(3000) },
  }
}
const it = base.extend<{ path: string; store: WorkspaceStore; journal: PoolJournal }>({
  path: async ({ resources }, use) => {
    const folder = mkdtempSync(join(tmpdir(), "novadeck-pool-pruning-"))
    resources.defer(() => rmSync(folder, { recursive: true, force: true }))
    await use(join(folder, "workspace.sqlite"))
  },
  store: async ({ path, resources }, use) => {
    const store = new WorkspaceStore(path)
    resources.defer(() => store.close())
    void store.queries
      .run`INSERT INTO settings(key,value) VALUES ('identity.id',${runner(1)}) ON CONFLICT(key) DO UPDATE SET value=excluded.value`
    await use(store)
  },
  journal: async ({ store }, use) => {
    await use(new PoolJournal(store.queries))
  },
})
const handoff = (
  store: WorkspaceStore,
  held: PoolWork,
  options: { ack?: boolean; phase?: "vote" | "final"; count?: number } = {},
) => {
  const q = store.queries
  const by = (q.get`SELECT value FROM settings WHERE key='identity.id'` as { value: string }).value
  const phase = options.phase ?? "final"
  const count = options.count ?? 0
  void q.run`INSERT INTO tunnel_handoffs(tx,slot,by,phase,digest,recipient,count,hash) VALUES(${held.tx},${slot},${by},${phase},${held.digest},${runner(2)},${count},${digest([])})`
  if (count === 0)
    void q.run`INSERT INTO tunnel_handoff_pages(tx,slot,by,phase,page_index,digest,count,hash,payload) VALUES(${held.tx},${slot},${by},${phase},0,${held.digest},0,${digest([])},'[]')`
  if (options.ack !== false)
    void q.run`INSERT INTO tunnel_handoff_receipts(tx,slot,voter,recipient,phase,count,hash,digest) VALUES(${held.tx},${slot},${by},${runner(2)},${phase},${count},${digest([])},${held.digest})`
}
const finish = (
  journal: PoolJournal,
  store: WorkspaceStore,
  value: number,
  phase: "committed" | "aborted" = "committed",
  ack = true,
  departed = false,
  revision = 52,
): PoolWork => {
  const held = { ...work(value), revision }
  journal.atomic(() => {
    journal.stage(held.tx, snapshot(50))
    journal.stage(held.tx, snapshot(51))
    journal.begin(held)
    handoff(store, held, { ack })
    const current = departed ? journal.leaveForForget(held.tx) : held
    journal.save({ ...current, phase })
  })
  return { ...held, phase }
}
const age = (journal: PoolJournal, store: WorkspaceStore) => {
  for (let n = 1000; n < 1032; n++) finish(journal, store, n)
}
const route = (
  store: WorkspaceStore,
  held: PoolWork,
  peer = 2,
  options: Record<string, unknown> = {},
) => {
  void store.queries
    .run`INSERT INTO tunnel_routes(tx,edge,peer,slot,member,payload) VALUES(${held.tx},${id(10)},${runner(peer)},${slot},${id(peer)},${JSON.stringify({ credential: { edge: id(10) }, released: true, cleaned: true, ...options })})`
}
const receipt = (store: WorkspaceStore, held: PoolWork, peer = 2, phase = "receipt") => {
  void store.queries
    .run`INSERT INTO tunnel_route_receipts(tx,edge,by,phase,digest) VALUES(${held.tx},${id(10)},${runner(peer)},${phase},${held.digest})`
}
const candidate = (store: WorkspaceStore, tx: string, incarnation = id(99)) => {
  void store.queries
    .run`INSERT INTO tunnel_candidates(tx,member,slot,host_key,payload) VALUES(${tx},${incarnation},${slot},${Buffer.alloc(32, 1)},'{}')`
}

describe("bounded pool transaction history", () => {
  it.for([52, 53])(
    "bounds revision %s rejection and compact replay without evicting an active vote",
    (revision, { journal, store }) => {
      const locked = work(80)
      const held = finish(journal, store, 100, "committed", true, false, revision)
      age(journal, store)
      journal.prune()
      journal.begin(locked)
      const old = journal.finished(held.tx)!
      expect(old.phase).toBe("committed")
      journal.atomic(() => {
        for (let index = 0; index < replayHistory; index++) {
          const tx = id(10000 + index)
          const graph = JSON.stringify({
            finished: true,
            record: { ...old, tx, handoff: old.handoff && { ...old.handoff, tx } },
          })
          void store.queries
            .run`INSERT INTO tunnel_work (tx,coordinator,digest,required_revision,phase,graph,decision,pending)
          VALUES (${tx},${old.coordinator},${old.digest},${old.revision},'committed',${graph},'{"phase":"committed"}','{"runners":[]}')`
        }
        for (let index = 0; index < replayHistory; index++)
          void store.queries
            .run`INSERT INTO tunnel_work (tx,coordinator,digest,required_revision,phase,graph,decision,pending)
          VALUES (${id(20000 + index)},${old.coordinator},${old.digest},52,'aborted','{"rejected":true}','{"phase":"aborted"}','{"runners":[]}')`
        journal.reject(id(20000 + replayHistory), runner(1), old.digest)
      })
      expect(journal.rejected(id(20000))).toBeUndefined()
      expect(journal.rejected(id(20001))).toBeDefined()
      expect(journal.finished(held.tx)).toEqual(old)
      journal.prune()
      expect(journal.finished(held.tx)).toBeUndefined()
      expect(journal.finished(id(10000))).toBeDefined()
      expect(journal.rejected(id(20000 + replayHistory))).toBeDefined()
      expect(journal.locked()?.tx).toBe(locked.tx)
    },
  )
  it("keeps the most recent 32 completions when an old change receives its final acknowledgement late", ({
    journal,
    store,
  }) => {
    const first = finish(journal, store, 100, "committed", false)
    age(journal, store)
    expect(journal.prune()).toBe(0)
    journal.atomic(() => {
      void store.queries
        .run`INSERT INTO tunnel_handoff_receipts(tx,slot,voter,recipient,phase,count,hash,digest)
        VALUES(${first.tx},${slot},${runner(1)},${runner(2)},'final',0,${digest([])},${first.digest})`
      journal.delivered(first.tx)
    })
    expect(journal.prune()).toBe(1)
    expect(journal.work(first.tx)?.digest).toBe(first.digest)
    expect(journal.finished(id(1000))).toMatchObject({ phase: "committed" })
    expect(journal.work(id(1031))).toBeDefined()
  })

  it("evicts compact replay by completion order instead of insertion order", ({
    journal,
    store,
  }) => {
    const held = work(100)
    const record = (tx: string) => ({
      tx,
      coordinator: held.coordinator,
      digest: held.digest,
      revision: 52,
      input: held.input,
      phase: "committed",
      routes: [],
      receipts: [],
    })
    journal.atomic(() => {
      void store.queries
        .run`INSERT INTO tunnel_work(tx,coordinator,digest,required_revision,phase,graph,decision,pending)
        VALUES(${held.tx},${held.coordinator},${held.digest},52,'committed',${JSON.stringify({ finished: true, record: record(held.tx) })},${JSON.stringify({ phase: "committed", completed: replayHistory + 10 })},'{"runners":[]}')`
      for (let index = 0; index < replayHistory; index++) {
        const tx = id(10000 + index)
        void store.queries
          .run`INSERT INTO tunnel_work(tx,coordinator,digest,required_revision,phase,graph,decision,pending)
          VALUES(${tx},${held.coordinator},${held.digest},52,'committed',${JSON.stringify({ finished: true, record: record(tx) })},${JSON.stringify({ phase: "committed", completed: index + 1 })},'{"runners":[]}')`
      }
    })
    journal.prune()
    expect(journal.finished(held.tx)).toBeDefined()
    expect(journal.finished(id(10000))).toBeUndefined()
    expect(journal.finished(id(10000 + replayHistory - 1))).toBeDefined()
  })

  it.for([52, 53])(
    "retains revision %s full terminal changes and exact replay across restart",
    (revision, { journal, store, path, resources }) => {
      const held = finish(journal, store, 100, "committed", true, false, revision)
      route(store, held)
      receipt(store, held)
      candidate(store, held.tx)
      age(journal, store)
      expect(journal.prune()).toBe(1)
      const kept = journal.finished(held.tx)!
      expect(kept).toMatchObject({
        tx: held.tx,
        digest: held.digest,
        phase: "committed",
        revision,
        revokes: { count: 0, hash: digest([]) },
        handoff: { tx: held.tx, phase: "final" },
        routes: [{ runnerId: runner(2), child: true, parent: false }],
      })
      expect(journal.work(held.tx)).toBeUndefined()
      expect(journal.outstanding()).toEqual([])
      expect(
        store.queries
          .all`SELECT tx FROM tunnel_work WHERE coalesce(json_extract(graph,'$.finished'),0) <> 1`,
      ).toHaveLength(32)
      expect(store.queries.all`SELECT tx FROM tunnel_snapshots WHERE tx=${held.tx}
      UNION ALL SELECT tx FROM tunnel_candidates WHERE tx=${held.tx}
      UNION ALL SELECT tx FROM tunnel_handoff_pages WHERE tx=${held.tx}
      UNION ALL SELECT tx FROM tunnel_handoff_receipts WHERE tx=${held.tx}
      UNION ALL SELECT tx FROM tunnel_handoffs WHERE tx=${held.tx}
      UNION ALL SELECT tx FROM tunnel_routes WHERE tx=${held.tx}
      UNION ALL SELECT tx FROM tunnel_route_receipts WHERE tx=${held.tx}`).toEqual([])
      expect(() => journal.begin(held)).toThrow(/conflicts/)
      expect(() => journal.save(held)).toThrow(/conflicts/)
      expect(() => journal.stage(held.tx, snapshot(50))).toThrow(/conflicts/)
      expect(() => journal.reject(held.tx, held.coordinator, held.digest)).toThrow(/conflicts/)
      store.close()
      const reopened = new WorkspaceStore(path)
      resources.defer(() => reopened.close())
      const recovered = new PoolJournal(reopened.queries)
      expect(recovered.finished(held.tx)).toEqual(kept)
      const input = { kind: "receipt" as const, tx: held.tx, digest: held.digest, by: runner(2) }
      expect(recovered.replay(held.tx, runner(2), id(10), input)).toBe(true)
      expect(recovered.replay(held.tx, runner(3), id(10), input)).toBe(false)
      expect(recovered.replay(held.tx, runner(2), id(11), input)).toBe(false)
      expect(recovered.replay(held.tx, runner(2), id(10), { ...input, tx: id(101) })).toBe(false)
      expect(recovered.replay(held.tx, runner(2), id(10), { ...input, digest: digest([1]) })).toBe(
        false,
      )
      expect(recovered.replay(held.tx, runner(2), id(10), { ...input, by: runner(1) })).toBe(false)
      expect(
        recovered.replay(held.tx, runner(2), id(10), {
          kind: "release",
          tx: held.tx,
          digest: held.digest,
        }),
      ).toBe(false)
    },
  )
  it("keeps future 54 work opaque during completion, pruning and receipt replay", ({
    journal,
    store,
  }) => {
    const future = work(100)
    journal.stage(future.tx, snapshot(50))
    void store.queries
      .run`INSERT INTO tunnel_work(tx,coordinator,digest,required_revision,phase,graph,decision,pending)
      VALUES(${future.tx},${future.coordinator},${future.digest},54,'committed','{"future":true}','{"phase":"committed"}','{"runners":[]}')`
    const original = store.queries.get`SELECT * FROM tunnel_work WHERE tx=${future.tx}`
    journal.delivered(future.tx)
    journal.prune({ orphans: true })
    expect(store.queries.get`SELECT * FROM tunnel_work WHERE tx=${future.tx}`).toEqual(original)
    expect(journal.snapshot(future.tx, snapshot(50).hash)).toBeDefined()
    const record = {
      tx: id(101),
      coordinator: future.coordinator,
      digest: future.digest,
      revision: 54,
      input: future.input,
      phase: "committed",
      routes: [
        { runnerId: runner(2), edge: id(10), slot, member: id(2), parent: false, child: true },
      ],
      receipts: [{ edge: id(10), by: runner(2), phase: "receipt" }],
    }
    void store.queries
      .run`INSERT INTO tunnel_work(tx,coordinator,digest,required_revision,phase,graph,decision,pending)
      VALUES(${record.tx},${record.coordinator},${record.digest},54,'committed',${JSON.stringify({ finished: true, record })},'{"phase":"committed"}','{"runners":[]}')`
    expect(
      journal.replay(record.tx, runner(2), id(10), {
        kind: "receipt",
        tx: record.tx,
        digest: record.digest,
        by: runner(2),
      }),
    ).toBe(false)
    journal.prune()
    expect(
      store.queries.get`SELECT required_revision FROM tunnel_work WHERE tx=${record.tx}`
        ?.required_revision,
    ).toBe(54)
  })

  it("retains 53 work until its final handoff receipt and preserves its floor after the late finish", ({
    journal,
    store,
  }) => {
    const held = finish(journal, store, 100, "committed", false, false, 53)
    route(store, held)
    age(journal, store)
    expect(journal.prune()).toBe(0)
    expect(journal.work(held.tx)?.revision).toBe(53)
    journal.atomic(() => {
      void store.queries
        .run`INSERT INTO tunnel_handoff_receipts(tx,slot,voter,recipient,phase,count,hash,digest)
        VALUES(${held.tx},${slot},${runner(1)},${runner(2)},'final',0,${digest([])},${held.digest})`
      journal.delivered(held.tx)
    })
    expect(journal.prune()).toBe(1)
    expect(journal.work(held.tx)?.revision).toBe(53)
    expect(journal.finished(id(1000))).toBeDefined()
    for (let value = 2000; value < 2032; value++) finish(journal, store, value)
    journal.prune()
    expect(journal.finished(held.tx)).toMatchObject({
      revision: 53,
      digest: held.digest,
      handoff: { tx: held.tx, digest: held.digest, phase: "final" },
    })
  })

  it("allows only a saved inbound release from the fixed parent", ({ journal, store }) => {
    void store.queries.run`UPDATE settings SET value=${runner(2)} WHERE key='identity.id'`
    const held = finish(journal, store, 100)
    route(store, held, 1)
    receipt(store, held, 1, "release")
    age(journal, store)
    expect(journal.prune()).toBe(1)
    expect(
      journal.replay(held.tx, runner(1), id(10), {
        kind: "release",
        tx: held.tx,
        digest: held.digest,
      }),
    ).toBe(true)
    expect(
      journal.replay(held.tx, runner(1), id(10), {
        kind: "receipt",
        tx: held.tx,
        digest: held.digest,
        by: runner(1),
      }),
    ).toBe(false)
  })
  it("preserves decisions, uncertain votes, unacknowledged handoffs and uncleaned routes", ({
    journal,
    store,
  }) => {
    const pending = finish(journal, store, 100)
    journal.save({ ...pending, pending: [runner(2)] })
    const missing = finish(journal, store, 101, "committed", false)
    const unclean = finish(journal, store, 102)
    route(store, unclean, 2, { cleaned: false })
    const unreleased = finish(journal, store, 103)
    route(store, unreleased, 2, { released: false })
    const left = finish(journal, store, 104, "committed", true, true)
    age(journal, store)
    const live = work(105)
    journal.begin(live)
    journal.stage(live.tx, snapshot(50))
    journal.save({ ...live, phase: "prepared" })
    expect(journal.prune()).toBe(0)
    for (const held of [pending, missing, unclean, unreleased, left, live])
      expect(journal.work(held.tx)).toBeDefined()
    expect(journal.locked()?.tx).toBe(live.tx)
  })
  it("keeps scoped cut notice and credentials until the exact removed link disappears", ({
    journal,
    store,
  }) => {
    const held = finish(journal, store, 100)
    route(store, held, 2, { cut: true, notice: { tx: held.tx } })
    void store.queries
      .run`INSERT INTO links(runner_id,name,word,key_id,secret_hash,created_at,removed_at) VALUES(${runner(2)},'peer','peer',${id(10)},${Buffer.alloc(32)},1,2)`
    age(journal, store)
    expect(journal.prune()).toBe(0)
    void store.queries.run`UPDATE links SET key_id=${id(11)} WHERE runner_id=${runner(2)}`
    expect(journal.prune()).toBe(1)
  })
  it("compacts a drained unchanged-input abort without inventing a handoff receipt", ({
    journal,
    store,
  }) => {
    journal.install(snapshot(50))
    const held = finish(journal, store, 100, "aborted", false)
    handoff(store, held, { phase: "vote", ack: false })
    age(journal, store)
    expect(journal.prune()).toBe(1)
    expect(journal.finished(held.tx)).toMatchObject({ phase: "aborted", revokes: { count: 0 } })
    expect(journal.finished(held.tx)?.handoff).toBeUndefined()
  })
  it("preserves a missing abort receipt if input changed or a real revoke is still pending", ({
    journal,
    store,
  }) => {
    journal.install(snapshot(51))
    const held = finish(journal, store, 100, "aborted", false)
    handoff(store, held, { phase: "vote", ack: false })
    age(journal, store)
    expect(journal.prune()).toBe(0)
    journal.install(snapshot(50))
    void store.queries
      .run`INSERT INTO tunnel_pending(peer,slot,id,kind,payload) VALUES(${runner(2)},${slot},${id(88)},'revoke','{}')`
    expect(journal.prune()).toBe(0)
    void store.queries.run`DELETE FROM tunnel_pending`
    expect(journal.prune()).toBe(1)
  })
  it("keeps a departure marker until a fresh input replaces fully drained decided work", ({
    journal,
    store,
  }) => {
    const held = finish(journal, store, 100, "committed", true, true)
    age(journal, store)
    expect(journal.prune()).toBe(0)
    journal.install(snapshot(50))
    expect(journal.prune()).toBe(0)
    journal.install(snapshot(51))
    expect(journal.prune()).toBe(1)
    expect(journal.outstanding()).toEqual([])
    expect(journal.finished(held.tx)?.phase).toBe("committed")
  })
  it("rolls back the tombstone and deletions together on storage failure", ({ journal, store }) => {
    const held = finish(journal, store, 100)
    age(journal, store)
    void store.queries
      .run`CREATE TRIGGER fail_prune BEFORE DELETE ON tunnel_snapshots BEGIN SELECT RAISE(ABORT,'disk failed'); END`
    expect(() => journal.prune()).toThrow(/disk failed/)
    expect(journal.finished(held.tx)).toBeUndefined()
    expect(journal.work(held.tx)).toBeDefined()
    expect(journal.snapshot(held.tx, snapshot(50).hash)).toBeDefined()
  })
})

describe("abandoned pool staging", () => {
  it("discards rejected snapshots while retaining the rejection and live votes", ({
    journal,
    store,
  }) => {
    const rejected = work(100)
    journal.stage(rejected.tx, snapshot(50))
    candidate(store, rejected.tx)
    journal.reject(rejected.tx, rejected.coordinator, rejected.digest)
    expect(journal.discard(rejected.tx)).toBe(true)
    expect(journal.snapshot(rejected.tx, snapshot(50).hash)).toBeUndefined()
    expect(journal.rejected(rejected.tx)?.digest).toBe(rejected.digest)
    const live = work(101)
    journal.begin(live)
    journal.stage(live.tx, snapshot(50))
    candidate(store, live.tx)
    expect(journal.discard(live.tx)).toBe(false)
    expect(journal.snapshot(live.tx, snapshot(50).hash)).toBeDefined()
  })
  it("sweeps only orphan staging at boot and retains installed candidate private keys", ({
    journal,
    store,
  }) => {
    journal.stage(id(100), snapshot(50))
    candidate(store, id(100), id(1))
    journal.install(snapshot(50))
    journal.stage(id(101), snapshot(50))
    candidate(store, id(101))
    journal.stage(id(102), snapshot(50))
    handoff(store, work(102), { ack: false })
    journal.prune()
    expect(journal.snapshot(id(101), snapshot(50).hash)).toBeDefined()
    journal.prune({ orphans: true })
    expect(journal.snapshot(id(100), snapshot(50).hash)).toBeUndefined()
    expect(journal.snapshot(id(101), snapshot(50).hash)).toBeUndefined()
    expect(journal.snapshot(id(102), snapshot(50).hash)).toBeDefined()
    expect(store.queries.all`SELECT member FROM tunnel_candidates`).toEqual([{ member: id(1) }])
  })
  it("retains an installed candidate through history compaction and reboot", ({
    journal,
    store,
    path,
    resources,
  }) => {
    const held = finish(journal, store, 100)
    candidate(store, held.tx, id(1))
    journal.install(snapshot(51))
    age(journal, store)
    expect(journal.prune()).toBe(1)
    store.close()
    const reopened = new WorkspaceStore(path)
    resources.defer(() => reopened.close())
    new PoolJournal(reopened.queries).prune({ orphans: true })
    expect(reopened.queries.all`SELECT member FROM tunnel_candidates WHERE tx=${held.tx}`).toEqual([
      { member: id(1) },
    ])
  })
})

const revokeHistory = (store: WorkspaceStore) => {
  const records: PoolDeviceRevoke[] = []
  for (let n = 0; n < 264; n++) {
    const ecdh = createECDH("prime256v1")
    const seed = Buffer.alloc(32)
    seed.writeUInt32BE(n + 1, 28)
    ecdh.setPrivateKey(seed)
    const publicKey = ecdh.getPublicKey()
    const deviceId = createHash("sha256")
      .update(publicKey)
      .digest()
      .subarray(0, 16)
      .toString("base64url")
    const record: PoolDeviceRevoke = {
      revoke: true,
      device: { id: deviceId, name: `Device ${n}` },
      key: {
        kind: "revoke",
        slot,
        origin: "https://phone.example",
        epoch: id(500),
        publicKey: publicKey.toString("base64url"),
        pairedBy: runner(1),
      },
    }
    records.push(record)
    void store.queries
      .run`INSERT INTO tunnel_revokes(slot,id,payload) VALUES(${slot},${deviceId},${JSON.stringify(record)})`
    if (n !== 1)
      void store.queries
        .run`INSERT INTO devices(id,name,created_at,revoked_at,public_key,origin,key_slot,key_epoch,paired_by) VALUES(${deviceId},${record.device.name},1,2,${publicKey},${record.key.origin},${slot},${record.key.epoch},${n === 2 ? runner(2) : runner(1)})`
  }
  return records
}
describe("bounded delivered revoke history", () => {
  it("retains pending, sole and different-provenance revokes plus the global rowid high-water", ({
    journal,
    store,
  }) => {
    const records = revokeHistory(store)
    void store.queries
      .run`INSERT INTO tunnel_pending(peer,slot,id,kind,payload) VALUES(${runner(2)},${slot},${records[0]!.device.id},'revoke',${JSON.stringify(records[0])})`
    const highest = store.queries.get`SELECT max(rowid) AS value FROM tunnel_revokes`
    journal.prune()
    expect(store.queries.all`SELECT id FROM tunnel_revokes WHERE slot=${slot}`).toHaveLength(259)
    for (const index of [0, 1, 2, 263])
      expect(
        store.queries.get`SELECT 1 FROM tunnel_revokes WHERE id=${records[index]!.device.id}`,
      ).toBeDefined()
    expect(
      store.queries.get`SELECT 1 FROM tunnel_revokes WHERE id=${records[3]!.device.id}`,
    ).toBeUndefined()
    expect(store.queries.get`SELECT max(rowid) AS value FROM tunnel_revokes`).toEqual(highest)
  })
  it("does not pin history behind the most recent 32 acknowledged finished changes", ({
    journal,
    store,
  }) => {
    revokeHistory(store)
    age(journal, store)
    expect(journal.prune()).toBe(0)
    expect(store.queries.all`SELECT id FROM tunnel_revokes`).toHaveLength(258)
  })
  it("retains all revokes while a vote cutoff or orphan handoff can still need them", ({
    journal,
    store,
  }) => {
    revokeHistory(store)
    handoff(store, work(100), { phase: "vote", ack: false })
    journal.prune()
    expect(store.queries.all`SELECT id FROM tunnel_revokes`).toHaveLength(264)
  })
})

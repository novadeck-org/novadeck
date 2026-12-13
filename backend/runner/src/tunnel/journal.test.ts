import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { PoolMember, PoolProposal } from "@novadeck/protocol"

import { describe, expect, it as base } from "../test.js"
import { WorkspaceStore } from "../workspaces/store.js"
import { dropHash, proposalDigest, snapshotOf, type PoolDrop, type PoolSnapshot } from "./graph.js"
import { PoolJournal, type PoolWork } from "./journal.js"

const id = (value: number): string => {
  const bytes = Buffer.alloc(16)
  bytes.writeUInt32BE(value, 12)
  return bytes.toString("base64url")
}
const runner = (value: number): string =>
  `00000000-0000-4000-8000-${value.toString().padStart(12, "0")}`
const key = (value: number): string => {
  const bytes = Buffer.alloc(32)
  bytes.writeUInt32LE(value + 9)
  return bytes.toString("base64url")
}
const member = (value: number): PoolMember => ({
  runnerId: runner(value),
  member: id(value),
  name: `Machine ${value}`,
  revision: 52,
  hostKey: key(value),
})
const snapshot = (
  version: number,
  options: { slot?: string | null; drops?: PoolDrop[] } = {},
): PoolSnapshot => {
  const slot = options.slot === undefined ? "a".repeat(26) : options.slot
  const drops = options.drops ?? []
  return snapshotOf(
    {
      head: slot === null ? null : { slot, born: 1, founder: runner(1) },
      version: id(version),
      members: [member(1), member(2)],
      edges: [[0, 1, id(10)]],
      drops: drops.length,
      dropHash: dropHash(drops),
    },
    drops,
  )
}
const work = (value = 100): PoolWork => {
  const before = snapshot(50)
  const after = snapshot(51)
  const proposal: PoolProposal = {
    action: "edge",
    target: null,
    before: [before.hash],
    after: [after.hash],
    participants: [runner(1), runner(2)],
  }
  return {
    tx: id(value),
    coordinator: runner(1),
    digest: proposalDigest(id(value), runner(1), proposal),
    revision: 52,
    input: before.roster.version,
    phase: "preparing",
    proposal,
    tree: [
      { runnerId: runner(1), parent: null, edge: null },
      { runnerId: runner(2), parent: runner(1), edge: id(10) },
    ],
    pending: [runner(2)],
    metadata: { before: before.hash, after: after.hash },
  }
}
const it = base.extend<{ path: string; store: WorkspaceStore; journal: PoolJournal }>({
  path: async ({ resources }, use) => {
    const folder = mkdtempSync(join(tmpdir(), "novadeck-pool-journal-"))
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

describe("the durable pool change journal", () => {
  it("retains an irreversible departure across rollback, a new lock, late decisions and restart", ({
    store,
    path,
    journal,
    resources,
  }) => {
    journal.begin(work())
    expect(() =>
      journal.atomic(() => {
        journal.leaveForForget(id(100))
        throw new Error("Forget rolled back.")
      }),
    ).toThrow("Forget rolled back.")
    expect(journal.locked()?.tx).toBe(id(100))
    expect(journal.work(id(100))?.metadata.leftForForget).toBeUndefined()
    const departed = journal.leaveForForget(id(100))
    expect(journal.locked()).toBeUndefined()
    expect(departed.metadata.leftForForget).toBe(true)
    expect(() => journal.save({ ...departed, metadata: {} })).toThrow(/conflicts/)
    journal.begin(work(101))
    journal.leaveForForget(id(100))
    journal.save({ ...departed, phase: "committed", pending: [] })
    expect(journal.locked()?.tx).toBe(id(101))
    store.close()
    const reopened = new WorkspaceStore(path)
    resources.defer(() => reopened.close())
    const recovered = new PoolJournal(reopened.queries)
    expect(recovered.locked()?.tx).toBe(id(101))
    expect(recovered.outstanding().map((record) => record.tx)).toEqual([id(100), id(101)])
    expect(recovered.work(id(100))?.metadata.leftForForget).toBe(true)
  })

  it("keeps one input locked through prepare and restart, and retains decisions until delivery", ({
    store,
    path,
    journal,
    resources,
  }) => {
    const started = work()
    journal.begin(started)
    journal.stage(started.tx, snapshot(50))
    journal.stage(started.tx, snapshot(51))
    journal.save({
      ...started,
      phase: "prepared",
      metadata: { ...started.metadata, vote: "durable" },
    })
    expect(journal.locked()?.phase).toBe("prepared")
    expect(() => journal.begin(started)).toThrow(/conflicts/)
    expect(() => journal.begin(work(101))).toThrow(/conflicts/)
    store.close()
    const reopened = new WorkspaceStore(path)
    resources.defer(() => reopened.close())
    const recovered = new PoolJournal(reopened.queries)
    const prepared = recovered.work(started.tx)!
    expect(recovered.locked()).toEqual(prepared)
    expect(prepared.metadata.vote).toBe("durable")
    expect(recovered.outstanding()).toEqual([prepared])
    expect(recovered.snapshot(started.tx, snapshot(51).hash)).toEqual(snapshot(51))
    recovered.save({ ...prepared, phase: "committed" })
    expect(recovered.locked()).toBeUndefined()
    expect(recovered.outstanding().map(({ phase }) => phase)).toEqual(["committed"])
    reopened.close()
    const again = new WorkspaceStore(path)
    resources.defer(() => again.close())
    const finished = new PoolJournal(again.queries)
    const committed = finished.work(started.tx)!
    expect(committed.phase).toBe("committed")
    finished.save({ ...committed, pending: [] })
    expect(finished.outstanding()).toEqual([])
    expect(finished.work(started.tx)?.phase).toBe("committed")
    expect(() => finished.begin(started)).toThrow(/conflicts/)
    finished.begin(work(101))
    expect(finished.locked()?.tx).toBe(id(101))
  })

  it("marks a committed change complete only after its exact final receipt and all replies", ({
    journal,
    store,
  }) => {
    const held = work()
    journal.begin(held)
    void store.queries.run`INSERT INTO tunnel_handoffs(tx,slot,by,phase,digest,recipient,count,hash)
      VALUES(${held.tx},${"a".repeat(26)},${runner(1)},'final',${held.digest},${runner(2)},1,${dropHash([])})`
    journal.save({ ...held, phase: "committed", pending: [] })
    const completed = () =>
      store.queries
        .get`SELECT json_extract(decision,'$.completed') AS value FROM tunnel_work WHERE tx=${held.tx}`
        ?.value
    expect(completed()).toBeNull()
    void store.queries
      .run`INSERT INTO tunnel_handoff_receipts(tx,slot,voter,recipient,phase,count,hash,digest)
      VALUES(${held.tx},${"a".repeat(26)},${runner(1)},${runner(2)},'final',0,${dropHash([])},${held.digest})`
    journal.delivered(held.tx)
    expect(completed()).toBeNull()
    journal.atomic(() => {
      void store.queries.run`DELETE FROM tunnel_handoff_receipts WHERE tx=${held.tx}`
      void store.queries
        .run`INSERT INTO tunnel_handoff_receipts(tx,slot,voter,recipient,phase,count,hash,digest)
        VALUES(${held.tx},${"a".repeat(26)},${runner(1)},${runner(2)},'final',1,${dropHash([])},${held.digest})`
      journal.delivered(held.tx)
    })
    expect(completed()).toBeTypeOf("number")
    journal.save({ ...held, phase: "committed", pending: [runner(2)] })
    expect(completed()).toBeNull()
    journal.save({ ...held, phase: "committed", pending: [] })
    expect(completed()).toBeTypeOf("number")
    const order = completed()
    journal.delivered(held.tx)
    expect(completed()).toBe(order)
  })

  it("preserves a 53 vote and exact decision identity across restart without changing its floor", ({
    journal,
    store,
    path,
    resources,
  }) => {
    const held = { ...work(), revision: 53 }
    journal.begin(held)
    journal.stage(held.tx, snapshot(50))
    journal.stage(held.tx, snapshot(51))
    journal.save({ ...held, phase: "prepared" })
    store.close()
    const reopened = new WorkspaceStore(path)
    resources.defer(() => reopened.close())
    const recovered = new PoolJournal(reopened.queries)
    const vote = recovered.locked()!
    expect(vote).toMatchObject({
      revision: 53,
      phase: "prepared",
      digest: held.digest,
      input: held.input,
    })
    expect(recovered.snapshot(vote.tx, held.proposal.before[0]!)).toEqual(snapshot(50))
    expect(() => recovered.save({ ...vote, revision: 52 })).toThrow(/conflicts/)
    expect(() => recovered.save({ ...vote, revision: 54 })).toThrow(/conflicts/)
    recovered.save({ ...vote, phase: "committed", pending: [] })
    expect(recovered.work(vote.tx)).toMatchObject({
      revision: 53,
      phase: "committed",
      digest: held.digest,
    })
    expect(
      reopened.queries.get`SELECT required_revision FROM tunnel_work WHERE tx=${vote.tx}`
        ?.required_revision,
    ).toBe(53)
  })

  it("cannot change a transaction's identities, input, proposal, tree or terminal decision", ({
    journal,
  }) => {
    const held = work()
    journal.begin(held)
    for (const change of [
      { coordinator: runner(2) },
      { digest: snapshot(60).hash },
      { revision: 53 },
      { input: id(90) },
      { proposal: { ...held.proposal, after: [snapshot(60).hash] } },
      { tree: held.tree.toReversed() },
    ])
      expect(() => journal.save({ ...held, ...change })).toThrow(/conflicts/)
    journal.save({ ...held, phase: "prepared" })
    expect(() => journal.save(held)).toThrow(/conflicts/)
    journal.save({ ...held, phase: "aborted" })
    expect(journal.locked()).toBeUndefined()
    expect(() => journal.save({ ...held, phase: "committed" })).toThrow(/conflicts/)
    expect(() => journal.save(held)).toThrow(/conflicts/)
    journal.save({ ...held, phase: "aborted", pending: [] })
    expect(journal.work(held.tx)?.phase).toBe("aborted")
  })

  it("records an explicit unknown abort without claiming or releasing another change's lock", ({
    journal,
  }) => {
    const held = work()
    journal.begin(held)
    const unknown = work(101)
    expect(() => journal.save(unknown)).toThrow(/conflicts/)
    journal.save({ ...unknown, phase: "aborted" })
    expect(journal.work(unknown.tx)?.phase).toBe("aborted")
    expect(journal.locked()).toEqual(held)
    expect(journal.outstanding().map(({ tx }) => tx)).toEqual([held.tx, unknown.tx])
  })

  it.for([52, 53])(
    "keeps rejection revision %s exact across repeated delivery and restart",
    (revision, { journal, store, path, resources }) => {
      const held = work()
      const rejected = work(101)
      journal.begin(held)
      journal.reject(rejected.tx, rejected.coordinator, rejected.digest, revision)
      journal.reject(rejected.tx, rejected.coordinator, rejected.digest, revision)
      const expected = {
        tx: rejected.tx,
        coordinator: rejected.coordinator,
        digest: rejected.digest,
        revision,
      }
      expect(journal.rejected(rejected.tx)).toEqual(expected)
      expect(
        store.queries.get`SELECT required_revision FROM tunnel_work WHERE tx=${rejected.tx}`
          ?.required_revision,
      ).toBe(revision)
      expect(() =>
        journal.reject(
          rejected.tx,
          rejected.coordinator,
          rejected.digest,
          revision === 53 ? 52 : 53,
        ),
      ).toThrow(/conflicts/)
      expect(journal.locked()?.tx).toBe(held.tx)
      store.close()
      const reopened = new WorkspaceStore(path)
      resources.defer(() => reopened.close())
      const recovered = new PoolJournal(reopened.queries)
      recovered.prune({ orphans: true })
      expect(recovered.rejected(rejected.tx)).toEqual(expected)
      expect(() => recovered.begin(rejected)).toThrow(/conflicts/)
      expect(recovered.locked()?.tx).toBe(held.tx)
    },
  )

  it("rejects invalid rejection floors without writing a partial replay row", ({ journal }) => {
    const rejected = work(101)
    for (const revision of [0, 1.5, Number.MAX_SAFE_INTEGER + 1])
      expect(() =>
        journal.reject(rejected.tx, rejected.coordinator, rejected.digest, revision),
      ).toThrow()
    expect(journal.rejected(rejected.tx)).toBeUndefined()
    expect(journal.work(rejected.tx)).toBeUndefined()
    expect(journal.locked()).toBeUndefined()
  })

  it("persists an early abort without inventing a proposal, and rejects late prepare after restart", ({
    journal,
    store,
    path,
    resources,
  }) => {
    const held = work()
    const rejected = work(101)
    journal.begin(held)
    journal.reject(rejected.tx, rejected.coordinator, rejected.digest)
    journal.reject(rejected.tx, rejected.coordinator, rejected.digest)
    expect(journal.rejected(rejected.tx)).toEqual({
      tx: rejected.tx,
      coordinator: rejected.coordinator,
      digest: rejected.digest,
      revision: 52,
    })
    expect(journal.work(rejected.tx)).toBeUndefined()
    expect(journal.locked()).toEqual(held)
    expect(journal.outstanding()).toEqual([held])
    expect(() => journal.reject(rejected.tx, runner(2), rejected.digest)).toThrow(/conflicts/)
    expect(() => journal.reject(rejected.tx, rejected.coordinator, snapshot(80).hash)).toThrow(
      /conflicts/,
    )
    expect(() => journal.reject(held.tx, held.coordinator, held.digest)).toThrow(/conflicts/)
    store.close()
    const reopened = new WorkspaceStore(path)
    resources.defer(() => reopened.close())
    const recovered = new PoolJournal(reopened.queries)
    recovered.save({ ...held, phase: "aborted", pending: [] })
    expect(recovered.locked()).toBeUndefined()
    expect(() => recovered.begin(rejected)).toThrow(/conflicts/)
    expect(() => recovered.save({ ...rejected, phase: "aborted" })).toThrow(/conflicts/)
    expect(recovered.rejected(rejected.tx)?.digest).toBe(rejected.digest)
    expect(recovered.outstanding()).toEqual([])
  })

  it("rolls back a competing connection's failed write without disturbing the committed lock", ({
    journal,
    path,
    resources,
  }) => {
    const other = new WorkspaceStore(path)
    resources.defer(() => other.close())
    other["database"].exec("PRAGMA busy_timeout = 1")
    const contender = new PoolJournal(other.queries)
    journal.atomic(() => {
      journal.begin(work())
      expect(() => contender.begin(work(101))).toThrow(/locked|busy/i)
      expect(contender.work(id(101))).toBeUndefined()
    })
    expect(contender.locked()?.tx).toBe(id(100))
    expect(() => contender.begin(work(101))).toThrow(/conflicts/)
    journal.save({ ...work(), phase: "aborted" })
    contender.begin(work(101))
    expect(journal.locked()?.tx).toBe(id(101))
  })

  it("rolls back nested writes and effects while running successful effects only after outer commit", ({
    journal,
    store,
    path,
    resources,
  }) => {
    const observer = new WorkspaceStore(path)
    resources.defer(() => observer.close())
    const seen: string[] = []
    journal.atomic(() => {
      journal.begin(work())
      journal.afterCommit(() => {
        expect(new PoolJournal(observer.queries).locked()?.tx).toBe(id(100))
        seen.push("outer")
      })
      expect(() =>
        journal.atomic(() => {
          void store.queries.run`INSERT INTO settings (key, value) VALUES ('rolled-back', 'yes')`
          journal.afterCommit(() => seen.push("discarded"))
          throw new Error("inner failed")
        }),
      ).toThrow("inner failed")
      journal.atomic(() => {
        journal.afterCommit(() => seen.push("inner"))
        void store.queries.run`INSERT INTO settings (key, value) VALUES ('committed', 'yes')`
      })
      expect(seen).toEqual([])
      expect(new PoolJournal(observer.queries).locked()).toBeUndefined()
    })
    expect(seen).toEqual(["outer", "inner"])
    expect(store.queries.get`SELECT value FROM settings WHERE key = 'rolled-back'`).toBeUndefined()
    expect(observer.queries.get`SELECT value FROM settings WHERE key = 'committed'`).toEqual({
      value: "yes",
    })
    expect(() =>
      journal.atomic(() => {
        journal.save({ ...work(), phase: "aborted" })
        journal.afterCommit(() => seen.push("failed outer"))
        throw new Error("outer failed")
      }),
    ).toThrow("outer failed")
    expect(journal.locked()?.phase).toBe("preparing")
    expect(seen).toEqual(["outer", "inner"])
  })

  it("commits before effects and attempts remaining effects when an effect fails", ({
    journal,
  }) => {
    let last = false
    expect(() =>
      journal.atomic(() => {
        journal.begin(work())
        journal.afterCommit(() => {
          throw new Error("network unavailable")
        })
        journal.afterCommit(() => {
          last = true
        })
      }),
    ).toThrow(/after commit/)
    expect(last).toBe(true)
    expect(journal.locked()?.tx).toBe(id(100))
    journal.afterCommit(() => {
      last = false
    })
    expect(last).toBe(false)
  })

  it("does not leave a partial work row or lock after a storage constraint fails", ({
    journal,
  }) => {
    expect(() => journal.begin({ ...work(), metadata: { tooLarge: "é".repeat(100_000) } })).toThrow(
      /CHECK/,
    )
    expect(journal.work(id(100))).toBeUndefined()
    expect(journal.locked()).toBeUndefined()
    journal.begin(work())
    expect(journal.locked()?.tx).toBe(id(100))
    expect(() => journal.atomic(() => Promise.resolve())).toThrow(/synchronous/)
  })

  it("keeps exact staged and committed snapshots, known edge direction and every historical drop", ({
    journal,
    store,
    path,
    resources,
  }) => {
    const drop: PoolDrop = {
      slot: "a".repeat(26),
      member: id(8),
      runnerId: runner(8),
      hostKey: key(8),
    }
    const first = snapshot(50, { drops: [drop] })
    journal.stage(id(100), first)
    journal.stage(id(100), first)
    journal.install(first)
    expect(journal.current()).toEqual(first)
    // The local credential knows its issuer/redeemer direction, independent of wire indexes.
    void store.queries.run`UPDATE tunnel_edges SET a = ${id(2)}, b = ${id(1)}`
    const next = snapshot(51, { drops: [drop] })
    journal.install(next)
    expect(store.queries.get`SELECT a, b FROM tunnel_edges`).toMatchObject({ a: id(2), b: id(1) })
    expect(() => journal.install(snapshot(52))).toThrow(/conflicts/)
    expect(journal.current()).toEqual(next)
    const rotated = snapshot(53, { slot: "b".repeat(26) })
    journal.install(rotated)
    expect(journal.current()).toEqual(rotated)
    expect(store.queries.all`SELECT member FROM tunnel_drops`).toEqual([{ member: id(8) }])
    store.close()
    const reopened = new WorkspaceStore(path)
    resources.defer(() => reopened.close())
    const recovered = new PoolJournal(reopened.queries)
    expect(recovered.current()).toEqual(rotated)
    expect(recovered.snapshot(id(100), first.hash)).toEqual(first)
    recovered.install(undefined)
    expect(recovered.current()).toBeUndefined()
    expect(reopened.queries.all`SELECT * FROM tunnel_members`).toEqual([])
    expect(reopened.queries.all`SELECT * FROM tunnel_edges`).toEqual([])
    expect(reopened.queries.all`SELECT member FROM tunnel_drops`).toEqual([{ member: id(8) }])
    const unconfigured = snapshot(54, { slot: null })
    recovered.install(unconfigured)
    expect(recovered.current()).toEqual(unconfigured)
    expect(reopened.queries.all`SELECT * FROM tunnel_members`).toEqual([])
    expect(reopened.queries.get`SELECT * FROM tunnel`).toBeUndefined()
  })

  it("never stages foreign drops into the current graph and rolls graph installation back whole", ({
    journal,
    store,
  }) => {
    const first = snapshot(50)
    journal.install(first)
    const foreign = snapshot(51, {
      slot: "b".repeat(26),
      drops: [
        {
          slot: "b".repeat(26),
          member: id(8),
          runnerId: runner(8),
          hostKey: key(8),
        },
      ],
    })
    journal.stage(id(100), foreign)
    expect(journal.current()).toEqual(first)
    expect(store.queries.all`SELECT * FROM tunnel_drops`).toEqual([])
    expect(() => journal.stage(id(100), { ...foreign, hash: first.hash })).toThrow()
    expect(() =>
      journal.atomic(() => {
        journal.install(foreign)
        journal.afterCommit(() => {
          throw new Error("must be discarded")
        })
        throw new Error("decision failed")
      }),
    ).toThrow("decision failed")
    expect(journal.current()).toEqual(first)
    expect(store.queries.all`SELECT * FROM tunnel_drops`).toEqual([])
  })
})

import { createECDH } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  linkTunnelAnswer,
  type LinkTunnelAnswer,
  type PoolDeviceRevoke,
  type PoolRoster,
} from "@novadeck/protocol"

import { describe, expect, it } from "../test.js"
import { WorkspaceStore } from "../workspaces/store.js"
import {
  PoolHandoffs,
  handoffReceiptMatches,
  handoffRecipient,
  revokeSummary,
  type HandoffContext,
  type PoolHandoffsOptions,
} from "./handoff.js"
import { PoolJournal, type PoolWork } from "./journal.js"

const voter = "00000000-0000-4000-8000-000000000001"
const recipient = "00000000-0000-4000-8000-000000000002"
const other = "00000000-0000-4000-8000-000000000003"
const slot = "a".repeat(26)
const id = (value: number): string => {
  const bytes = Buffer.alloc(16)
  bytes.writeUInt32BE(value, 12)
  return bytes.toString("base64url")
}
const tx = id(1)
const digest = Buffer.alloc(32, 1).toString("base64url")
const curve = createECDH("prime256v1")
curve.setPrivateKey(Buffer.alloc(32, 1))
const publicKey = curve.getPublicKey().toString("base64url")
const revoke = (value: number): PoolDeviceRevoke => ({
  device: { id: id(value), name: `Phone ${value}` },
  revoke: true,
  key: {
    kind: "revoke",
    slot,
    origin: "https://phone.example",
    epoch: id(2),
    publicKey,
    pairedBy: voter,
  },
})
const context: HandoffContext = {
  tx,
  digest,
  slot,
  voter,
  recipient,
  members: [voter, recipient, other],
  survivors: [recipient, other],
}

const handoffs = (
  store: WorkspaceStore,
  runner: string,
  options: Partial<PoolHandoffsOptions> = {},
): PoolHandoffs =>
  new PoolHandoffs(store.queries, {
    runner,
    atomic: (work) => store["transaction"](work),
    context: () => context,
    apply: () => {},
    send: () => Promise.resolve({ result: "pending" }),
    ...options,
  })

const roster = (members: string[], ownSlot: string | null = slot): PoolRoster => ({
  head: ownSlot === null ? null : { slot: ownSlot, born: 1, founder: voter },
  version: id(3),
  members: members.map((runnerId, index) => ({
    runnerId,
    member: id(index + 10),
    name: "Machine",
    revision: 52,
    hostKey: null,
  })),
  edges: [],
  drops: 0,
  dropHash: digest,
})

const change = (value: string): PoolWork => ({
  tx: value,
  coordinator: voter,
  digest,
  revision: 52,
  input: id(3),
  phase: "preparing",
  pending: [],
  metadata: {},
  proposal: {
    action: "edge",
    target: null,
    before: [digest],
    after: [digest],
    participants: [voter, recipient],
  },
  tree: [
    { runnerId: voter, parent: null, edge: null },
    { runnerId: recipient, parent: voter, edge: id(9) },
  ],
})

describe("durable revocation handoff", () => {
  it("orders completion at the last received page and invalidates a stamp when a final header arrives late", ({
    resources,
  }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    const journal = new PoolJournal(store.queries)
    const first = change(tx)
    journal.begin(first)
    journal.save({ ...first, phase: "committed" })
    const completed = (value: string) =>
      store.queries
        .get`SELECT json_extract(decision,'$.completed') AS value FROM tunnel_work WHERE tx=${value}`
        ?.value
    expect(completed(first.tx)).toBeTypeOf("number")
    const second = change(id(10))
    journal.begin(second)
    journal.save({ ...second, phase: "aborted" })
    const secondOrder = completed(second.tx) as number
    const receiver = handoffs(store, recipient, { atomic: (work) => journal.atomic(work) })
    const items = [revoke(1), revoke(2)]
    const page = {
      kind: "handoff" as const,
      tx,
      digest,
      slot,
      by: voter,
      phase: "final" as const,
      ...revokeSummary(items),
      index: 0,
      items: [items[0]!],
    }
    expect(receiver.receive(voter, page)).toEqual({ result: "pending" })
    expect(completed(first.tx)).toBeNull()
    expect(receiver.receive(voter, { ...page, index: 1, items: [items[1]!] })).toMatchObject({
      result: "kept",
    })
    const firstOrder = completed(first.tx) as number
    expect(firstOrder).toBeGreaterThan(secondOrder)
    journal.delivered(first.tx)
    expect(completed(first.tx)).toBe(firstOrder)
    expect(receiver.receive(voter, page)).toMatchObject({ result: "kept" })
    expect(completed(first.tx)).toBe(firstOrder)
  })

  it("corrects an old sender completion with its final receipt atomically, including rollback", async ({
    resources,
  }) => {
    const store = new WorkspaceStore()
    const remote = new WorkspaceStore()
    resources.defer(() => store.close())
    resources.defer(() => remote.close())
    const journal = new PoolJournal(store.queries)
    const first = change(tx)
    journal.begin(first)
    const receiver = handoffs(remote, recipient)
    let fail = false
    const sender = handoffs(store, voter, {
      atomic: (work) =>
        journal.atomic(() => {
          const answer = work()
          if (
            fail &&
            store.queries
              .get`SELECT 1 FROM tunnel_handoff_receipts WHERE tx=${tx} AND phase='final'`
          )
            throw new Error("Receipt transaction failed.")
          return answer
        }),
      send: (_to, page) => Promise.resolve(receiver.receive(voter, page)),
    })
    sender.freeze(context, "vote", [])
    sender.freeze(context, "final", [])
    journal.save({ ...first, phase: "committed" })
    const second = change(id(10))
    journal.begin(second)
    journal.save({ ...second, phase: "aborted" })
    const completed = (value: string) =>
      store.queries
        .get`SELECT json_extract(decision,'$.completed') AS value FROM tunnel_work WHERE tx=${value}`
        ?.value
    // Older builds stamped completion before checking final handoff receipts.
    const oldOrder = (completed(second.tx) as number) - 1
    void store.queries
      .run`UPDATE tunnel_work SET decision=json_set(decision,'$.completed',${oldOrder}) WHERE tx=${tx}`
    const snapshots: { receipt: boolean; completed: unknown }[] = []
    resources.defer(
      journal.subscribe(() =>
        snapshots.push({
          receipt: sender.receipt(tx, slot, voter, "final") !== undefined,
          completed: completed(tx),
        }),
      ),
    )
    fail = true
    expect(await sender.deliver(tx, slot, voter, "final")).toBeUndefined()
    expect(sender.receipt(tx, slot, voter, "final")).toBeUndefined()
    expect(completed(tx)).toBe(oldOrder)
    expect(snapshots).toEqual([])
    fail = false
    expect(await sender.deliver(tx, slot, voter, "final")).toBeDefined()
    expect(completed(tx) as number).toBeGreaterThan(completed(second.tx) as number)
    expect(snapshots).toEqual([{ receipt: true, completed: completed(tx) }])
  })

  it("keeps every immutable page across restart and requires the empty receipt too", async ({
    resources,
  }) => {
    const folder = mkdtempSync(join(tmpdir(), "novadeck-handoff-"))
    resources.defer(() => rmSync(folder, { recursive: true, force: true }))
    const path = join(folder, "workspace.sqlite")
    const store = new WorkspaceStore(path)
    const sender = handoffs(store, voter)
    const records = Array.from({ length: 130 }, (_, index) => revoke(index + 1))
    const summary = sender.freeze(context, "vote", records.toReversed())
    const pages = sender.pages(tx, slot, voter, "vote")
    expect(pages.map((page) => page.items.length)).toEqual([64, 64, 2])
    expect(sender.freeze(context, "vote", [])).toEqual(summary)
    expect(sender.evidence(context)).toBeUndefined()
    store.close()
    const reopened = new WorkspaceStore(path)
    resources.defer(() => reopened.close())
    const target = new WorkspaceStore()
    resources.defer(() => target.close())
    const receiver = handoffs(target, recipient)
    const replay = handoffs(reopened, voter, {
      send: (_to, page) => Promise.resolve(receiver.receive(voter, page)),
    })
    expect(replay.pages(tx, slot, voter, "vote")).toEqual(pages)
    await replay.replay()
    expect(replay.evidence(context)).toEqual({
      revokes: summary,
      handoff: {
        tx,
        digest,
        slot,
        voter,
        recipient,
        phase: "vote",
        ...summary,
      },
    })
    const empty = { ...context, tx: id(4) }
    replay.freeze(empty, "vote", [])
    expect(replay.pages(empty.tx, slot, voter, "vote")).toMatchObject([{ index: 0, items: [] }])
    expect(replay.evidence(empty)).toBeUndefined()
    const noSlot = { ...empty, slot: null, recipient: null }
    expect(replay.evidence(noSlot)).toEqual({ revokes: revokeSummary([]), handoff: null })
  })

  it("replays a recipient's saved receipt after restart without applying revokes twice", ({
    resources,
  }) => {
    const folder = mkdtempSync(join(tmpdir(), "novadeck-handoff-receipt-"))
    resources.defer(() => rmSync(folder, { recursive: true, force: true }))
    const path = join(folder, "workspace.sqlite")
    const store = new WorkspaceStore(path)
    const page = {
      kind: "handoff" as const,
      tx,
      digest,
      slot,
      by: voter,
      phase: "vote" as const,
      index: 0,
      ...revokeSummary([revoke(1)]),
      items: [revoke(1)],
    }
    let answer: LinkTunnelAnswer
    try {
      answer = handoffs(store, recipient).receive(voter, page)
      expect(answer).toMatchObject({ result: "kept" })
      expect(store.queries.get`SELECT count(*) AS count FROM tunnel_handoff_applied`!.count).toBe(1)
    } finally {
      store.close()
    }
    const reopened = new WorkspaceStore(path)
    resources.defer(() => reopened.close())
    const receiver = handoffs(reopened, recipient, {
      apply: () => {
        throw new Error("A saved batch was applied twice.")
      },
    })
    expect(receiver.receive(voter, page)).toEqual(answer)
    expect(receiver.journal(slot)).toEqual([revoke(1)])
  })

  it("applies and queues the whole ordered batch once before its exact receipt", ({
    resources,
  }) => {
    const source = new WorkspaceStore()
    const target = new WorkspaceStore()
    resources.defer(() => source.close())
    resources.defer(() => target.close())
    const batches: { items: readonly PoolDeviceRevoke[]; peers: readonly string[] }[] = []
    const receiver = handoffs(target, recipient, {
      apply: (items, peers) => {
        expect(receiver.receipt(tx, slot, voter, "vote")).toBeUndefined()
        batches.push({ items, peers })
      },
    })
    const sender = handoffs(source, voter)
    const records = Array.from({ length: 65 }, (_, index) => revoke(index + 1))
    sender.freeze(context, "vote", records)
    const pages = sender.pages(tx, slot, voter, "vote")
    expect(receiver.receive(voter, pages[1]!)).toEqual({ result: "pending" })
    expect(batches).toEqual([])
    const kept = receiver.receive(voter, pages[0]!)
    expect(kept).toMatchObject({ result: "kept", count: 65, recipient })
    expect(linkTunnelAnswer.safeParse(kept).success).toBe(true)
    expect(batches).toEqual([{ items: records, peers: context.survivors }])
    expect(receiver.receive(voter, pages[1]!)).toEqual(kept)
    expect(batches).toHaveLength(1)
    expect(receiver.journal(slot)).toEqual(records)
  })

  it("leaves an in-flight vote for replay when the sender stops before acknowledgement", async ({
    resources,
  }) => {
    const source = new WorkspaceStore()
    const target = new WorkspaceStore()
    resources.defer(() => source.close())
    resources.defer(() => target.close())
    const stop = new AbortController()
    const receiver = handoffs(target, recipient)
    const sender = handoffs(source, voter, {
      signal: stop.signal,
      send: (_to, page) => Promise.resolve(receiver.receive(voter, page)),
    })
    sender.freeze(context, "vote", [])
    const pending = sender.deliver(tx, slot, voter, "vote")
    stop.abort()
    expect(await pending).toBeUndefined()
    expect(sender.evidence(context)).toBeUndefined()
  })

  it("requires a durable vote and final receipt after a planned cut", async ({ resources }) => {
    const source = new WorkspaceStore()
    const target = new WorkspaceStore()
    resources.defer(() => source.close())
    resources.defer(() => target.close())
    const seen: PoolDeviceRevoke[] = []
    const receiver = handoffs(target, recipient, { apply: (items) => seen.push(...items) })
    let lose = true
    const sender = handoffs(source, voter, {
      send: (_to, page) => {
        const answer = receiver.receive(voter, page)
        if (lose) return Promise.reject(new Error("The cut lost its acknowledgement."))
        return Promise.resolve(answer)
      },
    })
    sender.record(revoke(1))
    sender.freeze(context, "vote")
    sender.record(revoke(2))
    expect(await sender.deliver(tx, slot, voter, "vote")).toBeUndefined()
    expect(sender.evidence(context)).toBeUndefined()
    lose = false
    const vote = await sender.deliver(tx, slot, voter, "vote")
    expect(vote).toMatchObject({ count: 1, phase: "vote" })
    expect(sender.freeze(context, "final")).toEqual(revokeSummary([revoke(2)]))
    sender.record(revoke(3))
    expect(sender.complete(context)).toBe(false)
    await sender.deliver(tx, slot, voter, "final")
    expect(sender.complete(context)).toBe(true)
    expect(seen).toEqual([revoke(1), revoke(2)])
    // New real revokes after the final freeze stay in ordinary retained delivery work.
    expect(sender.journal(slot)).toEqual([revoke(1), revoke(2), revoke(3)])
    expect(sender.pages(tx, slot, voter, "final")[0]!.items).toEqual([revoke(2)])
  })

  it("rolls back pages, revoke application and receipt when durable delivery fails", ({
    resources,
  }) => {
    const source = new WorkspaceStore()
    const target = new WorkspaceStore()
    resources.defer(() => source.close())
    resources.defer(() => target.close())
    const sender = handoffs(source, voter)
    sender.freeze(context, "vote", [revoke(1)])
    const page = sender.pages(tx, slot, voter, "vote")[0]!
    const receiver = handoffs(target, recipient, {
      apply: (items) => {
        for (const item of items) receiver.record(item)
        throw new Error("The survivor work could not be saved.")
      },
    })
    expect(receiver.receive(voter, page)).toEqual({ result: "conflict" })
    expect(receiver.journal(slot)).toEqual([])
    expect(receiver.pages(tx, slot, voter, "vote")).toEqual([])
    expect(receiver.receipt(tx, slot, voter, "vote")).toBeUndefined()
    expect(handoffs(target, recipient).receive(voter, page)).toMatchObject({ result: "kept" })
  })

  it("rejects changed identities, malformed keys, digest mismatches and replay mutations", ({
    resources,
  }) => {
    const source = new WorkspaceStore()
    const target = new WorkspaceStore()
    resources.defer(() => source.close())
    resources.defer(() => target.close())
    const sender = handoffs(source, voter)
    sender.freeze(context, "vote", [revoke(1), revoke(2)])
    const page = sender.pages(tx, slot, voter, "vote")[0]!
    const receiver = handoffs(target, recipient)
    const invalid = [
      { ...page, digest: Buffer.alloc(32, 2).toString("base64url") },
      { ...page, by: other },
      { ...page, slot: "b".repeat(26) },
      { ...page, hash: Buffer.alloc(32, 3).toString("base64url") },
      { ...page, items: page.items.toReversed() },
      { ...page, items: [revoke(1), revoke(1)] },
      {
        ...page,
        items: [{ ...revoke(1), key: { ...revoke(1).key, publicKey: "bad" } }, revoke(2)],
      },
      { ...page, count: Number.MAX_SAFE_INTEGER + 1 },
    ]
    for (const bad of invalid) expect(receiver.receive(voter, bad)).toEqual({ result: "conflict" })
    expect(receiver.receive("00000000-0000-4000-8000-000000000099", page)).toEqual({
      result: "conflict",
    })
    const kept = receiver.receive(voter, page)
    expect(kept).toMatchObject({ result: "kept" })
    expect(
      receiver.receive(voter, {
        ...page,
        items: [{ ...revoke(1), device: { ...revoke(1).device, name: "Changed" } }, revoke(2)],
      }),
    ).toEqual({ result: "conflict" })
    expect(receiver.receive(voter, page)).toEqual(kept)
  })

  it("does not accept an unrelated kept result as handoff evidence", async ({ resources }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    let answer: LinkTunnelAnswer = { result: "kept" }
    const sender = handoffs(store, voter, { send: () => Promise.resolve(answer) })
    const summary = sender.freeze(context, "vote", [])
    expect(await sender.deliver(tx, slot, voter, "vote")).toBeUndefined()
    const exact = { tx, digest, slot, voter, recipient, phase: "vote" as const, ...summary }
    for (const changed of [
      { ...exact, recipient: other },
      { ...exact, voter: other },
      { ...exact, phase: "final" as const },
      { ...exact, count: 1 },
      { ...exact, tx: id(8) },
      { ...exact, slot: "b".repeat(26) },
      { ...exact, digest: Buffer.alloc(32, 9).toString("base64url") },
      { ...exact, hash: Buffer.alloc(32, 8).toString("base64url") },
    ]) {
      answer = { result: "kept", ...changed }
      // eslint-disable-next-line no-await-in-loop -- Each reply is installed before probing its rejection.
      expect(await sender.deliver(tx, slot, voter, "vote")).toBeUndefined()
      expect(handoffReceiptMatches(changed, exact)).toBe(false)
    }
    answer = { result: "kept", ...exact }
    expect(await sender.deliver(tx, slot, voter, "vote")).toEqual(exact)
  })

  it("freezes only post-vote revokes even when the vote omits delivered journal entries", ({
    resources,
  }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    const sender = handoffs(store, voter)
    sender.record(revoke(1))
    sender.record(revoke(2))
    sender.freeze(context, "vote", [revoke(2)])
    sender.record(revoke(3))
    sender.freeze(context, "final")
    expect(sender.pages(tx, slot, voter, "final")[0]!.items).toEqual([revoke(3)])
    expect(() => sender.freeze({ ...context, tx: id(90) }, "final")).toThrow()
    expect(() =>
      sender.freeze({ ...context, slot: null, recipient: null }, "vote", [revoke(1)]),
    ).toThrow()
  })

  it("acknowledges historical same-key revokes while preserving its first exact journal record", ({
    resources,
  }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    const receiver = handoffs(store, recipient)
    receiver.record(revoke(1))
    const historical = {
      ...revoke(1),
      key: { ...revoke(1).key, epoch: id(99), origin: "https://historical.example" },
    }
    const summary = revokeSummary([historical])
    expect(
      receiver.receive(voter, {
        kind: "handoff",
        tx,
        digest,
        slot,
        by: voter,
        phase: "vote",
        index: 0,
        ...summary,
        items: [historical],
      }),
    ).toMatchObject({ result: "kept", ...summary })
    expect(receiver.journal(slot)).toEqual([revoke(1)])
    expect(receiver.pages(tx, slot, voter, "vote")[0]!.items).toEqual([historical])
  })

  it("retains the original pairing runner after that member has left", ({ resources }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    const former = "00000000-0000-4000-8000-000000000099"
    const record = { ...revoke(1), key: { ...revoke(1).key, pairedBy: former } }
    let received: readonly PoolDeviceRevoke[] = []
    const receiver = handoffs(store, recipient, {
      apply: (items) => {
        received = items
      },
    })
    expect(
      receiver.receive(voter, {
        kind: "handoff",
        tx,
        digest,
        slot,
        by: voter,
        phase: "vote",
        index: 0,
        ...revokeSummary([record]),
        items: [record],
      }),
    ).toMatchObject({ result: "kept" })
    expect(received).toEqual([record])
    expect(receiver.journal(slot)).toEqual([record])
  })

  it("replays a self-recipient batch without a network call", async ({ resources }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    let applied = 0
    const own = { ...context, recipient: voter }
    const sender = handoffs(store, voter, {
      context: () => own,
      apply: () => {
        applied++
      },
      send: () => {
        throw new Error("A local handoff used the network.")
      },
    })
    sender.freeze(own, "vote", [])
    expect(await sender.deliver(tx, slot, voter, "vote")).toMatchObject({ recipient: voter })
    await sender.replay()
    expect(applied).toBe(1)
  })

  it("selects a surviving input member across a cut and retains real revokes after abort", ({
    resources,
  }) => {
    expect(
      handoffRecipient(
        roster([voter, recipient, other]),
        [roster([other, recipient])],
        context.members,
      ),
    ).toBe(recipient)
    expect(
      handoffRecipient(roster([voter, recipient]), [roster([other], "b".repeat(26))], [recipient]),
    ).toBe(recipient)
    expect(handoffRecipient(roster([voter], null), [], [voter])).toBeNull()
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    const sender = handoffs(store, voter)
    sender.record(revoke(1))
    sender.freeze(context, "vote")
    expect(() =>
      sender.freeze({ ...context, digest: Buffer.alloc(32, 8).toString("base64url") }, "vote"),
    ).toThrow()
    // An abort discards the proposal, never the independent real-revoke journal or its batch.
    expect(sender.journal(slot)).toEqual([revoke(1)])
    expect(sender.pages(tx, slot, voter, "vote")).toHaveLength(1)
    const renamed = { ...revoke(1), device: { ...revoke(1).device, name: "Old name" } }
    sender.record(renamed)
    expect(sender.journal(slot)).toEqual([revoke(1)])
    sender.record({ ...revoke(1), key: { ...revoke(1).key, epoch: id(99) } })
    expect(sender.journal(slot)).toEqual([revoke(1)])
    const another = createECDH("prime256v1")
    another.setPrivateKey(Buffer.alloc(32, 2))
    expect(() =>
      sender.record({
        ...revoke(1),
        key: { ...revoke(1).key, publicKey: another.getPublicKey().toString("base64url") },
      }),
    ).toThrow()
  })
})

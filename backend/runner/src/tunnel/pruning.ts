import {
  linkTunnelInput,
  poolDeviceRevoke,
  poolHash,
  poolHandoffReceipt,
  poolId,
  poolRevokes,
  poolRunnerId,
  poolSlot,
  poolSurrenderSince,
  type LinkTunnelPayload,
} from "@novadeck/protocol"
import { z } from "zod"

import { linkCredential, readCredential } from "../devices/credential.js"
import type { Queries } from "../workspaces/queries.js"
import { digest } from "./graph.js"
import type { PoolSnapshot } from "./graph.js"
import type { PoolWork } from "./journal.js"

/** Update completion inside the write which changed delivery obligations or acknowledgements. */
export const completePool = (queries: Queries, tx: string): void => {
  const row = queries.get`
    SELECT (json_array_length(w.pending,'$.runners') = 0
      AND NOT EXISTS (SELECT 1 FROM tunnel_routes r WHERE r.tx = w.tx
        AND json_extract(r.payload,'$.released') IS NOT 1)
      AND (w.phase <> 'committed' OR NOT EXISTS (
        SELECT 1 FROM tunnel_handoffs h WHERE h.tx = w.tx AND h.phase = 'final'
          AND (h.digest <> w.digest OR NOT EXISTS (
            SELECT 1 FROM tunnel_handoff_receipts r WHERE r.tx = h.tx AND r.slot = h.slot
              AND r.voter = h.by AND r.recipient = h.recipient AND r.phase = h.phase
              AND r.digest = h.digest AND r.count = h.count AND r.hash = h.hash))))) AS ready
    FROM tunnel_work w WHERE w.tx = ${tx} AND w.required_revision <= ${poolSurrenderSince}
      AND w.decision IS NOT NULL` as { ready: number } | undefined
  if (row === undefined) return
  if (row.ready !== 1) {
    // A final header or retained route can arrive after an earlier apparent drain.
    void queries.run`UPDATE tunnel_work SET decision = json_remove(decision,'$.completed')
      WHERE tx = ${tx} AND json_extract(decision,'$.completed') IS NOT NULL`
    return
  }
  void queries.run`UPDATE tunnel_work SET decision = json_set(decision,'$.completed',
    (SELECT max(coalesce(json_extract(decision,'$.completed'),rowid)) + 1 FROM tunnel_work))
    WHERE tx = ${tx} AND json_extract(decision,'$.completed') IS NULL`
}

export const fullPoolHistory = 32
export const replayHistory = 1024

// Rejections age by insertion, finished decisions by completion; neither uses a peer's clock.
// Keep the two separate so a burst of probes cannot evict decision evidence.
export const trimReplay = (queries: Queries, kind: "rejected" | "finished"): void => {
  const field = "$." + kind
  void queries.run`DELETE FROM tunnel_work WHERE rowid IN (
    SELECT rowid FROM tunnel_work WHERE required_revision<=${poolSurrenderSince} AND decision IS NOT NULL
      AND phase IN ('committed','aborted') AND json_array_length(pending,'$.runners')=0
      AND json_extract(graph,${field})=1
    ORDER BY CASE WHEN ${kind} = 'finished'
      THEN coalesce(json_extract(decision,'$.completed'),rowid) ELSE rowid END DESC,
      rowid DESC LIMIT -1 OFFSET ${replayHistory}
  )`
}
export const poolRevokeHistory = 256

const route = z.strictObject({
  runnerId: poolRunnerId,
  edge: poolId,
  slot: poolSlot,
  member: poolId,
  parent: z.boolean(),
  child: z.boolean(),
})
const receipt = z.strictObject({
  edge: poolId,
  by: poolRunnerId,
  phase: z.enum(["receipt", "release"]),
})
const finished = z.strictObject({
  tx: poolId,
  coordinator: poolRunnerId,
  digest: poolHash,
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  input: poolId,
  phase: z.enum(["committed", "aborted"]),
  revokes: poolRevokes.optional(),
  handoff: poolHandoffReceipt.nullable().optional(),
  routes: z.array(route).max(65),
  receipts: z.array(receipt).max(260),
})

/** A terminal replay record, without a proposal, public roster, device keys or private candidates. */
export type PoolFinished = z.infer<typeof finished>
export type PoolPruneOptions = {
  /** Boot only, before any prepare probe or H1 request exists in this process. */
  readonly orphans?: boolean
}

type Row = {
  tx: string
  coordinator: string
  digest: string
  required_revision: number
  phase: string
  graph: string
  decision: string | null
  pending: string
}
type Route = { edge: string; peer: string; slot: string; member: string; payload: string }
type Receipt = { edge: string; by: string; phase: "receipt" | "release"; digest: string }

export const finishedPool = (queries: Queries, tx: string): PoolFinished | undefined => {
  const row = queries.get`SELECT * FROM tunnel_work WHERE tx = ${tx}` as Row | undefined
  if (row === undefined) return undefined
  const graph = JSON.parse(row.graph)
  if (graph.finished !== true) return undefined
  const record = finished.parse(graph.record)
  if (
    record.tx !== row.tx ||
    record.coordinator !== row.coordinator ||
    record.digest !== row.digest ||
    record.phase !== row.phase ||
    record.revision !== row.required_revision ||
    row.decision === null ||
    JSON.parse(row.decision).phase !== record.phase ||
    JSON.parse(row.pending).runners.length !== 0
  )
    throw new Error("A finished pool transaction changed its replay identity.")
  return record
}

/** Only the exact inbound receipt/release already accepted on this credential can replay. */
export const replayPool = (
  record: PoolFinished | undefined,
  tx: string,
  peer: string,
  edge: string,
  input: LinkTunnelPayload<"receipt" | "release">,
): boolean => {
  const parsed = linkTunnelInput.safeParse(input)
  if (
    record === undefined ||
    record.revision > poolSurrenderSince ||
    !parsed.success ||
    (input.kind !== "receipt" && input.kind !== "release") ||
    record.tx !== tx ||
    input.tx !== tx ||
    input.digest !== record.digest
  )
    return false
  const path = record.routes.find((held) => held.edge === edge && held.runnerId === peer)
  if (
    path === undefined ||
    (input.kind === "receipt" ? !path.child || input.by !== peer : !path.parent)
  )
    return false
  return record.receipts.some(
    (held) => held.edge === edge && held.by === peer && held.phase === input.kind,
  )
}

/** A probe's public snapshots and private unused candidates have no durable vote to recover. */
export const discardPool = (queries: Queries, tx: string): boolean => {
  poolId.parse(tx)
  if (
    queries.get`
    SELECT 1 FROM tunnel_work WHERE
      (tx = ${tx} AND coalesce(json_extract(graph,'$.rejected'),0) <> 1 AND coalesce(json_extract(graph,'$.finished'),0) <> 1)
      OR (json_extract(graph,'$.proposal.join.edge') = ${tx} AND coalesce(json_extract(graph,'$.finished'),0) <> 1)
    LIMIT 1` !== undefined ||
    queries.get`SELECT 1 FROM tunnel_lock WHERE tx = ${tx}` !== undefined ||
    queries.get`SELECT 1 FROM tunnel_handoffs WHERE tx = ${tx}` !== undefined ||
    queries.get`SELECT 1 FROM tunnel_handoff_pages WHERE tx = ${tx}` !== undefined ||
    queries.get`SELECT 1 FROM tunnel_handoff_receipts WHERE tx = ${tx}` !== undefined ||
    queries.get`SELECT 1 FROM tunnel_handoff_applied WHERE tx = ${tx}` !== undefined ||
    queries.get`SELECT 1 FROM tunnel_routes WHERE tx = ${tx}` !== undefined ||
    queries.get`SELECT 1 FROM tunnel_route_receipts WHERE tx = ${tx}` !== undefined
  )
    return false
  void queries.run`DELETE FROM tunnel_snapshots WHERE tx = ${tx}`
  void queries.run`DELETE FROM tunnel_candidates WHERE tx = ${tx}
    AND member NOT IN (SELECT member FROM tunnel_members)`
  return true
}

const sameCredential = (queries: Queries, held: Route): boolean => {
  const link = queries.get`SELECT key_id, outbound FROM links WHERE runner_id = ${held.peer}` as
    | { key_id: string | null; outbound: string | null }
    | undefined
  return (
    link !== undefined &&
    (link.key_id === held.edge ||
      readCredential(link.outbound ?? undefined, linkCredential)?.id === held.edge)
  )
}

const evidence = (queries: Queries, tx: string, changeDigest: string): boolean =>
  queries.get`
  SELECT 1 FROM tunnel_handoffs h WHERE h.tx = ${tx} AND (h.digest <> ${changeDigest} OR NOT EXISTS (
    SELECT 1 FROM tunnel_handoff_receipts r WHERE r.tx = h.tx AND r.slot = h.slot
      AND r.voter = h.by AND r.recipient = h.recipient AND r.phase = h.phase
      AND r.count = h.count AND r.hash = h.hash AND r.digest = h.digest
  )) LIMIT 1` === undefined

const compact = (
  queries: Queries,
  work: PoolWork,
  here: string,
  current?: PoolSnapshot,
): PoolFinished | undefined => {
  if (
    work.revision > poolSurrenderSince ||
    work.pending.length !== 0 ||
    (work.metadata.leftForForget === true &&
      (current === undefined || current.roster.version === work.input)) ||
    (work.phase !== "committed" && work.phase !== "aborted") ||
    queries.get`SELECT 1 FROM tunnel_lock WHERE tx = ${work.tx}` !== undefined
  )
    return undefined
  const routes =
    queries.all`SELECT edge, peer, slot, member, payload FROM tunnel_routes WHERE tx = ${work.tx}` as Route[]
  for (const held of routes) {
    const payload = JSON.parse(held.payload)
    if (
      payload.released !== true ||
      payload.cleaned !== true ||
      (payload.cut === true && sameCredential(queries, held))
    )
      return undefined
    // A released route must not be deleted while a real revoke still needs that peer and slot.
    if (
      queries.get`SELECT 1 FROM tunnel_pending WHERE peer = ${held.peer} AND slot = ${held.slot} AND kind = 'revoke' LIMIT 1` !==
      undefined
    )
      return undefined
  }
  const receipts =
    queries.all`SELECT edge, by, phase, digest FROM tunnel_route_receipts WHERE tx = ${work.tx}` as Receipt[]
  if (receipts.some((held) => held.digest !== work.digest)) return undefined
  const local = work.tree.find((entry) => entry.runnerId === here)
  if (local === undefined) return undefined
  const prior = queries.get`
    SELECT hash, roster FROM tunnel_snapshots WHERE tx = ${work.tx} AND hash IN
      (SELECT value FROM json_each(${JSON.stringify(work.proposal.before)}))
      AND json_extract(roster,'$.version') = ${work.input}
      AND EXISTS (SELECT 1 FROM json_each(tunnel_snapshots.roster,'$.members') m
        WHERE json_extract(m.value,'$.runnerId') = ${here}) LIMIT 1` as
    | { hash: string; roster: string }
    | undefined
  if (prior === undefined) return undefined
  const input = JSON.parse(prior.roster) as { head: { slot: string } | null }
  // A never-prepared recipient cannot acknowledge an abort. Its unchanged input may
  // drain empty batches, or real revokes already acknowledged on ordinary routes.
  const abortDrained =
    work.phase === "aborted" &&
    current?.hash === prior.hash &&
    queries.get`SELECT 1 FROM tunnel_pending WHERE slot = ${input.head?.slot ?? null} AND kind = 'revoke' LIMIT 1` ===
      undefined
  if (!evidence(queries, work.tx, work.digest)) {
    if (!abortDrained) return undefined
    const vote =
      queries.get`SELECT count FROM tunnel_handoffs WHERE tx = ${work.tx} AND by = ${here} AND phase = 'vote'` as
        | { count: number }
        | undefined
    if (vote === undefined) return undefined
    // Missing evidence is allowed only for this runner's attempted handoff.
    if (
      queries.get`SELECT 1 FROM tunnel_handoffs h WHERE h.tx = ${work.tx} AND
      (h.digest <> ${work.digest} OR (h.by <> ${here} AND NOT EXISTS (
        SELECT 1 FROM tunnel_handoff_receipts r WHERE r.tx = h.tx AND r.slot = h.slot
        AND r.voter = h.by AND r.recipient = h.recipient AND r.phase = h.phase
        AND r.count = h.count AND r.hash = h.hash AND r.digest = h.digest))) LIMIT 1` !== undefined
    )
      return undefined
  }
  const final = queries.get`
    SELECT slot, count, hash FROM tunnel_handoffs WHERE tx = ${work.tx} AND by = ${here} AND phase = 'final'` as
    | { slot: string; count: number; hash: string }
    | undefined
  const handoff =
    final === undefined
      ? undefined
      : queries.get`
    SELECT tx,digest,slot,voter,recipient,phase,count,hash FROM tunnel_handoff_receipts
      WHERE tx = ${work.tx} AND slot = ${final.slot} AND voter = ${here} AND phase = 'final'`
  if (
    input.head !== null &&
    (final?.slot !== input.head.slot || (handoff === undefined && !abortDrained))
  )
    return undefined
  return finished.parse({
    tx: work.tx,
    coordinator: work.coordinator,
    digest: work.digest,
    revision: work.revision,
    input: work.input,
    phase: work.phase,
    ...(final !== undefined
      ? { revokes: { count: final.count, hash: final.hash }, handoff }
      : input.head === null
        ? { revokes: { count: 0, hash: digest([]) }, handoff: null }
        : {}),
    routes: routes.map((held) => ({
      runnerId: held.peer,
      edge: held.edge,
      slot: held.slot,
      member: held.member,
      parent: local.parent === held.peer && local.edge === held.edge,
      child: work.tree.some(
        (entry) =>
          entry.runnerId === held.peer && entry.parent === here && entry.edge === held.edge,
      ),
    })),
    receipts: receipts.map(({ edge, by, phase }) => ({ edge, by, phase })),
  })
}

/** Delivered history is bounded per slot; pending revokes and frozen cutoff journals are exempt. */
const pruneRevokes = (queries: Queries, drained: (tx: string) => boolean): void => {
  const slots = queries.all`SELECT DISTINCT slot FROM tunnel_revokes` as { slot: string }[]
  for (const { slot } of slots) {
    const handoffs = queries.all`SELECT DISTINCT tx FROM tunnel_handoffs WHERE slot = ${slot}` as {
      tx: string
    }[]
    const active = queries.all`
      SELECT DISTINCT w.tx FROM tunnel_snapshots s JOIN tunnel_work w ON w.tx = s.tx
      WHERE json_extract(s.roster,'$.head.slot') = ${slot} AND
        (w.decision IS NULL OR json_array_length(w.pending,'$.runners') > 0 OR json_extract(w.graph,'$.metadata.leftForForget') = 1)` as {
      tx: string
    }[]
    if (handoffs.some(({ tx }) => !drained(tx)) || active.some(({ tx }) => !drained(tx))) continue
    // Retain the global high-water row: SQLite may otherwise reuse rowids below a vote cutoff.
    // Delete only reconstructible permanent key tombstones, never a sole real-revoke record.
    const rows = queries.all`
      SELECT r.rowid, r.id, r.payload, d.public_key, d.origin, d.key_epoch, d.paired_by
      FROM tunnel_revokes r JOIN devices d ON d.id = r.id AND d.key_slot = r.slot
      WHERE r.slot = ${slot} AND d.revoked_at IS NOT NULL AND d.public_key IS NOT NULL
        AND r.rowid <> (SELECT max(rowid) FROM tunnel_revokes)
        AND r.id NOT IN (SELECT id FROM tunnel_revokes WHERE slot = ${slot} ORDER BY rowid DESC LIMIT ${poolRevokeHistory})
        AND NOT EXISTS (SELECT 1 FROM tunnel_pending p WHERE p.slot = r.slot AND p.id = r.id)` as {
      rowid: number
      id: string
      payload: string
      public_key: Uint8Array
      origin: string | null
      key_epoch: string | null
      paired_by: string | null
    }[]
    for (const row of rows) {
      const parsed = poolDeviceRevoke.safeParse(JSON.parse(row.payload))
      if (!parsed.success) continue
      const key = parsed.data.key
      if (
        parsed.data.device.id !== row.id ||
        key.slot !== slot ||
        key.origin !== row.origin ||
        key.epoch !== row.key_epoch ||
        key.pairedBy !== row.paired_by ||
        !Buffer.from(key.publicKey, "base64url").equals(row.public_key)
      )
        continue
      void queries.run`DELETE FROM tunnel_revokes WHERE rowid = ${row.rowid} AND payload = ${row.payload}`
    }
  }
}

/** Called under PoolJournal.atomic; no full work is removed until every recovery dependency drains. */
export const prunePool = (
  queries: Queries,
  read: (tx: string) => PoolWork | undefined,
  options: PoolPruneOptions,
  current?: PoolSnapshot,
): number => {
  const identity = queries.get`SELECT value FROM settings WHERE key = 'identity.id'` as
    | { value: string }
    | undefined
  let pruned = 0
  const drained = new Set<string>()
  if (identity !== undefined && poolRunnerId.safeParse(identity.value).success) {
    const rows = queries.all`
      SELECT tx FROM tunnel_work WHERE required_revision <= ${poolSurrenderSince}
        AND phase IN ('committed','aborted')
        AND coalesce(json_extract(graph,'$.finished'),0) <> 1 AND coalesce(json_extract(graph,'$.rejected'),0) <> 1
      ORDER BY coalesce(json_extract(decision,'$.completed'),rowid) DESC, rowid DESC` as {
      tx: string
    }[]
    const eligible: { tx: string; record: PoolFinished }[] = []
    for (const { tx } of rows) {
      const work = read(tx)
      if (work === undefined) continue
      const record = compact(queries, work, identity.value, current)
      if (record !== undefined) {
        eligible.push({ tx, record })
        drained.add(tx)
      }
    }
    for (const { tx, record } of eligible.slice(fullPoolHistory)) {
      void queries.run`UPDATE tunnel_work SET graph = ${JSON.stringify({ finished: true, record })}, pending = '{"runners":[]}' WHERE tx = ${tx}`
      void queries.run`DELETE FROM tunnel_snapshots WHERE tx = ${tx}`
      void queries.run`DELETE FROM tunnel_candidates WHERE tx = ${tx}
    AND member NOT IN (SELECT member FROM tunnel_members)`
      void queries.run`DELETE FROM tunnel_handoff_applied WHERE tx = ${tx}`
      void queries.run`DELETE FROM tunnel_handoff_pages WHERE tx = ${tx}`
      void queries.run`DELETE FROM tunnel_handoff_receipts WHERE tx = ${tx}`
      void queries.run`DELETE FROM tunnel_handoffs WHERE tx = ${tx}`
      void queries.run`DELETE FROM tunnel_route_receipts WHERE tx = ${tx}`
      void queries.run`DELETE FROM tunnel_routes WHERE tx = ${tx}`
      pruned++
    }
  }
  trimReplay(queries, "finished")
  if (options.orphans) trimReplay(queries, "rejected")
  if (options.orphans === true) {
    const staged =
      queries.all`SELECT tx FROM tunnel_snapshots UNION SELECT tx FROM tunnel_candidates` as {
        tx: string
      }[]
    for (const { tx } of staged) discardPool(queries, tx)
  }
  pruneRevokes(queries, (tx) => drained.has(tx))
  return pruned
}

import { poolSurrenderSince, type PoolView, type RunnerRef } from "@novadeck/protocol"

import type { Queries } from "../workspaces/queries.js"
import { componentOf, type PoolSnapshot } from "./graph.js"
import type { PoolJournal, PoolWork } from "./journal.js"
import { fullPoolHistory } from "./pruning.js"

type Change = NonNullable<PoolView["change"]>
type Route = { peer: string; edge: string; slot: string; payload: string }
type Receipt = { edge: string; by: string; phase: string }
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

const snapshots = (
  journal: PoolJournal,
  work: PoolWork,
  hashes: readonly string[],
): PoolSnapshot[] => hashes.flatMap((hash) => journal.snapshot(work.tx, hash) ?? [])

const outcome = (
  queries: Queries,
  journal: PoolJournal,
  work: PoolWork,
  here: string,
  current: PoolSnapshot | undefined,
  uncertain: string | undefined,
): Change | undefined => {
  const before = snapshots(journal, work, work.proposal.before)
  const input = before.find(
    (snapshot) =>
      snapshot.roster.version === work.input &&
      snapshot.roster.members.some((member) => member.runnerId === here),
  )
  // Unknown aborts have no committed input. A compact replay record has no display roster.
  if (input === undefined) return undefined
  const after = snapshots(journal, work, work.proposal.after)
  if (
    work.metadata.leftForForget === true &&
    current !== undefined &&
    current.roster.head?.slot !== input.roster.head?.slot &&
    !after.some(
      (snapshot) =>
        snapshot.roster.head?.slot === current.roster.head?.slot &&
        snapshot.roster.members.some((member) => member.runnerId === here),
    )
  )
    return undefined
  const names = new Map<string, RunnerRef>()
  for (const snapshot of [...before, ...after])
    for (const member of snapshot.roster.members)
      if (!names.has(member.runnerId))
        names.set(member.runnerId, { id: member.runnerId, name: member.name })
  const coordinator = names.get(work.coordinator)
  const targetId = work.proposal.join?.joining ?? work.proposal.target
  const target = targetId === null ? null : names.get(targetId)
  if (coordinator === undefined || target === undefined) return undefined
  const refs = (ids: Iterable<string>): RunnerRef[] =>
    [...new Set(ids)].toSorted(compare).flatMap((id) => names.get(id) ?? [])
  const base = before.find((snapshot) =>
    snapshot.roster.members.some((member) => member.runnerId === work.coordinator),
  )
  let cut: string[] = []
  if (base !== undefined) {
    if (
      (work.proposal.action === "remove" || work.proposal.action === "split") &&
      work.proposal.target !== null
    ) {
      const keep = new Set(componentOf(base.roster, work.coordinator, [work.proposal.target]))
      cut = base.roster.members
        .filter((member) => member.runnerId !== work.proposal.target && !keep.has(member.runnerId))
        .map((member) => member.runnerId)
    } else if (work.proposal.action === "forget") {
      const keep = new Set(work.proposal.participants)
      cut = base.roster.members
        .filter((member) => !keep.has(member.runnerId))
        .map((member) => member.runnerId)
    }
  }
  const decision = work.phase === "committed" || work.phase === "aborted" ? work.phase : null
  const pending = new Set(work.pending)
  if (decision === null) {
    const votes = work.metadata.votes
    if (votes !== null && typeof votes === "object" && !Array.isArray(votes))
      for (const [by, vote] of Object.entries(votes))
        if (vote !== null && typeof vote === "object") pending.delete(by)
    if (work.phase === "prepared") pending.delete(here)
  }
  const routes =
    queries.all`SELECT peer,edge,slot,payload FROM tunnel_routes WHERE tx=${work.tx}` as Route[]
  const receipts =
    queries.all`SELECT edge,by,phase FROM tunnel_route_receipts WHERE tx=${work.tx} AND digest=${work.digest}` as Receipt[]
  const has = (edge: string, by: string, phase: string): boolean =>
    receipts.some(
      (receipt) => receipt.edge === edge && receipt.by === by && receipt.phase === phase,
    )
  for (const route of routes) {
    if (decision === null) continue
    const payload = JSON.parse(route.payload) as { released?: boolean }
    if (payload.released === true) continue
    pending.add(route.peer)
    // A child's receipt covers its complete fixed subtree, including indirect members.
    if (
      decision === "committed" &&
      !has(route.edge, route.peer, "receipt") &&
      work.tree.some(
        (entry) =>
          entry.runnerId === route.peer && entry.parent === here && entry.edge === route.edge,
      )
    ) {
      const branch = new Set([route.peer])
      for (let previous = -1; previous !== branch.size;) {
        previous = branch.size
        for (const entry of work.tree)
          if (entry.parent !== null && branch.has(entry.parent)) branch.add(entry.runnerId)
      }
      for (const peer of branch) pending.add(peer)
    }
  }
  if (decision !== null) {
    // An abort may drain without a never-prepared recipient's receipt. In that case
    // the journal's pending set and released routes already record the safe drain.
    const missing = queries.all`
      SELECT h.recipient FROM tunnel_handoffs h WHERE h.tx=${work.tx} AND h.phase='final'
        AND (h.digest<>${work.digest} OR NOT EXISTS (
          SELECT 1 FROM tunnel_handoff_receipts r WHERE r.tx=h.tx AND r.slot=h.slot
            AND r.voter=h.by AND r.recipient=h.recipient AND r.phase=h.phase
            AND r.digest=h.digest AND r.count=h.count AND r.hash=h.hash))` as {
      recipient: string
    }[]
    if (decision === "committed" || pending.size > 0)
      for (const header of missing) pending.add(header.recipient)
  }
  const phase: Change["phase"] =
    decision !== null
      ? pending.size === 0
        ? "finished"
        : "delivering"
      : work.tx === uncertain
        ? "uncertain"
        : work.phase === "prepared"
          ? "prepared"
          : "preparing"
  return {
    tx: work.tx,
    action: work.proposal.action,
    coordinator,
    target,
    phase,
    pending: refs(pending),
    cut: refs(cut),
    outcome: decision,
  }
}

/** A synchronous projection of the runner-owned connection; it never creates pool state. */
export const poolOutcomes = (
  queries: Queries,
  journal: PoolJournal,
  here: string,
  uncertain: string | undefined,
): Pick<PoolView, "change" | "lastChange" | "recent"> => {
  const current = journal.current()
  // A newer build may have left work this build cannot parse. Recovery keeps it fenced.
  // Read compact summaries for the recent history. Decode full rosters only
  // for the active detail, most recent result and an explicit departure that
  // may no longer be visible after a subsequent Forget.
  const rows = queries.all`
    SELECT w.tx, w.phase, json_extract(w.graph,'$.proposal.action') AS action,
      json_extract(w.graph,'$.metadata.leftForForget') AS departed,
      (w.decision IS NULL OR json_array_length(w.pending,'$.runners')>0
      OR EXISTS (SELECT 1 FROM tunnel_routes r WHERE r.tx=w.tx
        AND json_extract(r.payload,'$.released') IS NOT 1)
      OR (w.phase='committed' AND EXISTS (
        SELECT 1 FROM tunnel_handoffs h WHERE h.tx=w.tx AND h.phase='final'
          AND (h.digest<>w.digest OR NOT EXISTS (
            SELECT 1 FROM tunnel_handoff_receipts r WHERE r.tx=h.tx AND r.slot=h.slot
              AND r.voter=h.by AND r.recipient=h.recipient AND r.phase=h.phase
              AND r.digest=h.digest AND r.count=h.count AND r.hash=h.hash))))) AS active
    FROM tunnel_work w
    WHERE w.required_revision<=${poolSurrenderSince}
      AND coalesce(json_extract(w.graph,'$.rejected'),0)<>1
      AND coalesce(json_extract(w.graph,'$.finished'),0)<>1
      AND EXISTS (SELECT 1 FROM tunnel_snapshots s WHERE s.tx=w.tx)
    ORDER BY active DESC, w.tx IS (SELECT tx FROM tunnel_lock WHERE id=1) DESC,
      coalesce(json_extract(w.decision,'$.completed'),w.rowid) DESC,w.rowid DESC` as {
    tx: string
    action: PoolWork["proposal"]["action"]
    phase: PoolWork["phase"]
    departed: number | null
    active: number
  }[]
  let change: Change | null = null
  let lastChange: Change | null = null
  const recent: PoolView["recent"] = []
  let finished = 0
  for (const row of rows) {
    if (row.active && recent.length >= 64) continue
    if (!row.active && finished === fullPoolHistory) break
    if (
      (row.active ? change : lastChange) &&
      !row.departed &&
      (row.phase === "committed" || row.phase === "aborted")
    ) {
      recent.push({
        tx: row.tx,
        action: row.action,
        phase: row.active ? "delivering" : "finished",
        outcome: row.phase,
      })
      if (!row.active) finished++
      continue
    }
    const work = journal.work(row.tx)
    if (!work) continue
    const value = outcome(queries, journal, work, here, current, uncertain)
    if (!value) continue
    const { tx, action, phase, outcome: result } = value
    recent.push({ tx, action, phase, outcome: result })
    if (phase === "finished") {
      lastChange ??= value
      finished++
    } else change ??= value
  }
  return { change, lastChange, recent }
}

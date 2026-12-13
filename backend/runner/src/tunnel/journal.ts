import {
  poolHash,
  poolId,
  poolProposal,
  poolRunnerId,
  type LinkTunnelPayload,
  type PoolProposal,
} from "@novadeck/protocol"
import { z } from "zod"

import type { Queries } from "../workspaces/queries.js"
import { checkSnapshot, snapshotOf, type PoolRoute, type PoolSnapshot } from "./graph.js"
import {
  discardPool,
  finishedPool,
  prunePool,
  replayPool,
  trimReplay,
  type PoolFinished,
  type PoolPruneOptions,
} from "./pruning.js"

export type { PoolFinished, PoolPruneOptions } from "./pruning.js"

export type PoolWork = {
  readonly tx: string
  readonly coordinator: string
  readonly digest: string
  readonly revision: number
  readonly input: string
  readonly phase: "preparing" | "prepared" | "committed" | "aborted"
  readonly proposal: PoolProposal
  readonly tree: readonly PoolRoute[]
  readonly pending: readonly string[]
  readonly metadata: Record<string, unknown>
}

/** An abort received before its proposal: no input version or roster is invented. */
export type PoolRejection = {
  readonly tx: string
  readonly coordinator: string
  readonly digest: string
}

const workShape = z.strictObject({
  tx: poolId,
  coordinator: poolRunnerId,
  digest: poolHash,
  revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  input: poolId,
  phase: z.enum(["preparing", "prepared", "committed", "aborted"]),
  proposal: poolProposal,
  tree: z
    .array(
      z.strictObject({
        runnerId: poolRunnerId,
        parent: poolRunnerId.nullable(),
        edge: poolId.nullable(),
      }),
    )
    .max(65),
  pending: z.array(poolRunnerId).max(65),
  metadata: z.record(z.string(), z.unknown()),
})

const terminal = (work: PoolWork): boolean => work.phase === "committed" || work.phase === "aborted"
const identity = (work: PoolWork): string =>
  JSON.stringify([
    work.tx,
    work.coordinator,
    work.digest,
    work.revision,
    work.input,
    work.proposal,
    work.tree,
  ])
const conflict = (): never => {
  throw new Error("The pool change conflicts with its durable record.")
}

type WorkRow = {
  tx: string
  coordinator: string
  digest: string
  required_revision: number
  phase: string
  graph: string
  decision: string | null
  pending: string
}

const workOf = (row: WorkRow): PoolWork => {
  const graph = JSON.parse(row.graph) as Record<string, unknown>
  const pending = JSON.parse(row.pending) as Record<string, unknown>
  const work = workShape.parse({
    tx: row.tx,
    coordinator: row.coordinator,
    digest: row.digest,
    revision: row.required_revision,
    phase: row.phase,
    input: graph.input,
    proposal: graph.proposal,
    tree: graph.tree,
    metadata: graph.metadata,
    pending: pending.runners,
  })
  if (terminal(work)) {
    if (row.decision === null || JSON.parse(row.decision).phase !== work.phase) return conflict()
  } else if (row.decision !== null) return conflict()
  return work
}

type DropRow = { slot: string; member: string; runner_id: string; host_key: Uint8Array | null }
const dropOf = (row: DropRow) => ({
  slot: row.slot,
  member: row.member,
  runnerId: row.runner_id,
  hostKey: row.host_key === null ? null : Buffer.from(row.host_key).toString("base64url"),
})

/** Durable decisions and one local change lock. This owns the outer transaction when effects
 * must follow commit; record classes may open their own savepoints inside atomic(). */
export class PoolJournal {
  private readonly effects: (() => void)[][] = []

  constructor(private readonly queries: Queries) {}

  private readonly listeners = new Set<() => void>()

  /** Observe the outer commit, including route receipts written inside atomic(). */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** A synchronous write unit. Nested failures roll back only their own savepoint and effects. */
  atomic<T>(work: () => T): T {
    const effects: (() => void)[] = []
    const write = (): T => {
      void this.queries.run`SAVEPOINT pool_journal`
      this.effects.push(effects)
      try {
        const answer = work()
        if (
          answer !== null &&
          (typeof answer === "object" || typeof answer === "function") &&
          "then" in answer &&
          typeof answer.then === "function"
        )
          throw new TypeError("A pool transaction must be synchronous.")
        void this.queries.run`RELEASE pool_journal`
        return answer
      } catch (error) {
        try {
          void this.queries.run`ROLLBACK TO pool_journal`
          void this.queries.run`RELEASE pool_journal`
        } catch {
          // A storage failure can already have ended the transaction. Preserve its error.
        }
        throw error
      } finally {
        this.effects.pop()
      }
    }
    // Upgrade before the outer SAVEPOINT, and restore ordinary writes before effects.
    const answer = this.effects.length === 0 ? this.queries.durable(write) : write()
    const enclosing = this.effects.at(-1)
    if (enclosing !== undefined) enclosing.push(...effects)
    else {
      const errors: unknown[] = []
      for (const effect of effects) {
        try {
          effect()
        } catch (error) {
          errors.push(error)
        }
      }
      for (const listener of this.listeners) listener()
      if (errors.length > 0) throw new AggregateError(errors, "Pool effects failed after commit.")
    }
    return answer
  }

  /** A failed write discards its effects; outside atomic(), the write has already committed. */
  afterCommit(effect: () => void): void {
    const held = this.effects.at(-1)
    if (held === undefined) effect()
    else held.push(effect)
  }

  current(): PoolSnapshot | undefined {
    const row = this.queries.get`SELECT roster FROM tunnel_current WHERE id = 1` as
      | { roster: string }
      | undefined
    if (row === undefined) return undefined
    const roster = JSON.parse(row.roster) as PoolSnapshot["roster"]
    const drops =
      roster.head === null
        ? []
        : (
            this.queries.all`
      SELECT slot, member, runner_id, host_key FROM tunnel_drops
      WHERE slot = ${roster.head.slot} ORDER BY member` as DropRow[]
          ).map(dropOf)
    return snapshotOf(roster, drops)
  }

  /** Compact drained history; orphan cleanup is boot-only, before any live probe exists. */
  prune(options: PoolPruneOptions = {}): number {
    return this.atomic(() =>
      prunePool(this.queries, (tx) => this.work(tx), options, this.current()),
    )
  }

  /** Terminal records retain exact replay evidence without restoring ordinary link rights. */
  finished(tx: string): PoolFinished | undefined {
    return finishedPool(this.queries, tx)
  }

  replay(
    tx: string,
    peerId: string,
    edge: string,
    input: LinkTunnelPayload<"receipt" | "release">,
  ): boolean {
    return replayPool(this.finished(tx), tx, peerId, edge, input)
  }

  /** Drop an abandoned probe's staging only; rejection identities and live votes survive. */
  discard(tx: string): boolean {
    return this.atomic(() => discardPool(this.queries, tx))
  }

  /** Install only the exact decided snapshot. Omitting a prior same-slot exclusion is a
   * conflict, since merging it would silently change the decided hash. Old-slot drops remain. */
  install(snapshot: PoolSnapshot | undefined): void {
    const checked = snapshot === undefined ? undefined : checkSnapshot(snapshot)
    this.atomic(() => {
      const slot = checked?.roster.head?.slot
      if (slot !== undefined) {
        const held = this.queries.all`
          SELECT slot, member, runner_id, host_key FROM tunnel_drops WHERE slot = ${slot}` as DropRow[]
        for (const row of held) {
          const drop = checked!.drops.find((candidate) => candidate.member === row.member)
          if (drop === undefined || JSON.stringify(drop) !== JSON.stringify(dropOf(row))) conflict()
        }
      }
      // A roster sorts indexes for the wire; an existing credential keeps its known direction.
      const edges = this.queries.all`
        SELECT e.edge, a.runner_id AS a, b.runner_id AS b FROM tunnel_edges e
        JOIN tunnel_members a ON a.member = e.a JOIN tunnel_members b ON b.member = e.b` as {
        edge: string
        a: string
        b: string
      }[]
      // Reinstalling a same-slot roster cannot erase a newer observed downgrade.
      // A replacement member has a new incarnation and starts with its vote evidence.
      const observed = new Map(
        (
          this.queries
            .all`SELECT member,revision FROM tunnel_members WHERE slot=${slot ?? null}` as {
            member: string
            revision: number | null
          }[]
        ).map((row) => [row.member, row.revision]),
      )
      void this.queries.run`DELETE FROM tunnel_edges`
      void this.queries.run`DELETE FROM tunnel_members`
      if (checked === undefined) {
        void this.queries.run`DELETE FROM tunnel_current WHERE id = 1`
        return
      }
      const { roster } = checked
      if (slot !== undefined) {
        for (const member of roster.members)
          void this.queries.run`
            INSERT INTO tunnel_members (member, runner_id, slot, host_key, revision, name)
            VALUES (${member.member}, ${member.runnerId}, ${slot}, ${member.hostKey === null ? null : Buffer.from(member.hostKey, "base64url")}, ${observed.has(member.member) ? observed.get(member.member)! : member.revision}, ${member.name})`
        for (const [first, second, edge] of roster.edges) {
          let a = roster.members[first]!
          let b = roster.members[second]!
          if (
            edges.some(
              (held) => held.edge === edge && held.a === b.runnerId && held.b === a.runnerId,
            )
          )
            [a, b] = [b, a]
          void this.queries
            .run`INSERT INTO tunnel_edges (edge, a, b) VALUES (${edge}, ${a.member}, ${b.member})`
        }
        for (const drop of checked.drops)
          void this.queries.run`
            INSERT INTO tunnel_drops (member, slot, runner_id, host_key, notify_until)
            VALUES (${drop.member}, ${drop.slot}, ${drop.runnerId}, ${drop.hostKey === null ? null : Buffer.from(drop.hostKey, "base64url")}, 0)
            ON CONFLICT (member, slot) DO NOTHING`
      }
      void this.queries.run`
        INSERT INTO tunnel_current (id, roster) VALUES (1, ${JSON.stringify(roster)})
        ON CONFLICT (id) DO UPDATE SET roster = excluded.roster`
    })
  }

  stage(tx: string, snapshot: PoolSnapshot): void {
    poolId.parse(tx)
    const checked = checkSnapshot(snapshot)
    this.atomic(() => {
      if (this.finished(tx) !== undefined || this.rejected(tx) !== undefined) conflict()
      const held = this.snapshot(tx, checked.hash)
      if (held !== undefined) {
        if (JSON.stringify(held) !== JSON.stringify(checked)) conflict()
        return
      }
      void this.queries.run`
        INSERT INTO tunnel_snapshots (tx, hash, roster, drops)
        VALUES (${tx}, ${checked.hash}, ${JSON.stringify(checked.roster)}, ${JSON.stringify(checked.drops)})`
    })
  }

  snapshot(tx: string, hash: string): PoolSnapshot | undefined {
    const row = this.queries.get`
      SELECT roster, drops FROM tunnel_snapshots WHERE tx = ${tx} AND hash = ${hash}` as
      | { roster: string; drops: string }
      | undefined
    return row === undefined
      ? undefined
      : checkSnapshot({ hash, roster: JSON.parse(row.roster), drops: JSON.parse(row.drops) })
  }

  work(tx: string): PoolWork | undefined {
    const row = this.queries.get`SELECT * FROM tunnel_work WHERE tx = ${tx}` as WorkRow | undefined
    if (row === undefined) return undefined
    const graph = JSON.parse(row.graph)
    return graph.rejected === true || graph.finished === true ? undefined : workOf(row)
  }

  rejected(tx: string): PoolRejection | undefined {
    const row = this.queries.get`SELECT * FROM tunnel_work WHERE tx = ${tx}` as WorkRow | undefined
    if (row === undefined || JSON.parse(row.graph).rejected !== true) return undefined
    if (
      row.phase !== "aborted" ||
      row.decision === null ||
      JSON.parse(row.decision).phase !== "aborted"
    )
      return conflict()
    return { tx: row.tx, coordinator: row.coordinator, digest: row.digest }
  }

  reject(tx: string, coordinator: string, digest: string): void {
    poolId.parse(tx)
    poolRunnerId.parse(coordinator)
    poolHash.parse(digest)
    this.atomic(() => {
      const previous = this.rejected(tx)
      if (previous !== undefined) {
        if (previous.coordinator !== coordinator || previous.digest !== digest) conflict()
        return
      }
      if (this.queries.get`SELECT 1 FROM tunnel_work WHERE tx = ${tx}` !== undefined) conflict()
      void this.queries.run`
        INSERT INTO tunnel_work (tx, coordinator, digest, required_revision, phase, graph, decision, pending)
        VALUES (${tx}, ${coordinator}, ${digest}, 52, 'aborted', '{"rejected":true}', '{"phase":"aborted"}', '{"runners":[]}')`
      trimReplay(this.queries, "rejected")
    })
  }

  locked(): PoolWork | undefined {
    const row = this.queries.get`SELECT tx, input_version FROM tunnel_lock WHERE id = 1` as
      | { tx: string; input_version: string }
      | undefined
    if (row === undefined) return undefined
    const held = this.work(row.tx)
    if (held === undefined || held.input !== row.input_version || terminal(held)) return conflict()
    return held
  }

  /** Prepared votes and unfinished decisions remain recoverable after a restart. */
  outstanding(): PoolWork[] {
    return (
      this.queries.all`
      SELECT * FROM tunnel_work WHERE decision IS NULL OR json_array_length(pending, '$.runners') > 0
        OR json_extract(graph, '$.metadata.leftForForget') = 1
      ORDER BY rowid` as WorkRow[]
    ).map(workOf)
  }

  begin(work: PoolWork): void {
    const checked = workShape.parse(work)
    if (terminal(checked)) return conflict()
    this.atomic(() => {
      if (
        this.locked() !== undefined ||
        this.queries.get`SELECT 1 FROM tunnel_work WHERE tx = ${checked.tx}` !== undefined
      )
        conflict()
      this.write(checked)
      void this.queries.run`
        INSERT INTO tunnel_lock (id, tx, input_version) VALUES (1, ${checked.tx}, ${checked.input})`
    })
  }

  /** Explicit departure keeps the old vote and boot fence, but frees only its own lock. */
  leaveForForget(tx: string): PoolWork {
    return this.atomic(() => {
      const held = this.work(tx)
      if (held === undefined) return conflict()
      if (held.metadata.leftForForget === true) return held
      if (terminal(held) || this.locked()?.tx !== tx) return conflict()
      const departed = { ...held, metadata: { ...held.metadata, leftForForget: true } }
      this.write(departed)
      void this.queries.run`DELETE FROM tunnel_lock WHERE tx = ${tx}`
      return departed
    })
  }

  save(work: PoolWork): void {
    const checked = workShape.parse(work)
    this.atomic(() => {
      if (this.rejected(checked.tx) !== undefined || this.finished(checked.tx) !== undefined)
        conflict()
      const held = this.work(checked.tx)
      if (held === undefined) {
        // An explicit unknown abort records its decision without acquiring or disturbing a lock.
        if (checked.phase !== "aborted") return conflict()
      } else {
        if (identity(held) !== identity(checked)) conflict()
        if ((held.metadata.leftForForget === true) !== (checked.metadata.leftForForget === true))
          conflict()
        if (
          terminal(held)
            ? held.phase !== checked.phase
            : held.phase === "prepared" && checked.phase === "preparing"
        )
          conflict()
        if (
          !terminal(held) &&
          held.metadata.leftForForget !== true &&
          this.locked()?.tx !== held.tx
        )
          conflict()
      }
      this.write(checked)
      if (terminal(checked)) {
        void this.queries.run`DELETE FROM tunnel_lock WHERE tx = ${checked.tx}`
        if (!checked.pending.length && held && (!terminal(held) || held.pending.length))
          this.delivered(checked.tx)
      }
    })
  }

  /** Delivery may finish out of proposal order. The final pending reply or
   * route release records its order in the existing decision, in that same
   * transaction. Older records fall back to insertion order. Recovery still
   * visits outstanding work in its original order, including late departures. */
  delivered(tx: string): void {
    void this.queries.run`
      UPDATE tunnel_work SET decision = json_set(decision, '$.completed',
        (SELECT max(coalesce(json_extract(decision,'$.completed'),rowid)) + 1 FROM tunnel_work))
      WHERE tx = ${tx} AND decision IS NOT NULL AND json_array_length(pending,'$.runners') = 0
        AND json_extract(decision,'$.completed') IS NULL
        AND NOT EXISTS (SELECT 1 FROM tunnel_routes WHERE tx = ${tx}
          AND json_extract(payload,'$.released') IS NOT 1)`
  }

  private write(work: PoolWork): void {
    const graph = JSON.stringify({
      input: work.input,
      proposal: work.proposal,
      tree: work.tree,
      metadata: work.metadata,
    })
    const decision = terminal(work) ? JSON.stringify({ phase: work.phase }) : null
    const pending = JSON.stringify({ runners: work.pending })
    void this.queries.run`
      INSERT INTO tunnel_work (tx, coordinator, digest, required_revision, phase, graph, decision, pending)
      VALUES (${work.tx}, ${work.coordinator}, ${work.digest}, ${work.revision}, ${work.phase}, ${graph}, ${decision}, ${pending})
      ON CONFLICT (tx) DO UPDATE SET phase = excluded.phase, graph = excluded.graph,
        decision = coalesce(tunnel_work.decision, excluded.decision), pending = excluded.pending`
  }
}

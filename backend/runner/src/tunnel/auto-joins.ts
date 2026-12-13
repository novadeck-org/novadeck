import { maxMachines, poolId, poolRoster, poolRunnerId } from "@novadeck/protocol"
import { z } from "zod"

import { linkCredential, readCredential } from "../devices/credential.js"
import type { Queries } from "../workspaces/queries.js"
import type { PoolSnapshot } from "./graph.js"

// Private runner metadata, never a setting exchanged with peers or exposed in the pool view.
const key = "pool.auto-joins"
const state = z.strictObject({
  version: z.literal(1),
  blocked: z
    .array(z.tuple([poolRunnerId, poolId]))
    .max(maxMachines)
    .refine((rows) => new Set(rows.map(([peer]) => peer)).size === rows.length),
})
type State = z.infer<typeof state>
type Link = [peer: string, edge: string]

/** Exclusion fences are bound to existing credentials. A fresh explicit pairing starts a new one.
 * Restore and capture methods join the journal transaction that records the corresponding drops. */
export class PoolAutoJoins {
  constructor(private readonly queries: Queries) {}

  /** Boot once before admission, restoring only durable exclusions and proved departures. */
  restore(): void {
    if (this.read() !== undefined) return
    const members = this.members()
    const here = this.identity()
    const drops = this.queries.all`SELECT DISTINCT runner_id FROM tunnel_drops` as {
      runner_id: string
    }[]
    const excluded = new Set(drops.map((drop) => drop.runner_id))
    const departed =
      (!members.has(here ?? "") && excluded.has(here ?? "")) ||
      (here !== undefined && this.departures(here, excluded))
    this.write({
      version: 1,
      blocked: this.links().filter(
        ([peer]) => !members.has(peer) && (departed || here === undefined || excluded.has(peer)),
      ),
    })
  }

  get unreadable(): boolean {
    return this.read() === null
  }

  allowed(peer: string, edge: string): boolean {
    if (!poolRunnerId.safeParse(peer).success || !poolId.safeParse(edge).success) return false
    try {
      const saved = this.read()
      if (
        saved == null ||
        !this.links().some(([id, credential]) => id === peer && credential === edge)
      )
        return false
      return !saved.blocked.some(([id, credential]) => id === peer && credential === edge)
    } catch {
      // A newer or damaged fence cannot grant automatic admission.
      return false
    }
  }

  /** Only a committed roster is installed here; staged/foreign history never captures a fence. */
  installed(snapshot: PoolSnapshot): void {
    this.restore()
    if (this.read() === null) return
    const members = new Set(snapshot.roster.members.map((member) => member.runnerId))
    const blocked = new Set<string>()
    for (const drop of snapshot.drops) {
      if (
        this.queries
          .get`SELECT 1 FROM tunnel_drops WHERE slot=${drop.slot} AND member=${drop.member}` !==
        undefined
      )
        continue
      if (!members.has(drop.runnerId)) blocked.add(drop.runnerId)
    }
    this.block(this.links().filter(([peer]) => blocked.has(peer)))
  }

  /** Capture the cut before replacing local membership, including ordinary links outside its tree. */
  decision(before: readonly PoolSnapshot[], after: readonly PoolSnapshot[], action: string): void {
    if (!["remove", "split", "forget"].includes(action)) return
    this.restore()
    if (this.read() === null) return
    const here = this.identity()
    if (here === undefined) throw new Error("A pool exclusion needs this runner's identity.")
    const input = before.find((snapshot) =>
      snapshot.roster.members.some((member) => member.runnerId === here),
    )
    if (input === undefined) return
    const output = after.find((snapshot) =>
      snapshot.roster.members.some((member) => member.runnerId === here),
    )
    const keep = new Set(output?.roster.members.map((member) => member.runnerId))
    const omitted = new Set(
      input.roster.members
        .filter((member) => !keep.has(member.runnerId))
        .map((member) => member.runnerId),
    )
    this.block(this.links().filter(([peer]) => output === undefined || omitted.has(peer)))
  }

  private read(): State | null | undefined {
    const row = this.queries.get`SELECT value FROM settings WHERE key=${key}`
    if (row === undefined) return undefined
    try {
      const parsed = state.safeParse(JSON.parse(row.value as string))
      return parsed.success ? parsed.data : null
    } catch {
      // Preserve future or damaged metadata. Only automatic admission fails closed.
      return null
    }
  }

  private write(value: State): void {
    void this.queries
      .run`INSERT INTO settings(key,value) VALUES(${key},${JSON.stringify(state.parse(value))})
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`
  }

  private block(links: readonly Link[]): void {
    const saved = this.read()
    if (saved == null) return
    const current = new Map(this.links())
    const blocked = new Map(saved.blocked.filter(([peer, edge]) => current.get(peer) === edge))
    for (const [peer, edge] of links) blocked.set(peer, edge)
    this.write({ version: 1, blocked: [...blocked] })
  }

  /** Compacted history has no roster authority. Full decisions prove only the local
   * departing side; a kept-side removal cannot fence unrelated ordinary links. */
  private departures(here: string, excluded: Set<string>): boolean {
    const rows = this.queries.all`
      SELECT tx,json_extract(graph,'$.input') AS input,
        json_extract(graph,'$.proposal.before') AS before,
        json_extract(graph,'$.proposal.after') AS after,
        json_array_length(graph,'$.proposal.after') AS outputs
      FROM tunnel_work WHERE phase='committed'
        AND coalesce(json_extract(graph,'$.finished'),0)<>1
        AND json_extract(graph,'$.proposal.action') IN ('remove','split','forget')` as {
      tx: string
      input: string
      before: string
      after: string
      outputs: number
    }[]
    let departed = false
    for (const row of rows) {
      const rosters = (hashes: string) =>
        (
          this.queries.all`
        SELECT roster FROM tunnel_snapshots WHERE tx=${row.tx}
          AND hash IN (SELECT value FROM json_each(${hashes}))` as { roster: string }[]
        ).flatMap((snapshot) => {
          const parsed = poolRoster.safeParse(JSON.parse(snapshot.roster))
          return parsed.success ? [parsed.data] : []
        })
      const input = rosters(row.before).find(
        (roster) =>
          roster.version === row.input && roster.members.some((member) => member.runnerId === here),
      )
      const outputs = rosters(row.after)
      // Missing staged output is not evidence that this runner was removed.
      if (input === undefined || outputs.length !== row.outputs || outputs.length === 0) continue
      const output = outputs.find((roster) =>
        roster.members.some((member) => member.runnerId === here),
      )
      if (output === undefined) departed = true
      else if (output.head?.slot !== input.head?.slot) {
        const kept = new Set(output.members.map((member) => member.runnerId))
        for (const member of input.members)
          if (!kept.has(member.runnerId)) excluded.add(member.runnerId)
      }
    }
    return departed
  }

  private identity(): string | undefined {
    const value = this.queries.get`SELECT value FROM settings WHERE key='identity.id'`?.value
    return typeof value === "string" && poolRunnerId.safeParse(value).success ? value : undefined
  }

  private members(): Set<string> {
    const row = this.queries.get`SELECT roster FROM tunnel_current WHERE id=1`
    return new Set(
      row === undefined
        ? []
        : poolRoster
            .parse(JSON.parse(row.roster as string))
            .members.map((member) => member.runnerId),
    )
  }

  private links(): Link[] {
    const rows = this.queries
      .all`SELECT runner_id, key_id, outbound FROM links WHERE removed_at IS NULL
      ORDER BY runner_id LIMIT ${maxMachines + 1}` as {
      runner_id: string
      key_id: string | null
      outbound: string | null
    }[]
    if (rows.length > maxMachines)
      throw new Error("Too many links to record automatic pool exclusions.")
    return rows.flatMap((row): Link[] => {
      const edge =
        row.outbound === null ? row.key_id : readCredential(row.outbound, linkCredential)?.id
      return typeof edge === "string" &&
        poolId.safeParse(edge).success &&
        poolRunnerId.safeParse(row.runner_id).success
        ? [[row.runner_id, edge]]
        : []
    })
  }
}

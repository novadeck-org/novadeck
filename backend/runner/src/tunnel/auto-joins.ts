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

  /** Boot once before admission. Legacy history conservatively fences surviving non-member links. */
  restore(): void {
    if (this.read() !== undefined) return
    const members = this.members()
    const here = this.identity()
    const drops = this.queries.all`SELECT DISTINCT runner_id FROM tunnel_drops` as {
      runner_id: string
    }[]
    const excluded = new Set(drops.map((drop) => drop.runner_id))
    // Compaction can remove the old removal roster; never turn that absence into permission.
    const departed =
      (members.size === 0 && excluded.size > 0) ||
      excluded.has(here ?? "") ||
      this.queries.get`
      SELECT 1 FROM tunnel_work WHERE phase = 'committed' AND (
        json_extract(graph,'$.proposal.action') IN ('remove','split','forget')
        OR json_extract(graph,'$.finished') = 1) LIMIT 1` !== undefined
    this.write({
      version: 1,
      blocked: this.links().filter(
        ([peer]) => !members.has(peer) && (departed || here === undefined || excluded.has(peer)),
      ),
    })
  }

  allowed(peer: string, edge: string): boolean {
    if (!poolRunnerId.safeParse(peer).success || !poolId.safeParse(edge).success) return false
    try {
      const saved = this.read()
      if (
        saved === undefined ||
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

  private read(): State | undefined {
    const row = this.queries.get`SELECT value FROM settings WHERE key=${key}`
    return row === undefined ? undefined : state.parse(JSON.parse(row.value as string))
  }

  private write(value: State): void {
    void this.queries
      .run`INSERT INTO settings(key,value) VALUES(${key},${JSON.stringify(state.parse(value))})
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`
  }

  private block(links: readonly Link[]): void {
    const saved = this.read()!
    const current = new Map(this.links())
    const blocked = new Map(saved.blocked.filter(([peer, edge]) => current.get(peer) === edge))
    for (const [peer, edge] of links) blocked.set(peer, edge)
    this.write({ version: 1, blocked: [...blocked] })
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

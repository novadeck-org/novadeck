import { poolRecoverySince, type PoolRoster, type RunnerRef } from "@novadeck/protocol"

import type { Queries } from "../workspaces/queries.js"
import { routeTree } from "./graph.js"

type Observations = [number, number][]

/** Phone-service capability is distinct from the committed graph used by membership changes.
 * A handshake wins over any earlier observation. Relays for an observation follow the
 * committed tree rooted at the member whose revision was observed. These persisted
 * revision hints never authorize surrender: that needs each hop's current exchange proof. */
export class PoolCapabilities {
  private version: string | undefined
  private readonly branches = new Map<string, { parent: string | undefined; children: string[] }>()
  constructor(
    private readonly queries: Queries,
    private readonly here: string,
  ) {}

  branch(roster: PoolRoster, id: string) {
    if (this.version !== roster.version) {
      this.version = roster.version
      this.branches.clear()
    }
    const saved = this.branches.get(id)
    if (saved) return saved
    // Compute paths from the committed graph even for members whose capability
    // is unknown. A missing greeting is recovered over these same paths.
    const tree = routeTree(
      roster,
      id,
      undefined,
      Object.fromEntries(roster.members.map((m) => [m.runnerId, poolRecoverySince])),
    )
    const branch = {
      parent: tree.find((row) => row.runnerId === this.here)?.parent ?? undefined,
      children: tree.filter((row) => row.parent === this.here).map((row) => row.runnerId),
    }
    this.branches.set(id, branch)
    return branch
  }

  private parent(roster: PoolRoster, id: string) {
    return this.branch(roster, id).parent
  }

  private observed() {
    return new Map(
      (
        this.queries.all`SELECT member,revision FROM tunnel_members` as {
          member: string
          revision: number | null
        }[]
      ).map((row) => [row.member, row.revision]),
    )
  }

  private record(member: string, revision: number, replayed: boolean): boolean {
    // Keep a known downgrade durable during recovery, including if this process
    // stops between the next offer and the revocation barrier.
    if (revision >= poolRecoverySince && !replayed) return false
    return (
      this.queries
        .run`UPDATE tunnel_members SET revision=${revision} WHERE member=${member} AND revision IS NOT ${revision}`
        .changes !== 0
    )
  }

  local(
    roster: PoolRoster,
    connected: (id: string) => number | undefined,
    replayed: (id: string) => boolean,
  ): boolean {
    let changed = false
    for (const member of roster.members) {
      const id = member.runnerId
      if (id === this.here || this.parent(roster, id) !== id) continue
      const revision = connected(id)
      if (revision !== undefined && this.record(member.member, revision, replayed(id)))
        changed = true
    }
    return changed
  }

  offer(roster: PoolRoster, to: string): Observations {
    const rows: Observations = []
    const saved = this.observed()
    for (const [index, member] of roster.members.entries()) {
      const id = member.runnerId
      const revision = saved.get(member.member)
      if (revision != null && id !== this.here && this.parent(roster, id) !== to)
        rows.push([index, revision])
    }
    return rows
  }

  receive(roster: PoolRoster, from: string, rows: Observations, replayed: boolean): boolean {
    let changed = false
    for (const [index, revision] of rows) {
      const member = roster.members[index]
      if (!member || member.runnerId === from || this.parent(roster, member.runnerId) !== from)
        continue
      if (this.record(member.member, revision, replayed)) changed = true
    }
    return changed
  }

  /** The recovery floor remains 52; live surrender agreement has a separate barrier. */
  blocker(roster: PoolRoster): RunnerRef | undefined {
    const saved = this.observed()
    const member = roster.members.find(
      (m) => m.runnerId !== this.here && (saved.get(m.member) ?? 0) < poolRecoverySince,
    )
    return member && { id: member.runnerId, name: member.name }
  }
}

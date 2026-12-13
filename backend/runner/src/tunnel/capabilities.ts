import { poolRecoverySince, type PoolRoster, type RunnerRef } from "@novadeck/protocol"

import type { Queries } from "../workspaces/queries.js"
import { routeTree } from "./graph.js"

type Observations = [number, number][]

/** Phone-service capability is distinct from the committed graph used by membership changes.
 * A handshake wins over any earlier observation. Relays for an observation follow the
 * committed tree rooted at the member whose revision was observed. */
export class PoolCapabilities {
  private version: string | undefined
  private readonly parents = new Map<string, string>()
  constructor(
    private readonly queries: Queries,
    private readonly here: string,
  ) {}

  private parent(roster: PoolRoster, id: string): string | undefined {
    if (this.version !== roster.version) {
      this.version = roster.version
      this.parents.clear()
    }
    if (id === this.here) return undefined
    const saved = this.parents.get(id)
    if (saved) return saved
    const parent = routeTree(roster, id).find((row) => row.runnerId === this.here)?.parent
    if (!parent) return undefined
    this.parents.set(id, parent)
    return parent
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

  private record(member: string, revision: number): boolean {
    return (
      this.queries
        .run`UPDATE tunnel_members SET revision=${revision} WHERE member=${member} AND revision IS NOT ${revision}`
        .changes !== 0
    )
  }

  local(roster: PoolRoster, connected: (id: string) => number | undefined): boolean {
    let changed = false
    for (const member of roster.members) {
      const id = member.runnerId
      if (id === this.here || this.parent(roster, id) !== id) continue
      const revision = connected(id)
      if (revision !== undefined && this.record(member.member, revision)) changed = true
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

  receive(roster: PoolRoster, from: string, rows: Observations): boolean {
    let changed = false
    for (const [index, revision] of rows) {
      const member = roster.members[index]
      if (!member || member.runnerId === from || this.parent(roster, member.runnerId) !== from)
        continue
      if (this.record(member.member, revision)) changed = true
    }
    return changed
  }

  blocker(roster: PoolRoster): RunnerRef | undefined {
    const saved = this.observed()
    const member = roster.members.find(
      (m) => m.runnerId !== this.here && (saved.get(m.member) ?? 0) < poolRecoverySince,
    )
    return member && { id: member.runnerId, name: member.name }
  }
}

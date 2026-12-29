import { workLimits } from "@novadeck/protocol"

import type { Merge } from "../checkouts/repository.js"
import { mayConflict } from "./lines.js"

/** For each root, the others it conflicts with and the files. */
export type Conflicting = ReadonlyMap<string, ReadonlyMap<string, ReadonlySet<string>>>

/** A work as it is compared with the others of its repository. */
export type Compared = {
  readonly root: string
  readonly read: {
    readonly common: string | undefined
    readonly commit: string
    /** What it changed; a work that changed nothing conflicts with nothing. */
    readonly changed: { readonly size: number }
    /** Every path it touched: a rename's old one too, which another work may have changed. */
    readonly touched: ReadonlySet<string>
    readonly skipped: boolean
  }
}

/** How many pairs of works are merged in one pass. */
const pairsPerPass = 24

/** What two works' last merge told: the commits it was of, the files, and in which pass. */
type Told = {
  readonly commits: string
  readonly files: ReadonlySet<string>
  readonly pass: number
}

/**
 * Which works of one repository conflict with each other, told by merging each pair that changed a
 * file in common, a few pairs a pass. A pair is merged once for the commits it is at, however many
 * pairs there are, and not again until one of its works changes; until its turn comes then, what
 * it last told stands. Pairs never merged go first, then those merged longest ago, so one work
 * that changes all the time holds up no other.
 */
export class Pairs {
  private known = new Map<string, Told>()
  private pass = 0

  /**
   * The conflicts among these works, all there are. `merge` merges one into another; `untold`
   * hears of two whose merge git couldn't tell this time: it is tried again, as not known is not
   * "no conflict".
   */
  async among<T extends Compared>(
    works: readonly T[],
    merge: (a: T, b: T) => Promise<Merge>,
    untold: (a: T, b: T) => void,
  ): Promise<Conflicting> {
    this.pass += 1
    // Only the pairs of this pass are kept: one whose work closed, or shares no file now, goes.
    const seen = new Map<string, Told>()
    const due: { key: string; commits: string; a: T; b: T; last: number }[] = []
    const pairs: { key: string; a: T; b: T }[] = []
    const sets = works.map(({ read }) => ({
      paths: read.touched,
      truncated: read.changed.size > workLimits.files || read.skipped,
    }))
    for (const [first, one] of works.entries())
      for (let second = first + 1; second < works.length; second += 1) {
        const other = works[second]!
        if (!one.read.common || one.read.common !== other.read.common) continue
        if (one.read.changed.size === 0 || other.read.changed.size === 0) continue
        if (!mayConflict(sets[first]!, sets[second]!)) continue
        // The same pair whatever order the works come in.
        const [a, b] = one.root < other.root ? [one, other] : [other, one]
        const key = `${a.root}\0${b.root}`
        const commits = `${a.read.commit} ${b.read.commit}`
        const told = this.known.get(key)
        if (told) seen.set(key, told)
        pairs.push({ key, a, b })
        if (told?.commits !== commits) due.push({ key, commits, a, b, last: told?.pass ?? 0 })
      }
    for (const { key, commits, a, b } of due
      .toSorted((x, y) => x.last - y.last)
      .slice(0, pairsPerPass)) {
      // eslint-disable-next-line no-await-in-loop -- Each pair is merged in turn.
      const merged = await merge(a, b)
      if (merged.state === "unknown") {
        // This git can't merge at all: no use asking for the rest, or reading the two again.
        if (merged.unable) break
        // Asked again, but after the others: one git never tells holds up none of them.
        const files = seen.get(key)?.files ?? new Set<string>()
        seen.set(key, { commits: "", files, pass: this.pass })
        untold(a, b)
        continue
      }
      const files = new Set(merged.state === "conflict" ? merged.files : [])
      seen.set(key, { commits, files, pass: this.pass })
    }
    this.known = seen
    const result = new Map<string, Map<string, ReadonlySet<string>>>()
    const add = (root: string, other: string, files: ReadonlySet<string>) => {
      const mine = result.get(root)
      if (mine) mine.set(other, files)
      else result.set(root, new Map([[other, files]]))
    }
    for (const { key, a, b } of pairs) {
      const files = seen.get(key)?.files
      if (!files || files.size === 0) continue
      add(a.root, b.root, files)
      add(b.root, a.root, files)
    }
    return result
  }
}

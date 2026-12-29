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

/** How many new pairs of works are merged in one pass. */
const pairsPerPass = 24

/**
 * Which works of one repository conflict with each other, told by merging each pair that changed a
 * file in common. A pair is merged once for the commits it is at: its answer is kept for as long as
 * both works stand there, however many pairs there are, so a repository of many worktrees is
 * compared a few pairs a pass until all are, and then not again until one changes.
 */
export class Pairs {
  private known = new Map<string, readonly string[]>()

  /**
   * The conflicts among these works, all there are. `merge` merges one into another; `untold`
   * hears of two whose merge git couldn't tell: nothing is kept of them, as not known is not "no
   * conflict".
   */
  async among<T extends Compared>(
    works: readonly T[],
    merge: (a: T, b: T) => Promise<Merge>,
    untold: (a: T, b: T) => void,
  ): Promise<Conflicting> {
    const result = new Map<string, Map<string, ReadonlySet<string>>>()
    // Only the pairs seen in this pass are kept: one whose work changed or closed goes.
    const seen = new Map<string, readonly string[]>()
    let budget = pairsPerPass
    const add = (root: string, other: string, files: readonly string[]) => {
      const mine = result.get(root) ?? new Map<string, ReadonlySet<string>>()
      mine.set(other, new Set(files))
      result.set(root, mine)
    }
    const sets = works.map(({ read }) => ({
      paths: read.touched,
      truncated: read.changed.size > workLimits.files || read.skipped,
    }))
    for (const [first, a] of works.entries())
      for (let second = first + 1; second < works.length; second += 1) {
        const b = works[second]!
        if (!a.read.common || a.read.common !== b.read.common) continue
        if (a.read.changed.size === 0 || b.read.changed.size === 0) continue
        if (!mayConflict(sets[first]!, sets[second]!)) continue
        const key = `${a.read.commit} ${b.read.commit}`
        let files = seen.get(key) ?? this.known.get(key)
        if (!files) {
          if (budget === 0) continue
          budget -= 1
          // eslint-disable-next-line no-await-in-loop -- Each pair is merged in turn.
          const merged = await merge(a, b)
          if (merged.state === "unknown") {
            untold(a, b)
            continue
          }
          files = merged.state === "conflict" ? merged.files : []
        }
        seen.set(key, files)
        if (files.length === 0) continue
        add(a.root, b.root, files)
        add(b.root, a.root, files)
      }
    this.known = seen
    return result
  }
}

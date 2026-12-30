import { describe, expect, it } from "vitest"

import type { Merge } from "../checkouts/repository.js"
import { Pairs, type Compared, type Conflicting } from "./pairs.js"

/** A work that changed these files, at a commit of its own. */
const work = (name: string, files: readonly string[], commit = `${name}-1`): Compared => ({
  root: `/${name}`,
  read: {
    common: "/repo/.git",
    commit,
    changed: new Set(files),
    touched: new Set(files),
    skipped: false,
  },
})

/** Passes over works whose every merge ends as `merge` says, counting the merges each made. */
const passes = (merge: () => Merge = () => ({ state: "conflict", files: ["a"] })) => {
  const pairs = new Pairs()
  const untold: string[] = []
  return {
    untold,
    pass: async (works: readonly Compared[]) => {
      let merges = 0
      const found = await pairs.among(
        works,
        async () => {
          merges += 1
          return merge()
        },
        (a, b) => untold.push(`${a.root} ${b.root}`),
      )
      return { merges, conflicts: told(found) }
    },
  }
}

/** How many pairs are told to conflict. */
const told = (found: Conflicting): number =>
  [...found.values()].reduce((sum, others) => sum + others.size, 0) / 2

describe("the conflicts among a repository's works", () => {
  it("merges each pair once, however many there are, a few a pass", async () => {
    // 40 works on one file are 780 pairs.
    const works = Array.from({ length: 40 }, (_, at) => work(`w${at}`, ["a"]))
    const { pass } = passes()
    let merges = 0
    let before = 0
    for (let at = 0; at < 33; at += 1) {
      // eslint-disable-next-line no-await-in-loop -- One pass after another.
      const now = await pass(works)
      expect(now.merges).toBeLessThanOrEqual(24)
      // What was told stays told while the rest is compared.
      expect(now.conflicts).toBeGreaterThanOrEqual(before)
      before = now.conflicts
      merges += now.merges
    }
    expect({ merges, told: before }).toEqual({ merges: 780, told: 780 })
    expect(await pass(works)).toEqual({ merges: 0, conflicts: 780 })
  })

  it("merges again only the pairs of a work that changed", async () => {
    const works = ["a", "b", "c", "d"].map((name) => work(name, ["a"]))
    const { pass } = passes()
    expect(await pass(works)).toEqual({ merges: 6, conflicts: 6 })
    const moved = [work("a", ["a"], "a-2"), ...works.slice(1)]
    expect(await pass(moved)).toEqual({ merges: 3, conflicts: 6 })
    expect(await pass(moved)).toEqual({ merges: 0, conflicts: 6 })
  })

  it("merges no pair that changed no file in common, changed nothing or is of two repositories", async () => {
    const { pass } = passes()
    const other = work("d", ["a"])
    expect(
      await pass([
        work("a", ["a"]),
        work("b", ["b"]),
        work("c", []),
        { ...other, read: { ...other.read, common: "/other/.git" } },
      ]),
    ).toEqual({ merges: 0, conflicts: 0 })
  })

  it("keeps nothing of a merge git couldn't tell, and says which", async () => {
    let answer: Merge = { state: "unknown" }
    const { pass, untold } = passes(() => answer)
    const works = [work("a", ["a"]), work("b", ["a"])]
    expect(await pass(works)).toEqual({ merges: 1, conflicts: 0 })
    expect(untold).toEqual(["/a /b"])
    answer = { state: "conflict", files: ["a"] }
    expect(await pass(works)).toEqual({ merges: 1, conflicts: 1 })
  })

  it("compares every pair, though one work changes all the time, and keeps what it told", async () => {
    // 30 works on one file are 435 pairs, 29 of them the busy one's.
    const works = Array.from({ length: 29 }, (_, at) => work(`w${at}`, ["a"]))
    const { pass } = passes()
    let before = 0
    for (let at = 0; at < 40; at += 1) {
      // eslint-disable-next-line no-await-in-loop -- One pass after another.
      const now = await pass([work("busy", ["a"], `busy-${at}`), ...works])
      expect(now.conflicts).toBeGreaterThanOrEqual(before)
      before = now.conflicts
    }
    expect(before).toBe(435)
  })

  it("asks once a pass, and reads nothing again, where git can't merge at all", async () => {
    const { pass, untold } = passes(() => ({ state: "unknown", unable: true }))
    const works = ["a", "b", "c", "d"].map((name) => work(name, ["a"]))
    expect(await pass(works)).toEqual({ merges: 1, conflicts: 0 })
    expect(await pass(works)).toEqual({ merges: 1, conflicts: 0 })
    expect(untold).toEqual([])
  })

  it("compares the others, though git never tells some", async () => {
    const pairs = new Pairs()
    // 29 of its pairs are more than one pass merges.
    const works = [
      work("broken", ["a"]),
      ...Array.from({ length: 29 }, (_, at) => work(`w${at}`, ["a"])),
    ]
    let found: Conflicting = new Map()
    for (let at = 0; at < 60; at += 1)
      // eslint-disable-next-line no-await-in-loop -- One pass after another.
      found = await pairs.among(
        works,
        async (a, b) =>
          [a.root, b.root].includes("/broken")
            ? { state: "unknown" }
            : { state: "conflict", files: ["a"] },
        () => {},
      )
    expect(told(found)).toBe(406)
  })
})

import { describe, expect, it } from "../test"
import { alongTeam, sidebarFlowPath, teamOfPair } from "./flow-path"

describe("a message's way in a sidebar list", () => {
  const to = { y: 300, left: 56 }

  it("runs out of the sender's row, along the rail's border and into the receiver's row", () => {
    expect(sidebarFlowPath(43, 600, to, { y: 120, left: 56 })).toEqual([
      [56, 120],
      [43, 120],
      [43, 300],
      [56, 300],
    ])
  })

  it("comes in at the list's edge from a sender out of view, or from the bell at its top", () => {
    expect(sidebarFlowPath(43, 600, to, { y: 900, left: 56 })?.[0]).toEqual([43, 600])
    expect(sidebarFlowPath(43, 600, to, "edge")).toEqual([
      [43, 0],
      [43, 300],
      [56, 300],
    ])
  })

  it("only lands where nothing sends it along the border", () => {
    expect(sidebarFlowPath(43, 600, to, undefined)).toEqual([
      [43, 300],
      [56, 300],
    ])
  })

  it("has no way while the receiver's row is out of view", () => {
    expect(sidebarFlowPath(43, 600, { y: 640, left: 56 }, "edge")).toBeUndefined()
  })
})

describe("a message's way along a team's wire", () => {
  // The wire's ways out of the lead's cursor to two workers, sharing the trunk to a junction.
  const toA: readonly [number, number][] = [
    [0, 0],
    [10, 0],
    [10, 50],
    [20, 50],
  ]
  const toB: readonly [number, number][] = [
    [0, 0],
    [10, 0],
    [10, 90],
    [20, 90],
  ]

  it("runs back along the sender's way to where the two part, then on along the receiver's", () => {
    expect(alongTeam(toA, toB)).toEqual([
      [20, 50],
      [10, 50],
      [10, 0],
      [10, 90],
      [20, 90],
    ])
  })

  it("runs a worker's way whole to or from the lead", () => {
    expect(alongTeam([[0, 0]], toB)).toEqual(toB)
    expect(alongTeam(toB, [[0, 0]])).toEqual(toB.toReversed())
  })

  it("finds the team both ends are in", () => {
    const teams = [
      { lead: "l", workers: ["a", "b"] },
      { lead: "b", workers: ["c"] },
    ]
    expect(teamOfPair(teams, "a", "b")?.index).toBe(0)
    expect(teamOfPair(teams, "c", "b")?.index).toBe(1)
    expect(teamOfPair(teams, "a", "c")).toBeUndefined()
  })
})

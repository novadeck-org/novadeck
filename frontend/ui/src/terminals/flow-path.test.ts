import { describe, expect, it } from "../test"
import { sidebarFlowPath } from "./flow-path"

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

import { describe, expect, it } from "../../test"
import { canvasFlowPath } from "./flow-path"

const rects = new Map([
  ["a", { id: "a", x: 0, y: 0, width: 400, height: 300 }],
  ["b", { id: "b", x: 600, y: 200, width: 400, height: 300 }],
])

describe("a message's way on the canvas", () => {
  it("runs from the sender's edge to the receiver's, at their header lines, at right angles", () => {
    expect(canvasFlowPath(rects, { id: "m", from: "a", to: "b" }, 20)).toEqual([
      [400, 20],
      [500, 20],
      [500, 220],
      [600, 220],
    ])
  })

  it("only lands, into the receiver's left edge, without a sender on the canvas", () => {
    const path = canvasFlowPath(rects, { id: "m", from: null, to: "b" }, 20)!
    expect(path).toHaveLength(2)
    expect(path.at(-1)).toEqual([600, 220])
  })

  it("has no way to a receiver not on the canvas", () => {
    expect(canvasFlowPath(rects, { id: "m", from: "a", to: "gone" }, 20)).toBeUndefined()
  })
})

import { describe, expect, it } from "../../test"
import { gridFlowPath } from "./flow-path"
import { teamRoutes } from "./team-route"

// Two tiles side by side and one under the first, 16px apart.
const boxes = [
  { id: "a", left: 0, top: 0, width: 400, height: 300 },
  { id: "b", left: 416, top: 0, width: 400, height: 300 },
  { id: "c", left: 0, top: 316, width: 400, height: 300 },
]

describe("a message's way through the Grid", () => {
  it("runs the gutters from the sender's tile and into the receiver's edge at its header line", () => {
    const path = gridFlowPath(boxes, { id: "m", from: "a", to: "c" }, 16, 816)!
    expect(path[0]).toEqual([0, 27])
    expect(path.at(-1)).toEqual([0, 343])
    for (const [x, y] of path)
      expect(
        boxes.some(
          (box) =>
            x > box.left && x < box.left + box.width && y > box.top && y < box.top + box.height,
        ),
      ).toBe(false)
  })

  it("only lands, from the gutter, for the person's answer or a sender with no tile", () => {
    const tick = [
      [408, 27],
      [416, 27],
    ]
    expect(gridFlowPath(boxes, { id: "m", from: null, to: "b" }, 16, 816)).toEqual(tick)
    expect(gridFlowPath(boxes, { id: "m", from: "gone", to: "b" }, 16, 816)).toEqual(tick)
  })

  it("has no way to a receiver with no tile", () => {
    expect(gridFlowPath(boxes, { id: "m", from: "a", to: "gone" }, 16, 816)).toBeUndefined()
  })
})

describe("a message within a team in the Grid", () => {
  it("runs the way the team's drawn wire takes", () => {
    const teams = [{ lead: "a", workers: ["b", "c"] }]
    const drawn = teamRoutes(boxes, teams, 16, 816)[0]!.workers.find((each) => each.id === "c")!
    const path = gridFlowPath(boxes, { id: "m", from: "a", to: "c" }, 16, 816, teams)!
    expect(path.slice(1, -1)).toEqual(drawn.path)
  })
})

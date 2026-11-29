import type { FlowPoint, ViewFlow } from "../../terminals/FlowPulse"
import { headerLine, teamRoute, type TileBox } from "./team-route"

// Where a message runs in the Grid: through the gutters from the sender's tile to the receiver's,
// the way the team wire would join them (team-route.ts), and on into the receiver's left edge at
// its header line. Only the last stretch, the tick into the receiver, while the sender has no
// tile or no way through reaches it. None while the receiver has no tile.
export const gridFlowPath = (
  boxes: readonly TileBox[],
  flow: ViewFlow,
  gap: number,
  width: number,
): readonly FlowPoint[] | undefined => {
  const into = boxes.find((box) => box.id === flow.to)
  if (!into) return undefined
  const y = into.top + headerLine
  const tick: FlowPoint[] = [
    [into.left - gap / 2, y],
    [into.left, y],
  ]
  if (flow.from === null || flow.from === flow.to) return tick
  const path = teamRoute(boxes, flow.from, [flow.to], gap, width)?.workers[0]?.path
  return path?.length ? [...path, [into.left, y]] : tick
}

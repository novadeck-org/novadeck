import type { FlowPoint, ViewFlow } from "../../terminals/FlowPulse"
import { stackGap, teamRoute, type Member } from "./team-route"

// Where a message runs on the canvas, in its own units: from the sender's window to the
// receiver's, the way the team wire would join them (team-route.ts), out of the sender's edge at
// its header line, along a trunk, into the receiver's edge at its header line. Only the last
// stretch, into the receiver's left edge, while the sender's window isn't on the canvas. None
// while the receiver's isn't. `headerLine` is how far down a window its header line runs.
export const canvasFlowPath = (
  rects: ReadonlyMap<string, Member>,
  flow: ViewFlow,
  headerLine: number,
): readonly FlowPoint[] | undefined => {
  const into = rects.get(flow.to)
  if (!into) return undefined
  const from = flow.from === null || flow.from === flow.to ? undefined : rects.get(flow.from)
  const path = from && teamRoute(from, [into], headerLine)?.paths[0]?.points
  if (path?.length) return path.map(({ x, y }): FlowPoint => [x, y])
  const y = into.y + headerLine
  return [
    [into.x - stackGap / 2, y],
    [into.x, y],
  ]
}

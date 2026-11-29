import type { Team } from "@novadeck/core/derivations"

import { alongTeam, teamOfPair } from "../../terminals/flow-path"
import type { FlowPoint, ViewFlow } from "../../terminals/FlowPulse"
import { stackGap, teamRoute, type Member } from "./team-route"

const points = (path: readonly { readonly x: number; readonly y: number }[]): FlowPoint[] =>
  path.map(({ x, y }): FlowPoint => [x, y])

// Where a message runs on the canvas, in its own units: from the sender's window to the
// receiver's, along their team's wire where they're in one, as CanvasTeamWire routes it with every
// teammate on the canvas, else the way a wire would join the two (team-route.ts): out of the
// sender's edge at its header line, along a trunk, into the receiver's edge at its header line. Only the last
// stretch, into the receiver's left edge, while the sender's window isn't on the canvas. None
// while the receiver's isn't. `headerLine` is how far down a window its header line runs.
export const canvasFlowPath = (
  rects: ReadonlyMap<string, Member>,
  flow: ViewFlow,
  headerLine: number,
  teams: readonly Team[] = [],
): readonly FlowPoint[] | undefined => {
  const into = rects.get(flow.to)
  if (!into) return undefined
  const from = flow.from === null || flow.from === flow.to ? undefined : rects.get(flow.from)
  const pair = from && teamOfPair(teams, from.id, into.id)
  if (pair) {
    const { lead, workers } = pair.team
    const route = teamRoute(
      rects.get(lead),
      workers.flatMap((id) => rects.get(id) ?? []),
      headerLine,
    )
    // A worker's way from the lead; the lead's own is where the other member's way leaves it,
    // on whichever side that is.
    const toWorker = (id: string): readonly FlowPoint[] | undefined => {
      const path = route?.paths.find((each) => each.id === id)?.points
      return path && points(path)
    }
    const a = from.id === lead ? undefined : toWorker(from.id)
    const b = into.id === lead ? undefined : toWorker(into.id)
    const ends = a && b ? [a, b] : a ? [a, [a[0]!]] : b ? [[b[0]!], b] : undefined
    if (ends) return alongTeam(ends[0]!, ends[1]!)
  }
  const path = from && teamRoute(from, [into], headerLine)?.paths[0]?.points
  if (path?.length) return points(path)
  const y = into.y + headerLine
  return [
    [into.x - stackGap / 2, y],
    [into.x, y],
  ]
}

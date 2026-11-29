import type { Team } from "@novadeck/core/derivations"

import { alongTeam, teamOfPair } from "../../terminals/flow-path"
import type { FlowPoint, ViewFlow } from "../../terminals/FlowPulse"
import { headerLine, teamRoute, teamRoutes, type TileBox } from "./team-route"

// Where a message runs in the Grid: through the gutters from the sender's tile to the receiver's,
// along their team's wire where they're in one, as GridTeamWire routes every team (`teams`, in its
// order), else the way a wire would join the two (team-route.ts), and on into the receiver's left
// edge at its header line. Only the last stretch, the tick into the receiver, while the sender has no
// tile or no way through reaches it. None while the receiver has no tile.
export const gridFlowPath = (
  boxes: readonly TileBox[],
  flow: ViewFlow,
  gap: number,
  width: number,
  teams: readonly Team[] = [],
): readonly FlowPoint[] | undefined => {
  const into = boxes.find((box) => box.id === flow.to)
  if (!into) return undefined
  const y = into.top + headerLine
  const tick: FlowPoint[] = [
    [into.left - gap / 2, y],
    [into.left, y],
  ]
  const sender = flow.from === null ? undefined : boxes.find((box) => box.id === flow.from)
  if (!sender || sender === into) return tick
  const out: FlowPoint = [sender.left, sender.top + headerLine]
  const pair = teamOfPair(teams, sender.id, into.id)
  const route = pair && teamRoutes(boxes, teams, gap, width)[pair.index]
  if (route) {
    const fromLead = (id: string): readonly FlowPoint[] | undefined =>
      id === pair.team.lead ? [route.cursor] : route.workers.find((each) => each.id === id)?.path
    const a = fromLead(sender.id)
    const b = fromLead(into.id)
    if (a && b) return [out, ...alongTeam(a, b), [into.left, y]]
  }
  const path = teamRoute(boxes, sender.id, [into.id], gap, width)?.workers[0]?.path
  return path?.length ? [out, ...path, [into.left, y]] : tick
}

import type { Team } from "@novadeck/core/derivations"
import { useStore, ViewportPortal, type ReactFlowState } from "@xyflow/react"
import { useCallback, useMemo } from "react"

import { FlowPulse, type ViewFlow } from "../../terminals/FlowPulse"
import { canvasFlowPath } from "./flow-path"
import { chromeScaleAt, terminalHeaderHeight } from "./geometry"
import type { Member } from "./team-route"
import type { TerminalNode } from "./types"

// The messages flowing between the canvas's windows (message-flow.css), in its viewport beneath
// the windows, as the team wire is, so it pans and zooms with them; its lines stay one screen
// pixel at any zoom. Mounted only while one flows, so a pan or zoom renders nothing otherwise.
export const CanvasFlow = ({
  flows,
  teams,
}: {
  flows: readonly ViewFlow[]
  // Every team: a message within one runs its wire, routed with every teammate on the canvas.
  teams: readonly Team[]
}): React.JSX.Element | null => (flows.length ? <Flows flows={flows} teams={teams} /> : null)

const Flows = ({
  flows,
  teams,
}: {
  flows: readonly ViewFlow[]
  teams: readonly Team[]
}): React.JSX.Element => {
  // The windows the flows name, and their teammates, whom their team's wire is routed past.
  const ids = useMemo(() => {
    const named = flows.flatMap((flow) => (flow.from ? [flow.from, flow.to] : [flow.to]))
    const crews = teams.flatMap((team) =>
      [team.lead, ...team.workers].some((id) => named.includes(id))
        ? [team.lead, ...team.workers]
        : [],
    )
    return [...new Set([...named, ...crews])]
  }, [flows, teams])
  // Each window a flow names that is on the canvas, as one string, so this renders only when
  // one moves, as the team wire reads them (CanvasTeamWire.tsx).
  const members = useStore(
    useCallback(
      (state: ReactFlowState) =>
        JSON.stringify(
          ids.flatMap((id) => {
            const node = state.nodeLookup.get(id)
            if (!node || node.hidden || (node.data as Partial<TerminalNode["data"]>).hiding)
              return []
            const { x, y } = node.internals.positionAbsolute
            return [
              [
                id,
                x,
                y,
                node.measured.width ?? node.width ?? 0,
                node.measured.height ?? node.height ?? 0,
              ],
            ]
          }),
        ),
      [ids],
    ),
  )
  const zoom = useStore((state) => state.transform[2])
  const drawn = useMemo(() => {
    const rects = new Map(
      (JSON.parse(members) as [string, number, number, number, number][]).map(
        ([id, x, y, width, height]): [string, Member] => [id, { id, x, y, width, height }],
      ),
    )
    // Under the window's 1px border, half way down its header, as the team wire meets it.
    const headerLine = 1 + (terminalHeaderHeight * chromeScaleAt(zoom)) / 2
    return flows.flatMap((flow) => {
      const points = canvasFlowPath(rects, flow, headerLine, teams)
      return points ? [{ id: flow.id, points }] : []
    })
  }, [flows, teams, members, zoom])
  return (
    <ViewportPortal>
      <div className="canvas-message-flow" aria-hidden>
        {drawn.map((each) => (
          <FlowPulse key={each.id} points={each.points} px={1 / zoom} />
        ))}
      </div>
    </ViewportPortal>
  )
}

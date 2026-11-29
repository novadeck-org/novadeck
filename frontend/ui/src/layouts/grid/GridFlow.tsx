import { useMemo } from "react"

import { FlowPulse, type ViewFlow } from "../../terminals/FlowPulse"
import { gridFlowPath } from "./flow-path"
import type { TileBox } from "./team-route"

// The messages flowing between the Grid's tiles (message-flow.css), in the grid's frame under
// the tiles, so it scrolls with them. Its pulses keep to the gutters.
export const GridFlow = ({
  flows,
  boxes,
  gap,
  width,
}: {
  flows: readonly ViewFlow[]
  // The tiles at rest; none while they move.
  boxes: readonly TileBox[]
  gap: number
  width: number
}): React.JSX.Element | null => {
  const drawn = useMemo(
    () =>
      flows.flatMap((flow) => {
        const points = gridFlowPath(boxes, flow, gap, width)
        return points ? [{ id: flow.id, points }] : []
      }),
    [flows, boxes, gap, width],
  )
  if (!drawn.length) return null
  return (
    <div className="grid-message-flow" aria-hidden>
      {drawn.map((each) => (
        <FlowPulse key={each.id} points={each.points} />
      ))}
    </div>
  )
}

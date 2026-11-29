import type { CSSProperties } from "react"

// A point of a pulse's path, in the frame of the view drawing it.
export type FlowPoint = readonly [x: number, y: number]

// How long the lit stretch that runs along the path is, in screen pixels.
const cometLength = 28

const lengthOf = (points: readonly FlowPoint[]): number =>
  points.reduce((sum, [x, y], i) => {
    const before = points[i - 1]
    return before ? sum + Math.hypot(x - before[0], y - before[1]) : 0
  }, 0)

// One message flowing (message-flow.css): a short lit stretch runs along `points`, from the
// sender's end to the receiver's, over a faint trace of the way it takes, and the last stretch,
// into the receiver, lights as it lands. A path of one stretch only lands: where the sender isn't
// on screen, or no wire reaches it, as a session's row. `px` is a screen pixel in the frame's
// units (1 but on a zoomed Canvas), so lines stay one screen pixel at any zoom. Points on whole
// pixels are drawn through the middle of the pixel, as the wires' own lines are.
export const FlowPulse = ({
  points,
  px = 1,
}: {
  points: readonly FlowPoint[]
  px?: number
}): React.JSX.Element | null => {
  if (points.length < 2) return null
  const offset = px / 2
  const line = (from: readonly FlowPoint[]) =>
    from.map(([x, y]) => `${x + offset},${y + offset}`).join(" ")
  const length = lengthOf(points)
  const comet = cometLength * px
  const runs = points.length > 2
  return (
    <svg
      className="message-flow-pulse"
      aria-hidden
      data-lands-only={runs ? undefined : ""}
      style={
        {
          "--_px": px,
          "--_from": comet,
          "--_to": -length,
        } as CSSProperties
      }
    >
      {runs && <polyline className="message-flow-trace" points={line(points)} />}
      {runs && (
        <polyline
          className="message-flow-comet"
          points={line(points)}
          strokeDasharray={`${comet} ${length + comet}`}
        />
      )}
      <polyline className="message-flow-landing" points={line(points.slice(-2))} />
    </svg>
  )
}

// A message flowing in the open session, as a view draws it: from a terminal, or from the
// person (null), into a terminal, by their ids.
export type ViewFlow = { readonly id: string; readonly from: string | null; readonly to: string }

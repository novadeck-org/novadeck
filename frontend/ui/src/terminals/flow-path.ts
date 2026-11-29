import type { FlowPoint } from "./FlowPulse"

// The path a message takes in a sidebar list, in the list's room: out of the sender's row at
// its name line, along the rail's border (where the team wires run), into the receiver's row at
// its name line. A sender out of the room comes in at its edge, the bell from its top. None
// while the receiver's row is out of the room.
export const sidebarFlowPath = (
  x: number,
  height: number,
  to: { readonly y: number; readonly left: number },
  from: { readonly y: number; readonly left: number } | "edge" | undefined,
): readonly FlowPoint[] | undefined => {
  const column = Math.round(x)
  const into = { y: Math.round(to.y), left: Math.round(to.left) }
  if (into.y < 0 || into.y > height) return undefined
  const land: FlowPoint[] = [
    [column, into.y],
    [into.left, into.y],
  ]
  if (!from) return land
  if (from === "edge") return [[column, 0], ...land]
  const y = Math.round(from.y)
  const seen = y >= 0 && y <= height
  return seen
    ? [[Math.round(from.left), y], [column, y], ...land]
    : [[column, Math.min(height, Math.max(0, y))], ...land]
}

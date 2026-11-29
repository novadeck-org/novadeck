import type { Team } from "@novadeck/core/derivations"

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

// The team both ends of a message are in, which a view runs it along the wire of; the first where
// a nested team's lead is in two (its lead's, and its own).
export const teamOfPair = (
  teams: readonly Team[],
  from: string,
  to: string,
): { readonly team: Team; readonly index: number } | undefined => {
  const index = teams.findIndex(
    (team) =>
      [team.lead, ...team.workers].includes(from) && [team.lead, ...team.workers].includes(to),
  )
  return index < 0 ? undefined : { team: teams[index]!, index }
}

const same = (a: FlowPoint, b: FlowPoint) => a[0] === b[0] && a[1] === b[1]

// The way along a team's wire between two of its members, from the wire's ways out of the lead to
// each (each starting where the wire leaves the lead): back along the sender's to where the two
// part, then on along the receiver's. A way to the lead itself is its one starting point.
export const alongTeam = (
  fromLead: readonly FlowPoint[],
  toLead: readonly FlowPoint[],
): readonly FlowPoint[] => {
  let shared = 0
  while (
    shared < fromLead.length &&
    shared < toLead.length &&
    same(fromLead[shared]!, toLead[shared]!)
  )
    shared++
  const back = fromLead.slice(Math.max(0, shared - 1)).toReversed()
  const on = toLead.slice(shared)
  return back.length ? [...back, ...on] : [...toLead]
}

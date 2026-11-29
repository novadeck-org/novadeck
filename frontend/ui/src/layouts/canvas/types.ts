import type { Team } from "@novadeck/core/derivations"
import type { Tile, CanvasLayout } from "@novadeck/core/types"
import type { Node, Viewport } from "@xyflow/react"
import type { Ref, ReactNode } from "react"

import type { ViewFlow } from "../../terminals/FlowPulse"
import type { TerminalLayoutControls } from "../../terminals/WindowShell"
import type { HeldStay } from "./stay"

export type TerminalNode = Node<
  {
    hiding: boolean
    preview: boolean
    // What the window is in the selected terminal's team, if it is in it: those windows stay
    // bright.
    team: "lead" | "worker" | undefined
    focusRequest: number | null
  },
  "terminal"
>
export type CanvasProps = {
  // Where a window was dropped on it, which it reads as the drop; it arranges its windows
  // itself and saves nothing of that, nor of its camera.
  layout: CanvasLayout
  // Come back to from Focus by a window's own button: it opens as it was left, its camera
  // and its windows. Otherwise it arranges its windows afresh and frames them all.
  revealOnMount: boolean
  // The session's stay on Canvas, which outlives this view.
  stay: HeldStay
  // Each increment says the person reordered the sidebar: the windows are arranged afresh.
  reordered: number
  fitOnNavigate: boolean
  // Navigation frames every window shown, not the selection alone.
  fitAllOnNavigate?: boolean | undefined
  // Navigation flies the camera in to the selection, as a header's double-click does.
  flyOnNavigate: boolean
  // Navigation brings the selection into view for a guided look: the camera stays where its
  // window is on screen at a size to read, and goes out to every window, then in to it, where not.
  travelOnNavigate?: boolean | undefined
  // The session's terminals and windows, in the sidebar's order.
  terminals: readonly Tile[]
  hidden: Record<string, boolean>
  preview: string
  selected: string
  // The selected terminal's team, if it has one: its wire lights, and its windows and wire
  // stay bright while the others recede.
  team: Team | undefined
  // Every team, whose wires the canvas draws whatever is selected.
  teams: readonly Team[]
  // The messages flowing between the terminals now: each runs the way their wire would.
  flows?: readonly ViewFlow[]
  keyboardFocusRequest: number | null
  navigation: number
  onSelect: (id: string) => void
  render: (terminal: Tile, controls: TerminalLayoutControls) => ReactNode
}
export type CanvasViewport = Viewport
export type CanvasHandle = {
  returnToOrigin: () => boolean
}
export type TerminalCanvasProps = CanvasProps & { handleRef: Ref<CanvasHandle> }

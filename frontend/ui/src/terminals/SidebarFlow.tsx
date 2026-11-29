import type { Arrival } from "@novadeck/core/message-flow"
import { useLayoutEffect, useRef, useState } from "react"

import { sidebarFlowPath } from "./flow-path"
import { FlowPulse, type FlowPoint } from "./FlowPulse"

// Where a flow runs in a sidebar list: the row it lands on, and where it comes from, a row of
// the same list, the rail's Inbox bell (the person's answers), or nowhere (it only lands).
export type FlowEnds = {
  readonly to: string
  readonly from: string | "bell" | null
  // How far in from the rail's border its way runs: its team's lane, as its wire's (TeamWire.tsx).
  readonly lane?: number
}

// The middle of a row's name line, and its left edge.
const rowAt = (row: Element, origin: { left: number; top: number }) => {
  const rect = row.getBoundingClientRect()
  const name = row.querySelector(".sidebar-item-copy strong")?.getBoundingClientRect()
  const y = name ? name.top + name.height / 2 : rect.top + 19
  return { y: y - origin.top, left: rect.left - origin.left }
}

type Drawn = { readonly id: string; readonly points: readonly FlowPoint[] }

// The messages flowing into a sidebar list's rows (message-flow.css), drawn over the workspace
// body beside the rail as the team wire is (TeamWire.tsx), in the list's room. Each flow is
// measured once, as it starts: it runs for a moment, so the list is taken as it is then.
// `ends` says where each flow runs in this list, or that it has no place here.
export const SidebarFlow = ({
  shown,
  list: lent,
  rowAttribute,
  flows,
  ends,
}: {
  shown: boolean
  // The list's element, or how to find it as a flow starts, where the list isn't lent.
  list: HTMLElement | null | (() => HTMLElement | null)
  // The attribute naming each row, as a tab's data-terminal-tab-id.
  rowAttribute: string
  flows: readonly Arrival[]
  ends: (flow: Arrival) => FlowEnds | undefined
}): React.JSX.Element => {
  const layer = useRef<HTMLDivElement>(null)
  const [frame, setFrame] = useState({ top: 0, height: 0 })
  const [drawn, setDrawn] = useState<readonly Drawn[]>([])
  const measured = useRef(new Map<string, Drawn | null>())

  useLayoutEffect(() => {
    const element = layer.current
    const rail = element?.parentElement?.querySelector(":scope > .sidebar-tools")
    const list = typeof lent === "function" ? (flows.length ? lent() : null) : lent
    const live = new Set(flows.map((flow) => flow.id))
    for (const id of measured.current.keys()) if (!live.has(id)) measured.current.delete(id)
    if (!element || !rail || !list || !shown || !rail.getBoundingClientRect().width) {
      setDrawn((now) => (now.length ? [] : now))
      return
    }
    const layerRect = element.getBoundingClientRect()
    const listRect = list.getBoundingClientRect()
    const top = Math.round(listRect.top + list.clientTop - layerRect.top)
    const height = list.clientHeight
    const origin = { left: layerRect.left, top: layerRect.top + top }
    const railRect = rail.getBoundingClientRect()
    // The rail's border, the wires' column; none while the rail isn't laid out, as on a phone.
    const x = railRect.right - layerRect.left - 1
    const bell = rail.querySelector('[aria-label^="Inbox"]')?.getBoundingClientRect()
    const row = (id: string) => {
      const found = list.querySelector(`[${rowAttribute}="${CSS.escape(id)}"]`)
      return found && found.getClientRects().length ? found : undefined
    }
    for (const flow of flows) {
      if (measured.current.has(flow.id)) continue
      const where = ends(flow)
      const target = where && row(where.to)
      if (!where || !target) {
        measured.current.set(flow.id, null)
        continue
      }
      // The person's answers leave from the rail's Inbox bell, beside the list or past its edge.
      const source =
        where.from === null
          ? undefined
          : where.from === "bell"
            ? bell
              ? { y: bell.top + bell.height / 2 - origin.top, left: x + (where.lane ?? 0) }
              : "edge"
            : (() => {
                const sender = row(where.from)
                return sender ? rowAt(sender, origin) : "edge"
              })()
      const points = sidebarFlowPath(x + (where.lane ?? 0), height, rowAt(target, origin), source)
      measured.current.set(flow.id, points ? { id: flow.id, points } : null)
    }
    setFrame((now) => (now.top === top && now.height === height ? now : { top, height }))
    setDrawn(flows.flatMap((flow) => measured.current.get(flow.id) ?? []))
  }, [flows, shown, lent, rowAttribute, ends])

  return (
    <div ref={layer} className="message-flow" aria-hidden>
      {drawn.length > 0 && (
        <div className="message-flow-view" style={{ top: frame.top, height: frame.height }}>
          {drawn.map((each) => (
            <FlowPulse key={each.id} points={each.points} />
          ))}
        </div>
      )}
    </div>
  )
}

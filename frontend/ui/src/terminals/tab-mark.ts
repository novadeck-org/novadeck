import type { MarkKind } from "@novadeck/core/inbox/marks"
import type { SheetBounds } from "@novadeck/toolkit/Sheet"

import { markClass } from "../interaction/dom"

// The recipe class each mark is drawn with: the need mark after the program, the phase glyph
// before it.
export const markShape: Readonly<Record<MarkKind, string>> = {
  need: "need-mark",
  done: "phase-glyph",
}

// Which mark a pressed element is, where it is one that opens its entry's sheet.
export const pressedMark = (target: EventTarget | null): MarkKind | undefined => {
  const mark = target instanceof Element ? target.closest(`.${markClass}`) : null
  if (!mark) return undefined
  return mark.classList.contains(markShape.need) ? "need" : "done"
}

// A terminal's tab in the sidebar, the one in its list rather than a folded teammate's row.
const tabOf = (terminalId: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(
    `.terminal-tab[data-terminal-tab-id="${CSS.escape(terminalId)}"]`,
  )

// Where a sheet opened from a tab's mark points: along the tab's whole width, so it opens beside
// the sidebar as an Inbox row's does, at the height of the mark, so its arrow points at it. Once
// the mark has gone, as its need is answered in the terminal, at its detail line's; none once
// the tab has gone.
export const tabMarkBox = (terminalId: string, mark: MarkKind) => (): SheetBounds | null => {
  const tab = tabOf(terminalId)
  if (!tab) return null
  const at =
    tab.querySelector<HTMLElement>(`.${markClass}.${markShape[mark]}`) ??
    tab.querySelector<HTMLElement>(".sidebar-item-detail")
  const row = tab.getBoundingClientRect()
  const box = at?.getBoundingClientRect() ?? row
  return { x: row.x, y: box.y, width: row.width, height: box.height }
}

import type { MarkKind } from "@novadeck/core/inbox/marks"
import type { SheetBounds } from "@novadeck/toolkit/Sheet"

import { markClass } from "../interaction/dom"

// What draws each mark: the need mark after the program (`!`, `?`, or the bell-off), the phase
// glyph before it (a check, or a cross on a failure).
export const markShape: Readonly<Record<MarkKind, string>> = {
  unblock: ".need-mark[data-need='unblock']",
  ask: ".need-mark[data-need='ask']",
  snoozed: ".need-mark[data-need='snoozed']",
  done: ".phase-glyph:not([data-failed])",
  failed: ".phase-glyph[data-failed]",
}

const kinds = Object.keys(markShape) as MarkKind[]

// Which mark a pressed element is, where it is one that opens its entry's sheet.
export const pressedMark = (target: EventTarget | null): MarkKind | undefined => {
  const mark = target instanceof Element ? target.closest(`.${markClass}`) : null
  return mark ? kinds.find((kind) => mark.matches(markShape[kind])) : undefined
}

// A terminal's tab in the sidebar, the one in its list rather than a folded teammate's row.
export const terminalTabOf = (terminalId: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(
    `.terminal-tab[data-terminal-tab-id="${CSS.escape(terminalId)}"]`,
  )

// Where a sheet opened from a tab's mark points: along the tab's whole width, so it opens beside
// the sidebar as an Inbox row's does, at the height of the mark, so its arrow points at it. Once
// the mark has gone, as its need is answered in the terminal, at its detail line's; none once
// the tab has gone.
export const tabMarkBox = (terminalId: string, mark: MarkKind) => (): SheetBounds | null => {
  const tab = terminalTabOf(terminalId)
  if (!tab) return null
  const at =
    tab.querySelector<HTMLElement>(`.${markClass}${markShape[mark]}`) ??
    tab.querySelector<HTMLElement>(".sidebar-item-detail")
  const row = tab.getBoundingClientRect()
  const box = at?.getBoundingClientRect() ?? row
  return { x: row.x, y: box.y, width: row.width, height: box.height }
}

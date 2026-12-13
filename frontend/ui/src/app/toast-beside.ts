import { inboxType, type InboxEntry } from "@novadeck/core/inbox"
import type { MarkKind } from "@novadeck/core/inbox/marks"

import type { BesideOpener } from "../inbox/InboxProvider"
import { tabMarkBox, terminalTabOf } from "../terminals/tab-mark"

// The mark on its terminal's tab an entry's sheet points at: the cross of a failed turn, the
// check of a done report, the `?` of an Ask, else the `!` of an Unblock. Where the tab shows no
// such mark, as for trouble other than a failure, the sheet points at the tab's detail line
// (`tabMarkBox`).
export const markOfEntry = (entry: InboxEntry): MarkKind => {
  if (entry.kind === "trouble" && entry.trouble.type === "failed") return "failed"
  if (entry.kind === "update" && entry.update.type === "done") return "done"
  return inboxType(entry) === "ask" ? "ask" : "unblock"
}

// What a trip from a toast to its terminal's tab needs.
export type TabTrip = {
  // Gives the entry to another window where one shows its project; true when it did.
  readonly handOffEntry: (entry: { readonly id: string; readonly terminalId: string }) => boolean
  // Whether the terminal is still open, in any session, which `reveal` can bring into view.
  readonly open: (terminalId: string) => boolean
  // Whether the person is still where the trip took them: the terminal selected. Once they move
  // on while it waits for the tab, it gives up, rather than open the Inbox over where they went.
  readonly here: (terminalId: string) => boolean
  // Brings the terminal into view, selected, its project and session in front, with the sidebar
  // turned to `panel` in the same step (one step for Back).
  readonly reveal: (terminalId: string, panel: "terminals") => void
  // Shows the sidebar's Terminals panel where it is collapsed or Zen hides it; on Terminals
  // already, it adds no step for Back.
  readonly showTerminals: () => void
  readonly beside: BesideOpener
  // Where its tab is, once drawn; the sidebar's by default.
  readonly tabOf?: (terminalId: string) => HTMLElement | null
  readonly frame?: (next: () => void) => void
  // Frames it waits for the tab, about a second at most.
  readonly tries?: number
}

// Takes the person from an entry's toast to its terminal: its project and session in front,
// the terminal selected, the sidebar on Terminals, and the entry's sheet open beside the tab's
// mark, as a click on the mark opens it. The tab may take a few frames to draw, after a project
// or session switch, so it waits for it; where it never comes, as a teammate's tab folded under
// its lead, `fallback` opens the entry as the toast did before (the Inbox, for it alone). An
// entry about a project another window shows goes to that window, as any click on it does. Only
// the latest trip goes on: one still waiting for its tab when another toast is clicked gives up.
let latestTrip = 0

export const openBesideTab = (entry: InboxEntry, trip: TabTrip, fallback: () => void): void => {
  const { terminalId } = entry.source
  const own = ++latestTrip
  if (trip.handOffEntry({ id: entry.id, terminalId })) return
  // A terminal closed since has no tab to go to: the Inbox, as before, with nothing moved.
  if (!trip.open(terminalId)) return fallback()
  const {
    tabOf = terminalTabOf,
    frame = (next: () => void) => void requestAnimationFrame(next),
    tries = 60,
  } = trip
  trip.reveal(terminalId, "terminals")
  trip.showTerminals()
  const mark = markOfEntry(entry)
  const place = { key: `tab:${terminalId}:${mark}`, anchor: tabMarkBox(terminalId, mark) }
  const attempt = (left: number): void => {
    if (own !== latestTrip || !trip.here(terminalId)) return
    const tab = tabOf(terminalId)
    if (tab) {
      // A long list may have it out of sight, where the sheet's arrow would point at nothing.
      tab.scrollIntoView?.({ block: "nearest" })
      trip.beside.open((entries) => entries.find((each) => each.id === entry.id), place, {
        toggle: false,
      })
      return
    }
    if (left <= 1) return fallback()
    frame(() => attempt(left - 1))
  }
  frame(() => attempt(tries))
}

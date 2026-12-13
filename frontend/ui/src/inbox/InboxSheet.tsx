import { inboxType, entryKey, terminalless, type InboxEntry } from "@novadeck/core/inbox"
import { HandleChip } from "@novadeck/toolkit/HandleChip"
import { Sheet } from "@novadeck/toolkit/Sheet"
import { Tooltip } from "@novadeck/toolkit/Tooltip"
import { Bell, BellOff, Check, Terminal, X } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { markClass, workspaceBox } from "../interaction/dom"
import { ConsoleSheet, type SheetContentProps } from "./ConsoleSheet"
import { foldId, nextRowButton, rowOf, sheetControls } from "./inbox-dom"
import { iconKey, icons, tintOf } from "./inbox-icons"
import { asks } from "./inbox-state"
import { tagOf } from "./inbox-tag"
import { useInboxContext, type Receipt } from "./InboxProvider"
import { Text } from "./sheet-parts"

// What the workspace behind the sheet is, which steps back while it is read.
const behind = (): HTMLElement | null => document.querySelector<HTMLElement>(".workspace-main-pane")

// The kind of message, before any of it is read: the row's icon and tint, and one word.
const KindTag = ({ entry }: { readonly entry: InboxEntry }): React.JSX.Element => {
  const tag = tagOf(entry)
  const Icon = icons[iconKey(entry)]
  return (
    <span className="sheet-tag console-tag" data-tint={tag.tint}>
      <Icon size={12} strokeWidth={2} aria-hidden />
      {tag.word}
    </span>
  )
}

// What the last answer did, on the sheet it moved on to: fading back after a moment. Where
// that answer turns out not to have arrived, it says so, and the way back to it.
const ReceiptLine = ({ receipt }: { readonly receipt: Receipt }): React.JSX.Element => {
  const { state, open } = useInboxContext()
  const failed = state.failed[receipt.from]
  if (failed)
    return (
      <div className="console-receipt" data-failed="true" role="alert">
        <span>{failed}</span>
        <button
          type="button"
          className="button link inbox-link text-control"
          onClick={() => open(receipt.from)}
        >
          Back to it
        </button>
      </div>
    )
  return (
    <div className="console-receipt" role="status">
      <Check size={12} aria-hidden />
      <Text text={receipt.note} />
    </div>
  )
}

// One entry's sheet: its head, then its page. `folded` in its row on a phone's list, where the
// row is its head: the page, then a foot with whose it is and Show terminal.
const SheetBody = ({
  entry,
  folded = false,
}: {
  readonly entry: InboxEntry
  readonly folded?: boolean
}): React.JSX.Element => {
  const { state, sent, receipt, close, submit, change, reveal, snooze } = useInboxContext()
  const answered = sent[entry.id]
  const failed = state.failed[entry.id]
  const present = state.items.some((each) => each.id === entry.id)
  const unavailable = entry.kind === "ask" && failed !== undefined && !present
  // An answer that didn't take is no answer.
  const confirmed =
    failed === undefined && !state.answering[entry.id] && !present ? answered : undefined
  const content: SheetContentProps = {
    entry,
    sent: confirmed,
    answering: Boolean(state.answering[entry.id]) || unavailable,
    failed,
    submit: (answer, note) => submit(entry, answer, note),
    change: (answer) => change(entry, answer),
    reveal: () => reveal(entry),
  }
  const { source } = entry
  // A note of no terminal (a browser that signed in): no handle, and no terminal to show.
  const note = terminalless(entry)
  const showTerminal = note ? null : (
    <Tooltip content="Show terminal">
      <button
        type="button"
        className="icon-button dim size-7"
        aria-label="Show terminal"
        onClick={content.reveal}
      >
        <Terminal size={14} strokeWidth={1.6} />
      </button>
    </Tooltip>
  )
  const receiptLine = receipt && receipt.from !== entry.id && <ReceiptLine receipt={receipt} />
  if (folded)
    return (
      <div
        className="inbox-sheet console"
        data-type={inboxType(entry)}
        data-tint={tintOf(entry)}
        data-state={entry.settled ? "settled" : confirmed ? "answered" : "asking"}
      >
        {receiptLine}
        <ConsoleSheet {...content} />
        <footer className="inbox-fold-foot">
          {!note && <HandleChip handle={source.handle} />}
          <p className="inbox-fold-title">{source.title}</p>
          <span className="console-grow" />
          {showTerminal}
        </footer>
      </div>
    )
  return (
    <div
      className="inbox-sheet console"
      data-type={inboxType(entry)}
      data-tint={tintOf(entry)}
      data-state={entry.settled ? "settled" : confirmed ? "answered" : "asking"}
      // Tab leaves the sheet the way it came: back to its row from the first control, and on
      // to the row after it from the last, so keyboard focus never falls out to the workspace.
      onKeyDown={(event) => {
        if (event.key !== "Tab") return
        const page = sheetControls(event.currentTarget)
        const head = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>(".inbox-sheet-head button"),
        )
        // Tab order inside the sheet is the head, then its page.
        const order = [...head, ...page]
        const active = document.activeElement
        if (
          event.shiftKey &&
          (active === order[0] || active?.classList.contains("inbox-sheet-title"))
        ) {
          event.preventDefault()
          rowOf(entry.id)?.querySelector<HTMLElement>(".inbox-row-select")?.focus()
        } else if (!event.shiftKey && active === order.at(-1)) {
          const following = nextRowButton(entry.id)
          // With no row after it, Tab goes on past the list and the sheet closes.
          if (following) {
            event.preventDefault()
            following.focus()
          } else close()
        }
      }}
    >
      <header className="sheet-head inbox-sheet-head console-head">
        <KindTag entry={entry} />
        <span className="sheet-crumb console-crumb">
          <span className="console-project">{source.projectName}</span>
          <span className="sheet-sep console-sep" aria-hidden="true">
            /
          </span>
          <h2 className="sheet-title inbox-sheet-title" tabIndex={-1}>
            {source.title}
          </h2>
        </span>
        {!note && <HandleChip handle={source.handle} />}
        <span className="console-grow" />
        {snooze && asks(entry) && present && !state.answering[entry.id] && !answered ? (
          <Tooltip content={entry.snoozed ? "Unsnooze · S" : "Snooze · S"}>
            <button
              type="button"
              className="icon-button dim size-7"
              aria-label={entry.snoozed ? "Unsnooze" : "Snooze"}
              onClick={() => snooze(entry, !entry.snoozed)}
            >
              {entry.snoozed ? (
                <Bell size={14} strokeWidth={1.6} />
              ) : (
                <BellOff size={14} strokeWidth={1.6} />
              )}
            </button>
          </Tooltip>
        ) : null}
        {showTerminal}
        <Tooltip content="Close">
          <button
            type="button"
            className="icon-button dim size-7"
            aria-label="Close"
            onClick={close}
          >
            <X size={14} strokeWidth={1.6} />
          </button>
        </Tooltip>
      </header>
      {receiptLine}
      <ConsoleSheet {...content} />
    </div>
  )
}

// The open entry in its row, on a phone's list, which it takes whole: its row is its head, and
// its page fills the rest (InboxList moves the list as it opens).
// Opened from the keyboard, focus goes to it (`focusSheetSoon`), ahead of its controls.
export const InboxFold = ({ entry }: { readonly entry: InboxEntry }): React.JSX.Element => {
  return (
    <div
      id={foldId(entry.id)}
      className="inbox-row-fold"
      role="group"
      aria-label={entry.source.title}
      tabIndex={-1}
    >
      <SheetBody entry={entry} folded />
    </div>
  )
}

// The open row's sheet, beside its row over the workspace, or beside what opened it outside the
// list, as a terminal tab's mark (`useInboxBeside`). On a phone the row holds it (`InboxFold`),
// and this only puts it away as another panel shows or the sidebar hides.
// `active` is whether the Inbox is the panel the sidebar shows; `panel`, what the sidebar shows
// (a panel, or none); `elsewhere`, whether a phone's sidebar shows another panel or none.
export const InboxSheet = ({
  active,
  panel,
  elsewhere = false,
}: {
  readonly active: boolean
  readonly panel?: string | undefined
  readonly elsewhere?: boolean
}): React.JSX.Element | null => {
  const { view, current, beside, phone, close, putAway, shown } = useInboxContext()
  // What it last showed, which it keeps while it closes, and where it stood.
  const [last, setLast] = useState(current)
  if (current && current !== last) setLast(current)
  const [stood, setStood] = useState(beside)
  if (beside && beside !== stood) setStood(beside)
  else if (current && !beside && stood) setStood(null)
  const entry = current ?? last
  const open = !phone && (active || beside !== null) && view.open !== null && current !== undefined
  // With the list out of sight there is no row for a sheet to sit beside.
  useEffect(() => {
    if (!active && !phone && !beside) close()
  }, [active, phone, beside, close])
  // A sheet beside a mark in a panel goes as the sidebar shows another or hides.
  const shownPanel = useRef(panel)
  useEffect(() => {
    if (shownPanel.current === panel) return
    shownPanel.current = panel
    if (beside) close()
  }, [panel, beside, close])
  // On a phone, the open row goes as another panel shows or the sidebar hides.
  useEffect(() => {
    if (phone && elsewhere) putAway()
  }, [phone, elsewhere, putAway])
  // The workspace steps back while a sheet is read over it, and is still live: a click in
  // it closes the sheet.
  useEffect(() => {
    behind()?.setAttribute("data-inbox-reading", String(open))
  }, [open])
  useEffect(() => () => behind()?.removeAttribute("data-inbox-reading"), [])
  if (!entry || phone) return null
  // Where it stands: beside what opened it, kept while it closes, else beside its row.
  const place = beside ?? (current ? null : stood?.id === entry.id ? stood : null)
  return (
    <Sheet
      label={entry.source.title}
      open={open}
      anchor={place ? place.anchor : () => rowOf(entry.id)}
      boundary={workspaceBox}
      anchorKey={place ? `${place.key}:${entry.id}` : entry.id}
      placeKey={place ? place.key : String(shown.findIndex(({ id }) => id === entry.id))}
      onDismiss={close}
      // A press on one of the list's buttons is the list's own: a row opens its row, or closes
      // the sheet when it is the open one. So is one on a list that scrolls, which is its
      // scrollbar being dragged. So is a press on a mark that opens a sheet (`markClass`), which
      // opens its own or closes this one. Anywhere else in the sidebar closes it, as outside
      // does. The demo's debug drawer is where entries arrive from, and is not the workspace.
      onInteractOutside={(event) => {
        const { target } = event
        if (!(target instanceof Element)) return
        const scrolling =
          target.matches("#inbox-panel .inbox-list") && target.scrollHeight > target.clientHeight
        if (scrolling || target.closest(`#inbox-panel button, .debug-drawer, .${markClass}`))
          event.preventDefault()
      }}
    >
      <SheetBody key={entryKey(entry)} entry={entry} />
    </Sheet>
  )
}

import { nextLimitReset, noInbox, type Inbox, type InboxEntry } from "@novadeck/core/inbox"
import { inboxMarks, markEntry, type MarkKind } from "@novadeck/core/inbox/marks"
import type { InboxMarks } from "@novadeck/core/terminals/ending"
import type { TerminalKey } from "@novadeck/core/types"
import { useEffect, useState } from "react"

import { useStoreSelector } from "./controller/useStoreSelector"
import { sameItems } from "./selectors"

// Moves a clock (`setNow`, a `useState` setter) on to the time once `at` passes though
// nothing else changes, so what is judged by it is judged again then. Undefined waits on
// nothing. The caller works `at` out from the clock's time, so it is asked again with each.
export const useMoveOn = (at: number | undefined, setNow: (now: number) => void): void => {
  useEffect(() => {
    if (at === undefined) return undefined
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, at - Date.now()) + 50)
    return () => clearTimeout(timer)
  }, [at, setNow])
}

// The time the limits among `entries` are judged by, moved on once the next one resets (which
// makes its terminal an Unblock) though nothing else changes.
export const useLimitClock = (entries: readonly InboxEntry[]): number => {
  const [now, setNow] = useState(() => Date.now())
  useMoveOn(nextLimitReset(entries, now), setNow)
  return now
}

const none: readonly InboxEntry[] = []

// A terminal's marks, and which of them stand for an entry, which a click on the mark opens.
export type TerminalInbox = {
  readonly marks: InboxMarks
  readonly opens: Readonly<Record<MarkKind, boolean>>
}

// Follows an Inbox (the landed one) for one terminal: it re-renders only when that terminal's own items
// change, and again when one of its limits resets (which makes it an Unblock).
export const useTerminalMarks = (inbox: Inbox | undefined, at: TerminalKey): InboxMarks =>
  useTerminalInbox(inbox, at).marks

// `useTerminalMarks`, with which of the marks a click opens an entry of.
export const useTerminalInbox = (inbox: Inbox | undefined, at: TerminalKey): TerminalInbox => {
  const { projectId, workspaceSessionId, terminalId } = at
  const items = useStoreSelector(
    (inbox ?? noInbox).state,
    (state) => {
      const mine = state.items.filter(
        (item) =>
          item.source.terminalId === terminalId &&
          item.source.projectId === projectId &&
          item.source.workspaceSessionId === workspaceSessionId,
      )
      return mine.length === 0 ? none : mine
    },
    sameItems,
  )
  const now = useLimitClock(items)
  return {
    marks: inboxMarks(items, at, now),
    opens: {
      unblock: markEntry(items, at, "unblock", now) !== undefined,
      ask: markEntry(items, at, "ask", now) !== undefined,
      snoozed: markEntry(items, at, "snoozed", now) !== undefined,
      done: markEntry(items, at, "done", now) !== undefined,
      failed: markEntry(items, at, "failed", now) !== undefined,
    },
  }
}

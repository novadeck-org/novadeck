import { atTerminal, inboxType, terminalNeed, type InboxEntry } from "../inbox"
import type { InboxMarks } from "../terminals/ending"
import type { TerminalKey } from "../types"

// The kind of dialog an entry stands for, where it stands for one: a request is the dialog
// its agent's harness shows.
const dialogOf = (entry: InboxEntry): InboxMarks["dialog"] =>
  entry.kind === "request" ? entry.request.kind : undefined

const subjectOf = (entry: InboxEntry): string | undefined => {
  if (entry.kind === "ask") return entry.ask.subject
  if (entry.kind === "request") return entry.request.subject ?? undefined
  return undefined
}

// The marks of one terminal from the landed Inbox's entries: an ask the landing rule still holds
// back (`heldBack`) makes none yet. `now` decides whether a limit has reset.
// Where all it needs is snoozed, it says so, with what the snoozed would need and its subject.
export const inboxMarks = (
  entries: readonly InboxEntry[],
  at: TerminalKey,
  now: number,
): InboxMarks => {
  const need = terminalNeed(entries, at, now)
  const mine = entries.filter(
    (entry) => atTerminal(entry, at) && !entry.settled && !entry.snoozed && !entry.heldBack,
  )
  const behind = need && mine.find((entry) => inboxType(entry) === need)
  const asleep = entries.filter((entry) => atTerminal(entry, at) && !entry.settled && entry.snoozed)
  // Its snoozed requests, whose live dialogs then make no mark.
  const requests = asleep.filter((entry) => entry.kind === "request").length
  if (need)
    return {
      need,
      subject: behind ? subjectOf(behind) : undefined,
      dialog: behind ? dialogOf(behind) : undefined,
      ...(requests > 0 ? { snoozedRequests: requests } : {}),
    }
  const would = terminalNeed(
    asleep.map(({ snoozed: _snoozed, ...entry }) => entry as InboxEntry),
    at,
    now,
  )
  const first = would && asleep.find((entry) => inboxType(entry) === would)
  return would
    ? {
        need: undefined,
        subject: first ? subjectOf(first) : undefined,
        snoozed: true,
        snoozedRequests: requests,
      }
    : { need: undefined, subject: undefined, dialog: undefined }
}

// Which of a terminal's marks a click opens the Inbox entry of: its need (`!` for an Unblock,
// `?` for an Ask), the bell-off that stands for it snoozed, or its done mark (a check, or a cross
// on a failure).
export type MarkKind = "unblock" | "ask" | "snoozed" | "done" | "failed"

// A limit past its reset that Novadeck won't resume from, which unblocks as `terminalNeed` says.
const limitReset = (entry: InboxEntry, now: number): boolean =>
  entry.kind === "trouble" &&
  entry.trouble.type === "limit" &&
  entry.trouble.resetsAt <= now &&
  entry.trouble.autoResume !== true

// The newest of `entries`.
const newest = (entries: readonly InboxEntry[]): InboxEntry | undefined =>
  entries.reduce<InboxEntry | undefined>(
    (found, entry) => (found === undefined || entry.at > found.at ? entry : found),
    undefined,
  )

// The entry behind a terminal's mark, for a click on the mark to open: for its `!`, the first
// Unblock (a limit past its reset among them, as `terminalNeed` counts it), and for its `?`, the
// first Ask, so a `!` a live dialog makes never opens an Ask; for its bell-off, the first snoozed
// entry that would make a need, an Unblock before an Ask; for its check, its newest done report, and for its cross, its
// newest failed turn, read or not. A check shows only for a turn its agent reported, which made
// the newest report. Undefined where none stands behind it, as a dialog the Inbox doesn't list
// yet: the mark is then no button.
export const markEntry = (
  entries: readonly InboxEntry[],
  at: TerminalKey,
  mark: MarkKind,
  now: number,
): InboxEntry | undefined => {
  const mine = entries.filter((entry) => atTerminal(entry, at))
  if (mark === "done")
    return newest(mine.filter((entry) => entry.kind === "update" && entry.update.type === "done"))
  if (mark === "failed")
    return newest(
      mine.filter((entry) => entry.kind === "trouble" && entry.trouble.type === "failed"),
    )
  const open = mine.filter(
    (entry) =>
      !entry.settled && !entry.heldBack && (entry.snoozed === true) === (mark === "snoozed"),
  )
  const unblock = (): InboxEntry | undefined =>
    open.find((entry) => inboxType(entry) === "unblock" || limitReset(entry, now))
  const ask = (): InboxEntry | undefined => open.find((entry) => inboxType(entry) === "ask")
  if (mark === "unblock") return unblock()
  if (mark === "ask") return ask()
  return unblock() ?? ask()
}

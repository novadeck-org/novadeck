import type { MessagesState } from "./messages"
import { terminalKeyOfPath, type TerminalKey } from "./types"

// A message an agent just received, as the wires show messages flow (the UI's message-flows):
// the message's id, the receiving terminal's key, and the sending terminal's id, or null for
// the person (an Inbox answer). Novadeck's own notices are no one's message and flow nowhere.
export type Arrival = {
  readonly id: string
  readonly to: TerminalKey
  readonly from: string | null
}

// The messages that reached their agents between two listings of the messages: each one a
// receiving terminal's listing shows delivered now that it didn't before. A terminal listed
// for the first time brings nothing, so what was delivered before the UI looked (opening the
// app, a terminal's listing coming back) never plays as new. A thread shows in both its
// terminals' listings: only the receiver's counts.
export const arrivals = (before: MessagesState, after: MessagesState): readonly Arrival[] => {
  if (before === after) return []
  const found: Arrival[] = []
  const seen = new Set<string>()
  for (const [path, listing] of Object.entries(after.terminals)) {
    const earlier = before.terminals[path]
    if (!earlier || earlier === listing) continue
    const delivered = new Set(
      earlier.threads.flatMap((thread) =>
        thread.messages.flatMap((message) => (message.deliveredAt === null ? [] : [message.id])),
      ),
    )
    for (const thread of listing.threads)
      for (const message of thread.messages) {
        if (
          message.deliveredAt === null ||
          message.to.kind !== "agent" ||
          message.to.terminalId !== listing.terminalId ||
          delivered.has(message.id) ||
          seen.has(message.id)
        )
          continue
        seen.add(message.id)
        found.push({
          id: message.id,
          to: terminalKeyOfPath(path),
          from: message.from.kind === "person" ? null : message.from.terminalId,
        })
      }
  }
  return found
}

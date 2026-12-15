import type { InboxEntry } from "@novadeck/core/inbox"
import type { ApprovalView } from "@novadeck/requests/approval-view"

import type { TagWord } from "./inbox-tag"

// An agent's request for approval, as an Inbox entry.
export type ApprovalEntry = Extract<InboxEntry, { readonly kind: "approval" }>

// The entry's request with its terminals as they were called when it asked: what its row and
// its words name, whether or not the terminals are still there.
export const namedView = (entry: ApprovalEntry): ApprovalView => ({
  requestId: entry.approval.requestId,
  action: entry.approval.action,
  why: entry.approval.why,
  asker: { named: true, handle: entry.source.handle || null, name: entry.source.title },
  // A run's terminal is its asker's own: the one it asks for doesn't exist yet.
  target:
    entry.approval.action.type !== "run" && entry.target
      ? { named: true, ...entry.target }
      : undefined,
})

// What the agent wants, as the small line over the sheet's title says it.
export const approvalLabel = (entry: ApprovalEntry): string => {
  switch (entry.approval.action.type) {
    case "computer":
      return entry.approval.action.machine
        ? "Wants to use a linked computer"
        : "Wants to use your computer"
    case "close":
      return "Wants to close a terminal"
    case "lead":
      return "Wants to lead an agent"
    case "run":
      return "Wants to run a command"
    case "take":
      return "Wants a worktree"
    case "join":
      return "Wants to join a team"
    case "leave":
      return "Wants to leave its team"
    case "hand":
      return "Wants to hand its team on"
    case "newer":
      return "Asks for something newer"
  }
}

// The tag's one word, by what is asked.
export const approvalWord = (entry: ApprovalEntry): TagWord => {
  switch (entry.approval.action.type) {
    case "computer":
      return "Computer"
    case "close":
      return "Close"
    case "lead":
      return "Lead"
    case "run":
      return "Command"
    case "take":
      return "Worktree"
    case "join":
    case "leave":
    case "hand":
      return "Team"
    case "newer":
      return "Newer"
  }
}

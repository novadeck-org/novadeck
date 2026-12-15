import type { TerminalMetadata } from "@novadeck/core/types"
import {
  approvalAnswers,
  approvalBar,
  approvalBody,
  approvalDescription,
  approvalTitle,
  type ApprovalView,
} from "@novadeck/requests/approval-view"
import { visibleText } from "@novadeck/requests/visible-text"
import { ConfirmDialog } from "@novadeck/toolkit/ConfirmDialog"
import { useState } from "react"

import { TerminalSubject } from "./TerminalSubject"

// A terminal the workspace has, in the bar as its window header names it.
const drawTerminal = (terminal: TerminalMetadata): React.ReactNode => (
  <TerminalSubject terminal={terminal} />
)

export { approvalView, sameApprovalView, type ApprovalView } from "@novadeck/requests/approval-view"

// The agent's reason, in its words, over what the request carries: the brief, introduction,
// worktree or command.
const reasonAndBody = (
  view: ApprovalView,
  seen: { readonly id: string; readonly mark: (id: string) => void },
): React.ReactNode => (
  <>
    {view.action.type !== "computer" && view.why !== undefined && (
      <p
        aria-label="The agent's reason"
        className="approval-why m-0 max-h-[min(160px,30vh)] overflow-auto whitespace-pre-wrap break-words text-caption"
      >
        {visibleText(view.why)}
      </p>
    )}
    {approvalBody(view, seen)}
  </>
)

// How long after a request shows that answering yes is held back, so keys typed ahead can't take it.
const armMs = 1000

type ApprovalDialogProps = {
  // The approval waiting on the person, or null when none does.
  readonly approval: ApprovalView | null
  // `approved` when the person agreed; false when they declined.
  readonly onAnswer: (requestId: string, approved: boolean) => void
  // Puts aside an approval this build can't answer (a newer Novadeck's action), unanswered.
  readonly onSetAside: (requestId: string) => void
}

// Asks before an agent does something the person should allow: closing a terminal that runs
// an agent it doesn't lead or a program, since closing ends it, leading one with a brief, or
// running a command in a new terminal, or taking another terminal's git worktree, or joining
// another agent's team, leaving its own, or handing its team to one of its members.
// Declining is focused first; Escape and a click outside decline too.
export const ApprovalDialog = ({
  approval,
  onAnswer,
  onSetAside,
}: ApprovalDialogProps): React.JSX.Element => {
  // Each approval gets its own dialog: one answered while the next waits would otherwise
  // count the next one's Escape as a confirmation.
  const [generation, setGeneration] = useState({ id: "", count: 0 })
  if (approval && approval.requestId !== generation.id)
    setGeneration({ id: approval.requestId, count: generation.count + 1 })
  const lead = approval?.action.type === "lead"
  const computer = approval?.action.type === "computer"
  const run = approval?.action.type === "run"
  const take = approval?.action.type === "take"
  const join = approval?.action.type === "join"
  const leave = approval?.action.type === "leave"
  const hand = approval?.action.type === "hand"
  // An action a newer Novadeck asks about: told, never answered, only put aside.
  const newer = approval?.action.type === "newer"
  // The request whose command has been seen to its end.
  const [seen, setSeen] = useState("")
  return (
    <ConfirmDialog
      key={generation.count}
      subject={approval}
      bar={(view) => approvalBar(view, drawTerminal)}
      title={approvalTitle}
      description={approvalDescription}
      body={(view) => reasonAndBody(view, { id: seen, mark: setSeen })}
      confirmDisabled={
        ((lead || take || join || leave || hand) && !(approval?.asker && approval.target)) ||
        (computer && !approval?.asker?.handle) ||
        (run && approval?.requestId !== seen)
      }
      armMs={armMs}
      armKey={approval?.requestId ?? ""}
      confirmLabel={
        approval && approval.action.type !== "newer"
          ? approvalAnswers[approval.action.type].yes
          : undefined
      }
      cancelLabel={
        approval && approval.action.type !== "newer"
          ? approvalAnswers[approval.action.type].no
          : "Not now"
      }
      onConfirm={() => approval && onAnswer(approval.requestId, true)}
      onCancel={() =>
        approval && (newer ? onSetAside(approval.requestId) : onAnswer(approval.requestId, false))
      }
      widthClassName={
        computer || lead || run || take || join || leave || hand
          ? "w-[min(480px,calc(100vw-32px))]"
          : "w-[min(360px,calc(100vw-32px))]"
      }
    />
  )
}

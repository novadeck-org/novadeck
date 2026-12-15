import type { Backend } from "@novadeck/core/port"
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
import { useEffect, useState } from "react"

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
  blocked?: { reason: string; stop: (() => void) | undefined },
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
    {blocked && (
      <div className="floating absolute inset-x-0 top-full mt-2 flex items-center justify-between gap-2 p-2 text-caption">
        <span role="alert">{blocked.reason}</span>
        {blocked.stop && (
          <button type="button" className="button primary h-7 shrink-0 px-3" onClick={blocked.stop}>
            Stop
          </button>
        )}
      </div>
    )}
  </>
)

// How long after a request shows that answering yes is held back, so keys typed ahead can't take it.
const armMs = 1000

type ApprovalDialogProps = {
  // The approval waiting on the person, or null when none does.
  readonly approval: ApprovalView | null
  readonly desktop?: Backend["computer"]
  // `approved` when the person agreed; false when they declined.
  readonly onAnswer: (requestId: string, approved: boolean) => void | string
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
  desktop,
  onAnswer,
  onSetAside,
}: ApprovalDialogProps): React.JSX.Element => {
  // Each approval gets its own dialog: one answered while the next waits would otherwise
  // count the next one's Escape as a confirmation.
  const [generation, setGeneration] = useState({ id: "", count: 0 })
  if (approval && approval.requestId !== generation.id)
    setGeneration({ id: approval.requestId, count: generation.count + 1 })
  const [blocked, setBlocked] = useState<{ id: string; reason: string }>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const activity = desktop?.acting
    if (!activity || !blocked) return undefined
    const clear = () => {
      if (!activity.getSnapshot()) {
        setBlocked(undefined)
        setFailed(false)
      }
    }
    const stop = activity.subscribe(clear)
    clear()
    return stop
  }, [blocked, desktop])
  const answer = (yes: boolean): void | false => {
    if (!approval) return
    const reason = onAnswer(approval.requestId, yes)
    if (reason) {
      setBlocked({ id: approval.requestId, reason })
      return false
    }
  }
  const stop = () => {
    setFailed(false)
    void desktop?.stop().catch(() => setFailed(true))
  }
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
      body={(view) =>
        reasonAndBody(
          view,
          { id: seen, mark: setSeen },
          blocked?.id === view.requestId
            ? {
                reason: failed ? "Couldn't stop it. Try again." : blocked.reason,
                stop: desktop && stop,
              }
            : undefined,
        )
      }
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
      onConfirm={() => answer(true)}
      onCancel={() => approval && (newer ? onSetAside(approval.requestId) : answer(false))}
      widthClassName={
        computer || lead || run || take || join || leave || hand
          ? "relative w-[min(480px,calc(100vw-32px))]"
          : "relative w-[min(360px,calc(100vw-32px))]"
      }
    />
  )
}

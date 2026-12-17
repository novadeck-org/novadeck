import type { TerminalMetadata } from "@novadeck/core/types"
import {
  agentOf,
  approvalAnswers,
  approvalDescription,
  ApprovalParty,
  approvalTitle,
  CommandText,
  short,
  type ApprovalView,
} from "@novadeck/requests/approval-view"
import { clipped, visibleText } from "@novadeck/requests/visible-text"
import { ConfirmDialog } from "@novadeck/toolkit/ConfirmDialog"
import { DialogDescription } from "@novadeck/toolkit/Dialog"
import {
  ArrowRightLeft,
  Camera,
  CircleHelp,
  Clock3,
  Folder,
  GitBranch,
  LogOut,
  Monitor,
  MousePointer2,
  Network,
  PanelTopClose,
  SquareTerminal,
  Terminal,
  UserRoundPlus,
} from "lucide-react"
import { useState, type ReactNode } from "react"

import { TerminalSubject } from "./TerminalSubject"

export { approvalView, sameApprovalView, type ApprovalView } from "@novadeck/requests/approval-view"

const drawTerminal = (terminal: TerminalMetadata): ReactNode => (
  <TerminalSubject terminal={terminal} />
)

const icons = {
  run: SquareTerminal,
  computer: Monitor,
  close: PanelTopClose,
  take: GitBranch,
  lead: Network,
  join: UserRoundPlus,
  leave: LogOut,
  hand: ArrowRightLeft,
  newer: CircleHelp,
}

const titleIcon = ({ action }: ApprovalView): ReactNode => {
  const Icon = icons[action.type]
  return <Icon size={19} strokeWidth={1.65} aria-hidden="true" />
}

const question = (view: ApprovalView): string => {
  const { action, asker, target } = view
  if (action.type === "run") return "Run this command in a new terminal?"
  if (action.type === "close") {
    if (!target) return "Close a terminal?"
    return target.handle
      ? `Close ${short(target)}’s terminal?`
      : `Close the ${short(target)} terminal?`
  }
  if (action.type === "hand" && asker && target)
    return `Hand ${short(asker)}’s team over to ${short(target)}?`
  return approvalTitle(view)
}

const commandSize = ({ action }: ApprovalView): ReactNode => {
  if (action.type !== "run") return null
  const lines = action.command.split("\n").length
  const size = action.command.length
  return (
    <small className="mr-auto text-caption">
      {size} character{size === 1 ? "" : "s"} · {lines} line{lines === 1 ? "" : "s"}
    </small>
  )
}

const computerScope = (machine: string | undefined): ReactNode => (
  <div className="approval-panel approval-scope">
    <p>
      <MousePointer2 aria-hidden="true" />
      <span>It can see one whole screen and use the mouse and keyboard in every app on it.</span>
    </p>
    <p>
      <Camera aria-hidden="true" />
      <span>Screenshots go to the agent’s model provider.</span>
    </p>
    <p>
      <Clock3 aria-hidden="true" />
      <span>
        Access lasts until this agent’s session ends or you choose{" "}
        <strong>
          Stop
          {machine && (
            <>
              {" "}
              on <bdi>{visibleText(machine)}</bdi>
            </>
          )}
        </strong>
        .
      </span>
    </p>
  </div>
)

const closing = (target: ApprovalView["target"]): ReactNode => {
  const agent = target && agentOf(target)
  if (agent) return agent
  if (!target?.process) return "what’s running in it"
  return (
    <>
      the running{" "}
      <code>
        <bdi>{clipped(target.process, 40)}</bdi>
      </code>{" "}
      process
    </>
  )
}

const details = (view: ApprovalView, seen: string, mark: (id: string) => void): ReactNode => {
  const { action, asker, target, requestId } = view
  if (action.type === "newer") return <p className="m-0">{approvalDescription(view)}</p>
  if (action.type === "computer") return computerScope(action.machine)
  if (action.type === "run")
    return (
      <>
        <div className="approval-panel">
          <div className="approval-context">
            <Folder size={14} aria-hidden="true" />
            <span className="sr-only">In </span>
            <code className="text-caption">{visibleText(action.cwd)}</code>
          </div>
          <div className="approval-command">
            <Terminal size={16} aria-hidden="true" />
            <CommandText
              command={action.command}
              highlight
              onSeen={() => mark(requestId)}
              className="m-0 min-w-0 flex-1 overflow-auto whitespace-pre-wrap text-code"
            />
          </div>
        </div>
        {requestId !== seen && (
          <p className="mt-2 mb-0 text-caption">Scroll to the end of the command to run it.</p>
        )}
      </>
    )
  const from = asker ? short(asker) : "The agent"
  const to = target ? short(target) : "The other agent"
  const context = (
    <div className="approval-context">
      <ApprovalParty terminal={target} unknown="A terminal" draw={drawTerminal} />
    </div>
  )
  if (action.type === "close") {
    return (
      <div className="approval-panel">
        {context}
        <p>Closing this terminal will stop {closing(target)}.</p>
      </div>
    )
  }
  if (action.type === "take")
    return (
      <>
        <div className="approval-panel">
          {context}
          <div className="approval-path">
            <GitBranch size={14} aria-hidden="true" />
            <code>{visibleText(action.branch)}</code>
          </div>
          <div className="approval-path">
            <Folder size={14} aria-hidden="true" />
            <code>{visibleText(action.path)}</code>
          </div>
        </div>
        <p className="approval-effect">
          {from} will own the worktree. Novadeck will notify {to}.
        </p>
      </>
    )
  if (action.type === "leave" || action.type === "hand")
    return (
      <div className="approval-panel">
        {context}
        <p>
          {action.type === "leave"
            ? `${to} will stop leading ${from}. They’ll still be able to message each other as peers.`
            : `${to} will lead the team, including ${from}. If ${from} has a lead, ${to} will take its place under that lead.`}
        </p>
      </div>
    )
  const lead = action.type === "lead"
  const text = lead ? action.brief : action.message
  return (
    <>
      <div className="approval-panel">
        {context}
        {text !== undefined && (
          <div className="approval-message">
            <span className="mb-1 block text-caption">
              {lead ? "Brief" : "Introduction"} for {to}
            </span>
            <pre
              aria-label={lead ? "The brief" : "The introduction"}
              tabIndex={0}
              className="m-0 max-h-[min(240px,40vh)] overflow-auto whitespace-pre-wrap"
            >
              {visibleText(text)}
            </pre>
          </div>
        )}
      </div>
      <p className="approval-effect">
        {lead
          ? `${from} will be able to direct ${to} and close its terminal.`
          : `${to} will lead ${from} and can close its terminal.`}
      </p>
    </>
  )
}

const approvalContent = (
  view: ApprovalView,
  seen: string,
  mark: (id: string) => void,
): ReactNode => (
  <div className="approval-content text-body">
    <ApprovalParty terminal={view.asker} unknown="An agent" draw={drawTerminal} />
    {view.why ? (
      <blockquote aria-label="The agent's reason" className="approval-reason whitespace-pre-wrap">
        <bdi>{visibleText(view.why)}</bdi>
      </blockquote>
    ) : (
      view.action.type === "computer" && <p className="approval-reason">It didn't say why.</p>
    )}
    <DialogDescription asChild>
      <div className="approval-details">
        {(view.action.type === "run" || view.action.type === "close") && (
          <span className="sr-only">
            Requested by {view.asker ? short(view.asker) : "an agent"}.{" "}
          </span>
        )}
        {details(view, seen, mark)}
      </div>
    </DialogDescription>
  </div>
)

// The sheet gives more context with each answer. Name the action on the button here.
const dialogAnswers = {
  ...approvalAnswers,
  computer: { ...approvalAnswers.computer, yes: "Allow access" },
  take: { ...approvalAnswers.take, yes: "Allow transfer" },
}

const canApprove = ({ action, asker, target, requestId }: ApprovalView, seen: string): boolean => {
  if (action.type === "newer") return false
  if (action.type === "run") return requestId === seen
  if (action.type === "computer") return Boolean(asker?.handle)
  if (action.type === "close") return true
  return Boolean(asker && target)
}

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
  const type = approval?.action.type
  const answers = type && type !== "newer" ? dialogAnswers[type] : undefined
  // The request whose command has been seen to its end.
  const [seen, setSeen] = useState("")
  return (
    <ConfirmDialog
      key={generation.count}
      subject={approval}
      title={question}
      frame={{ icon: titleIcon, note: commandSize }}
      body={(view) => approvalContent(view, seen, setSeen)}
      confirmDisabled={approval === null || !canApprove(approval, seen)}
      armMs={armMs}
      armKey={approval?.requestId ?? ""}
      confirmLabel={answers?.yes}
      cancelLabel={answers?.no ?? "Not now"}
      onConfirm={() => approval && onAnswer(approval.requestId, true)}
      onCancel={() =>
        approval &&
        (type === "newer" ? onSetAside(approval.requestId) : onAnswer(approval.requestId, false))
      }
      widthClassName="approval-dialog"
    />
  )
}

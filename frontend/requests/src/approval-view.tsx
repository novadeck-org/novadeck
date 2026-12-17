import type { Approval, ApprovalAction } from "@novadeck/core/port"
import { agentNamed } from "@novadeck/core/terminals/agent-look"
import { handleText } from "@novadeck/core/terminals/handle"
import { isAgentProgram } from "@novadeck/core/terminals/process"
import type { TerminalMetadata, Workspace } from "@novadeck/core/types"
import { HandleChip } from "@novadeck/toolkit/HandleChip"
import {
  SubjectArrow,
  SubjectBar,
  SubjectName,
  SubjectNew,
  SubjectSide,
} from "@novadeck/toolkit/SubjectBar"
import { Terminal } from "lucide-react"
import { useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from "react"

import { clipped, visibleText } from "./visible-text"

// A terminal an approval names: one the workspace has, or, for an Inbox entry whose terminal
// has gone, what it was called.
export type Party =
  | TerminalMetadata
  | {
      readonly named: true
      readonly handle: string | null
      readonly name: string
      readonly process?: string | null
      readonly nova?: boolean
    }

// What the person is asked: what an agent wants done, to which terminal, and who asks.
// Either terminal is missing while the app doesn't know it yet.
export type ApprovalView = {
  readonly requestId: string
  readonly action: ApprovalAction
  readonly asker: Party | undefined
  readonly target: Party | undefined
  // The agent's reason, in its own words, when it gave one.
  readonly why?: string | undefined
}

// The approval with the terminals it names, found in any session of any project.
export const approvalView = (approval: Approval, workspace: Workspace): ApprovalView => {
  const terminals = workspace.projects.flatMap((project) =>
    project.history.flatMap((session) => session.state.roster.terminals),
  )
  const find = (id: string) => terminals.find((terminal) => terminal.id === id)
  return {
    requestId: approval.requestId,
    action: approval.action,
    asker: find(approval.from),
    target: find(approval.terminalId),
    ...(approval.why !== undefined && { why: approval.why }),
  }
}

// Whether two views name the same terminals as they are now, so a rerender keeps the dialog.
export const sameApprovalView = (a: ApprovalView | null, b: ApprovalView | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.requestId === b.requestId &&
    a.action === b.action &&
    a.asker === b.asker &&
    a.target === b.target &&
    a.why === b.why)

// The agent a terminal runs, as people call it: the harness's name; none for a plain program.
export const agentOf = (terminal: Party): string | undefined =>
  terminal.process && isAgentProgram(terminal.process)
    ? agentNamed(terminal.process, terminal.nova, "name")
    : undefined

// A terminal by its handle where it has one, as the title of a short question reads. A name is
// the terminal's own text: shown whole in one clipped line, with nothing invisible, so it
// can't pose as Novadeck's.
export const short = (terminal: Party): string =>
  terminal.handle ? handleText(terminal.handle) : `“${clipped(terminal.name, 40)}”`

export const approvalTitle = ({ action, asker, target }: ApprovalView): string => {
  if (action.type === "newer")
    return asker
      ? `This version of Novadeck can't show ${short(asker)}’s request`
      : "This version of Novadeck can't show the agent’s request"
  if (action.type === "computer")
    return `Let ${asker ? short(asker) : "an agent"} use ${action.machine ? visibleText(action.machine) : "your computer"}?`
  if (action.type === "run") return "Run this in a new terminal?"
  if (action.type === "take")
    return asker && target
      ? `Let ${short(asker)} take ${short(target)}’s worktree?`
      : "Let an agent take another’s worktree?"
  if (action.type === "join")
    return asker && target
      ? `Let ${short(asker)} join ${short(target)}’s team?`
      : "Let an agent join another’s team?"
  if (action.type === "leave")
    return asker && target
      ? `Let ${short(asker)} leave ${short(target)}’s team?`
      : "Let an agent leave its team?"
  if (action.type === "hand")
    return asker && target
      ? `Let ${short(asker)} hand its team to ${short(target)}?`
      : "Let an agent hand its team over?"
  return asker && target
    ? `Let ${short(asker)} ${action.type === "lead" ? "lead" : "close"} ${short(target)}?`
    : action.type === "lead"
      ? "Let an agent lead a terminal?"
      : target
        ? `Close ${short(target)}?`
        : "Close a terminal?"
}

// How a host draws a terminal the workspace has in the bar, as its window header does.
export type DrawTerminal = (terminal: TerminalMetadata) => ReactNode

// A terminal in the bar: as the host draws one the workspace has, else by its handle and
// name; or, where the app doesn't know it yet, what it would be.
export const ApprovalParty = ({
  terminal,
  unknown,
  draw,
}: {
  readonly terminal: Party | undefined
  readonly unknown: string
  readonly draw: DrawTerminal | undefined
}): React.JSX.Element =>
  terminal && !("named" in terminal) && draw ? (
    <>{draw(terminal)}</>
  ) : terminal ? (
    <SubjectSide>
      <Terminal size={14} strokeWidth={1.5} aria-hidden="true" />
      <HandleChip handle={terminal.handle ?? undefined} />
      <SubjectName>
        <bdi>{clipped(terminal.name, 40)}</bdi>
      </SubjectName>
    </SubjectSide>
  ) : (
    <SubjectSide>
      <Terminal size={14} strokeWidth={1.5} aria-hidden="true" />
      <SubjectName>{unknown}</SubjectName>
    </SubjectSide>
  )

// The asking agent, then what it acts on: a terminal, or one that doesn't exist yet.
export const approvalBar = (
  { action, asker, target }: ApprovalView,
  draw?: DrawTerminal,
): React.JSX.Element => (
  <SubjectBar terminal>
    <ApprovalParty terminal={asker} unknown="An agent" draw={draw} />
    {action.type !== "computer" && (
      <>
        <SubjectArrow />
        {action.type === "run" ? (
          <SubjectSide>
            <Terminal size={14} strokeWidth={1.5} aria-hidden="true" />
            <SubjectNew>new terminal</SubjectNew>
          </SubjectSide>
        ) : (
          <ApprovalParty terminal={target} unknown="A terminal" draw={draw} />
        )}
      </>
    )}
  </SubjectBar>
)

// The dialog and Inbox share the same visibility gate, even when the command sits inside
// another scrolling region. Highlight only a simple first word, keeping the text intact.
export const CommandText = ({
  command,
  onSeen,
  highlight = false,
  className,
}: {
  readonly command: string
  readonly onSeen: () => void
  readonly highlight?: boolean
  readonly className: string
}): React.JSX.Element => {
  const pre = useRef<HTMLPreElement>(null)
  // Whether the command's box shows whole: in a sheet that scrolls, as the Inbox's, it may be
  // out of view, unread, though it needs no scrolling of its own. Where that can't be told, it is.
  const inView = useRef(typeof IntersectionObserver === "undefined")
  const check = useCallback((): void => {
    const el = pre.current
    if (el && inView.current && el.scrollTop + el.clientHeight >= el.scrollHeight - 2) onSeen()
  }, [onSeen])
  // A command that fits needs no scrolling, as when the window grows until it does.
  useLayoutEffect(check, [check])
  useEffect(() => {
    const el = pre.current
    if (!el || typeof ResizeObserver === "undefined") return undefined
    const observer = new ResizeObserver(check)
    observer.observe(el)
    return () => observer.disconnect()
  }, [check])
  useEffect(() => {
    const el = pre.current
    if (!el || typeof IntersectionObserver === "undefined") return undefined
    const observer = new IntersectionObserver(
      ([entry]) => {
        inView.current = (entry?.intersectionRatio ?? 0) >= 0.99
        check()
      },
      { threshold: [0, 0.5, 0.99, 1] },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [check])
  const text = visibleText(command)
  const word = highlight && /^[a-zA-Z0-9._/-]+(?=\s|$)/.exec(text)?.[0]
  return (
    <pre ref={pre} tabIndex={0} aria-label="The command" onScroll={check} className={className}>
      {word ? (
        <>
          <span>{word}</span>
          {text.slice(word.length)}
        </>
      ) : (
        text
      )}
    </pre>
  )
}

const CommandView = ({
  command,
  cwd,
  seen,
  onSeen,
}: {
  readonly command: string
  readonly cwd: string
  readonly seen: boolean
  readonly onSeen: () => void
}): React.JSX.Element => {
  const lines = command.split("\n").length
  return (
    <>
      <CommandText
        command={command}
        onSeen={onSeen}
        className="approval-brief m-0 max-h-[min(240px,40vh)] overflow-auto whitespace-pre-wrap break-all text-caption"
      />
      <div className="max-h-16 overflow-auto text-caption break-all">
        {"In "}
        <code>{visibleText(cwd)}</code>
      </div>
      <div className="text-caption">
        {`${command.length} characters, ${lines} line${lines === 1 ? "" : "s"}.`}
        {seen ? "" : " Scroll to the end of the command before you run it."}
      </div>
    </>
  )
}

// The same warning whether the person answers in the dialog or the Inbox.
export const computerAccess = {
  screenshots: "Screenshots of the whole screen go to the agent’s model provider.",
  privacy: "Private messages and notifications in view go with them.",
  input: "The agent can use your mouse and keyboard in any app.",
  duration: "Your OK lasts until the agent’s session ends or you press",
}

// The words under the title: none for a command, whose body says it.
export const approvalDescription = ({ action, asker, target }: ApprovalView): string | null => {
  if (action.type === "newer")
    return "Update Novadeck to answer it. If you choose Not now, the agent keeps waiting."
  if (action.type === "computer")
    return `${computerAccess.screenshots} ${computerAccess.privacy} ${computerAccess.input} ${computerAccess.duration} Stop${action.machine ? ` on ${visibleText(action.machine)}` : ""}.`
  if (action.type === "run") return null
  const from = asker && short(asker)
  const to = target && short(target)
  if (action.type === "take")
    return `${from ?? "The agent"} takes over the worktree on branch “${clipped(action.branch, 60)}”. Novadeck lets ${to ?? "the other agent"} know.`
  if (action.type === "lead")
    return `${from ?? "The agent"} can direct ${to ?? "the other agent"} and close its terminal.`
  if (action.type === "join")
    return `${to ?? "The other agent"} leads ${from ?? "the agent"} and can close its terminal.`
  if (action.type === "leave")
    return `${from ?? "The agent"} leaves ${to ?? "the other agent"}’s team. They can still message each other.`
  if (action.type === "hand")
    return `${to ?? "The other agent"} takes over the team, including ${from ?? "the current lead"}. If ${from ?? "the current lead"} has a lead, that lead now directs ${to ?? "the other agent"}.`
  const agent = target && agentOf(target)
  const running = agent ?? (target?.process ? clipped(target.process, 40) : undefined)
  return running ? `Closing this terminal stops ${running}.` : null
}

// What shows under the words: the command and where it runs, or the brief.
export const approvalBody = (
  { action, requestId, why, asker, target }: ApprovalView,
  seen: { readonly id: string; readonly mark: (id: string) => void },
): React.ReactNode => {
  if (action.type === "computer")
    return why ? (
      <blockquote
        aria-label="The agent's reason"
        className="approval-brief m-0 max-h-[min(160px,30vh)] overflow-auto whitespace-pre-wrap break-words text-caption"
      >
        <strong>{asker ? short(asker) : "The agent"}</strong>
        {" · "}
        <bdi>{visibleText(why)}</bdi>
      </blockquote>
    ) : (
      <p className="m-0 text-caption">It didn't say why.</p>
    )
  if (action.type === "run")
    return (
      <CommandView
        command={action.command}
        cwd={action.cwd}
        seen={seen.id === requestId}
        onSeen={() => seen.mark(requestId)}
      />
    )
  if (action.type === "lead" || (action.type === "join" && action.message !== undefined))
    return (
      <div>
        <span className="mb-1 block text-caption">
          {action.type === "lead" ? "Brief" : "Introduction"} for{" "}
          {target ? short(target) : "the other agent"}
        </span>
        <pre
          tabIndex={0}
          aria-label={action.type === "lead" ? "The brief" : "The introduction"}
          className="approval-brief m-0 max-h-[min(240px,40vh)] overflow-auto whitespace-pre-wrap break-words text-caption"
        >
          {action.type === "lead" ? action.brief : action.message}
        </pre>
      </div>
    )
  if (action.type === "take")
    return (
      <div className="max-h-16 overflow-auto text-caption break-all">
        {"At "}
        <code>{visibleText(action.path)}</code>
      </div>
    )
  return null
}

// What answers yes, and what answers no, by what is asked: the dialog's buttons, and the Inbox
// sheet's rows. A newer Novadeck's request is answered neither way here.
export const approvalAnswers: Readonly<
  Record<Exclude<ApprovalAction["type"], "newer">, { readonly yes: string; readonly no: string }>
> = {
  computer: { yes: "Allow", no: "Don't allow" },
  close: { yes: "Close terminal", no: "Keep open" },
  run: { yes: "Run command", no: "Don't run" },
  lead: { yes: "Let it lead", no: "Decline" },
  take: { yes: "Allow", no: "Deny" },
  join: { yes: "Let it join", no: "Decline" },
  leave: { yes: "Let it leave", no: "Keep it" },
  hand: { yes: "Hand over", no: "Decline" },
}

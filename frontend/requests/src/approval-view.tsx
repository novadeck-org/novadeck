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
const agentOf = (terminal: Party): string | undefined =>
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
      ? `${short(asker)} asks for something this Novadeck can't show`
      : "An agent asks for something this Novadeck can't show"
  if (action.type === "run") return "Run this in a new terminal?"
  if (action.type === "agent")
    return `Start ${agentNamed(action.agent, false, "name") ?? action.agent} with these flags?`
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
const Side = ({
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
    <Side terminal={asker} unknown="An agent" draw={draw} />
    <SubjectArrow />
    {action.type === "run" || action.type === "agent" ? (
      <SubjectSide>
        <Terminal size={14} strokeWidth={1.5} aria-hidden="true" />
        <SubjectNew>new terminal</SubjectNew>
      </SubjectSide>
    ) : (
      <Side terminal={target} unknown="A terminal" draw={draw} />
    )}
  </SubjectBar>
)

// An agent's start with its own flags: the program and each word, in double quotes where it holds
// a space or is empty, so each word shows where it ends (the runner's `agentLine`).
const agentLine = (agent: string, args: readonly string[]): string =>
  [agent, ...args.map((word) => (word === "" || /\s/.test(word) ? `"${word}"` : word))].join(" ")

// The command exactly as the shell would be given it, with what draws as nothing written out,
// its size, and a note until the person has scrolled to its end: the answer waits for that.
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
  const lines = command.split("\n").length
  return (
    <>
      <pre
        ref={pre}
        tabIndex={0}
        aria-label="The command"
        onScroll={check}
        className="approval-brief m-0 max-h-[min(240px,40vh)] overflow-auto whitespace-pre-wrap break-all text-caption"
      >
        {visibleText(command)}
      </pre>
      <div className="max-h-16 overflow-auto text-caption break-all">
        {"In "}
        <code>{visibleText(cwd)}</code>
      </div>
      <div className="text-caption">
        {`${command.length} characters, ${lines} line${lines === 1 ? "" : "s"}.`}
        {seen ? "" : " Scroll to the end of it to be able to run it."}
      </div>
    </>
  )
}

// The words under the title: none for a command, whose body says it.
export const approvalDescription = ({ action, target }: ApprovalView): string | null => {
  if (action.type === "newer")
    return "Update Novadeck to answer it. Until then the agent waits, and Not now leaves it unanswered."
  if (action.type === "run") return null
  if (action.type === "agent") {
    const on =
      action.model === undefined
        ? ""
        : `, on ${clipped(action.model, 60)}${action.effort === undefined ? "" : ` at ${action.effort} effort`}`
    return action.resume === undefined
      ? `In a new terminal${on}, with its lead as the agent asked.${action.message === undefined ? "" : " Its task:"}`
      : `In a new terminal${on}, resuming session ${clipped(action.resume, 60)}.${action.message === undefined ? "" : " Its task:"}`
  }
  if (action.type === "take")
    return `It would own the worktree on branch “${clipped(action.branch, 60)}” from now on, and ${target ? short(target) : "its agent"} is told.`
  if (action.type === "lead")
    return `It would direct ${target ? short(target) : "it"} from now on, and could close it too. The brief it would send:`
  if (action.type === "join")
    return `${target ? short(target) : "That agent"} would lead it from now on, and could close it too.${action.message === undefined ? "" : " Its introduction:"}`
  if (action.type === "leave")
    return `${target ? short(target) : "Its lead"} would no longer lead it, and their messages would be a peer’s from then on.`
  if (action.type === "hand")
    return `${target ? short(target) : "That agent"} would lead the agents it leads now, and it too, and take its place under its own lead, if it has one.`
  const agent = target && agentOf(target)
  const running = agent ?? (target?.process ? clipped(target.process, 40) : undefined)
  return running ? `${running} is running there.` : null
}

// What shows under the words: the command and where it runs, or the brief.
export const approvalBody = (
  { action, requestId }: ApprovalView,
  seen: { readonly id: string; readonly mark: (id: string) => void },
): React.ReactNode => {
  if (action.type === "run")
    return (
      <CommandView
        command={action.command}
        cwd={action.cwd}
        seen={seen.id === requestId}
        onSeen={() => seen.mark(requestId)}
      />
    )
  if (action.type === "agent")
    return (
      <>
        <CommandView
          command={agentLine(action.agent, action.args)}
          cwd={action.cwd}
          seen={seen.id === requestId}
          onSeen={() => seen.mark(requestId)}
        />
        {action.message !== undefined && (
          <pre
            tabIndex={0}
            aria-label="The task"
            className="approval-brief m-0 max-h-[min(240px,40vh)] overflow-auto whitespace-pre-wrap break-words text-caption"
          >
            {action.message}
          </pre>
        )}
      </>
    )
  if (action.type === "lead")
    return (
      <pre
        tabIndex={0}
        aria-label="The brief"
        className="approval-brief m-0 max-h-[min(240px,40vh)] overflow-auto whitespace-pre-wrap break-words text-caption"
      >
        {action.brief}
      </pre>
    )
  if (action.type === "join" && action.message !== undefined)
    return (
      <pre
        tabIndex={0}
        aria-label="The introduction"
        className="approval-brief m-0 max-h-[min(240px,40vh)] overflow-auto whitespace-pre-wrap break-words text-caption"
      >
        {action.message}
      </pre>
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
  close: { yes: "Close terminal", no: "Keep open" },
  run: { yes: "Run command", no: "Don't run" },
  agent: { yes: "Start agent", no: "Don't start" },
  lead: { yes: "Let it lead", no: "Decline" },
  take: { yes: "Allow", no: "Deny" },
  join: { yes: "Let it join", no: "Decline" },
  leave: { yes: "Let it leave", no: "Keep it" },
  hand: { yes: "Hand over", no: "Decline" },
}

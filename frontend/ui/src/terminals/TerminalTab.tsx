import { useSortable } from "@dnd-kit/react/sortable"
import { subagentMarks, subagentsBadge, subagentsDetail } from "@novadeck/core/agents/subagents"
import { nextTurnAge, turnAge } from "@novadeck/core/agents/turn-age"
import type { MarkKind } from "@novadeck/core/inbox/marks"
import type { Machine } from "@novadeck/core/machines"
import { messageBadgeLabel, type MessageBadge } from "@novadeck/core/messages"
import { isWindow } from "@novadeck/core/roster"
import { programWord } from "@novadeck/core/terminals/agent-look"
import {
  endingText,
  idleNote,
  pausedUntil,
  terminalEnding,
  terminalNote,
  type NeedDialog,
} from "@novadeck/core/terminals/ending"
import { showsHandle, terminalLabel } from "@novadeck/core/terminals/handle"
import {
  nextWaitingChange,
  nextWhenChange,
  waitingOf,
  wakeFill,
  wakePassed,
  whenChip,
} from "@novadeck/core/terminals/waiting"
import type { Tile } from "@novadeck/core/types"
import { Avatar, type AvatarLive } from "@novadeck/items/Avatar"
import { ContextMenu } from "@novadeck/toolkit/ContextMenu"
import { NeedMark } from "@novadeck/toolkit/NeedMark"
import { PhaseGlyph } from "@novadeck/toolkit/PhaseGlyph"
import {
  SidebarItem,
  SidebarItemHandle,
  sidebarRowIconClasses,
  sidebarRowWideIconClasses,
} from "@novadeck/toolkit/SidebarItem"
import type { RowFold } from "@novadeck/toolkit/team-fold"
import { teamFoldRowClasses } from "@novadeck/toolkit/TeamFoldRows"
import { Tooltip } from "@novadeck/toolkit/Tooltip"
import { useRenderAt } from "@novadeck/toolkit/useRenderAt"
import { Check, Eye, EyeOff, Pencil, X, type LucideIcon } from "lucide-react"
import { lazy, Suspense, type ReactNode } from "react"

import { markClass } from "../interaction/dom"
import { workspaceShortcutBindings } from "../interaction/shortcuts"
import { MachineIcon, machineWords } from "./MachineIcon"
import { isProjectWindow } from "./project-window"
import { pressedMark } from "./tab-mark"
import { SubagentBranches, SubagentLine } from "./TabSubagents"
import { TerminalRenameInput, type TerminalRename } from "./TerminalRenameInput"
import { tabInstructionsId } from "./TerminalTabs"
import {
  windowMenu,
  type MoveTo,
  type AskFeedback,
  type DockTarget,
  type FoldTeam,
  type ReleaseLead,
} from "./window-menu"

// What a waiting agent's tab draws beyond its glyph loads when one waits, as most never do.
const WaitingBranches = lazy(() =>
  import("./TabWaiting").then((module) => ({ default: module.WaitingBranches })),
)
const WakePassed = lazy(() =>
  import("./TabWaiting").then((module) => ({ default: module.WakePassed })),
)

// A sentence of the description, its first letter a capital.
const capital = (text: string) => `${text[0]!.toUpperCase()}${text.slice(1)}`

const actionClasses = "terminal-tab-action icon-button small dim quiet"

export const TerminalTab = ({
  terminal,
  icon: Icon,
  machine,
  avatar,
  index,
  selected,
  team,
  teamWords,
  hidden,
  unread,
  need: inboxNeed,
  needSubject,
  needDialog,
  needSnoozed,
  needSnoozedRequests,
  marks: opens,
  onOpenMark,
  rename,
  messageBadge = null,
  companion,
  onVisibilityChange,
  onSelect,
  onBeginRename,
  onRenameDraft,
  onRenameSave,
  onRenameCancel,
  onClose,
  closeTip = "Close",
  onResetTitle,
  dockIn,
  askFeedback,
  releaseLead,
  fold,
  level = 0,
  foldTeam,
  moveTo,
  foldedRows,
  modelWords,
  folder,
}: {
  // A terminal, or a window undocked from a companion, which runs nothing.
  terminal: Tile
  // What it presents as: its program, or what the window shows.
  icon: LucideIcon
  // The machine it runs on, where that isn't here: drawn into its icon, said in its description.
  machine?: Machine | undefined
  // The critter that stands in the icon's place (Agent avatars): its handle,
  // and whether its agent works, rests or has gone, as Messages draws it.
  avatar?: { readonly handle: string; readonly live: AvatarLive } | undefined
  index: number
  selected: boolean
  // Its place in the selected terminal's team: the lead or one of its workers (team-rows.css).
  team?: "lead" | "worker" | undefined
  // Who leads it and whom it leads, in words, for its description: the wire only draws it.
  teamWords?: string | undefined
  // The model and effort its agent runs at, in words, for its description.
  modelWords?: string | undefined
  hidden: boolean
  // Its agent ended a turn while the person looked elsewhere: on its own, which brightens
  // its program until they look, or on an error, which marks it failed, and still does once
  // they look while its agent rests on the error (`restsFailed`).
  unread?: "unread" | "failed" | undefined
  // What the Inbox says it needs of the person (`unblock` or `ask`), the subject of the Inbox
  // entry behind it. The agent's live dialog adds its own need.
  need?: "unblock" | "ask" | undefined
  needSubject?: string | undefined
  needDialog?: NeedDialog | undefined
  // What it needs the person for is snoozed in the Inbox (a bell-off takes the need's mark),
  // and how many of its snoozed rows are requests, whose live dialogs make no mark.
  needSnoozed?: boolean | undefined
  needSnoozedRequests?: number | undefined
  // Which of its marks stand for an Inbox entry, which a click on the mark opens beside it
  // (`onOpenMark`, false where it found none after all, and the click selects the tab).
  marks?: Readonly<Record<MarkKind, boolean>> | undefined
  onOpenMark?: ((mark: MarkKind) => boolean) | undefined
  rename: TerminalRename | null
  // What waits for its agent, when anything does: the tab says it in words.
  messageBadge?: MessageBadge | null
  // What its companion bar holds, at the end of its name's line.
  companion?: ReactNode
  onVisibilityChange: (hidden: boolean) => void
  onSelect: () => void
  onBeginRename: () => void
  onRenameDraft: (value: string) => void
  onRenameSave: () => void
  onRenameCancel: () => void
  onClose: () => void
  // The close button's tooltip, which says where a closed terminal goes.
  closeTip?: string | undefined
  // Hands the name back to the backend; absent where it can't.
  onResetTitle?: (() => void) | undefined
  // Docks a window undocked from a terminal's companion back in that terminal.
  dockIn?: DockTarget | undefined
  // Asks the window's agent to write feedback; absent for a window that runs none.
  askFeedback?: AskFeedback | undefined
  // Ends the lead of a terminal an agent leads; absent for any other.
  releaseLead?: ReleaseLead | undefined
  // How a teammate's tab stands in its lead's fold (app/team-fold.ts): folded away, previewed,
  // unfolding or shown (team-rows.css).
  fold?: RowFold | undefined
  // How many leads stand above it: from two, a nested team's tab, it steps in a little per
  // level (team-rows.css).
  level?: number
  // On a lead: its menu's way to fold its teammates out of the list or show them again.
  foldTeam?: FoldTeam | undefined
  // Its menu's way to move it to another session; absent where it can't move.
  moveTo?: MoveTo | undefined
  // On a folded lead: its teammates' rows, under its line.
  foldedRows?: ReactNode
  // Where a project window's file is, which its line shows where a terminal's program is.
  folder?: string | undefined
}): React.JSX.Element => {
  const editing = Boolean(rename)
  const shell = isWindow(terminal) ? undefined : terminal
  // 24px, the smallest whose LEDs keep their gaps on a 1× screen, as Messages' do.
  const icon = avatar ? (
    <Avatar handle={avatar.handle} live={avatar.live} size={24} />
  ) : (
    <MachineIcon icon={Icon} machine={machine} />
  )
  const label = terminalLabel(terminal.name, shell?.handle)
  // The detail line shows the state: a glyph (a spinner while a program runs) before the
  // program, what the agent needs of the person right after it, or a note while the shell
  // starts. A tab that has ended is hatched (sidebar-item.css); assistive technology says how it
  // ended.
  const { phase, need, snoozed, failed, brightened, text } = shell
    ? terminalNote(
        shell,
        {
          need: inboxNeed,
          subject: needSubject,
          dialog: needDialog,
          ...(needSnoozed ? { snoozed: true as const } : {}),
          ...(needSnoozedRequests ? { snoozedRequests: needSnoozedRequests } : {}),
        },
        unread,
      )
    : idleNote
  const ending = shell && terminalEnding(shell)
  const ended = ending ? endingText(ending) : undefined
  const resets = shell && phase === "paused" ? pausedUntil(shell) : undefined
  // What an idle agent waits on, which wakes it by itself, or the wake-up that passed
  // without a new turn: the glyph and the rows under the line say it.
  const waits = phase === "waiting" && shell ? waitingOf(shell) : undefined
  const passed = shell && (phase === "idle" || phase === "done") ? wakePassed(shell) : undefined
  const note = ended ?? text
  const messages = messageBadge ? messageBadgeLabel(messageBadge) : undefined
  // The subagents its agent runs: marked on its line, their kinds under it while selected,
  // and counted in words wherever it marks them.
  const subagents = shell && subagentsBadge(shell)
  const marks = shell && subagentMarks(shell)
  // Their kinds in words, as the marks and rows under the line are only drawn; work its
  // harness only counts has no kinds to name, so its count says it all.
  const counted = shell?.state === "running" && shell.agent?.background !== undefined
  // Work with no subagents in it, as commands left running, has no mark but still counts.
  // The wait names a command it left running, so its count adds nothing.
  const kinds =
    subagents && shell && !(waits && !marks)
      ? marks && !counted
        ? `${subagents}: ${subagentsDetail(shell)}`
        : subagents
      : undefined
  // Its team is a sentence of its own, so it isn't heard as one more of a list before it.
  const folded = foldTeam?.folded
    ? `${foldTeam.count === 1 ? "its teammate is" : `its ${foldTeam.count} teammates are`} folded out of this list`
    : undefined
  const description = [
    [note, messages, kinds].filter(Boolean).join(", "),
    machineWords(machine),
    teamWords,
    folded,
    modelWords,
  ]
    .filter(Boolean)
    .map((part) => capital(part!))
    .join(". ")
  const menu = windowMenu({
    terminal,
    onRename: onBeginRename,
    onResetTitle,
    dockIn,
    askFeedback,
    releaseLead,
    foldTeam,
    moveTo,
    onClose,
  })
  // How long ago a done tab's agent finished, beside its program, kept current.
  const finished = phase === "done" ? shell : undefined
  const age = finished && turnAge(finished)
  useRenderAt(
    finished
      ? nextTurnAge(finished)
      : waits && shell
        ? nextWaitingChange(shell)
        : nextWhenChange(resets),
  )
  // A window runs no program; a project window names its file's folder there instead.
  // A sleeping agent has no process; its name stands there. Nova's is `nova`, its word.
  const running =
    shell?.state === "sleeping" ? (shell.agent === "newer" ? "agent" : shell.agent) : shell?.process
  const process = (running && programWord(running, shell?.nova)) ?? folder ?? ""
  const { ref, handleRef, isDragSource } = useSortable({
    id: terminal.id,
    index,
    disabled: editing,
    transition: { duration: 180, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
  })
  // Right after the program: `!` where it can't go on without the person, `?` where it asks,
  // a bell-off where that is snoozed. It and the done mark open their Inbox entry where one
  // stands behind them (tabs.css draws them as buttons under the pointer).
  // Each mark opens only an entry of its own: a `!` an Unblock, a `?` an Ask.
  const opensNeed = Boolean(onOpenMark && opens?.[snoozed ? "snoozed" : (need ?? "snoozed")])
  const opensDone = Boolean(onOpenMark && opens?.[failed ? "failed" : "done"]) && phase === "done"
  const needMark =
    need || snoozed ? (
      <NeedMark need={need ?? "snoozed"} hidden className={opensNeed ? markClass : ""} />
    ) : undefined
  const tab = (
    <div
      className="contents"
      // A click on a mark that opens its Inbox entry is the mark's, not the tab's: ahead of the
      // tab's select button, in capture. Its menu and keyboard select the tab as before.
      onClickCapture={(event) => {
        const mark = pressedMark(event.target)
        if (!mark || !onOpenMark || editing || !onOpenMark(mark)) return
        event.stopPropagation()
        event.preventDefault()
      }}
    >
      <SidebarItem
        ref={ref}
        handleRef={handleRef}
        name={terminal.name}
        icon={icon}
        wideIcon={Boolean(avatar)}
        detail={
          <>
            {/* One glyph wide in every phase, so the text beside it never shifts. */}
            <PhaseGlyph
              phase={phase}
              failed={failed}
              {...(opensDone ? { className: markClass } : {})}
              wait={
                waits && shell
                  ? waits.jobs.length > 0
                    ? { kind: "job" }
                    : { kind: "wake", fill: wakeFill(shell) }
                  : undefined
              }
            />
            {phase === "starting" ? (
              <span className="terminal-tab-starting truncate italic">starting…</span>
            ) : phase === "waking" ? (
              // The agent is on its way back; hard-blinking cursor in the glyph's place.
              <>
                <span className="terminal-tab-waking truncate">waking…</span>
                {needMark}
              </>
            ) : phase === "done" ? (
              // How its turn ended is its glyph's (tabs.css), in words its description's;
              // beside its program, how long ago, set apart by colour alone, as the line
              // fits "claude" and "now" but no dot between.
              <>
                <span className="terminal-tab-process truncate">{process}</span>
                {needMark}
                {age && <span className="terminal-tab-age shrink-0">{age}</span>}
              </>
            ) : (
              <>
                <span className="terminal-tab-process truncate">{process}</span>
                {needMark}
                {/* Paused, when its usage limit resets, in the age's place: the clock today, the
                    weekday or the days to it beyond, as the chip has no room for more. */}
                {resets !== undefined && (
                  <span className="terminal-tab-age shrink-0">{whenChip(resets)}</span>
                )}
                {marks && <SubagentLine marks={marks} />}
              </>
            )}
            {/* After the program, so the program comes first; where a pointer hovers it
                waits in the slot Hide and Rename fade into (tabs.css). Only on a terminal
                agents name by its handle (core/terminals/handle.ts). */}
            <SidebarItemHandle handle={shell && showsHandle(shell) ? shell.handle : undefined} />
          </>
        }
        {...((marks || waits || passed || foldedRows) && !editing
          ? {
              below: (
                <>
                  {foldedRows}
                  {marks && <SubagentBranches marks={marks} />}
                  <Suspense fallback={null}>
                    {waits && shell && <WaitingBranches terminal={shell} waiting={waits} />}
                    {passed && <WakePassed time={passed} />}
                  </Suspense>
                </>
              ),
            }
          : {})}
        selected={selected}
        emphasized={phase === "done" && (shell?.state === "sleeping" ? "soft" : true)}
        selectLabel={`Select ${label}${hidden ? " (hidden)" : ""}`}
        {...(description ? { description } : {})}
        {...(companion ? { badge: companion } : {})}
        describedBy={tabInstructionsId}
        onSelect={onSelect}
        data-terminal-tab-id={terminal.id}
        data-terminal-phase={phase}
        {...(shell?.state === "sleeping" ? { "data-terminal-sleeping": true } : {})}
        {...(phase === "done" && failed ? { "data-terminal-failed": true } : {})}
        {...(phase === "ended" ? { "data-ended": true } : {})}
        {...(need ? { "data-terminal-need": need } : {})}
        {...(snoozed ? { "data-terminal-snoozed": true } : {})}
        {...(brightened ? { "data-terminal-unread": true } : {})}
        {...(waits ? { "data-terminal-wait": waits.jobs.length > 0 ? "job" : "wake" } : {})}
        {...(marks ? { "data-terminal-subagents": marks.working ? "working" : "background" } : {})}
        data-terminal-hidden={hidden}
        {...(team ? { "data-team": team } : {})}
        {...(fold ? { "data-team-fold": fold } : {})}
        {...(level ? { "data-team-level": Math.min(level, 3) } : {})}
        // A teammate folded away leaves the layout, and unrolls from no height (team-rows.css).
        className={`terminal-tab [--_sidebar-actions-space:76px] [--sidebar-item-resting-actions:26px] ${teamFoldRowClasses} ${selected ? "selected" : ""} ${editing ? "editing" : ""} ${isDragSource ? "dragging" : ""}`}
        editing={editing}
        editor={
          rename ? (
            <div
              className="terminal-tab-rename flex min-w-0 flex-1 items-start gap-2 px-2.5 py-[9px] select-text"
              // A right-click or a touch held here belongs to the field, never the tab's menu.
              onContextMenu={(event) => event.stopPropagation()}
              onPointerDown={(event) => {
                if (event.pointerType !== "mouse") event.stopPropagation()
              }}
            >
              <span className={avatar ? sidebarRowWideIconClasses : sidebarRowIconClasses}>
                {icon}
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <TerminalRenameInput
                  id={terminal.id}
                  name={terminal.name}
                  label={label}
                  value={rename.value}
                  request={rename.request}
                  autoFocus={rename.origin === "sidebar"}
                  onChange={onRenameDraft}
                  onSave={onRenameSave}
                  onCancel={onRenameCancel}
                  className="terminal-rename-input w-full text-body leading-[18px] font-medium"
                />
                <span className="sidebar-item-detail item-detail flex h-6 min-w-0 items-center overflow-hidden pr-(--_sidebar-actions-space) whitespace-nowrap text-caption leading-[18px]">
                  <span className="terminal-tab-process truncate">{process}</span>
                </span>
              </div>
            </div>
          ) : undefined
        }
        actions={
          <div className="terminal-tab-actions flex items-center">
            {/* Hide and Rename (or Save) share the slot the handle holds at rest. */}
            <div className="terminal-tab-slot sidebar-item-slot flex items-center">
              <Tooltip content={hidden ? "Show" : "Hide"}>
                <button
                  className={actionClasses}
                  aria-label={`${hidden ? "Show" : "Hide"} ${label} in Grid and Canvas`}
                  aria-pressed={hidden}
                  disabled={editing}
                  onClick={() => onVisibilityChange(!hidden)}
                >
                  {hidden ? (
                    <EyeOff size={14} strokeWidth={1.5} />
                  ) : (
                    <Eye size={14} strokeWidth={1.5} />
                  )}
                </button>
              </Tooltip>
              {editing ? (
                <Tooltip content="Save">
                  <button
                    className={actionClasses}
                    data-rename-terminal={terminal.id}
                    aria-label={`Save name for ${label}`}
                    onClick={onRenameSave}
                  >
                    <Check size={14} strokeWidth={1.5} />
                  </button>
                </Tooltip>
              ) : isProjectWindow(terminal) ? null : (
                <Tooltip
                  content={
                    selected
                      ? `Rename · ${workspaceShortcutBindings().rename.display.join(" ")}`
                      : "Rename"
                  }
                >
                  <button
                    className={actionClasses}
                    aria-label={`Rename ${label}`}
                    onClick={onBeginRename}
                  >
                    <Pencil size={14} strokeWidth={1.5} />
                  </button>
                </Tooltip>
              )}
            </div>
            {editing ? (
              <Tooltip content="Cancel">
                <button
                  className={actionClasses}
                  data-rename-terminal={terminal.id}
                  aria-label={`Cancel renaming ${label}`}
                  onClick={onRenameCancel}
                >
                  <X size={14} strokeWidth={1.5} />
                </button>
              </Tooltip>
            ) : (
              <Tooltip content={closeTip}>
                <button className={actionClasses} aria-label={`Close ${label}`} onClick={onClose}>
                  <X size={14} strokeWidth={1.5} />
                </button>
              </Tooltip>
            )}
          </div>
        }
      />
    </div>
  )
  return <ContextMenu label={`${label} actions`} items={menu} trigger={tab} />
}

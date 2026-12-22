import { agentStats } from "@novadeck/core/agents/stats"
import { critterLive, teamText, treeRole } from "@novadeck/core/derivations"
import { markEntry, type MarkKind } from "@novadeck/core/inbox/marks"
import { isWindow, tileOf } from "@novadeck/core/roster"
import { activeProject } from "@novadeck/core/state"
import type { AgentUsage, Tile } from "@novadeck/core/types"
import { barMembers, composeBar } from "@novadeck/items/bar"
import { useHasMessages, useMessageBadge } from "@novadeck/items/messages"
import { TabKinds } from "@novadeck/items/TabKinds"
import { memo, useCallback, useEffect, useMemo, useSyncExternalStore } from "react"

import { useInboxBeside } from "../inbox/InboxProvider"
import { terminalProfile, windowProfile } from "../terminals/processes/profiles"
import { isProjectWindow, projectFolder } from "../terminals/project-window"
import { renameView } from "../terminals/rename-state"
import { tabMarkBox } from "../terminals/tab-mark"
import { TerminalTab } from "../terminals/TerminalTab"
import { unreadEnd } from "../terminals/unread-state"
import { useAskFeedback } from "./ask-feedback"
import { useUiState, useWorkspaceServices, useWorkspaceState } from "./controller/context"
import { useDockTarget } from "./dock-target"
import { FoldedTeamRows } from "./FoldedTeamRows"
import { closeTip } from "./history-drops"
import { useMoveTo } from "./move-to"
import { useReleaseLead } from "./release-lead"
import { currentContext, currentState, currentTarget, sameTarget, shallowEqual } from "./selectors"
import { useFoldTeam, useTabFold, useTeamLevel } from "./team-fold"
import { useTerminalBar } from "./terminal-bar"
import { agentAvatarsOn } from "./ui-store"
import { useMachineOf } from "./useMachines"
import { useTerminalInbox } from "./useTerminalMarks"

// The model and effort an agent runs at, in words for its tab's description, or undefined
// where its harness hasn't said.
const modelWordsOf = (usage: AgentUsage | undefined): string | undefined => {
  const stats = agentStats(usage)
  if (stats?.model && stats.effort) return `runs on ${stats.model} at ${stats.effort} effort`
  if (stats?.model) return `runs on ${stats.model}`
  if (stats?.effort) return `runs at ${stats.effort} effort`
  return undefined
}

const noSubscribe = () => () => undefined
const noWords = () => undefined

// One terminal's or window's sidebar tab. It selects only what concerns its own tile, so
// a rename keystroke re-renders the tab being renamed and no other.
const TabOfTile = memo(
  ({ terminal, index }: { readonly terminal: Tile; readonly index: number }): React.JSX.Element => {
    const { commands, backend, landing } = useWorkspaceServices()
    const { id } = terminal
    const { context, selected, hidden } = useWorkspaceState((workspace) => {
      const { selected: current, layout } = currentState(workspace)
      return {
        context: currentContext(workspace),
        selected: current === id,
        hidden: layout.hidden[id] ?? false,
      }
    }, shallowEqual)
    const target = useWorkspaceState(currentTarget, sameTarget)
    // Its place in the tree of teams the selected terminal is in, nested teams whole, which its
    // tab's tint shows (the rail's wire lights the selection's own way through it).
    const team = useWorkspaceState((workspace) => treeRole(workspace, id))
    // Its team in words, which assistive technology hears as the wire is only drawn.
    const teamWords = useWorkspaceState((workspace) => teamText(workspace, id))
    const rename = useUiState(
      (state) =>
        state.rename?.context === context && state.rename.id === id
          ? renameView(state.rename)
          : null,
      shallowEqual,
    )
    const unread = useUiState((state) => unreadEnd(state.unread, context, id))
    // What the landed Inbox says of it: a need, but for an ask the landing rule still holds back.
    const { marks, opens } = useTerminalInbox(landing.inbox, { ...target, terminalId: id })
    const { need, subject, dialog, snoozed, snoozedRequests } = marks
    // A click on its `?`, `!` or done mark opens the entry behind it beside the mark.
    const beside = useInboxBeside()
    const { projectId, workspaceSessionId } = target
    const openMark = useCallback(
      (mark: MarkKind) =>
        beside?.open(
          (entries) =>
            markEntry(entries, { projectId, workspaceSessionId, terminalId: id }, mark, Date.now()),
          { key: `tab:${id}:${mark}`, anchor: tabMarkBox(id, mark) },
        ) ?? false,
      [beside, projectId, workspaceSessionId, id],
    )
    // Its sheet goes with the tab, as when its terminal closes: nothing is left to point at.
    useEffect(() => () => beside?.leave(`tab:${id}:`), [beside, id])
    // What a window shows, which its icon says.
    const itemId = isWindow(terminal) ? terminal.itemId : undefined
    const item = useWorkspaceState((workspace) =>
      itemId === undefined
        ? undefined
        : currentState(workspace).items.find((each) => each.id === itemId),
    )
    // Where a project window's file is, from its project's folder.
    const directory = useWorkspaceState((workspace) => activeProject(workspace)?.directory)
    const folder =
      isProjectWindow(terminal) && item && directory !== undefined
        ? projectFolder(item.path, directory)
        : undefined
    const terminalKey = { ...target, terminalId: id }
    const badge = useMessageBadge(backend.messages, terminalKey)
    // What its companion bar holds, as the bar itself draws it.
    const hasMessages = useHasMessages(backend.messages, terminalKey)
    const { bar, items, fresh } = useTerminalBar(id)
    const slots = useMemo(
      () =>
        composeBar(bar, barMembers({ terminalId: id, bar, items, fresh, messages: hasMessages })),
      [id, bar, items, fresh, hasMessages],
    )
    const dockIn = useDockTarget(terminal)
    const askFeedback = useAskFeedback(terminal)
    const releaseLead = useReleaseLead(terminal)
    const moveTo = useMoveTo(terminal)
    // Folding a lead's teammates out of the list: how this tab stands in a fold, and on a
    // lead, its menu's item and, while folded, its teammates' rows.
    const fold = useTabFold(id)
    const avatars = useUiState(agentAvatarsOn)
    const level = useTeamLevel(id)
    const foldTeam = useFoldTeam(terminal)
    const machine = useMachineOf(terminal)
    // Only the words, so its context filling up re-renders the window's stats, not the tab.
    const { telemetry } = backend
    const windowOnly = isWindow(terminal)
    const usage = useMemo(
      () => (windowOnly ? undefined : telemetry.entry({ context, terminalId: id })),
      [telemetry, context, id, windowOnly],
    )
    const words = useCallback(() => modelWordsOf(usage?.getSnapshot() ?? undefined), [usage])
    const modelWords = useSyncExternalStore(
      usage?.subscribe ?? noSubscribe,
      usage ? words : noWords,
    )
    return (
      <TerminalTab
        terminal={terminal}
        icon={(isWindow(terminal) ? windowProfile(item) : terminalProfile(terminal)).icon}
        machine={machine}
        avatar={
          avatars && !isWindow(terminal) && terminal.handle
            ? { handle: terminal.handle, live: critterLive(terminal) }
            : undefined
        }
        index={index}
        selected={selected}
        team={team}
        teamWords={teamWords}
        hidden={hidden}
        unread={unread}
        need={need}
        needSubject={subject}
        needDialog={dialog}
        needSnoozed={snoozed}
        needSnoozedRequests={snoozedRequests}
        marks={opens}
        {...(beside ? { onOpenMark: openMark } : {})}
        rename={rename}
        messageBadge={badge}
        companion={<TabKinds slots={slots} messagesWait={badge !== null} />}
        onVisibilityChange={(isHidden) => commands.setVisibility(target, id, isHidden)}
        onSelect={() => commands.select(id)}
        onBeginRename={() => commands.startRename(terminal, "sidebar")}
        onRenameDraft={(value) => commands.changeRenameDraft(id, value)}
        onRenameSave={() => commands.saveRename(id)}
        onRenameCancel={() => commands.cancelRename(id)}
        onClose={() => commands.close(id)}
        closeTip={closeTip(backend, terminal)}
        {...(backend.resetTitle ? { onResetTitle: () => commands.resetTitle(id) } : {})}
        dockIn={dockIn}
        askFeedback={askFeedback}
        releaseLead={releaseLead}
        fold={fold}
        level={level}
        foldTeam={foldTeam}
        moveTo={moveTo}
        foldedRows={foldTeam?.folded ? <FoldedTeamRows lead={id} /> : undefined}
        folder={folder}
        {...(modelWords !== undefined ? { modelWords } : {})}
      />
    )
  },
)

// The tab of the tile with this id, which it reads itself: the list hands it only the id, so
// one terminal's news draws its own tab again and no other, nor the list.
export const WorkspaceTab = memo(
  ({ id, index }: { readonly id: string; readonly index: number }): React.JSX.Element | null => {
    const tile = useWorkspaceState((workspace) => tileOf(currentState(workspace).roster, id))
    return tile ? <TabOfTile terminal={tile} index={index} /> : null
  },
)

export const renderTab = (id: string, index: number): React.JSX.Element => (
  <WorkspaceTab key={id} id={id} index={index} />
)

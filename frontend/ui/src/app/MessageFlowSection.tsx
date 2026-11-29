import { allTeams, leadChain, sameTeams } from "@novadeck/core/derivations"
import type { Arrival } from "@novadeck/core/message-flow"
import { activeSession } from "@novadeck/core/state"
import { useCallback, useSyncExternalStore } from "react"

import { teamOfPair } from "../terminals/flow-path"
import { useFlows } from "../terminals/message-flows"
import { SidebarFlow, type FlowEnds } from "../terminals/SidebarFlow"
import type { TabListStore } from "../terminals/tab-list"
import { laneOf } from "../terminals/TeamWire"
import { useWorkspaceServices, useWorkspaceState } from "./controller/context"
import { currentState, sameItems } from "./selectors"

// The Sessions list's element, which the panel doesn't lend: found as a flow starts.
const sessionsList = (): HTMLElement | null => document.querySelector(".sessions-panel-list")

// Messages flowing on the rail's border (message-flow.css), while the Terminals list or the
// Sessions list shows: in the Terminals list, from the sender's tab (or the rail's Inbox bell, for
// the person's answers) into the receiver's, for the open session's terminals, or in Grid and
// Canvas, which run it between windows, only its landing on the receiver's tab; in the Sessions
// list, a landing on the row of another session of the project whose agent got one.
export const MessageFlowSection = ({
  panel,
  tabList,
}: {
  // Which list shows, if either.
  panel: "terminals" | "sessions" | undefined
  tabList: TabListStore
}): React.JSX.Element => {
  const { backend } = useWorkspaceServices()
  const flows = useFlows(panel ? backend.messages : undefined)
  const projectId = useWorkspaceState((workspace) => workspace.activeProjectId)
  const sessionId = useWorkspaceState((workspace) => activeSession(workspace)?.id)
  // Grid and Canvas run an agent's message between its windows, so its tab only lands it there;
  // the person's answers still come from the bell.
  const windows = useWorkspaceState((workspace) => currentState(workspace).view !== "focus")
  const list = useSyncExternalStore(tabList.subscribe, tabList.getSnapshot)
  // A message within a team runs in its wire's lane: further in for a nested team.
  const teams = useWorkspaceState(allTeams, sameTeams)
  const levels = useWorkspaceState(
    (workspace) => allTeams(workspace).map(({ lead }) => leadChain(workspace, lead).length),
    sameItems,
  )
  const toTabs = useCallback(
    (flow: Arrival): FlowEnds | undefined => {
      if (flow.to.projectId !== projectId || flow.to.workspaceSessionId !== sessionId)
        return undefined
      const to = flow.to.terminalId
      if (flow.from === null) return { to, from: "bell" }
      const pair = teamOfPair(teams, flow.from, to)
      return {
        to,
        from: windows ? null : flow.from,
        lane: pair ? laneOf(levels[pair.index] ?? 0) : 0,
      }
    },
    [projectId, sessionId, windows, teams, levels],
  )
  const toSessions = useCallback(
    (flow: Arrival): FlowEnds | undefined =>
      flow.to.projectId === projectId && flow.to.workspaceSessionId !== sessionId
        ? { to: flow.to.workspaceSessionId, from: null }
        : undefined,
    [projectId, sessionId],
  )
  // A list of its own for each panel and session, measured afresh.
  return panel === "sessions" ? (
    <SidebarFlow
      key={`sessions ${projectId}/${sessionId}`}
      shown
      list={sessionsList}
      rowAttribute="data-workspace-session"
      flows={flows}
      ends={toSessions}
    />
  ) : (
    <SidebarFlow
      key={`terminals ${projectId}/${sessionId}`}
      shown={panel === "terminals"}
      list={list}
      rowAttribute="data-terminal-tab-id"
      flows={flows}
      ends={toTabs}
    />
  )
}

import type { Arrival } from "@novadeck/core/message-flow"
import { activeSession } from "@novadeck/core/state"
import { useCallback, useSyncExternalStore } from "react"

import { useFlows } from "../terminals/message-flows"
import { SidebarFlow, type FlowEnds } from "../terminals/SidebarFlow"
import type { TabListStore } from "../terminals/tab-list"
import { useWorkspaceServices, useWorkspaceState } from "./controller/context"
import { currentState } from "./selectors"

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
  const toTabs = useCallback(
    (flow: Arrival): FlowEnds | undefined =>
      flow.to.projectId === projectId && flow.to.workspaceSessionId === sessionId
        ? { to: flow.to.terminalId, from: flow.from === null ? "bell" : windows ? null : flow.from }
        : undefined,
    [projectId, sessionId, windows],
  )
  const toSessions = useCallback(
    (flow: Arrival): FlowEnds | undefined =>
      flow.to.projectId === projectId && flow.to.workspaceSessionId !== sessionId
        ? { to: flow.to.workspaceSessionId, from: null }
        : undefined,
    [projectId, sessionId],
  )
  return panel === "sessions" ? (
    <SidebarFlow
      shown
      list={sessionsList}
      rowAttribute="data-workspace-session"
      flows={flows}
      ends={toSessions}
    />
  ) : (
    <SidebarFlow
      shown={panel === "terminals"}
      list={list}
      rowAttribute="data-terminal-tab-id"
      flows={flows}
      ends={toTabs}
    />
  )
}

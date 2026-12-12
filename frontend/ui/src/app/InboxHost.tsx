import type { InboxEntry } from "@novadeck/core/inbox"
import { useCallback, useEffect, useMemo, type ReactNode } from "react"

import { AgentContextProvider } from "../inbox/agent-context"
import { InboxProvider, useInboxOpener, type BesideOpener } from "../inbox/InboxProvider"
import { InboxSheet } from "../inbox/InboxSheet"
import {
  InboxToasts,
  type LostBoard,
  type MoveBoard,
  type ShowBoard,
  type ToastBoard,
  type ToldBoard,
} from "../inbox/InboxToasts"
import { PlanTextProvider } from "../inbox/plan-text"
import { focusTerminalInput } from "../interaction/dom"
import { anyAgentWorking } from "../projects/project-status"
import { useDesktop } from "../shell/desktop"
import { landingNoticePrefix } from "../sidebar/files-sync"
import { useUiState, useWorkspaceServices, useWorkspaceState } from "./controller/context"
import { dingOf } from "./ding"
import { clickNotice, noticeBoard, entryOfNotice } from "./inbox-pings"
import { watchInboxToasts } from "./inbox-toasts"
import { watchLostToasts } from "./lost-toasts"
import { watchMoveToasts } from "./move-toasts"
import { currentState, modalOpen } from "./selectors"
import { focusWhenReady, watchShowToasts } from "./show-toasts"
import { openBesideTab } from "./toast-beside"
import { watchToldToasts } from "./told-toasts"
import { toastBesideOn } from "./ui-store"

// The Inbox: the backend's, as it lands (see `inbox-landing.ts`), or, where the backend has
// none, one that lists nothing.

// Hears a click on a terminal's notification (see `clickNotice`).
const NoticeClicks = (): null => {
  const { backend, commands, ui } = useWorkspaceServices()
  const opener = useInboxOpener()
  const { peekInbox, reveal, handOffTerminal, showPanel } = commands
  useEffect(
    () =>
      backend.notices?.onClick((terminalId) => {
        // A notice about main moving is no terminal's: the Files panel shows what came in.
        if (terminalId.startsWith(landingNoticePrefix)) return showPanel("files")
        // The backend's entries, as the Inbox may hold the entry back.
        const entries = backend.inbox?.state.getSnapshot().items ?? []
        const entryId = noticeBoard(backend.notices, dingOf(backend, ui))?.entryIdOf(terminalId)
        // Where the app opens project windows, what is about a project goes to its window, which comes
        // forward and does what a click does there; this window when it shows none.
        if (handOffTerminal(terminalId, entryOfNotice(terminalId, entries, entryId)?.id)) return
        clickNotice(
          terminalId,
          entries,
          {
            open: (id, after) =>
              opener?.((each) => each.find((entry) => entry.id === id), { after }),
            peekInbox,
            reveal,
          },
          entryId,
        )
      }),
    [backend, ui, opener, peekInbox, reveal, handOffTerminal, showPanel],
  )
  return null
}

// Hears where another window sends this one: to a project, a terminal of it, or an Inbox
// entry's sheet. A project this window hasn't heard of, one made in another window after this
// one loaded, is read from the runner first (`readProject`).
const HandedPlaces = (): null => {
  const { backend, commands } = useWorkspaceServices()
  const opener = useInboxOpener()
  const { peekInbox, showProjectHere } = commands
  useEffect(
    () =>
      backend.projectWindows?.onNavigate((target) => {
        const entry =
          target.rowId === undefined
            ? undefined
            : backend.inbox?.state.getSnapshot().items.find((each) => each.id === target.rowId)
        if (!entry || !opener) return void showProjectHere(target)
        opener(
          (entries) => entries.find((each) => each.id === entry.id),
          { after: peekInbox() },
          { here: true },
        )
      }),
    [backend, opener, peekInbox, showProjectHere],
  )
  return null
}

// Gives the app below it the backend's Inbox: its list, and the sheets that open beside
// it, which read the context of an entry's agent from the backend's conversations and
// messages. The list is a sidebar panel (`shell/WorkspaceSidebar.tsx`); on a phone the open row
// holds its sheet, taking the list whole.
export const InboxHost = ({
  active,
  children,
}: {
  // Whether the sidebar shows the Inbox's panel.
  readonly active: boolean
  readonly children: ReactNode
}): React.JSX.Element => {
  const { backend, commands, landing, ui, workspace } = useWorkspaceServices()
  const desktop = useDesktop()
  const { inbox } = landing
  // Whether an agent is at work in any project, for the empty Inbox to say.
  const working = useWorkspaceState((state) => anyAgentWorking(state.projects))
  // Whether the person looks at the page, for an update's entry in sight to count as seen.
  const looking = useUiState((state) => state.pageFocused && !modalOpen(state))
  // A phone's sidebar showing another panel than the Inbox, or hidden: its open row goes.
  const elsewhere = useUiState(
    (state) => !desktop && (!state.shell.sidebar || state.location.route.panel !== "inbox"),
  )
  // The panel the sidebar shows, or none, which a sheet beside a mark in it goes with.
  const panel = useUiState((state) =>
    state.shell.sidebar ? state.location.route.panel : undefined,
  )
  const { reveal, select, showInbox, peekInbox, showTerminals } = commands
  const phone = useMemo(() => (desktop ? undefined : { showList: showInbox }), [desktop, showInbox])
  // Only a backend that shows notices has a ping to take an entry held as the person leaves.
  const pings = backend.notices !== undefined
  const follow = useCallback(
    (board: ToastBoard) =>
      watchInboxToasts(inbox, ui, board, { pings, ding: dingOf(backend, ui).ring }),
    [inbox, ui, pings, backend],
  )
  // What an agent asked to show on a terminal the person isn't on, told as it waits to open.
  const followShows = useCallback(
    (board: ShowBoard) => watchShowToasts(workspace, ui, board),
    [workspace, ui],
  )
  // The person's moves, each told once it's done, with Undo and the way there.
  const followMoves = useCallback(
    (board: MoveBoard) => watchMoveToasts(ui, board, commands),
    [ui, commands],
  )
  // What Novadeck says of something done elsewhere, as what the person was on being removed.
  const followTold = useCallback((board: ToldBoard) => watchToldToasts(ui, board), [ui])
  // Agents that are no longer connected, each told once, with Reconnect and where to see it.
  const { openAgentSettings } = commands
  const followLost = useCallback(
    (board: LostBoard) =>
      watchLostToasts(backend.agents, ui, board, {
        reconnect: (agent) => backend.agents?.set(agent, true),
        open: openAgentSettings,
      }),
    [backend, ui, openAgentSettings],
  )
  // Brings the terminal an entry waits on into view, as its sidebar row does where the session
  // is on screen, else as a click on a notification about it does.
  const showTerminal = useCallback(
    (terminalId: string) => {
      if (
        currentState(workspace.getSnapshot()).roster.terminals.some(
          (each) => each.id === terminalId,
        )
      )
        select(terminalId)
      else reveal(terminalId)
      // Typing goes where the person is looking, not to the terminal they left.
      focusWhenReady(terminalId, focusTerminalInput)
    },
    [workspace, select, reveal],
  )
  // An entry about a project another window shows opens its sheet there.
  const { handOffEntry } = commands
  // A click on a toast goes to its terminal's tab and opens the entry beside it, unless the
  // person turned that off; a phone has no room beside a tab, and shows the Inbox.
  const besideTab = useUiState(toastBesideOn)
  const openAtTab = useCallback(
    (entry: InboxEntry, beside: BesideOpener, fallback: () => void) =>
      openBesideTab(
        entry,
        {
          handOffEntry,
          // Anywhere it is: a terminal moved to another session keeps its entries.
          open: (terminalId) =>
            workspace
              .getSnapshot()
              .projects.some((project) =>
                project.history.some((session) =>
                  session.state.roster.terminals.some((each) => each.id === terminalId),
                ),
              ),
          here: (terminalId) => ui.getSnapshot().location.route.terminal === terminalId,
          reveal,
          showTerminals,
          beside,
        },
        fallback,
      ),
    [handOffEntry, workspace, ui, reveal, showTerminals],
  )
  const routeAway = useCallback(
    (entry: InboxEntry) => handOffEntry({ id: entry.id, terminalId: entry.source.terminalId }),
    [handOffEntry],
  )
  // Going to an Inbox entry's terminal from the Inbox's list turns the sidebar to the terminals.
  const revealItem = useCallback(
    (terminalId: string) => reveal(terminalId, active ? "terminals" : undefined),
    [reveal, active],
  )
  return (
    <AgentContextProvider
      conversations={backend.conversations}
      messages={backend.messages}
      openLogs={backend.openLogs}
    >
      <InboxProvider
        inbox={inbox}
        reveal={revealItem}
        routeAway={routeAway}
        phone={phone}
        working={working}
        active={active}
        looking={looking}
      >
        {/* A plan's text, for its sheet and, on a phone, for the list's row that holds it. */}
        <PlanTextProvider workspace={workspace} companions={backend.companions}>
          {children}
          <NoticeClicks />
          <HandedPlaces />
          <InboxSheet active={active} panel={panel} elsewhere={elsewhere} />
        </PlanTextProvider>
        <InboxToasts
          banner={!desktop}
          follow={follow}
          followShows={followShows}
          followMoves={followMoves}
          followTold={followTold}
          followLost={followLost}
          showInbox={showInbox}
          peekInbox={peekInbox}
          showTerminal={showTerminal}
          openAtTab={besideTab && desktop ? openAtTab : undefined}
        />
      </InboxProvider>
    </AgentContextProvider>
  )
}

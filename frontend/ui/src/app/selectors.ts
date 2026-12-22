import { descendantsOf, leadChain } from "@novadeck/core/derivations"
import type { ProjectWindows } from "@novadeck/core/desktop/project-windows"
import { activeProject, activeSession } from "@novadeck/core/state"
import type {
  TerminalMetadata,
  Tile,
  ViewMode,
  WindowedView,
  Workspace,
  WorkspaceState,
  WorkspaceTarget,
} from "@novadeck/core/types"
import type { FoldedTeams } from "@novadeck/toolkit/team-fold"

import { sidebarVisible, type FocusPreview } from "../shell/shell-state"
import type { UiState } from "./ui-store"

// The active session's state; the workspace always has one once seeded.
export const currentState = (workspace: Workspace): WorkspaceState =>
  activeSession(workspace)!.state

// `${projectId}/${workspaceSessionId}`; presentation state is scoped to it.
export const currentContext = (workspace: Workspace): string =>
  `${workspace.activeProjectId}/${activeProject(workspace)!.activeSessionId}`

// What a person sees change on Back/Forward: the session, its view and its selection.
export const currentPresentation = (workspace: Workspace): string => {
  const { view, selected } = currentState(workspace)
  return `${currentContext(workspace)}/${view}/${selected}`
}

// Where commands for the active session are addressed.
export const currentTarget = (workspace: Workspace): WorkspaceTarget => ({
  projectId: workspace.activeProjectId,
  workspaceSessionId: activeProject(workspace)!.activeSessionId,
})

// Where Focus hands a terminal back to: the session's windowed view if enabled,
// otherwise the first enabled view that is not Focus.
export const windowedDestination = (
  windowedView: WindowedView,
  enabledViews: readonly ViewMode[],
): ViewMode | undefined =>
  enabledViews.includes(windowedView) ? windowedView : enabledViews.find((mode) => mode !== "focus")

export const sameTarget = (a: WorkspaceTarget, b: WorkspaceTarget): boolean =>
  a.projectId === b.projectId && a.workspaceSessionId === b.workspaceSessionId

// Equal when both hold the identical items in the same order.
export const sameItems = <T>(a: readonly T[], b: readonly T[]): boolean =>
  a.length === b.length && a.every((item, index) => Object.is(item, b[index]))

// Equal when both have the same keys holding identical values.
export const shallowEqual = <T>(a: T, b: T): boolean => {
  if (Object.is(a, b)) return true
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.is(a[key as keyof T], b[key as keyof T]))
  )
}

// The terminal Focus shows: the selection, a kept preview, or the first terminal.
export const activeTerminal = (
  terminals: readonly Tile[],
  selected: string,
  context: string,
  focusPreview: FocusPreview | null,
): Tile | undefined => {
  const displayed = selected || (focusPreview?.context === context ? focusPreview.id : "")
  return terminals.find((terminal) => terminal.id === displayed) ?? terminals[0]
}

// The terminal whose close waits on the person: only in the session it was asked in,
// and only while the terminal is still there.
export const closeQuestion = (
  ui: Pick<UiState, "closing">,
  workspace: Workspace,
): TerminalMetadata | undefined =>
  ui.closing?.context === currentContext(workspace)
    ? currentState(workspace).roster.terminals.find((terminal) => terminal.id === ui.closing!.id)
    : undefined

// The crash count the crash-loop dialog shows; 0 when it does not ask.
export const crashLoopQuestion = (ui: Pick<UiState, "crashLoop" | "crashLoopDismissed">): number =>
  ui.crashLoopDismissed ? 0 : ui.crashLoop

// Whether an alert dialog is on screen, which holds every shortcut back.
export const alertOpen = (ui: UiState, workspace: Workspace): boolean =>
  closeQuestion(ui, workspace) !== undefined || crashLoopQuestion(ui) > 0

// Whether a modal dialog covers the page, which a doorbell waits out: Search or Preferences
// (the route's), the close confirmation, the crash-loop question, or the terminal switcher
// opened by click (the held one, from Ctrl+Tab, takes no pointer and blocks nothing).
//
// The welcome dialog is the backend's own state, not the UI store's, and the name offer is a
// chip that blocks nothing, so neither counts. Nor can the project-removal confirmation (the
// switcher's local state) or the plan-close confirmation (the companion's): a toast there sits under the dialog, and its item stays in the Inbox.
export const modalOpen = (ui: UiState): boolean =>
  ui.location.route.dialog !== null ||
  ui.closing !== null ||
  crashLoopQuestion(ui) > 0 ||
  ui.recent.switcher?.mode === "click"

// Whether the sidebar shows the Inbox's panel.
export const inboxShown = (ui: UiState, desktop: () => boolean): boolean =>
  ui.location.route.panel === "inbox" && sidebarVisible(ui.shell, desktop())

// Whether the person is at the terminals: the page has their focus, and on a phone the sidebar,
// which takes the whole screen there, doesn't cover them.
export const atTerminals = (
  ui: Pick<UiState, "pageFocused" | "shell">,
  desktop: boolean,
): boolean => ui.pageFocused && (desktop || !sidebarVisible(ui.shell, desktop))

// Whether a toast may show now: the page has the person's focus, they want to hear what
// needs them, and the Inbox isn't what they look at. (The toasts also skip an item of the
// terminal they've come back to, see inbox-toasts.ts.) `desktop` is asked only when the
// sidebar matters.
export const mayToast = (ui: UiState, desktop: () => boolean): boolean =>
  ui.pageFocused && ui.preferences.notifyNeeds && !inboxShown(ui, desktop)

// Whether a toast for the item waits behind a modal dialog: it would show but for the dialog.
// The OS ping defers the same items, so that one never rings for what no toast waits for.
export const heldForToast = (ui: UiState, desktop: () => boolean): boolean =>
  modalOpen(ui) && mayToast(ui, desktop)

// The current session's folds, each lead with the tabs its fold hides (not the one the person is
// on, nor the leads above it, which show in place): what a drag keeps together.
export const foldsOf = (
  workspace: Workspace,
  foldedTeams: FoldedTeams,
): { readonly lead: string; readonly hidden: readonly string[] }[] => {
  const context = currentContext(workspace)
  const { selected } = currentState(workspace)
  const kept = new Set([selected, ...leadChain(workspace, selected)])
  return (foldedTeams[context] ?? []).map((lead) => ({
    lead,
    hidden: descendantsOf(workspace, lead).filter((id) => !kept.has(id)),
  }))
}

// Whether another window shows the project, in a desktop app that opens project windows.
export const shownElsewhere = (
  state: Pick<UiState, "windows">,
  windows: ProjectWindows | undefined,
  projectId: string,
): boolean => windows !== undefined && state.windows.elsewhere.includes(projectId)

// The views a phone's layout shows: Focus alone. Grid's windows and Canvas's map have no room on
// a phone's screen, and a phone's sidebar lists every terminal and how it's doing.
export const phoneViews: readonly ViewMode[] = ["focus"]

// The view the page shows of the one the person chose: Focus on a phone's layout (shell/desktop.ts),
// whatever the choice, which stays as it was (this device's own, runner-adapter's sessions/views.ts)
// for when the page has room again, as a window widens or a tablet turns back on its side.
export const shownView = (view: ViewMode, desktop: boolean): ViewMode => (desktop ? view : "focus")

// The views the person can switch between: those they turned on, or a phone's.
export const shownViews = (enabled: readonly ViewMode[], desktop: boolean): readonly ViewMode[] =>
  desktop ? enabled : phoneViews

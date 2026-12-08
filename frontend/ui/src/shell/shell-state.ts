import type { SidebarPanel, ViewMode } from "@novadeck/core/types"

// A step back for the open panel's toggle, kept with the panel it was taken to (`on`): a panel
// the app moves to by itself, as for a new session or on Back, has no step to go back.
export type SidebarStep = { readonly on: SidebarPanel; readonly to: SidebarPanel }

// Where the toggle of `open`, the panel showing, goes back to, if anywhere.
export const stepBack = (step: SidebarStep | null, open: SidebarPanel): SidebarPanel | null =>
  step?.on === open && step.to !== open ? step.to : null

export type KeyboardFocus = { readonly id: string; readonly view: ViewMode }
type CanvasKeyboardFocus = {
  readonly context: string
  readonly id: string
  readonly request: number
}
// How a view brings the selection into sight: as it is, framed alone, or, on Canvas, with
// the camera flown in to it as a header's double-click does, or framed with every window
// shown, as the 0 key does (the tour's last look at the team), or, for a guided look (the tour),
// moved only where the window isn't on screen at a size to read: out to every window first, then
// in to it.
export type NavigationMove = "center" | "fit" | "fly" | "fit-all" | "travel"
type ShellNavigation = { readonly count: number; readonly move: NavigationMove }
type ZenState = {
  readonly sidebar: boolean
  readonly collapsed: boolean
  readonly panel: SidebarPanel
}
export type FocusPreview = { readonly context: string; readonly id: string }

// Presentation state around the workspace: sidebar, Zen, navigation pulses and focus
// requests. Only `sidebarCollapsed` outlives a reload.
export type ShellState = {
  // A phone shows the sidebar's panel, its home there, in place of what it opened.
  readonly sidebar: boolean
  // The desktop sidebar is collapsed.
  readonly sidebarCollapsed: boolean
  // The step a click on the open panel's toggle goes back: to the panel the person was on
  // just before; with none, the click hides the sidebar. Set by switching panels, spent by
  // going back, and none once the sidebar opens or hides.
  readonly sidebarBack: SidebarStep | null
  // Zen hides the chrome and remembers the sidebar to restore on exit.
  readonly zen: ZenState | null
  // Canvas opens as it was left, with its camera on the selection, when it next mounts:
  // the person comes back to it from Focus by a window's own button.
  readonly revealCanvas: boolean
  // Each increment says the person reordered the Terminals list, which Canvas arranges
  // its windows by: it arranges them afresh.
  readonly reordered: number
  // The terminal whose input takes keyboard focus once it shows in this view.
  readonly keyboardFocus: KeyboardFocus | null
  readonly canvasKeyboardFocus: CanvasKeyboardFocus | null
  // Each increment asks the view to bring the selection into sight.
  readonly navigation: ShellNavigation
  // The terminal Focus keeps showing after the selection is cleared.
  readonly focusPreview: FocusPreview | null
  // A session created from the sidebar, which shows a phone's sidebar once it shows.
  readonly freshSession: string | null
  // Keys move around the workspace instead of reaching a terminal, from Shift+Esc until
  // the person goes back into one.
  readonly navigate: boolean
}

export const initialShell = (sidebarCollapsed: boolean): ShellState => ({
  sidebar: false,
  sidebarCollapsed,
  sidebarBack: null,
  zen: null,
  revealCanvas: false,
  reordered: 0,
  keyboardFocus: null,
  canvasKeyboardFocus: null,
  navigation: { count: 1, move: "center" },
  focusPreview: null,
  freshSession: null,
  navigate: false,
})

export const sidebarVisible = (shell: ShellState, desktop: boolean): boolean =>
  !shell.zen && (desktop ? !shell.sidebarCollapsed : shell.sidebar)

export const hideSidebar = (shell: ShellState): ShellState => ({
  ...shell,
  sidebarCollapsed: true,
  sidebar: false,
  sidebarBack: null,
})

// Leaves Zen and opens the sidebar on whichever panel the route names.
export const showPanel = (shell: ShellState): ShellState => ({
  ...shell,
  zen: null,
  sidebarCollapsed: false,
  sidebar: true,
})

export const enterZen = (shell: ShellState, panel: SidebarPanel): ShellState =>
  shell.zen
    ? shell
    : { ...shell, zen: { sidebar: shell.sidebar, collapsed: shell.sidebarCollapsed, panel } }

// Restores the sidebar Zen remembered; the caller restores its panel.
export const exitZen = (shell: ShellState): ShellState =>
  shell.zen
    ? { ...shell, sidebar: shell.zen.sidebar, sidebarCollapsed: shell.zen.collapsed, zen: null }
    : shell

// A navigation that flies, as the stage keeps it: the pulse it came with, and the session
// (`context`) and view on screen then. It is for that view alone: once the view or the session
// changes it is spent, and a view the session opens into later frames as it would.
export type Flight = {
  readonly count: number
  readonly context: string
  readonly view: ViewMode
  readonly spent: boolean
}

// The flight as a stage first sees it: one from before it mounted, as when the window
// crosses the desktop width, was never for it.
export const firstFlight = (
  navigation: ShellNavigation,
  context: string,
  view: ViewMode,
): Flight => ({
  count: navigation.count,
  context,
  view,
  spent: true,
})

// The flight after the stage renders with `navigation` on `context`'s `view`: a new pulse
// is for what is on screen now, and one already seen is spent once either changes.
export const flightAfter = (
  flight: Flight,
  navigation: ShellNavigation,
  context: string,
  view: ViewMode,
): Flight => {
  if (flight.count !== navigation.count)
    return { count: navigation.count, context, view, spent: false }
  if (!flight.spent && (flight.context !== context || flight.view !== view))
    return { ...flight, spent: true }
  return flight
}

// Whether the view on screen flies in to the selection.
export const flies = (
  flight: Flight,
  navigation: ShellNavigation,
  context: string,
  view: ViewMode,
): boolean =>
  navigation.move === "fly" &&
  flight.count === navigation.count &&
  !flight.spent &&
  flight.context === context &&
  flight.view === view

// The person reordered the Terminals list.
export const markReordered = (shell: ShellState): ShellState => ({
  ...shell,
  reordered: shell.reordered + 1,
})

export const bumpNavigation = (shell: ShellState, move: NavigationMove = "center"): ShellState => ({
  ...shell,
  navigation: { count: shell.navigation.count + 1, move },
})

// A new session, or Back/Forward to another view or selection, starts its
// presentation over: views recentre and Canvas does not reveal. A phone's sidebar, its home,
// shows for a session just created from it; otherwise it stays as it was at a new session
// (`keepSidebar`), as a session opened from it hides it itself, and gives way to what
// Back/Forward goes to.
export const resetPresentation = (
  shell: ShellState,
  workspaceSessionId: string,
  keepSidebar = false,
): ShellState => ({
  ...bumpNavigation(shell),
  revealCanvas: false,
  sidebar: shell.freshSession === workspaceSessionId || (keepSidebar && shell.sidebar),
  freshSession: null,
})

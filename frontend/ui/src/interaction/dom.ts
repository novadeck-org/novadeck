import type { SidebarPanel } from "@novadeck/core/types"

// DOM contracts for keyboard policy and focus restoration. Library-specific
// overlay markup stays here so interaction owners do not depend on it. `data-own-keys`
// marks a region that takes its own keys, as the demo's debug panel does: the
// workspace's shortcuts, Escape among them, leave keys there alone, and a click there
// keeps focus where it landed.
const editingOrOverlay =
  'input:not([type="radio"], [type="checkbox"], [type="button"], [type="submit"], [type="reset"]), textarea, select, [contenteditable]:not([contenteditable="false"]), .xterm, [role="textbox"], [role="searchbox"], [role="combobox"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="slider"], [role="spinbutton"], [role="tablist"], [data-scope="popover"][data-state="open"], [data-own-keys]'

// Where text is typed, outside the menus and dialogs that merely hold focus.
const textEntry =
  'input:not([type="radio"], [type="checkbox"], [type="button"], [type="submit"], [type="reset"], [type="range"]), textarea, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="searchbox"], [role="combobox"], [role="spinbutton"]'

// A modal dialog, which asks its question before anything behind it changes: the app's
// dialogs (Ark's) and confirmations. The terminal switcher is neither.
const modalDialog = '[data-scope="dialog"][data-part="content"], [role="alertdialog"]'

/**
 * Whether a modal dialog is open, wherever focus is: one just opened may not have taken it
 * yet, as a confirmation opened from a menu's button that still holds it.
 */
export const modalDialogOpen = (): boolean =>
  [...document.querySelectorAll(modalDialog)].some(
    (dialog) =>
      dialog.getAttribute("aria-hidden") !== "true" &&
      !dialog.hasAttribute("hidden") &&
      dialog.getAttribute("data-state") !== "closed",
  )

export const workspaceShortcutTarget = (target: EventTarget | null): boolean =>
  !(target instanceof Element && target.closest(editingOrOverlay))

const overlays = [
  '[role="dialog"]:not([aria-hidden="true"])',
  '[role="alertdialog"]:not([aria-hidden="true"])',
  '[role="menu"]:not([hidden])',
  '[role="listbox"][data-state="open"]',
  '[data-scope="popover"][data-state="open"]',
]

export const workspaceOverlayOpen = (): boolean =>
  Boolean(document.querySelector(overlays.join(", ")))

// Like `workspaceOverlayOpen`, but not a hover card (a taskbar peek), which opens on a
// pointer passing by and asks for nothing.
export const blockingOverlayOpen = (): boolean =>
  Boolean(document.querySelector(overlays.map((each) => `${each}:not(.peek)`).join(", ")))

const within = (target: EventTarget | null, selector: string): boolean =>
  target instanceof Element && Boolean(target.closest(selector))
const insideOpenZenDock = (target: EventTarget | null): boolean =>
  within(target, '[data-workspace-zen-dock][data-open="true"]')
// The footer's notices, a portable copy's install, Murmur's and the sandbox's, which close
// themselves on Escape.
const insideNotice = (target: EventTarget | null): boolean =>
  within(target, "[data-workspace-notice]")
const insideViewSwitch = (target: EventTarget | null): boolean =>
  within(target, "[data-workspace-view-switch]")
const insideNavigationControl = (target: EventTarget | null): boolean =>
  within(target, '[role="separator"], [role="radiogroup"]')
const insideCanvasNode = (target: EventTarget | null): boolean =>
  within(target, "[data-workspace-canvas-node], .react-flow__node")
const insideTerminalTab = (target: EventTarget | null): boolean =>
  within(target, "[data-terminal-tab-id]")
const insideTerminalRename = (target: EventTarget | null): boolean =>
  within(target, 'input[aria-label^="Rename "]')
const insideSwitcherClose = (target: EventTarget | null): boolean =>
  within(target, '[aria-label="Close terminal switcher"]')
// Where keys move around the workspace while navigating: a view itself, or a Canvas node.
export const navigateHome = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  target.matches("[data-workspace-viewport], [data-workspace-canvas-node], .react-flow__node")
// A region that takes its own keys and clicks (see `editingOrOverlay`).
export const insideOwnKeys = (target: EventTarget | null): boolean =>
  within(target, "[data-own-keys]")
// A terminal's companion pane and its taskbar close themselves on Escape.
const insideCompanion = (target: EventTarget | null): boolean =>
  within(target, "[data-workspace-companion]")
// A terminal's chat, which holds text the person selects and a box they type in.
const insideChat = (target: EventTarget | null): boolean => within(target, "[data-workspace-chat]")
// The box of the chat a terminal's window shows, from anywhere in that window, as its taskbar,
// where typing would reach it: not while the agent's own rows there take the keys, nor while a
// pane covers the terminal (see cover-keys.ts), which a key typed there would uncover.
export const chatBoxBeside = (target: EventTarget | null): HTMLElement | null => {
  const frame = target instanceof Element ? target.closest("[data-terminal]") : null
  const chat = frame?.querySelector("[data-workspace-chat]")
  if (!frame || !chat || chat.querySelector("[data-takes-keys]")) return null
  const split = frame.querySelector(".pane-split")
  if (split && getComputedStyle(split).getPropertyValue("--_pane-cover").trim() === "1") return null
  return chat.querySelector<HTMLElement>("[data-terminal-input]")
}
// Terminal surfaces mark the element that receives typed input.
const insideTerminalInput = (target: EventTarget | null): boolean =>
  within(target, "[data-terminal-input]")
// Where a key was pressed, as far as keyboard routing cares.
export type KeyTarget = {
  // Text fields, editors, and open menus or dialogs keep their own keys.
  readonly editing: boolean
  // A text field or editor, where a chord would interrupt typing.
  readonly textEntry: boolean
  // Inside a modal dialog, which keeps the workspace behind it as it is.
  readonly modal: boolean
  readonly terminalInput: boolean
  readonly rename: boolean
  readonly viewSwitch: boolean
  // The sidebar resizer and radio groups use arrows themselves.
  readonly navigationControl: boolean
  readonly canvasNode: boolean
  readonly terminalTab: boolean
  readonly switcherClose: boolean
  readonly zenDock: boolean
  readonly notice: boolean
  readonly companion: boolean
  readonly chat: boolean
}

export const classifyKeyTarget = (target: EventTarget | null): KeyTarget => ({
  editing: !workspaceShortcutTarget(target),
  textEntry: within(target, textEntry),
  modal: within(target, modalDialog),
  terminalInput: insideTerminalInput(target),
  rename: insideTerminalRename(target),
  viewSwitch: insideViewSwitch(target),
  navigationControl: insideNavigationControl(target),
  canvasNode: insideCanvasNode(target),
  terminalTab: insideTerminalTab(target),
  switcherClose: insideSwitcherClose(target),
  zenDock: insideOpenZenDock(target),
  notice: insideNotice(target),
  companion: insideCompanion(target),
  chat: insideChat(target),
})

export const terminalTabInteractionActive = (): boolean =>
  Boolean(document.querySelector(".terminal-tab.editing, .terminal-tab.dragging"))

export const sidebarToggle = (panel: SidebarPanel): HTMLElement | null =>
  document.getElementById(`${panel}-toggle`)
// As the sidebar hides, its panel's toggle takes the focus the sidebar held, or none held;
// focus elsewhere, as typing in a terminal that hid it by its key, stays where it is.
export const focusSidebarToggle = (panel: SidebarPanel): void => {
  const active = document.activeElement
  const sidebar = "#terminal-sidebar, .sidebar-tools, .sidebar-keyboard-resize"
  if (active && active !== document.body && !active.closest(sidebar)) return
  sidebarToggle(panel)?.focus()
}
export const focusTerminalTab = (id: string): void =>
  document
    .querySelector<HTMLElement>(`[data-terminal-tab-id="${CSS.escape(id)}"] .sidebar-item-select`)
    ?.focus({ preventScroll: true })
export const focusWorkspaceViewport = (): void =>
  document.querySelector<HTMLElement>("[data-workspace-viewport]")?.focus({ preventScroll: true })
// Whether an element can still hold focus: shown, and not inert.
const usable = (element: Element): boolean =>
  element.isConnected &&
  !element.closest("[inert]") &&
  !element.matches(":disabled") &&
  (typeof element.checkVisibility !== "function" || element.checkVisibility())

// Focus that waits a frame for a control to mount, taken only while focus is still where
// the control it replaces left it: on the page itself, on that control as it unmounts, or
// on one the change hides or disables, which can no longer hold it. A key pressed in
// between wins.
const focusStranded = (selector: string, leftFrom: string): void => {
  const active = document.activeElement
  if (active && active !== document.body && !active.matches(leftFrom) && usable(active)) return
  document.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true })
}
export const focusZenCreate = (): void =>
  focusStranded("[data-workspace-zen-create]", "[data-workspace-zen-enter]")
// The rail's toggle for a panel the Zen dock's bell just opened, when focus has nowhere else.
export const focusSidebarToggleStranded = (panel: SidebarPanel): void =>
  focusStranded(`#${panel}-toggle`, ".zen-inbox")
export const focusZenEnter = (): void => focusStranded("[data-workspace-zen-enter]", ".zen-exit")
// The Terminals panel's create button, once a new session leaves the Sessions panel behind.
export const focusTerminalsCreate = (): void =>
  focusStranded("[data-terminals-create]", "[data-sessions-create]")

// The first session a terminal can move to, or the pick's Cancel with none, once the Sessions
// panel shows for a pick from a terminal's menu. The panel slides in, so for a few frames it
// can't hold focus yet.
export const focusMovePick = (framesLeft = 12): void => {
  const panel = document.querySelector<HTMLElement>(".sessions-panel[data-moving]")
  const target =
    panel?.querySelector<HTMLElement>('[data-move-target="yes"] .sidebar-item-select') ??
    panel?.querySelector<HTMLElement>(".session-move-cancel")
  if (!target) return
  if (usable(target)) target.focus({ preventScroll: true })
  // It may not hold yet: the panel is still sliding in, or the menu that chose it still has
  // the focus on its way out.
  if (document.activeElement !== target && framesLeft > 0)
    requestAnimationFrame(() => focusMovePick(framesLeft - 1))
}

export const focusTerminalInput = (id: string): boolean => {
  const input = terminalElement(id)?.querySelector<HTMLElement>("[data-terminal-input]")
  input?.focus({ preventScroll: true })
  return Boolean(input) && document.activeElement === input
}

// Each shown tile's frame, once, leaving out tiles hidden while they animate away.
export const tileRects = (): { id: string; rect: DOMRect }[] => {
  const seen = new Set<string>()
  return [...(workspaceArea()?.querySelectorAll<HTMLElement>("[data-terminal]") ?? [])].flatMap(
    (element) => {
      const id = element.dataset.terminal
      if (!id || seen.has(id) || element.closest("[inert]")) return []
      seen.add(id)
      return [{ id, rect: element.getBoundingClientRect() }]
    },
  )
}

export const workspaceArea = (): HTMLElement | null =>
  document.querySelector<HTMLElement>("[data-workspace-area]")
export const terminalElement = (id: string): HTMLElement | null =>
  workspaceArea()?.querySelector<HTMLElement>(`[data-terminal="${CSS.escape(id)}"]`) ?? null
export const workspaceContent = (): HTMLElement | null =>
  workspaceArea()?.querySelector<HTMLElement>("[data-terminal], [data-workspace-empty]") ?? null
export const terminalSurface = (terminal: HTMLElement): HTMLElement | null =>
  terminal.querySelector<HTMLElement>("[data-terminal-content]")

/**
 * What a sheet beside a sidebar's row sits within: the whole workspace, the sidebar with it, so
 * the sheet starts over the sidebar's gutter, clear of a window's border beside it; from the
 * views' top down, as on macOS the panels run to the window's top, with the header over the
 * views alone.
 */
export const workspaceBox = ():
  | HTMLElement
  | { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  | null => {
  const panels = document.querySelector<HTMLElement>(".workspace-panels")
  const views = panels?.querySelector<HTMLElement>(".main-area")
  if (!panels || !views) return panels ?? null
  const box = panels.getBoundingClientRect()
  const top = Math.max(box.top, views.getBoundingClientRect().top)
  return { x: box.left, y: top, width: box.width, height: Math.max(0, box.bottom - top) }
}

// The class of a mark outside the Inbox that opens an entry's sheet beside it, as a terminal
// tab's `?`, `!` or done mark: a press on it is the mark's own, not one outside the sheet.
export const markClass = "inbox-mark"

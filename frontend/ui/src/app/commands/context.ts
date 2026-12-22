import type { Chat } from "@novadeck/chat/state"
import type { Murmur } from "@novadeck/core/addons/murmur"
import type { ProjectWindows } from "@novadeck/core/desktop/project-windows"
import type { Rect } from "@novadeck/core/layout/spatial"
import type { Backend } from "@novadeck/core/port"
import type { WorkspaceStore } from "@novadeck/core/store"
import type { SidebarPanel } from "@novadeck/core/types"
import type { ItemStore } from "@novadeck/items/store"

import type { CanvasHandle } from "../../layouts/canvas/types"
import type { Dictation } from "../../voice/dictation-control"
import type { WorkspaceNavigator } from "../routing"
import type { UiStore } from "../ui-store"

// Enough of an element, such as the button that opened the switcher, to give it
// focus back later.
export type FocusTarget = {
  readonly isConnected: boolean
  readonly focus: (options?: FocusOptions) => void
}

// Everything a command does outside the stores. app/controller/effects.ts supplies
// the DOM versions; tests pass their own.
export type CommandEffects = {
  // Runs `update` inside a view transition that follows the terminal, when motion allows.
  readonly transitionTerminal: (id: string, update: () => void) => void
  readonly cancelTransition: () => void
  readonly focusSidebarToggle: (panel: SidebarPanel) => void
  // Focuses the panel's toggle after Zen's dock, where the person pressed, is gone.
  readonly focusSidebarToggleStranded: (panel: SidebarPanel) => void
  readonly focusZenCreate: () => void
  readonly focusZenEnter: () => void
  readonly focusTerminalsCreate: () => void
  // Focuses the Sessions panel's first place to move a terminal to, once it shows for a pick.
  readonly focusMovePick: () => void
  readonly focusWorkspaceViewport: () => void
  readonly focusTerminalTab: (id: string) => void
  // Focuses the terminal's input now; false when it has none that can take focus.
  readonly focusTerminalInput: (id: string) => boolean
  // Where each terminal and window the current view shows is on screen.
  readonly tileRects: () => readonly { readonly id: string; readonly rect: Rect }[]
  // Focuses the element again if it is still on the page.
  readonly refocus: (element: FocusTarget) => void
  readonly afterFrame: (run: () => void) => void
  readonly afterMicrotask: (run: () => void) => void
  // Runs `run` after `ms` milliseconds; returns the cancel.
  readonly after: (ms: number, run: () => void) => () => void
  // Wide enough for the resizable sidebar instead of a phone's, which takes the screen.
  readonly desktop: () => boolean
  readonly now: () => number
  readonly newId: () => string
}

export type CommandContext = {
  readonly workspace: WorkspaceStore
  readonly ui: UiStore
  readonly navigation: WorkspaceNavigator
  readonly newTerminal: Backend["newTerminal"]
  // The other machines a new terminal can open on, where the backend lists any.
  readonly machines?: Backend["machines"] | undefined
  // What the chat keeps: drafts, replies, sends and the terminals answered in.
  readonly chat: Chat
  readonly pickDirectory?: Backend["pickDirectory"] | undefined
  readonly crashLoop?: Backend["crashLoop"] | undefined
  readonly resetTitle?: Backend["resetTitle"] | undefined
  // Moves a terminal to another session, where the backend can.
  readonly moveTerminal?: Backend["moveTerminal"] | undefined
  // The agents' conversations, where the backend reads them, which the chat sends to.
  readonly conversations?: Backend["conversations"] | undefined
  // Where the backend keeps closed terminals, which closing adds to and restoring takes from.
  readonly history?: Backend["history"] | undefined
  // The agents' worktrees, where the backend has them, which closing a terminal removes or leaves.
  readonly works?: Backend["works"] | undefined
  // Where the backend's companions come from.
  readonly companions?: Backend["companions"] | undefined
  // The item store, where the backend has companions.
  readonly itemStore?: ItemStore | undefined
  // Reads a project from the runner again, where the backend can, for a window that takes a
  // project on from another window.
  readonly syncProject?: Backend["syncProject"] | undefined
  // The desktop app's other windows, where it opens them (see `project-windows.ts`).
  readonly windows?: ProjectWindows | undefined
  readonly canvas: { readonly current: CanvasHandle | null }
  // Murmur, where the backend has it: the one-time offer is counted with it.
  readonly murmur?: Pick<Murmur, "noteOffered"> | undefined
  // Voice input, where the backend transcribes.
  readonly dictation?: Dictation | undefined
  // Whether the rail shows the panel now, where the app knows; left out, every panel is.
  readonly panelShown?: ((panel: SidebarPanel) => boolean) | undefined
  readonly effects: CommandEffects
}

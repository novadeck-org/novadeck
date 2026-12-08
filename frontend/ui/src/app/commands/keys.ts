import { nearestInDirection } from "@novadeck/core/layout/spatial"
import type { TerminalKey } from "@novadeck/core/port"
import { hasTile, isWindow, orderedTiles, tilesOf } from "@novadeck/core/roster"
import { viewModes } from "@novadeck/core/state"
import type { SidebarPanel, Tile } from "@novadeck/core/types"

import {
  arrowDirections,
  type Arrow,
  type CommandId,
  type KeyBinding,
  type KeyInput,
  type KeyPhase,
  type KeyState,
} from "../../interaction/keymap"
import { arrangeProjects } from "../../projects/project-arrangement"
import { sidebarVisible } from "../../shell/shell-state"
import { cycleRecent, moveRecent } from "../../terminals/recent"
import {
  activeTerminal,
  alertOpen,
  currentContext,
  currentState,
  currentTarget,
  windowedDestination,
  shownView,
  shownViews,
} from "../selectors"
import type { CommandContext } from "./context"
import type { WorkspaceCommands } from "./workspace"

type KeyCommand = {
  // False lets the key through unprevented and ends routing for this event.
  readonly available?: (input: KeyInput, args?: number) => boolean
  // "next" hands the key to the next matching binding; "through" ends routing and lets
  // the key on, unprevented, to wherever the command moved focus.
  readonly run: (input: KeyInput, args?: number) => "handled" | "next" | "through"
}

// A command that always handles its key.
const handled = (run: () => void) => (): "handled" => {
  run()
  return "handled"
}

// What each key binding does, over the same commands the pointer UI uses.
export const createKeyCommands = (
  commands: WorkspaceCommands,
  { workspace, ui, navigation, canvas, effects, dictation, panelShown }: CommandContext,
): Record<CommandId, KeyCommand> => {
  const state = () => currentState(workspace.getSnapshot())
  // The view on screen and the views to switch between: a phone's layout shows Focus alone.
  const shown = () => shownView(state().view, effects.desktop())
  const switchable = () => shownViews(ui.getSnapshot().preferences.enabledViews, effects.desktop())
  const panel = () => ui.getSnapshot().location.route.panel
  const pinnedProject = (index: number) =>
    arrangeProjects(workspace.getSnapshot().projects, ui.getSnapshot().projectArrangement).pinned[
      index
    ]
  const terminalsPanelVisible = (): boolean =>
    panel() === "terminals" && sidebarVisible(ui.getSnapshot().shell, effects.desktop())
  // Where Focus toggles to: Focus itself, or back to the windowed view.
  const focusToggle = () => {
    const next =
      shown() === "focus" ? windowedDestination(state().windowedView, switchable()) : "focus"
    return next && switchable().includes(next) ? next : undefined
  }
  // Delete and F2 act on the selection, or in Focus on the terminal it shows.
  const targeted = () => {
    const snapshot = workspace.getSnapshot()
    const { roster, selected } = currentState(snapshot)
    const terminal = tilesOf(roster).find((tile) => tile.id === selected)
    if (terminal || shown() !== "focus") return terminal
    const { focusPreview } = ui.getSnapshot().shell
    return activeTerminal(tilesOf(roster), selected, currentContext(snapshot), focusPreview)
  }
  // The tile an arrow moves to from the current one: in Grid and Canvas the nearest on
  // its side, if any; in Focus or along the sidebar's list, the next in sidebar order.
  // With `typing`, only terminals: windows take no typing.
  const arrowTarget = (arrow: Arrow, inList: boolean, typing = false): string | undefined => {
    const { roster } = state()
    const view = shown()
    const current = targeted()?.id
    const ordered = orderedTiles(roster).filter(
      (tile) => !typing || !isWindow(tile) || tile.id === current,
    )
    if (!ordered.length) return undefined
    const tiles =
      view !== "focus" && !inList
        ? effects.tileRects().filter((tile) => ordered.some(({ id }) => id === tile.id))
        : []
    const from = tiles.find((tile) => tile.id === current)
    if (!from) return inOrder(ordered, current, arrow === "up" || arrow === "left" ? -1 : 1)
    const others = tiles.filter((tile) => tile.id !== current)
    const id = nearestInDirection(from.rect, others, arrow)
    return ordered.some((tile) => tile.id === id) ? id : undefined
  }
  // Where dictation pastes: the selected terminal, never a window undocked from a companion.
  const dictationTarget = (): TerminalKey | undefined => {
    const snapshot = workspace.getSnapshot()
    const { roster, selected } = currentState(snapshot)
    const terminal = tilesOf(roster).find((tile) => tile.id === selected)
    return terminal && !isWindow(terminal)
      ? { ...currentTarget(snapshot), terminalId: terminal.id }
      : undefined
  }
  const stepView = (step: 1 | -1): "handled" => {
    const view = shown()
    const modes = viewModes.filter((mode) => switchable().includes(mode))
    const next = modes[(modes.indexOf(view) + step + modes.length) % modes.length]
    if (next && next !== view) commands.changeView(next)
    return "handled"
  }
  const recent = (direction: 1 | -1): KeyCommand => ({
    available: () => (commands.visibleSwitcher()?.ids ?? commands.recentIds()).length >= 2,
    run: (input) => {
      const next = cycleRecent(
        commands.visibleSwitcher(),
        {
          context: currentContext(workspace.getSnapshot()),
          ids: commands.recentIds(),
          selected: state().selected,
          fromInput: input.target.terminalInput,
        },
        direction,
      )
      if (next) commands.setSwitcher(next)
      return "handled"
    },
  })
  // A panel's key, where its toggle is on the rail; elsewhere the key goes on unprevented.
  const sidebar = (next: SidebarPanel): KeyCommand => ({
    available: () => panelShown?.(next) ?? true,
    run: handled(() => {
      commands.setSwitcher(null)
      commands.toggleSidebar(next)
    }),
  })

  return {
    "search.open": {
      run: handled(() => {
        commands.setSwitcher(null)
        navigation.go({ dialog: "search" })
      }),
    },
    "preferences.open": {
      run: handled(() => {
        commands.setSwitcher(null)
        navigation.go({ dialog: "preferences", section: null })
      }),
    },
    "session.new": {
      run: handled(() => {
        commands.setSwitcher(null)
        commands.startFresh()
      }),
    },
    "sidebar.terminals": sidebar("terminals"),
    "sidebar.sessions": sidebar("sessions"),
    "sidebar.inbox": sidebar("inbox"),
    "sidebar.worktrees": sidebar("worktrees"),
    "sidebar.files": sidebar("files"),
    "sidebar.history": sidebar("history"),
    "recent.next": recent(1),
    "recent.previous": recent(-1),
    "view.toggleFocus": {
      available: () => Boolean(focusToggle()),
      run: (input, keepTyping) => {
        const next = focusToggle()!
        const { selected } = state()
        if (keepTyping && input.target.terminalInput && selected)
          commands.setKeyboardFocus({ id: selected, view: next })
        commands.changeView(next)
        return "handled"
      },
    },
    "terminal.new": { run: handled(() => void commands.add({ fromKeyboard: true })) },
    // Focus moves during keydown, so the character the key types follows it into the input.
    "terminal.type": {
      available: () => Boolean(state().selected),
      run: () => (effects.focusTerminalInput(state().selected) ? "through" : "next"),
    },
    "zen.toggle": {
      // A phone has no Zen, so the keys go on to the terminal.
      available: () => effects.desktop() || Boolean(ui.getSnapshot().shell.zen),
      run: handled(() => {
        if (ui.getSnapshot().shell.zen) commands.exitZen()
        else commands.enterZen()
      }),
    },
    "terminal.rename": {
      available: () => Boolean(targeted()),
      run: handled(() =>
        commands.startRename(targeted()!, terminalsPanelVisible() ? "sidebar" : "header"),
      ),
    },
    "terminal.close": {
      available: () => Boolean(targeted()),
      run: handled(() => commands.close(targeted()!.id)),
    },
    "move.cancel": { run: handled(() => commands.cancelPick()) },
    "canvas.returnToOrigin": {
      run: (input) =>
        !input.repeat && shown() === "canvas" && canvas.current?.returnToOrigin()
          ? "handled"
          : "next",
    },
    // Keyboard focus leaves the terminal for the view, which keys then move around.
    "navigate.enter": {
      // With no terminals there is no view to move around.
      available: () => tilesOf(state().roster).length > 0,
      run: handled(() => {
        commands.setSwitcher(null)
        commands.setNavigate(true)
        effects.focusWorkspaceViewport()
      }),
    },
    // Back into the selected terminal, or the one Focus shows.
    // A window takes no typing, so Enter and Escape leave navigating only from a terminal.
    "navigate.exit": {
      available: () => {
        const tile = targeted()
        return ui.getSnapshot().shell.navigate && (!tile || !isWindow(tile))
      },
      run: handled(() => {
        commands.setNavigate(false)
        const terminal = targeted()
        if (!terminal) return
        commands.setKeyboardFocus({ id: terminal.id, view: shown() })
        if (state().selected !== terminal.id) commands.select(terminal.id)
      }),
    },
    "switcher.close": { run: handled(() => commands.closeSwitcher()) },
    "switcher.choose": {
      available: (input) => !input.target.switcherClose,
      run: handled(() => {
        const switcher = commands.visibleSwitcher()
        const id = switcher?.ids[switcher.index]
        // A row whose terminal is gone takes nothing, as the held switcher's commit doesn't:
        // the switcher stays for another (`watchSwitcher` lets go of such a row as it closes).
        if (id !== undefined && !hasTile(state().roster, id)) return
        commands.setSwitcher(null)
        if (!id) return
        commands.setKeyboardFocus({ id, view: shown() })
        commands.select(id)
      }),
    },
    "switcher.move": {
      run: (_input, args) => {
        const switcher = commands.visibleSwitcher()
        if (switcher) commands.setSwitcher(moveRecent(switcher, direction(args)))
        return "handled"
      },
    },
    // Grid and Canvas move to the nearest tile on the arrow's side and stop at the edge;
    // Focus and the sidebar's list step through sidebar order, wrapping at either end.
    "terminal.step": {
      run: (input, args) => {
        const arrow = arrowDirections[args ?? 0]!
        const inList = input.target.terminalTab
        const sideways = arrow === "left" || arrow === "right"
        // The view switch keeps Left and Right for its views; the sidebar's list runs up
        // and down only.
        if (input.target.viewSwitch && sideways) return stepView(arrow === "left" ? -1 : 1)
        if (inList && sideways) return "next"
        const id = arrowTarget(arrow, inList)
        if (!id) return "handled"
        if (shown() === "canvas" && input.target.canvasNode) commands.requestCanvasFocus(id)
        commands.select(id)
        if ((input.target.viewSwitch || input.target.terminalTab) && terminalsPanelVisible())
          effects.focusTerminalTab(id)
        return "handled"
      },
    },
    // As an arrow on the stage, then typing goes on in the terminal it reached.
    "terminal.jump": {
      run: (_input, args) => {
        const id = arrowTarget(arrowDirections[args ?? 0]!, false, true)
        if (!id || id === targeted()?.id) return "handled"
        commands.setKeyboardFocus({ id, view: shown() })
        commands.select(id)
        return "handled"
      },
    },
    // The Nth pinned project, in the person's order. With no such pin the key goes on to the
    // terminal; with one, the key is ours even when it is already the current project.
    "project.pinned": {
      available: (_input, args) => Boolean(pinnedProject(args ?? 0)),
      run: (_input, args) => {
        const next = pinnedProject(args ?? 0)
        if (!next) return "through"
        if (next.id === workspace.getSnapshot().activeProjectId) return "handled"
        commands.setSwitcher(null)
        commands.switchProject(next)
        return "handled"
      },
    },
    // A phone has no other view to step to, so the keys go on to the terminal.
    "view.step": {
      available: () => effects.desktop(),
      run: (_input, args) => stepView(direction(args)),
    },
    "recent.commitHeld": {
      run: handled(() => {
        const switcher = commands.visibleSwitcher()
        commands.setSwitcher(null)
        const id = switcher?.ids[switcher.index]
        if (!switcher || !id || !hasTile(state().roster, id)) return
        if (switcher.fromInput) commands.setKeyboardFocus({ id, view: shown() })
        commands.select(id)
      }),
    },
    "recent.cancelHeld": { run: handled(() => commands.setSwitcher(null)) },
    // Handled even before voice input is installed: reaching for it offers to install it.
    // Where the person turned voice input off or said no thanks, or the backend has no voice
    // input or has not yet said, the key goes on to the terminal unprevented; a terminal sends
    // nothing for Ctrl+Shift+M, so that does no harm.
    "voice.press": {
      available: () => dictation?.claims() ?? false,
      run: (input) => {
        dictation?.press(dictationTarget(), input.code)
        return "handled"
      },
    },
    // Releases and blur only add to what other layers do on them, so routing goes on.
    "voice.release": {
      run: (input) => {
        dictation?.release(input.code)
        return "next"
      },
    },
    "voice.blur": {
      run: () => {
        dictation?.blur()
        return "next"
      },
    },
    "voice.cancel": { run: handled(() => dictation?.cancel()) },
  }
}

const direction = (args: number | undefined): 1 | -1 => (args !== undefined && args < 0 ? -1 : 1)

// The tile `step` places from `current` in sidebar order, wrapping; with none current,
// the first going forward or the last going back.
const inOrder = (ordered: readonly Tile[], current: string | undefined, step: 1 | -1): string => {
  const index = ordered.findIndex((tile) => tile.id === current)
  const next =
    index < 0
      ? step > 0
        ? 0
        : ordered.length - 1
      : (index + step + ordered.length) % ordered.length
  return ordered[next]!.id
}

// What routing needs to know about the stores right now.
export const keyState = (
  { ui, workspace, dictation }: Pick<CommandContext, "ui" | "workspace" | "dictation">,
  commands: Pick<WorkspaceCommands, "visibleSwitcher">,
): KeyState => {
  const alert = alertOpen(ui.getSnapshot(), workspace.getSnapshot())
  return {
    dialog: ui.getSnapshot().location.route.dialog !== null || alert,
    alert,
    switcher: commands.visibleSwitcher()?.mode ?? null,
    held: ui.getSnapshot().recent.switcher?.mode === "held",
    navigate: ui.getSnapshot().shell.navigate,
    dictating: dictation?.active() ?? false,
    moving: ui.getSnapshot().moving !== null,
  }
}

// Runs routed bindings in order until one handles the key. An unavailable command, or
// one that moved focus for the key, ends routing and lets the key through; a repeat of a
// `swallow` binding is handled without running. Keyup and blur are never reported as handled.
export const runKey = (
  keys: Record<CommandId, KeyCommand>,
  candidates: readonly KeyBinding[],
  phase: KeyPhase,
  input: KeyInput,
): "handled" | "passed" => {
  const keydown = phase === "capture" || phase === "bubble"
  for (const binding of candidates) {
    const command = keys[binding.command]
    if (command.available && !command.available(input, binding.args)) return "passed"
    if (keydown && input.repeat && binding.repeat === "swallow") return "handled"
    const result = command.run(input, binding.args)
    if (result === "next") continue
    if (result === "through") return "passed"
    return keydown ? "handled" : "passed"
  }
  return "passed"
}

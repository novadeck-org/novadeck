import "./mounted-terminal.css"
import type {
  MountTerminal,
  TerminalKey,
  TerminalLock as Lock,
  TerminalMount,
  ViewState,
} from "@novadeck/core/port"
import { programWord } from "@novadeck/core/terminals/agent-look"
import { endingText, terminalEnding, terminalPhase } from "@novadeck/core/terminals/ending"
import type { TerminalMetadata, ViewMode } from "@novadeck/core/types"
import { useFileDrop } from "@novadeck/toolkit/file-drops"
import { useShown } from "@novadeck/toolkit/shown"
import {
  TerminalControlStrip,
  TerminalDrop,
  terminalDropNotice,
  TerminalEndingBar,
  TerminalLock,
  TerminalNotice,
} from "@novadeck/toolkit/TerminalStatus"
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react"

import { useInSight, usePageVisible } from "../layouts/useSeen"

// Why typing is paused. A failed paste says why, and a copy that it copied, in the same notice.
const lockNotices: Record<Lock, string> = {
  starting: "Starting shell…",
  // A shell already running, whose screen is on its way.
  loading: "Loading output…",
  reconnecting: "Reconnecting…",
  offline: "Runner offline",
}
// A lock this short, such as while a screen arrives, stays out of sight: the dimming
// and the label fade in only after a moment.

// How far a press may move and still be a click, in CSS pixels, and how long a click waits for a
// second one, which selects a word instead.
const dragPx = 4
const doubleClickMs = 300

// What the terminal shows until its mount exists: it takes input and has nothing to say.
const opening: ViewState = { live: false, resuming: false, waits: false, lock: null, notice: null }
const ignore = (): (() => void) => () => {}

// The agent a sleeping or waking terminal resumes, by its program's word (Nova's is `nova`).
const agentOf = (terminal: TerminalMetadata): string | undefined => {
  const agent =
    terminal.state === "sleeping"
      ? terminal.agent === "newer"
        ? undefined
        : terminal.agent
      : terminal.restoredProcess
  return agent && programWord(agent, terminal.nova)
}

// What stands where the agent will draw: while it sleeps a bare `z`, nothing of its last screen
// (replaying that would write into the emulator the resuming agent draws in); while it wakes,
// the words and a blinking cursor, in place of "Starting shell…". The terminal stays locked and
// its keys are dropped either way.
// The words are hidden from assistive technology: 170 sleepers would be 170 live regions.
// The tab and the window say it in words.
const SleepingScreen = ({
  phase,
  agent,
  legible,
}: {
  readonly phase: "sleeping" | "waking"
  readonly agent: string | undefined
  readonly legible: boolean
}): React.JSX.Element => {
  return (
    <div aria-hidden className="wake-screen" data-phase={phase} data-legible={legible}>
      {phase === "sleeping" ? (
        <span className="wake-z">z</span>
      ) : (
        <span>
          {`waking ${agent ?? "agent"}… `}
          <span className="wake-cursor">█</span>
        </span>
      )}
    </div>
  )
}

// One terminal drawn by a backend's mount, with what lies over it. The backend draws the
// terminal into an element this keeps for the terminal's life, and tells its state; this
// draws the window around it and the lock, the notice of a failed paste or a copy and the ending bar
// from that state. The element moves into the slot of whichever content renders it, so the
// terminal keeps its emulator, its output and its focus.
export const MountedTerminal = ({
  mountTerminal,
  terminalKey,
  terminal,
  view,
  focusInput,
  onInputFocused,
  onScreen,
  selected = true,
  covered = false,
  attended,
  legible = true,
  renderWindow,
}: {
  readonly mountTerminal: MountTerminal
  // Stable for the terminal's lifetime, so it is safe in effect dependencies.
  readonly terminalKey: TerminalKey
  readonly terminal: TerminalMetadata
  readonly view: ViewMode
  // True while keyboard navigation asks the terminal to focus its input.
  readonly focusInput: boolean
  // Stable across renders; called once the focus landed.
  readonly onInputFocused: () => void
  // Whether the window is where the person can see it.
  readonly onScreen: boolean
  // Whether it is the selected terminal; the others may draw their output in batches.
  readonly selected?: boolean
  // True while something stands over the terminal, as its chat does: it can't be seen.
  readonly covered?: boolean
  // Whether the person is at the terminals (`atTerminals`) with nothing but its chat over this one;
  // may stay false for one they don't use.
  readonly attended: boolean
  // False in Canvas while zoomed out too far to read a node.
  readonly legible?: boolean
  readonly renderWindow: (content: ReactNode) => ReactNode
}): React.JSX.Element => {
  const [element] = useState(() => {
    const created = document.createElement("div")
    created.setAttribute("class", "terminal-screen flex min-h-0 flex-1 flex-col")
    return created
  })
  const [mount, setMount] = useState<TerminalMount | null>(null)
  const name = terminal.name
  const status = terminal.state
  // Whether the person is looking at it: in Focus, the one displayed (a parked one is not),
  // in Grid and Canvas, a tile a quarter of which is in sight and legible. Minimized or
  // hidden does not count; unfocused but visible does, and so does a terminal whose chat
  // stands over it only where it sleeps, as its wake never asked for more. A sleeping agent
  // wakes once it is seen. The runner is told of every one seen (it moves nothing the person
  // is looking at), so each terminal in Grid and Canvas has one observer, which tells only as
  // the tile crosses a quarter in sight: a pan or zoom re-renders just the tiles that cross.
  const asleep = terminal.state === "sleeping"
  const shown = useShown()
  const pageVisible = usePageVisible()
  const inSight = useInSight(element, view !== "focus")
  const seen =
    pageVisible &&
    onScreen &&
    (view === "focus" ? shown : inSight && legible) &&
    (asleep || !covered)
  // Whether it is the one they use here, which brings its keyboard from another window or device
  // with no click: the one Focus displays, or Grid and Canvas have selected, with its screen
  // showing. Not behind its chat, whose prompts need no keyboard: taking it would only fit the
  // terminal to this window under the person who watches it elsewhere.
  const used = attended && onScreen && shown && !covered && (view === "focus" || selected)
  const props = useMemo(
    () => ({
      name,
      status,
      view,
      onScreen,
      selected,
      visible: shown && !covered,
      ...(seen ? { seen } : {}),
      ...(used ? { used } : {}),
    }),
    [name, status, view, onScreen, selected, shown, covered, seen, used],
  )
  const latest = useRef(props)
  const ending = terminalEnding(terminal)
  const { lock, notice, control } = useSyncExternalStore(
    mount?.state.subscribe ?? ignore,
    () => mount?.state.getSnapshot() ?? opening,
  )
  const locked = lock !== null
  // Its agent has no screen to draw yet: a bare one stands in, the lock's notice does not.
  const phase = terminalPhase(terminal)
  const ended = ending !== null
  const root = useRef<HTMLDivElement | null>(null)
  const held = useRef(false)

  // Room for the ending bar keeps the output clear of it, as far above it as the content's
  // own padding.
  useLayoutEffect(() => {
    element.classList.toggle("mb-7", ended)
  }, [element, ended])

  // Mounted before paint and let go while the element is still in the page, so the focus it
  // holds carries to the mount that shows this terminal next. Props follow in effects.
  useLayoutEffect(() => {
    latest.current = props
  })
  useLayoutEffect(() => {
    const created = mountTerminal(element, terminalKey, latest.current)
    setMount(created)
    return () => created.dispose()
  }, [mountTerminal, element, terminalKey])

  useEffect(() => mount?.update(props), [mount, props])

  // The request stands until the focus lands: a terminal that cannot take it answers false,
  // and the UI keeps asking each time the mount, the request or its callback changes. The
  // props above are applied first, so a terminal back on screen has its screen by now.
  useEffect(() => {
    if (!focusInput || !mount) return
    if (mount.focus()) onInputFocused()
  }, [mount, focusInput, onInputFocused])

  // A click on a screen another window or device controls takes its keyboard too, as for the person
  // back at a window that kept its focus. Not a drag or a double click, which select text to copy:
  // taking it fits the screen to this window, moving the text under the pointer.
  useEffect(() => {
    if (!mount || !control) return
    let from: { readonly x: number; readonly y: number } | undefined
    let taking: ReturnType<typeof setTimeout> | undefined
    const press = (event: PointerEvent): void => {
      clearTimeout(taking)
      from = { x: event.clientX, y: event.clientY }
    }
    const click = (event: MouseEvent): void => {
      clearTimeout(taking)
      if (event.detail > 1) return
      if (from && Math.hypot(event.clientX - from.x, event.clientY - from.y) > dragPx) return
      taking = setTimeout(() => mount.take?.({ ifIdle: true }), doubleClickMs)
    }
    element.addEventListener("pointerdown", press, { capture: true, passive: true })
    element.addEventListener("click", click, { capture: true, passive: true })
    return () => {
      clearTimeout(taking)
      element.removeEventListener("pointerdown", press, { capture: true })
      element.removeEventListener("click", click, { capture: true })
    }
  }, [mount, control, element])

  const onWheel = useCallback((event: WheelEvent): void => {
    // Intercept before XYFlow's native listener, but let zoom gestures reach it.
    if (!event.ctrlKey && !event.metaKey) event.stopPropagation()
  }, [])
  // Files dragged over the terminal: how many, while it would take them. A drop pastes their
  // paths as a paste of them does, in every view alike. Its zone is the body its window holds it
  // in (`.terminal-host`), not the companion pane beside or over it: Canvas lets an unselected
  // window's content take no pointer, so a press selects it, and its drags reach that body. Not
  // while its chat covers it, whose own box takes them.
  const [dropping, setDropping] = useState<number | null>(null)
  const dropZone = useFileDrop({
    accepts: () => !covered && (mount?.takesFiles?.() ?? false),
    over: setDropping,
    drop: (data) => mount?.dropFiles?.(data),
  })
  const onRoot = useCallback(
    (content: HTMLDivElement | null): void => {
      root.current?.removeEventListener("wheel", onWheel)
      root.current = content
      content?.addEventListener("wheel", onWheel, { passive: true })
      dropZone(content?.closest(".terminal-host") ?? content)
    },
    [onWheel, dropZone],
  )
  // Where the content remounts, the element moves into the new slot, and takes the focus it
  // held in the old.
  const onSlot = useCallback(
    (slot: HTMLDivElement | null): void => {
      if (!slot) {
        held.current = element.contains(document.activeElement)
        return
      }
      if (element.parentElement !== slot) slot.replaceChildren(element)
      if (held.current) mount?.focus()
      held.current = false
    },
    [element, mount],
  )

  return (
    <>
      {renderWindow(
        <div
          ref={onRoot}
          data-terminal-content
          className="terminal-content terminal-mounted nodrag nopan relative flex min-h-0 flex-1 flex-col"
          data-locked={locked || undefined}
        >
          {control && (
            <TerminalControlStrip
              busy={control === "busy"}
              onTake={() => {
                mount?.take?.()
                // Typing goes on in the terminal the keyboard was just taken for.
                mount?.focus()
              }}
            />
          )}
          <div ref={onSlot} className="flex min-h-0 flex-1 flex-col" />
          <TerminalEndingBar
            ending={ending}
            paused={locked}
            onRestart={() => {
              mount?.restart()
              // The button leaves with the bar; typing goes on in the fresh shell.
              mount?.focus()
            }}
          />
          {notice && (
            <div
              aria-hidden
              data-paste-notice
              className="terminal-paste pointer-events-none absolute inset-x-0 top-3 flex justify-center px-3"
            >
              <TerminalNotice notice={notice} />
            </div>
          )}
          {phase === "sleeping" || phase === "waking" ? (
            <SleepingScreen phase={phase} agent={agentOf(terminal)} legible={legible} />
          ) : (
            lock && <TerminalLock notice={lockNotices[lock]} />
          )}
          {dropping !== null && <TerminalDrop notice={terminalDropNotice(dropping)} />}
        </div>,
      )}
      {/* Announced from outside the window: the bar is inert while hidden, the content
          remounts when the program's body changes, as when an agent's shell ends, and
          a region that appears with its text already in place is not announced. Empty
          while no ending shows, so a repeat of the same ending is announced again. */}
      <span aria-live="polite" aria-atomic className="sr-only">
        {ending ? endingText(ending) : ""}
      </span>
      {/* A failed paste, a copy or a takeover, announced the same way. */}
      <span aria-live="polite" aria-atomic className="sr-only">
        {notice ?? ""}
      </span>
    </>
  )
}

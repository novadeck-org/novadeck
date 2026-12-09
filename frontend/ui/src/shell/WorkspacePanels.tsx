import { Allotment, LayoutPriority, type AllotmentHandle } from "allotment"
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"

import { classifyKeyTarget } from "../interaction/dom"
import { useDesktop } from "./desktop"

const storageKey = "novadeck.sidebar-width"
const defaultWidth = 228
const minWidth = 180
const maxWidth = 400

const readWidth = (): number => {
  try {
    const stored = Number(localStorage.getItem(storageKey))
    return Number.isFinite(stored) && stored >= minWidth && stored <= maxWidth
      ? stored
      : defaultWidth
  } catch {
    return defaultWidth
  }
}

// How long what a phone's panel opened takes to slide in over it, and out again.
const slideMs = 280
// --ease-interface (theme/base.css).
const slideEasing = "cubic-bezier(0.2, 0, 0, 1)"
const canSlide = (): boolean =>
  typeof Element.prototype.animate === "function" &&
  typeof matchMedia === "function" &&
  !matchMedia("(prefers-reduced-motion: reduce)").matches
// How far across an element is moved now, in pixels: where a slide turned back starts from.
const shiftOf = (element: HTMLElement): number => {
  const { transform } = getComputedStyle(element)
  return transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m41
}

// A phone's screen holds one thing at a time below the header, beside the rail: the sidebar's
// panel, the app's home there, or what was opened from it, the stage, which slides in from the
// right over the panel and out again as the panel comes back. A finger from the stage's left
// edge drags it back off, as a phone's own back swipe does: let go past a third of the way, or
// flicked, the panel comes back; else the stage slides back in place. The stage stays laid out
// while out of sight, so terminals keep their size; the panel under it is out of reach.
const PhonePanels = ({
  sidebar,
  shown,
  onHide,
  onShow,
  children,
}: {
  sidebar: ReactNode
  // Whether the sidebar's panel shows, the stage out of the way.
  shown: boolean
  onHide: () => void
  onShow: () => void
  children: ReactNode
}): React.JSX.Element => {
  const stage = useRef<HTMLDivElement>(null)
  const sliding = useRef<Animation | null>(null)
  // A slide that has ended, holding its last frame until the render after it.
  const settled = useRef<Animation | null>(null)
  const was = useRef(shown)
  // The stage on its way in over the panel, out off it, or held by a finger, while both are
  // on screen.
  const [moving, setMoving] = useState<"in" | "out" | "drag" | null>(null)
  // The finger dragging the stage: where it went down, and how far and fast it has moved.
  const drag = useRef<{
    id: number
    start: number
    shift: number
    at: number
    speed: number
  } | null>(null)
  const hasSidebar = Boolean(sidebar)
  // Whether the stage has been drawn: the layout's first turn, as a desktop window narrows to a
  // phone's, swaps without a slide.
  const drawn = useRef(false)
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      drawn.current = true
    })
    return () => cancelAnimationFrame(frame)
  }, [])
  useLayoutEffect(() => {
    if (was.current === shown) return
    was.current = shown
    // A finger cut short as the panel came or went from elsewhere: its edge is gone.
    drag.current = null
    const element = stage.current
    if (!element || !hasSidebar || !canSlide() || !drawn.current) {
      sliding.current?.cancel()
      if (element) element.style.transform = ""
      setMoving(null)
      return
    }
    // Turned back mid-way, or let go by a finger, it goes from where it is.
    const from =
      sliding.current || element.style.transform
        ? shiftOf(element)
        : shown
          ? 0
          : element.offsetWidth
    sliding.current?.cancel()
    element.style.transform = ""
    const to = shown ? element.offsetWidth : 0
    setMoving(shown ? "out" : "in")
    // It holds its last frame until the render that settles it: let go before, the stage
    // would show a frame back in its place.
    const animation = element.animate(
      [{ transform: `translateX(${from}px)` }, { transform: `translateX(${to}px)` }],
      { duration: slideMs, easing: slideEasing, fill: "forwards" },
    )
    sliding.current = animation
    animation.finished.then(
      () => {
        if (sliding.current !== animation) return
        sliding.current = null
        settled.current = animation
        setMoving(null)
      },
      () => {},
    )
  }, [shown, hasSidebar])
  // The settled slide lets go of the stage once it is out of sight, or in its place.
  useLayoutEffect(() => {
    if (moving !== null) return
    settled.current?.cancel()
    settled.current = null
  }, [moving])
  useEffect(() => () => sliding.current?.cancel(), [])
  // A finger let go short of going back: the stage slides back in place.
  const settleBack = (element: HTMLElement): void => {
    const from = shiftOf(element)
    element.style.transform = ""
    if (!canSlide()) {
      setMoving(null)
      return
    }
    const animation = element.animate(
      [{ transform: `translateX(${from}px)` }, { transform: "translateX(0px)" }],
      { duration: slideMs, easing: slideEasing, fill: "forwards" },
    )
    sliding.current = animation
    animation.finished.then(
      () => {
        if (sliding.current !== animation) return
        sliding.current = null
        settled.current = animation
        setMoving(null)
      },
      () => {},
    )
  }
  const letGo = (event: React.PointerEvent<HTMLElement>, cancelled: boolean): void => {
    const held = drag.current
    const element = stage.current
    if (!held || held.id !== event.pointerId || !element) return
    drag.current = null
    // A flick: still moving right at half a pixel a millisecond as it lets go, some way across.
    // A finger that held still before letting go flicked nothing.
    const still = event.timeStamp - held.at > 80
    const flicked = !still && held.speed > 0.5 && held.shift > 24
    // A tap moved nothing.
    if (held.shift === 0 && moving !== "drag") return
    const back = !cancelled && (held.shift > element.offsetWidth / 3 || flicked)
    if (back) onShow()
    else settleBack(element)
  }
  const stageAway = shown && moving !== "out"
  return (
    <div className="workspace-panels phone-panels relative flex min-h-0 min-w-0 flex-1 overflow-clip">
      {sidebar && (
        <div
          className="phone-sidebar flex min-h-0 min-w-0 flex-1"
          hidden={!shown && moving === null}
          aria-hidden={!shown || undefined}
          inert={!shown}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || event.defaultPrevented) return
            // A field's Esc is its own, as a search's clearing.
            if (classifyKeyTarget(event.target).textEntry) return
            event.preventDefault()
            onHide()
          }}
        >
          {sidebar}
        </div>
      )}
      <div
        ref={stage}
        className={`phone-stage absolute inset-0 flex min-h-0 min-w-0 ${stageAway ? "invisible" : ""}`}
        data-moving={moving ?? undefined}
        aria-hidden={shown || undefined}
        inert={shown}
      >
        {children}
        {hasSidebar && !shown && (
          <div
            className="phone-stage-edge"
            aria-hidden
            onPointerDown={(event) => {
              const element = stage.current
              if (event.pointerType === "mouse" || drag.current || !element) return
              try {
                event.currentTarget.setPointerCapture(event.pointerId)
              } catch {
                // A pointer the browser no longer tracks: the drag goes on without capture.
              }
              // Caught mid-slide, it stays where it is, under the finger.
              const from = shiftOf(element)
              sliding.current?.cancel()
              sliding.current = null
              if (from > 0) element.style.transform = `translateX(${from}px)`
              drag.current = {
                id: event.pointerId,
                start: event.clientX - from,
                shift: from,
                at: event.timeStamp,
                speed: 0,
              }
              if (from > 0) setMoving("drag")
            }}
            onPointerMove={(event) => {
              const held = drag.current
              const element = stage.current
              if (!held || held.id !== event.pointerId || !element) return
              const shift = Math.max(0, event.clientX - held.start)
              const elapsed = Math.max(1, event.timeStamp - held.at)
              drag.current = {
                ...held,
                shift,
                at: event.timeStamp,
                speed: (shift - held.shift) / elapsed,
              }
              element.style.transform = `translateX(${shift}px)`
              if (moving !== "drag") setMoving("drag")
            }}
            onPointerUp={(event) => letGo(event, false)}
            onPointerCancel={(event) => letGo(event, true)}
          />
        )}
      </div>
    </div>
  )
}

export const WorkspacePanels = ({
  sidebar,
  collapsed,
  mobileOpen,
  onMobileOpenChange,
  titlebar = false,
  children,
}: {
  sidebar: ReactNode
  collapsed: boolean
  mobileOpen: boolean
  onMobileOpenChange: (open: boolean) => void
  // The sidebar runs to the window's top, its top a strip of the window's title bar that
  // macOS's buttons sit on.
  titlebar?: boolean
  children: ReactNode
}): React.JSX.Element => {
  const desktop = useDesktop()
  const [preferred, setPreferred] = useState(readWidth)
  const [width, setWidth] = useState(preferred)
  const container = useRef<HTMLDivElement>(null)
  const panels = useRef<AllotmentHandle>(null)
  const remember = (value: number): void => {
    const next = Math.max(minWidth, Math.min(maxWidth, value))
    setPreferred(next)
    try {
      localStorage.setItem(storageKey, String(next))
    } catch {
      // Resizing still works when browser storage is unavailable.
    }
  }
  const resize = (value: number): void => {
    const available = container.current?.clientWidth ?? 0
    const next = Math.max(minWidth, Math.min(maxWidth, available - 320, value))
    panels.current?.resize([next, available - next])
    remember(next)
  }

  if (!desktop || !sidebar)
    return (
      <PhonePanels
        sidebar={sidebar}
        shown={Boolean(sidebar) && mobileOpen}
        onHide={() => onMobileOpenChange(false)}
        onShow={() => onMobileOpenChange(true)}
      >
        {children}
      </PhonePanels>
    )

  return (
    <div className="workspace-panels relative min-h-0 min-w-0 flex-1" ref={container}>
      <Allotment
        ref={panels}
        proportionalLayout={false}
        onChange={(sizes) => setWidth(sizes[0] ?? preferred)}
        onDragEnd={(sizes) => remember(sizes[0] ?? preferred)}
        onReset={() => resize(defaultWidth)}
      >
        <Allotment.Pane
          className="workspace-sidebar-pane"
          minSize={minWidth}
          maxSize={maxWidth}
          preferredSize={preferred}
          priority={LayoutPriority.Low}
          visible={!collapsed}
        >
          <div
            className="sidebar-content h-full"
            hidden={collapsed}
            aria-hidden={collapsed}
            inert={collapsed}
          >
            {titlebar && <div className="sidebar-titlebar" aria-hidden="true" />}
            {sidebar}
          </div>
        </Allotment.Pane>
        <Allotment.Pane
          className="workspace-main-pane"
          minSize={320}
          priority={LayoutPriority.High}
        >
          {children}
        </Allotment.Pane>
      </Allotment>
      {!collapsed && (
        <div
          className="sidebar-keyboard-resize pointer-events-none absolute inset-y-0 z-40 w-2 -translate-x-1/2"
          role="separator"
          aria-label="Resize sidebar"
          aria-controls="terminal-sidebar"
          aria-orientation="vertical"
          aria-valuemin={minWidth}
          aria-valuemax={maxWidth}
          aria-valuenow={Math.round(width)}
          tabIndex={0}
          style={{ left: width }}
          onKeyDown={(event) => {
            if (event.ctrlKey || event.metaKey || event.altKey) return
            const increment = event.shiftKey ? 32 : 8
            const target = {
              ArrowLeft: width - increment,
              ArrowRight: width + increment,
              Home: minWidth,
              End: maxWidth,
              Enter: defaultWidth,
            }[event.key]
            if (target === undefined) return
            event.preventDefault()
            resize(target)
          }}
        />
      )}
    </div>
  )
}

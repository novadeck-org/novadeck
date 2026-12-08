import { Allotment, LayoutPriority, type AllotmentHandle } from "allotment"
import { useRef, useState, type ReactNode } from "react"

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

  // A phone's screen holds one thing at a time below the header, beside the rail: the
  // sidebar's panel, the app's home there, or what was opened from it, which the panel
  // makes way for. What it makes way for stays laid out behind it, unseen, so terminals
  // keep their size.
  if (!desktop || !sidebar) {
    const shown = Boolean(sidebar) && mobileOpen
    return (
      <div className="workspace-panels phone-panels relative flex min-h-0 min-w-0 flex-1">
        <div
          className={`flex min-h-0 min-w-0 flex-1 ${shown ? "invisible" : ""}`}
          aria-hidden={shown || undefined}
          inert={shown}
        >
          {children}
        </div>
        {sidebar && (
          <div
            className="phone-sidebar absolute inset-0 flex"
            hidden={!shown}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.defaultPrevented) return
              // A field's Esc is its own, as a search's clearing.
              if (classifyKeyTarget(event.target).textEntry) return
              event.preventDefault()
              onMobileOpenChange(false)
            }}
          >
            {sidebar}
          </div>
        )}
      </div>
    )
  }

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

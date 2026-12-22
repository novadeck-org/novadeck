// Keep the same cascade and widget as the workspace, without starting its connection.
import "@novadeck/ui/styles.css"
import { ComputerUseWidget } from "@novadeck/ui/app/ComputerUseWidget"
import { createRoot } from "react-dom/client"

import "./computer.css"

type Bridge = {
  readonly handle: string
  readonly stopKey: string | null
  readonly scheme: "dark" | "light"
  readonly stop: () => void
  readonly drag?: (x: number, y: number) => void
  readonly resize: (width: number, height: number) => void
}

const overlay = (window as Window & { computerOverlay?: Bridge }).computerOverlay
if (overlay) {
  document.documentElement.dataset.scheme = overlay.scheme
  document.documentElement.style.colorScheme = overlay.scheme
  const root = document.getElementById("root")
  if (!root) throw new Error("Computer use root element is missing")
  // On Linux a non-focusable window bypasses the window manager's drag handling.
  const drag = overlay.drag
  if (drag) {
    root.classList.add("manual-drag")
    root.addEventListener("pointerdown", (event) => {
      if (
        event.button !== 0 ||
        !(event.target instanceof Element) ||
        event.target.closest("button")
      )
        return
      root.setPointerCapture(event.pointerId)
      const { clientX, clientY } = event
      const move = () => drag(clientX, clientY)
      root.addEventListener("pointermove", move)
      root.addEventListener(
        "lostpointercapture",
        () => root.removeEventListener("pointermove", move),
        { once: true },
      )
    })
  }
  // Observe the intrinsic content rather than the viewport, so resizing the native
  // window cannot start a cycle of progressively smaller or larger measurements.
  let width = 0
  let height = 0
  const resize = () => {
    if (!root.firstElementChild) return
    const bounds = root.getBoundingClientRect()
    const nextWidth = Math.ceil(bounds.width)
    const nextHeight = Math.ceil(bounds.height)
    if (width === nextWidth && height === nextHeight) return
    width = nextWidth
    height = nextHeight
    overlay.resize(width, height)
  }
  new ResizeObserver(resize).observe(root)
  createRoot(root).render(
    <ComputerUseWidget handle={overlay.handle} stopKey={overlay.stopKey} onStop={overlay.stop} />,
  )
}

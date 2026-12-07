// The part of the page a person can see. On a touch screen the on-screen keyboard covers the
// bottom of the page: Safari, and Chrome unless the page asks it to resize (the viewport meta's
// `interactive-widget`), shrink only the visual viewport, so a page `100dvh` tall keeps its
// bottom, with the terminal's prompt, under the keyboard. The workspace takes the visual
// viewport's height instead (`--visible-height`), and where that leaves little room, as a phone
// held sideways with its keyboard up does, `data-visible="short"` on the root lets the header
// and footer step aside (shell/visible-viewport.css), so the terminal keeps what room there is.

// The visual viewport's facts that matter here, as `window.visualViewport` reports them.
export type Viewport = { readonly height: number; readonly scale: number }

export type Visible = {
  // The height to lay the workspace out in, in CSS pixels, or none for the page's own.
  readonly height: number | undefined
  // Too short for the header and footer as well as the terminal.
  readonly short: boolean
}

// Below this, on a touch screen, the header and footer step aside.
const shortHeight = 320

// What the workspace takes from the visual viewport. A pinch-zoomed page (scale above 1) shows
// part of a layout that keeps its size, so it keeps the page's own height.
export const visibleOf = (viewport: Viewport | undefined, touch: boolean): Visible => {
  if (!viewport || Math.abs(viewport.scale - 1) > 0.01) return { height: undefined, short: false }
  const height = Math.round(viewport.height)
  return { height, short: touch && height < shortHeight }
}

// Keeps `--visible-height` and `data-visible` on `root` in step with the window's visual
// viewport; returns the undo.
export const watchVisibleViewport = (view: Window, root: HTMLElement): (() => void) => {
  const viewport = view.visualViewport
  if (!viewport) return () => {}
  const touch = view.matchMedia("(pointer: coarse)")
  const apply = (): void => {
    const visible = visibleOf(viewport, touch.matches)
    if (visible.height === undefined) root.style.removeProperty("--visible-height")
    else root.style.setProperty("--visible-height", `${visible.height}px`)
    if (visible.short) root.dataset.visible = "short"
    else delete root.dataset.visible
    // The browser moves the view down to show the field the keyboard came for; with the
    // workspace as tall as what's left, its top belongs at the top of the view.
    if (visible.height !== undefined && viewport.pageTop > 0) view.scrollTo(0, 0)
  }
  apply()
  viewport.addEventListener("resize", apply)
  viewport.addEventListener("scroll", apply)
  touch.addEventListener("change", apply)
  return () => {
    viewport.removeEventListener("resize", apply)
    viewport.removeEventListener("scroll", apply)
    touch.removeEventListener("change", apply)
    root.style.removeProperty("--visible-height")
    delete root.dataset.visible
  }
}

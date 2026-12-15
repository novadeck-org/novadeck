// The part of the page a person can see. On a touch screen the on-screen keyboard covers the
// bottom of the page: Safari, and Chrome unless the page asks it to resize (the viewport meta's
// `interactive-widget`), shrink only the visual viewport, so a page `100dvh` tall keeps its
// bottom, with the terminal's prompt, under the keyboard. The workspace takes the visual
// viewport's height instead (`--visible-height`), and where the keyboard leaves little room, as
// on a phone held sideways, `data-visible="short"` on the root lets the header and footer step
// aside while it's up (shell/visible-viewport.css), so the terminal keeps what room there is.
// What the keyboard covers below the visible part (`--visible-below`) lifts what is fixed to the
// page's bottom above it. The Android app, and a page that asks to, shrink the layout itself for
// the keyboard, so nothing is covered, and only the height the layout had before tells.

// The visual viewport's facts that matter here, as `window.visualViewport` reports them.
export type Viewport = { readonly height: number; readonly scale: number }

export type Visible = {
  // The height to lay the workspace out in, in CSS pixels, or none for the page's own.
  readonly height: number | undefined
  // How much of the layout lies below what's in view, as the keyboard covers it, in CSS pixels.
  readonly below: number
  // With the on-screen keyboard up, too short for the header and footer as well as the terminal.
  readonly short: boolean
}

// On a touch screen, the keyboard is up where the visual viewport is this much shorter than the
// layout's, and leaves too little room below `shortHeight`.
const keyboardHeight = 120
const shortHeight = 360

// Where a person types, which a keyboard comes up for.
const fields = "input, textarea, [contenteditable]"

// What the workspace takes from the visual viewport, in a layout `layoutHeight` tall. A
// pinch-zoomed page (scale above 1) shows part of a layout that keeps its size, so it keeps the
// page's own height. The height rounds down, as a page a fraction taller than the view scrolls.
// `fullHeight` is the layout's with no keyboard up.
export const visibleOf = (
  viewport: Viewport | undefined,
  layoutHeight: number,
  touch: boolean,
  fullHeight = layoutHeight,
): Visible => {
  if (!viewport || Math.abs(viewport.scale - 1) > 0.01)
    return { height: undefined, below: 0, short: false }
  const height = Math.floor(viewport.height)
  const below = Math.max(0, layoutHeight - height)
  const keyboard = Math.max(layoutHeight, fullHeight) - height >= keyboardHeight
  return { height, below, short: touch && keyboard && height < shortHeight }
}

// Keeps `--visible-height`, `--visible-below` and `data-visible` on `root` in step with the
// window's visual viewport; returns the undo. The layout's height is the root element's, which
// the keyboard leaves be, as it doesn't `innerHeight` on every browser.
export const watchVisibleViewport = (view: Window, root: HTMLElement): (() => void) => {
  const viewport = view.visualViewport
  if (!viewport) return () => {}
  const touch = view.matchMedia("(pointer: coarse)")
  // The tallest the layout has been at its width. Turning the phone starts it over: with the
  // keyboard up, from the width it had, which is about the height it would now have without it.
  let full = { width: 0, height: 0 }
  let shrunk = false
  const apply = (): void => {
    const page = view.document
    const { clientWidth: width, clientHeight: layout } = page.documentElement
    const known = width === full.width ? full.height : shrunk ? full.width : 0
    full = { width, height: Math.max(known, layout) }
    shrunk = full.height - layout >= keyboardHeight
    // A window made short, as by a split screen, shrinks the layout too, but with no field in use.
    const typing = page.activeElement?.matches(fields) === true
    const visible = visibleOf(viewport, layout, touch.matches, typing ? full.height : layout)
    if (visible.height === undefined) root.style.removeProperty("--visible-height")
    else root.style.setProperty("--visible-height", `${visible.height}px`)
    if (visible.below === 0) root.style.removeProperty("--visible-below")
    else root.style.setProperty("--visible-below", `${visible.below}px`)
    if (visible.short) root.dataset.visible = "short"
    else delete root.dataset.visible
    // The browser moves the view down to show the field the keyboard came for. With the
    // workspace as tall as what's left, its top belongs at the top of the view, where the field
    // is the workspace's own, as the terminal's is; one in a sheet over it keeps the view the
    // browser gave it, until the workspace has the focus back.
    const focused = page.activeElement
    const workspace = !focused || focused === page.body || focused.closest(".workspace") !== null
    if (visible.height !== undefined && viewport.pageTop > 0 && workspace) view.scrollTo(0, 0)
  }
  // The focus is still on its way as it leaves one field, perhaps for another.
  const left = (): void => queueMicrotask(apply)
  apply()
  viewport.addEventListener("resize", apply)
  viewport.addEventListener("scroll", apply)
  touch.addEventListener("change", apply)
  view.document.addEventListener("focusin", apply)
  view.document.addEventListener("focusout", left)
  return () => {
    viewport.removeEventListener("resize", apply)
    viewport.removeEventListener("scroll", apply)
    touch.removeEventListener("change", apply)
    view.document.removeEventListener("focusin", apply)
    view.document.removeEventListener("focusout", left)
    root.style.removeProperty("--visible-height")
    root.style.removeProperty("--visible-below")
    delete root.dataset.visible
  }
}

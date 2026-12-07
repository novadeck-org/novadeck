import { useSyncExternalStore } from "react"

// "Desktop" is the roomy layout against a phone's, not the desktop app, which a browser window
// can be as wide as: wider than 700px, on anything but a phone's touch screen. A phone held
// sideways is wide enough for the sidebar but too short to spare it the room; a small tablet
// held sideways can show as little page under the browser's bars, yet has room. What tells them
// apart is the device's own screen, whose shorter side is 360–480px on a phone and 600px or more
// on the smallest tablets, not the page, so a short window on a computer stays the desktop too.
// The page's root carries the phone's layout (`data-layout="phone"`, `markLayout`) for the CSS
// that places the phone's drawer (shell/panels.css), which opens outside the workspace, and
// gives the terminal its tighter padding (terminals/window.css), as media queries can't ask the
// device's screen.
const wideQuery = "(width > 700px)"
const touchQuery = "(pointer: coarse)"

// Below this, a touch screen's shorter side is a phone's, in CSS pixels.
const phoneScreenSide = 540

// Whether `screen` is a phone's, by its shorter side; not where the browser tells none.
export const phoneScreen = (screen: {
  readonly width: number
  readonly height: number
}): boolean => {
  const side = Math.min(screen.width, screen.height)
  return side > 0 && side < phoneScreenSide
}

// The window's width and pointer, and its screen, which a foldable changes as it folds.
export const subscribeDesktop = (notify: () => void): (() => void) => {
  const queries = [window.matchMedia(wideQuery), window.matchMedia(touchQuery)]
  for (const query of queries) query.addEventListener("change", notify)
  window.addEventListener("resize", notify)
  return () => {
    for (const query of queries) query.removeEventListener("change", notify)
    window.removeEventListener("resize", notify)
  }
}

// Roomy enough for the resizable sidebar instead of the phone drawer.
export const isDesktop = (): boolean =>
  window.matchMedia(wideQuery).matches &&
  !(window.matchMedia(touchQuery).matches && phoneScreen(window.screen))
export const useDesktop = (): boolean => useSyncExternalStore(subscribeDesktop, isDesktop)

// Marks `root` with the phone's layout while it isn't the desktop's; returns the undo.
export const markLayout = (root: HTMLElement, desktop: boolean): (() => void) => {
  if (desktop) delete root.dataset.layout
  else root.dataset.layout = "phone"
  return () => void delete root.dataset.layout
}

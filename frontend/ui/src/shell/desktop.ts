import { useSyncExternalStore } from "react"

// "Desktop" is the roomy viewport against a phone's, not the desktop app, which a browser
// window can be as wide as: wider than 700px, and taller than 500px unless the pointer is a
// mouse. So a phone held sideways, wide enough for the sidebar but too short to spare it the
// room, is a phone, while a short window on a computer stays the desktop. The CSS that places
// the phone's drawer (shell/panels.css) and the terminal's tighter padding
// (terminals/window.css) uses its complement:
// `(max-width: 700px), (max-height: 500px) and (pointer: coarse)`.
const desktopQuery =
  "(min-width: 701px) and (min-height: 501px), (min-width: 701px) and (pointer: fine), (min-width: 701px) and (pointer: none)"

export const subscribeDesktop = (notify: () => void): (() => void) => {
  const media = window.matchMedia(desktopQuery)
  media.addEventListener("change", notify)
  return () => media.removeEventListener("change", notify)
}

// Roomy enough for the resizable sidebar instead of the phone drawer.
export const isDesktop = (): boolean => window.matchMedia(desktopQuery).matches
export const useDesktop = (): boolean => useSyncExternalStore(subscribeDesktop, isDesktop)

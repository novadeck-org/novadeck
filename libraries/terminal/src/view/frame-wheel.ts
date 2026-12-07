import { wheelPixels, type ScreenInput } from "./screen-input.js"

// A wheel turned over the frame around a terminal's screen, as over its padding or the strip
// under its last whole row, does what it does over the screen: the emulator takes only the
// wheel over its own, and nothing else would. Where a program takes the wheel, the turn goes to
// it at the nearest point of the screen. Where the scrollback moves, it goes as far as over the
// screen; where the scrollback has no room that way, the turn is left to the page, so a page
// that scrolls around the terminal, as Grid's does, scrolls on. A turn with Ctrl or Cmd held is
// a zoom's, and wheels at what `within` doesn't take, such as a chat or a button in the frame,
// keep their own.

type FrameScreen = Pick<
  ScreenInput,
  "lineHeight" | "takesWheel" | "room" | "scrollLines" | "wheel" | "owns" | "sensitivity"
>

// A row's height while the screen has none to measure, as before its first layout.
const fallbackLineHeight = 16

// Firefox counts three lines to a wheel's notch, outside macOS.
const firefoxLines = (): boolean =>
  typeof navigator !== "undefined" &&
  /Firefox\//.test(navigator.userAgent) &&
  !/Mac OS X|Macintosh/.test(navigator.userAgent)

// Takes the wheel over `frame` around the screen `screen` draws, for wheels `within` takes;
// returns the undo.
export const frameWheel = (
  frame: HTMLElement,
  screen: FrameScreen,
  within: (target: EventTarget | null) => boolean = () => true,
): (() => void) => {
  // The pixels turned since the last whole row, down the scrollback positive.
  let partial = 0
  const onWheel = (event: WheelEvent): void => {
    if (event.ctrlKey || event.metaKey || event.deltaY === 0) return
    if (!within(event.target) || screen.owns(event.target)) return
    if (screen.takesWheel()) {
      event.preventDefault()
      screen.wheel({
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        deltaMode: event.deltaMode,
        clientX: event.clientX,
        clientY: event.clientY,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
      })
      return
    }
    const pixels = wheelPixels(event, screen.sensitivity(), firefoxLines())
    const direction = pixels > 0 ? 1 : -1
    if (!screen.room(direction)) {
      partial = 0
      return
    }
    event.preventDefault()
    // A turn the other way starts afresh.
    if (Math.sign(partial) === -direction) partial = 0
    const measured = screen.lineHeight()
    const height = measured > 0 ? measured : fallbackLineHeight
    partial += pixels
    const rows = Math.trunc(partial / height)
    partial -= rows * height
    if (rows !== 0) screen.scrollLines(rows)
  }
  frame.addEventListener("wheel", onWheel, { passive: false })
  return () => frame.removeEventListener("wheel", onWheel)
}

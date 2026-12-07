import { wheelPixels, type ScreenInput } from "./screen-input.js"

// A wheel turned over the frame around a terminal's screen, as over its padding or the strip
// under its last whole row, does what it does over the screen: the emulator takes only the
// wheel over its own, and nothing else would. Where a program takes the wheel, the turn goes to
// it at the nearest point of the screen. Where the scrollback moves, it goes as far as over the
// screen, rows rounded as the emulator rounds them; where the scrollback has no room that way,
// the turn is left to the page, so a page that scrolls around the terminal, as Grid's does,
// scrolls on. A turn with Ctrl or Cmd held is a zoom's, and wheels at what `within` doesn't
// take, such as a chat or a button in the frame, keep their own.

type FrameScreen = Pick<
  ScreenInput,
  "lineHeight" | "takesWheel" | "top" | "room" | "scrollLines" | "wheel" | "owns" | "sensitivity"
>

// A row's height while the screen has none to measure, as before its first layout.
const fallbackLineHeight = 16

const agent = (): string => (typeof navigator === "undefined" ? "" : navigator.userAgent)
const mac = (): boolean => /Mac OS X|Macintosh/.test(agent())
// Firefox counts three lines to a wheel's notch, outside macOS.
const firefoxLines = (): boolean => /Firefox\//.test(agent()) && !mac()

// Takes the wheel over `frame` around the screen `screen` draws, for wheels `within` takes;
// returns the undo.
export const frameWheel = (
  frame: HTMLElement,
  screen: FrameScreen,
  within: (target: EventTarget | null) => boolean = () => true,
): (() => void) => {
  // How far past the row at the top of the screen the scrollback's scroll position is, in
  // pixels, as the emulator keeps it: its rows are its position's, rounded to the nearest. Kept
  // while the scrollback stays where the wheel left it (`at`), and dropped once it moves else-
  // wise, as with output or typing, as the emulator syncs its own.
  let offset = 0
  let at: number | undefined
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
    // The emulator scrolls a turn with Shift held sideways outside macOS, and one more sideways
    // than up or down by its sideways part: neither moves its scrollback.
    if ((event.shiftKey && !mac()) || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
    const pixels = wheelPixels(event, screen.sensitivity(), firefoxLines())
    if (!screen.room(pixels > 0 ? 1 : -1)) {
      offset = 0
      return
    }
    event.preventDefault()
    if (screen.top() !== at) offset = 0
    const measured = screen.lineHeight()
    const height = measured > 0 ? measured : fallbackLineHeight
    const position = offset + pixels
    const rows = Math.round(position / height)
    offset = position - rows * height
    if (rows !== 0) {
      const before = screen.top()
      screen.scrollLines(rows)
      // Stopped at an end, the position is the end's.
      if (screen.top() !== before + rows) offset = 0
    }
    at = screen.top()
  }
  frame.addEventListener("wheel", onWheel, { passive: false })
  return () => frame.removeEventListener("wheel", onWheel)
}

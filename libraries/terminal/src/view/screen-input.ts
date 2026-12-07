import type { Terminal } from "@novadeck/emulator/browser"

// What a finger's drag or a wheel turn outside the emulator's own screen reaches of it: the
// scrollback it moves, or the program that takes the wheel instead, as a full-screen one or one
// that takes the mouse does. The emulator takes a wheel over its screen itself; around it, in
// the frame's padding or the strip under its last whole row, nothing would.
export type ScreenInput = {
  // A row's height in CSS pixels as drawn, which a zoomed Canvas scales, so rows keep under a
  // finger; and as laid out, the pixels the emulator's own scrolling counts in.
  readonly rowHeight: () => number
  readonly lineHeight: () => number
  // Whether a program takes the wheel, rather than the scrollback moving.
  readonly takesWheel: () => boolean
  // The scrollback's row at the top of the screen.
  readonly top: () => number
  // Whether the scrollback has room to move down it (`1`) or up it (`-1`).
  readonly room: (direction: 1 | -1) => boolean
  // Moves the scrollback by `rows`, down it positive.
  readonly scrollLines: (rows: number) => void
  // Turns the program's wheel as a wheel over the screen would, at the point of the screen
  // nearest to `turn`'s.
  readonly wheel: (turn: WheelEventInit) => void
  // Whether a wheel at `target` is the emulator's own to take, for what `takesWheel` says.
  readonly owns: (target: EventTarget | null) => boolean
  // The emulator's scroll sensitivity, and its sensitivity with Alt held.
  readonly sensitivity: () => { readonly normal: number; readonly fast: number }
}

type Emulator = Pick<Terminal, "element" | "rows" | "buffer" | "modes" | "scrollLines" | "options">

// Whether a program takes the wheel: a full-screen one, which the emulator turns it into arrow
// keys for, or one whose mouse tracking reports it. X10's reports presses alone, so the wheel
// still moves the scrollback there.
const programWheel = (xterm: Emulator): boolean =>
  xterm.buffer.active.type !== "normal" ||
  (xterm.modes.mouseTrackingMode !== "none" && xterm.modes.mouseTrackingMode !== "x10")

const screenOf = (xterm: Emulator): HTMLElement | null =>
  xterm.element?.querySelector<HTMLElement>(".xterm-screen") ?? null

// The point from `low` up to `high` nearest `at`, as a pixel inside it; `low` where there's none.
const nearest = (at: number | undefined, low: number, high: number): number =>
  Math.min(Math.max(at ?? low, low), Math.max(low, high - 1))

// An emulator's screen as a drag or a wheel around it reaches it.
export const xtermScreen = (xterm: Emulator): ScreenInput => ({
  rowHeight: () => (screenOf(xterm)?.getBoundingClientRect().height ?? 0) / xterm.rows,
  lineHeight: () => (screenOf(xterm)?.offsetHeight ?? 0) / xterm.rows,
  takesWheel: () => programWheel(xterm),
  top: () => xterm.buffer.active.viewportY,
  room: (direction) => {
    const { viewportY, baseY } = xterm.buffer.active
    return direction > 0 ? viewportY < baseY : viewportY > 0
  },
  scrollLines: (rows) => xterm.scrollLines(rows),
  wheel: (turn) => {
    const screen = screenOf(xterm)
    if (!screen) return
    const { left, top, right, bottom } = screen.getBoundingClientRect()
    const page = screen.ownerDocument.defaultView ?? window
    screen.dispatchEvent(
      new page.WheelEvent("wheel", {
        ...turn,
        clientX: nearest(turn.clientX, left, right),
        clientY: nearest(turn.clientY, top, bottom),
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    )
  },
  owns: (target) => {
    if (!(target instanceof Node) || !xterm.element?.contains(target)) return false
    // The scrollback scrolls by its scrollable element's wheel alone; a program's wheel is the
    // emulator's anywhere in it.
    const scrollable = xterm.element.querySelector(".xterm-scrollable-element")
    return (scrollable?.contains(target) ?? false) || programWheel(xterm)
  },
  sensitivity: () => ({
    normal: xterm.options.scrollSensitivity ?? 1,
    fast: xterm.options.fastScrollSensitivity ?? 5,
  }),
})

// The emulator's scrolling counts this many pixels to the notch of a wheel.
const notchPixels = 50

// How far down the scrollback, in the emulator's pixels, a wheel turn moves it over its screen:
// what its scrollable element makes of the turn (VS Code's, in xterm.js 6), so a wheel around
// the screen goes as far as one over it. Chrome and Safari tell a notch in `wheelDeltaY`, 120 to
// it; otherwise a line is a notch (three of them to Firefox's, outside macOS), and 40 pixels are.
export const wheelPixels = (
  turn: Pick<WheelEvent, "deltaY" | "deltaMode" | "altKey"> & { readonly wheelDeltaY?: number },
  sensitivity: { readonly normal: number; readonly fast: number },
  firefoxLines = false,
): number => {
  const notches =
    typeof turn.wheelDeltaY === "number"
      ? -turn.wheelDeltaY / 120
      : turn.deltaMode === 1
        ? turn.deltaY / (firefoxLines ? 3 : 1)
        : turn.deltaY / 40
  return notches * notchPixels * sensitivity.normal * (turn.altKey ? sensitivity.fast : 1)
}

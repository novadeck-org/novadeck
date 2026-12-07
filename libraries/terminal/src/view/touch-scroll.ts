import type { ScreenInput } from "./screen-input.js"

// A one-finger drag over a terminal's screen scrolls it, a row for each row's height the finger
// moves, as a touch screen scrolls a page: the emulator has no touch scrolling of its own
// (xterm.js 6 draws its own scrollbar, with no native scroller for a finger to move). Where the
// screen has scrollback to show, the drag moves it. Where a program takes the wheel instead, as
// one that takes the mouse does, or a full-screen one that turns the wheel into arrow keys, each
// row is a wheel turn of one line at the finger, so the drag does what the wheel does there. A
// flick through the scrollback goes on for a moment after the finger lifts, slowing as it goes;
// one that stopped before lifting stops there, a key stops it, and a program's arrow keys never
// run on.
//
// A drag counts once it has moved further up or down than across; a tap, a press that stays
// put, a sideways drag, two fingers and a press on the emulator's own scrollbar are left to the
// page, so a tap still focuses the terminal (and brings up the on-screen keyboard), and a pinch
// still zooms what zooms. So is a drag the scrollback has no room for, already at its end that
// way, so a page that scrolls around the terminal, as Grid's does, scrolls on. A tap that stops
// a flick only stops it, as on a page. The drag may start anywhere in the frame around the
// screen it is given, as in its padding, that `within` takes: the rest, such as a chat or a
// button there, keeps its own.

// The screen the drag scrolls.
export type TouchScreen = Pick<
  ScreenInput,
  "rowHeight" | "takesWheel" | "room" | "scrollLines" | "wheel"
>

// How far a finger moves before the drag counts, in CSS pixels.
const slop = 8
// The flick's speed, in pixels a millisecond, below which it stops, and how much of it it
// keeps each millisecond.
const stopSpeed = 0.02
const friction = 0.996
// How far back the speed at lift is measured, and how long a finger held still before it lifts
// has stopped, in milliseconds.
const sampleMs = 80
const restMs = 50
// A row's height while the screen has none to measure, as before its first layout.
const fallbackRowHeight = 16

export type Sample = { readonly y: number; readonly at: number }

// The speed of the finger's last stretch as it lifts at `liftedAt`, in pixels a millisecond, up
// the screen positive: the samples' newest against the oldest no more than `sampleMs` before it,
// or none where it held still before lifting.
export const liftSpeed = (samples: readonly Sample[], liftedAt: number): number => {
  const last = samples.at(-1)
  if (!last || liftedAt - last.at > restMs) return 0
  const first = samples.find((sample) => last.at - sample.at <= sampleMs) ?? last
  const ms = last.at - first.at
  return ms > 0 ? (first.y - last.y) / ms : 0
}

// A flick's next `ms`: how far it goes, and the speed it has left, or none once it has slowed
// below `stopSpeed`.
export const flickOn = (speed: number, ms: number): { distance: number; speed: number } => {
  const left = speed * friction ** ms
  return { distance: speed * ms, speed: Math.abs(left) < stopSpeed ? 0 : left }
}

// Takes touch scrolling over `surface`, the element `screen` draws in or a frame around it, for
// presses `within` takes; returns the undo.
export const touchScroll = (
  surface: HTMLElement,
  screen: TouchScreen,
  within: (target: EventTarget | null) => boolean = () => true,
): (() => void) => {
  const page = surface.ownerDocument.defaultView ?? window
  // The pixels moved since the last whole row, down the screen positive.
  let partial = 0
  // Whether the drag goes to the program rather than the scrollback, as it began.
  let program = false
  // The finger being followed, from its press until it lifts or a second one joins.
  let finger:
    | {
        readonly id: number
        readonly x: number
        readonly y: number
        // Whether its press stopped a flick, so its tap lands nowhere.
        readonly stopped: boolean
        scrolling: boolean
        last: number
        samples: Sample[]
      }
    | undefined
  let flick: number | undefined

  const stopFlick = (): boolean => {
    if (flick === undefined) return false
    page.cancelAnimationFrame(flick)
    flick = undefined
    return true
  }
  // Whole rows' worth of the finger's pixels: the scrollback's, or the program's as one-line wheel
  // turns where the finger pressed.
  const scroll = (pixels: number, x: number, y: number): void => {
    const measured = screen.rowHeight()
    const height = measured > 0 ? measured : fallbackRowHeight
    partial += pixels
    const rows = Math.trunc(partial / height)
    if (rows === 0) return
    partial -= rows * height
    if (!program) return screen.scrollLines(rows)
    for (let row = 0; row < Math.abs(rows); row++)
      screen.wheel({
        deltaY: Math.sign(rows),
        deltaMode: page.WheelEvent.DOM_DELTA_LINE,
        clientX: x,
        clientY: y,
      })
  }

  const start = (event: TouchEvent): void => {
    const stopped = stopFlick()
    const touch = event.touches.length === 1 ? event.touches[0] : undefined
    // The emulator's scrollbar takes its own presses, as a mouse's.
    const onScrollbar = event.target instanceof page.Element && event.target.closest(".scrollbar")
    if (!touch || onScrollbar || !within(event.target)) {
      finger = undefined
      return
    }
    finger = {
      id: touch.identifier,
      x: touch.clientX,
      y: touch.clientY,
      stopped,
      scrolling: false,
      last: touch.clientY,
      samples: [{ y: touch.clientY, at: event.timeStamp }],
    }
    partial = 0
  }
  const move = (event: TouchEvent): void => {
    if (!finger) return
    const touch = event.touches.length === 1 ? event.touches[0] : undefined
    if (!touch || touch.identifier !== finger.id) {
      finger = undefined
      return
    }
    if (!finger.scrolling) {
      const down = Math.abs(touch.clientY - finger.y)
      const across = Math.abs(touch.clientX - finger.x)
      if (Math.max(down, across) < slop) return
      // Up the screen moves down the scrollback.
      const direction = touch.clientY < finger.y ? 1 : -1
      program = screen.takesWheel()
      if (across >= down || (!program && !screen.room(direction))) {
        finger = undefined
        return
      }
      finger.scrolling = true
    }
    // The page neither scrolls nor zooms under the drag, and its tap doesn't land.
    if (event.cancelable) event.preventDefault()
    const deltaY = finger.last - touch.clientY
    finger.last = touch.clientY
    finger.samples = [
      ...finger.samples.filter((sample) => event.timeStamp - sample.at <= sampleMs),
      { y: touch.clientY, at: event.timeStamp },
    ]
    if (deltaY !== 0) scroll(deltaY, finger.x, finger.y)
  }
  const end = (event: TouchEvent): void => {
    const lifted = finger
    finger = undefined
    if (!lifted || event.touches.length > 0) return
    if (!lifted.scrolling) {
      if (lifted.stopped && event.cancelable) event.preventDefault()
      return
    }
    if (program) return
    let speed = liftSpeed(lifted.samples, event.timeStamp)
    let then: number | undefined
    const next = (now: number): void => {
      if (speed === 0 || !surface.isConnected) {
        flick = undefined
        return
      }
      const step = flickOn(speed, Math.min(now - (then ?? now - 16), 50))
      then = now
      speed = step.speed
      scroll(step.distance, lifted.x, lifted.y)
      flick = page.requestAnimationFrame(next)
    }
    if (speed !== 0) flick = page.requestAnimationFrame(next)
  }
  const cancel = (): void => {
    finger = undefined
  }
  // A key the person presses, as the screen follows its typing to the bottom.
  const typed = (): void => void stopFlick()

  surface.addEventListener("touchstart", start, { passive: true })
  // Not passive: a drag that scrolls the terminal keeps the page from scrolling too, and a tap
  // that stopped a flick lands nowhere.
  surface.addEventListener("touchmove", move, { passive: false })
  surface.addEventListener("touchend", end, { passive: false })
  surface.addEventListener("touchcancel", cancel, { passive: true })
  surface.addEventListener("keydown", typed, { capture: true })
  return () => {
    stopFlick()
    surface.removeEventListener("touchstart", start)
    surface.removeEventListener("touchmove", move)
    surface.removeEventListener("touchend", end)
    surface.removeEventListener("touchcancel", cancel)
    surface.removeEventListener("keydown", typed, { capture: true })
  }
}

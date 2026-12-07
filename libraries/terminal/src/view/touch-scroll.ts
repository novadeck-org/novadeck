// A one-finger drag over a terminal's screen scrolls it, a row for each row's height the finger
// moves, as a touch screen scrolls a page: the emulator has no touch scrolling of its own
// (xterm.js 6 draws its own scrollbar, with no native scroller for a finger to move). Where the
// screen has scrollback to show, the drag moves it. Where a program takes the wheel instead, as
// one that takes the mouse does, or a full-screen one that turns the wheel into arrow keys, each
// row is a wheel turn of one line at the finger, so the drag does what the wheel does there. A
// flick goes on for a moment after the finger lifts, slowing as it goes.
//
// A drag counts once it has moved further up or down than across; a tap, a press that stays
// put, a sideways drag and two fingers are left to the page, so a tap still focuses the
// terminal (and brings up the on-screen keyboard), and a pinch still zooms what zooms.

// The screen the drag scrolls.
export type TouchScreen = {
  // A row's height, in CSS pixels.
  readonly rowHeight: () => number
  // Moves the scrollback by `rows`, down it positive, and says so; or says the program takes the
  // wheel instead.
  readonly scrollback: (rows: number) => boolean
}

// How far a finger moves before the drag counts, in CSS pixels.
const slop = 8
// The flick's speed, in pixels a millisecond, below which it stops, and how much of it it
// keeps each millisecond.
const stopSpeed = 0.02
const friction = 0.996
// How far back the speed at lift is measured, in milliseconds.
const sampleMs = 80
// A row's height while the screen has none to measure, as before its first layout.
const fallbackRowHeight = 16

export type Sample = { readonly y: number; readonly at: number }

// The speed of the finger's last stretch, in pixels a millisecond, up the screen positive:
// the samples' newest against the oldest no more than `sampleMs` before it.
export const liftSpeed = (samples: readonly Sample[]): number => {
  const last = samples.at(-1)
  if (!last) return 0
  const first = samples.find((sample) => last.at - sample.at <= sampleMs) ?? last
  const ms = last.at - first.at
  return ms > 0 ? (first.y - last.y) / ms : 0
}

// The flick's steps from a speed: the distance of each frame `frameMs` long, until it slows
// below `stopSpeed`.
export const flickSteps = (speed: number, frameMs: number): number[] => {
  const steps: number[] = []
  let current = speed
  const keep = friction ** frameMs
  while (Math.abs(current) >= stopSpeed && steps.length < 600) {
    steps.push(current * frameMs)
    current *= keep
  }
  return steps
}

// Takes touch scrolling over `surface`, the element `screen` draws in; returns the undo.
export const touchScroll = (surface: HTMLElement, screen: TouchScreen): (() => void) => {
  const page = surface.ownerDocument.defaultView ?? window
  // The pixels moved since the last whole row, down the screen positive.
  let partial = 0
  // The finger being followed, from its press until it lifts or a second one joins.
  let finger:
    | {
        readonly id: number
        readonly x: number
        readonly y: number
        scrolling: boolean
        last: number
        samples: Sample[]
      }
    | undefined
  let flick: number | undefined

  const stopFlick = (): void => {
    if (flick !== undefined) page.cancelAnimationFrame(flick)
    flick = undefined
  }
  // Whole rows' worth of the finger's pixels: the scrollback's, or the program's as one-line wheel
  // turns where the finger pressed, at what is there now, as the screen may have drawn itself
  // again under it since.
  const scroll = (pixels: number, x: number, y: number): void => {
    const measured = screen.rowHeight()
    const height = measured > 0 ? measured : fallbackRowHeight
    partial += pixels
    const rows = Math.trunc(partial / height)
    if (rows === 0) return
    partial -= rows * height
    if (screen.scrollback(rows)) return
    const under = surface.ownerDocument.elementFromPoint(x, y)
    const target = under && surface.contains(under) ? under : surface
    for (let row = 0; row < Math.abs(rows); row++)
      target.dispatchEvent(
        new page.WheelEvent("wheel", {
          deltaY: Math.sign(rows),
          deltaMode: page.WheelEvent.DOM_DELTA_LINE,
          clientX: x,
          clientY: y,
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      )
  }

  const start = (event: TouchEvent): void => {
    stopFlick()
    const touch = event.touches.length === 1 ? event.touches[0] : undefined
    if (!touch) {
      finger = undefined
      return
    }
    finger = {
      id: touch.identifier,
      x: touch.clientX,
      y: touch.clientY,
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
      if (across >= down) {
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
    if (!lifted?.scrolling || event.touches.length > 0) return
    const steps = flickSteps(liftSpeed(lifted.samples), 16)
    if (steps.length === 0) return
    const next = (): void => {
      const step = steps.shift()
      if (step === undefined || !surface.isConnected) {
        flick = undefined
        return
      }
      scroll(step, lifted.x, lifted.y)
      flick = page.requestAnimationFrame(next)
    }
    flick = page.requestAnimationFrame(next)
  }
  const cancel = (): void => {
    finger = undefined
  }

  surface.addEventListener("touchstart", start, { passive: true })
  // Not passive: a drag that scrolls the terminal keeps the page from scrolling too.
  surface.addEventListener("touchmove", move, { passive: false })
  surface.addEventListener("touchend", end, { passive: true })
  surface.addEventListener("touchcancel", cancel, { passive: true })
  return () => {
    stopFlick()
    surface.removeEventListener("touchstart", start)
    surface.removeEventListener("touchmove", move)
    surface.removeEventListener("touchend", end)
    surface.removeEventListener("touchcancel", cancel)
  }
}

import { afterEach, beforeEach, describe as context, describe, expect, it, vi } from "vitest"

import { flickSteps, liftSpeed, touchScroll } from "./touch-scroll.js"

// A touch event with the fingers on the screen after it, as jsdom makes no Touch of its own.
const touch = (
  type: string,
  fingers: readonly { x: number; y: number; id?: number }[],
  at: number,
): Event => {
  const event = new Event(type, { bubbles: true, cancelable: true })
  const touches = fingers.map(({ x, y, id = 0 }) => ({ identifier: id, clientX: x, clientY: y }))
  Object.defineProperty(event, "touches", { value: touches })
  Object.defineProperty(event, "timeStamp", { value: at })
  return event
}

let surface: HTMLDivElement
let wheels: WheelEvent[]
// The rows the scrollback moved by, each time, while it takes them; the program takes the wheel
// instead once `program` is set.
let moved: number[]
let program: boolean
let frames: FrameRequestCallback[]
let undo: () => void
beforeEach(() => {
  surface = document.createElement("div")
  document.body.append(surface)
  wheels = []
  surface.addEventListener("wheel", (event) => wheels.push(event))
  frames = []
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((frame) => frames.push(frame))
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {
    frames = []
  })
  // jsdom lays nothing out: what's under any point is the surface.
  Object.defineProperty(document, "elementFromPoint", { value: () => surface, configurable: true })
  moved = []
  program = false
  undo = touchScroll(surface, {
    rowHeight: () => 20,
    scrollback: (rows) => {
      if (program) return false
      moved.push(rows)
      return true
    },
  })
})
afterEach(() => {
  undo()
  surface.remove()
  delete (document as { elementFromPoint?: unknown }).elementFromPoint
  vi.restoreAllMocks()
})

// A finger pressed at (x, y0), moved to y1 in `steps` steps `ms` apart, and lifted.
const drag = (x: number, y0: number, y1: number, steps = 5, ms = 40): Event[] => {
  const moves = Array.from({ length: steps }, (_, step) =>
    touch("touchmove", [{ x, y: y0 + ((y1 - y0) * (step + 1)) / steps }], (step + 1) * ms),
  )
  const events = [
    touch("touchstart", [{ x, y: y0 }], 0),
    ...moves,
    touch("touchend", [], steps * ms),
  ]
  events.forEach((event) => surface.dispatchEvent(event))
  return moves
}
const scrolled = (): number => moved.reduce((sum, rows) => sum + rows, 0)
const flickAll = (): void => {
  for (let guard = 0; frames.length > 0 && guard < 1000; guard++) frames.shift()!(0)
}

describe("touch scrolling a terminal's screen", () => {
  it("moves the scrollback down a row for each row's height a finger goes up the screen", () => {
    drag(50, 300, 100, 5, 100)
    expect(scrolled()).toBe(10)
    expect(wheels).toEqual([])
  })

  it("moves back up the scrollback as a finger goes down the screen", () => {
    drag(50, 100, 260, 5, 100)
    expect(scrolled()).toBe(-8)
  })

  it("keeps what's left of a row for the next step, so slow steps still add up", () => {
    drag(50, 300, 240, 10, 100)
    expect(moved.length).toBeGreaterThan(1)
    expect(scrolled()).toBe(3)
  })

  context(
    "where a program takes the wheel, as a full-screen one or one that takes the mouse does",
    () => {
      it("turns each row into a wheel turn of one line at the finger, the way it went", () => {
        program = true
        drag(50, 300, 180, 4, 100)
        expect(wheels).toHaveLength(6)
        expect(wheels.every((event) => event.deltaY === 1 && event.deltaMode === 1)).toBe(true)
        expect(wheels[0]).toMatchObject({ clientX: 50, clientY: 300 })
        wheels = []
        drag(50, 100, 140, 4, 100)
        expect(wheels.map((event) => event.deltaY)).toEqual([-1, -1])
      })
    },
  )

  it("keeps the page from scrolling under a drag that scrolls the terminal", () => {
    const moves = drag(50, 300, 100)
    expect(moves.every((move) => move.defaultPrevented)).toBe(true)
  })

  it("leaves a tap to the page, so it still focuses the terminal", () => {
    surface.dispatchEvent(touch("touchstart", [{ x: 50, y: 50 }], 0))
    const jitter = touch("touchmove", [{ x: 52, y: 53 }], 30)
    surface.dispatchEvent(jitter)
    surface.dispatchEvent(touch("touchend", [], 60))
    expect(moved).toEqual([])
    expect(jitter.defaultPrevented).toBe(false)
  })

  it("leaves a drag across the screen alone", () => {
    surface.dispatchEvent(touch("touchstart", [{ x: 50, y: 50 }], 0))
    const across = touch("touchmove", [{ x: 150, y: 60 }], 30)
    surface.dispatchEvent(across)
    surface.dispatchEvent(touch("touchmove", [{ x: 150, y: 200 }], 60))
    expect(moved).toEqual([])
    expect(across.defaultPrevented).toBe(false)
  })

  it("leaves two fingers to the page, as a pinch is", () => {
    surface.dispatchEvent(
      touch(
        "touchstart",
        [
          { x: 50, y: 50, id: 0 },
          { x: 150, y: 150, id: 1 },
        ],
        0,
      ),
    )
    const pinch = touch(
      "touchmove",
      [
        { x: 40, y: 20, id: 0 },
        { x: 160, y: 200, id: 1 },
      ],
      30,
    )
    surface.dispatchEvent(pinch)
    expect(moved).toEqual([])
    expect(pinch.defaultPrevented).toBe(false)
  })

  it("stops following a drag once a second finger joins it", () => {
    surface.dispatchEvent(touch("touchstart", [{ x: 50, y: 300 }], 0))
    surface.dispatchEvent(touch("touchmove", [{ x: 50, y: 250 }], 20))
    const before = scrolled()
    surface.dispatchEvent(
      touch(
        "touchmove",
        [
          { x: 50, y: 200, id: 0 },
          { x: 150, y: 200, id: 1 },
        ],
        40,
      ),
    )
    expect(scrolled()).toBe(before)
  })

  context("when the finger lifts mid-flick", () => {
    it("goes on in the same direction for a moment, slowing to a stop", () => {
      drag(50, 400, 100, 5, 10)
      const dragged = moved.length
      expect(frames.length).toBe(1)
      flickAll()
      const steps = moved.slice(dragged)
      expect(steps.length).toBeGreaterThan(1)
      expect(steps.every((rows) => rows > 0)).toBe(true)
      expect(steps.at(-1)!).toBeLessThan(steps[0]!)
    })

    it("stops at the next press", () => {
      drag(50, 400, 100, 5, 10)
      surface.dispatchEvent(touch("touchstart", [{ x: 50, y: 50 }], 100))
      expect(frames).toEqual([])
    })
  })

  it("lets a slow drag stop where the finger lifts", () => {
    drag(50, 300, 280, 10, 100)
    expect(frames).toEqual([])
  })

  it("takes no touch once undone", () => {
    undo()
    drag(50, 300, 100)
    expect(moved).toEqual([])
  })
})

describe("a flick's speed at lift", () => {
  it("is the last stretch's pixels a millisecond, up the screen positive", () => {
    expect(
      liftSpeed([
        { y: 500, at: 0 },
        { y: 300, at: 100 },
        { y: 260, at: 140 },
        { y: 200, at: 180 },
      ]),
    ).toBe((300 - 200) / 80)
  })
  it("is none for a finger that hasn't moved in time", () => {
    expect(liftSpeed([])).toBe(0)
    expect(liftSpeed([{ y: 10, at: 5 }])).toBe(0)
  })
})

describe("a flick's steps", () => {
  it("slow each frame until they fall under the stopping speed", () => {
    const steps = flickSteps(2, 16)
    expect(steps[0]).toBe(32)
    expect(steps.every((step, index) => index === 0 || step < steps[index - 1]!)).toBe(true)
    expect(steps.at(-1)! / 16).toBeGreaterThanOrEqual(0.02)
  })
  it("go the other way for a flick down the screen", () => {
    expect(flickSteps(-1, 16).every((step) => step < 0)).toBe(true)
  })
  it("are none for a finger that stopped", () => {
    expect(flickSteps(0.01, 16)).toEqual([])
  })
})

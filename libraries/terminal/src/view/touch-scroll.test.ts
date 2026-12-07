import { afterEach, beforeEach, describe as context, describe, expect, it, vi } from "vitest"

import { flickOn, liftSpeed, touchScroll } from "./touch-scroll.js"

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
// The program's wheel turns, as the screen was asked for them.
let wheels: WheelEventInit[]
// The rows the scrollback moved by, each time; the program takes the wheel instead once
// `program` is set, and the scrollback has room only the ways `room` says.
let moved: number[]
let program: boolean
let room: { down: boolean; up: boolean }
let frames: FrameRequestCallback[]
let undo: () => void
beforeEach(() => {
  surface = document.createElement("div")
  document.body.append(surface)
  wheels = []
  frames = []
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((frame) => frames.push(frame))
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {
    frames = []
  })
  moved = []
  program = false
  room = { down: true, up: true }
  undo = touchScroll(surface, {
    rowHeight: () => 20,
    takesWheel: () => program,
    room: (direction) => (direction > 0 ? room.down : room.up),
    scrollLines: (rows) => void moved.push(rows),
    wheel: (turn) => void wheels.push(turn),
  })
})
afterEach(() => {
  undo()
  surface.remove()
  vi.restoreAllMocks()
})

// A finger pressed at (x, y0), moved to y1 in `steps` steps `ms` apart, and lifted `rest` ms
// after its last move.
const drag = (x: number, y0: number, y1: number, steps = 5, ms = 40, rest = 0): Event[] => {
  const moves = Array.from({ length: steps }, (_, step) =>
    touch("touchmove", [{ x, y: y0 + ((y1 - y0) * (step + 1)) / steps }], (step + 1) * ms),
  )
  const events = [
    touch("touchstart", [{ x, y: y0 }], 0),
    ...moves,
    touch("touchend", [], steps * ms + rest),
  ]
  events.forEach((event) => surface.dispatchEvent(event))
  return moves
}
const scrolled = (): number => moved.reduce((sum, rows) => sum + rows, 0)
// Runs the flick's frames `frameMs` apart until it stops.
const flickAll = (frameMs = 16): void => {
  for (let now = 0, guard = 0; frames.length > 0 && guard < 1000; guard++, now += frameMs)
    frames.shift()!(now)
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

    it("goes as far at any frame rate", () => {
      drag(50, 400, 100, 5, 10)
      const dragged = scrolled()
      flickAll(16)
      const at60 = scrolled() - dragged
      moved = []
      drag(50, 400, 100, 5, 10)
      flickAll(8)
      expect(Math.abs(scrolled() - dragged - at60)).toBeLessThanOrEqual(2)
    })

    it("stops at the next press, whose tap lands nowhere", () => {
      drag(50, 400, 100, 5, 10)
      surface.dispatchEvent(touch("touchstart", [{ x: 50, y: 50 }], 100))
      expect(frames).toEqual([])
      const lift = touch("touchend", [], 150)
      surface.dispatchEvent(lift)
      expect(lift.defaultPrevented).toBe(true)
    })
  })

  it("lets the next tap land once the flick is over", () => {
    drag(50, 400, 100, 5, 10)
    flickAll()
    surface.dispatchEvent(touch("touchstart", [{ x: 50, y: 50 }], 5000))
    const lift = touch("touchend", [], 5050)
    surface.dispatchEvent(lift)
    expect(lift.defaultPrevented).toBe(false)
  })

  it("lets a slow drag stop where the finger lifts", () => {
    drag(50, 300, 280, 10, 100)
    expect(frames).toEqual([])
  })

  it("stops where a finger held still before lifting, however fast it went", () => {
    drag(50, 400, 100, 5, 10, 2000)
    expect(frames).toEqual([])
  })

  it("never runs a program's wheel turns on past the finger", () => {
    program = true
    drag(50, 400, 100, 5, 10)
    expect(frames).toEqual([])
  })

  it("never runs a short, quick swipe on as a program's wheel turns", () => {
    program = true
    surface.dispatchEvent(touch("touchstart", [{ x: 50, y: 300 }], 0))
    surface.dispatchEvent(touch("touchmove", [{ x: 50, y: 294 }], 10))
    surface.dispatchEvent(touch("touchmove", [{ x: 50, y: 286 }], 20))
    surface.dispatchEvent(touch("touchend", [], 25))
    flickAll()
    expect(wheels).toEqual([])
  })

  context("where the scrollback is at its end the way the finger goes", () => {
    it("leaves the drag to the page, as a grid around the terminal scrolls on", () => {
      room = { down: false, up: true }
      const moves = drag(50, 300, 100)
      expect(moved).toEqual([])
      expect(moves.every((move) => !move.defaultPrevented)).toBe(true)
    })

    it("still scrolls the other way", () => {
      room = { down: false, up: true }
      drag(50, 100, 300, 5, 100)
      expect(scrolled()).toBe(-10)
    })
  })

  it("stops a flick at a key, as the screen follows typing to the bottom", () => {
    drag(50, 400, 100, 5, 10)
    expect(frames).toHaveLength(1)
    surface.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }))
    expect(frames).toEqual([])
  })

  it("leaves a drag in a frame to what the frame doesn't take, such as a chat in it", () => {
    undo()
    const chat = surface.appendChild(document.createElement("div"))
    undo = touchScroll(
      surface,
      {
        rowHeight: () => 20,
        takesWheel: () => false,
        room: () => true,
        scrollLines: (rows) => void moved.push(rows),
        wheel: () => {},
      },
      (target) => target !== chat,
    )
    chat.dispatchEvent(touch("touchstart", [{ x: 50, y: 300 }], 0))
    const move = touch("touchmove", [{ x: 50, y: 100 }], 100)
    chat.dispatchEvent(move)
    expect(moved).toEqual([])
    expect(move.defaultPrevented).toBe(false)
  })

  it("leaves a press on the emulator's scrollbar to it", () => {
    const bar = document.createElement("div")
    bar.className = "scrollbar vertical"
    surface.append(bar)
    bar.dispatchEvent(touch("touchstart", [{ x: 50, y: 300 }], 0))
    const along = touch("touchmove", [{ x: 50, y: 200 }], 30)
    bar.dispatchEvent(along)
    expect(moved).toEqual([])
    expect(along.defaultPrevented).toBe(false)
  })

  it("takes no touch once undone", () => {
    undo()
    drag(50, 300, 100)
    expect(moved).toEqual([])
  })
})

describe("a flick's speed at lift", () => {
  const stretch = [
    { y: 500, at: 0 },
    { y: 300, at: 100 },
    { y: 260, at: 140 },
    { y: 200, at: 180 },
  ]
  it("is the last stretch's pixels a millisecond, up the screen positive", () => {
    expect(liftSpeed(stretch, 190)).toBe((300 - 200) / 80)
  })
  it("is none for a finger held still before it lifted", () => {
    expect(liftSpeed(stretch, 400)).toBe(0)
  })
  it("is none for a finger that hasn't moved in time", () => {
    expect(liftSpeed([], 0)).toBe(0)
    expect(liftSpeed([{ y: 10, at: 5 }], 5)).toBe(0)
  })
})

describe("a flick going on", () => {
  it("goes its speed for the time, and keeps less of it", () => {
    const step = flickOn(2, 16)
    expect(step.distance).toBe(32)
    expect(step.speed).toBeLessThan(2)
    expect(step.speed).toBeGreaterThan(0)
  })
  it("goes the other way for a flick down the screen", () => {
    expect(flickOn(-1, 16).distance).toBeLessThan(0)
  })
  it("stops once it has slowed below the stopping speed", () => {
    expect(flickOn(0.0201, 16).speed).toBe(0)
  })
})

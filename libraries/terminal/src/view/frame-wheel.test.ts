import { afterEach, beforeEach, describe as context, describe, expect, it } from "vitest"

import { frameWheel } from "./frame-wheel.js"

let frame: HTMLDivElement
let screenElement: HTMLDivElement
let aside: HTMLDivElement
// What the screen was asked for: rows the scrollback moved by, and the program's wheel turns.
let moved: number[]
let turns: WheelEventInit[]
let program: boolean
let room: { down: boolean; up: boolean }
// The row at the top of the screen, and a row's height as laid out.
let top: number
let line: number
let undo: () => void
beforeEach(() => {
  frame = document.createElement("div")
  screenElement = frame.appendChild(document.createElement("div"))
  aside = frame.appendChild(document.createElement("div"))
  document.body.append(frame)
  moved = []
  turns = []
  program = false
  room = { down: true, up: true }
  top = 100
  line = 25
  undo = frameWheel(
    frame,
    {
      lineHeight: () => line,
      takesWheel: () => program,
      top: () => top,
      room: (direction) => (direction > 0 ? room.down : room.up),
      scrollLines: (rows) => {
        moved.push(rows)
        top += rows
      },
      wheel: (turn) => void turns.push(turn),
      owns: (target) => target === screenElement,
      sensitivity: () => ({ normal: 1, fast: 5 }),
    },
    (target) => target !== aside,
  )
})
afterEach(() => {
  undo()
  frame.remove()
})

// A wheel turned over `at`, `lines` lines down (up if negative).
const turn = (lines: number, at: Element = frame, init: WheelEventInit = {}): WheelEvent => {
  const event = new WheelEvent("wheel", {
    deltaY: lines,
    deltaMode: 1,
    clientX: 20,
    clientY: 30,
    bubbles: true,
    cancelable: true,
    ...init,
  })
  at.dispatchEvent(event)
  return event
}
const scrolled = (): number => moved.reduce((sum, rows) => sum + rows, 0)

describe("a wheel over the frame around a terminal's screen", () => {
  it("moves the scrollback as far as over the screen, two rows to a notch of 50 pixels", () => {
    const event = turn(3)
    expect(scrolled()).toBe(6)
    expect(event.defaultPrevented).toBe(true)
    turn(-1)
    expect(scrolled()).toBe(4)
  })

  // A turn of `pixels` pixels, as 40 of them are a notch.
  const pixelTurn = (pixels: number, init: WheelEventInit = {}): WheelEvent => {
    const event = new WheelEvent("wheel", {
      deltaY: pixels,
      deltaMode: 0,
      bubbles: true,
      cancelable: true,
      ...init,
    })
    frame.dispatchEvent(event)
    return event
  }

  it("keeps what's left of a row for the next turn, as two-fifths of a row twice is one", () => {
    pixelTurn(8)
    expect(moved).toEqual([])
    pixelTurn(8)
    expect(scrolled()).toBe(1)
  })

  it("rounds to the nearest row as the emulator does, so a notch goes as far as over the text", () => {
    line = 17
    turn(1)
    expect(scrolled()).toBe(3)
    turn(1)
    expect(scrolled()).toBe(6)
  })

  it("drops what's left of a row once the scrollback moved otherwise, as with output", () => {
    pixelTurn(8)
    top = 250
    pixelTurn(8)
    expect(moved).toEqual([])
  })

  it("leaves a turn with Shift held, or more sideways than not, as over the text", () => {
    turn(3, frame, { shiftKey: true })
    turn(1, frame, { deltaX: 5 })
    expect(moved).toEqual([])
  })

  it("goes five times as far with Alt held, as the emulator's fast scroll", () => {
    turn(1, frame, { altKey: true })
    expect(scrolled()).toBe(10)
  })

  context("where the scrollback is at its end the way the wheel turns", () => {
    it("leaves the turn to the page, as a grid around the terminal scrolls on", () => {
      room = { down: false, up: true }
      const event = turn(3)
      expect(moved).toEqual([])
      expect(event.defaultPrevented).toBe(false)
    })
  })

  context("where a program takes the wheel", () => {
    it("turns it as the wheel turned, at the wheel's point", () => {
      program = true
      const event = turn(3)
      expect(turns).toEqual([
        expect.objectContaining({ deltaY: 3, deltaMode: 1, clientX: 20, clientY: 30 }),
      ])
      expect(event.defaultPrevented).toBe(true)
      expect(moved).toEqual([])
    })
  })

  it("leaves a turn over the screen to the emulator, which takes it itself", () => {
    const event = turn(3, screenElement)
    expect(moved).toEqual([])
    expect(event.defaultPrevented).toBe(false)
  })

  it("leaves a turn at what the frame doesn't take, such as a chat in it", () => {
    const event = turn(3, aside)
    expect(moved).toEqual([])
    expect(event.defaultPrevented).toBe(false)
  })

  it("leaves a zoom's turn, with Ctrl or Cmd held, to the view", () => {
    turn(3, frame, { ctrlKey: true })
    turn(3, frame, { metaKey: true })
    expect(moved).toEqual([])
  })

  it("stops once undone", () => {
    undo()
    turn(3)
    expect(moved).toEqual([])
    undo = () => {}
  })
})

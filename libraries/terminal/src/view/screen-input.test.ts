import { describe as context, describe, expect, it } from "vitest"

import { wheelPixels, xtermScreen } from "./screen-input.js"

// An emulator showing 24 rows of `baseY + 24`, at `viewportY`, in `type`'s buffer and `mouse`'s
// tracking, its screen drawn 240px tall at (100, 50) and 400px wide, inside its scrollable
// element, with the strip under its last row outside it.
const emulator = (
  over: {
    viewportY?: number
    baseY?: number
    type?: "normal" | "alternate"
    mouse?: "none" | "x10" | "vt200"
    scrollSensitivity?: number
  } = {},
) => {
  const element = document.createElement("div")
  const scrollable = element.appendChild(document.createElement("div"))
  scrollable.className = "xterm-scrollable-element"
  const screen = scrollable.appendChild(document.createElement("div"))
  screen.className = "xterm-screen"
  const strip = element.appendChild(document.createElement("div"))
  screen.getBoundingClientRect = () =>
    ({ left: 100, top: 50, right: 500, bottom: 290, width: 400, height: 240 }) as DOMRect
  Object.defineProperty(screen, "offsetHeight", { value: 360 })
  const turns: WheelEvent[] = []
  screen.addEventListener("wheel", (event) => turns.push(event))
  const lines: number[] = []
  const xterm = {
    element,
    rows: 24,
    buffer: {
      active: {
        type: over.type ?? "normal",
        viewportY: over.viewportY ?? 0,
        baseY: over.baseY ?? 0,
      },
    },
    modes: { mouseTrackingMode: over.mouse ?? "none" },
    options: { scrollSensitivity: over.scrollSensitivity ?? 1, fastScrollSensitivity: 5 },
    scrollLines: (rows: number) => void lines.push(rows),
  } as unknown as Parameters<typeof xtermScreen>[0]
  return { reach: xtermScreen(xterm), lines, turns, screen, strip }
}

describe("an emulator's screen as a drag or a wheel around it reaches it", () => {
  it("measures a row as drawn, and as laid out", () => {
    const { reach } = emulator()
    expect(reach.rowHeight()).toBe(10)
    expect(reach.lineHeight()).toBe(15)
  })

  it("moves the scrollback in the normal buffer with no program taking the mouse", () => {
    const { reach, lines } = emulator()
    expect(reach.takesWheel()).toBe(false)
    reach.scrollLines(-3)
    expect(lines).toEqual([-3])
  })

  it("gives the wheel to a full-screen program, and to one that takes the mouse", () => {
    expect(emulator({ type: "alternate" }).reach.takesWheel()).toBe(true)
    expect(emulator({ mouse: "vt200" }).reach.takesWheel()).toBe(true)
  })

  it("keeps the wheel for the scrollback where the mouse is tracked as X10's, which has no wheel", () => {
    const { reach, strip } = emulator({ mouse: "x10" })
    expect(reach.takesWheel()).toBe(false)
    expect(reach.owns(strip)).toBe(false)
  })

  it("tells the row at the top of the screen", () => {
    expect(emulator({ viewportY: 42, baseY: 100 }).reach.top()).toBe(42)
  })

  it("has room up the scrollback until its top, and down it until the bottom", () => {
    const bottom = emulator({ viewportY: 100, baseY: 100 }).reach
    expect([bottom.room(-1), bottom.room(1)]).toEqual([true, false])
    const top = emulator({ viewportY: 0, baseY: 100 }).reach
    expect([top.room(-1), top.room(1)]).toEqual([false, true])
    const none = emulator().reach
    expect([none.room(-1), none.room(1)]).toEqual([false, false])
  })

  it("turns the program's wheel over the screen, at the point of it nearest the turn's", () => {
    const { reach, turns } = emulator({ type: "alternate" })
    reach.wheel({ deltaY: 3, deltaMode: 1, clientX: 80, clientY: 400 })
    expect(turns).toHaveLength(1)
    expect(turns[0]).toMatchObject({ deltaY: 3, deltaMode: 1, clientX: 100, clientY: 289 })
    expect(turns[0]!.bubbles).toBe(true)
  })

  context("as to whose a wheel turn is", () => {
    it("leaves one over the screen to the emulator", () => {
      const { reach, screen } = emulator()
      expect(reach.owns(screen)).toBe(true)
    })

    it("takes one under the screen's last row while the scrollback would move", () => {
      const { reach, strip } = emulator()
      expect(reach.owns(strip)).toBe(false)
    })

    it("leaves one anywhere in the emulator to it while a program takes the wheel", () => {
      const { reach, strip } = emulator({ mouse: "vt200" })
      expect(reach.owns(strip)).toBe(true)
    })

    it("takes one outside the emulator, as in the frame's padding", () => {
      const { reach } = emulator({ type: "alternate" })
      expect(reach.owns(document.createElement("div"))).toBe(false)
    })
  })
})

describe("how far a wheel turn moves the scrollback", () => {
  const sensitivity = { normal: 1, fast: 5 }

  it("goes 50 pixels to a notch, as Chrome and Safari tell it", () => {
    expect(
      wheelPixels({ deltaY: 100, deltaMode: 0, altKey: false, wheelDeltaY: -120 }, sensitivity),
    ).toBe(50)
    expect(
      wheelPixels({ deltaY: -100, deltaMode: 0, altKey: false, wheelDeltaY: 120 }, sensitivity),
    ).toBe(-50)
  })

  it("counts a line as a notch, and three of Firefox's", () => {
    expect(wheelPixels({ deltaY: 1, deltaMode: 1, altKey: false }, sensitivity)).toBe(50)
    expect(wheelPixels({ deltaY: 3, deltaMode: 1, altKey: false }, sensitivity, true)).toBe(50)
  })

  it("counts 40 pixels as a notch where nothing else tells", () => {
    expect(wheelPixels({ deltaY: 80, deltaMode: 0, altKey: false }, sensitivity)).toBe(100)
  })

  it("scales by the emulator's sensitivity, and its fast one with Alt held", () => {
    expect(wheelPixels({ deltaY: 1, deltaMode: 1, altKey: false }, { normal: 2, fast: 5 })).toBe(
      100,
    )
    expect(wheelPixels({ deltaY: 1, deltaMode: 1, altKey: true }, sensitivity)).toBe(250)
  })
})

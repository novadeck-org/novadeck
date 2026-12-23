import { createView } from "@novadeck/emulator/browser"
import { afterEach, describe, expect, it } from "vitest"
import { userEvent } from "vitest/browser"

import { linkOptions } from "./links"

const closes: (() => void)[] = []
afterEach(() => closes.splice(0).forEach((close) => close()))

// The key that opens a link where the specs run: on a Mac, a Ctrl-click is a right click.
const mac = navigator.platform.startsWith("Mac")
const key = mac ? "Meta" : "Control"

const cols = 40
const readsMouse = "\x1b[?1003h\x1b[?1006h"

// A terminal that has printed `text`, what a click in it opens, and what its program hears of the
// buttons.
const open = async (text: string) => {
  const element = document.createElement("div")
  element.style.cssText = "width: 600px; height: 200px"
  document.body.append(element)
  const opened: string[] = []
  const heard: string[] = []
  const { terminal, dispose } = createView(element, {
    fontSize: 14,
    fontFamily: "monospace",
    theme: {},
    scrollback: 10,
    links: linkOptions({ platform: mac ? "mac" : "other", open: (url) => opened.push(url) }),
  })
  closes.push(() => {
    dispose()
    element.remove()
  })
  terminal.resize(cols, 6)
  // Moves are heard too; only the left button's presses and releases count here.
  terminal.onData((data) => {
    if (data.startsWith("\x1b[<0;") || data.startsWith("\x1b[<16;")) heard.push(data)
  })
  await new Promise<void>((done) => terminal.write(text, done))
  const screen = element.querySelector<HTMLElement>(".xterm-screen")!
  // Points at the middle of a cell, and waits for xterm to find the link there, if there is one.
  const point = async (col: number, row: number, link = true) => {
    const position = {
      x: ((col + 0.5) * screen.clientWidth) / cols,
      y: ((row + 0.5) * screen.clientHeight) / 6,
    }
    await userEvent.hover(screen, { position })
    await expect.poll(() => terminal.element!.hasAttribute("title")).toBe(link)
    return { position }
  }
  const holding = async (act: () => Promise<void>) => {
    await userEvent.keyboard(`{${key}>}`)
    await act()
    await userEvent.keyboard(`{/${key}}`)
  }
  return { opened, heard, terminal, screen, point, holding }
}

const address = "https://example.com/a"
const hyperlink = `\x1b]8;;${address}\x07the docs\x1b]8;;\x07`

describe("a link in a terminal whose program reads the mouse", () => {
  it.each([
    ["an address", address],
    ["a hyperlink", hyperlink],
  ])("opens %s once, and the program isn't told", async (_kind, text) => {
    const { opened, heard, screen, point, holding } = await open(readsMouse + text)
    const at = await point(3, 0)
    await holding(() => userEvent.click(screen, at))
    expect(opened).toEqual([address])
    expect(heard).toEqual([])
  })

  it("opens once on a double-click", async () => {
    const { opened, heard, screen, point, holding } = await open(readsMouse + address)
    const at = await point(3, 0)
    await holding(() => userEvent.dblClick(screen, at))
    expect(opened).toEqual([address])
    expect(heard).toEqual([])
  })

  it("leaves the program a plain click, and one beside the link", async () => {
    const { opened, heard, screen, point, holding } = await open(readsMouse + address)
    await userEvent.click(screen, await point(3, 0))
    expect(heard).toHaveLength(2)
    const beside = await point(30, 2, false)
    await holding(() => userEvent.click(screen, beside))
    expect(heard).toHaveLength(4)
    expect(opened).toEqual([])
  })

  it.each(["a", ".", "?"])(
    "leaves the program an address its own rows break after %s, which only it knows whole",
    async (last) => {
      const row = `https://example.com/${"a".repeat(cols - 21)}${last}`
      const { opened, heard, screen, point, holding } = await open(
        `${readsMouse}${row}\x1b[2;1Hthe-rest`,
      )
      const at = await point(3, 0)
      await holding(() => userEvent.click(screen, at))
      expect(opened).toEqual([])
      expect(heard).toHaveLength(2)
    },
  )

  it("opens an address that fills its row, with nothing after it", async () => {
    const whole = `https://example.com/${"a".repeat(cols - 20)}`
    const { opened, heard, screen, point, holding } = await open(readsMouse + whole)
    const at = await point(3, 0)
    await holding(() => userEvent.click(screen, at))
    expect(opened).toEqual([whole])
    expect(heard).toEqual([])
  })

  it("opens for the platform's click right after a plain one", async () => {
    const { opened, screen, point } = await open(readsMouse + address)
    await point(3, 0)
    const box = screen.getBoundingClientRect()
    const fire = (type: string, detail: number, held: boolean) =>
      screen.dispatchEvent(
        new MouseEvent(type, {
          clientX: box.left + (3.5 * box.width) / cols,
          clientY: box.top + box.height / 12,
          bubbles: true,
          cancelable: true,
          detail,
          [mac ? "metaKey" : "ctrlKey"]: held,
        }),
      )
    // A platform may count the two as one double-click.
    for (const [detail, held] of [
      [1, false],
      [2, true],
    ] as const) {
      fire("mousedown", detail, held)
      fire("mouseup", detail, held)
    }
    expect(opened).toEqual([address])
  })
})

describe("a link in a terminal whose program doesn't read the mouse", () => {
  it("opens, and clears what was selected", async () => {
    const { opened, terminal, screen, point, holding } = await open(`${address}\r\nother`)
    terminal.select(0, 1, 5)
    const at = await point(3, 0)
    await holding(() => userEvent.click(screen, at))
    expect(terminal.hasSelection()).toBe(false)
    expect(opened).toEqual([address])
  })

  it("opens whole where the terminal wraps it", async () => {
    const long = `https://example.com/${"a".repeat(40)}`
    const { opened, screen, point, holding } = await open(long)
    const at = await point(3, 1)
    await holding(() => userEvent.click(screen, at))
    expect(opened).toEqual([long])
  })
})

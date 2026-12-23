import { createView } from "@novadeck/emulator/browser"
import { afterEach, describe, expect, it } from "vitest"
import { userEvent } from "vitest/browser"

import { linkOptions } from "./links"

const closes: (() => void)[] = []
afterEach(() => closes.splice(0).forEach((close) => close()))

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
    links: linkOptions({ platform: "other", open: (url) => opened.push(url) }),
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
  const ctrl = async (act: () => Promise<void>) => {
    await userEvent.keyboard("{Control>}")
    await act()
    await userEvent.keyboard("{/Control}")
  }
  return { opened, heard, screen, point, ctrl }
}

const address = "https://example.com/a"
const hyperlink = `\x1b]8;;${address}\x07the docs\x1b]8;;\x07`

describe("a link in a terminal whose program reads the mouse", () => {
  it.each([
    ["an address", address],
    ["a hyperlink", hyperlink],
  ])("opens %s once, and the program isn't told", async (_kind, text) => {
    const { opened, heard, screen, point, ctrl } = await open(readsMouse + text)
    const at = await point(3, 0)
    await ctrl(() => userEvent.click(screen, at))
    expect(opened).toEqual([address])
    expect(heard).toEqual([])
  })

  it("opens once on a double-click", async () => {
    const { opened, heard, screen, point, ctrl } = await open(readsMouse + address)
    const at = await point(3, 0)
    await ctrl(() => userEvent.dblClick(screen, at))
    expect(opened).toEqual([address])
    expect(heard).toEqual([])
  })

  it("leaves the program a plain click, and one beside the link", async () => {
    const { opened, heard, screen, point, ctrl } = await open(readsMouse + address)
    await userEvent.click(screen, await point(3, 0))
    expect(heard).toHaveLength(2)
    const beside = await point(30, 2, false)
    await ctrl(() => userEvent.click(screen, beside))
    expect(heard).toHaveLength(4)
    expect(opened).toEqual([])
  })

  it("leaves the program an address its own rows break, which only it knows whole", async () => {
    const long = `https://example.com/${"a".repeat(40)}`
    const rows = `${long.slice(0, cols)}\x1b[2;1H${long.slice(cols)}`
    const { opened, heard, screen, point, ctrl } = await open(readsMouse + rows)
    const at = await point(3, 0)
    await ctrl(() => userEvent.click(screen, at))
    expect(opened).toEqual([])
    expect(heard).toHaveLength(2)
  })
})

describe("a link in a terminal whose program doesn't read the mouse", () => {
  it("opens whole where the terminal wraps it", async () => {
    const long = `https://example.com/${"a".repeat(40)}`
    const { opened, screen, point, ctrl } = await open(long)
    const at = await point(3, 1)
    await ctrl(() => userEvent.click(screen, at))
    expect(opened).toEqual([long])
  })
})

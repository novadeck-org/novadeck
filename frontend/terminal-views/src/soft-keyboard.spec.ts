import "@novadeck/emulator/browser.css"
import { createView } from "@novadeck/emulator/browser"
import { softKeyboard, takeClipboardKeys } from "@novadeck/terminal/view"
import { afterEach } from "vitest"
import { cdp, userEvent } from "vitest/browser"

import { context, describe, expect, it } from "./test"

// An Android keyboard over the real emulator in a real browser: both listen to the one field,
// so only here does it show when a letter reaches the program from each of them.

// The protocol's input commands, which Vitest's own type for the session leaves out.
const session = () =>
  cdp() as unknown as { send: (method: string, params: object) => Promise<unknown> }
const commit = (text: string) => session().send("Input.insertText", { text })
const compose = (text: string) =>
  session().send("Input.imeSetComposition", {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  })

const closers: (() => void)[] = []
afterEach(() => closers.splice(0).forEach((close) => close()))

const open = async (written = "", screenReaderMode = false) => {
  const element = document.createElement("div")
  document.body.append(element)
  const view = createView(element, {
    fontSize: 14,
    fontFamily: "monospace",
    theme: {},
    scrollback: 0,
  })
  const xterm = view.terminal
  xterm.options.screenReaderMode = screenReaderMode
  const keyboard = softKeyboard(xterm, element, true)
  takeClipboardKeys(xterm, () => {}, { platform: "other", edits: keyboard.edits })
  closers.push(() => {
    keyboard.undo()
    view.dispose()
    element.remove()
  })
  const sent: string[] = []
  xterm.onData((data) => sent.push(data))
  await new Promise<void>((done) => xterm.write(written, done))
  xterm.focus()
  return { xterm, element, sent: () => sent.splice(0).join("") }
}

describe("an Android keyboard over the real emulator", () => {
  it("sends a composed word and its correction once", async () => {
    const { sent } = await open()
    for (const text of ["h", "he", "hel", "helo"])
      // eslint-disable-next-line no-await-in-loop -- Each letter follows the one before.
      await compose(text)
    await commit("hello ")
    expect(sent()).toBe("helo\x7flo ")
  })

  context("with a hardware keyboard", () => {
    it.each([false, true])(
      "sends each letter, capital and space once (screen reader: %s)",
      async (screenReader) => {
        const { sent } = await open("", screenReader)
        await userEvent.keyboard("git Add -A x")
        expect(sent()).toBe("git Add -A x")
      },
    )

    it("sends Backspace and Enter once", async () => {
      const { sent } = await open()
      await userEvent.keyboard("ab{Backspace}{Enter}")
      expect(sent()).toBe("ab\x7f\r")
    })
  })

  it("pastes once", async () => {
    const { xterm, sent } = await open()
    const clipboardData = new DataTransfer()
    clipboardData.setData("text/plain", "echo hi")
    xterm.textarea!.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
    )
    // What the browser does with a paste nobody prevented.
    xterm.textarea!.value = "echo hi"
    xterm.textarea!.dispatchEvent(
      new InputEvent("input", { inputType: "insertFromPaste", bubbles: true }),
    )
    expect(sent()).toBe("echo hi")
  })

  it("types after a selection, and erases nothing for it", async () => {
    const { xterm, element, sent } = await open("hello world")
    await userEvent.dblClick(element.querySelector(".xterm-screen")!, {
      position: { x: 20, y: 8 },
    })
    expect(xterm.getSelection()).toBe("hello")
    await commit("y")
    await commit("es")
    expect(sent()).toBe("yes")
  })
})

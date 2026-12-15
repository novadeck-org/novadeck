import { Terminal } from "@novadeck/emulator/browser"
import { afterEach, beforeEach, describe as context, describe, expect, it, vi } from "vitest"

import { editOf, softKeyboard, type SoftKeyboard } from "./soft-keyboard.js"

// What a line holds once `sent` was typed at its end, as a shell reads it.
const lineOf = (sent: readonly string[]): string => {
  let line: string[] = []
  for (const letter of sent.join(""))
    line = letter === "\x7f" ? line.slice(0, -1) : [...line, letter]
  return line.join("")
}

describe("an edit of the field", () => {
  it("types only what was added", () => {
    expect(editOf("hel", "hell")).toEqual({ erase: 0, insert: "l" })
  })

  it("erases only back to where a word changed", () => {
    expect(editOf("say helo", "say hello ")).toEqual({ erase: 1, insert: "lo " })
  })

  it("counts an emoji of several characters as the one letter a person sees", () => {
    expect(editOf("hi 👩‍💻", "hi ")).toEqual({ erase: 1, insert: "" })
  })
})

describe("an on-screen keyboard over a terminal", () => {
  let container: HTMLElement
  let field: HTMLTextAreaElement
  let sent: string[]
  let pasted: string[]
  let keyboard: SoftKeyboard
  // The emulator's own listener on its field, which must hear none of the edits.
  const emulator = vi.fn<(event: Event) => void>()
  const open = (enabled: boolean): void => {
    container = document.createElement("div")
    field = container.appendChild(document.createElement("textarea"))
    document.body.append(container)
    sent = []
    pasted = []
    emulator.mockClear()
    for (const type of ["input", "compositionstart", "compositionend"])
      field.addEventListener(type, emulator, true)
    const xterm: Pick<Terminal, "textarea" | "input" | "paste"> = {
      textarea: field,
      input: (data) => void sent.push(data),
      paste: (data) => void pasted.push(data),
    }
    keyboard = softKeyboard(xterm, container, enabled)
  }
  beforeEach(() => open(true))
  afterEach(() => {
    keyboard.undo()
    container.remove()
  })

  // The keyboard makes the field hold `value`, with its caret at `caret`.
  const edit = (value: string, caret = value.length): void => {
    field.dispatchEvent(new InputEvent("beforeinput", { bubbles: true }))
    field.value = value
    field.setSelectionRange(caret, caret)
    field.dispatchEvent(new InputEvent("input", { bubbles: true }))
  }
  const press = (key: string, init: KeyboardEventInit = {}): boolean =>
    keyboard.edits(new KeyboardEvent("keydown", { key, ...init }))

  it("sends each letter once", () => {
    for (const value of ["h", "he", "hel", "helo"]) edit(value)
    expect(sent).toEqual(["h", "e", "l", "o"])
    expect(emulator).not.toHaveBeenCalled()
  })

  it("puts a picked suggestion in the place of the word", () => {
    for (const value of ["helo", "hello ", "hello wrld", "hello world "]) edit(value)
    expect(lineOf(sent)).toBe("hello world ")
  })

  it("follows a word composed and then corrected", () => {
    field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }))
    for (const value of ["t", "te", "teh", "the"]) edit(value)
    field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }))
    edit("the ")
    expect(lineOf(sent)).toBe("the ")
    expect(emulator).not.toHaveBeenCalled()
  })

  it("keeps the caret after the first letter, where Chrome leaves it before", () => {
    edit("h", 0)
    expect(field.selectionStart).toBe(1)
  })

  it("leaves a key press that is an edit to the field", () => {
    expect(press("Unidentified", { keyCode: 229 })).toBe(true)
    edit("ab")
    expect(press("Backspace")).toBe(true)
    edit("a")
    expect(lineOf(sent)).toBe("a")
  })

  it("gives the emulator a Backspace with nothing typed to take it from", () => {
    expect(press("Backspace")).toBe(false)
  })

  context("when a key goes to the program itself", () => {
    it("starts the field over, so a later correction never reaches into the line before", () => {
      edit("ls")
      expect(press("Enter")).toBe(false)
      expect(field.value).toBe("")
      edit("cd")
      expect(sent).toEqual(["ls", "cd"])
    })

    it("keeps the field for a modifier alone", () => {
      edit("ls")
      expect(press("Shift")).toBe(false)
      expect(field.value).toBe("ls")
    })
  })

  it("sends a line break of the keyboard's as Enter", () => {
    edit("ls")
    edit("ls\n")
    expect(sent).toEqual(["ls", "\r"])
    expect(field.value).toBe("")
  })

  it("pastes several lines at once, so none of them runs", () => {
    edit("one\ntwo")
    expect(pasted).toEqual(["one\ntwo"])
    expect(sent).toEqual([])
  })

  it("starts over at a tap, which may move the program's cursor", () => {
    edit("helo")
    container.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    expect(field.value).toBe("")
  })

  it("leaves a paste to the emulator, which took it already", () => {
    edit("ls")
    field.value = "ls -la"
    field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste" }))
    expect(sent).toEqual(["ls"])
    expect(field.value).toBe("")
  })

  context("when the emulator put selected text in the field", () => {
    it("never erases it from the program's line", () => {
      edit("ls")
      field.value = "selected"
      edit("y")
      expect(sent).toEqual(["ls", "y"])
    })

    it("deletes the program's last letter, and not the selected text", () => {
      field.value = "selected"
      field.dispatchEvent(
        new InputEvent("beforeinput", { bubbles: true, inputType: "deleteContentBackward" }),
      )
      field.dispatchEvent(
        new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }),
      )
      expect(sent).toEqual(["\x7f"])
    })

    it("gives the emulator a Backspace key", () => {
      field.value = "selected"
      expect(press("Backspace")).toBe(false)
      expect(field.value).toBe("")
    })
  })

  context("anywhere but on Android", () => {
    it("leaves every key and edit to the emulator", () => {
      keyboard.undo()
      container.remove()
      open(false)
      edit("h")
      expect(press("Unidentified", { keyCode: 229 })).toBe(false)
      expect(sent).toEqual([])
      expect(emulator).toHaveBeenCalledOnce()
    })
  })
})

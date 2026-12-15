import type { Terminal } from "@novadeck/emulator/browser"

// An Android phone's on-screen keyboard edits text, where a hardware one presses keys: its keys
// all report as 229, and a suggestion or a correction rewrites a word already typed. The
// emulator reads such an edit by taking the field's old text out of its new text, which holds
// only where the edit appends: anything else sends the whole field again. So on Android the field
// is read here: each edit goes to the program as the backspaces and the text that make what it
// was into what it is.

const backspace = "\x7f"

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" })
const lettersOf = (text: string): string[] =>
  Array.from(segmenter.segment(text), ({ segment }) => segment)

// What makes `before` into `after` typed at its end: how many letters to erase, as a person
// counts them, and the text to type then.
export const editOf = (
  before: string,
  after: string,
): { readonly erase: number; readonly insert: string } => {
  const was = lettersOf(before)
  const now = lettersOf(after)
  let same = 0
  while (same < was.length && same < now.length && was[same] === now[same]) same += 1
  return { erase: was.length - same, insert: now.slice(same).join("") }
}

export type SoftKeyboard = {
  // Whether a key press is the field's to take as an edit, and not the emulator's. One that is
  // the emulator's empties the field: what it does to the program's line, the field can't show.
  readonly edits: (event: KeyboardEvent) => boolean
  readonly undo: () => void
}

const modifiers = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "AltGraph", "Fn"])

export const onAndroid = (): boolean => /Android/i.test(navigator.userAgent)

// Reads the emulator's field in `container` for an on-screen keyboard, before the emulator does.
export const softKeyboard = (
  xterm: Pick<Terminal, "textarea" | "input" | "paste">,
  container: HTMLElement,
  enabled = onAndroid(),
): SoftKeyboard => {
  const field = xterm.textarea
  if (!enabled || !field) return { edits: () => false, undo: () => {} }
  // The field as the edit under way found it, and whether its caret was at its end.
  let before = field.value
  let atEnd = true
  const starts = (event: Event): void => {
    if (event.target !== field) return
    before = field.value
    atEnd = field.selectionEnd === before.length
  }
  const edited = (event: Event): void => {
    if (event.target !== field) return
    event.stopPropagation()
    const { erase, insert } = editOf(before, field.value)
    before = field.value
    // Chrome leaves the caret before the first letter typed into an empty field, where the next
    // one would go too.
    if (atEnd && field.selectionEnd !== before.length)
      field.setSelectionRange(before.length, before.length)
    const erased = backspace.repeat(erase)
    if (!/[\r\n]/.test(insert)) {
      if (erased || insert) xterm.input(erased + insert, true)
      return
    }
    // A line's end starts the field over, as the program's line does. Several lines at once, as
    // the keyboard's own clipboard types them, are a paste, which no line of them may run.
    field.value = ""
    if (/^(?:\r\n|\r|\n)$/.test(insert)) return xterm.input(`${erased}\r`, true)
    if (erased) xterm.input(erased, true)
    xterm.paste(insert)
  }
  // The emulator's own reading of a composition would send it a second time.
  const composes = (event: Event): void => {
    if (event.target === field) event.stopPropagation()
  }
  // A tap may move the program's cursor, so what was typed is no longer what's before it.
  const tapped = (): void => {
    field.value = ""
  }
  const compositions = ["compositionstart", "compositionupdate", "compositionend"] as const
  container.addEventListener("beforeinput", starts, true)
  container.addEventListener("input", edited, true)
  container.addEventListener("pointerdown", tapped, true)
  for (const type of compositions) container.addEventListener(type, composes, true)
  return {
    edits: (event) => {
      if (event.type !== "keydown") return false
      if (event.keyCode === 229) return true
      const plain = !event.ctrlKey && !event.altKey && !event.metaKey
      // Backspace takes a letter from the field, whose edit then reaches the program.
      if (event.key === "Backspace" && plain && field.value !== "" && field.selectionEnd > 0)
        return true
      if (!modifiers.has(event.key)) field.value = ""
      return false
    },
    undo: () => {
      container.removeEventListener("beforeinput", starts, true)
      container.removeEventListener("input", edited, true)
      container.removeEventListener("pointerdown", tapped, true)
      for (const type of compositions) container.removeEventListener(type, composes, true)
    },
  }
}

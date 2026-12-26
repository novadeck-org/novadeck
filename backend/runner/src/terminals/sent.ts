import { afterTyped } from "./exits.js"

/**
 * An Enter of the person's outside a dialog, or one Novadeck pressed on their prompt: when it
 * came, and the line it was pressed on as far as the keys told (see `afterTyped`), null where
 * a paste, the history or a caret moved may have changed it.
 */
export type Sent = { readonly at: number; readonly text: string | null }

/** The line the person types, and their Enters whose prompts may still be to go in. */
export type Sending = { readonly line: string | null; readonly enters: readonly Sent[] }

/** How many Enters are kept: a turn left alone may take many that send no prompt. */
const maxEnters = 20

/** What the person sends once their keys reached the terminal `at` then, a bare Enter among them if it `sends`. */
export const afterKeys = (
  sending: Sending | undefined,
  data: string,
  sends: boolean,
  at: number,
): Sending => {
  const { line, enters } = sending ?? { line: "", enters: [] }
  const { typed, entered } = afterTyped(line, data)
  return {
    line: typed,
    enters: sends ? [...enters, { at, text: entered }].slice(-maxEnters) : enters,
  }
}

/** Whether the line is the prompt's: either may hold more before it, as a digit pressed in a picker or an earlier line of the prompt. */
const says = (text: string, prompt: string): boolean =>
  text !== "" && prompt !== "" && (text.endsWith(prompt) || prompt.endsWith(text))

/**
 * When the person sent the prompt whose hook started `by` then: at the first Enter pressed on
 * its words, else the first on words not known, as prompts go in in the order they were sent.
 * An Enter on other words, as a slash command's, sent something else. With it, the Enters
 * left for the prompts after it.
 */
export const sentAt = (
  enters: readonly Sent[],
  prompt: string,
  by: number,
): { readonly at: number | undefined; readonly left: readonly Sent[] } => {
  const words = prompt.trim()
  const before = enters.filter(({ at }) => at <= by)
  const known = before.findIndex(({ text }) => text !== null && says(text.trim(), words))
  const index = known >= 0 ? known : before.findIndex(({ text }) => text === null)
  return index < 0
    ? { at: undefined, left: enters }
    : { at: before[index]!.at, left: enters.slice(index + 1) }
}

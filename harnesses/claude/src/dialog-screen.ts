import { refuse } from "@novadeck/harness-core/dialogs"
import type { AnswerableDialog, DialogRead, KeyStep } from "@novadeck/harness-core/dialogs"
import type { RequestAnswer } from "@novadeck/protocol"

/**
 * What Claude Code's dialogs share on screen (see `dialogs.ts`): the keys that answer them,
 * the rules and option rows they draw, and its input box, whose return says one is gone.
 */

export const Right = "\x1b[C"
export const Down = "\x1b[B"
export const Up = "\x1b[A"
export const Enter = "\r"
export const Escape = "\x1b"
export const CtrlEnd = "\x1b[1;5F"

// The pill's hint depends on the platform, the person's keys and the width (2.1.328's
// bundle; 2.1.341 writes "(ctrl+end) ↓"): "(ctrl+End) ↓" where `scroll:bottom` has its default key, on macOS, where it has
// it too, "· fn+↓ to scroll" (Page Down's key, or the one bound to `scroll:pageDown`) or
// "(click) ↓" with the mouse on, and narrower, " ↓" or nothing after the words. Another key
// in the brackets is one the person bound to `scroll:bottom` instead, where Ctrl+End may do
// nothing, so that pill stays unread, its dialog raw. Unbound, Linux and Windows draw the
// narrow " ↓" at any width: Ctrl+End then does nothing either, and answering from a card
// waits for a dialog that never comes into view. The bare words could be a transcript line's
// end, but the last row is the footer's whenever no pill covers it.
const waitingPill =
  /(?:^|\s)Waiting for your answer(?: \((?:ctrl\+[Ee]nd|click)\) ↓| · .+ to scroll| ↓)?$/

/**
 * Whether Claude Code's fullscreen renderer (`"tui": "fullscreen"`) holds a dialog below
 * the view: one that came while the person had the transcript scrolled up stays out of
 * sight, and only a pill on the last row, "Waiting for your answer (ctrl+End) ↓" (on
 * macOS "Waiting for your answer · fn+↓ to scroll"), over the transcript's last line, says
 * it waits. Ctrl+End scrolls it into view and answers nothing; so do Enter and a digit,
 * taken for the scroll alone. Escape acts on it as ever, declining or denying, and leaves
 * the view where it was (2.1.328, a question and a Bash permission alike,
 * `e2e/probes/fullscreen-scrolled.e2e.ts`).
 */
export const belowView = (rows: readonly string[]): boolean => {
  const last = rows.findLastIndex((each) => each !== "")
  return last >= 0 && waitingPill.test(rows[last]!)
}

/** How long a step waits for the screen to show what the next one needs. */
export const timeoutMs = 3000

/** Text without whitespace and the quote bars, so that wrapping never matters. */
export const flat = (text: string): string => text.replace(/[\s│]+/g, "")

export const rule = /^─+$/
export const dashed = /^╌+$/

// From 2.1.337 a request's dialog offers to report it as unwanted, by a chord the person can
// bind anew (`permissionPrompt:reportUnwanted`, `ctrl+x r` by default, lower case, its first
// key held with ctrl, alt or meta), and says `reported, thanks` once used (2.1.337's bundle; the
// 2026-12-05 parity run's saved dialog). Under a permission's options it ends the footer,
// ` · ctrl+x r to report unwanted prompt`; a dialog with no footer of its own, such as a fetch,
// `Exit plan mode?` or a background subagent's request, sets it at the end of its header row,
// after at least one space, as `<chord> to report unwanted prompt`, `<chord> to report` or
// `reported, thanks`, whichever fits.
// A chord's keys: single letters, the first after at least one modifier's name.
const chord = String.raw`(?:[a-z]{3,}\+)+[a-z](?: (?:[a-z]{3,}\+)*[a-z]){0,3}`
export const reportHint = new RegExp(String.raw`^${chord} to report unwanted prompt$`)
export const reportThanks = "reported, thanks"
const reportAside = new RegExp(
  String.raw` +(?:${chord} to report(?: unwanted prompt)?|reported, thanks)$`,
)

/** A dialog's header row without the report hint set at its end. */
export const withoutReport = (row: string): string => row.replace(reportAside, "")

/** A string with something in it but blanks. */
export const nonBlank = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined

// Words the person types into a field: one line, as the field takes them.
// eslint-disable-next-line no-control-regex -- These are the characters it refuses.
export const typeable = (text: string): boolean => !/[\x00-\x1f\x7f]/.test(text)

/** The key that picks option `n`, which only one digit reaches. */
export const digit = (n: number): string | undefined => (n >= 1 && n <= 9 ? String(n) : undefined)

/** Whether the options' marker sits on row `n`, as a field opening there leaves it. */
export const marked = (rows: readonly string[], row: RegExp, n: number): boolean =>
  rows.some((each) => {
    const match = row.exec(each)
    return match?.[1] === "❯" && Number(match[2]) === n
  })

/**
 * Whether row `n`, highlighted, now starts with `text` (as far as a row shows it): the
 * field's own row, where words typed into it appear, and no other row.
 */
export const landed = (
  rows: readonly string[],
  row: RegExp,
  n: number,
  text: string,
  tick = "",
): boolean => {
  const start = text.trimStart().slice(0, 20)
  return rows.some((each) => {
    const match = row.exec(each)
    return (
      match?.[1] === "❯" &&
      Number(match[2]) === n &&
      match[3]!.startsWith(tick) &&
      match[3]!.slice(tick.length).startsWith(start)
    )
  })
}

// The hint for ctrl+g, which names the editor it opens: Vim, unless EDITOR or VISUAL names
// another, and Notepad on Windows (2.1.287). With its spaces gone, as a narrow screen may wrap
// it: leading a footer, and anywhere in one.
export const editorHintFlat = /^ctrl\+gtoeditin[^·]+·/
export const editorHintWithin = /ctrl\+gtoeditin[^·]/

/**
 * Whether Claude Code's own input box shows, between its rules above the status row: it
 * hides while a dialog is up, so its return is the positive sign a dialog is gone.
 */
export const idle = (rows: readonly string[]): boolean =>
  rows.some((each, at) => {
    if (!each.startsWith("❯") || at === 0) return false
    const before = rows.slice(0, at).findLastIndex((row) => row !== "")
    const after = rows.findIndex((row, index) => index > at && row !== "")
    return before >= 0 && rule.test(rows[before]!) && after >= 0 && rule.test(rows[after]!)
  })

type Option = { readonly n: number; readonly marker: boolean; readonly label: string }

/**
 * Numbered option rows from `from` on, each with its wrapped continuation rows, in the
 * layout `row` reads; what follows them is returned as `rest`. Undefined unless they
 * number 1, 2, … and exactly one is highlighted.
 */
export const numbered = (
  rows: readonly string[],
  from: number,
  row: RegExp,
  continuation: RegExp,
  hint?: RegExp,
): { options: Option[]; rest: string[] } | undefined => {
  const options: Option[] = []
  let index = from
  for (; index < rows.length; index++) {
    const text = rows[index]!
    // The screen leaves blank rows between a dialog's parts.
    if (text === "") continue
    const match = row.exec(text)
    if (match) {
      options.push({ n: Number(match[2]), marker: match[1] === "❯", label: match[3]!.trim() })
    } else if (options.length > 0 && continuation.test(text)) {
      const each = options.pop()!
      options.push({ ...each, label: `${each.label} ${text.trim()}` })
    } else if (options.length > 0 && hint?.test(text)) {
      continue
    } else break
  }
  const rest = rows.slice(index).filter((each) => each !== "")
  const highlighted = options.filter(({ marker }) => marker).length
  if (options.length < 2 || highlighted !== 1) return refuse("screen.numbered.1")
  if (options.some(({ n }, at) => n !== at + 1)) return refuse("screen.numbered.2")
  return { options, rest }
}

/** A `choices` dialog, read from its numbered options. */
type Choices = {
  readonly title: string
  readonly detail: string | null
  readonly options: readonly Option[]
  /** The steps that pick `option`, given the answer; undefined where it can't take it. */
  readonly keys: (
    option: Option,
    answer: RequestAnswer & { type: "choice" },
  ) => readonly KeyStep[] | undefined
  readonly answered: (rows: readonly string[]) => boolean
  /** The option that opens a field for the person's words. */
  readonly field?: number
  /** Options whose words go as the next prompt, once the option is chosen. */
  readonly prompts?: ReadonlySet<number>
  /** Options the screen doesn't have, each a prompt option that presses one it does. */
  readonly emulated?: readonly { id: string; label: string; presses: number }[]
}

export const choices = ({
  title,
  detail,
  options,
  keys,
  answered,
  field,
  prompts = new Set(),
  emulated = [],
}: Choices): DialogRead => {
  const dialog: AnswerableDialog = {
    type: "choices",
    title,
    detail,
    options: [
      ...options.map(({ n, label }) => ({
        id: String(n),
        label,
        text: n === field ? ("field" as const) : prompts.has(n) ? ("prompt" as const) : null,
      })),
      ...emulated.map(({ id, label }) => ({ id, label, text: "prompt" as const })),
    ],
  }
  return {
    dialog,
    keys: (answer) => {
      if (answer.type !== "choice") return undefined
      const copy = emulated.find(({ id }) => id === answer.option)
      const option = options.find(({ n }) => n === (copy ? copy.presses : Number(answer.option)))
      // The words of a prompt option are the driver's to send afterwards.
      if (copy) return option ? keys(option, { ...answer, text: undefined }) : undefined
      if (!option || String(option.n) !== answer.option) return undefined
      return keys(option, prompts.has(option.n) ? { ...answer, text: undefined } : answer)
    },
    answered,
  }
}

/** The keys of an option a digit picks at once, which take no words. */
export const digitKeys: Choices["keys"] = ({ n }, answer) => {
  const key = digit(n)
  return key && answer.text === undefined ? [{ press: key }] : undefined
}

/** Rows' text as the dialog quotes it: without the quote bar a command's rows carry. */
export const quoted = (rows: readonly string[]): string[] =>
  rows.filter((each) => each !== "").map((each) => each.replace(/^ ?(?:│(?: |$))?/, "").trimEnd())

/**
 * Whether `rows` are `expected` as the terminal wrapped it: whitespace collapsed (never
 * stripped), a row break standing for a space where the text has one and for none where
 * it broke a word. Text with a tab is read without its whitespace.
 */
export const wraps = (rows: readonly string[], expected: string): boolean => {
  // A tab draws as however many columns reach its stop, so no row can be held to it.
  if (expected.includes("\t")) return flat(rows.join("")) === flat(expected)
  const want = expected.trim()
  let at = 0
  for (const row of rows.map((each) => each.trim()).filter((each) => each !== "")) {
    if (!want.startsWith(row, at)) return false
    at += row.length
    // A row ends where the terminal wrapped it (at a space, which it drops, or inside a
    // word) or where the text has a line break; whitespace inside a row is the text's.
    at += /^(?: |[ \t]*\n\s*)/.exec(want.slice(at))?.[0].length ?? 0
  }
  return want !== "" && at >= want.length
}

/**
 * Whether `rows` are the end of `expected`: what a dialog taller than the screen leaves there,
 * its top scrolled away. The request's own command is what shows and runs; this only
 * tells that the dialog is that request's, so whitespace, which a terminal redraws, is no
 * part of it.
 */
export const wrapsEnd = (rows: readonly string[], expected: string): boolean => {
  const shown = flat(rows.join(""))
  return shown !== "" && flat(expected).endsWith(shown)
}

/** The ╌-ruled block above `from`: its rows, and the row of its opening rule. */
export const ruled = (
  rows: readonly string[],
  from: number,
): { body: readonly string[]; open: number } | undefined => {
  const close = rows.slice(0, from).findLastIndex((each) => dashed.test(each))
  if (close < 1) return refuse("screen.ruled.1")
  const open = rows.slice(0, close).findLastIndex((each) => dashed.test(each))
  if (open < 1) return refuse("screen.ruled.2")
  return { body: rows.slice(open + 1, close), open }
}

/**
 * A step's wait that holds only once the screen has shown its test for `ms`: for a dialog
 * that handles a key against what it drew before, until it redraws, so a highlight that
 * only just arrived is not yet one a key lands on (see `form-dialog.ts`).
 */
export const settled = (test: (rows: readonly string[]) => boolean, ms = 400) => {
  let since: number | undefined
  return (rows: readonly string[]): boolean => {
    if (!test(rows)) {
      since = undefined
      return false
    }
    since ??= Date.now()
    return Date.now() - since >= ms
  }
}

import type {
  AnswerableDialog,
  DialogRead,
  KeyStep,
  RequestFacts,
} from "@novadeck/harness-core/dialogs"
import { refuse } from "@novadeck/harness-core/dialogs"

/**
 * Grok Build's shell approval (probed 2026-12-16, 2.0.21, ask mode): `Allow Execute?`
 * over the command, then `2 (●) Yes, proceed`, `3 (○) No, reject (type to add feedback)`,
 * and an unnumbered `Yes, and don't ask again` row. A number chooses that row at once.
 * Enter chooses the marked row. Tab walks the rows. The command is a protected write, so
 * the prompt skips a number and offers no "always allow" row (docs/user-guide/03-keyboard-shortcuts.md,
 * 22-permissions-and-safety.md).
 */

type Option = {
  readonly id: string
  readonly number: string | undefined
  readonly label: string
  readonly marked: boolean
}

type Prompt = {
  readonly command: string
  readonly options: readonly Option[]
}

const title = /Allow Execute\?/
const footer = /Tab:next option/
const optionRow = /^(?:(\d+)\s+)?\(([●○])\)\s+(\S.*)$/u

// What keeps turning while the dialog waits: the running mark, a braille spinner, an elapsed
// time and the header's token count and clock. Blanked so two reads of one dialog compare.
const ticking =
  /[◆◇⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]|[⠁-⣿]|\b\d+(?:\.\d+)?s\b|\b\d+(?:\.\d+)?k\b|\b\d{1,2}:\d{2}(?:\s*[AP]M)?\b/gu

/** Rows with the spinner and the counters standing still. */
export const steady = (rows: readonly string[]): readonly string[] =>
  rows.map((row) => row.replace(ticking, " "))

/** The row inside the frame, the left rule removed. */
const inner = (row: string): string => row.replace(/^\s*┃\s*/u, "").replace(/^\s*│\s*/u, "")

const flat = (value: string): string => value.replace(/\s+/g, " ").trim()

const commandOf = (input: unknown): string => {
  const command =
    typeof input === "object" && input !== null ? (input as { command?: unknown }).command : ""
  return typeof command === "string" ? command.trim() : ""
}

const parse = (rows: readonly string[]): Prompt | undefined => {
  const lines = rows.map(inner)
  const ask = lines.findIndex((row) => title.test(row.trim()))
  if (ask < 0) return refuse("permission.title.1")
  const command: string[] = []
  const options: Option[] = []
  let bare = 0
  let foot = false
  for (const row of lines.slice(ask + 1)) {
    const text = row.trimEnd()
    if (footer.test(text)) {
      foot = true
      break
    }
    const option = optionRow.exec(text.trim())
    if (option) {
      const number = option[1]
      const id = number ?? (bare === 0 ? "always" : undefined)
      bare += number ? 0 : 1
      if (!id) return refuse("permission.option.1")
      options.push({
        id,
        number,
        label: option[3]!.trim(),
        marked: option[2] === "●",
      })
      continue
    }
    if (options.length === 0 && text.trim() !== "") command.push(text.trim())
  }
  const shown = command.join(" ")
  if (
    !foot ||
    shown === "" ||
    options.length < 2 ||
    options.filter(({ marked }) => marked).length !== 1
  )
    return refuse("permission.parse.1")
  return { command: shown, options }
}

/** The shell approval on screen, when it is this request's command. */
export const permission = (
  rows: readonly string[],
  request: RequestFacts,
): DialogRead | undefined => {
  if (request.tool !== "run_terminal_command") return refuse("permission.tool.1")
  const command = commandOf(request.input)
  if (command === "") return refuse("permission.command.1")
  const read = parse(rows)
  if (!read || flat(read.command) !== flat(command)) return refuse("permission.command.2")
  const dialog: AnswerableDialog = {
    type: "choices",
    title: "Allow Execute?",
    detail: command,
    options: read.options.map(({ id, label }) => ({ id, label, text: null })),
  }
  return {
    dialog,
    keys: (answer): readonly KeyStep[] | undefined => {
      if (answer.type !== "choice" || answer.text !== undefined) return undefined
      const chosen = read.options.find(({ id }) => id === answer.option)
      if (!chosen) return undefined
      if (chosen.number !== undefined) return [{ press: chosen.number }]
      const from = read.options.findIndex(({ marked }) => marked)
      const to = read.options.indexOf(chosen)
      const steps = (to - from + read.options.length) % read.options.length
      return [...Array.from({ length: steps }, () => ({ press: "\t" }) as const), { press: "\r" }]
    },
    answered: (later) => !later.some((row) => title.test(row)),
  }
}

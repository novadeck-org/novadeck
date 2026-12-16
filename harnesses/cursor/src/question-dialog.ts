import type {
  AnswerableDialog,
  DialogRead,
  KeyStep,
  RequestFacts,
} from "@novadeck/harness-core/dialogs"
import { refuse } from "@novadeck/harness-core/dialogs"
import type { RequestAnswer } from "@novadeck/protocol"

/**
 * Grok Build's question card (`ask_user_question`, probed 2026-12-16, 2.0.21;
 * fixtures/cursor.question.txt): the prompt, then numbered `N (○) label` rows, a `z (○)
 * Type your answer here` free-text row, and `Enter:submit`. Digits pick (or toggle a
 * multi-select); Enter submits or advances. Shift+X dismisses so the person can talk it
 * over as the next prompt (user-guide/03-keyboard-shortcuts.md).
 */

const freeText = "Type your answer here"
const footer = /↑\/↓ navigate|Enter:submit|Enter:select|Shift\+x:dismiss|←\/→ question/i
// Single-select: `1 (○) Blue`. Multi-select: `1 [ ] Auth`. Free text: `z (○) …` or `z [ ] …`.
const optionRow =
  /^(?:(\d+)\s+|\s*([a-z])\s+)(?:\(([●○☑☐])\)|\[([ xX✓])\])\s+(\S.*)$/u
const titleHint = /◆\s+Ask\b|Waiting for answers:/i

type Option = {
  readonly id: string
  readonly key: string
  readonly label: string
  readonly free: boolean
  readonly marked: boolean
}

type Asked = {
  readonly id: string
  readonly header: string | null
  readonly question: string
  readonly multiSelect: boolean
  readonly options: readonly { readonly id: string; readonly label: string }[]
}

type Shown = {
  readonly question: string
  readonly options: readonly Option[]
}

const flat = (value: string): string => value.replace(/\s+/g, " ").trim()

/** The row inside the frame, the left rule removed. */
const inner = (row: string): string => row.replace(/^\s*┃\s*/u, "").replace(/^\s*│\s*/u, "")

const questionsOf = (input: unknown): Asked[] | undefined => {
  const asked = (input as { questions?: unknown } | null)?.questions
  if (!Array.isArray(asked) || asked.length < 1 || asked.length > 8)
    return refuse("question.questionsOf.1")
  const questions: Asked[] = []
  for (const each of asked as unknown[]) {
    const row = (each ?? {}) as Record<string, unknown>
    const id = typeof row.id === "string" ? row.id.trim() : ""
    const prompt =
      typeof row.prompt === "string"
        ? row.prompt
        : typeof row.question === "string"
          ? row.question
          : ""
    if (id === "" || flat(prompt) === "") return refuse("question.questionsOf.2")
    if (!Array.isArray(row.options) || row.options.length < 1 || row.options.length > 15)
      return refuse("question.questionsOf.3")
    const options: Asked["options"][number][] = []
    for (const [at, option] of (row.options as unknown[]).entries()) {
      const item = (option ?? {}) as Record<string, unknown>
      const optionId = typeof item.id === "string" ? item.id.trim() : String(at + 1)
      const label = typeof item.label === "string" ? item.label.trim() : ""
      if (optionId === "" || label === "") return refuse("question.questionsOf.4")
      options.push({ id: optionId, label })
    }
    const multi =
      row.allow_multiple === true || row.multiSelect === true || row.multiple === true
    questions.push({
      id,
      header: id,
      question: prompt.trim(),
      multiSelect: multi,
      options,
    })
  }
  return questions
}

const parse = (rows: readonly string[]): Shown | undefined => {
  const lines = rows.map(inner)
  const start = lines.findIndex((row) => {
    const text = row.trim()
    return text !== "" && !titleHint.test(text) && !optionRow.test(text) && !footer.test(text)
  })
  // Prefer the framed prompt above the first option row.
  const firstOption = lines.findIndex((row) => optionRow.test(row.trim()))
  if (firstOption < 0) return refuse("question.parse.1")
  const promptRows: string[] = []
  let gap = false
  for (let at = firstOption - 1; at >= 0; at -= 1) {
    const text = lines[at]!.trim()
    if (text === "") {
      if (promptRows.length > 0) gap = true
      continue
    }
    if (titleHint.test(text) || footer.test(text) || optionRow.test(text)) break
    // A second block above a blank gap is the Ask/Waiting chrome, not the card prompt.
    if (gap) break
    promptRows.unshift(text)
  }
  if (promptRows.length === 0 && start >= 0 && start < firstOption) {
    promptRows.push(lines[start]!.trim())
  }
  const question = flat(promptRows.join(" "))
  if (question === "") return refuse("question.parse.2")
  const options: Option[] = []
  for (const row of lines.slice(firstOption)) {
    const text = row.trim()
    if (footer.test(text)) break
    if (text === "") continue
    const match = optionRow.exec(text)
    if (!match) {
      if (options.length > 0) break
      continue
    }
    const key = match[1] ?? match[2]!
    const circle = match[3]
    const box = match[4]
    const label = match[5]!.trim()
    const marked =
      circle === "●" || circle === "☑" || (box !== undefined && box.trim() !== "")
    options.push({
      id: key,
      key,
      label,
      free: flat(label) === flat(freeText),
      marked,
    })
  }
  if (options.length < 2 || !options.some(({ free }) => free)) return refuse("question.parse.3")
  return { question, options }
}

const dialogOf = (asked: readonly Asked[]): AnswerableDialog => ({
  type: "questions",
  // Set aside to talk over: the words as the answer on screen through free-text (`z`), then
  // Shift+X dismisses every later question of the call (Escape only parks the scrollback).
  chat: "field",
  questions: asked.map((each) => ({
    id: each.id,
    header: each.header,
    question: each.question,
    options: each.options.map(({ id, label }) => ({ id, label, description: null })),
    multiSelect: each.multiSelect,
    text: true,
  })),
})

/** Whether the screen still shows this call's first question card. */
const showing = (rows: readonly string[], asked: readonly Asked[]): boolean => {
  const read = parse(rows)
  if (!read) return false
  return flat(read.question) === flat(asked[0]!.question)
}

const keysFor = (
  answer: RequestAnswer,
  asked: readonly Asked[],
  shown: Shown,
): readonly KeyStep[] | undefined => {
  if (answer.type === "chat") {
    if (answer.text === undefined || flat(answer.text) === "") return undefined
    const words = answer.text
    const steps: KeyStep[] = [
      { press: "z" },
      { type: words },
      {
        until: (rows) => rows.some((row) => flat(inner(row)).includes(flat(words))),
        timeoutMs: 5_000,
        why: "the typed answer on the free-text row",
      },
      { press: "\r" },
    ]
    // Later questions of the same call: Shift+X declines the whole AskQuestion (probed), so
    // pick the first option on each remaining card to keep the free-text answer of the first.
    for (const [index, each] of asked.slice(1).entries()) {
      steps.push({
        until: (rows) => {
          const now = parse(rows)
          return now !== undefined && flat(now.question) === flat(each.question)
        },
        timeoutMs: 15_000,
        why: `question ${index + 2} shown, to answer`,
      })
      steps.push({ press: "1" })
      steps.push({ press: "\r" })
    }
    return steps
  }
  if (answer.type !== "questions") return undefined
  if (answer.answers.length !== asked.length) return undefined

  const steps: KeyStep[] = []
  for (const [index, each] of asked.entries()) {
    const given = answer.answers.find(({ question }) => question === each.id)
    if (!given) return undefined
    if (index > 0) {
      steps.push({
        until: (rows) => {
          const now = parse(rows)
          return now !== undefined && flat(now.question) === flat(each.question)
        },
        timeoutMs: 15_000,
        why: `question ${index + 1} shown`,
      })
    }
    const onScreen = index === 0 ? shown : undefined
    const free = given.text !== undefined
    if (free) {
      if (given.options.length > 0) return undefined
      const words = given.text!
      steps.push({ press: "z" })
      steps.push({ type: words })
      steps.push({
        until: (rows) => rows.some((row) => flat(inner(row)).includes(flat(words))),
        timeoutMs: 5_000,
        why: "the typed answer on the free-text row",
      })
      steps.push({ press: "\r" })
      continue
    }
    if (given.options.length === 0) return undefined
    if (!each.multiSelect && given.options.length !== 1) return undefined
    for (const optionId of given.options) {
      const at = each.options.findIndex(({ id }) => id === optionId)
      if (at < 0) return undefined
      const key = onScreen
        ? onScreen.options.filter(({ free: isFree }) => !isFree)[at]?.key
        : String(at + 1)
      if (!key || !/^[1-9a-f]$/.test(key)) return undefined
      steps.push({ press: key })
    }
    // Multi-select (and single-select that only marks) need Enter to submit / advance.
    if (each.multiSelect || asked.length > 1 || given.options.length >= 1) {
      steps.push({ press: "\r" })
    }
  }
  return steps
}

/** The question card on screen, when it is this `ask_user_question` call. */
export const questions = (
  rows: readonly string[],
  request: RequestFacts,
): DialogRead | undefined => {
  if (request.kind !== "question") return refuse("question.kind.1")
  if (request.tool !== "ask_user_question" && request.tool !== "AskQuestion")
    return refuse("question.tool.1")
  const asked = questionsOf(request.input)
  if (!asked) return refuse("question.questions.1")
  const shown = parse(rows)
  if (!shown) return refuse("question.questions.2")
  if (flat(shown.question) !== flat(asked[0]!.question)) return refuse("question.questions.3")
  const labels = [
    ...asked[0]!.options.map(({ label }) => flat(label)),
    flat(freeText),
  ]
  const listed = shown.options.map(({ label }) => flat(label))
  if (listed.length !== labels.length) return refuse("question.questions.4")
  if (!listed.every((label, at) => label === labels[at])) return refuse("question.questions.5")

  return {
    dialog: dialogOf(asked),
    keys: (answer) => keysFor(answer, asked, shown),
    answered: (later) => !showing(later, asked),
  }
}

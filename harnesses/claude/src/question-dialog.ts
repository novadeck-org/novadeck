import { refuse } from "@novadeck/harness-core/dialogs"
import type {
  AnswerableDialog,
  DialogRead,
  KeyStep,
  RequestFacts,
} from "@novadeck/harness-core/dialogs"
import { fieldsOf } from "@novadeck/harness-core/fields"
import type { RequestAnswer } from "@novadeck/protocol"

import {
  CtrlEnd,
  digit,
  Down,
  editorHintWithin,
  Enter,
  Escape,
  flat,
  idle,
  landed,
  marked,
  nonBlank,
  Right,
  rule,
  belowView,
  settled,
  timeoutMs,
  typeable,
  Up,
} from "./dialog-screen.js"

/**
 * Claude Code's AskUserQuestion dialog: one question at a time, each a tab once there are
 * several. A digit selects its option and, with several questions, moves to the next one;
 * a multi-select's digits tick and Right moves on; after the last question a review screen
 * takes `1` to submit. "Type something" is the option after the last, whose digit focuses
 * a field that takes the text and Enter once the screen shows it focused. A question with
 * any option previewed has the preview layout, the others among its tabs keep theirs: there
 * digits only move the highlight, arrows and Enter pick, and it has no "Type something".
 */

type Ask = {
  readonly question: string
  readonly header: string
  readonly multiSelect: boolean
  /** Whether any of its options has a preview, which gives the question the preview layout. */
  readonly preview: boolean
  readonly options: readonly {
    readonly label: string
    readonly description: string
    readonly preview: boolean
  }[]
}

/** The questions AskUserQuestion's input asks, when it is one this reads. */
const asks = (input: unknown): Ask[] | undefined => {
  const questions = fieldsOf(input)?.questions
  if (!Array.isArray(questions) || questions.length < 1 || questions.length > 8)
    return refuse("question.asks.1")
  const read: Ask[] = []
  for (const each of questions as unknown[]) {
    const fields = fieldsOf(each)
    const question = nonBlank(fields?.question)
    const header = nonBlank(fields?.header)
    const options = fields?.options
    if (!fields || !question || !header || !Array.isArray(options)) return refuse("question.asks.2")
    if (options.length < 1 || options.length > 16) return refuse("question.asks.3")
    if (fields.multiSelect !== undefined && typeof fields.multiSelect !== "boolean") {
      return refuse("question.asks.4")
    }
    const listed: Ask["options"][number][] = []
    for (const option of options as unknown[]) {
      const choice = fieldsOf(option)
      const label = nonBlank(choice?.label)
      if (!choice || !label) return refuse("question.asks.5")
      const { description = "" } = choice
      if (typeof description !== "string") return refuse("question.asks.6")
      listed.push({ label, description, preview: nonBlank(choice.preview) !== undefined })
    }
    read.push({
      question,
      header,
      multiSelect: fields.multiSelect === true,
      preview: listed.some(({ preview }) => preview),
      options: listed,
    })
  }
  return read
}

const questionFooter = /^Enter to select · (?:↑\/↓|Tab\/Arrow keys) to navigate/
// From 2.1.341 (probed 2026-12-10, fixtures/ask-2-1-341.probe.json) the whole dialog is drawn
// two columns in, its footer in lower case with the keys' hints before Escape's
// (`↑/↓ to navigate · enter to select · esc to cancel`; `←/→ to switch · …` alone where a
// narrow screen drops the first), its header `Ask · Header` or, for several questions,
// `Ask  One ✔   Two   Submit`, and its options end at `Type something else`: no rule and no
// `Chat about this` row, which Escape (declining the questions) replaces. A lone multi-select
// has no tab bar, and its last row, `Submit`, takes Enter.
const modernFooter =
  /^ {2}(?:↑\/↓ to navigate|←\/→ to switch|enter to (?:select|submit|confirm)|space to toggle)(?: · |$)/
const modernBar = /^ {2}Ask {2}(.+?) {3}Submit(?: ✔)?$/
const modernLone = /^ {2}Ask · (.+)$/
const modernOption = /^ {2}(❯| ) (\d+)\. (.+)$/
const modernNext = /^ {2}❯ {4}(?:Next|Submit)$/
const modernAnswer = /^ {2}[^\s:][^:]*: {2,}\S/
const modernScreen = (rows: readonly string[]): boolean =>
  rows.some((each) => modernFooter.test(each))
const optionPattern = (rows: readonly string[]): RegExp =>
  modernScreen(rows) ? modernOption : questionOption
const tabBar = /^←\s+(.+?)\s+✔ Submit\s+→$/
const tabs = /([☐☒]) (.+?)(?=  [☐☒] |$)/g
const loneHeader = /^ ☐ .+$/
const questionOption = /^(❯| ) (\d+)\. (.+)$/
const reviewTitle = "Review your answers"
const readyLine = "Ready to submit your answers?"
const submitRow = /^ {0,2}[❯ ] 1\. Submit answers$/
const cancelRow = /^ {0,2}[❯ ] 2\. Cancel$/
const answerRow = /^\s+→ \S/

const splitStart = /^([❯ ]) {3}(\S.*)$/
const splitNumber = /^ (\d+)\.(\S.*)$/

/**
 * The rows with each previewed option as its layout draws it whole. At some narrow widths
 * Claude Code draws a label that wraps with its number a row down: the marker's row starts
 * the label where the number would stand, and the next row has the number against the
 * label's rest (`❯   Commit merge and` over ` 1.push (Recommended)`; 2.1.329 and 2.1.331,
 * fixtures/narrow-preview.probe.json, at 40, 44, 49 and 52 columns, depending on the labels).
 * Those two rows come back as `❯ 1. Commit merge and` over `    push (Recommended)`, every
 * other row as it is, row for row. A question screen goes through it whatever its layout:
 * no other row of any layout probed starts so, and the options of one without previews are
 * read from the rows as drawn, so at worst it is refused.
 */
const unsplit = (rows: readonly string[]): readonly string[] => {
  let whole: string[] | undefined
  for (let at = 0; at + 1 < rows.length; at++) {
    const start = splitStart.exec(rows[at]!)
    const number = start ? splitNumber.exec(rows[at + 1]!) : null
    if (!start || !number) continue
    whole ??= [...rows]
    whole[at] = `${start[1]} ${number[1]}. ${start[2]}`
    whole[at + 1] = `    ${number[2]}`
    at++
  }
  return whole ?? rows
}

const footerAt = (rows: readonly string[]): number =>
  rows.findLastIndex((each) => questionFooter.test(each) || modernFooter.test(each))

/**
 * Whether a tab shows `header`: whole, or cut to its share of a bar too narrow for every
 * header, ending in `…`. Claude Code gives the open question's tab up to half the room and
 * shares the rest evenly between the others, cutting each to fit (2.1.323 bundle, its tab bar;
 * seen 2026-11-13 at about 50 columns, three headers shown as `Ready PRs`, `Tell +…` and
 * `Codex …`, which no question read as its own).
 */
const tabShows = (name: string, header: string): boolean => {
  if (flat(name) === flat(header)) return true
  if (!name.endsWith("…")) return false
  const shown = flat(name.slice(0, -1))
  return shown !== "" && flat(header).startsWith(shown)
}

/** A question screen's parts, by row: its tab bar or lone header, first option and footer. */
type QuestionScreen = {
  readonly first: number
  readonly footer: number
  /** Whether its header is a tab bar, as several questions or a multi-select have. */
  readonly bar: boolean
  /** Whether it is drawn as from 2.1.341 (see `modernFooter`). */
  readonly modern: boolean
  /** Each tab's header, and whether it is still open (`☐`) rather than answered (`☒`). */
  readonly tabs: readonly { readonly open: boolean; readonly name: string }[]
  /** The rows between the header and the first option, without their quote bar. */
  readonly question: readonly string[]
}

/** The question a screen shows; undefined where the screen is no question's. */
const questionScreen = (drawn: readonly string[]): QuestionScreen | undefined => {
  const rows = unsplit(drawn)
  const footer = footerAt(rows)
  if (footer < 0) return refuse("question.questionScreen.1")
  const modern = modernFooter.test(rows[footer]!)
  const first = rows
    .slice(0, footer)
    .findLastIndex((each) => (modern ? /^ {2}(❯| ) 1\. / : /^(❯| ) 1\. /).test(each))
  if (first < 1) return refuse("question.questionScreen.2")
  // The question takes as many rows as it wraps to, no set number: fixtures/ask.probe.json
  // `ask-preview-mixed` takes seven at 52 columns, and a longer one or a narrower screen
  // more. The dialog's rule above it ends the search, and the rows between must read as
  // its question.
  for (let at = first - 1; at >= 0; at--) {
    const row = rows[at]!
    if (rule.test(row)) return refuse("question.questionScreen.3")
    if (modern) {
      const several = modernBar.exec(row)
      const lone = several ? null : modernLone.exec(row)
      if (!several && !lone) continue
      return {
        first,
        footer,
        bar: several !== null,
        modern,
        tabs: several
          ? several[1]!.split(/ {3}/).map((each) => ({
              open: !each.endsWith(" ✔"),
              name: each.replace(/ ✔$/, ""),
            }))
          : [{ open: true, name: lone![1]! }],
        question: rows
          .slice(at + 1, first)
          .filter((each) => each !== "")
          .map((each) => each.replace(/^ {2}(?:│ ?)?/, "")),
      }
    }
    const bar = tabBar.exec(row)
    if (!bar && !loneHeader.test(row)) continue
    return {
      first,
      footer,
      bar: bar !== null,
      modern,
      tabs: bar
        ? [...bar[1]!.matchAll(tabs)].map((each) => ({ open: each[1] === "☐", name: each[2]! }))
        : [{ open: true, name: row.slice(3) }],
      question: rows
        .slice(at + 1, first)
        .filter((each) => each !== "")
        .map((each) => each.replace(/^│ ?/, "")),
    }
  }
  return refuse("question.questionScreen.4")
}

/** Where a question stands in its dialog: alone, the last of several, or before others. */
type Place = { readonly asked: number; readonly final: boolean }

// Whether a question screen is `ask`'s own: its question is all that stands above its
// options, its header is among the tabs, and its options are its own, read as the first
// question's are.
const showing = (rows: readonly string[], ask: Ask, place: Place): boolean => {
  const shown = questionScreen(rows)
  return (
    shown !== undefined &&
    flat(shown.question.join("")) === flat(ask.question) &&
    shown.tabs.some(({ name }) => tabShows(name, ask.header)) &&
    optionsOf(rows, shown, ask, place) !== undefined
  )
}

/**
 * Whether the screen is the review screen. Through 2.1.326 "Ready to submit your answers?"
 * stood right above its Submit answers and Cancel; 2.1.327 dropped it (its bundle's review
 * screen; the nightly on the latest harnesses, 2026-11-18), so there Submit answers over
 * Cancel says it, under the title or an answer's `→` row. A review of several long questions
 * is taller than a short pane, which scrolls its title away but keeps its answers' last rows
 * above the choices. The highlight may stand on either choice: a digit picks its own.
 */
const reviewing = (rows: readonly string[]): boolean => {
  if (rows.includes(readyLine)) return true
  const submit = rows.findIndex((row) => submitRow.test(row))
  if (submit < 1 || !cancelRow.test(rows[submit + 1] ?? "")) return false
  const above = rows.slice(0, submit)
  return (
    above.includes(reviewTitle) ||
    above.some((row) => answerRow.test(row)) ||
    (modernScreen(rows) && above.some((row) => modernAnswer.test(row)))
  )
}

type OptionRow = { n: number; marker: boolean; text: string; lines: string[] }

/**
 * A row of the preview layout up to the preview's box: the box stands right of the options,
 * its edges the first of these on any row that reaches it.
 */
const beside = (row: string): string => {
  const edge = row.search(/[┌│└├┤┐┘]/)
  const left = edge < 0 ? row : row.slice(0, edge)
  // Below a short box its notes stand beside the options, two spaces or more from them
  // ("  5. Epsilon          Notes: press n to add notes").
  const gap = / {2,}\S/.exec(left.trimStart())
  return gap ? left.slice(0, left.length - left.trimStart().length + gap.index) : left
}

/**
 * The rest of a label that wraps in the preview layout, under its option's text: the label's
 * column is narrow, so "Push and reply (Recommended)" takes two rows even at 120 columns
 * (2.1.323, fixtures/ask.probe.json `ask-preview-mixed`). The box's notes stand further right.
 */
const labelGoesOn = /^ {3,8}\S/

/**
 * The option rows of a question screen, between its first option and its footer, when
 * they are `ask`'s in full and in the layout probed: its options with their descriptions,
 * then Type something, a rule, and Chat about this (or the preview layout's rows); the
 * highlight on one row and not on the free-text field.
 */
const optionsOf = (
  rows: readonly string[],
  { first, footer, modern }: Pick<QuestionScreen, "first" | "footer" | "modern">,
  ask: Ask,
  { asked, final }: Place,
): OptionRow[] | undefined => {
  const { preview } = ask
  const count = ask.options.length
  const entries: OptionRow[] = []
  if (modern) return modernOptions(rows.slice(first, footer), ask, { asked, final })
  let ruledAt = -1
  const drawn = preview ? unsplit(rows) : rows
  for (const whole of drawn.slice(first, footer)) {
    if (whole === "") continue
    if (rule.test(whole)) {
      ruledAt = entries.length
      continue
    }
    // In the preview layout the options stand left of the preview's box.
    const row = preview ? beside(whole) : whole
    const match = questionOption.exec(row)
    if (match) {
      const text = preview ? match[3]!.trimEnd() : match[3]!
      entries.push({ n: Number(match[2]), marker: match[1] === "❯", text, lines: [] })
    } else if (preview && labelGoesOn.test(row) && entries.length > 0 && ruledAt < 0) {
      // A label too long for its column goes on under it.
      entries[entries.length - 1]!.lines.push(row.trim())
    } else if (preview && /^ *$|^ {9,}/.test(row)) {
      // The rest of the preview's box, and its notes.
    } else if (preview && row === "  Chat about this" && ruledAt === entries.length) {
      entries.push({ n: 0, marker: false, text: "Chat about this", lines: [] })
    } else if (!preview && /^ {5,}\S/.test(row) && entries.length > 0) {
      entries[entries.length - 1]!.lines.push(row.trim())
    } else return refuse("question.optionsOf.1")
  }
  if (entries.filter(({ marker }) => marker).length !== 1) return refuse("question.optionsOf.2")

  if (preview) {
    if (entries.length !== count + 1 || entries[count]!.n !== 0)
      return refuse("question.optionsOf.3")
    for (const [at, each] of ask.options.entries()) {
      const entry = entries[at]!
      if (entry.n !== at + 1 || flat([entry.text, ...entry.lines].join("")) !== flat(each.label)) {
        return refuse("question.optionsOf.4")
      }
    }
    if (!rows[first]!.includes("┌")) return refuse("question.optionsOf.5")
  } else {
    if (entries.length !== count + 2 || ruledAt !== count + 1) return refuse("question.optionsOf.6")
    for (const [at, each] of ask.options.entries()) {
      const entry = entries[at]!
      const label = ask.multiSelect ? /^\[ \] (.+)$/.exec(entry.text)?.[1] : entry.text
      if (entry.n !== at + 1 || label !== each.label) return refuse("question.optionsOf.7")
      if (flat(entry.lines.join("")) !== flat(each.description))
        return refuse("question.optionsOf.8")
    }
    const other = entries[count]!
    const chat = entries[count + 1]!
    const typed = ask.multiSelect ? "[ ] Type something" : "Type something."
    if (other.n !== count + 1 || other.text !== typed) return refuse("question.optionsOf.9")
    // The row after "Type something" of a multi-select goes on: to the next question, or
    // to submit the last one.
    const goes = asked === 1 ? ["Submit"] : final ? ["Next", "Submit"] : ["Next"]
    if (!(ask.multiSelect ? goes : [""]).includes(flat(other.lines.join(""))))
      return refuse("question.optionsOf.10")
    if (chat.n !== count + 2 || chat.text !== "Chat about this" || chat.lines.length > 0) {
      return refuse("question.optionsOf.11")
    }
    // With the highlight on the free-text row a digit would be typed into its field.
    if (other.marker) return refuse("question.optionsOf.12")
    // Digits reach one digit's rows; a longer list is beyond what is probed.
    if (count + 2 > 9) return refuse("question.optionsOf.13")
  }

  return entries
}

/**
 * The option rows of a question screen as drawn from 2.1.341: its options with their
 * descriptions, then `Type something else`, and for a multi-select the row that goes on
 * (`Next`, or `Submit` for the last), the highlight on one option and not on the free-text
 * field. A previewed question is not probed there and stays unread.
 */
const modernOptions = (
  shown: readonly string[],
  ask: Ask,
  { asked, final }: Place,
): OptionRow[] | undefined => {
  const count = ask.options.length
  if (ask.preview) return refuse("question.modernOptions.1")
  const entries: OptionRow[] = []
  for (const row of shown) {
    if (row === "") continue
    const match = modernOption.exec(row)
    if (match)
      entries.push({ n: Number(match[2]), marker: match[1] === "❯", text: match[3]!, lines: [] })
    else if (/^ {7,}\S/.test(row) && entries.length > 0) entries.at(-1)!.lines.push(row.trim())
    else return refuse("question.modernOptions.2")
  }
  if (entries.filter(({ marker }) => marker).length !== 1) return refuse("question.modernOptions.3")
  if (entries.length !== count + 1) return refuse("question.modernOptions.4")
  for (const [at, each] of ask.options.entries()) {
    const entry = entries[at]!
    const label = ask.multiSelect ? /^\[ \] (.+)$/.exec(entry.text)?.[1] : entry.text
    if (entry.n !== at + 1 || label !== each.label) return refuse("question.modernOptions.5")
    if (flat(entry.lines.join("")) !== flat(each.description))
      return refuse("question.modernOptions.6")
  }
  const other = entries[count]!
  const typed = ask.multiSelect ? "[ ] Type something else" : "Type something else"
  if (other.n !== count + 1 || other.text !== typed) return refuse("question.modernOptions.7")
  const goes = asked === 1 ? ["Submit"] : final ? ["Next", "Submit"] : ["Next"]
  if (!(ask.multiSelect ? goes : [""]).includes(flat(other.lines.join(""))))
    return refuse("question.modernOptions.8")
  // With the highlight on the free-text row a digit would be typed into its field.
  if (other.marker) return refuse("question.modernOptions.9")
  if (count + 1 > 9) return refuse("question.modernOptions.10")
  return entries
}

export const questions = (rows: readonly string[], facts: RequestFacts): DialogRead | undefined => {
  if (facts.kind !== "question" || facts.tool !== "AskUserQuestion")
    return refuse("question.questions.1")
  const asked = asks(facts.input)
  if (!asked) return refuse("question.questions.2")
  // A previewed question is probed singly selected only, alone or among other questions,
  // each of which keeps its own layout (2.1.325, fixtures/ask.probe.json `ask-preview-tabs`
  // and `ask-preview-tabs-last`). An option without a preview shows "No preview available"
  // in the box (2.1.323, `ask-preview-mixed`).
  if (asked.some(({ preview, multiSelect }) => preview && multiSelect)) {
    return refuse("question.questions.3")
  }

  const place = { asked: asked.length, final: asked.length === 1 }
  if (belowView(rows)) {
    // What the screen would refuse once shown, the facts refuse here: digits reach only one
    // digit's rows, so a longer list than the shown read takes is no card to offer.
    if (asked.some(({ preview, options }) => !preview && options.length + 2 > 9))
      return refuse("question.questions.11")
    return hidden(asked)
  }
  const shown = questionScreen(rows)
  if (!shown) return refuse("question.questions.4")
  // A lone multi-select question has a tab bar too, for its Submit; a lone single-select
  // question has none.
  // From 2.1.341 only several questions have one.
  if (
    shown.modern
      ? shown.bar !== asked.length > 1
      : shown.bar
        ? asked.length < 2 && !asked[0]!.multiSelect
        : asked.length !== 1
  )
    return refuse("question.questions.5")
  if (shown.tabs.length !== asked.length) return refuse("question.questions.7")
  if (shown.tabs.some(({ open, name }, at) => !open || !tabShows(name, asked[at]!.header))) {
    return refuse("question.questions.8")
  }
  const ask = asked[0]!
  if (shown.question.length === 0 || flat(shown.question.join("")) !== flat(ask.question)) {
    return refuse("question.questions.9")
  }

  const entries = optionsOf(rows, shown, ask, place)
  if (!entries) return refuse("question.questions.10")

  const marker = entries.findIndex((each) => each.marker)
  return {
    dialog: dialogOf(asked),
    keys: (answer) =>
      answer.type === "chat"
        ? shown.modern
          ? [{ press: Escape }]
          : chatKeys(ask.options.length, ask.preview, marker)
        : keysFor(asked, marker, answer, shown.modern),
    answered: answeredOf(ask, place),
  }
}

/** The questions as the person answers them: all the hook said they ask, none of the screen. */
const dialogOf = (asked: readonly Ask[]): AnswerableDialog => ({
  type: "questions",
  // The "Chat about this" row, read in full above: it rejects the questions, tells the
  // model the person wants to clarify them, and the person's words go as the next prompt.
  chat: "prompt",
  questions: asked.map((each, index) => ({
    id: `q${index + 1}`,
    header: each.header,
    question: each.question,
    options: each.options.map(({ label, description }, at) => ({
      id: String(at + 1),
      label,
      description: description === "" ? null : description,
    })),
    multiSelect: each.multiSelect,
    text: !each.preview,
  })),
})

const answeredOf =
  (ask: Ask, place: Place) =>
  (later: readonly string[]): boolean =>
    idle(later) && !reviewing(later) && !(footerAt(later) >= 0 && showing(later, ask, place))

/**
 * The questions held below a fullscreen view the person scrolled up (see `belowView`):
 * the hook's own words are the whole dialog, as a read of the screen gives it, so the card
 * shows what the dialog will. The read only says how to bring it into view: the driver
 * presses `reveal`, reads the dialog shown, and answers with that read's keys; Escape sets
 * it aside where it is, as on a dialog in view.
 */
const hidden = (asked: readonly Ask[]): DialogRead => ({
  dialog: dialogOf(asked),
  reveal: CtrlEnd,
  keys: () => undefined,
  answered: () => false,
})

/**
 * The keys that set the questions aside: the digit of the "Chat about this" row, the one
 * after "Type something"; in the preview layout, which has no digits, arrows down to it
 * and Enter. The words, if any, are the driver's to send as the next prompt.
 */
const chatKeys = (
  count: number,
  preview: boolean,
  marker: number,
): readonly KeyStep[] | undefined => {
  if (!preview) {
    const key = digit(count + 2)
    return key ? [{ press: key }] : undefined
  }
  const steps: KeyStep[] = []
  for (let step = 0; step < count - marker; step++) steps.push({ press: Down })
  steps.push({
    until: settled((rows) => rows.some((each) => each === "❯ Chat about this")),
    timeoutMs,
    why: "the highlight on Chat about this",
  })
  steps.push({ press: Enter })
  return steps
}

const checked = (n: number) => (rows: readonly string[]) =>
  rows.some((each) => {
    const match = optionPattern(rows).exec(each)
    return match !== null && Number(match[2]) === n && match[3]!.startsWith("[✔] ")
  })

// The "Type something" row `n` focused, its field taking words: the footer offers its editor
// then. Read whole, as a narrow screen wraps it ("ctrl+g to edit" / "in Vim" on 52 columns,
// 2.1.322, fixtures/ask.probe.json `k-ask-other-narrow`).
const freeTextFocused = (n: number) => (rows: readonly string[]) => {
  const footer = footerAt(rows)
  return (
    marked(rows, optionPattern(rows), n) &&
    footer >= 0 &&
    editorHintWithin.test(flat(rows.slice(footer).join("")))
  )
}

const keysFor = (
  asked: readonly Ask[],
  marker: number,
  answer: RequestAnswer,
  modern: boolean,
): readonly KeyStep[] | undefined => {
  if (answer.type !== "questions" || answer.answers.length !== asked.length) return undefined
  // Several questions, or a multi-select, end on a review screen that takes 1 to submit.
  // From 2.1.341 a lone multi-select ends on its own Submit row instead.
  const reviewed = asked.length > 1 || (asked[0]!.multiSelect && !modern)
  const steps: KeyStep[] = []
  for (const [index, ask] of asked.entries()) {
    const given = answer.answers.filter(({ question }) => question === `q${index + 1}`)
    if (given.length !== 1) return undefined
    const { options, text } = given[0]!
    const picked = options.map((id) => ask.options.findIndex((_, at) => String(at + 1) === id))
    if (picked.some((at) => at < 0) || new Set(picked).size !== picked.length) return undefined
    const count = ask.options.length

    if (ask.preview) {
      // Digits only move the highlight here: arrows to the option, then Enter. The highlight
      // starts where the read saw it on the first question, on the first row after.
      if (text !== undefined || picked.length !== 1) return undefined
      const target = picked[0]!
      const start = index === 0 ? marker : 0
      for (let step = 0; step < Math.abs(target - start); step++) {
        steps.push({ press: target > start ? Down : Up })
      }
      steps.push({
        until: (rows) => marked(unsplit(rows), optionPattern(rows), target + 1),
        timeoutMs,
        why: `the highlight on option ${target + 1}`,
      })
      steps.push({ press: Enter })
    } else if (ask.multiSelect) {
      if (picked.length < 1 && text === undefined) return undefined
      if (text !== undefined && !typeable(text)) return undefined
      for (const at of picked) {
        const key = digit(at + 1)
        if (!key) return undefined
        steps.push({ press: key })
        steps.push({ until: checked(at + 1), timeoutMs, why: `option ${at + 1} ticked` })
      }
      if (text === undefined && modern && asked.length === 1) {
        // Digits tick without moving the highlight: arrows down to the row that goes on.
        for (let step = 0; step < count + 1 - marker; step++) steps.push({ press: Down })
        steps.push({
          until: (rows) => rows.some((each) => modernNext.test(each)),
          timeoutMs,
          why: "the row that goes on highlighted",
        })
        steps.push({ press: Enter })
      } else if (text === undefined) steps.push({ press: Right })
      else {
        // Its digit only ticks the "Type something" row: arrows from where the highlight
        // starts (the read's for the first question, the first row after) focus it, and
        // the text ticks it. Down leaves it for the row that goes on.
        const start = index === 0 ? marker : 0
        for (let step = 0; step < Math.abs(count - start); step++) {
          steps.push({ press: count > start ? Down : Up })
        }
        steps.push({
          until: freeTextFocused(count + 1),
          timeoutMs,
          why: "the free-text row focused",
        })
        steps.push({ type: text })
        steps.push({
          until: (rows) => landed(rows, optionPattern(rows), count + 1, text, "[✔] "),
          timeoutMs,
          why: "the words in the free-text row",
        })
        steps.push({ press: Down })
        steps.push({
          until: (rows) => rows.some((each) => /^(?: {2})?❯ {4}(?:Next|Submit)$/.test(each)),
          timeoutMs,
          why: "the row that goes on highlighted",
        })
        steps.push({ press: Enter })
      }
    } else if (text !== undefined) {
      // The "Type something" row opens a field once the screen shows it focused.
      const key = digit(count + 1)
      if (!key || picked.length > 0 || !typeable(text)) return undefined
      steps.push({ press: key })
      steps.push({ until: freeTextFocused(count + 1), timeoutMs, why: "the free-text row focused" })
      steps.push({ type: text })
      steps.push({
        until: (rows) => landed(rows, optionPattern(rows), count + 1, text),
        timeoutMs,
        why: "the words in the free-text row",
      })
      steps.push({ press: Enter })
    } else {
      const key = picked.length === 1 ? digit(picked[0]! + 1) : undefined
      if (!key) return undefined
      steps.push({ press: key })
    }

    // Several questions: wait for the next one, or for the review screen after the last.
    if (reviewed) {
      const next = asked[index + 1]
      const place = { asked: asked.length, final: index + 1 === asked.length - 1 }
      steps.push({
        // The next question shows with its highlight on its first row, never on a field.
        until: next
          ? (rows) => showing(rows, next, place) && marked(unsplit(rows), optionPattern(rows), 1)
          : reviewing,
        timeoutMs,
        why: next ? `question ${index + 2} shown` : "the review screen",
      })
    }
  }
  if (reviewed) steps.push({ press: "1" })
  return steps
}

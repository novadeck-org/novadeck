import { refuse } from "@novadeck/harness-core/dialogs"
import type { DialogRead, RequestFacts } from "@novadeck/harness-core/dialogs"
import { fieldsOf, type Fields } from "@novadeck/harness-core/fields"

import {
  choices,
  digit,
  digitKeys,
  editorHintFlat,
  Enter,
  flat,
  idle,
  landed,
  marked,
  nonBlank,
  numbered,
  timeoutMs,
  typeable,
  withoutReport,
} from "./dialog-screen.js"

/**
 * Claude Code's ExitPlanMode dialog: "Ready to code?" over a plan it wrote to a file, whose
 * `1` or `2` answers at once and whose `3` opens a field for the feedback; or, for a plan
 * mode left with no plan, the shorter "Exit plan mode?".
 */

// Its title row, which from 2.1.337 may end with the report hint (see `withoutReport`).
const planTitle = /^ {3}Exit plan mode\?$/
const planTitleIs = (row: string): boolean => planTitle.test(withoutReport(row))
const planAsk = "Claude has written up a plan and is ready to execute. Would you like to proceed?"
// The question's last row; a narrow pane wraps it anywhere, so its last word is all this tells.
const planQuestion = /proceed\?$/
const planOption = /^ {3}(❯| ) (\d+)\. (.+)$/
const shortOption = /^ {4}(❯| ) (\d+)\. (.+)$/
const planContinuation = /^ {9,}\S/
const planHint = /^ {8}shift\+tab to approve with this feedback$/
const feedback = "Tell Claude what to change"

const planGone = (later: readonly string[]): boolean =>
  !later.some((each) => planTitleIs(each) || planQuestion.test(each)) && idle(later)

// "Ready to code?", asked at row `at`: the plan's file names this request.
const readyToCode = (
  rows: readonly string[],
  at: number,
  file: string | undefined,
): DialogRead | undefined => {
  const name = file?.split("/").pop()
  if (!name) return refuse("plan.readyToCode.1")
  // The question, as wide as the pane lets it stand or over up to four rows (a Grid tile).
  const want = flat(planAsk)
  const said = (from: number): string =>
    flat(
      rows
        .slice(from, at + 1)
        .map((each) => each.trim())
        .join(" "),
    )
  const spread = [0, 1, 2, 3].some(
    (more) =>
      at - more >= 0 &&
      rows.slice(at - more, at + 1).every((each) => each !== "") &&
      said(at - more) === want,
  )
  if (!spread) return refuse("plan.readyToCode.2")
  const read = numbered(rows, at + 1, planOption, planContinuation, planHint)
  if (!read || read.options.length !== 3 || read.options[2]!.label !== feedback)
    return refuse("plan.readyToCode.3")
  // With the highlight on the field a digit would be typed into it.
  if (read.options[2]!.marker) return refuse("plan.readyToCode.4")
  // The footer wraps with the width; the file is its last word.
  const footer = flat(read.rest.join(""))
  if (!editorHintFlat.test(footer) || !footer.endsWith(flat(name)))
    return refuse("plan.readyToCode.5")
  return choices({
    title: "Ready to code?",
    detail: null,
    options: read.options,
    keys: (option, answer) => {
      if (option.n !== 3) return digitKeys(option, answer)
      const key = digit(option.n)
      const words = answer.text
      if (!key || words === undefined || !typeable(words)) return undefined
      return [
        { press: key },
        {
          until: (later) => marked(later, planOption, 3),
          timeoutMs,
          why: "the feedback field open",
        },
        { type: words },
        {
          until: (later) => landed(later, planOption, 3, words),
          timeoutMs,
          why: "the words in the feedback field",
        },
        { press: Enter },
      ]
    },
    answered: planGone,
    field: 3,
  })
}

// "Exit plan mode?", for no plan and no file.
const exitPlanMode = (
  rows: readonly string[],
  input: Fields,
  file: string | undefined,
): DialogRead | undefined => {
  const at = rows.findLastIndex((each) => planTitleIs(each))
  if (at < 0 || file !== undefined || nonBlank(input.plan) !== undefined)
    return refuse("plan.exitPlanMode.1")
  const says = rows.findIndex((each, index) => index > at && each !== "")
  if (rows[says] !== "    Claude wants to exit plan mode") return refuse("plan.exitPlanMode.2")
  const read = numbered(rows, says + 1, shortOption, planContinuation)
  if (!read || read.options.length !== 2 || read.rest.length > 0)
    return refuse("plan.exitPlanMode.3")
  if (read.options[1]!.label !== "No") return refuse("plan.exitPlanMode.4")
  return choices({
    title: "Exit plan mode?",
    detail: null,
    options: read.options,
    keys: digitKeys,
    answered: planGone,
  })
}

export const plan = (rows: readonly string[], facts: RequestFacts): DialogRead | undefined => {
  if (facts.kind !== "plan" || facts.tool !== "ExitPlanMode") return refuse("plan.plan.1")
  const input = fieldsOf(facts.input)
  if (!input) return refuse("plan.plan.2")
  const file = nonBlank(input.planFilePath)?.replaceAll("\\", "/")
  const asked = rows.findLastIndex((each) => planQuestion.test(each))
  return asked >= 0 ? readyToCode(rows, asked, file) : exitPlanMode(rows, input, file)
}

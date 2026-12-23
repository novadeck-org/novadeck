import { refuse } from "@novadeck/harness-core/dialogs"
import type { AnswerableDialog, DialogRead, RequestFacts } from "@novadeck/harness-core/dialogs"

import { finishedRuns } from "./call-memory.js"
import {
  squash,
  footerAfter,
  only,
  type Option,
  optionsFrom,
  rowsLike,
  rule,
} from "./dialog-screen.js"
import { toolCall } from "./tools.js"

/**
 * Antigravity's confirmations (probed 2026-10-06, 1.2.14; fixtures/ask.probe.json): a
 * command's, "Run this command?", a file write's, "Allow creation of this file?", and a
 * file edit's, "Accept this file edit?". Numbered options, one marked with `>`, which a
 * digit takes at once, with no Enter. The options are read from the screen, never
 * assumed: they differ by tool. The request's call (its PreToolUse, which the decoder
 * keeps for the confirmation) must agree with what the screen shows: the command, or the
 * file.
 */

// A path with its separators as one: on Windows 1.4.3 draws a file's path with `/` where
// its call names it with `\` (seen 2026-10-20, 1.4.3).
const slashed = (path: string): string => path.replaceAll("\\", "/")

// A command's rows as one line: each row trimmed, a row break read as one space, every
// other whitespace as it is, so `> x` is not `>x` nor `a  b` `a b` within a row.
const lined = (text: string): string =>
  text
    .split(/\r?\n/)
    .map((row) => row.trim())
    .filter((row) => row !== "")
    .join(" ")

type Confirmation = {
  readonly question: string
  readonly options: readonly Option[]
  /** What it shows of the call: a command's text, or what stands above the question. */
  readonly shown: string
  readonly command: boolean
  /** A command's rows as drawn (trailing space gone), and the screen's width. */
  readonly drawn?: { readonly rows: readonly string[]; readonly width: number }
  /** A command's tool lines above its heading. */
  readonly history?: string
  /** Whether the whole turn above a command's heading shows, and no other call goes on in it. */
  readonly alone?: boolean
  /** Whether the row that heads a command shows, so what follows it starts with the command. */
  readonly headed?: boolean
  /** The tools a file confirmation's header may name. */
  readonly tools?: readonly string[]
  /** How wide a file confirmation's rule is: where a path too long for its row is cut. */
  readonly width?: number
}

// A tool line, a call's or a spinner's, or a row in the words of one that goes on, and those
// that say nothing against a command being alone: a command's own `Ran`, drawn for one that
// waits too, and calls that only touch a file, so can't start as one does. A subagent's is no
// such line: the commands it runs have none of their own.
const toolLine = /^(?:[●○▸\u2800-\u28ff]|\W*(?:Running|Queued)\b)/
const harmlessLine = /^● (?:Ran|Edit|Edited|Create|Created|Read)\b/

// Whether the rows above a command's heading say that no other call goes on beside it: the
// person's prompt or a rule must show, as rows that scrolled away could hold one, and every
// tool line there must be a harmless one. Any other, `Running` among them, leaves it unknown:
// a call the TUI words some other way must never pass for no call at all.
const aloneInTurn = (lines: readonly string[], heading: number): boolean => {
  const above = lines.slice(0, Math.max(0, heading))
  return (
    above.some((row) => row.startsWith("> ") || rule(row)) &&
    !above.map((row) => row.trim()).some((row) => toolLine.test(row) && !harmlessLine.test(row))
  )
}

// A command's confirmation, or a file's, read in full: from `Requesting permission for:`
// (the command it shows) or from above the question, to its footer.
const confirmation = (rows: readonly string[]): Confirmation | undefined => {
  const lines = rows.map((row) => row.trimEnd())
  const ask = only(rowsLike(lines, /^(Run this command\?|Allow [^?]+\?|Accept this file edit\?)$/))
  if (ask === undefined) return refuse("permission.confirmation.1")
  const options = optionsFrom(lines, ask + 1)
  if (!options || footerAfter(lines, ask + 1) === undefined)
    return refuse("permission.confirmation.2")
  const question = lines[ask]!.trim()
  if (question === "Run this command?") {
    const start = lines.findLastIndex(
      (row, index) => index < ask && row.trim() === "Requesting permission for:",
    )
    // A small screen scrolls that line away, and a command that won't fit its rows.
    const shown = lines
      .slice(start + 1, ask)
      .map((row) => row.trim())
      .join("\n")
      .trim()
    // The tool lines above its heading, which move on as calls run: all that tells one
    // of two identical queued commands from the next (empty where the heading scrolled off).
    const heading = lines.findLastIndex((row, index) => index < start && row.trim() === "Command")
    const history =
      heading < 0
        ? ""
        : lines
            .slice(Math.max(0, heading - 6), heading)
            .filter((row) => row.startsWith("● ") || row.startsWith("○ "))
            .join("\n")
    const drawn = {
      rows: lines.slice(start + 1, ask),
      width: Math.max(0, ...lines.filter(rule).map((row) => row.trim().length)),
    }
    return shown === ""
      ? refuse("permission.confirmation.3")
      : {
          question,
          options,
          shown,
          command: true,
          history,
          alone: aloneInTurn(lines, heading),
          headed: start >= 0,
          drawn,
        }
  }
  // A file's: its header over a rule, then what it shows, down to the question.
  const ruleAt = lines.findLastIndex((row, index) => index < ask && rule(row))
  const header = ruleAt > 0 ? lines[ruleAt - 1]!.trim() : ""
  const tools = toolsByHeader[header]
  if (tools === undefined) return refuse("permission.confirmation.4")
  // Its edit's hint about auto-approval is no part of what it asks.
  const shown = lines
    .slice(ruleAt + 1, ask)
    .filter((row) => !row.trim().startsWith("shift+tab to auto-approve"))
    .join("\n")
    .trim()
  return shown === ""
    ? refuse("permission.confirmation.5")
    : {
        question,
        options,
        shown,
        command: false,
        tools,
        alone: aloneInTurn(lines, ruleAt - 1),
        width: lines[ruleAt]!.trim().length,
      }
}

// The tools each file confirmation's header means (only what was probed): 1.4's, which
// name the file as Path, and the earlier ones, which name it as TargetFile.
const toolsByHeader: { readonly [header: string]: readonly string[] } = {
  // "Allow creation of this file?" (probed 2026-10-20, 1.2.14 and 1.4.3).
  "Create file": ["write_file", "write_to_file"],
  // A line replaced in a file (probed 2026-10-15, 1.2.14 and 1.3.5): "Accept this file edit?".
  "Pending edit": ["edit_file", "replace_file_content"],
}

// A tab as a command's rows draw it (probed 2026-11-06, 1.4.12).
const drawnTab = "    "

// Whether what the screen shows of a command is the call's, all of it.
const sameCommand = (shown: string, command: unknown): boolean => {
  if (typeof command !== "string" || command.trim() === "") return false
  return lined(shown) === lined(command.replaceAll("\t", drawnTab))
}

// What Antigravity's dialog ends a command too tall for it with: a row saying how many it
// hides, or `...` on the last it has room for (probed 2026-11-06, 1.4.12 and 1.5.2).
const hidden = /^⋯ \(\d+ lines? hidden\)$/
const dots = /\.\.\.$/

// What the screen shows of a command it cut short, without the mark that says so; undefined
// for one it shows whole.
const shownStart = (shown: string): string | undefined => {
  const rows = shown.split("\n")
  const last = rows.at(-1)!.trim()
  if (hidden.test(last)) return rows.slice(0, -1).join("\n")
  return dots.test(last) ? shown.replace(dots, "") : refuse("permission.shownStart.1")
}

// Whether a confirmation cut short is `command`'s, by the start it shows.
const sameStart = (read: Confirmation, command: unknown): boolean => {
  const start = shownStart(read.shown)
  if (start === undefined || typeof command !== "string") return false
  const wanted = squash(command)
  const shown = squash(start)
  return shown !== "" && shown.length < wanted.length && wanted.startsWith(shown)
}

// Whether the screen shows `command` row for row: each line of it on its own row, or on
// several where the terminal wrapped it. A break inside a line counts as a wrap only where
// the row was full (the next word would not have fit), so two commands on two rows are never
// read as one wrapped line. Without the screen's width nothing counts as wrapped.
const drawnAs = ({ rows, width }: NonNullable<Confirmation["drawn"]>, command: string): boolean => {
  const trimmedRows = rows.map((row) => ({ text: row.trim(), length: row.length }))
  const first = trimmedRows.findIndex((row) => row.text !== "")
  const last = trimmedRows.findLastIndex((row) => row.text !== "")
  if (first < 0) return false
  const shown = trimmedRows.slice(first, last + 1)
  let at = 0
  for (const line of command
    .trim()
    .split(/\r?\n/)
    .map((each) => each.trim())) {
    if (line === "") {
      if (shown[at]?.text !== "") return false
      at += 1
      continue
    }
    let pos = 0
    let previous: (typeof shown)[number] | undefined
    while (pos < line.length) {
      const row = shown[at]
      if (!row || row.text === "") return false
      if (previous) {
        const spaced = line[pos] === " "
        const word = /^\S+/.exec(row.text)?.[0].length ?? 0
        const full = spaced ? previous.length + 1 + word > width : previous.length >= width
        if (width === 0 || !full) return false
        if (spaced) pos += 1
      }
      if (!line.startsWith(row.text, pos)) return false
      pos += row.text.length
      previous = row
      at += 1
    }
  }
  return at === shown.length
}

// Whether a file confirmation's first row reaches the dialog's edge, where Antigravity cuts it.
const atEdge = (read: Confirmation): boolean =>
  read.width !== undefined && read.shown.split("\n")[0]!.trimEnd().length >= read.width

// A file's row without the counts after its path, as `+1 -1`, and at the dialog's edge without
// what the edge left of them, as `+`.
const pathOf = (row: string, edge: boolean): string =>
  row.replace(edge ? /(\s+[+-]\d+)*\s+[+-]\d*\s*$/ : /(\s+[+-]\d+)+\s*$/, "")

// Whether a file confirmation's first row is the start of `file`, cut at the dialog's edge.
// Antigravity cuts a path too long for its row there, the counts with it, and marks nothing:
// it neither wraps it nor shows the rest, its full diff view showing only the file's folder
// and name (probed 2026-12-06, 1.5.24, fixtures/long-path.probe.json). The start can be
// another file's too, as of a parallel call to the same folder whose dialog shows while this
// one's waits, so it stands for the call's only where no other call goes on beside it.
const cutPath = (read: Confirmation, file: string): boolean => {
  const start = slashed(read.shown.split("\n")[0]!.trimEnd())
  const path = slashed(file)
  if (read.alone !== true || !read.width || start === "" || !path.startsWith(start)) return false
  // A cut on the path's spaces leaves them as blanks, which the row's end drops.
  const blanks = /^ */.exec(path.slice(start.length))![0].length
  return start.length + blanks >= read.width
}

// Whether the screen's confirmation is about the call the request names.
const matches = (read: Confirmation, input: unknown): boolean => {
  const call = toolCall(input)
  if (!call) return false
  if (read.command) {
    const command = call.args.CommandLine
    // Without its first row all that shows could be the end of another: only a mark that
    // says it was cut, and the words the TUI gives it, can stand for it then.
    return (
      call.name === "run_command" &&
      ((read.headed === true && sameCommand(read.shown, command)) || sameStart(read, command))
    )
  }
  // A file's: the header names the call's tool, and the dialog's own first line, between
  // that header and the question, starts with the call's whole path, or is cut where it would.
  const file = fileOf(read, input)
  if (file === undefined || !read.tools?.includes(call.name)) return false
  const line = pathOf(read.shown.split("\n")[0]!, atEdge(read))
  return slashed(squash(line)) === slashed(squash(file)) || cutPath(read, file)
}

// The file a file confirmation's call names.
const fileOf = (read: Confirmation, input: unknown): string | undefined => {
  const args = toolCall(input)?.args
  const file = args?.Path ?? args?.TargetFile
  return !read.command && typeof file === "string" && file.trim() !== "" ? file : undefined
}

// What a file confirmation shows, its row cut at the dialog's edge (the path, or the counts
// after it) shown as the call's whole path.
const fileDetail = (read: Confirmation, input: unknown): string => {
  const file = fileOf(read, input)
  const rest = read.shown.split("\n").slice(1)
  const cut = file !== undefined && (cutPath(read, file) || atEdge(read))
  return cut ? [file, ...rest].join("\n") : read.shown
}

const digit = (number: number): string | undefined => (number <= 9 ? String(number) : undefined)

// Commands run, and commands still waiting, as the tool lines above a command's dialog
// tell: 1.2.14 marks a queued call `○` until it is its turn; 1.3.0 folds the ones that ran
// into `● Ran N commands`. 1.6.3 folds identical ones so before any of them ran, and draws them
// apart, one `Running`, only while one runs (probed 2026-12-24).
const progress = (history: string): { ran: number; waiting: number; running: number } => {
  const rows = history.split("\n")
  const ran = rows.reduce((total, row) => {
    const folded = /^● Ran (\d+) commands? /.exec(row)
    return total + (folded ? Number(folded[1]) : row.startsWith("● Ran (") ? 1 : 0)
  }, 0)
  // `Running`'s dot blinks between `●` and `○`, which says nothing of what waits.
  const waiting = rows.filter((row) => row.startsWith("○ ") && !row.startsWith("○ Running"))
  const running = rows.filter((row) => /^[●○] Running\b/.test(row))
  return { ran, waiting: waiting.length, running: running.length }
}

// Whether the tool lines moved on as an answered command's would: more ran or run, or fewer wait.
// Any other change of them (a redraw, a hint toggled) is nothing.
const progressed = (before: string | undefined, now: string | undefined): boolean => {
  if (!before || !now) return false
  const was = progress(before)
  const is = progress(now)
  return is.ran > was.ran || is.waiting < was.waiting || is.running > was.running
}

const ownCommand = (read: Confirmation, input: unknown): string | undefined => {
  const command = toolCall(input)?.args.CommandLine
  if (!read.command || !read.drawn || typeof command !== "string")
    return refuse("permission.ownCommand.1")
  if (read.headed && drawnAs(read.drawn, command.replaceAll("\t", drawnTab))) return command
  // The status line names no call, so the request's is only the latest: unless nothing else
  // goes on beside it, the dialog may be about another that starts alike, and shows as the
  // TUI words it, cut short and saying so.
  return read.alone === true && sameStart(read, command)
    ? command
    : refuse("permission.ownCommand.2")
}

// How often the request's command ended in its session's turn, as its hooks said.
const ends = ({ session, input }: RequestFacts): number => {
  const command = toolCall(input)?.args.CommandLine
  return session === undefined || typeof command !== "string" ? 0 : finishedRuns(session, command)
}

export const permission = (
  rows: readonly string[],
  request: RequestFacts,
): DialogRead | undefined => {
  const read = confirmation(rows)
  if (!read || !matches(read, request.input)) return refuse("permission.permission.1")
  const keyed = read.options.map(({ number }) => digit(number))
  if (keyed.includes(undefined)) return refuse("permission.permission.2")
  const dialog: AnswerableDialog = {
    type: "choices",
    title: read.question,
    // A command shows as the call runs it, not as the screen drew and wrapped it.
    // Only where the screen shows that very command, row for row: the request is the
    // conversation's latest call, and a parallel call's could read alike once rows join.
    detail: read.command
      ? (ownCommand(read, request.input) ?? read.shown)
      : fileDetail(read, request.input),
    // Its No refuses and ends the turn (probed), so the person's words may follow it as
    // the next prompt, which the driver sends once the dialog is answered.
    options: read.options.map(({ number, label }) => ({
      id: String(number),
      label,
      text: /^No\b/.test(label) ? ("prompt" as const) : null,
    })),
  }
  const endsBefore = ends(request)
  return {
    dialog,
    // A digit acts at once. Its Amend (tab) approves with words, which isn't offered. Words
    // go with the No only, as the prompt after it.
    keys: (answer) => {
      if (answer.type !== "choice") return undefined
      const chosen = read.options.find(({ number }) => String(number) === answer.option)
      if (!chosen || (answer.text !== undefined && !/^No\b/.test(chosen.label))) return undefined
      return [{ press: answer.option }]
    },
    answered: (later) => {
      if (!later.some((row) => row.trim() === read.question)) return true
      // Still up, or another call's, as parallel calls show theirs one at a time.
      const next = confirmation(later)
      if (next === undefined) return false
      if (next.shown !== read.shown || next.question !== read.question) return true
      // Identical queued commands: the first is answered once the tool lines moved on, or its
      // hook said it ended, as 1.6.3 draws nothing of a quick one.
      return progressed(read.history, next.history) || ends(request) > endsBefore
    },
  }
}

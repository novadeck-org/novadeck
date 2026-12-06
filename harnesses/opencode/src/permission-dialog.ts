import type { ScreenText } from "@novadeck/emulator/headless"
import { refuse } from "@novadeck/harness-core/dialogs"
import type {
  AnswerableDialog,
  DialogRead,
  KeyStep,
  RequestFacts,
} from "@novadeck/harness-core/dialogs"

import { blockOf, squash, timeoutMs } from "./dialog-screen.js"

/**
 * opencode's permission dialog (probed 2026-11-22, 1.19.6; fixtures/dialogs.probe.json): in the
 * box's place, `△ Permission required`, a subject row naming the tool (`# Shell command`,
 * `→ Edit notes.txt`, `⚙ Call tool <name>`; a long one wraps onto rows below, see `unwrapped`),
 * what it asks about, then the choices
 * `Allow once   Allow always   Reject` with `ctrl+f fullscreen  ⇆ select  enter confirm` (on a
 * narrow screen that hint has a row of its own). Left and Right move the selection, wrapping, and
 * Enter takes it; a fresh dialog has Allow once selected. Which is selected shows only in colour
 * (its background differs from the other two's), read from `ScreenText.lit`: where a theme lights
 * all three buttons alike (probed from its source, `lucent-orng`; not on the real TUI), the
 * selection can't be told, and the dialog is not read: the cursor, which follows a move late and
 * is parked away from the row at first, tells nothing either (probed 1.19.6). Allow always asks again, `△ Always allow`, listing the
 * patterns `- echo *` with `Confirm   Cancel`, and Enter confirms. Reject needs no second step
 * and stops the turn (the model made no further call). Escape rejects too, so it is never sent
 * to a screen that might not be showing a dialog.
 *
 * What the request's facts are: `tool` is the permission's name (`bash`, `edit`, `read`, `webfetch`,
 * an MCP tool's own), `input` its `permission.asked` event's `patterns`, `metadata`, `always`. The
 * dialog is read only where it agrees with them, as below; any other permission reads as
 * unrecognised.
 */

const heading = /^ *┃  △ Permission required\s*$/
const choices = /^Allow once {2,}Allow always {2,}Reject(?: {2,}.*)?$/

const right = "\x1b[C"
const enter = "\r"
const ctrlF = "\x06"

type Facts = {
  readonly patterns: readonly string[]
  readonly metadata: Record<string, unknown>
  readonly always: readonly string[]
}

const strings = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((each) => typeof each === "string")
    ? (value as string[])
    : undefined

// The request's input, whole or none: an object whose lists are lists of strings.
const factsOf = (input: unknown): Facts | undefined => {
  if (typeof input !== "object" || input === null) return refuse("permission.factsOf.1")
  const { patterns, metadata, always } = input as Record<string, unknown>
  const listed = strings(patterns)
  if (!listed) return refuse("permission.factsOf.2")
  if (typeof metadata !== "object" || metadata === null || Array.isArray(metadata))
    return refuse("permission.factsOf.3")
  return {
    patterns: listed,
    metadata: metadata as Record<string, unknown>,
    always: strings(always) ?? [],
  }
}

type Shown = {
  /** The subject's rows, its icon and words, `→ Edit notes.txt`, then any it wraps onto. */
  readonly subjectRows: readonly string[]
  /** What it asks about, one line per row, its blank rows at either end gone. */
  readonly body: readonly string[]
  /** Which of the three choices is selected, by their order, from the cells lit on their row; undefined where the screen says none or several. */
  readonly selected?: number
  /** Whether it is the fullscreen view (`ctrl+f minimize`), which shows the body whole. */
  readonly fullscreen: boolean
}

const labels = ["Allow once", "Allow always", "Reject"]

// The selected choice: the one text on its row whose cells have a background of their own
// (`ScreenText.lit`), the selected one's against the rest of the row's (probed 2026-11-22, 1.19.6,
// the default theme; the colours are the theme's). None lit, or all three, leaves it unknown.
const selection = (screen: ScreenText | undefined, row: number): number | undefined => {
  // Its gutter is lit too, as the dialog is on a background of its own.
  const lit = screen?.lit?.[row]?.replace(/^\s*┃/, "").trim()
  const found = labels.flatMap((label, at) => (lit === label ? [at] : []))
  return found.length === 1 ? found[0] : undefined
}

const indent = (line: string): number => line.length - line.trimStart().length

// opencode wraps a long subject, or a long line of what it asks about, onto the rows below it
// (probed 2026-12-06, 1.19.6, fixtures/dialogs.probe.json, `permExternal*`): after a `/` or a
// `-`, within a word longer than the row, or at a space, which it leaves out. A subject's
// rows past its first are indented two columns deeper than it; a line of the body goes on at
// the body's own indent. So a subject reads as any of the texts its rows join into, a space at
// each break or none, and the request's facts say which.
const unwrapped = (rows: readonly string[]): string[] =>
  rows
    .slice(1)
    .reduce(
      (texts, row) => texts.flatMap((text) => [`${text}${row}`, `${text} ${row}`]),
      [rows[0] ?? ""],
    )

// The most rows a subject is read across, which keeps its readings (two for each break) few:
// ten rows hold a path of about 450 characters on a 60-column screen, 1,000 on 120 columns.
const subjectRowsAtMost = 10

/**
 * Whether rows drawn show these lines, each wrapped to fit as opencode wraps them: "whole"
 * where they show all of them, "cut" where they stop partway (a view that shows only its
 * first rows, or none), "other" where they show anything else. Compared without spaces, as
 * a break may leave one out.
 */
const wrapsOf = (rows: readonly string[], lines: readonly string[]): "whole" | "cut" | "other" => {
  const wanted = lines.map(squash)
  let line = 0
  let rest = wanted[0] ?? ""
  for (const row of rows.map(squash)) {
    if (line >= wanted.length || row === "" || !rest.startsWith(row)) return "other"
    rest = rest.slice(row.length)
    if (rest === "") {
      line += 1
      rest = wanted[line] ?? ""
    }
  }
  return line === wanted.length ? "whole" : "cut"
}

// The dialog on screen, read in full: its heading, subject, body, choices and hints.
const shownOn = (rows: readonly string[], screen?: ScreenText): Shown | undefined => {
  const block = blockOf(rows, heading)
  if (!block) return refuse("permission.shownOn.1")
  const lines = block.lines.map((line) => line.trim())
  const at = lines.indexOf("△ Permission required")
  const choice = lines.findIndex((line) => choices.test(line))
  if (at < 0 || choice < at + 2 || !lines[at + 1]) return refuse("permission.shownOn.2")
  // The subject's own row, and those indented deeper below it, which it wraps onto.
  const deeper = indent(block.lines[at + 1]!)
  let end = at + 2
  while (end < choice && lines[end] !== "" && indent(block.lines[end]!) > deeper) end += 1
  const subjectRows = lines.slice(at + 1, end)
  if (subjectRows.length > subjectRowsAtMost) return refuse("permission.shownOn.4")
  const hints = lines.slice(choice).join(" ").replaceAll(/ +/g, " ").trim()
  const fullscreen = /ctrl\+f minimize\b/.test(hints)
  if (!/ctrl\+f (?:fullscreen|minimize)\b/.test(hints) || !hints.endsWith("enter confirm"))
    return refuse("permission.shownOn.3")
  // The rows between: blank ones around the body aside, each kept as drawn.
  // A scroll bar, drawn at a row's far end where the body is taller than the view, is no part of it.
  const body = block.lines
    .slice(end, choice)
    .map((line) => line.replace(/ {2,}[█▐▌▀▄]+$/, "").trimEnd())
  while (body.length > 0 && body[0]!.trim() === "") body.shift()
  while (body.length > 0 && body.at(-1)!.trim() === "") body.pop()
  const selected = selection(screen, block.first + choice)
  return { subjectRows, body, fullscreen, ...(selected !== undefined && { selected }) }
}

/** The dialog as one reading of its subject: the text its rows join into. */
type Reading = Shown & {
  /** Its subject, its icon and words: `→ Edit notes.txt`. */
  readonly subject: string
}

// The rows of what it asks about that show anything, without their indent.
const shownRows = (body: readonly string[]): string[] =>
  body.map((row) => row.trim()).filter((row) => row !== "")

// How opencode draws a path (its TUI's path format, 1.19.6, as `Edit`, `Read` and `Access external
// directory` show one): relative to the session's folder where it is in it, else `~` for its home
// folder (`os.homedir()`) and `~/notes.txt` (`~\notes.txt` on Windows) for a path under it, else
// whole. Compared with `/` where Windows names a path with `\`.
const slashed = (path: string): string => path.replaceAll("\\", "/")
const trimmed = (path: string): string => slashed(path).replace(/(?<=.)\/+$/, "")
// A Windows path (a drive's, or a share's), which Windows compares in any case.
const windows = (path: string): boolean => /^(?:[A-Za-z]:[\\/]|\\\\)/.test(path)

// Whether a path drawn under the home folder, `~` or `~/…`, is the very one the request names,
// with the home folder the request's facts know; false for any other, or where they know none.
const atHome = (shown: string, full: string, home: string | undefined): boolean => {
  const tilde = /^~(?:[\\/](.+))?$/.exec(shown)
  if (!tilde || !home) return false
  const path = tilde[1] === undefined ? home : `${trimmed(home).replace(/\/$/, "")}/${tilde[1]}`
  // On Windows opencode finds a path under the home folder whatever the case of either.
  const fold = windows(home) ? (each: string) => each.toLowerCase() : (each: string) => each
  return fold(trimmed(path)) === fold(trimmed(full))
}

// A path as it is drawn against the one the request names: whole, under the home folder, or
// relative to where opencode runs.
const names = (shown: string, full: unknown, home: string | undefined): boolean => {
  if (typeof full !== "string" || shown === "") return false
  if (atHome(shown, full, home)) return true
  const whole = slashed(full)
  const part = slashed(shown)
  return whole === part || whole.endsWith(`/${part}`)
}

type Agreed = { readonly detail: string; readonly cut: boolean }

// What `bash` shows: `# Shell command`, then `$ ` and its command's rows.
const command = (shown: Reading, facts: Facts): Agreed | undefined => {
  const wanted = facts.metadata.command
  if (shown.subject !== "# Shell command" || typeof wanted !== "string" || wanted.trim() === "")
    return refuse("permission.command.1")
  const drawn = squash(shown.body.join("\n"))
  const asked = squash(`$ ${wanted}`)
  if (drawn === asked) return { detail: wanted, cut: false }
  // Both of its views end where their rows do, with no mark (the inline one at 7 rows, the
  // fullscreen one scrolling under a bar), and a script taller than any screen can't be shown
  // whole: a start of the command is the command, as `detail` gives it, where nothing else
  // asks (twin commands alike in their first rows can't be told apart, as on Antigravity).
  return drawn.length > 1 && asked.startsWith(drawn)
    ? { detail: wanted, cut: false }
    : refuse("permission.command.2")
}

// The changed and context lines of a unified diff, without their `+`, `-` or space.
const diffLines = (diff: unknown): string[] =>
  typeof diff === "string"
    ? diff
        .split("\n")
        .slice(4)
        .filter((line) => /^[ +-]/.test(line) && !/^(?:---|\+\+\+)/.test(line))
        .map((line) => squash(line.slice(1)))
        .filter((line) => line !== "")
    : []

// A unified diff's hunks, without its four header lines (`Index:`, `===`, `---`, `+++`).
const hunksOf = (diff: unknown): string | undefined =>
  typeof diff === "string" ? diff.split("\n").slice(4).join("\n").trimEnd() || undefined : undefined

// A diff's lines, as `edit` draws them and as the facts give them, each as its sign and its words
// with no whitespace, a context line's sign `=`: the rows a view shows are the diff's start where
// these are. Its rows are `12 - text`, the number right-aligned, and a long line goes on in rows
// of its own, unnumbered; a scroll bar (`█`, `▀`) ends some rows; and nothing is drawn between two
// hunks (probed 2026-12-06, 1.19.6).
const signed = (sign: string | undefined, words: string): string =>
  `${sign === "+" || sign === "-" ? sign : "="}${squash(words)}`
const diffSigned = (diff: unknown): string | undefined =>
  typeof diff === "string"
    ? diff
        .split("\n")
        .slice(4)
        .filter((line) => /^[ +-]/.test(line) && !/^(?:---|\+\+\+)/.test(line))
        .map((line) => signed(line[0], line.slice(1)))
        .join("")
    : undefined
const drawnSigned = (body: readonly string[]): string =>
  body
    .map((row) => row.replace(/\s+[█▀▄]$/, "").trim())
    .filter((row) => row !== "")
    .map((row) => {
      const numbered = /^\d+(?: ([ +-])(?: (.*))?)?$/.exec(row)
      return numbered ? signed(numbered[1], numbered[2] ?? "") : squash(row)
    })
    .join("")

// What `edit` (a write, a patch too) shows: `→ Edit notes.txt` and the diff, as rows of
// `1 + text`. Its inline view shows the first rows only, with no mark, and its fullscreen view
// scrolls (a `█` bar at the right of its rows) where the diff is taller than the screen, showing
// its first rows, which no key scrolls (probed 2026-12-06, 1.19.6): only a view that reached the
// diff's own last line shows all of it. One cut short is read only where its rows are the start
// of the request's diff, as a script taller than the screen is (see `command`): inline, so that
// Ctrl-F leads to a fullscreen view that reads, and in that view, which can show no more. Its
// detail is the diff as the facts give it, the same in either view, as the read after Ctrl-F must
// be the very dialog the inline view gave (the drawn rows differed, DIALOG_CHANGED).
const edit = (shown: Reading, facts: Facts, home?: string): Agreed | undefined => {
  const subject = /^[→←] Edit (\S.*)$/.exec(shown.subject)
  if (!subject || !names(subject[1]!, facts.metadata.filepath, home))
    return refuse("permission.edit.1")
  if (shown.body.length === 0) return refuse("permission.edit.2")
  const detail = hunksOf(facts.metadata.diff) ?? shown.body.join("\n")
  const last = diffLines(facts.metadata.diff).at(-1)
  if (last === undefined || squash(shown.body.join("\n")).endsWith(last))
    return { detail, cut: false }
  const wanted = diffSigned(facts.metadata.diff)
  const drawn = drawnSigned(shown.body)
  if (!wanted || drawn === "" || !wanted.startsWith(drawn)) return refuse("permission.edit.3")
  return { detail, cut: !shown.fullscreen }
}

// `% WebFetch <url>` over `URL: <url>`.
const webfetch = (shown: Reading, facts: Facts): Agreed | undefined => {
  const url = facts.metadata.url
  if (typeof url !== "string" || url === "") return refuse("permission.webfetch.1")
  if (shown.subject !== `% WebFetch ${url}`) return refuse("permission.webfetch.2")
  return squash(shown.body.join("\n")) === squash(`URL: ${url}`)
    ? { detail: shown.body.join("\n"), cut: false }
    : refuse("permission.webfetch.3")
}

// `→ Read notes.txt` over `Path: notes.txt`, which a long path wraps.
const readFile = (shown: Reading, facts: Facts, home?: string): Agreed | undefined => {
  const subject = /^→ Read (\S.*)$/.exec(shown.subject)
  const path = subject?.[1]
  if (!path) return refuse("permission.readFile.1")
  const drawn = wrapsOf(shownRows(shown.body), [`Path: ${path}`])
  if (drawn === "other") return refuse("permission.readFile.2")
  if (!facts.patterns.some((pattern) => names(path, pattern, home)))
    return refuse("permission.readFile.3")
  // A fullscreen view that cuts it too can show no more: read by the start it shows.
  if (drawn === "cut" && shown.fullscreen && shownRows(shown.body).length === 0)
    return refuse("permission.readFile.4")
  return { detail: path, cut: drawn === "cut" && !shown.fullscreen }
}

// `✱ Glob "*.txt"` and `✱ Grep "line"`, over `Pattern: *.txt`.
const search =
  (word: string) =>
  (shown: Reading, facts: Facts): Agreed | undefined => {
    const pattern = facts.metadata.pattern
    if (typeof pattern !== "string" || pattern === "") return refuse("permission.search.1")
    if (shown.subject !== `✱ ${word} "${pattern}"`) return refuse("permission.search.2")
    return squash(shown.body.join("\n")) === squash(`Pattern: ${pattern}`)
      ? { detail: pattern, cut: false }
      : refuse("permission.search.3")
  }

// `← Access external directory /etc` over `Patterns` and `- /etc/*` rows; a folder under the home
// folder draws as `~/sub`, and the home folder itself as `~`, while its patterns stay whole.
// A long pattern wraps, and its inline view shows only the first rows of the patterns, or none
// (probed 2026-12-06, 1.19.6): its fullscreen view shows them whole where the screen has room.
const external = (shown: Reading, facts: Facts, home?: string): Agreed | undefined => {
  const dir = facts.metadata.parentDir
  const drawn = /^← Access external directory (\S.*)$/.exec(shown.subject)?.[1]
  if (typeof dir !== "string" || !drawn || (drawn !== dir && !atHome(drawn, dir, home)))
    return refuse("permission.external.1")
  const [title, ...listed] = shownRows(shown.body)
  const patterns =
    title === undefined
      ? "cut"
      : title !== "Patterns"
        ? "other"
        : wrapsOf(
            listed,
            facts.patterns.map((pattern) => `- ${pattern}`),
          )
  if (patterns === "other") return refuse("permission.external.2")
  // A fullscreen view that cuts them too can show no more: read by the start it shows.
  if (patterns === "cut" && shown.fullscreen && listed.length === 0)
    return refuse("permission.external.3")
  // The patterns whole, as the request has them: the same in either view, where the runner
  // checks that the dialog a cut view's ctrl+f brings up is the one it read.
  const detail = ["Patterns", "", ...facts.patterns.map((pattern) => `- ${pattern}`)].join("\n")
  return { detail, cut: patterns === "cut" && !shown.fullscreen }
}

// `# General Task` over `◉ Look around`: the subagent's type and its description.
const task = (shown: Reading, facts: Facts): Agreed | undefined => {
  const { description, subagent_type: type } = facts.metadata
  if (typeof description !== "string" || typeof type !== "string")
    return refuse("permission.task.1")
  if (shown.subject.toLowerCase() !== `# ${type} task`.toLowerCase())
    return refuse("permission.task.2")
  return squash(shown.body.join("\n")) === squash(`◉ ${description}`)
    ? { detail: description, cut: false }
    : refuse("permission.task.3")
}

// Any other permission, an MCP tool's among them: `⚙ Call tool <name>` over `Tool: <name>`.
const generic = (shown: Reading, tool: string): Agreed | undefined =>
  shown.subject === `⚙ Call tool ${tool}` && shown.body[0]?.trim() === `Tool: ${tool}`
    ? { detail: shown.body.join("\n"), cut: false }
    : refuse("permission.generic.1")

const agreed = (shown: Reading, request: RequestFacts, facts: Facts): Agreed | undefined => {
  switch (request.tool) {
    case "bash":
      return command(shown, facts)
    case "edit":
      return edit(shown, facts, request.home)
    case "webfetch":
      return webfetch(shown, facts)
    case "read":
      return readFile(shown, facts, request.home)
    case "glob":
      return search("Glob")(shown, facts)
    case "grep":
      return search("Grep")(shown, facts)
    case "external_directory":
      return external(shown, facts, request.home)
    case "task":
      return task(shown, facts)
    default:
      return generic(shown, request.tool)
  }
}

// The second dialog Allow always opens, read in full: the rows of its patterns, from the first
// `- ` row on (a long one wraps onto rows of its own), with Confirm and Cancel below.
const alwaysPatterns = (rows: readonly string[]): string[] | undefined => {
  const block = blockOf(rows, /^ *┃  △ Always allow\s*$/)
  if (!block) return refuse("permission.alwaysPatterns.1")
  const lines = block.lines.map((line) => line.trim())
  const confirm = lines.findIndex((line) => /^Confirm {2,}Cancel\b/.test(line))
  if (confirm < 0) return refuse("permission.alwaysPatterns.2")
  const first = lines.findIndex((line) => line.startsWith("- "))
  return first < 0 || first > confirm ? [] : shownRows(lines.slice(first, confirm))
}

// A wait for the second dialog, with exactly the patterns the request says it would allow.
const confirmShown = (always: readonly string[]): KeyStep => ({
  until: (rows) => {
    const found = alwaysPatterns(rows)
    return (
      found !== undefined &&
      wrapsOf(
        found,
        always.map((pattern) => `- ${pattern}`),
      ) === "whole"
    )
  },
  timeoutMs,
  why: "the Always allow dialog, with the request's patterns",
})

/** Where its dialog is up as the same one: its subject and body, as drawn, are the read's. */
const same = (rows: readonly string[], shown: Shown): boolean => {
  const now = shownOn(rows)
  return (
    now !== undefined &&
    now.subjectRows.join("\n") === shown.subjectRows.join("\n") &&
    squash(now.body.join("\n")) === squash(shown.body.join("\n"))
  )
}

const title = (subject: string): string => subject.replace(/^\S+\s+/, "")

export const permission = (
  rows: readonly string[],
  request: RequestFacts,
  screen?: ScreenText,
): DialogRead | undefined => {
  const shown = shownOn(rows, screen)
  const facts = factsOf(request.input)
  if (!shown || !facts) return refuse("permission.permission.1")
  // The first reading of a wrapped subject that the request's facts agree with.
  let found: (Agreed & { readonly subject: string }) | undefined
  for (const subject of unwrapped(shown.subjectRows)) {
    const agrees = agreed({ ...shown, subject }, request, facts)
    if (agrees) {
      found = { ...agrees, subject }
      break
    }
  }
  if (!found) return refuse("permission.permission.2")
  const dialog: AnswerableDialog = {
    type: "choices",
    title: title(found.subject),
    detail: found.detail,
    // Reject stops the turn, so the person's words may follow it as the next prompt.
    options: [
      { id: "once", label: "Allow once", text: null },
      { id: "always", label: "Allow always", text: null },
      { id: "reject", label: "Reject", text: "prompt" },
    ],
  }
  // Its inline view cut what it asks about: ctrl+f shows it whole, where it is read again.
  if (found.cut) return { dialog, keys: () => undefined, answered: () => false, reveal: ctrlF }
  // Only a selection the screen shows can be moved from: Right wraps, so the presses to a
  // choice depend on where it stands.
  const { selected } = shown
  if (selected === undefined) return refuse("permission.selection.1")
  const moves = (target: number) =>
    Array.from({ length: (target - selected + labels.length) % labels.length }, () => ({
      press: right,
    }))
  return {
    dialog,
    keys: (answer) => {
      if (answer.type !== "choice") return undefined
      if (answer.text !== undefined && answer.option !== "reject") return undefined
      switch (answer.option) {
        case "once":
          return [...moves(0), { press: enter }]
        case "reject":
          return [...moves(2), { press: enter }]
        case "always":
          return facts.always.length === 0
            ? undefined
            : [...moves(1), { press: enter }, confirmShown(facts.always), { press: enter }]
        default:
          return undefined
      }
    },
    answered: (later) => {
      if (alwaysPatterns(later) !== undefined) return false
      return !later.some((row) => heading.test(row)) || !same(later, shown)
    },
  }
}

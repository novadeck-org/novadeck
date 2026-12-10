import { posix, win32 } from "node:path"

import { refuse } from "@novadeck/harness-core/dialogs"
import type { DialogRead, RequestFacts } from "@novadeck/harness-core/dialogs"
import { fieldsOf } from "@novadeck/harness-core/fields"

import {
  choices,
  dashed,
  digitKeys,
  idle,
  nonBlank,
  numbered,
  quoted,
  reportHint,
  reportThanks,
  rule,
  ruled,
  withoutReport,
  wraps,
  wrapsEnd,
} from "./dialog-screen.js"
import { diffIs } from "./diffs.js"

/**
 * Claude Code's permission dialog: "Do you want to …?" over what the tool would do (a
 * command, a fetch, a read, a file's diff, an MCP tool's arguments) and its numbered
 * options, a digit answering at once whatever the highlight. Their count varies with the
 * width (an MCP tool's second option goes at 60 columns), so the digits come from the screen.
 */

// The row each permission's dialog asks its question on.
const permissionTitle = /^ (Do you want to .+\?)$/
const permissionOption = /^ (❯| ) (\d+)\. (.+)$/
const permissionContinuation = /^ {6,}\S/
// The footer, and the hints it adds. While background agents run (a subagent's own request is
// one): how to stop them (2.1.329, 2026-11-22 tour run), cut off with `…` where the row is too
// narrow for all of it (72 and 60 columns, 2026-11-23 probes); enough of it has to show to
// tell it is this one. From 2.1.337, how to report the request as unwanted, after the others,
// only where the whole row fits (so never cut short: gone at 60 columns), and once used,
// `reported, thanks` after `Esc to cancel` instead (see `reportHint`). Each hint at most once.
// From 2.1.341 the footer's words are lower case and swap places: ` tab to amend · esc to cancel`
// (2026-12-10 probes at 120 and 60 columns); where the thanks go there is not seen, so it is
// read after `esc to cancel`, where it follows the hints it replaces.
const footerHead = new RegExp(
  String.raw`^ (?:Esc to cancel(?: · ${reportThanks})? · Tab to amend|tab to amend · esc to cancel(?: · ${reportThanks})?)`,
)
const agentsHint = "ctrl+x ctrl+k twice to stop background agents"
const footerIs = (row: string): boolean => {
  const head = footerHead.exec(row)?.[0]
  if (head === undefined) return false
  const more = row.slice(head.length)
  if (more === "") return true
  if (!more.startsWith(" · ")) return false
  const hints = more.slice(3).split(" · ")
  const last = hints.at(-1)!
  const cut = last.endsWith("…") ? last.slice(0, -1) : undefined
  const whole = cut === undefined ? hints : hints.slice(0, -1)
  // The background agents' hint, then the report's, each at most once; the report's never on a
  // row cut short, nor beside its thanks.
  const order = whole.map((each) =>
    each === agentsHint ? "agents" : reportHint.test(each) ? "report" : "other",
  )
  if (!["", "agents", "report", "agents,report"].includes(order.join(","))) return false
  if (order.includes("report") && (cut !== undefined || head.includes(reportThanks))) return false
  return cut === undefined || (whole.length === 0 && cut !== "" && agentsHint.startsWith(cut))
}
// From 2.1.328 a dialog taller than the screen says under its options how many of its rows
// scrolled away above them (` ↑ 145 more lines`, fixtures/tall.probe.json); what shows of it is
// read as before.
const scrolledAway = /^ ↑ [\d,]+ more lines? *$/

// A row of the command a Bash dialog quotes.
const quoteRow = /^ ?│(?: |$)/

// The folder Claude Code runs in, where the request tells it.
const cwdOf = ({ cwd }: RequestFacts): string | null => (cwd ? cwd.replaceAll("\\", "/") : null)

// A path with a drive letter is Windows', resolved and compared as Windows does (either
// slash, any case), whatever the runner's own platform; any other as POSIX.
const windows = (value: string): boolean => /^[A-Za-z]:[\\/]/.test(value)
const comparable = (value: string): string =>
  win32.normalize(value).replaceAll("\\", "/").toLowerCase()

/**
 * Whether the file the dialog names is the request's: a shown path is relative to the
 * folder Claude Code runs in, so with that known the full paths must be the same; without
 * it, the request's path must end with the shown one at a folder boundary.
 */
const samePath = (path: string, shown: string, cwd: string | null): boolean => {
  if (windows(path) || windows(shown) || (cwd !== null && windows(cwd))) {
    if (windows(shown)) return comparable(path) === comparable(shown)
    if (cwd !== null) return comparable(path) === comparable(win32.resolve(cwd, shown))
    return comparable(path).endsWith(`/${comparable(shown)}`)
  }
  if (shown.startsWith("/")) return posix.normalize(path) === posix.normalize(shown)
  if (cwd !== null) return posix.normalize(path) === posix.resolve(cwd, shown)
  return path === shown || path.endsWith(`/${shown}`)
}

// A subagent's request says whose it is after its header's label (`Bash command · from the
// general-purpose agent`, and the same on `Create file`, `Read file` and `Fetch`: 2.1.329,
// 2026-11-23 probes; `Tool use` by the same rule, not yet seen). A header is compared by its
// label alone: what the dialog asks is read from its body, whoever asks. From 2.1.337 a
// background subagent's request and a fetch end the header row with the report hint.
const whose = / · from the \S.* agent$/
const labelOf = (row: string): string => withoutReport(row).replace(whose, "")
// How far above a block its dialog's top rule is looked for.
const headerReach = 8

// An MCP server's or tool's name as the dialog's title and the tool's own name compare:
// letters and digits, in lower case.
const nameKey = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, "")

/**
 * What the dialog shows of what it asks, when that is the request's tool and input in
 * full: its text, as `detail`; undefined where the screen and the request differ at all.
 * A tool this doesn't know is never read.
 */
const shows = (
  rows: readonly string[],
  title: number,
  facts: RequestFacts,
  scrolled: boolean,
): string | undefined => {
  const input = fieldsOf(facts.input)
  if (!input) return refuse("permission.shows.1")
  // Where a block's header is: the row under the dialog's top rule, as its label, without
  // whose request it is. A subagent's command has a tip under its label that wraps in a narrow
  // pane, above a description that may wrap too, so the label can be five rows above the block
  // (72 and 60 columns, 2026-11-23 probes). Where the top rule isn't in reach, as when it has
  // scrolled away, the three rows above the block, as before, and the screen's top row, which
  // is the label when the rule above it is what scrolled (2.1.331: `↑ 1 more line` under the
  // options, a two-row tip between the label and the description).
  const header = (open: number): string[] => {
    const from = Math.max(0, open - headerReach)
    const top = rows.slice(from, open).findLastIndex((each) => rule.test(each))
    const above =
      top < 0
        ? [...(scrolled ? rows.slice(0, 1) : []), ...rows.slice(Math.max(0, open - 3), open)]
        : [rows[from + top + 1] ?? ""]
    return above.map((each) => labelOf(each.trim()))
  }
  switch (facts.tool) {
    case "Bash": {
      const command = nonBlank(input.command)
      if (!command) return refuse("permission.shows.2")
      const shown = ruled(rows, title)
      // Taller than the screen: its header and first rule have scrolled away, so every row
      // above its closing rule is its own, and they end as the request's command does.
      if (!shown) {
        const close = rows.slice(0, title).findLastIndex((each) => dashed.test(each))
        const body = rows.slice(dashed.test(rows[0] ?? "") ? 1 : 0, Math.max(0, close))
        return body.every((each) => each === "" || quoteRow.test(each)) &&
          wrapsEnd(quoted(body), command)
          ? command
          : refuse("permission.shows.3")
      }
      // Its header is on screen unless the command only just fits.
      const cutHeader = shown.open < 3 && !rows.slice(0, shown.open).some((row) => rule.test(row))
      if (!cutHeader && !header(shown.open).includes("Bash command"))
        return refuse("permission.shows.4")
      // Nothing but the command between its rules; the detail is the request's own command,
      // as it will run, not the screen's wrapped rows.
      return wraps(quoted(shown.body), command) ? command : refuse("permission.shows.5")
    }
    case "WebFetch": {
      const url = nonBlank(input.url)
      const shown = ruled(rows, title)
      if (!url || !shown || !header(shown.open).includes("Fetch"))
        return refuse("permission.shows.6")
      const prompt = nonBlank(input.prompt)
      const expected = `url: ${url}${prompt ? ` prompt: ${prompt}` : ""}`
      return wraps(quoted(shown.body), expected)
        ? quoted(shown.body).join("\n")
        : refuse("permission.shows.7")
    }
    case "Read": {
      // `Read(<path>)` between rules, under a "Read file" header.
      const path = nonBlank(input.file_path)
      const shown = ruled(rows, title)
      if (!path || Object.keys(input).length !== 1 || !shown) return refuse("permission.shows.8")
      if (!header(shown.open).includes("Read file")) return refuse("permission.shows.9")
      const body = quoted(shown.body)
      return wraps(body, `Read(${path})`) ? body.join("\n") : refuse("permission.shows.10")
    }
    case "Write":
    case "Edit": {
      const path = nonBlank(input.file_path)?.replaceAll("\\", "/")
      const close = rows.slice(0, title).findLastIndex((each) => dashed.test(each))
      if (!path || close < 1) return refuse("permission.shows.11")
      // A screen cannot show that every occurrence changed, only that one did.
      if (input.replace_all === true) return refuse("permission.shows.12")
      const open = rows.slice(0, close).findLastIndex((each) => dashed.test(each))
      // From 2.1.337 a blank row stands between the subtitle and the diff's top (seen
      // 2026-12-05, fixtures/dialogs-2-1-337.probe.json); one, never more.
      const subtitle = rows[open - 1]?.trim() === "" ? open - 2 : open - 1
      // The block's top, its header and its subtitle (the file, as Claude Code writes it
      // relative to its folder), must be on screen: a tall diff scrolls them away, and the
      // question names only the file's own name.
      if (subtitle < 1) return refuse("permission.shows.13")
      const asked = /^Do you want to (create|overwrite|make this edit to) (.+)\?$/.exec(
        rows[title]!.trim(),
      )
      if (!asked) return refuse("permission.shows.14")
      const named = rows[subtitle]!.trim().replaceAll("\\", "/")
      const over = asked[1] === "overwrite"
      // The header and the question's verb agree with the tool, the question names the
      // subtitle's file, and the subtitle resolves to the request's.
      const label = labelOf(rows[subtitle - 1]?.trim() ?? "")
      const expected = facts.tool === "Edit" ? "Edit file" : over ? "Overwrite file" : "Create file"
      if (label !== expected || (facts.tool === "Edit") !== (asked[1] === "make this edit to")) {
        return refuse("permission.shows.15")
      }
      if (named === "" || asked[2]!.replaceAll("\\", "/") !== named.split("/").pop())
        return refuse("permission.shows.16")
      if (!samePath(path, named, cwdOf(facts))) return refuse("permission.shows.17")
      const diff = rows.slice(open + 1, close)
      if (!diffIs(diff, facts.tool, over, input, rows[close]!.length))
        return refuse("permission.shows.18")
      return [named, ...quoted(diff)].join("\n")
    }
    default: {
      const mcp = /^mcp__(.+)__([^_].*)$/.exec(facts.tool)
      if (!mcp) return refuse("permission.shows.19")
      const at = rows.findIndex((each, index) => index < title && each.endsWith("(MCP)"))
      const named = /^ (.+?) — (.+?) Tool: \(MCP\)$/.exec(rows[at] ?? "")
      // With the dialog's top scrolled away (`↑ 2 more lines` under its options, 2.1.331) the
      // tool's row is the screen's first, and its `Tool use` label above it is not shown.
      const labelled = at === 0 ? scrolled : labelOf(rows[at - 1]!.trim()) === "Tool use"
      if (!named || !labelled) return refuse("permission.shows.20")
      if (nameKey(named[1]!) !== nameKey(mcp[1]!) || nameKey(named[2]!) !== nameKey(mcp[2]!)) {
        return refuse("permission.shows.21")
      }
      // The arguments, one `name: value` row each, between ╌ rules; none, no rules. A string
      // argument that is long may stand as `name:` over its text in a quote block, unquoted
      // (2.1.331, a summary of 80 characters), its rows behind a bar three columns in; the screen says which, and the text must be
      // the request's all the same.
      const entries = Object.entries(input)
      const after = rows.slice(at + 1, title)
      const open = after.findIndex((each) => dashed.test(each))
      if (entries.length === 0) {
        return open < 0 && !after.some((each) => dashed.test(each))
          ? ""
          : refuse("permission.shows.22")
      }
      if (open !== 0) return refuse("permission.shows.23")
      const close = after.findIndex((each, index) => index > 0 && dashed.test(each))
      if (close < 0) return refuse("permission.shows.24")
      const args = quoted(after.slice(1, close).map((each) => each.replace(/^ {3}│(?: |$)/, " ")))
      const expected = entries
        .map(([key, value]) =>
          typeof value === "string" && args.includes(`${key}:`)
            ? `${key}: ${value}`
            : `${key}: ${JSON.stringify(value)}`,
        )
        .join(" ")
      return wraps(args, expected) ? args.join("\n") : refuse("permission.shows.25")
    }
  }
}

const telling = (label: string): boolean => label.startsWith("No, and tell Claude")

export const permission = (
  rows: readonly string[],
  facts: RequestFacts,
): DialogRead | undefined => {
  if (facts.kind !== "permission") return refuse("permission.permission.1")
  const at = rows.findLastIndex((each) => permissionTitle.test(each))
  if (at < 0) return refuse("permission.permission.2")
  const read = numbered(rows, at + 1, permissionOption, permissionContinuation)
  if (!read) return refuse("permission.permission.3")
  const scrolled = scrolledAway.test(read.rest[0] ?? "")
  const rest = scrolled ? read.rest.slice(1) : read.rest
  if (rest.length > 1 || (rest.length === 1 && !footerIs(rest[0]!))) {
    return refuse("permission.permission.4")
  }
  const detail = shows(rows, at, facts, scrolled)
  if (detail === undefined) return refuse("permission.permission.5")
  const title = permissionTitle.exec(rows[at]!)![1]!
  // "No" interrupts the turn and Claude Code asks "What should Claude do instead?": the
  // person's next prompt is the answer (probed 2.1.287 and 2.1.291). Where the dialog says
  // so itself ("No, and tell Claude what to do differently (esc)") that option takes the
  // words; where it only says "No", a copy of it does.
  const refusal = read.options.find(({ label }) => label === "No" || telling(label))
  const prompts = new Set(read.options.filter(({ label }) => telling(label)).map(({ n }) => n))
  const emulated =
    refusal && !telling(refusal.label)
      ? [{ id: "tell", label: "No, and tell Claude what to do", presses: refusal.n }]
      : []
  return choices({
    title,
    detail: detail === "" ? null : detail,
    options: read.options,
    keys: digitKeys,
    // Gone: this request's dialog doesn't read any more, and the prompt is back.
    answered: (later) => permission(later, facts) === undefined && idle(later),
    prompts,
    emulated,
  })
}

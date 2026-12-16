import { refuse } from "@novadeck/harness-core/dialogs"
import type { RequestFacts } from "@novadeck/harness-core/dialogs"
import { fieldsOf } from "@novadeck/harness-core/fields"

import {
  type Choice,
  choose,
  collapse,
  firstOption,
  labelled,
  lastOptions,
  optionsAt,
  opens,
  type Parsed,
  squash,
  type Wording,
  wrapped,
} from "./dialog-screen.js"
import { approvalOption, formFooter } from "./elicitation-dialog.js"
import { patchPaths } from "./patch.js"
import { mcpName, mcpTool } from "./tools.js"

/** The key an approval's printed shortcut presses, or undefined for one not understood. */
const keyOf = (hint: string): string | undefined => {
  if (hint === "esc") return "\x1b"
  if (hint === "enter") return "\r"
  if (hint === "space") return " "
  if (hint === "tab") return "\t"
  // Ctrl as Codex has drawn it: `ctrl+`, `^` (0.161.0) and `⌃` (macOS, 0.163.0).
  const control = /^(?:ctrl\+|\^|⌃)([a-z])$/.exec(hint)
  if (control) return String.fromCharCode(control[1]!.charCodeAt(0) - 96)
  return hint.length === 1 && hint >= "!" && hint <= "~" ? hint : refuse("permission.keyOf.1")
}

// The no that sends the person's words, as the next prompt.
const telling = "No, and tell Codex what to do differently"

const execWordings: readonly Wording[] = [
  { label: /^Yes, proceed$/ },
  { label: /^Yes, and don't ask again for commands that start with `.+`$/ },
  { label: /^Yes, and don't ask again for this command in this session$/ },
  { label: /^Yes, and allow these permissions for this session$/ },
  { label: /^No, continue without running it$/ },
  { label: /^No, and tell Codex what to do differently$/, prompt: true },
]
const patchWordings: readonly Wording[] = [
  { label: /^Yes, proceed$/ },
  { label: /^Yes, and don't ask again for these files$/ },
  { label: /^No, and tell Codex what to do differently$/, prompt: true },
]
const permissionWordings: readonly Wording[] = [
  { label: /^Yes, grant these permissions for this turn$/ },
  { label: /^Yes, grant for this turn with strict auto review$/ },
  { label: /^Yes, grant these permissions for this session$/ },
  { label: /^No, continue without permissions$/ },
]

// Each approval by its title.
const approvals = {
  "Would you like to run the following command?": execWordings,
  "Would you like to make the following edits?": patchWordings,
  "Would you like to grant these permissions?": permissionWordings,
} as const

// The row that ends a command too tall for the dialog: how many rows it holds back, and the
// key that shows them, as Codex draws ctrl (see `keyOf`) or the person rebound it.
const heldBack = /^\s*\[… \d+ lines?\]\s+\S+ view all\s*$/

// The footer of a dialog, and the key that refuses it, which a tall command's options may be
// pushed off the screen before they reach.
const cancelled = /^\s*Press \S+ to confirm or (\S+) to cancel\s*$/

const slashes = (path: string): string => squash(path).replace(/\\/g, "/")

const sameFile = (destination: string, file: string): boolean => {
  const wanted = slashes(file).replace(/^\.\//, "")
  const shown = destination.replace(/\\/g, "/")
  return shown === wanted || shown.endsWith(`/${wanted}`)
}

/** The lines of the command an exec approval shows, from its `$ ` line to its options. */
const shownCommand = (body: readonly string[]): readonly string[] | undefined => {
  const start = body.findIndex((line) => /^\s*\$ /.test(line))
  if (start < 0) return refuse("permission.shownCommand.1")
  return [body[start]!.replace(/^\s*\$ /, ""), ...body.slice(start + 1)]
}

/** The lines under each `Destination:` of a patch approval, as one path each. */
const shownDestinations = (body: readonly string[]): readonly string[] => {
  const found: string[] = []
  for (const line of body) {
    const start = /^\s*Destination:(.*)$/.exec(line)
    if (start) found.push(squash(start[1]!))
    else if (found.length > 0) found[found.length - 1] += squash(line)
  }
  return found
}

const headers = /^\s*(?:Permission rule|Reason|Environment|Thread|Description|Destination):|^\s*\$ /

/** The lines a header's field takes in an approval's body, from after the header to the next. */
const field = (body: readonly string[], header: string): readonly string[] | undefined => {
  const start = body.findIndex((line) => line.trimStart().startsWith(`${header}:`))
  if (start < 0) return refuse("permission.field.1")
  const lines = [body[start]!.trimStart().slice(header.length + 1)]
  for (const line of body.slice(start + 1)) {
    if (headers.test(line)) break
    lines.push(line)
  }
  return lines
}

/** A command's, a patch's or extra permissions' approval, each option by its printed shortcut. */
const approval = (lines: readonly string[], facts: RequestFacts): Parsed | undefined => {
  if (facts.kind !== "permission") return refuse("permission.approval.1")
  const title = lines.findLastIndex((line) => line.trim() in approvals)
  if (title < 0) return refuse("permission.approval.2")
  const name = lines[title]!.trim() as keyof typeof approvals
  // Its own options, at the bottom: rows of a command above them may read as options.
  const first = lastOptions(lines, title + 1)
  if (first < 0) return refuse("permission.approval.3")
  const body = lines.slice(title + 1, first)
  const input = fieldsOf(facts.input)
  let detail: string | null = null
  // A command the dialog cut short, which also pushes its last options off the screen.
  let cut = false

  if (name === "Would you like to run the following command?") {
    if (facts.tool !== "Bash" || typeof input?.command !== "string")
      return refuse("permission.approval.4")
    const shown = shownCommand(body)
    if (!shown) return refuse("permission.approval.5")
    cut = heldBack.test(shown.at(-1) ?? "")
    // Cut, its start must be the request's: the hook told the rest, for this very dialog.
    if (cut ? !opens(shown.slice(0, -1), input.command) : !wrapped(shown, input.command))
      return refuse("permission.approval.6")
    // As Codex will run it: its line breaks and characters stay, for the Inbox to show.
    detail = input.command
  } else if (name === "Would you like to make the following edits?") {
    if (facts.tool !== "apply_patch" || typeof input?.command !== "string")
      return refuse("permission.approval.7")
    const files = patchPaths(input.command)
    const shown = shownDestinations(body)
    if (files.length === 0 || shown.length === 0) return refuse("permission.approval.8")
    if (!shown.every((each) => files.some((file) => sameFile(each, file))))
      return refuse("permission.approval.9")
    if (!files.every((file) => shown.some((each) => sameFile(each, file))))
      return refuse("permission.approval.10")
    detail = shown.join("\n")
  } else {
    if (facts.tool !== "request_permissions") return refuse("permission.approval.11")
    const reason = typeof input?.reason === "string" ? input.reason.trim() : undefined
    const granted = fieldsOf(input?.permissions)
    const system = granted?.file_system
    // A file-system rule isn't one this reads back to the screen's wording.
    if (system !== undefined && system !== null) return refuse("permission.approval.12")
    const rule = fieldsOf(granted?.network)?.enabled === true ? "network" : undefined
    if (reason === undefined && rule === undefined) return refuse("permission.approval.13")
    const shownReason = field(body, "Reason")
    const shownRule = field(body, "Permission rule")
    if (
      reason === undefined
        ? shownReason !== undefined
        : !shownReason || !wrapped(shownReason, reason)
    )
      return refuse("permission.approval.14")
    if (rule === undefined ? shownRule !== undefined : !shownRule || !wrapped(shownRule, rule))
      return refuse("permission.approval.15")
    detail = [rule && `Permission rule: ${rule}`, reason && `Reason: ${collapse(reason)}`]
      .filter((line) => line !== undefined && line !== "")
      .join("\n")
  }

  const { rows, next } = optionsAt(lines, first)
  const footer = lines[next]
  if (rows.length === 0 || (footer !== undefined && !/^\s*Press /.test(footer)))
    return refuse("permission.approval.16")
  const wordings = approvals[name]
  const picks: Choice[] = []
  for (const row of rows) {
    const hinted = /^(.*\S) \(([^()]+)\)$/.exec(row.text)
    const label = hinted?.[1] ?? row.text
    const wording = wordings.find(({ label: pattern }) => pattern.test(label))
    if (!wording) {
      // The screen's bottom may cut the last option it has room for.
      if (cut && row === rows.at(-1)) continue
      return refuse("permission.approval.17")
    }
    const key = hinted ? keyOf(hinted[2]!) : undefined
    // An option whose shortcut isn't printed, or isn't one to press, can't be answered.
    if (key !== undefined) {
      picks.push({ id: String(row.n), label, key, text: wording.prompt ? "prompt" : null })
    }
  }
  // Its way to say no went off the screen with them: the footer says which key that is.
  const refusal = cancelled.exec(footer ?? "")?.[1]
  const noKey = cut && refusal !== undefined ? keyOf(refusal) : undefined
  const refuses = picks.some(({ label }) => label.startsWith("No"))
  if (noKey !== undefined && !refuses)
    picks.push({ id: "no", label: telling, key: noKey, text: "prompt" })
  // A card that can only say yes is no way to ask.
  else if (cut && !refuses) return refuse("permission.approval.18")
  if (picks.length === 0 || new Set(picks.map(({ key }) => key)).size !== picks.length)
    return refuse("permission.approval.19")
  return choose(name, picks, detail)
}

const mcpWordings = [
  { label: "Allow", description: "Run the tool and continue" },
  {
    label: "Allow for this session",
    description: "Run the tool and remember this choice for this session",
  },
  {
    label: "Always allow",
    description: "Run the tool and remember this choice for future tool calls",
  },
  { label: "Cancel", description: "Cancel this tool call" },
] as const

// How Codex's form prints an argument's value: the graphemes it keeps, and of those how many
// are its own "..." where it cuts one (0.166.0 and 0.167.0,
// `format_tool_approval_display_param_value`).
const valueGraphemes = 60
const cutMark = "..."
const graphemes = new Intl.Segmenter()

const shownValue = (value: string): string => {
  const parts = Array.from(graphemes.segment(value), ({ segment }) => segment)
  if (parts.length <= valueGraphemes) return value
  return `${parts.slice(0, valueGraphemes - cutMark.length).join("")}${cutMark}`
}

// Codex's own task tools, whose prompt is what they are for, and long as a rule. Any other
// tool's form that cuts a value, or leaves an argument out, stays raw: the person answers
// it in the terminal.
const cutsValues = "codex_tui"

/** An MCP tool's approval form, each row by its digit. */
const mcpApproval = (lines: readonly string[], facts: RequestFacts): Parsed | undefined => {
  if (facts.kind !== "permission" || !facts.tool.startsWith("mcp__"))
    return refuse("permission.mcpApproval.1")
  const form = lines.findLastIndex((line) => /^\s*Field \d+\/\d+\s*$/.test(line))
  const message = lines[form + 1]
  const asked =
    message === undefined ? null : /^\s*(Allow .+ to run tool "(.+)"\?)\s*$/.exec(message)
  if (form < 0 || !asked) return refuse("permission.mcpApproval.2")
  const server = /^Allow the (.+) MCP server to run tool/.exec(asked[1]!)?.[1]
  const tool = asked[2]!
  // The hooks name the tool with its server's punctuation as underscores; the form, as is.
  if (!facts.tool.endsWith(`__${mcpName(tool)}`)) return refuse("permission.mcpApproval.3")
  if (server !== undefined && facts.tool !== mcpTool(server, tool))
    return refuse("permission.mcpApproval.4")
  const first = firstOption(lines, form + 2)
  if (first < 0) return refuse("permission.mcpApproval.5")
  // The arguments the form prints, one `name: value` line each in name order. The person
  // reads what the form says, no more: a value it cut could be another request's.
  const given = facts.input === null || facts.input === undefined ? {} : fieldsOf(facts.input)
  if (!given) return refuse("permission.mcpApproval.6")
  const cuts = server === cutsValues
  const printed = Object.keys(given)
    .toSorted()
    .map((key) => {
      const value = given[key]
      const text = typeof value === "string" ? collapse(value) : JSON.stringify(value)
      return `${key}: ${cuts ? shownValue(text) : text}`
    })
  if (!wrapped(lines.slice(form + 2, first), printed.join(" ")))
    return refuse("permission.mcpApproval.7")
  const { rows } = optionsAt(lines, first)
  const known = rows.map((row) => mcpWordings.find(({ label }) => labelled(row.head, label)))
  if (rows.length < 2 || known.some((each) => each === undefined))
    return refuse("permission.mcpApproval.8")
  // Each row in the order Codex offers them, ending with the cancel.
  const order = known.map((each) => mcpWordings.indexOf(each!))
  if (order.some((at, i) => i > 0 && at <= order[i - 1]!) || order.at(-1) !== 3 || order[0] !== 0) {
    return refuse("permission.mcpApproval.9")
  }
  const described = rows.every((row, i) => row.text.includes(known[i]!.description))
  if (!described || rows.length > 9) return refuse("permission.mcpApproval.10")
  const picks = rows.map((row, i) => ({
    id: String(row.n),
    label: known[i]!.label,
    key: String(row.n),
    text: null,
  }))
  return choose(asked[1]!, picks, printed.length > 0 ? printed.join("\n") : null)
}

/** An approval Codex asks of the person: an MCP tool's form, or a command, patch or permissions. */
export const permission = (lines: readonly string[], facts: RequestFacts): Parsed | undefined =>
  mcpApproval(lines, facts) ?? approval(lines, facts)

// The title each tool's approval goes by; an MCP server's tool has a form instead.
const titles: Readonly<Record<string, RegExp>> = {
  Bash: /^\s*Would you like to run the following command\?$/,
  apply_patch: /^\s*Would you like to make the following edits\?$/,
  request_permissions: /^\s*Would you like to grant these permissions\?$/,
  // Probed 2026-12-15, 0.177.3 (fixtures/reviewed-calls.probe.json `stdin-tool-person`).
  write_stdin: /^\s*Would you like to send input to terminal \S+\?$/,
}

/**
 * Whether the screen's dialog asks the person to approve a call of the request's tool, read in
 * full or not: one whose words the adapter can't vouch for still waits on them.
 */
export const permissionShown = (lines: readonly string[], facts: RequestFacts): boolean => {
  if (facts.kind !== "permission") return false
  if (facts.tool.startsWith("mcp__"))
    // The footer may wrap onto a second row.
    return (
      lines.slice(-2).some((line) => formFooter.test(line)) &&
      lines.some((line) => approvalOption.test(line))
    )
  const title = titles[facts.tool]
  if (!title || !cancelled.test(lines.at(-1) ?? "")) return false
  const at = lines.findLastIndex((line) => title.test(line))
  return at >= 0 && lastOptions(lines, at + 1) >= 0
}

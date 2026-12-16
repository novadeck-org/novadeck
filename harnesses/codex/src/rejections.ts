import { callId } from "@novadeck/harness-core/decode"
import type { EventBase, HarnessEvent } from "@novadeck/harness-core/events"
import { isFields, parseFields, type Fields } from "@novadeck/harness-core/fields"

import { stdinCall, stdinTool } from "./decode.js"

/**
 * A code-mode `exec` script: the commands it writes out (`scriptCommands`), when it was
 * called, how many of its commands its outputs so far said were rejected, and whether it may
 * send input to a running command (`sendsInput`).
 */
type Script = {
  readonly commands: readonly string[]
  readonly at: number
  readonly rejected: number
  inputs: boolean
  /** When the first of the scripts that may send input side by side with it was called. */
  inputsAt: number
}

/** The calls a rollout's later records answer. */
export type Calls = {
  /**
   * The command each exec_command or shell_command call ran, as the call wrote it, by call
   * id, with when it was called, until its output says it went to the background or was
   * rejected.
   */
  readonly commands: Map<string, { readonly command: string; readonly at: number }>
  /** Each script, by its call id, until its first output. */
  readonly scripts: Map<string, Script>
  /** Each script that yielded before it ended, by its cell id, until it ends. */
  readonly cells: Map<string, Script>
  /** The cell each `wait` call waits on, by its call id, for a cell still followed. */
  readonly waits: Map<string, string>
  /**
   * The patch each call asked to apply, by call id, from `*** Begin Patch` to `*** End
   * Patch` as its PermissionRequest names it: an apply_patch call's, or a shell's heredoc's.
   */
  readonly patches: Map<string, string>
  /** What each `write_stdin` call sends, as `stdinCall` names it, by call id, until its output. */
  readonly inputs: Map<string, unknown>
}

export const newCalls = (): Calls => ({
  commands: new Map(),
  scripts: new Map(),
  cells: new Map(),
  waits: new Map(),
  patches: new Map(),
  inputs: new Map(),
})

// How many calls of each kind are remembered unanswered.
const remembered = 64

const remember = <T>(calls: Map<string, T>, key: string, value: T) => {
  calls.set(key, value)
  while (calls.size > remembered) calls.delete(calls.keys().next().value!)
}

/**
 * Whether a rollout line may matter here: a command's or a script's call, a `wait` on a
 * cell, an output saying a command was rejected or a script yielded, or the output of a
 * followed `wait`, of a `write_stdin` or of a script that may make one. Most lines are long
 * outputs, parsed only where they may be one of these.
 */
export const callLine = (line: string, calls: Calls): boolean =>
  line.includes('"function_call"') ||
  line.includes('"custom_tool_call"') ||
  line.includes("Rejected(") ||
  line.includes("Script running with cell ID") ||
  [...calls.waits.keys(), ...calls.inputs.keys()].some((call) => line.includes(call)) ||
  [...calls.scripts].some(([call, { inputs }]) => inputs && line.includes(call))

// Whether a script may send input to a running command: it names the tool, or runs a helper
// an earlier script stored, which may.
const sendsInput = /\bwrite_stdin\b|\bload\s*\(/

/**
 * A turn's start leaves no request of the last one's waiting, so a script of that turn still
 * running, which may never be waited on, holds up no later one's settling.
 */
export const turnStarted = ({ cells }: Calls) => {
  for (const script of cells.values()) script.inputs = false
}

/** Remembers what a response item calls for, as its later output may need it. */
export const called = (
  { type, name, arguments: args, input, call_id: call }: Fields,
  at: number,
  calls: Calls,
) => {
  if (typeof call !== "string") return
  if (type === "custom_tool_call" && name === "exec" && typeof input === "string")
    remember(calls.scripts, call, {
      commands: scriptCommands(input),
      at,
      rejected: 0,
      inputs: sendsInput.test(input),
      inputsAt: at,
    })
  if (type === "custom_tool_call" && name === "apply_patch") rememberPatch(calls, call, input)
  if (type !== "function_call" || typeof args !== "string") return
  const fields = parseFields(args) ?? {}
  if (name === stdinTool) return remember(calls.inputs, call, stdinCall(fields))
  rememberPatch(
    calls,
    call,
    name === "apply_patch" ? (fields.input ?? fields.patch) : (fields.cmd ?? fields.command),
  )
  // A shell_command names its script `command`, as its hook does (assumed, not probed: the
  // fake model and the owner's Codex run exec_command).
  const command =
    name === "exec_command" ? fields.cmd : name === "shell_command" ? fields.command : undefined
  if (typeof command === "string" && command !== "") remember(calls.commands, call, { command, at })
  const cell = fields.cell_id
  if (name === "wait" && (typeof cell === "string" || typeof cell === "number")) {
    if (calls.cells.has(String(cell))) remember(calls.waits, call, String(cell))
  }
}

// A patch, as its PermissionRequest names it (probed 2026-12-13, 0.177.3, for the shell's
// heredoc; fixtures/tool-outcomes.probe.json has the apply_patch tool's input so).
const patchText = /^\*\*\* Begin Patch$[\s\S]*?^\*\*\* End Patch$/m

const rememberPatch = (calls: Calls, call: string, text: unknown) => {
  const patch = typeof text === "string" ? patchText.exec(text)?.[0] : undefined
  if (patch) remember(calls.patches, call, patch)
}

/**
 * The request a patch's declined FileChange item settles, denied: a patch Codex's approval
 * reviewer rejected fires no PostToolUse and writes nothing, and its item, named by its
 * call's id, is all that says so (probed 2026-12-13, 0.177.3). One the person declined was
 * settled by their answer already. A patch whose call wasn't seen, as a script's, settles
 * the actor's oldest apply_patch request.
 */
export const patchDeclined = (
  base: EventBase<"codex">,
  actor: string | null,
  { type, status, id: call }: Fields,
  calls: Calls,
): HarnessEvent[] => {
  if (type !== "FileChange" || status !== "declined" || typeof call !== "string") return []
  const patch = calls.patches.get(call)
  calls.patches.delete(call)
  return [
    {
      type: "attention-resolved",
      ...base,
      requestId: callId(actor, "apply_patch", patch ? { command: patch } : { declined: call }),
      actor,
      toolName: "apply_patch",
      loose: !patch,
      outcome: "denied",
    },
  ]
}

// An exec_command's `cmd` in an object's key position, written as a string literal that is
// the whole value: "…", '…', or `…` with no `${` in it.
const literalCommand =
  /[{,]\s*["']?cmd["']?\s*:\s*("(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*'|`(?:[^`\\$]|\\[\s\S]|\$(?!\{))*`)\s*(?=[,}])/g

// A line that is a comment alone: a `//` within a line may be a string's, as a URL's.
const lineComment = /^[ \t]*\/\/.*$/gm

/** The commands a script's exec_command calls write out as string literals, each once. */
export const scriptCommands = (script: string): readonly string[] => [
  ...new Set(
    [...script.replaceAll(lineComment, "").matchAll(literalCommand)].flatMap((match) => {
      const text = literal(match[1]!)
      return text ? [text] : []
    }),
  ),
]

// What a JavaScript string's escapes stand for, beyond the character they escape.
const escapes: Readonly<Record<string, string>> = {
  n: "\n",
  t: "\t",
  r: "\r",
  b: "\b",
  f: "\f",
  v: "\v",
  "0": "\0",
  "\n": "",
  "\r": "",
  "\r\n": "",
  "\u2028": "",
  "\u2029": "",
}

// A JavaScript string literal's text, its escapes read; none for an empty one. A template
// literal reads its raw line breaks as `\n`, as JavaScript does.
const literal = (source: string): string | undefined => {
  const body = source.slice(1, -1)
  try {
    const text = (source.startsWith("`") ? body.replaceAll(/\r\n?/g, "\n") : body).replaceAll(
      /\\(u\{[\da-f]+\}|u[\da-f]{4}|x[\da-f]{2}|\r\n|[\s\S])/gi,
      (_, escape: string) =>
        escape.length > 1 && /^[ux]/i.test(escape)
          ? String.fromCodePoint(Number.parseInt(escape.replaceAll(/^[ux]\{?|\}$/gi, ""), 16))
          : (escapes[escape] ?? escape),
    )
    return text === "" ? undefined : text
  } catch {
    // A code point past the last one.
    return undefined
  }
}

// What a command's result says when its approval was rejected before it ran, by Codex's
// approval reviewer (`approvals_reviewer = "auto_review"`) or a PermissionRequest hook's
// deny: `exec_command failed: CreateProcess { message: "Rejected(\"…\")" }` (probed
// 2026-12-13, 0.177.3, fixtures/rejected.probe.json). A script that went on past it and
// printed it, as one that settles its calls together does, quotes it once more as JSON.
// Text a command printed that holds it escaped already, as a rollout or this module's
// fixtures do, is quoted twice over and counts for nothing; one that prints it bare is
// taken for a rejection, which settles nothing a finished call still has.
const rejection = /(?:exec_command|shell_command) failed: CreateProcess \{ message: \\?"Rejected\(/g

// What a script's output starts with while it runs on, yielded: the cell a `wait` names.
const yielded = /^Script running with cell ID (\d{1,20})\n/

/** An output's text, its parts joined. */
const textOf = (output: unknown): string =>
  typeof output === "string"
    ? output
    : Array.isArray(output)
      ? output
          .map((part) => (isFields(part) && typeof part.text === "string" ? part.text : ""))
          .join("\n")
      : ""

/** How many of a result's commands were rejected before they ran. */
export const rejections = (output: unknown): number => textOf(output).match(rejection)?.length ?? 0

// A script's call time comes from the rollout's clock, written as the model's response
// ends, and its requests' from their hooks, which start a moment after. Their clocks are
// the same machine's, but a record may be dated a little late.
const callSlackMs = 1000

/**
 * The requests a rejected call settles, denied: with auto review on, Codex fires
 * PermissionRequest for every command its reviewer judges, and one it rejects fires
 * neither PostToolUse nor a completed item (probed 2026-12-13, 0.177.3), only the call's
 * output says so. A plain exec_command call's output names it by its call id.
 *
 * A code-mode script's output names only the script, and a script may yield, its output
 * saying `Script running with cell ID N`, and run on, its later outputs those of the `wait`
 * calls on that cell. Only once the script has ended does none of the commands it asked
 * about wait on the person any longer: then, if any of its outputs said a command was
 * rejected, each command it writes out is settled (one its reviewer allowed settles with
 * its item too). Rejections beyond those (a command the script builds as it runs, as a
 * template string with `${…}` does) settle the actor's oldest Bash requests asked since the
 * script was called, which may be another script's where scripts run side by side.
 *
 * Input to a running command (`write_stdin`) fires nothing and writes no item once decided,
 * allowed or not, by the reviewer or the person (probed 2026-12-15, 0.177.3,
 * fixtures/reviewed-calls.probe.json): its call's output settles it, and a script's end
 * every one asked since the script was called, or, where several that may send input run
 * side by side, the last one's end all of theirs.
 */
export const rejected = (
  base: EventBase<"codex">,
  actor: string | null,
  { type, call_id: call, output }: Fields,
  calls: Calls,
): HarnessEvent[] => {
  if (typeof call !== "string") return []
  const settle = (command: string): HarnessEvent => ({
    type: "attention-resolved",
    ...base,
    requestId: callId(actor, "Bash", { command }),
    actor,
    toolName: "Bash",
    loose: false,
    outcome: "denied",
  })
  // A script's end, or its yielding: what it was rejected so far is counted until it ends.
  const ended = (script: Script, key: string): HarnessEvent[] => {
    const text = textOf(output)
    const count = script.rejected + rejections(text)
    const cell = yielded.exec(text)?.[1]
    if (cell !== undefined) {
      remember(calls.cells, cell, { ...script, rejected: count })
      return []
    }
    // While another script, or a call of its own, may still ask to send input, which of them
    // asked can't be told: the last to end settles them all, from when the first was called.
    const others = [...calls.scripts, ...calls.cells].filter(([, each]) => each.inputs)
    if (script.inputs)
      for (const [, each] of others) each.inputsAt = Math.min(each.inputsAt, script.inputsAt)
    const inputs: HarnessEvent[] =
      script.inputs && others.length === 0 && calls.inputs.size === 0
        ? [
            {
              type: "attention-resolved",
              ...base,
              // Its own id, which no request has, as below.
              requestId: callId(actor, stdinTool, { script: key }),
              actor,
              toolName: stdinTool,
              loose: true,
              every: true,
              since: script.inputsAt - callSlackMs,
              outcome: "settled",
            },
          ]
        : []
    if (count === 0) return inputs
    const unnamed = Math.max(0, count - script.commands.length)
    return [
      ...inputs,
      ...script.commands.map(settle),
      ...Array.from({ length: unnamed }, (_, index): HarnessEvent => ({
        type: "attention-resolved",
        ...base,
        // Its own id, which no request has: only `loose` finds the request it settles.
        requestId: callId(actor, "Bash", { script: key, index }),
        actor,
        toolName: "Bash",
        loose: true,
        since: script.at - callSlackMs,
        outcome: "denied",
      })),
    ]
  }
  if (type === "custom_tool_call_output") {
    const script = calls.scripts.get(call)
    if (!script) return []
    calls.scripts.delete(call)
    return ended(script, call)
  }
  if (type !== "function_call_output") return []
  const cell = calls.waits.get(call)
  if (cell !== undefined) {
    calls.waits.delete(call)
    const script = calls.cells.get(cell)
    if (!script) return []
    calls.cells.delete(cell)
    return ended(script, `cell:${cell}`)
  }
  if (calls.inputs.has(call)) {
    const input = calls.inputs.get(call)
    calls.inputs.delete(call)
    // The same input sent again side by side asks as the same request, once this one is
    // done (Codex writes to a terminal in turn): the last of them settles it.
    const same = JSON.stringify(input)
    if ([...calls.inputs.values()].some((each) => JSON.stringify(each) === same)) return []
    return [
      {
        type: "attention-resolved",
        ...base,
        requestId: callId(actor, stdinTool, input),
        actor,
        toolName: stdinTool,
        loose: false,
        outcome: textOf(output).startsWith(`${stdinTool} rejected:`) ? "denied" : "settled",
      },
    ]
  }
  const ran = calls.commands.get(call)
  if (!ran || rejections(output) === 0) return []
  calls.commands.delete(call)
  return [settle(ran.command)]
}

import { callId } from "@novadeck/harness-core/decode"
import type { EventBase, HarnessEvent } from "@novadeck/harness-core/events"
import { parseFields, type Fields } from "@novadeck/harness-core/fields"

/**
 * The commands a code-mode `exec` script names, by its call id, with when it was called:
 * a script's commands are JavaScript, so only those written as string literals are known.
 */
export type Scripts = Map<string, { readonly commands: readonly string[]; readonly at: number }>

/** The calls a rollout's later records answer: each exec_command's, and each script's. */
export type Calls = {
  /**
   * The command each exec_command call ran, as the call wrote it, by call id, with when it
   * was called, until its output says it went to the background or was rejected.
   */
  readonly commands: Map<string, { readonly command: string; readonly at: number }>
  readonly scripts: Scripts
}

export const newCalls = (): Calls => ({ commands: new Map(), scripts: new Map() })

// How many calls of each kind are remembered unanswered.
const remembered = 64

const remember = <T>(calls: Map<string, T>, call: string, value: T) => {
  calls.set(call, value)
  while (calls.size > remembered) calls.delete(calls.keys().next().value!)
}

/**
 * Remembers a code-mode script's call, with the commands it writes out (`scriptCommands`).
 */
export const scriptCalled = (calls: Calls, call: string, input: unknown, at: number) => {
  if (typeof input !== "string") return
  remember(calls.scripts, call, { commands: scriptCommands(input), at })
}

// An exec_command's `cmd` written as a string literal in a script: "…", '…', or `…` with no
// `${` in it.
const literalCommand =
  /\bcmd["']?\s*:\s*("(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*'|`(?:[^`\\$]|\\[\s\S]|\$(?!\{))*`)/g

/** The commands a script's exec_command calls write out as string literals, each once. */
export const scriptCommands = (script: string): readonly string[] => [
  ...new Set(
    [...script.matchAll(literalCommand)].flatMap((match) => {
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

// A JavaScript string literal's text, its escapes read; none for an empty one.
const literal = (source: string): string | undefined => {
  try {
    const text = source
      .slice(1, -1)
      .replaceAll(/\\(u\{[\da-f]+\}|u[\da-f]{4}|x[\da-f]{2}|\r\n|[\s\S])/gi, (_, escape: string) =>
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
// 2026-12-13, 0.177.3, fixtures/rejected.probe.json). In a script that went on past it, as
// one that settles its calls together does, the result quotes it once more.
const rejection = /CreateProcess \{ message: \\*"Rejected\(/g

/** How many of a result's commands were rejected before they ran. */
export const rejections = (output: unknown): number => {
  const text =
    typeof output === "string"
      ? output
      : Array.isArray(output)
        ? output
            .map((part) =>
              typeof part === "object" && part !== null && "text" in part ? part.text : "",
            )
            .filter((part): part is string => typeof part === "string")
            .join("\n")
        : ""
  return text.match(rejection)?.length ?? 0
}

// A script's call time comes from the rollout's clock, written as the model's response
// ends, and its requests' from their hooks, which start a moment after. Their clocks are
// the same machine's, but a record may be dated a little late.
const callSlackMs = 1000

/**
 * The requests a rejected call settles, denied: with auto review on, Codex fires
 * PermissionRequest for every command its reviewer judges, and one it rejects fires
 * neither PostToolUse nor a completed item (probed 2026-12-13, 0.177.3), only the call's
 * output says so. A plain exec_command call's output names it by its call id. A code-mode
 * script's output names only the script: once its output is written, none of the commands
 * it asked about waits on the person any longer, so each command it writes out is settled
 * (one its reviewer allowed settles with its item too). Rejections beyond those (a command
 * the script builds as it runs, as a template string with `${…}` does) settle the actor's
 * oldest Bash requests asked since the script was called.
 */
export const rejected = (
  base: EventBase<"codex">,
  actor: string | null,
  { type, call_id: call, output }: Fields,
  calls: Calls,
): HarnessEvent[] => {
  if (typeof call !== "string") return []
  const count = rejections(output)
  if (count === 0) return []
  const settle = (command: string): HarnessEvent => ({
    type: "attention-resolved",
    ...base,
    requestId: callId(actor, "Bash", { command }),
    actor,
    toolName: "Bash",
    loose: false,
    outcome: "denied",
  })
  if (type === "function_call_output") {
    const called = calls.commands.get(call)
    if (!called) return []
    calls.commands.delete(call)
    return [settle(called.command)]
  }
  if (type !== "custom_tool_call_output") return []
  const script = calls.scripts.get(call)
  if (!script) return []
  calls.scripts.delete(call)
  const unnamed = Math.max(0, count - script.commands.length)
  return [
    ...script.commands.map(settle),
    ...Array.from({ length: unnamed }, (_, index): HarnessEvent => ({
      type: "attention-resolved",
      ...base,
      // Its own id, which no request has: only `loose` finds the request it settles.
      requestId: callId(actor, "Bash", { script: call, index }),
      actor,
      toolName: "Bash",
      loose: true,
      since: script.at - callSlackMs,
      outcome: "denied",
    })),
  ]
}

/** Remembers a plain exec_command call's command, as its later output may need it. */
export const commandCalled = (calls: Calls, call: string, input: unknown, at: number) => {
  if (typeof input !== "string") return
  const { cmd: command } = parseFields(input) ?? {}
  if (typeof command === "string" && command !== "") remember(calls.commands, call, { command, at })
}

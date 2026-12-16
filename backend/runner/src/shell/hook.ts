import { isAbsolute, resolve } from "node:path"

import { hookShellSlackMs, dialectPrograms } from "@novadeck/harness-core/hook-command"
import type { Report } from "@novadeck/harness-core/report"
import { agentName, dialogTextLimits, type AgentName } from "@novadeck/protocol"

import { askOf, harnesses, hookGated } from "../harnesses/registry.js"
import { cut } from "../text.js"
import { object, type Fields } from "./json.js"

/**
 * An agent hook, as the runner takes it from Novadeck's relay (see backend/relay).
 * A connected agent's Novadeck plugin runs the hook launcher, which starts the relay; the
 * relay sends what the hook knows, unread: the event its agent reported, the agent's
 * payload as it came, when the hook started, the processes it runs under and when each
 * started, and what of its environment tells agents apart. The runner reads it here into a report, which the
 * agent's harness decodes (see `harnesses/<id>/src/decode.ts`). A Stop, prompt-time or tool-call
 * hook asks instead, with a deadline: the runner answers what to print, which may deliver
 * agents' messages (see dev-docs/agent-messaging.md). Claude Code's status line runs through
 * the hook in Novadeck's shells, which then shows the person's own, as the relay finds
 * and runs it beside the report.
 */
type RelayHook = {
  readonly report: Omit<Report, "terminalId" | "token">
  /** An ask's deadline, in epoch milliseconds; absent for a report. */
  readonly deadline?: number
  /** What the shipping gate reads of a shell tool's hook, from the payload before it is pruned. */
  readonly gate?: GateCall
}

/**
 * A shell command an agent is about to run, as its PreToolUse or PermissionRequest hook says,
 * whole: the shipping gate reads the raw command, never the pruned report (see
 * architecture/grants.md, review point 4).
 */
export type GateCall = {
  readonly event: "PreToolUse" | "PermissionRequest"
  readonly command: string
  readonly cwd: string
  /** Claude Code's permission mode. */
  readonly mode?: string
  /** Codex's rollout, where it names it. */
  readonly transcript?: string
  /** The words the agent was started with, where the relay read them: Antigravity's `--mode`. */
  readonly launch?: readonly string[]
  /** The agent process that ran the hook, as the report names it. */
  readonly instance?: string
  /** Antigravity's step for the call, which names the request of its confirmation. */
  readonly step?: number
  /** The conversation the call is of: a subagent's has its own, with steps of its own. */
  readonly conversation?: string
  /** opencode's id for the tool call, which its permission dialog's request names too. */
  readonly call?: string
  /** The shell the command is written in, where it isn't a POSIX one: pi's `powershell` tool. */
  readonly shell?: "powershell"
}

// The most of a command the gate takes; a longer one is refused by the reader's own limit.
const maxGateCommand = 1_000_000

/** The command a shell tool's hook is about to run: its string, or a shell's `-c` script. */
const commandOf = (input: unknown): string | undefined => {
  if (!object(input)) return undefined
  const { command } = input
  if (typeof command === "string") return command.length <= maxGateCommand ? command : undefined
  if (!Array.isArray(command) || !command.every((word) => typeof word === "string"))
    return undefined
  const words = command as string[]
  // `["bash", "-lc", "<script>"]`: the script is the command.
  if (words.length === 3 && /(^|\/)(?:ba|z|da)?sh$/.test(words[0]!) && /^-[a-z]*c$/.test(words[1]!))
    return words[2]
  return words.join(" ")
}

/**
 * Antigravity's shell command: its `run_command` call's `CommandLine`, in the `toolCall` its
 * hook names, and the folder it runs in (`Cwd` where the call gives one, else the session's).
 */
const agyCall = (payload: Fields): { command: string; cwd: string | undefined } | undefined => {
  const call = payload.toolCall
  if (!object(call) || call.name !== "run_command" || !object(call.args)) return undefined
  const command = commandOf({ command: call.args.CommandLine })
  if (command === undefined) return undefined
  return { command, cwd: folderOf(payload, { workdir: call.args.Cwd }) }
}

/**
 * A hook-gated harness's shell command (opencode's, pi's), in the reports its plugin makes of it: the `bash` tool's call
 * (its `command`, and its `workdir` where it gives one), and the `bash` permission's request,
 * which names the raw command in its metadata and the call it is for. The tool is `bash` on
 * every platform (tool/shell/id.ts, 1.19.6).
 */
const hookGatedCall = (
  payload: Fields,
  event: string,
):
  | {
      command: string
      cwd: string | undefined
      call: string | undefined
      shell?: "powershell"
    }
  | undefined => {
  if (event === "PreToolUse") {
    // pi's Windows shell tool is `powershell`, where its `bash` is Git's: both are gated, each by
    // its own quoting. Grok Build reports the same command as `run_terminal_command`.
    const tool = payload.tool_name
    if (tool !== "bash" && tool !== "powershell" && tool !== "run_terminal_command")
      return undefined
    const command = commandOf(payload.tool_input)
    return command === undefined
      ? undefined
      : {
          ...(tool === "powershell" && { shell: "powershell" as const }),
          command,
          cwd: folderOf(payload, payload.tool_input),
          call: text(payload.call_id, 128) ?? text(payload.tool_use_id, 128),
        }
  }
  if (event !== "PermissionRequest" || payload.permission !== "bash") return undefined
  const metadata = object(payload.metadata) ? payload.metadata : {}
  const command = commandOf({ command: metadata.command })
  const tool = object(payload.tool) ? payload.tool : {}
  return command === undefined
    ? undefined
    : { command, cwd: folderOf(payload, undefined), call: text(tool.callID, 128) }
}

/**
 * The folder a shell tool's command runs in: its `workdir` where the tool takes one (Codex's
 * shell tools do), else the session's `cwd`. Undefined where it isn't a whole path, so the gate
 * has no opinion rather than reading the runner's own folder.
 */
const folderOf = (payload: Fields, input: unknown): string | undefined => {
  const cwd = typeof payload.cwd === "string" && isAbsolute(payload.cwd) ? payload.cwd : undefined
  const workdir = object(input) && typeof input.workdir === "string" ? input.workdir : ""
  if (workdir === "") return cwd
  if (isAbsolute(workdir)) return workdir
  return cwd === undefined ? undefined : resolve(cwd, workdir)
}

/**
 * The most an ask has from its hook's start. The relay names its own deadline, which the
 * runner keeps to, and this bounds it.
 */
export const askMs = 4_000

/**
 * What of a hook's environment the relay forwards, by name: the agent's own pid, as Claude Code
 * and pi's extension give it, and what tells nested agents apart. The relay reads the names from its configuration.
 */
export const hookVariables = [
  "CLAUDE_PID",
  "NOVADECK_PI_PID",
  "CURSOR_VERSION",
  "CODEX_THREAD_ID",
] as const

/**
 * The margin an ask leaves before its hook's limit, for the hook to print what a lease
 * delivers and acknowledge it.
 */
const printMs = 500

const text = (value: unknown, max: number): string | undefined =>
  typeof value === "string" && value !== "" && value.length <= max ? value : undefined

// A command is kept past what a dialog's detail takes, by what `cut` may give back of an emoji,
// so that one too long to show whole reads as nothing there rather than as a shorter command.
const maxCommand = dialogTextLimits.detail + 2

/**
 * A copy small enough to keep: text past a path's length cut short, deep or wide values
 * dropped. Text right at a field named `whole` is kept, up to `maxCommand`.
 */
export const prune = (
  value: unknown,
  depth: number,
  limit: number,
  whole: readonly string[] = [],
): unknown => {
  if (typeof value === "string") return cut(value, limit)
  if (typeof value !== "object" || value === null) return value
  if (depth > 6) return null
  if (Array.isArray(value))
    return value.slice(0, 50).map((each) => prune(each, depth + 1, limit, whole))
  return Object.fromEntries(
    Object.entries(value)
      .slice(0, 100)
      .map(([key, each]) => [
        key,
        prune(
          each,
          depth + 1,
          typeof each === "string" && whole.includes(key) ? maxCommand : limit,
          whole,
        ),
      ]),
  )
}

// The most a report may hold once pruned, its commands aside: enough for any decoder, as
// hooks always sent. With them, it is room for a few at their longest.
const maxReport = 60_000
const maxReportWhole = maxReport + 8 * maxCommand

/**
 * A process the hook runs under, nearest first, where the platform tells: its pid, name,
 * and when it started, in epoch milliseconds, where the relay could read it.
 */
type Ancestor = {
  readonly pid: number
  readonly name: string
  readonly startedAt?: number
  /** What it was started with, after its program: its words, or on Windows its one line. */
  readonly args?: readonly string[]
  readonly commandLine?: string
  /** That the relay cut `commandLine` short, so its last word may be partial. */
  readonly commandLineCut?: boolean
}

// The most of an ancestor's arguments the relay sends (`ancestors.rs`), as the runner takes them.
const maxLaunchWords = 128
const maxLaunchLength = 4096

/**
 * The words a command line holds, its program first, as the C runtime of a Windows program
 * reads them: spaces and tabs part words outside quotes, a quote toggles that, and
 * backslashes count only before a quote (two make one, an odd last one makes the quote
 * literal).
 */
export const windowsWords = (line: string): string[] => {
  const words: string[] = []
  let word = ""
  let started = false
  let quoted = false
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!
    if (char === "\\") {
      let slashes = 1
      while (line[index + 1] === "\\") {
        slashes += 1
        index += 1
      }
      if (line[index + 1] === '"') {
        word += "\\".repeat(Math.floor(slashes / 2))
        if (slashes % 2 === 1) {
          word += '"'
          index += 1
        }
      } else word += "\\".repeat(slashes)
      started = true
    } else if (char === '"') {
      // A doubled quote inside quotes is a literal one.
      if (quoted && line[index + 1] === '"') {
        word += '"'
        index += 1
      } else quoted = !quoted
      started = true
    } else if ((char === " " || char === "\t") && !quoted) {
      if (started) words.push(word)
      word = ""
      started = false
    } else {
      word += char
      started = true
    }
  }
  if (started) words.push(word)
  return words
}

/**
 * The words the agent process that ran the hook was started with, after its program, where
 * the relay read them (`instance` names it): its words as the platform keeps them, or the
 * one line Windows keeps, split as that platform's programs do. Undefined where they weren't.
 */
const launchOf = (
  instance: string | null,
  ancestors: readonly Ancestor[],
): string[] | undefined => {
  const found = ancestors.find((each) => String(each.pid) === instance)
  if (found?.args !== undefined) return [...found.args]
  if (found?.commandLine !== undefined) {
    const words = windowsWords(found.commandLine).slice(1)
    // A line the relay cut ends in a word that may be partial, as a value cut short.
    return found.commandLineCut ? words.slice(0, -1) : words
  }
  return undefined
}

const ancestorsOf = (value: unknown): Ancestor[] =>
  (Array.isArray(value) ? value : [])
    .slice(0, 8)
    .filter(
      (each): each is Ancestor =>
        object(each) &&
        typeof each.pid === "number" &&
        Number.isSafeInteger(each.pid) &&
        each.pid > 0 &&
        typeof each.name === "string" &&
        (each.startedAt === undefined ||
          (typeof each.startedAt === "number" && Number.isFinite(each.startedAt))),
    )
    // What it was started with is taken whole or not at all, never cut here: the relay sends
    // whole words (the rest left out), or on Windows its line cut and marked, a cut line losing its last word.
    .map(({ args, commandLine, commandLineCut, ...rest }) => ({
      ...rest,
      ...(Array.isArray(args) &&
        args.length <= maxLaunchWords &&
        args.every((word) => typeof word === "string" && word.length <= maxLaunchLength) && {
          args: args as readonly string[],
        }),
      ...(typeof commandLine === "string" &&
        commandLine.length <= maxLaunchLength && {
          commandLine,
          ...(commandLineCut === true && { commandLineCut }),
        }),
    }))

// The longest a hook's shell may take to start its relay, past which a start read as its
// own is someone else's: well past any cold start.
const maxShellMs = 60_000

// How far after the relay's own start a shell's may read, from clocks read apart: a few
// ticks of Linux's, which counts in hundredths of a second.
const clockSlackMs = 50

/**
 * When the agent fired the hook, where the shell it runs hooks in starts slowly
 * (`hookShellSlackMs`, Windows): when the process it started for the hook began, the
 * ancestor just below the agent's own, or the relay itself where the agent started it
 * directly. Every agent there starts its hook's shell itself, an npm or scoop wrapper
 * around it included. Elsewhere a shell starts at once, so `seq` tells, and the
 * ancestor below the agent may be a long-lived process of its own, as under a wrapper
 * script that doesn't `exec` it. That ancestor counts only where it is a program of the
 * shell the harness runs hooks in (`shells`, `dialectPrograms`), not a wrapper's agent
 * below one carrying the agent's name. Undefined there, and where the agent's process
 * isn't among them, its child's start isn't told, or the start makes no sense for a hook
 * that started at `seq`.
 */
const firedAtOf = (
  instance: string | null,
  seq: number,
  ancestors: readonly Ancestor[],
  shells: readonly string[],
  platform: NodeJS.Platform = process.platform,
): number | undefined => {
  if (hookShellSlackMs(platform) === 0) return undefined
  const index =
    instance === null ? -1 : ancestors.findIndex((each) => String(each.pid) === instance)
  if (index < 0) return undefined
  const shell = index === 0 ? undefined : ancestors[index - 1]
  if (shell !== undefined && !shells.includes(shell.name)) return undefined
  const fired = shell === undefined ? seq : shell.startedAt
  if (fired === undefined || fired > seq + clockSlackMs || seq - fired > maxShellMs)
    return undefined
  return Math.min(fired, seq)
}

/**
 * The agent process that ran the hook: the one its harness's `pidVariable` names, where it
 * sets one, as Claude Code does; else the nearest ancestor with the agent's own name.
 * Unknown where the platform hides it.
 */
const instanceOf = (agent: AgentName, env: Fields, ancestors: Ancestor[]): string | null => {
  const { pidVariable } = harnesses[agent]
  const own = pidVariable === undefined ? undefined : text(env[pidVariable], 10)
  if (own !== undefined) return own
  const found = ancestors.find((each) => each.name === agent)
  return found ? String(found.pid) : null
}

/**
 * Reads a relay's hook, without its sender, which the endpoint checks: undefined for one
 * that isn't a hook of a known agent, or whose payload isn't the JSON object agents send,
 * as the hook then reports nothing.
 */
export const relayHook = (
  value: Fields,
  platform: NodeJS.Platform = process.platform,
  // Whether the shipping gate answers `agent`'s `event` now: only while it is on.
  gating: (agent: AgentName, event: string) => boolean = () => false,
): RelayHook | undefined => {
  const agent = agentName.safeParse(value.agent)
  const { seq, payload: sent } = value
  if (!agent.success || typeof seq !== "number" || !Number.isFinite(seq)) return undefined
  if (typeof sent !== "string" || sent.length > 1_000_000) return undefined
  let payload: unknown
  try {
    payload = JSON.parse(sent)
  } catch {
    return undefined
  }
  if (!object(payload)) return undefined
  const env = object(value.env) ? value.env : {}
  const event =
    text(value.event, 64) ??
    (typeof payload.hook_event_name === "string" && payload.hook_event_name.length <= 64
      ? payload.hook_event_name
      : "")
  const ancestors = ancestorsOf(value.ancestors)
  const named = instanceOf(agent.data, env, ancestors)
  const instance = named !== null && /^\d{1,10}$/.test(named) ? named : null
  const codexThread = text(env.CODEX_THREAD_ID, 128)
  const shells = dialectPrograms[harnesses[agent.data].hookDialect(platform, event)]
  const firedAt = firedAtOf(instance, seq, ancestors, shells, platform)
  const launch = launchOf(instance, ancestors)
  const processStart = ancestors.find((each) => String(each.pid) === instance)?.startedAt
  const whole = harnesses[agent.data].commandFields
  const report = {
    agent: agent.data,
    event,
    seq,
    ...(firedAt !== undefined && { firedAt }),
    instance,
    ...(launch !== undefined && { launch }),
    ...(processStart !== undefined && { processStart }),
    // Only what tells nested agents apart; nothing else of the environment is kept.
    env: {
      cursor: text(env.CURSOR_VERSION, 128) !== undefined,
      ...(codexThread !== undefined && { codexThread }),
    },
    payload: prune(payload, 0, 4096, whole) as Fields,
  }
  const fits = (each: object): boolean => {
    const others = JSON.stringify(each, (key, field: unknown) =>
      typeof field === "string" && whole?.includes(key) ? undefined : field,
    )
    return others.length <= maxReport && JSON.stringify(each).length <= maxReportWhole
  }
  const sized = [
    report,
    { ...report, payload: prune(payload, 0, 200, whole) as Fields },
    { ...report, payload: prune(payload, 0, 200) as Fields },
  ].find(fits)
  if (!sized) return undefined
  // The runner leases messages only with time left before the relay gives up to print
  // them and acknowledge the lease.
  const { deadline } = value
  const relayGivesUp =
    typeof deadline === "number" && Number.isFinite(deadline)
      ? Math.min(deadline, seq + askMs)
      : seq + askMs
  const gated = gating(agent.data, event)
  const agyRun = gated && agent.data === "agy" ? agyCall(payload) : undefined
  const hookGatedRun = gated && hookGated(agent.data) ? hookGatedCall(payload, event) : undefined
  const command = gated
    ? agent.data === "agy"
      ? agyRun?.command
      : hookGated(agent.data)
        ? hookGatedRun?.command
        : commandOf(payload.tool_input)
    : undefined
  const folder =
    agent.data === "agy"
      ? agyRun?.cwd
      : hookGated(agent.data)
        ? hookGatedRun?.cwd
        : folderOf(payload, payload.tool_input)
  const gate: GateCall | undefined =
    command === undefined ||
    folder === undefined ||
    (event !== "PreToolUse" && event !== "PermissionRequest")
      ? undefined
      : {
          event,
          command,
          cwd: folder,
          ...(typeof payload.permission_mode === "string" && { mode: payload.permission_mode }),
          ...(typeof payload.transcript_path === "string" && {
            transcript: payload.transcript_path,
          }),
          ...(launch !== undefined && { launch }),
          ...(instance !== null && { instance }),
          ...(agent.data === "agy" &&
            typeof payload.stepIdx === "number" &&
            Number.isSafeInteger(payload.stepIdx) && { step: payload.stepIdx }),
          ...(agent.data === "agy" &&
            typeof payload.conversationId === "string" &&
            payload.conversationId.length <= 128 && { conversation: payload.conversationId }),
          // opencode's session and call, which tie its permission dialog to the hook that vetted it.
          ...(hookGated(agent.data) &&
            text(payload.session_id, 128) !== undefined && {
              conversation: text(payload.session_id, 128)!,
            }),
          ...(hookGatedRun?.call !== undefined && { call: hookGatedRun.call }),
          ...(hookGatedRun?.shell !== undefined && { shell: hookGatedRun.shell }),
        }
  return askOf(agent.data, event) || gate
    ? {
        report: sized,
        deadline: Math.round(relayGivesUp) - printMs,
        ...(gate && { gate }),
      }
    : { report: sized }
}

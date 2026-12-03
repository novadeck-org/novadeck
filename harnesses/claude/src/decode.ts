import { basename, dirname, extname } from "node:path"

import {
  absolute,
  folderField,
  withRequestCwd,
  planText,
  errorText,
  callId,
  replied,
  sessionId,
  sessionStart,
  subjectOf,
  text,
  withMode,
  shortName,
} from "@novadeck/harness-core/decode"
import type {
  ActivityEvent,
  Background,
  BackgroundJob,
  EventBase,
  HarnessEvent,
  PlanSource,
} from "@novadeck/harness-core/events"
import { isFields } from "@novadeck/harness-core/fields"
import { promptStart } from "@novadeck/harness-core/prompts"
import type { Report } from "@novadeck/harness-core/report"
import { oneLine } from "@novadeck/harness-core/tools"
import { agentLimits } from "@novadeck/protocol"

import { statusLine } from "./status-line.js"
import { folderOf, kindOf } from "./tools.js"

/**
 * Claude Code's hooks, as normalized facts. Each tool call's PostToolUse or
 * PostToolUseFailure also reports it as a `tool-called`, once, with what it counts as.
 *
 * SessionStart names the session running in the terminal, unless it is not the
 * terminal's own: a subagent's (it carries `agent_id`), or Claude Code running inside
 * Cursor. A turn starts with UserPromptSubmit, which Claude Code also sends with a task
 * notification as it starts a turn by itself, and ends with Stop, which lists background
 * tasks still running, or StopFailure on an API error; a subagent's stop ends only its
 * own work. PermissionRequest asks the person about a tool call, AskUserQuestion's as a
 * question and ExitPlanMode's as a plan to review, for the root agent or a subagent; the
 * call's PostToolUse or PostToolUseFailure from that actor means it was allowed. An
 * answered question's call gains its answers, and a plan may be edited in review, so
 * their results match loosely. A denial or an Esc fires nothing: the next turn settles
 * them. A prompt that timed out fires nothing either, but the turn runs on: the call's
 * result in the transcript settles the root's (see `transcript-watch.ts`).
 */
export const decode = (report: Report): readonly HarnessEvent[] =>
  withRequestCwd(withMode(decodeHook(report), report.payload), report.payload)

/** The tool name an elicitation of `server` goes by: it is no tool call, so it takes this. */
export const elicitationTool = (server: string): string => `mcp__${server}__elicitation`

/**
 * The SessionStart sources that announce a session at Claude Code's own input prompt.
 * Probed on 2026-10-01 (2.1.287): SessionStart never fired while its trust dialog or
 * first-run onboarding showed, nor while `--resume` without an id showed its session
 * picker; at a `startup`, a `clear`, a `resume` (as the runner restores a terminal with
 * `claude --resume <id>`, and as `--continue` does) or a `fork` (`--fork-session`) it
 * fired within about 150 ms of its empty prompt drawing.
 */
const atPrompt: ReadonlySet<string> = new Set(["startup", "clear", "resume", "fork"])

const decodeHook = ({ event, seq, instance, env, payload }: Report): readonly HarnessEvent[] => {
  const id = sessionId(payload.session_id)
  if (!id || payload.cursor_version !== undefined || env.cursor) return []
  const base: EventBase<"claude"> = { agent: "claude", sessionId: id, instance, startedAt: seq }
  const tool = text(payload.tool_name) ?? ""
  const actor = text(payload.agent_id) ?? null
  switch (event) {
    case "SessionStart": {
      if (actor) return []
      const cwd = absolute(payload.cwd)
      const transcript = absolute(payload.transcript_path)
      const source = text(payload.source)
      const evidence = sessionStart(source)
      return [
        {
          type: "session-observed",
          ...base,
          evidence,
          ...(source === "compact" && { compacted: true }),
          ...(atPrompt.has(source ?? "") && { atPrompt: true }),
          ...(cwd !== undefined && { cwd }),
          ...(transcript !== undefined && { transcript }),
        },
      ]
    }
    case "UserPromptSubmit": {
      // A subagent's prompt is its own work, not the root's turn; a background task's
      // result starts a turn by itself, as a task notification.
      if (actor) return []
      const prompt = text(payload.prompt) ?? ""
      const notified = taskNotification.test(prompt)
      return [
        // The tasks it names are done before the turn it starts.
        ...(notified
          ? finished(prompt).map((task): HarnessEvent => ({
              type: "task-ended",
              ...base,
              id: task,
            }))
          : []),
        ...(notified ? [...shellOutputs(base, prompt), ...shellsEnded(base, prompt)] : []),
        promptStart(base, prompt, notified),
      ]
    }
    case "Stop":
      return actor
        ? []
        : [
            // Before the turn's end, so the requests of those gone settle with it.
            ...subagentsRunning(base, payload.background_tasks),
            {
              type: "turn-ended",
              ...base,
              outcome: "completed",
              background: running(payload.background_tasks),
              ...replied(payload.last_assistant_message),
            },
            ...shellsRunning(base, payload.background_tasks),
          ]
    case "StopFailure": {
      if (actor) return []
      // Its `error` is a class (`rate_limit`, `overloaded`, `unknown`, ...), which is no
      // text for a person; the message it showed (`last_assistant_message`, "API Error: ...")
      // is, and `error_details` where it names more (probed 2026-10-15, 2.1.287).
      const error =
        errorText(payload.last_assistant_message) ??
        errorText(payload.error_details) ??
        (text(payload.error) === "unknown" ? undefined : errorText(payload.error))
      return [
        ...subagentsRunning(base, payload.background_tasks),
        {
          type: "turn-ended",
          ...base,
          outcome: "failed",
          ...(error && { error }),
          ...(payload.error === "rate_limit" && { limited: true as const }),
          // What a failed turn left running wakes the agent all the same, where it lists it.
          ...(Array.isArray(payload.background_tasks) && {
            background: running(payload.background_tasks),
          }),
        },
        ...shellsRunning(base, payload.background_tasks),
      ]
    }
    case "SubagentStart":
      return actor
        ? [
            {
              type: "subagent-started",
              ...base,
              actor,
              actorType: text(payload.agent_type) ?? null,
            },
          ]
        : []
    case "SubagentStop":
      return actor ? [{ type: "subagent-stopped", ...base, actor }] : []
    case "PermissionRequest":
      return [
        {
          type: "attention-requested",
          ...base,
          requestId: callId(actor, tool, payload.tool_input),
          actor,
          toolName: tool,
          ...subjectOf(payload.tool_input),
          ...(payload.tool_input !== undefined && { input: payload.tool_input }),
          kind:
            tool === "AskUserQuestion"
              ? "question"
              : tool === "ExitPlanMode"
                ? "plan"
                : "permission",
        },
        ...presented(base, actor, tool, payload.tool_input),
      ]
    case "Elicitation": {
      // An MCP server asks the person for input, as a form: a request of its own, named
      // `mcp__<server>__elicitation`, which its ElicitationResult settles.
      const server = text(payload.mcp_server_name)
      if (!server) return []
      const name = elicitationTool(server)
      const input = {
        mcp_server_name: server,
        message: payload.message,
        mode: payload.mode,
        requested_schema: payload.requested_schema,
      }
      const message = text(payload.message)
      return [
        {
          type: "attention-requested",
          ...base,
          requestId: callId(actor, name, input),
          actor,
          toolName: name,
          subject: message?.slice(0, agentLimits.subject) ?? null,
          choices: [],
          input,
          kind: "question",
        },
      ]
    }
    case "ElicitationResult": {
      const server = text(payload.mcp_server_name)
      if (!server) return []
      const name = elicitationTool(server)
      return [
        {
          type: "attention-resolved",
          ...base,
          requestId: callId(actor, name, null),
          actor,
          toolName: name,
          // The result doesn't repeat the form: it settles the actor's oldest.
          loose: true,
          outcome: "allowed",
        },
      ]
    }
    case "PostToolUse":
    case "PostToolUseFailure":
      return [
        {
          type: "attention-resolved",
          ...base,
          requestId: callId(actor, tool, payload.tool_input),
          actor,
          toolName: tool,
          // An answered question's call gains its answers, and a plan may be edited
          // in review.
          loose: tool === "AskUserQuestion" || tool === "ExitPlanMode",
          outcome: "allowed",
          // A failure that reached it as an abort: the person's Esc, not a tool's error.
          ...(payload.is_interrupt === true && { interrupted: true as const }),
        },
        ...drafted(base, actor, tool, payload),
        // A write that failed wrote nothing, and a task that failed to start runs nowhere.
        ...(event === "PostToolUse"
          ? [
              ...touched(base, actor, tool, payload.tool_input),
              ...started(base, tool, payload),
              ...(actor === null ? shells(base, tool, payload) : []),
            ]
          : []),
        {
          type: "tool-called",
          ...base,
          actor,
          toolName: tool,
          kind: kindOf(tool, payload.tool_input),
          ...(isFields(payload.tool_input) &&
            payload.tool_input.run_in_background === true && {
              background: true as const,
            }),
          ...folderField(folderOf(tool, payload.tool_input, payload.cwd)),
        },
      ]
    case "StatusLine":
      return statusLine(base, payload)
    default:
      return []
  }
}

/**
 * The prompt of a turn Claude Code starts by itself once a background task finishes,
 * which its transcript records in the person's place.
 */
export const taskNotification = /^\s*<task-notification>/

// The ids of the tasks a notification names, as `<task-id>` elements.
const finished = (prompt: string): string[] =>
  [...prompt.matchAll(/<task-id>([^<\s]{1,256})<\/task-id>/g)].map(([, id]) => id!)

/**
 * The root's background shells a call tells of, from its result (probed 2026-11-10, 2.1.316):
 * a Bash run in the background starts one, by its `backgroundTaskId`, with the command it
 * was given; TaskStop ends one the agent stopped (`task_id`), which writes no notification.
 * A TaskStop of a subagent (`task_type` `local_agent`) ends that subagent instead, which
 * fires no SubagentStop (probed 2026-11-20, 2.1.328, fixtures/subagent-ends.probe.json). A
 * Monitor is no shell. A subagent's calls are its own.
 */
const shells = (
  base: EventBase<"claude">,
  tool: string,
  payload: Report["payload"],
): HarnessEvent[] => {
  const result = isFields(payload.tool_response) ? payload.tool_response : {}
  if (tool === "TaskStop") {
    const stopped = shortName(result.task_id, agentLimits.name)
    if (stopped === undefined) return []
    return result.task_type === "local_agent"
      ? [{ type: "subagent-stopped", ...base, actor: stopped }]
      : [{ type: "shell-ended", ...base, id: stopped, code: null }]
  }
  const id = tool === "Bash" ? shortName(result.backgroundTaskId, agentLimits.name) : undefined
  const command = isFields(payload.tool_input) ? errorText(payload.tool_input.command) : undefined
  return id === undefined || command === undefined
    ? []
    : [{ type: "shell-started", ...base, id, command }]
}

/**
 * The shells a Stop's list of background tasks leaves running, for any other to have ended
 * unseen (see `shells-listed`); none where it lists none, as a hook of an older release.
 */
const shellsRunning = (base: EventBase<"claude">, tasks: unknown): HarnessEvent[] => {
  if (!Array.isArray(tasks)) return []
  const ids = (tasks as unknown[]).flatMap((task) => {
    const { type, id, status } = isFields(task) ? task : ({} as Record<string, unknown>)
    const named = shortName(id, agentLimits.name)
    return type === "shell" && status === "running" && named !== undefined ? [named] : []
  })
  return [{ type: "shells-listed", ...base, ids }]
}

/**
 * The subagents a Stop's list of background tasks names running, nested ones included, for
 * any other to have ended unseen (see `subagents-listed`): a subagent stopped from Claude
 * Code's task list, and the children that died with it, which fire no SubagentStop (probed
 * 2026-11-20, 2.1.328, fixtures/subagent-ends.probe.json). None where it lists none, as a
 * hook of an older release: no list is not an empty one.
 */
const subagentsRunning = (base: EventBase<"claude">, tasks: unknown): HarnessEvent[] => {
  if (!Array.isArray(tasks)) return []
  const subagents = (tasks as unknown[]).flatMap((task) => {
    const fields = isFields(task) ? task : ({} as Record<string, unknown>)
    const id = shortName(fields.id, agentLimits.name)
    if (fields.type !== "subagent" || fields.status !== "running" || id === undefined) return []
    return [{ id, type: text(fields.agent_type) ?? null }]
  })
  return [{ type: "subagents-listed", ...base, subagents }]
}

// How a notification's summary tells a command's exit code: "completed (exit code 0)",
// "failed with exit code 3" (probed 2026-11-10, 2.1.316).
const exitCode = /exit code (-?\d{1,10})/

/**
 * The shells a task notification (a prompt, or the transcript's record of it) says ended, each
 * with its exit code where its summary tells it. A task of another kind is turned away by
 * the activity, which knows no shell of its id.
 */
export const shellsEnded = (base: EventBase<"claude">, notification: string): ActivityEvent[] =>
  notification
    .split("<task-notification>")
    .slice(1)
    .flatMap((each) => {
      const id = shortName(/<task-id>([^<]*)<\/task-id>/.exec(each)?.[1], agentLimits.name)
      if (id === undefined) return []
      const code = exitCode.exec(/<summary>([^<]*)<\/summary>/.exec(each)?.[1] ?? "")?.[1]
      return [{ type: "shell-ended", ...base, id, code: code === undefined ? null : Number(code) }]
    })

// How the result of a background Bash names the file its output is in (probed 2026-11-10,
// 2.1.316): "Command running in background with ID: <id>. Output is being written to: <path>.
// You will be notified…". The path may hold spaces, so it ends at its `.output` and the
// sentence's stop, and is read with no assumption of its separators.
const backgrounded =
  /Command running in background with ID: ([^\s.]{1,256})\. Output is being written to: (.{1,4096}?\.output)\.(?:\s|$)/

/**
 * The output files of background shells a text says: the result of the Bash call that
 * backgrounded one, and a task notification's `<output-file>` (the prompt, or the
 * transcript's record of it), each by its task's id. The hook of that call does not carry
 * the path, so it comes from the transcript, before or after the hook's `shell-started`.
 */
export const shellOutputs = (base: EventBase<"claude">, notice: string): ActivityEvent[] => {
  const told = (id: string | undefined, path: string | undefined): ActivityEvent[] => {
    const named = shortName(id, agentLimits.name)
    const file = path?.trim()
    return named === undefined || !file || file.length > agentLimits.path
      ? []
      : [{ type: "shell-output", ...base, id: named, path: file }]
  }
  const [, id, path] = backgrounded.exec(notice) ?? []
  return [
    ...told(id, path),
    ...notice
      .split("<task-notification>")
      .slice(1)
      .flatMap((each) =>
        told(
          /<task-id>([^<]*)<\/task-id>/.exec(each)?.[1],
          /<output-file>([^<]*)<\/output-file>/.exec(each)?.[1],
        ),
      ),
  ]
}

// The most a wake-up may be set out, as ScheduleWakeup clamps it: a minute to an hour.
const wakeDelayMs = { least: 60_000, most: 3_600_000 } as const

// The first line of what the agent wrote, cut to what the protocol takes; undefined if blank.
const firstLine = (value: unknown): string | undefined => {
  const line = oneLine(errorText(value) ?? "").slice(0, agentLimits.description)
  return line === "" ? undefined : line
}

/**
 * What a call that leaves something to wake the agent says of it, from its result (probed
 * 2026-10-24, 2.1.310): a background command's `backgroundTaskId`, a Monitor's `taskId`
 * with its timeout and whether it is persistent, and ScheduleWakeup's `scheduledFor`, in
 * epoch milliseconds, which Claude Code rounds to the minute; its `delaySeconds` from the
 * call's input stands in where a result has none.
 */
const started = (
  base: EventBase<"claude">,
  tool: string,
  payload: Report["payload"],
): HarnessEvent[] => {
  const fields = isFields(payload.tool_input) ? payload.tool_input : {}
  const result = isFields(payload.tool_response) ? payload.tool_response : {}
  if (tool === "ScheduleWakeup") {
    const scheduled = result.scheduledFor
    const delay = fields.delaySeconds
    const at =
      typeof scheduled === "number" && Number.isFinite(scheduled)
        ? scheduled
        : typeof delay === "number" && Number.isFinite(delay)
          ? base.startedAt + Math.min(wakeDelayMs.most, Math.max(wakeDelayMs.least, delay * 1000))
          : undefined
    const reason = firstLine(fields.reason)
    // Named by its call, as a result with no id of its own is.
    const id = shortName(payload.tool_use_id, agentLimits.name) ?? `${tool}:${base.startedAt}`
    return at === undefined
      ? []
      : [{ type: "wake-scheduled", ...base, id, at, reason: reason ?? null }]
  }
  const id =
    tool === "Bash" ? result.backgroundTaskId : tool === "Monitor" ? result.taskId : undefined
  const named = shortName(id, agentLimits.name)
  if (named === undefined) return []
  const timeout = result.timeoutMs
  const persistent = result.persistent === true
  return [
    {
      type: "task-started",
      ...base,
      id: named,
      until:
        !persistent && typeof timeout === "number" && Number.isFinite(timeout) && timeout > 0
          ? base.startedAt + timeout
          : null,
      ...(persistent && { persistent: true as const }),
    },
  ]
}

/**
 * The background tasks a Stop lists still running, each of which starts a turn by itself
 * once done, with a task notification (probed 2026-10-04, 2.1.289: a background subagent
 * and a background command each did): its subagents, by their type, and the rest, as
 * commands, of which only the shell jobs and Monitors are listed. Each names its status, and only a running one counts.
 */
const running = (tasks: unknown): Background => {
  const listed = Array.isArray(tasks) ? (tasks as unknown[]) : []
  const live = listed.filter(
    (task): task is { type?: unknown } =>
      typeof task === "object" &&
      task !== null &&
      (task as { status?: unknown }).status === "running",
  )
  const agents = live.filter(({ type }) => type === "subagent").length
  // Each command's id, the agent's own words for it and the command, as the Stop gives them.
  const jobs = live.flatMap((task): BackgroundJob[] => {
    const { type, id, description, command } = task as Record<string, unknown>
    const named = shortName(id, agentLimits.name)
    // Only a shell job and a Monitor carry a command; the other kinds Claude Code lists
    // (dreaming, a teammate, a workflow) have none to tell whether they end. A Monitor was
    // listed as a shell until Claude Code gave it a type of its own (probed 2026-12-03,
    // 2.1.336: `monitor`, fixtures/monitor.probe.json).
    if ((type !== "shell" && type !== "monitor") || named === undefined) return []
    // The command, as Claude Code cut it, and `errorText` cuts it again.
    const run = errorText(command) ?? ""
    const said = firstLine(description)
    return [{ id: named, description: said === run.trim() ? null : (said ?? null), command: run }]
  })
  return { agents, tasks: live.length - agents, ...(jobs.length > 0 && { jobs }) }
}

// Tools that write a file their input names by `file_path`; NotebookEdit's is `notebook_path`.
const writers: ReadonlySet<string> = new Set(["Write", "Edit", "MultiEdit"])

/** A Markdown file named by an absolute path. */
const markdown = (value: unknown): string | undefined => {
  const path = absolute(value)
  return path && extname(path) === ".md" ? path : undefined
}

/**
 * A file plan mode drafts a plan in: Markdown in a `plans` folder, as Claude Code keeps
 * them (`~/.claude/plans`, or the config folder's). A plans folder set elsewhere shows
 * when the plan is presented, which names its file whatever the folder.
 */
export const planFile = (value: unknown): string | undefined => {
  const path = markdown(value)
  return path && basename(dirname(path)) === "plans" ? path : undefined
}

// A file a writer wrote or edited, by the absolute path its input names.
const touched = (
  base: EventBase<"claude">,
  actor: string | null,
  tool: string,
  input: unknown,
): HarnessEvent[] => {
  if (!writers.has(tool) && tool !== "NotebookEdit") return []
  const { file_path: file, notebook_path: notebook } = (input ?? {}) as Record<string, unknown>
  const path = absolute(file) ?? absolute(notebook)
  return path ? [{ type: "file-touched", ...base, actor, path }] : []
}

// A plan drafted in plan mode: the file its writer wrote.
const drafted = (
  base: EventBase<"claude">,
  actor: string | null,
  tool: string,
  payload: Report["payload"],
): HarnessEvent[] => {
  if (!writers.has(tool) || payload.permission_mode !== "plan") return []
  const path = planFile((payload.tool_input as { file_path?: unknown } | undefined)?.file_path)
  return path ? [{ type: "plan-observed", ...base, actor, plan: { kind: "file", path } }] : []
}

/** A plan a call presents for review: its file, or its text when it names none. */
export const presentedPlan = (tool: string, input: unknown): PlanSource | undefined => {
  if (tool !== "ExitPlanMode") return undefined
  const { plan, planFilePath } = (input ?? {}) as { plan?: unknown; planFilePath?: unknown }
  // Claude Code names the file itself, replacing whatever the model passed.
  const path = markdown(planFilePath)
  if (path) return { kind: "file", path }
  if (typeof plan !== "string" || !plan) return undefined
  return { kind: "text", ...planText(plan) }
}

const presented = (
  base: EventBase<"claude">,
  actor: string | null,
  tool: string,
  input: unknown,
): HarnessEvent[] => {
  const plan = presentedPlan(tool, input)
  return plan ? [{ type: "plan-observed", ...base, actor, plan }] : []
}

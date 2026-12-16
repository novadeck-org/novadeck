import {
  absolute,
  sessionId,
  sessionStart,
  subjectOf,
  text,
  versionName,
  withRequestCwd,
} from "@novadeck/harness-core/decode"
import type { EventBase, HarnessEvent, ToolKind } from "@novadeck/harness-core/events"
import { promptStart } from "@novadeck/harness-core/prompts"
import type { Report } from "@novadeck/harness-core/report"

import { recalled, remember, type PendingCall } from "./calls.js"
import { guessTranscript, namedTranscript } from "./transcripts.js"

/**
 * Grok Build hook reports as normalized facts (minimal until probe fixtures land).
 * Session ids may appear as `session_id`, `conversation_id`, or `sessionId`.
 */
const idOf = (payload: Report["payload"]): string | undefined =>
  sessionId(payload.session_id) ??
  sessionId(payload.conversation_id) ??
  sessionId(payload.sessionId)

export const decode = (report: Report): readonly HarnessEvent[] =>
  withRequestCwd(decodeReport(report), report.payload)

const decodeReport = ({ event, seq, instance, payload }: Report): readonly HarnessEvent[] => {
  const id = idOf(payload)
  if (!id) return []
  const base: EventBase<"cursor"> = { agent: "cursor", sessionId: id, instance, startedAt: seq }
  switch (event) {
    case "SessionStart": {
      const source = text(payload.source) ?? text(payload.reason) ?? "startup"
      const cwd = absolute(payload.cwd) ?? absolute(payload.workspace)
      const transcript =
        namedTranscript({ payload })?.transcript ??
        (cwd !== undefined ? guessTranscript(cwd, id) : undefined)
      return [
        {
          type: "session-observed",
          ...base,
          evidence: sessionStart(source),
          atPrompt: true,
          ...(cwd !== undefined && { cwd }),
          ...(transcript !== undefined && { transcript }),
        },
        ...(versionName(payload.version) !== undefined
          ? [
              {
                type: "telemetry-observed" as const,
                ...base,
                version: versionName(payload.version)!,
              },
            ]
          : []),
      ]
    }
    case "UserPromptSubmit": {
      const prompt =
        typeof payload.prompt === "string"
          ? payload.prompt
          : typeof payload.text === "string"
            ? payload.text
            : ""
      return [promptStart(base, prompt, false)]
    }
    case "Stop":
      return [
        {
          type: "turn-ended",
          ...base,
          outcome: "completed",
        },
      ]
    case "StopCancelled":
      return [
        {
          type: "turn-ended",
          ...base,
          outcome: "interrupted",
        },
        ...denied(base, payload, id),
      ]
    case "PreToolUse": {
      const call = pendingCall(payload)
      if (call) remember(id, call)
      if (!call) return []
      const kind =
        call.tool === "ask_user_question" || call.tool === "AskQuestion"
          ? "question"
          : call.tool === "exit_plan_mode"
            ? "plan"
            : undefined
      if (!kind) return []
      return [
        {
          type: "attention-requested",
          ...base,
          requestId: call.id,
          actor: null,
          toolName: call.tool,
          kind,
          ...subjectOf(call.input),
          ...(call.input !== undefined && { input: call.input }),
        },
      ]
    }
    case "Notification":
      return notification(base, payload, id)
    case "PermissionDenied":
      return denied(base, payload, id)
    case "PostToolUse":
    case "PostToolUseFailure": {
      const name = text(payload.tool_name) ?? text(payload.toolName)
      if (!name) return []
      const folder = absolute(payload.cwd)
      const request = text(payload.tool_use_id) ?? text(payload.toolUseId)
      const question =
        name === "ask_user_question" || name === "AskQuestion" || name === "AskUserQuestion"
      const input = payload.tool_input ?? payload.toolInput
      return [
        ...(request && (event === "PostToolUse" || question)
          ? [
              {
                type: "attention-resolved" as const,
                ...base,
                requestId: request,
                actor: null,
                toolName: name,
                loose: false,
                outcome: (event === "PostToolUse" ? "allowed" : "denied") as
                  | "allowed"
                  | "denied",
              },
            ]
          : []),
        {
          type: "tool-called",
          ...base,
          actor: null,
          toolName: name,
          kind: kindOf(name, input),
          ...(payload.isBackgrounded === true && { background: true as const }),
          ...(folder !== undefined && { folder }),
        },
      ]
    }
    default:
      return []
  }
}

const pendingCall = (payload: Report["payload"]): PendingCall | undefined => {
  const tool = text(payload.tool_name) ?? text(payload.toolName)
  const request = text(payload.tool_use_id) ?? text(payload.toolUseId)
  if (!tool || !request) return undefined
  return { id: request, tool, input: payload.tool_input ?? payload.toolInput }
}

/** A permission prompt is about the session's latest call. Other notifications ask nothing. */
const notification = (
  base: EventBase<"cursor">,
  payload: Report["payload"],
  session: string,
): readonly HarnessEvent[] => {
  const kind = text(payload.notification_type) ?? text(payload.notificationType)
  if (kind !== "permission_prompt") return []
  const call = recalled(session)
  if (!call) return []
  return [
    {
      type: "attention-requested",
      ...base,
      requestId: call.id,
      actor: null,
      toolName: call.tool,
      kind: "permission",
      ...subjectOf(call.input),
      ...(call.input !== undefined && { input: call.input }),
    },
  ]
}

/** A declined or cancelled prompt settles the call it was about. */
const denied = (
  base: EventBase<"cursor">,
  payload: Report["payload"],
  session: string,
): readonly HarnessEvent[] => {
  const reason = text(payload.reason)
  if (reason !== undefined && reason !== "permission_rejected" && reason !== "permission_cancelled")
    return []
  const call = pendingCall(payload) ?? recalled(session)
  if (!call) return []
  return [
    {
      type: "attention-resolved",
      ...base,
      requestId: call.id,
      actor: null,
      toolName: call.tool,
      loose: false,
      outcome: "denied",
    },
  ]
}

/**
 * Grok's model-facing shell is `Shell`; the hook names the call `run_terminal_command`.
 * Novadeck MCP goes through `CallMcpTool` with `server: "novadeck"` (or a `novadeck_*` name).
 */
const kindOf = (name: string, input?: unknown): ToolKind => {
  if (name.startsWith("novadeck_")) return "novadeck"
  if (name === "CallMcpTool" && input && typeof input === "object") {
    const fields = input as Record<string, unknown>
    const server = typeof fields.server === "string" ? fields.server : undefined
    if (server === "novadeck") return "novadeck"
  }
  return "work"
}

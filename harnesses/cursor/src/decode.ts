import {
  absolute,
  sessionId,
  sessionStart,
  text,
  versionName,
  withRequestCwd,
} from "@novadeck/harness-core/decode"
import type { EventBase, HarnessEvent } from "@novadeck/harness-core/events"
import { promptStart } from "@novadeck/harness-core/prompts"
import type { Report } from "@novadeck/harness-core/report"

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
      return [
        {
          type: "session-observed",
          ...base,
          evidence: sessionStart(source),
          atPrompt: true,
          ...(cwd !== undefined && { cwd }),
        },
        ...(versionName(payload.version) !== undefined
          ? [{ type: "telemetry-observed" as const, ...base, version: versionName(payload.version)! }]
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
    default:
      return []
  }
}
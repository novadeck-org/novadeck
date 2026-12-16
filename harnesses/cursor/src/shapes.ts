import { fieldsOf, parseFields } from "@novadeck/harness-core/fields"
import { classify, tagKeys, type Shape, type ShapeLists, type TranscriptStore } from "@novadeck/harness-core/shapes"
import { conversational as piConversational, shapes as piShapes } from "@novadeck/harness-pi/shapes"

/**
 * Grok Build session JSONL (`{role, message}` and `turn_ended`), plus the Pi-shaped
 * scaffold fixtures the contract tests still hold.
 */
export const lists: ShapeLists = {
  read: ["record:user", "record:assistant", "block:text", "block:tool_use", "block:tool_result"],
  skipped: ["record:turn_ended", "tag:timestamp", "tag:user_query"],
}

const verdicts = classify(lists)

const grokKeys = (line: string): string[] => {
  const record = parseFields(line)
  if (!record) return []
  if (record.type === "turn_ended") return ["record:turn_ended"]
  if (record.role !== "user" && record.role !== "assistant") return []
  const message = fieldsOf(record.message)
  const role = String(record.role)
  const content = Array.isArray(message?.content) ? message.content : []
  return [
    `record:${role}`,
    ...content.flatMap((one) => {
      const block = fieldsOf(one)
      if (!block) return []
      const type = String(block.type ?? "untyped")
      return [
        `block:${type}`,
        ...(role === "user" && type === "text" && typeof block.text === "string"
          ? tagKeys(block.text)
          : []),
      ]
    }),
  ]
}

/** Whether a shape sits in the conversation the chat shows. */
export const conversational = (key: string): boolean =>
  key === "record:user" ||
  key === "record:assistant" ||
  key.startsWith("block:") ||
  piConversational(key)

/** The shapes one line holds: Grok's own records, else a Pi-shaped scaffold line. */
export const shapes = (line: string): readonly Shape[] => {
  const keys = grokKeys(line)
  return keys.length > 0 ? verdicts(keys) : piShapes(line)
}

/** Session files under `~/.grok` (`Harness.home`). */
export const store: TranscriptStore = {
  folder: "agent-host",
  file: /agent-transcripts[/\\][^/\\]+[/\\][^/\\]+\.jsonl$/,
}

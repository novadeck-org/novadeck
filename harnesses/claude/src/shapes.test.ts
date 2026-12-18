import { loadProbe } from "@novadeck/harness-core/testing/probes"
import { describe, expect, it } from "vitest"

import { signature } from "./narration.test-support.js"
import { conversational, shapes } from "./shapes.js"
import { transcripts } from "./transcripts.js"

const keys = (record: object) =>
  shapes(JSON.stringify(record)).map(({ key, verdict }) => `${key} ${verdict}`)
const said = (content: string) => keys({ type: "user", message: { role: "user", content } })

describe("Claude Code's shapes", () => {
  it("read the model's update, and skip the thinking its terminal doesn't show", () => {
    const thinking = (block: object) =>
      keys({ type: "assistant", message: { role: "assistant", content: [block] } })
    expect(
      thinking({ type: "thinking", thinking: "Hi.", signature: signature("narration") }),
    ).toEqual(["block:assistant/narration read"])
    for (const block of [
      { type: "thinking", thinking: "", signature: signature("thinking") },
      { type: "thinking", thinking: "Hi.", signature: signature("thinking") },
      { type: "thinking", thinking: "", signature: signature("narration") },
      { type: "redacted_thinking", data: "x" },
    ])
      expect(thinking(block)).toEqual([`block:assistant/${block.type} skipped`])
  })

  it("read a paste only where the decoder unwraps it", () => {
    expect(said('<pasted_content id="a">\nx\n</pasted_content id="a">\n')).toEqual([
      "block:user/text read",
      "tag:pasted_content read",
    ])
    expect(said('see: \n\n<pasted_content id="a">\nx\n</pasted_content id="a">\n')).toEqual([
      "block:user/text read",
      "wrap:pasted_content read",
    ])
    // A form the decoder doesn't unwrap shows raw, and is no shape it knows.
    expect(said('<pasted_content id="a" lines="1">x</pasted_content id="a">')).toEqual([
      "block:user/text read",
      "wrap:pasted_content/raw unknown",
    ])
  })

  it("key a queued prompt by who gave it and how, so the person's alone reads", () => {
    const queued = (attachment: object) =>
      keys({
        type: "attachment",
        attachment: { type: "queued_command", prompt: "go", ...attachment },
      })
    expect(queued({ origin: { kind: "human" }, commandMode: "prompt" })).toEqual([
      "attachment:queued_command/human/prompt read",
    ])
    expect(queued({ origin: { kind: "remote" }, commandMode: "prompt" })).toEqual([
      "attachment:queued_command/remote/prompt unknown",
    ])
    expect(queued({ origin: { kind: "human" }, commandMode: "bash" })).toEqual([
      "attachment:queued_command/human/bash unknown",
    ])
  })

  it("read a queued prompt as the decoder does, with no mode as a prompt and any other mode not", () => {
    const record = (attachment: object) => ({
      type: "attachment",
      timestamp: "2026-10-26T00:00:00.000Z",
      attachment: {
        type: "queued_command",
        prompt: "go",
        origin: { kind: "human" },
        ...attachment,
      },
    })
    for (const mode of [undefined, null, 1, "prompt", "bash"]) {
      const line = record(mode === undefined ? {} : { commandMode: mode })
      const read = keys(line).every((key) => key.endsWith(" read"))
      expect(read, String(mode)).toBe(transcripts.items(JSON.stringify(line)).length > 0)
    }
  })

  it("key what Claude Code writes for itself, and its queue, a level deeper", () => {
    expect(
      keys({
        type: "user",
        isMeta: true,
        message: { content: "<system-reminder>x</system-reminder>" },
      }),
    ).toEqual(["meta:user skipped", "meta:user/tag:system-reminder skipped"])
    expect(
      keys({ type: "attachment", isMeta: true, attachment: { type: "queued_command" } }),
    ).toEqual(["meta:attachment/queued_command unknown"])
    expect(keys({ type: "queue-operation", operation: "enqueue" })).toEqual([
      "record:queue-operation/enqueue skipped",
    ])
    expect(keys({ type: "queue-operation", operation: "absorb" })).toEqual([
      "record:queue-operation/absorb unknown",
    ])
  })

  it("skip the refusal record and still read the tool result and the person's reply", () => {
    const call = {
      id: "toolu_1",
      name: "Bash",
      input: { command: "touch approved.txt" },
      message: "The tool use was rejected.",
    }
    const declined = { type: "declined-call", sessionId: "s", call }
    expect(keys(declined)).toEqual(["record:declined-call skipped"])
    expect(transcripts.items(JSON.stringify(declined))).toEqual([])
    const content = [
      { type: "tool_result", tool_use_id: call.id, is_error: true, content: call.message },
      { type: "text", text: "Use a different file name" },
    ]
    expect(keys({ type: "user", message: { role: "user", content } })).toEqual([
      "block:user/tool_result read",
      "block:user/text read",
    ])
  })

  it("skip how a session reaches the model, and where it came from, as captured", () => {
    const probe = loadProbe(import.meta.dirname, "route.probe.json") as {
      lines: { route: string[]; [kind: string]: string | string[] }
    }
    const { route, ...others } = probe.lines
    const lines = [...route, ...Object.values(others).flat()]
    // Claude Code 2.1.337 writes the route at a session's start, after each request and at
    // its exit, so every session has it: one unknown failed every E2E job of that release.
    expect(route.length).toBeGreaterThan(1)
    for (const line of lines) {
      const type = (JSON.parse(line) as { type: string }).type
      expect(keys(JSON.parse(line) as object), line).toEqual([`record:${type} skipped`])
      expect(transcripts.items(line), line).toEqual([])
    }
  })

  it("count a prompt of the person's a turn took in some new way as the conversation's (#482)", () => {
    const queued = (commandMode: string) =>
      shapes(
        JSON.stringify({
          type: "attachment",
          attachment: {
            type: "queued_command",
            prompt: "hi",
            commandMode,
            origin: { kind: "human" },
          },
        }),
      )
    expect(queued("bash")).toEqual([
      { key: "attachment:queued_command/human/bash", verdict: "unknown" },
    ])
    expect(conversational("attachment:queued_command/human/bash")).toBe(true)
    // One marked meta is Claude Code's own, which the chat leaves out as it is.
    expect(conversational("attachment:queued_command/human/prompt/meta")).toBe(false)
    // Others' queued messages, and attachments of context, stay metadata.
    expect(conversational("attachment:queued_command/peer/prompt")).toBe(false)
    expect(conversational("attachment:brand_new_context")).toBe(false)
    expect(conversational("record:brand-new-record")).toBe(false)
    expect(conversational("block:assistant/hologram")).toBe(true)
  })
})

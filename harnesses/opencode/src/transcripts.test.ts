import { loadProbe } from "@novadeck/harness-core/testing/probes"
import { describe, expect, it } from "vitest"

import { shapes } from "./shapes.js"
import { transcripts, typedEntry } from "./transcripts.js"

type Probe = { readonly transcript: readonly unknown[]; readonly child: readonly unknown[] }
const session = loadProbe(import.meta.dirname, "session.probe.json") as Probe
const lines = session.transcript.map((line) => JSON.stringify(line))
const items = lines.flatMap((line) => transcripts.items(line))

describe("the transcript Novadeck's plugin writes (probed 2026-11-22, 1.19.6)", () => {
  it("holds each of the person's prompts, and the deliveries the plugin added to them as such", () => {
    const said = items.filter((item) => item.role === "user").map((item) => item.text)
    expect(said).toEqual([
      "PING please",
      "<novadeck-messages>AT-PROMPT</novadeck-messages>",
      "BASH it",
      "QUESTION now",
      "SUBAGENT go",
      "<novadeck-messages>AT-STOP</novadeck-messages>",
    ])
  })

  it("holds the agent's words", () => {
    const words = items.filter((item) => item.role === "assistant" && item.kind === "text")
    expect(words.map((item) => item.text)).toEqual(["OK.", "OK.", "OK.", "OK.", "OK."])
  })

  it("holds each tool call with its result, paired by the call's id", () => {
    const calls = items.filter((item) => item.kind === "tool-call")
    const results = items.filter((item) => item.kind === "tool-result")
    expect(calls.map((item) => item.tool)).toEqual(["novadeck_ping", "bash", "question", "task"])
    expect(results.map((item) => item.call)).toEqual(calls.map((item) => item.call))
    const bash = results[1]!
    expect(bash.text).toContain("approved")
    expect(bash.text).toContain("<novadeck-messages>AT-TOOL</novadeck-messages>")
    expect(bash.outcome).toEqual(expect.objectContaining({ failed: false, exit: 0 }))
    expect(calls[1]!.run).toEqual(expect.objectContaining({ kind: "run", detail: "echo approved" }))
    expect(calls[3]!.run).toEqual(expect.objectContaining({ kind: "agent", subagent: true }))
  })

  it("reads the notices printed after a delivery in the same part as notices of their own", () => {
    const delivery = "<novadeck-messages>AT-PROMPT</novadeck-messages>"
    const notice = "Novadeck · Worktrees\n@newtz gave you its worktree on fix/x."
    const line = JSON.stringify({
      type: "prompt",
      info: { id: "msg_1", role: "user", time: { created: 1_000 } },
      parts: [
        { type: "text", text: "PING please", id: "prt_1" },
        { type: "text", text: `${delivery}\n\n${notice}`, synthetic: true, id: "prt_2" },
      ],
    })
    expect(transcripts.items(line).map(({ role, note, text }) => [role, note?.type, text])).toEqual(
      [
        ["user", undefined, "PING please"],
        ["user", undefined, `${delivery}\n\n${notice}`],
        ["note", "notice", notice],
      ],
    )
  })

  it("notes which agent each prompt went to, so its plan agent shows", () => {
    const modes = items.filter((item) => item.role === "note")
    expect(modes.map((item) => item.note)).toEqual(
      Array.from({ length: 5 }, () => ({ type: "mode", mode: "not-plan" })),
    )
  })

  it("tells what the person typed apart from what the plugin added", () => {
    const typed = lines.flatMap((line) => typedEntry(line)?.text ?? [])
    expect(typed).toEqual(["PING please", "BASH it", "QUESTION now", "SUBAGENT go"])
  })

  it("keeps a subagent's session apart, beside the root's", async () => {
    const root = "/home/person/.config/novadeck/shell/plugins/opencode/sessions/ses_root0001.jsonl"
    expect(await transcripts.locate(root, "ses_root0001", "ses_child0001")).toBe(
      "/home/person/.config/novadeck/shell/plugins/opencode/sessions/ses_child0001.jsonl",
    )
    const child = session.child.flatMap((line) => transcripts.items(JSON.stringify(line)))
    expect(child.filter((item) => item.role === "assistant").map((item) => item.text)).toEqual([
      "child says hi",
    ])
  })
})

describe("a prompt that carries an image", () => {
  const line = JSON.stringify({
    type: "prompt",
    info: { id: "msg_1", role: "user", agent: "build", time: { created: 5 } },
    parts: [
      { id: "prt_1", type: "text", text: "what is this?" },
      {
        id: "prt_2",
        type: "file",
        mime: "image/png",
        filename: "a.png",
        url: "data:image/png;base64,iVBORw0K",
      },
    ],
  })

  it("holds the image with the words it came with", () => {
    expect(transcripts.images(line)).toEqual([{ mime: "image/png", base64: "iVBORw0K" }])
    const words = transcripts.items(line).find((item) => item.role === "user")
    expect(words).toEqual(
      expect.objectContaining({ text: "what is this?", images: [{ index: 0, mime: "image/png" }] }),
    )
  })

  it("names a file the image was saved in, where its url names one", () => {
    const saved = line.replace("data:image/png;base64,iVBORw0K", "file:///home/person/a.png")
    expect(transcripts.images(saved)).toEqual([{ mime: "image/png", file: "/home/person/a.png" }])
  })
})

describe("a tool call that failed", () => {
  it("is a failed result, as a refused permission's is", () => {
    const line = JSON.stringify({
      type: "part",
      role: "assistant",
      part: {
        id: "prt_1",
        type: "tool",
        tool: "bash",
        callID: "toolu_1",
        state: {
          status: "error",
          input: { command: "echo approved" },
          error: "The user rejected permission to use this specific tool call.",
          time: { start: 1, end: 2 },
        },
      },
    })
    const [, result] = transcripts.items(line)
    expect(result).toEqual(
      expect.objectContaining({
        kind: "tool-result",
        outcome: expect.objectContaining({ failed: true }),
      }),
    )
  })
})

describe("a tool call as it runs and once it ended", () => {
  const part = (state: Record<string, unknown>, tool = "bash") => ({
    id: "prt_9",
    type: "tool",
    tool,
    callID: "toolu_9",
    state: { input: { command: "sleep 5" }, time: { start: 1 }, ...state },
  })
  const line = (fields: Record<string, unknown>) =>
    JSON.stringify({ type: "part", role: "assistant", ...fields })

  it("is the call alone as it starts, which the chat shows running", () => {
    const read = transcripts.items(line({ part: part({ status: "running" }), call: true }))
    expect(read.map((item) => item.kind)).toEqual(["tool-call"])
  })

  it("is its result alone once it ended, where its call was written as it started", () => {
    const ended = part({ status: "completed", output: "done", metadata: { exit: 0 } })
    const read = transcripts.items(line({ part: ended, called: true }))
    expect(read.map((item) => item.kind)).toEqual(["tool-result"])
    // Without that, as a resumed session's history has it, both.
    expect(transcripts.items(line({ part: ended })).map((item) => item.kind)).toEqual([
      "tool-call",
      "tool-result",
    ])
  })

  it("failed where bash stopped it at its timeout, though it completed", () => {
    const stopped = part({
      status: "completed",
      output:
        "(no output)\n\n<shell_metadata>\nshell tool terminated command after exceeding timeout 1000 ms. If this command is expected to take longer…\n</shell_metadata>",
    })
    const [, result] = transcripts.items(line({ part: stopped }))
    expect(result?.outcome).toEqual(expect.objectContaining({ failed: true }))
  })

  it("counts an edit's change from the diff opencode keeps beside it", () => {
    const diff =
      "Index: /p/a.ts\n===\n--- /p/a.ts\n+++ /p/a.ts\n@@ -1,3 +1,4 @@\n const a = 1\n-const b = 2\n+const b = 20\n+const bb = 21\n const c = 3\n"
    const edited = part(
      { status: "completed", output: "Edit applied.", metadata: { diff } },
      "edit",
    )
    const [, result] = transcripts.items(line({ part: edited }))
    expect(result?.outcome?.change).toEqual(expect.objectContaining({ added: 2, removed: 1 }))
  })

  it("names the tool a call of one it wasn't offered tried", () => {
    const invalid = part(
      {
        status: "completed",
        input: { tool: "frobnicate", error: "Model tried to call unavailable tool 'frobnicate'." },
        output: "The arguments provided to the tool are invalid",
      },
      "invalid",
    )
    const [call] = transcripts.items(line({ part: invalid }))
    expect(call?.run).toEqual(expect.objectContaining({ kind: "other", title: "frobnicate" }))
  })
})

describe("what the plugin's lines say beyond the probe's session (probed 2026-11-22, 1.19.6)", () => {
  const part = (extra: Record<string, unknown>, line: Record<string, unknown> = {}) =>
    JSON.stringify({ type: "part", role: "assistant", part: extra, ...line })

  it("notes the person's yes to its plan review, from the result of plan_exit", () => {
    const line = part({
      type: "tool",
      tool: "plan_exit",
      callID: "c1",
      state: {
        status: "completed",
        input: {},
        output: "User approved switching to build agent. Wait for further instructions.",
        time: { start: 1, end: 2 },
      },
    })
    expect(transcripts.items(line).map((item) => item.note?.type)).toEqual([
      undefined,
      undefined,
      "plan-approved",
    ])
  })

  it("marks where the person interrupted an answer, and nothing for one that ended", () => {
    const message = (info: Record<string, unknown>) =>
      JSON.stringify({ type: "message", info: { id: "msg_1", sessionID: "ses_a", ...info } })
    const aborted = message({
      role: "assistant",
      error: { name: "MessageAbortedError", data: { message: "Aborted" } },
      time: { created: 1, completed: 5 },
    })
    expect(transcripts.items(aborted)).toMatchObject([
      { role: "user", text: "Interrupted", interrupted: true, at: 5 },
    ])
    expect(shapes(aborted).map(({ key }) => key)).toContain("message:aborted")
    expect(
      transcripts.items(message({ role: "assistant", time: { created: 1, completed: 5 } })),
    ).toEqual([])
    expect(
      transcripts.items(message({ role: "assistant", error: { name: "APIError" }, time: {} })),
    ).toEqual([])
  })

  it("gives a compaction's summary as the note's words", () => {
    const line = part(
      { type: "text", text: "The summary.", time: { start: 1, end: 2 } },
      { summary: true },
    )
    expect(transcripts.items(line)).toMatchObject([
      { role: "note", text: "The summary.", note: { type: "compaction" } },
    ])
  })

  it("ends a prompt's words where the person's did, not at the space its box adds after a paste", () => {
    const line = JSON.stringify({
      type: "prompt",
      info: { id: "m", role: "user", sessionID: "ses_a", time: { created: 1 } },
      parts: [{ type: "text", text: "a\nb ", id: "p", sessionID: "ses_a", messageID: "m" }],
    })
    expect(transcripts.items(line).map((item) => item.text)).toEqual(["a\nb"])
    expect(typedEntry(line)?.text).toBe("a\nb")
  })

  it("dates a prompt by when the plugin wrote it, which is when its model could read it", () => {
    const line = JSON.stringify({
      type: "prompt",
      at: 9000,
      info: { id: "m", role: "user", sessionID: "ses_a", time: { created: 1000 } },
      parts: [{ type: "text", text: "later", id: "p", sessionID: "ses_a", messageID: "m" }],
    })
    expect(transcripts.items(line)[0]?.at).toBe(9000)
  })
})

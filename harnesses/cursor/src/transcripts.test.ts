import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { shapes } from "./shapes.js"
import { grokHomeOf, guessTranscript, projectSlug, transcripts } from "./transcripts.js"

const user = JSON.stringify({
  role: "user",
  message: {
    content: [
      {
        type: "text",
        text: "<timestamp>Tuesday</timestamp>\n<user_query>\nHello from the chat\n</user_query>",
      },
    ],
  },
})

const assistant = JSON.stringify({
  role: "assistant",
  message: {
    content: [
      { type: "text", text: "Looking." },
      { type: "tool_use", name: "Read", input: { path: "/tmp/a" } },
    ],
  },
})

describe("Grok Build transcripts", () => {
  it("names a project folder from its working directory", () => {
    expect(projectSlug("/mnt/apps/novadeck")).toBe("mnt-apps-novadeck")
    expect(guessTranscript("/mnt/apps/novadeck", "11111111-1111-4111-8111-111111111111")).toMatch(
      /agent-host\/projects\/mnt-apps-novadeck\/agent-transcripts\/11111111-1111-4111-8111-111111111111\/11111111-1111-4111-8111-111111111111\.jsonl$/,
    )
  })

  it("takes the .grok home from a detached worktree cwd", () => {
    const cwd = "/tmp/e2e/home/.grok/worktrees/proj/2026-12-16-abc"
    expect(grokHomeOf(cwd)).toBe("/tmp/e2e/home/.grok")
    expect(guessTranscript(cwd, "11111111-1111-4111-8111-111111111111")).toBe(
      join(
        "/tmp/e2e/home/.grok/agent-host/projects",
        projectSlug(cwd),
        "agent-transcripts/11111111-1111-4111-8111-111111111111/11111111-1111-4111-8111-111111111111.jsonl",
      ),
    )
  })

  it("reads the person's query and the agent's reply into the chat stream", () => {
    expect(transcripts.items(user)).toEqual([
      expect.objectContaining({ role: "user", kind: "text", text: "Hello from the chat" }),
    ])
    const reply = transcripts.items(assistant)
    expect(reply.map((item) => item.kind)).toEqual(["text", "tool-call"])
    expect(reply[1]).toMatchObject({ role: "assistant", tool: "Read" })
  })

  it("skips a turn-ended line and classifies the conversation lines", () => {
    expect(transcripts.items(JSON.stringify({ type: "turn_ended", status: "success" }))).toEqual([])
    expect(shapes(user).map((shape) => `${shape.key}:${shape.verdict}`)).toEqual([
      "record:user:read",
      "block:text:read",
      "tag:timestamp:skipped",
    ])
  })

  it("follows the transcript path a hook reported", async () => {
    const dir = await mkdtemp(join(tmpdir(), "grok-transcript-"))
    const file = join(dir, "session.jsonl")
    await writeFile(file, `${user}\n`)
    await expect(
      transcripts.locate(file, "11111111-1111-4111-8111-111111111111", null),
    ).resolves.toBe(file)
    await rm(dir, { recursive: true })
  })
})

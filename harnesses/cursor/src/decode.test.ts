import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import type { Report } from "@novadeck/harness-core/report"
import { describe, expect, it } from "vitest"

import { decode } from "./decode.js"

const fixture = JSON.parse(
  readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "fixtures/cursor.tools.probe.json"),
    "utf8",
  ),
) as {
  events: { event: string; payload: Record<string, unknown> }[]
}

const session = "11111111-1111-4111-8111-111111111111"

const report = (event: string, payload: Record<string, unknown>): Report => ({
  terminalId: "t",
  token: "token",
  agent: "cursor",
  event,
  seq: 1,
  instance: "1",
  env: { cursor: false },
  payload: { ...payload, session_id: session, sessionId: session },
})

describe("Grok Build hook decode", () => {
  it("reads a finished shell call as tool-called", () => {
    const post = fixture.events.find((each) => each.event === "PostToolUse")
    expect(post?.payload.tool_name).toBe("run_terminal_command")
    expect(decode(report("PostToolUse", post!.payload))).toEqual([
      expect.objectContaining({
        type: "attention-resolved",
        outcome: "allowed",
        requestId: "call-53bd388aa3b7c0ef45505c3c",
        toolName: "run_terminal_command",
      }),
      expect.objectContaining({
        type: "tool-called",
        agent: "cursor",
        toolName: "run_terminal_command",
        kind: "work",
        actor: null,
      }),
    ])
  })

  it("asks the person when ask_user_question is about to run", () => {
    const events = decode(
      report("PreToolUse", {
        tool_name: "ask_user_question",
        tool_use_id: "call-1",
        tool_input: {
          questions: [
            {
              id: "Color",
              prompt: "Which color?",
              options: [
                { id: "opt1", label: "Blue" },
                { id: "opt2", label: "Green" },
              ],
            },
          ],
        },
      }),
    )
    expect(events).toEqual([
      expect.objectContaining({
        type: "attention-requested",
        kind: "question",
        toolName: "ask_user_question",
        subject: "Which color?",
        choices: ["Blue", "Green"],
      }),
    ])
  })

  it("leaves a shell PreToolUse to the shipping gate", () => {
    const pre = fixture.events.find((each) => each.event === "PreToolUse")
    expect(decode(report("PreToolUse", pre!.payload))).toEqual([])
  })

  it("asks about the latest shell call when a permission prompt shows", () => {
    const command = 'printf x >> "$HOME/.grok/config.toml"'
    decode(
      report("PreToolUse", {
        tool_name: "run_terminal_command",
        tool_use_id: "call-approval",
        tool_input: { command },
      }),
    )
    expect(
      decode(
        report("Notification", {
          notification_type: "permission_prompt",
          message: "Tool permission requested",
        }),
      ),
    ).toEqual([
      expect.objectContaining({
        type: "attention-requested",
        requestId: "call-approval",
        toolName: "run_terminal_command",
        kind: "permission",
        subject: command,
      }),
    ])
  })

  it("ignores a notification that is not a permission prompt", () => {
    expect(decode(report("Notification", { notification_type: "idle_prompt" }))).toEqual([])
  })

  it("ends a declined approval as an interruption", () => {
    decode(
      report("PreToolUse", {
        tool_name: "run_terminal_command",
        tool_use_id: "call-denied",
        tool_input: { command: "printf x" },
      }),
    )
    expect(decode(report("StopCancelled", { reason: "permission_rejected" }))).toEqual([
      expect.objectContaining({ type: "turn-ended", outcome: "interrupted" }),
      expect.objectContaining({
        type: "attention-resolved",
        outcome: "denied",
        requestId: "call-denied",
        toolName: "run_terminal_command",
      }),
    ])
  })

  it("clears ask_user_question when its PostToolUseFailure follows a dismiss", () => {
    expect(
      decode(
        report("PostToolUseFailure", {
          tool_name: "ask_user_question",
          tool_use_id: "call-ask",
        }),
      ),
    ).toEqual([
      expect.objectContaining({
        type: "attention-resolved",
        outcome: "denied",
        requestId: "call-ask",
        toolName: "ask_user_question",
      }),
      expect.objectContaining({ type: "tool-called", toolName: "ask_user_question" }),
    ])
  })
})

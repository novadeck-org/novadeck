import { groupItems } from "@novadeck/core/conversation/turns"
import type { AgentName } from "@novadeck/protocol/harnesses"

import { chatItemsOf } from "./pipeline"
import { describe, expect, it } from "./test"

// A delivery of agents' messages that starts a Stop's continuation, in each harness's own
// record, through its real decoder to the chat's blocks. Claude Code's, Codex's and
// Antigravity's decoders leave theirs out; opencode's plugin and pi's extension record theirs as
// a user message, which the chat leaves out by the same rule: every harness shows the person's
// prompt and the agent's replies, and no bubble of the delivery. Antigravity's record holds
// a delivery only in a hook's text, which its decoder reads as notices (its own tests), so it
// has no case here.

const delivery =
  '<novadeck-messages>\n<rules>\nNovadeck · Messages\n</rules>\n<message id="m-1" from="owl">pong</message>\n</novadeck-messages>'
const answers =
  '<novadeck-messages>\n<rules>\nNovadeck · Inbox answers\n</rules>\n<answer id="a-1">Merge it</answer>\n</novadeck-messages>'
const quoted = `Why does this show? ${delivery}`

const stamp = (second: number): string => `2026-12-05T10:00:${String(second).padStart(2, "0")}.000Z`

// Each harness's records of a person's prompt, an agent's reply and a delivery, at a second.
type Records = {
  readonly said: (text: string, second: number) => object
  readonly replied: (text: string, second: number) => object
  readonly delivered: (text: string, second: number) => object
}

const records: Partial<Record<AgentName, Records>> = {
  claude: {
    said: (text, second) => ({
      type: "user",
      timestamp: stamp(second),
      message: { role: "user", content: text },
    }),
    replied: (text, second) => ({
      type: "assistant",
      timestamp: stamp(second),
      message: { role: "assistant", content: [{ type: "text", text }] },
    }),
    // A Stop's `decision: "block"` reason, as Claude Code records it.
    delivered: (text, second) => ({
      type: "user",
      timestamp: stamp(second),
      message: { role: "user", content: `Stop hook feedback:\n${text}` },
    }),
  },
  codex: {
    said: (text, second) => ({
      timestamp: stamp(second),
      type: "response_item",
      payload: { type: "message", role: "user", content: [{ type: "input_text", text }] },
    }),
    replied: (text, second) => ({
      timestamp: stamp(second),
      type: "response_item",
      payload: { type: "message", role: "assistant", content: [{ type: "output_text", text }] },
    }),
    // What a Stop hook gives back to go on with, escaped inside its `<hook_prompt>`.
    delivered: (text, second) => ({
      timestamp: stamp(second),
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        content: [
          {
            type: "input_text",
            text: `<hook_prompt hook_run_id="stop:1">${text.replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</hook_prompt>`,
          },
        ],
      },
    }),
  },
  // Each message as opencode's plugin writes it (session.probe.json, 1.19.6): a Stop's delivery
  // is a synthetic text part, alone in a user message.
  opencode: {
    said: (text, second) => ({
      type: "prompt",
      info: { id: `msg_${second}`, role: "user", time: { created: Date.parse(stamp(second)) } },
      parts: [{ type: "text", text, id: `prt_${second}` }],
    }),
    replied: (text, second) => ({
      type: "part",
      role: "assistant",
      part: {
        id: `prt_${second}`,
        messageID: `msg_${second}`,
        type: "text",
        text,
        time: { start: Date.parse(stamp(second)), end: Date.parse(stamp(second)) },
      },
    }),
    delivered: (text, second) => ({
      type: "prompt",
      info: { id: `msg_${second}`, role: "user", time: { created: Date.parse(stamp(second)) } },
      parts: [{ type: "text", text, synthetic: true, id: `prt_${second}` }],
    }),
  },
  // As pi writes its session (pi-words.json, 1.6.0), the delivery its extension's own message.
  pi: {
    said: (text, second) => ({
      type: "message",
      id: `u${second}`,
      timestamp: stamp(second),
      message: { role: "user", content: [{ type: "text", text }] },
    }),
    replied: (text, second) => ({
      type: "message",
      id: `a${second}`,
      timestamp: stamp(second),
      message: { role: "assistant", content: [{ type: "text", text }] },
    }),
    delivered: (text, second) => ({
      type: "custom_message",
      customType: "novadeck",
      content: text,
      display: true,
      id: `d${second}`,
      timestamp: stamp(second),
    }),
  },
}

// The chat's blocks of a conversation, each its kind and its words.
const shown = (harness: AgentName, lines: readonly object[]) =>
  groupItems(
    chatItemsOf(
      harness,
      lines.map((line) => JSON.stringify(line)),
    ),
  ).map((block) => ("text" in block ? `${block.kind}: ${block.text}` : block.kind))

describe.each(Object.entries(records))("a delivery that continues %s's turn", (harness, of) => {
  const agent = harness as AgentName

  it("shows the prompt and the replies, and no bubble of the delivery", () => {
    for (const text of [delivery, answers])
      expect(
        shown(agent, [
          of.said("Wait for the reviewer.", 1),
          of.replied("Waiting.", 2),
          of.delivered(text, 3),
          of.replied("The reviewer answered.", 4),
        ]),
      ).toEqual([
        "user: Wait for the reviewer.",
        "assistant: Waiting.",
        "assistant: The reviewer answered.",
      ])
  })

  // opencode's plugin and pi's extension keep Novadeck's notices printed after a delivery in the
  // same text; Claude Code's records hold a prompt's apart, and a Stop's continuation none.
  it.runIf(agent === "opencode" || agent === "pi")(
    "shows the notices printed after it, as notices",
    () => {
      const notice = "Novadeck · Worktrees\n@newtz gave you its worktree on fix/x."
      expect(
        shown(agent, [
          of.said("Do the thing please", 1),
          of.delivered(`${delivery}\n\n${notice}`, 1),
          of.replied("Done.", 2),
        ]),
      ).toEqual(["user: Do the thing please", "notice", "assistant: Done."])
    },
  )

  it("keeps a prompt of the person's that quotes one", () => {
    expect(shown(agent, [of.said(quoted, 1)])).toEqual([`user: ${quoted}`])
  })
})

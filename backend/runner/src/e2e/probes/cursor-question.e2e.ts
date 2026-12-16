// PROBE: Grok Build's question card. Writes the offered tool schema, the screen, and hooks.
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import type { Report } from "@novadeck/harness-core/report"

import type { HookAnswer } from "../../shell/reports.js"
import { cursor } from "../agents/cursor.js"
import { describe, e2e, supported } from "../fixture.js"
import { asked } from "../model/script.js"
import { own, start } from "../scenarios.js"
import { probing } from "./support.js"

const out = process.env.PROBE_OUT

const colour = {
  id: "Color",
  prompt: "Which color should the button be?",
  allow_multiple: false,
  options: [
    { id: "Blue", label: "Blue" },
    { id: "Green", label: "Green" },
  ],
}

describe.skipIf(!out || !supported || !probing)("probe: Grok Build question", () => {
  const it = e2e(cursor)
  it("shows a question card", async ({ e2e: run }) => {
    const reports: { event: string; payload: Record<string, unknown> }[] = []
    const inside = run.deck.terminals as unknown as {
      reporting: { report: (report: Report, deadline?: number) => Promise<HookAnswer> }
    }
    const report = inside.reporting.report
    inside.reporting.report = async function (incoming, deadline) {
      reports.push({ event: incoming.event, payload: incoming.payload })
      return report.call(this, incoming, deadline)
    }
    mkdirSync(out!, { recursive: true })
    run.model.use(
      own((call) => {
        if (call.side || !asked(call, "Ask me")) return undefined
        writeFileSync(
          join(out!, "cursor.question.tools.json"),
          JSON.stringify({ tools: call.tools, raw: call.rawTools ?? [] }, null, 2),
        )
        const offered =
          call.tools.find((name) => name === "AskQuestion" || /ask_user_question/i.test(name)) ??
          "AskQuestion"
        return { calls: [{ name: offered, input: { questions: [colour] } }] }
      }),
    )
    const terminal = await start(run, cursor)
    const calls = run.model.mark()
    await terminal.prompt("Ask me about the button")
    await run.model.waitFor((call) => !call.side && asked(call, "Ask me"), { after: calls })
    await terminal
      .poll(
        async () => {
          const shown = await terminal.screen()
          return /Blue|Green|Which color/i.test(shown) ? true : undefined
        },
        "a question card",
        25_000,
      )
      .catch(() => undefined)
    writeFileSync(join(out!, "cursor.question.txt"), await terminal.screen())
    writeFileSync(
      join(out!, "cursor.question.hooks.json"),
      JSON.stringify(
        reports.map(({ event, payload }) => ({
          event,
          tool: payload.tool_name ?? payload.toolName,
          notification: payload.notification_type ?? payload.notificationType,
          input: payload.tool_input ?? payload.toolInput,
          response: payload.tool_response ?? payload.toolResponse ?? payload.error,
        })),
        null,
        2,
      ),
    )
  })

})

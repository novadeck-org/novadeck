// PROBE: Grok Build fires Novadeck's Cursor hooks (sessionStart → SessionStart,
// beforeSubmitPrompt → UserPromptSubmit, stop → Stop) once the novadeck plugin is connected.
// Writes $PROBE_OUT/cursor.hooks.probe.json for harnesses/cursor/src/fixtures/.
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import type { Report } from "@novadeck/harness-core/report"

import type { HookAnswer } from "../../shell/reports.js"
import { cursor } from "../agents/cursor.js"
import type { DeckTerminal } from "../deck.js"
import { describe, e2e, expect, supported } from "../fixture.js"
import { asked } from "../model/script.js"
import { own, replies, start } from "../scenarios.js"
import {
  captureCursorHookDiagnostics,
  writeCursorHookDiagnostics,
} from "./cursor-hook-diagnostics.js"

const out = process.env.PROBE_OUT

type Inside = {
  reporting: { report: (report: Report, deadline?: number) => Promise<HookAnswer> }
}

const scrub = (root: string, value: string): string =>
  value
    .replaceAll(root, "/home/user")
    .replaceAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<id>")

const capture = (run: {
  deck: { terminals: unknown }
  sandbox: { root: string }
}): { event: string; payload: Record<string, unknown> }[] => {
  const inside = run.deck.terminals as unknown as Inside
  const report = inside.reporting.report
  const reports: { event: string; payload: Record<string, unknown> }[] = []
  inside.reporting.report = async function (incoming, deadline) {
    reports.push({ event: incoming.event, payload: incoming.payload })
    return report.call(this, incoming, deadline)
  }
  return reports
}

const writeProbe = (
  root: string,
  name: string,
  how: string,
  reports: readonly { event: string; payload: Record<string, unknown> }[],
): void => {
  const record = {
    harness: cursor.agent,
    source: "captured",
    how,
    events: reports.map(({ event, payload }) => ({
      event,
      payload: JSON.parse(scrub(root, JSON.stringify(payload))) as unknown,
    })),
  }
  mkdirSync(out!, { recursive: true })
  writeFileSync(join(out!, name), JSON.stringify(record, null, 2))
}

const shellTool = (tools: readonly string[]): string | undefined =>
  tools.find((name) => /shell|bash|exec/i.test(name))

describe.skipIf(!out || !supported)(`probe: Novadeck hooks in ${cursor.name}`, () => {
  const it = e2e(cursor)
  it("fires SessionStart and UserPromptSubmit on a plain turn", async ({ e2e: run }) => {
    const reports = capture(run)
    run.model.use(replies("Hook probe", "Hook probe done."))
    let terminal: DeckTerminal | undefined
    try {
      terminal = await start(run, cursor)
    } catch (error) {
      const diagnostics = await captureCursorHookDiagnostics(run, {
        setup: cursor,
        ...(terminal !== undefined ? { terminal } : {}),
        waitForReady: false,
        watchMs: 4_000,
      })
      const path = writeCursorHookDiagnostics(out!, cursor, diagnostics)
      console.log(`Hook probe failed; diagnostics: ${path}`)
      throw error
    }
    await terminal.prompt("Hook probe")
    await terminal.poll(
      () =>
        reports.some(({ event }) => /SessionStart/i.test(event)) &&
        reports.some(({ event }) => /UserPromptSubmit/i.test(event))
          ? true
          : undefined,
      "SessionStart and UserPromptSubmit hook reports",
      30_000,
    )
    writeProbe(
      run.sandbox.root,
      `${cursor.agent}.hooks.probe.json`,
      "hook reports on one fake-model turn with Novadeck's cursor plugin connected",
      reports,
    )
    const events = reports.map((each) => each.event)
    expect(events.some((event) => /SessionStart/i.test(event))).toBe(true)
    expect(events.some((event) => /UserPromptSubmit/i.test(event))).toBe(true)
  })

  it("fires PreToolUse and PostToolUse for a shell command", async ({ e2e: run }) => {
    const reports = capture(run)
    let chosen = ""
    run.model.use(
      own((call) => {
        if (!asked(call, "Run the shell")) return undefined
        const name = shellTool(call.tools)
        if (!name) return { text: `No shell tool among: ${call.tools.join(", ")}` }
        chosen = name
        return { calls: [{ name, input: { command: "echo hook-tool" } }] }
      }),
      own((call) => {
        const result = [...call.turns].reverse().find((turn) => turn.role === "tool")
        if (result?.role !== "tool") return undefined
        return { text: "Shell finished." }
      }),
    )
    const terminal = await start(run, cursor)
    await terminal.submit("Run the shell")
    await terminal.poll(
      () =>
        reports.some(({ event }) => event === "PreToolUse") &&
        reports.some(({ event }) => event === "PostToolUse" || event === "PostToolUseFailure")
          ? true
          : undefined,
      "PreToolUse and PostToolUse hook reports",
      90_000,
    )
    writeProbe(
      run.sandbox.root,
      `${cursor.agent}.tools.probe.json`,
      `tool hooks for ${chosen || "a shell"} on one fake-model turn`,
      reports,
    )
    expect(reports.some(({ event }) => event === "PreToolUse")).toBe(true)
  })
})

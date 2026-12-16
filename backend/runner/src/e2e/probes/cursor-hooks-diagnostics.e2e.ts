// PROBE: Surface Grok Build hook load and binding failures while Novadeck's cursor plugin is
// connected — not a green-path test. Writes $PROBE_OUT/cursor.hooks.diagnostics.json so CI
// and local runs show hookLoadErrors, the TUI banner, and missing SessionStart without parsing logs.
import { join } from "node:path"

import { cursor } from "../agents/cursor.js"
import { describe, e2e, expect, supported } from "../fixture.js"
import {
  captureCursorHookDiagnostics,
  writeCursorHookDiagnostics,
} from "./cursor-hook-diagnostics.js"

const out = process.env.PROBE_OUT

describe.skipIf(!out || !supported)(`probe: ${cursor.name} hook diagnostics`, () => {
  const it = e2e(cursor)
  it("records screen, inspect, and hook reports when integration is incomplete", async ({
    e2e: run,
  }) => {
    const record = await captureCursorHookDiagnostics(run, { setup: cursor })
    const path = writeCursorHookDiagnostics(out!, cursor, record)
    // Always leave artifacts; the assertion only reminds that green integration is still open.
    const inspect = record.inspect as {
      hookLoadErrors?: readonly unknown[]
      hooks?: readonly unknown[]
    } | null
    const hookErrors =
      inspect?.hookLoadErrors?.length ?? (record.hookBanner ? 1 : 0)
    const sessionStart = record.hookReports.some((each) => /SessionStart/i.test(each.event))
    console.log(`Wrote ${path}`)
    if (hookErrors) console.log(`hook load errors visible: ${hookErrors}`)
    if (!record.ready.reached) console.log(`ready: ${record.ready.error ?? "no"}`)
    if (!sessionStart) console.log("no SessionStart hook report yet")
    expect(path).toBe(join(out!, `${cursor.agent}.hooks.diagnostics.json`))
    expect(record.screenLines.length).toBeGreaterThan(0)
  })
})
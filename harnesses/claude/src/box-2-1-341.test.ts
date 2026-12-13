import type { ScreenText } from "@novadeck/emulator/headless"
import { loadProbe } from "@novadeck/harness-core/testing/probes"
import { describe, expect, it } from "vitest"

import { box } from "./box.js"

// Claude Code 2.1.341's idle box and the views over it, at 40x14 (fixtures/box-2-1-341.probe.json).
const { screens } = loadProbe<{ screens: Record<string, ScreenText> }>(
  import.meta.dirname,
  "box-2-1-341.probe.json",
)

describe("Claude Code 2.1.341's views", () => {
  it("reads its agents view with a paste in it, `esc twice to clear` under it, as a view", () => {
    expect(
      screens.agentsPasted!.rows.some((row) => /enter to create · esc twice to clear/.test(row)),
    ).toBe(true)
    expect(box.overlay(screens.agentsPasted!)).toBe(true)
  })

  it("reads its agents view with nothing in its field, and the history search and transcript, as views", () => {
    expect(box.overlay(screens.agentsEmpty!)).toBe(true)
    expect(box.overlay(screens.search!)).toBe(true)
    expect(box.overlay(screens.transcript!)).toBe(true)
  })

  it("reads its idle box, a mode row under it, as no view", () => {
    expect(box.overlay(screens.idle!)).toBe(false)
  })
})

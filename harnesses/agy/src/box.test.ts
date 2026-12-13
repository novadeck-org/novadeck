import type { ScreenText } from "@novadeck/emulator/headless"
import { loadProbe } from "@novadeck/harness-core/testing/probes"
import { describe, expect, it } from "vitest"

import { box } from "./box.js"

const rule = "─".repeat(60)

const screenOf = (...rows: string[]): ScreenText => ({
  rows,
  bright: rows,
  bracketedPaste: true,
  alternate: false,
  columns: 60,
  cursor: { row: rows.findIndex((row) => row.startsWith(">")), column: 2 },
})

// Probed 2026-11-08, 1.5.2, e2e/probes/image-box.e2e.ts: a pasted image file's path leaves its
// box empty and shows a row above the top rule.
describe("Antigravity's images", () => {
  const idle = "? for shortcuts                    Gemini 3.1 Pro · low"

  it("counts the media its row above the box says are attached", () => {
    const screen = screenOf(
      "",
      "  ▸ 📎 2 media attached  (ctrl+o to expand)",
      rule,
      "> Compare them",
      rule,
      idle,
    )
    expect(box.images!.attached(screen)).toBe(2)
  })

  it("counts none in a box with no such row, nor in the history of a sent prompt", () => {
    expect(
      box.images!.attached(screenOf("", "  ▸ 📎 1 image(s) (70 B)", rule, "> ", rule, idle)),
    ).toBe(0)
    expect(box.images!.attached(screenOf("", "", rule, "> ", rule, idle))).toBe(0)
  })

  it("takes them back with Escape at its idle prompt only, as Escape stops a running turn", () => {
    const row = "  ▸ 📎 1 media attached  (ctrl+o to expand)"
    expect(box.images!.discard(screenOf(row, rule, "> ", rule, idle))).toBe("\x1b")
    expect(
      box.images!.discard(screenOf(row, rule, "> ", rule, "esc to cancel · working")),
    ).toBeUndefined()
  })

  it("sends nothing for images alone", () => {
    expect(box.images!.alone).toBe(false)
  })

  it("types the place of an image among the words, which it shows no mark for", () => {
    expect(box.images!.typed?.(1)).toBe("[Image #1]")
    expect(box.images!.typed?.(12)).toBe("[Image #12]")
  })
})

// Probed 2026-11-15, 1.5.7, and 2026-12-13, 1.5.30, fixtures/mode-hint.probe.json: in
// accept-edits and plan modes its empty box shows a hint in grey (not dim), the cursor at the
// box's start, cut with `...` on a window too narrow for it; a word replaces it.
describe("Antigravity's mode hint", () => {
  const { versions } = loadProbe<{ versions: Record<string, Record<string, ScreenText>> }>(
    import.meta.dirname,
    "mode-hint.probe.json",
  )
  const states = Object.entries(versions).flatMap(([version, recorded]) =>
    Object.entries(recorded).map(([state, screen]) => ({ name: `${version} ${state}`, screen })),
  )
  const empty = states.filter(({ name }) => name.includes(" empty"))
  const typed = states.filter(({ name }) => name.includes(" typed"))

  it("has narrow windows that cut each hint", () => {
    const cut = (state: string) =>
      versions["1.5.30"]![state]!.rows.some((row) => row.startsWith("> ") && row.endsWith("..."))
    expect(cut("accept-edits empty 64")).toBe(true)
    expect(cut("plan empty 40")).toBe(true)
  })

  it.each(empty.map(({ name, screen }) => [name, screen] as const))(
    "reads %s as an empty box",
    (_name, screen) => {
      expect(box.read(screen)).toMatchObject({ text: "", mode: "prompt" })
    },
  )

  it.each(typed.map(({ name, screen }) => [name, screen] as const))(
    "reads the word in %s as the draft",
    (_name, screen) => {
      expect(box.read(screen)).toMatchObject({ text: "hello" })
    },
  )

  it("keeps a draft that repeats the hint's words, as its cursor is after them", () => {
    const hint = "Plan mode: research & plan only (shift+tab to cycle)"
    const screen = screenOf("", rule, `> ${hint}`, rule, "")
    expect(box.read({ ...screen, cursor: { row: 2, column: hint.length + 2 } })?.text).toBe(hint)
  })

  it("keeps a draft that ends as a cut hint does, as its cursor is after it", () => {
    const draft = "Plan mode: research & plan only (s..."
    const screen = screenOf("", rule, `> ${draft}`, rule, "")
    expect(box.read({ ...screen, cursor: { row: 2, column: draft.length + 2 } })?.text).toBe(draft)
  })

  it("keeps a short draft that starts as a hint does, even with the cursor at its start", () => {
    for (const draft of ["Plan...", "Accept-edits mode: ...", "Debug mode: check the logs..."]) {
      const screen = screenOf("", rule, `> ${draft}`, rule, "")
      expect(box.read({ ...screen, cursor: { row: 2, column: 2 } })?.text, draft).toBe(draft)
    }
  })

  it("keeps a draft ending in dots that no hint starts with", () => {
    const draft = "Fix the tests..."
    const screen = screenOf("", rule, `> ${draft}`, rule, "")
    expect(box.read({ ...screen, cursor: { row: 2, column: 2 } })?.text).toBe(draft)
  })
})

import type { ScreenText } from "@novadeck/emulator/headless"
import type { RequestFacts } from "@novadeck/harness-core/dialogs"
import { loadProbe } from "@novadeck/harness-core/testing/probes"
import { describe, expect, it } from "vitest"

import { dialogs } from "./dialogs.js"
import { answer, chat, need, pressed, sizes } from "./dialogs.test-support.js"

// Claude Code 2.1.341's AskUserQuestion as the E2E sandbox drew it (fixtures/ask-2-1-341.probe.json).
type Scenario = {
  input: unknown
  screens: { [size: string]: ScreenText }
  steps?: { [name: string]: ScreenText }
}
const probe = loadProbe(import.meta.dirname, "ask-2-1-341.probe.json") as {
  scenarios: { [name: string]: Scenario }
}
const factsOf = (name: string): RequestFacts => ({
  kind: "question",
  tool: "AskUserQuestion",
  input: probe.scenarios[name]!.input,
  cwd: null,
})
const rowsOf = (name: string, size: string): string[] => [
  ...probe.scenarios[name]!.screens[size]!.rows,
]
const readOf = (name: string, size: string) => dialogs.read(rowsOf(name, size), factsOf(name))

describe("Claude Code 2.1.341's questions", () => {
  it.each(sizes)("reads one question, its header after `Ask ·`, at %s", (size) => {
    for (const name of ["other", "lone"]) {
      const read = need(readOf(name, size))
      expect(read.dialog).toMatchObject({ type: "questions", chat: "prompt" })
    }
    const dialog = need(readOf("other", size))
    expect(pressed(dialog.keys(answer(["2"])))).toEqual(["2"])
  })

  it.each(sizes)(
    "reads several questions under their `Ask  One   Two   Submit` bar, at %s",
    (size) => {
      expect(need(readOf("multi", size)).dialog).toMatchObject({ type: "questions" })
      expect(need(readOf("two", size)).dialog).toMatchObject({ type: "questions" })
    },
  )

  it.each(sizes)("reads a lone multi-select, which has no tab bar, at %s", (size) => {
    const dialog = need(readOf("loneMulti", size))
    const keys = dialog.keys({
      type: "questions",
      dialog: "d",
      answers: [{ question: "q1", options: ["1"] }],
    })
    // Digits tick without moving the highlight: arrows to its Submit row, then Enter.
    expect(pressed(keys)).toEqual(["1", "\x1b[B", "\x1b[B", "\x1b[B", "\r"])
  })

  it.each(sizes)("sets a question aside with Escape, there being no row for it, at %s", (size) => {
    const dialog = need(readOf("other", size))
    expect(pressed(dialog.keys(chat()))).toEqual(["\x1b"])
  })

  it("reads no question whose tab bar and questions disagree", () => {
    const rows = rowsOf("other", "120x40")
    const barred = rows.map((row) =>
      row === "  Ask · Database" ? "  Ask  Database   Other   Submit" : row,
    )
    expect(dialogs.read(barred, factsOf("other"))).toBeUndefined()
    const bare = rowsOf("multi", "120x40").map((row) =>
      row.startsWith("  Ask  ") ? "  Ask · Database" : row,
    )
    expect(dialogs.read(bare, factsOf("multi"))).toBeUndefined()
  })

  it("sees the review screen of the questions as one", () => {
    const answered = need(readOf("multi", "120x40")).answered
    const review = [
      "  Ask  Database ✔   Features ✔   Region ✔   Submit",
      "",
      "  Database:  SQLite",
      "  Features:  Auth, Search",
      "",
      "  ❯ 1. Submit answers",
      "    2. Cancel",
      "",
      "  ↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel",
    ]
    expect(answered?.(review)).toBe(false)
  })

  it("reads a footer a narrow screen cuts to `enter to select · esc to cancel`", () => {
    const rows = rowsOf("other", "60x20").map((row) =>
      row.includes("↑/↓ to navigate") ? "  enter to select · esc to cancel" : row,
    )
    expect(dialogs.read(rows, factsOf("other"))).toBeDefined()
  })
})

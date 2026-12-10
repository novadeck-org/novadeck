import type { ScreenText } from "@novadeck/emulator/headless"
import type { RequestFacts } from "@novadeck/harness-core/dialogs"
import { loadProbe } from "@novadeck/harness-core/testing/probes"
import { describe, expect, it } from "vitest"

import { belowView } from "./dialog-screen.js"
import { dialogs } from "./dialogs.js"
import { choice, need, pressed, sizes } from "./dialogs.test-support.js"

// Claude Code 2.1.341's dialogs as the E2E sandbox drew them (fixtures/dialogs-2-1-341.probe.json).
type Scenario = {
  events: { event: string; payload: { tool_name: string; tool_input: unknown } }[]
  cwd: string
  screens: { [size: string]: ScreenText }
}
const probe = loadProbe(import.meta.dirname, "dialogs-2-1-341.probe.json") as {
  scenarios: { [name: string]: Scenario }
}
const rowsOf = (name: string, size: string): string[] => [
  ...probe.scenarios[name]!.screens[size]!.rows,
]
const factsOf = (name: string): RequestFacts => {
  const { events, cwd } = probe.scenarios[name]!
  const { tool_name: tool, tool_input: input } = events[0]!.payload
  return { kind: tool === "ExitPlanMode" ? "plan" : "permission", tool, input, cwd }
}
const readOf = (name: string, size: string) => dialogs.read(rowsOf(name, size), factsOf(name))

describe("Claude Code 2.1.341's dialogs", () => {
  it.each(sizes)(
    "reads a file permission under its `tab to amend · esc to cancel` footer, at %s",
    (size) => {
      expect(rowsOf("write", size).at(-1)).toBe(" tab to amend · esc to cancel")
      const dialog = need(readOf("write", size))
      expect(dialog.dialog).toMatchObject({
        type: "choices",
        title: "Do you want to create wrote.txt?",
      })
      expect(pressed(dialog.keys(choice("1")))).toEqual(["1"])
      expect(need(readOf("overwrite", size)).dialog).toMatchObject({
        title: "Do you want to overwrite notes.txt?",
      })
      expect(need(readOf("edit", size)).dialog).toMatchObject({
        title: "Do you want to make this edit to notes.txt?",
      })
    },
  )

  it.each(sizes)("reads a Bash command's the same way, at %s", (size) => {
    expect(need(readOf("bash", size)).dialog).toMatchObject({
      type: "choices",
      title: "Do you want to proceed?",
    })
  })

  it.each(sizes)("reads Ready to code, at %s", (size) => {
    expect(need(readOf("plan", size)).dialog).toMatchObject({ title: "Ready to code?" })
  })

  it("keeps the footer's own words: neither spelling of it reads in the other's drawing", () => {
    const rows = rowsOf("write", "120x40")
    const swapped = [...rows.slice(0, -1), " Tab to amend · Esc to cancel"]
    expect(dialogs.read(swapped, factsOf("write"))).toBeUndefined()
    const added = [...rows.slice(0, -1), " tab to amend · esc to cancel · something else"]
    expect(dialogs.read(added, factsOf("write"))).toBeUndefined()
  })

  it("reads the pill over a dialog held below the view, `(ctrl+end)` in lower case", () => {
    const pill = "                    Waiting for your answer (ctrl+end) ↓"
    expect(belowView(["❯ Show the plan", "  Line 97: as it stands.", pill])).toBe(true)
    expect(belowView(["❯ Show the plan", "  Line 97: as it stands."])).toBe(false)
  })
})

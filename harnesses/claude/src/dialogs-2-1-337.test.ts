import type { ScreenText } from "@novadeck/emulator/headless"
import type { RequestFacts } from "@novadeck/harness-core/dialogs"
import { loadProbe } from "@novadeck/harness-core/testing/probes"
import { describe, expect, it } from "vitest"

import { dialogs } from "./dialogs.js"
import { choice, need, pressed, sizes } from "./dialogs.test-support.js"

// Claude Code 2.1.337's dialogs as the E2E sandbox drew them (fixtures/dialogs-2-1-337.probe.json).
type Scenario = {
  events: { event: string; payload: { tool_name: string; tool_input: unknown } }[]
  cwd: string
  screens: { [size: string]: ScreenText }
}
const probe = loadProbe(import.meta.dirname, "dialogs-2-1-337.probe.json") as {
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

describe("Claude Code 2.1.337's dialogs", () => {
  it.each(sizes)("reads a new file's, with a blank row over its diff, at %s", (size) => {
    const dialog = need(readOf("write", size))
    expect(dialog.dialog).toMatchObject({
      type: "choices",
      title: "Do you want to create wrote.txt?",
      detail: "wrote.txt\n 1 x",
    })
    expect(pressed(dialog.keys(choice("1")))).toEqual(["1"])
  })

  it.each(sizes)("reads an overwrite's and an edit's the same way, at %s", (size) => {
    expect(need(readOf("overwrite", size)).dialog).toMatchObject({
      title: "Do you want to overwrite notes.txt?",
    })
    expect(need(readOf("edit", size)).dialog).toMatchObject({
      title: "Do you want to make this edit to notes.txt?",
    })
  })

  it("still wants the file's name right over that one blank row", () => {
    const rows = rowsOf("write", "120x40")
    const blank = rows.findIndex((row, at) => row === "" && rows[at - 1] === " wrote.txt")
    expect(blank).toBeGreaterThan(0)
    const twice = [...rows.slice(0, blank), "", ...rows.slice(blank)]
    expect(dialogs.read(twice, factsOf("write"))).toBeUndefined()
    const facts = factsOf("write")
    const elsewhere = {
      ...facts,
      input: { file_path: "/sandbox/project/other.txt", content: "x\n" },
    }
    expect(dialogs.read(rows, elsewhere)).toBeUndefined()
  })

  it.each(sizes)("reads Ready to code, its question alone under the rule, at %s", (size) => {
    const dialog = need(readOf("plan", size))
    expect(dialog.dialog).toMatchObject({
      type: "choices",
      title: "Ready to code?",
      options: [
        { id: "1", label: "Yes, auto-accept edits" },
        { id: "2", label: "Yes, manually approve edits" },
        { id: "3", label: "Tell Claude what to change", text: "field" },
      ],
    })
    expect(pressed(dialog.keys(choice("2")))).toEqual(["2"])
  })

  it("reads a footer cut from the left only where what shows ends this plan's file", () => {
    // At 60 columns the footer reads `· …an-the-button-<words>.md`.
    const facts = factsOf("plan")
    const input = facts.input as { planFilePath: string }
    const other = (planFilePath: string): RequestFacts => ({
      ...facts,
      input: { ...input, planFilePath },
    })
    const rows = rowsOf("plan", "60x20")
    expect(rows.at(-1)).toMatch(/· …\S+\.md$/)
    const name = input.planFilePath.split("/").pop()!
    expect(dialogs.read(rows, other(`/sandbox/home/.claude/plans/x${name}`))).toBeDefined()
    expect(dialogs.read(rows, other("/sandbox/home/.claude/plans/plan-other.md"))).toBeUndefined()
    // Too little of the name left to tell.
    const short = [...rows.slice(0, -1), "   ctrl+g to edit in Vim · …eele.md"]
    expect(dialogs.read(short, other("/sandbox/home/.claude/plans/steele.md"))).toBeUndefined()
  })

  it("declines the short question with words of its own above it", () => {
    const rows = rowsOf("plan", "120x40")
    const at = rows.findIndex((row) => row === "   Would you like to proceed?")
    expect(at).toBeGreaterThan(0)
    const said = rows.map((row, index) => (index === at - 1 ? "   Anything at all." : row))
    expect(dialogs.read(said, factsOf("plan"))).toBeUndefined()
  })
})

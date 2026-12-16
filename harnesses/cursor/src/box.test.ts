import type { ScreenText } from "@novadeck/emulator/headless"
import { loadProbe } from "@novadeck/harness-core/testing/probes"
import { isEmpty } from "@novadeck/tui-input/box"
import { describe, expect, it } from "vitest"

import { box } from "./box.js"

const { screens } = loadProbe<{ screens: { [name: string]: ScreenText } }>(
  import.meta.dirname,
  "input-box.probe.json",
)
const screen = (name: string): ScreenText => {
  const found = screens[name]
  if (!found) throw new Error(`no state ${name}`)
  return found
}

describe("Grok Build input box", () => {
  it("reads an empty welcome box as empty", () => {
    const found = box.read(screen("welcomeEmpty"))
    expect(found).toMatchObject({ text: "", mode: "prompt" })
    expect(isEmpty(found!)).toBe(true)
  })

  it("reads a typed draft", () => {
    expect(box.read(screen("sessDraft"))?.text).toBe("Typed draft")
  })

  it("reads collapsed pastes as standing for their text", () => {
    const found = box.read(screen("busyCollapsed"))
    expect(found?.text).toMatch(/^\[Pasted:/)
    expect(box.stands(found!.text)).toBe(true)
    expect(box.collapsed(found!)).toBe(true)
  })

  it("knows when a turn is running", () => {
    expect(box.working(screen("busy"))).toBe(true)
    expect(box.working(screen("welcomeEmpty"))).toBe(false)
  })

  it("sees a follow-up queued above an empty box", () => {
    const rows = [
      "   ⠦ Waiting for response… 3.2s                                                                            3.2s [stop]",
      "",
      "   ▾ Queued 1",
      "     #1 Queued beta",
      "  ╭──────────────────────────────────────────────────────────────────────────────────────────────────────────────────╮",
      "  │ ❯                                                                                                                │",
      "  ╰────────────────────────────────────────────────────────────────────────────────────────────────── Fake composer ─╯",
    ]
    const queued = {
      rows,
      bright: rows,
      columns: 120,
      bracketedPaste: false,
      alternate: false,
    } as ScreenText
    expect(box.queued(queued)).toBe(true)
    expect(box.read(queued)?.text).toBe("")
    expect(box.queued(screen("welcomeEmpty"))).toBe(false)
    const folded = { ...queued, rows: ["   ▸ Queued 2"], bright: ["   ▸ Queued 2"] }
    expect(box.queued(folded)).toBe(true)
  })

  it("counts a sent prompt in the history above the box", () => {
    expect(box.echoed(screen("afterTurn"), "", screen("welcomeEmpty"))).toBe(true)
  })
})

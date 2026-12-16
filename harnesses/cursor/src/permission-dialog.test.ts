import type { RequestFacts } from "@novadeck/harness-core/dialogs"
import { refusalProblems } from "@novadeck/harness-core/testing/refusal-guard"
import { describe, expect, it } from "vitest"

import { dialogs } from "./dialogs.js"

const command = 'printf x >> "$HOME/.grok/config.toml"'

const rows = [
  "  ┃",
  "  ┃  ›  Allow Execute?",
  '  ┃  │ printf x >> "$HOME/.grok/config.toml"',
  "  ┃",
  "  ┃  2 (●) Yes, proceed",
  "  ┃  3 (○) No, reject (type to add feedback)",
  "  ┃    (○) Yes, and don't ask again for anything (always-approve mode)",
  "  ┃",
  "  2/3:select  │  Tab:next option  │  Ctrl+c:cancel  │  Esc:scrollback",
]

const request: RequestFacts = {
  kind: "permission",
  tool: "run_terminal_command",
  input: { command },
  cwd: null,
}

describe("Grok Build's shell approval", () => {
  it("reads Allow Execute and answers Yes with 2 and No with 3", () => {
    const read = dialogs.read(rows, request)
    expect(read?.dialog).toEqual({
      type: "choices",
      title: "Allow Execute?",
      detail: command,
      options: [
        { id: "2", label: "Yes, proceed", text: null },
        { id: "3", label: "No, reject (type to add feedback)", text: null },
        {
          id: "always",
          label: "Yes, and don't ask again for anything (always-approve mode)",
          text: null,
        },
      ],
    })
    expect(read?.keys({ type: "choice", dialog: "d", option: "2" })).toEqual([{ press: "2" }])
    expect(read?.keys({ type: "choice", dialog: "d", option: "3" })).toEqual([{ press: "3" }])
    expect(read?.keys({ type: "choice", dialog: "d", option: "always" })).toEqual([
      { press: "\t" },
      { press: "\t" },
      { press: "\r" },
    ])
    expect(read?.answered(["  ❯  "])).toBe(true)
    expect(read?.answered(rows)).toBe(false)
  })

  it("treats a ticking counter as the same screen", () => {
    const before = ["  ◆ Running printf 0.2s  3.4k", "  1:42 PM", ...rows]
    const later = ["  ◇ Running printf 1.4s  3.5k", "  1:43 PM", ...rows]
    expect(dialogs.steady?.(before)).toEqual(dialogs.steady?.(later))
  })

  it("refuses a different command or another tool", () => {
    expect(dialogs.read(rows, { ...request, input: { command: "echo other" } })).toBeUndefined()
    expect(dialogs.read(rows, { ...request, tool: "Shell" })).toBeUndefined()
    expect(dialogs.read(["  ❯  "], request)).toBeUndefined()
  })

  it("keeps every read's rejection to a static code", () => {
    expect(refusalProblems(import.meta.dirname)).toEqual([])
  })
})

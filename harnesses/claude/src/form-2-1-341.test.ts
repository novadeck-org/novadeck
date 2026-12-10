import type { RequestFacts } from "@novadeck/harness-core/dialogs"
import { loadProbe } from "@novadeck/harness-core/testing/probes"
import { describe, expect, it } from "vitest"

import { dialogs } from "./dialogs.js"
import { need } from "./dialogs.test-support.js"

// Claude Code 2.1.341's MCP forms: the footer in lower case, `esc to cancel` last
// (fixtures/forms-2-1-341.probe.json).
const probe = loadProbe(import.meta.dirname, "forms-2-1-341.probe.json") as {
  scenarios: {
    [name: string]: {
      events: { event: string; payload: Record<string, unknown> }[]
      screens: { [size: string]: { rows: readonly string[] } }
    }
  }
}
const factsOf = (name: string): RequestFacts => {
  const asked = probe.scenarios[name]!.events.find(({ event }) => event === "Elicitation")!.payload
  return {
    kind: "question",
    tool: `mcp__${String(asked.mcp_server_name)}__elicitation`,
    input: asked,
    cwd: null,
  }
}
const rowsOf = (name: string, size: string): string[] => [
  ...probe.scenarios[name]!.screens[size]!.rows,
]

describe("Claude Code 2.1.341's forms", () => {
  it.each(["120x40", "60x20"])(
    "reads a text and a boolean field, the footer wrapped or not, at %s",
    (size) => {
      for (const name of ["form-text", "form-boolean"]) {
        expect(need(dialogs.read(rowsOf(name, size), factsOf(name))).dialog).toMatchObject({
          type: "form",
        })
      }
    },
  )

  it("reads no footer that holds a hint it doesn't know", () => {
    const rows = rowsOf("form-text", "120x40")
    const odd = rows.map((row) =>
      row.includes("backspace to unset") ? row.replace("backspace to unset", "shout") : row,
    )
    expect(dialogs.read(odd, factsOf("form-text"))).toBeUndefined()
  })
})

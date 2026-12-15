import { describe as agyDescribe } from "@novadeck/harness-agy/tools"
import { describe as claudeDescribe } from "@novadeck/harness-claude/tools"
import { describe as codexDescribe } from "@novadeck/harness-codex/tools"
import { describe as opencodeDescribe } from "@novadeck/harness-opencode/tools"
import { describe as cursorDescribe } from "@novadeck/harness-cursor/tools"
import { describe as piDescribe } from "@novadeck/harness-pi/tools"
import type { ToolRun } from "@novadeck/protocol"
import type { AgentName } from "@novadeck/protocol/harnesses"

import { describe, expect, it } from "../test.js"
import { classified } from "./tools.js"

// Every tool a harness offers its model (tools.ts) either has a row of its own in the chat,
// its harness's `describe` giving it a kind or a title that isn't its raw name, or sits here,
// meant to show generically, with the reason. A tool that deserves a row gets an entry in
// its harness's tools.ts, not a line here.

const describes: {
  readonly [agent in AgentName]: (tool: string, input: string) => ToolRun
} = {
  claude: claudeDescribe,
  codex: codexDescribe,
  agy: agyDescribe,
  opencode: opencodeDescribe,
  pi: piDescribe,
  cursor: cursorDescribe,
}

const generic: { readonly [agent in AgentName]: { readonly [tool: string]: string } } = {
  claude: {
    DeferredToolPlaceholder: "a stand-in for a tool not loaded yet, never called",
    ReportFindings: "no argument shape recorded; reports into the harness's own review UI",
  },
  codex: {},
  agy: {
    call_mcp_tool: "its row is the MCP tool it calls (lazyRun); with no arguments it has none",
    swarm: "added in 1.5.7; shows as its raw name until the chat gives its actions a row",
  },
  opencode: {},
  pi: {},
  cursor: {},
}

describe("every tool a harness offers has a row of its own or is meant to show generically", () => {
  for (const agent of ["claude", "codex", "agy", "opencode", "cursor", "pi"] as const) {
    it(`covers ${agent}'s tools`, () => {
      const bare = classified(agent).filter((tool) => {
        const run = describes[agent](tool, "{}")
        return run.kind === "other" && run.title === tool
      })
      expect(bare.toSorted()).toEqual(Object.keys(generic[agent]).toSorted())
    })
  }
})

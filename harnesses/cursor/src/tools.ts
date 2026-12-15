import { novadeckTool, otherRun } from "@novadeck/harness-core/tools"
import type { ToolKind } from "@novadeck/harness-core/events"
import { parseFields } from "@novadeck/harness-core/fields"
import { describe as piDescribe } from "@novadeck/harness-pi/tools"
import type { ToolRun } from "@novadeck/protocol"

const novadeck = /^novadeck_(.+)$/

export const writers = new Set<string>(["Write", "write", "edit", "Edit"])

export const describe = (tool: string, input: string): ToolRun => {
  const fields = parseFields(input)
  const mcp = novadeck.exec(tool)?.[1]
  if (mcp !== undefined) return novadeckTool(mcp, fields) ?? otherRun(tool, fields, input)
  switch (tool) {
    case "Shell":
    case "bash":
      return piDescribe("bash", input)
    case "Read":
    case "read":
      return piDescribe("read", input)
    case "Write":
    case "write":
      return piDescribe("write", input)
    case "Grep":
    case "grep":
      return piDescribe("grep", input)
    case "Glob":
    case "find":
      return piDescribe("find", input)
    case "edit":
      return piDescribe("edit", input)
    case "ls":
      return piDescribe("ls", input)
    case "Execute":
      return piDescribe("bash", input)
    default:
      return otherRun(tool, fields, input)
  }
}

export const kindOf = (tool: string): ToolKind => (novadeck.test(tool) ? "novadeck" : "work")
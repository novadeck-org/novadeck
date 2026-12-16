import { novadeckTool, otherRun } from "@novadeck/harness-core/tools"
import type { ToolKind } from "@novadeck/harness-core/events"
import { fieldsOf, parseFields } from "@novadeck/harness-core/fields"
import { describe as piDescribe } from "@novadeck/harness-pi/tools"
import type { ToolRun } from "@novadeck/protocol"

const novadeck = /^novadeck_(.+)$/

export const writers = new Set<string>(["Write", "write", "edit", "Edit"])

/** Novadeck MCP tool name inside a Grok `CallMcpTool` input, when the server is novadeck. */
const callMcpNovadeck = (fields: ReturnType<typeof parseFields>): string | undefined => {
  if (!fields) return undefined
  const server = typeof fields.server === "string" ? fields.server : undefined
  const toolName =
    typeof fields.toolName === "string"
      ? fields.toolName
      : typeof fields.tool_name === "string"
        ? fields.tool_name
        : undefined
  if (server !== "novadeck" || !toolName) return undefined
  return toolName
}

export const describe = (tool: string, input: string): ToolRun => {
  const fields = parseFields(input)
  const mcp = novadeck.exec(tool)?.[1]
  if (mcp !== undefined) return novadeckTool(mcp, fields) ?? otherRun(tool, fields, input)
  if (tool === "CallMcpTool") {
    const name = callMcpNovadeck(fields)
    if (name) {
      const args =
        fieldsOf(fields?.arguments) ?? fieldsOf(fields?.tool_input) ?? fieldsOf(fields?.toolInput) ?? fields
      return novadeckTool(name, args) ?? otherRun(tool, fields, input)
    }
  }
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

export const kindOf = (tool: string, input?: string): ToolKind => {
  if (novadeck.test(tool)) return "novadeck"
  if (tool === "CallMcpTool" && callMcpNovadeck(parseFields(input ?? "")) !== undefined)
    return "novadeck"
  return "work"
}
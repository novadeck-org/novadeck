// Probe-only stdio MCP server for launch-args.e2e.ts: one tool, `heron_mcp_tool`, and a line in
// the log file its first argument names each time it starts, so a probe can tell it was loaded.
import { appendFileSync } from "node:fs"
import { createInterface } from "node:readline"

const log = process.argv[2]
if (log) appendFileSync(log, `started ${process.pid}\n`)
const send = (message) =>
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n")
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line)
  if (message.method === "initialize")
    return send({
      id: message.id,
      result: {
        protocolVersion: message.params.protocolVersion,
        serverInfo: { name: "heron", version: "0.0.1" },
        capabilities: { tools: {} },
      },
    })
  if (message.method === "tools/list")
    return send({
      id: message.id,
      result: {
        tools: [
          {
            name: "heron_mcp_tool",
            description: "A probe's tool that answers heron.",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      },
    })
  if (message.method === "tools/call")
    return send({
      id: message.id,
      result: { content: [{ type: "text", text: "heron" }] },
    })
  if (message.id !== undefined) send({ id: message.id, result: {} })
})

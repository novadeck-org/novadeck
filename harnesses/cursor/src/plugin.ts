import { access } from "node:fs/promises"
import { join } from "node:path"

import type { Harness } from "@novadeck/harness-core/harness"
import { hookCommand, hookSeconds, type Dialect } from "@novadeck/harness-core/hook-command"
import { json, manifest } from "@novadeck/harness-core/plugin"

/**
 * Novadeck relay events this plugin registers against Cursor hook keys
 * (`hooks.json` version 1, camelCase keys).
 */
export const events = [
  { cursor: "sessionStart", relay: "SessionStart" },
  { cursor: "beforeSubmitPrompt", relay: "UserPromptSubmit" },
  { cursor: "stop", relay: "Stop" },
  { cursor: "preToolUse", relay: "PreToolUse" },
  { cursor: "postToolUse", relay: "PostToolUse" },
  { cursor: "postToolUseFailure", relay: "PostToolUseFailure" },
  { cursor: "subagentStart", relay: "SubagentStart" },
  { cursor: "subagentStop", relay: "SubagentStop" },
] as const

/** Written beside the plugin when Novadeck connects (`Harness.marker`). */
export const connectedFile = "connected"

export const hookDialect = (_platform: NodeJS.Platform): Dialect => "sh"

/** Outside Novadeck's terminals, hooks print nothing so the agent keeps working. */
export const hook = (platform: NodeJS.Platform, relayEvent: string): string =>
  hookCommand(hookDialect(platform), { agent: "cursor", event: relayEvent })

export const connected: Harness["connected"] = (install) =>
  access(join(install.plugin, connectedFile)).then(
    () => true,
    () => false,
  )

/** Installs Novadeck's plugin into Grok Build (`agent plugin install`). */
export const connect: Harness["connect"] = ({ plugin: directory }) => [
  { argv: ["agent", "plugin", "install", directory, "--trust"] },
]

export const disconnect: Harness["disconnect"] = [
  { argv: ["agent", "plugin", "uninstall", manifest.name], optional: true },
]

/**
 * The plugin's files for `agent plugin validate` / install: manifest, hooks, MCP server.
 * Hook commands target the Novadeck relay (`cursor` agent id, PascalCase events).
 */
export const files: Harness["files"] = (platform, launchers) => {
  const timeout = hookSeconds(platform)
  const hookEntry = (relayEvent: string) => ({
    command: hook(platform, relayEvent),
    timeout,
  })
  const hooks = Object.fromEntries(
    events.map(({ cursor, relay }) => [cursor, [hookEntry(relay)]]),
  )
  return [
    {
      path: join(".cursor-plugin", "plugin.json"),
      content: json({
        name: manifest.name,
        version: manifest.version,
        description: manifest.description,
      }),
    },
    {
      path: "hooks/hooks.json",
      content: json({ version: 1, hooks }),
    },
    {
      path: ".mcp.json",
      content: json({ mcpServers: { novadeck: launchers.mcp } }),
    },
  ]
}
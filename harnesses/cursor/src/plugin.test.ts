import { describe, expect, it } from "vitest"

import { connect, events, files } from "./plugin.js"

describe("cursor plugin files", () => {
  it("registers Cursor hook keys mapped to Novadeck relay events", () => {
    const written = files(
      process.platform,
      { mcp: { command: "/hook", args: [] }, hook: { command: "/hook", args: [] } },
      {},
    )
    const root = JSON.parse(written.find((file) => file.path === "hooks/hooks.json")!.content) as {
      hooks: Record<string, [{ hooks: [{ type: string; command: string }] }]>
    }
    const hooks = root.hooks
    expect(Object.keys(hooks).toSorted()).toEqual(events.map(({ relay }) => relay).toSorted())
    expect(written.some((file) => file.path.endsWith(".cursor-plugin/plugin.json"))).toBe(true)
    if (process.platform !== "win32") {
      expect(written.some((file) => file.path === "hooks/relay.sh")).toBe(true)
      expect(hooks.SessionStart![0]!.hooks[0]!.command).toBe(
        "$GROK_PLUGIN_ROOT/hooks/relay.sh SessionStart",
      )
    }
  })

  it("installs then enables the plugin on connect", () => {
    const steps = connect({
      plugin: "/plugin",
      home: "/home",
      env: {},
      platform: process.platform,
    })
    expect(steps.map((step) => step.argv)).toEqual([
      ["agent", "plugin", "uninstall", "novadeck"],
      ["agent", "plugin", "install", "/plugin", "--trust"],
      ["agent", "plugin", "enable", "novadeck"],
    ])
  })
})
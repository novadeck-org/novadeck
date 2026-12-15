import { describe, expect, it } from "vitest"

import { events, files } from "./plugin.js"

describe("cursor plugin files", () => {
  it("registers Cursor hook keys mapped to Novadeck relay events", () => {
    const written = files(
      process.platform,
      { mcp: { command: "/hook", args: [] }, hook: { command: "/hook", args: [] } },
      {},
    )
    const hooks = JSON.parse(written.find((file) => file.path === "hooks/hooks.json")!.content)
      .hooks as Record<string, unknown>
    expect(Object.keys(hooks).toSorted()).toEqual(events.map(({ cursor }) => cursor).toSorted())
    expect(written.some((file) => file.path.endsWith(".cursor-plugin/plugin.json"))).toBe(true)
  })
})
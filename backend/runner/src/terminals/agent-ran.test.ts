import { describe, expect, it } from "vitest"

import { agentRanIn, watchAgentRan, type AgentRanChange } from "./agent-ran.js"

const shell = { agentRan: false, agent: null, ready: null } as const

const changed = (id: string, terminal: Partial<typeof shell> | object = {}): AgentRanChange => ({
  type: "changed",
  terminal: { id, ...shell, ...terminal },
})

// How often the watch tells for a run of changes, and whether it stopped reading them early.
const watched = async (
  changes: readonly AgentRanChange[],
  skipped: (id: string) => boolean = () => false,
) => {
  let told = 0
  let read = 0
  await watchAgentRan(
    (async function* () {
      for (const change of changes) {
        read += 1
        yield change
      }
    })(),
    () => void (told += 1),
    skipped,
  )
  return { told, read }
}

describe("agentRanIn", () => {
  it("is false for a plain shell", () => {
    expect(agentRanIn(shell)).toBe(false)
  })

  it("is true once an agent reported a session, now or before", () => {
    expect(agentRanIn({ ...shell, agentRan: true })).toBe(true)
    expect(agentRanIn({ ...shell, agent: "codex" })).toBe(true)
  })

  it("is true once an agent's own prompt showed with Novadeck's hooks, before any session", () => {
    expect(agentRanIn({ ...shell, ready: "agy" })).toBe(true)
  })
})

describe("watchAgentRan", () => {
  it("tells nothing while only shells run", async () => {
    expect(
      await watched([
        changed("a"),
        { type: "synced" },
        { type: "removed", terminalId: "a", sessionId: "s" },
      ]),
    ).toEqual({ told: 0, read: 3 })
  })

  it("tells once, on the first agent, and stops following", async () => {
    expect(
      await watched([
        changed("a"),
        changed("b", { agent: "claude" }),
        changed("c", { agent: "opencode" }),
      ]),
    ).toEqual({ told: 1, read: 2 })
  })

  it("tells at once for a terminal kept from before whose agent ran then", async () => {
    expect(await watched([changed("a", { agentRan: true }), { type: "synced" }])).toEqual({
      told: 1,
      read: 1,
    })
  })

  it("counts each harness", async () => {
    const agents = ["claude", "codex", "agy", "opencode", "pi"] as const
    const told = await Promise.all(
      agents.map(async (agent) => (await watched([changed("a", { agent })])).told),
    )
    expect(told).toEqual([1, 1, 1, 1, 1])
  })

  it("leaves out the tour's terminals, whose agent Novadeck runs itself", async () => {
    expect(
      await watched([changed("tour", { agent: "pi" }), changed("own")], (id) => id === "tour"),
    ).toEqual({ told: 0, read: 2 })
  })
})

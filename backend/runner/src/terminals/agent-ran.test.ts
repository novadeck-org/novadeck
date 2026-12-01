import { describe, expect, it } from "vitest"

import { agentRanIn, watchAgentRan, type AgentRanChange } from "./agent-ran.js"

const shell = { agentRan: false, agent: null, ready: null, cwd: "/shop" } as const

const changed = (id: string, terminal: Partial<typeof shell> | object = {}): AgentRanChange => ({
  type: "changed",
  terminal: { id, ...shell, ...terminal },
})

// How often the watch tells for a run of changes, and whether it stopped reading them early.
const watched = async (
  changes: readonly AgentRanChange[],
  skipped: (folder: string) => boolean = () => false,
  closed: readonly string[] = [],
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
    { skipped, closedAgentFolders: () => closed },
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

  it("leaves out the tour's folders, whose agents Novadeck runs itself", async () => {
    const tour = (folder: string) => folder.startsWith("/home/me/.novadeck/tour")
    expect(
      await watched(
        [changed("lead", { agent: "pi", cwd: "/home/me/.novadeck/tour" }), changed("own")],
        tour,
      ),
    ).toEqual({ told: 0, read: 2 })
  })

  it("tells at once, reading nothing, where History keeps a terminal an agent ran in", async () => {
    expect(await watched([changed("a")], () => false, ["/shop"])).toEqual({ told: 1, read: 0 })
  })

  it("leaves out History's tour terminals", async () => {
    const tour = (folder: string) => folder.startsWith("/home/me/.novadeck/tour")
    expect(await watched([changed("a")], tour, ["/home/me/.novadeck/tour-2"])).toEqual({
      told: 0,
      read: 1,
    })
  })
})

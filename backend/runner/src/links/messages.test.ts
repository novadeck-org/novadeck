import { linkedAgent, type LinkedAgent } from "@novadeck/protocol"

import { describe, expect, it } from "../test.js"
import { aged, rosterKey } from "./messages.js"

const at = 1_800_000_000_000

const fox = (seconds: number, reused?: LinkedAgent["reused"]): LinkedAgent =>
  linkedAgent.parse({
    terminalId: "c3e2b1a0-9d8c-4b7a-8f6e-5d4c3b2a1f00",
    handle: "fox",
    projectId: "a1d6f0de-5b8e-4c3a-9f1e-2b7c4d9e0a11",
    sessionId: "d4e3c2b1-0a9b-4c8d-9e7f-6a5b4c3d2e11",
    agent: "codex",
    expecting: null,
    title: null,
    summary: null,
    state: "idle",
    for: seconds,
    waiting: null,
    waitingFor: null,
    lead: null,
    takes: true,
    ...(reused && { reused }),
  })

describe("a roster's agents", () => {
  it("aren't sent again for only growing older", () => {
    const reused = { given: 60, ago: 90, title: null }
    const first = rosterKey({ type: "agent", agent: fox(10, reused) }, at)
    const later = { given: 63, ago: 93, title: null }
    expect(rosterKey({ type: "agent", agent: fox(13, later) }, at + 3000)).toBe(first)
    // A new turn starts its time again: that is a change.
    expect(rosterKey({ type: "agent", agent: fox(0, later) }, at + 3000)).not.toBe(first)
  })

  it("count on from when they were heard", () => {
    const agent = fox(10, { given: 60, ago: 90, title: "the old fox" })
    expect(aged({ agent, at }, at + 5000)).toMatchObject({
      for: 15,
      reused: { given: 65, ago: 95, title: "the old fox" },
    })
    expect(aged({ agent: fox(10), at }, at + 5000).reused).toBeUndefined()
  })
})

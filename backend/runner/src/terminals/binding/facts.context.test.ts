import type { AgentMode } from "@novadeck/protocol"
import { vi } from "vitest"

import { started } from "../../harnesses/activity.js"
import { describe, expect, it } from "../../test.js"
import { carriedBy, contextCheck, contextNotice, type Carried } from "../context-notice.js"
import { noNudges } from "../nudges.js"
import type { Record } from "../record.js"
import { Bindings, type BindingsHost } from "./facts.js"

// A terminal with a Claude Code session, and what each status line says.
const setup = (bound = true, extra: { mode?: AgentMode; carried?: Carried } = {}) => {
  const notices: { to: string; text: string; always?: boolean }[] = []
  const host = {
    stopping: () => false,
    ...(extra.mode && { agentMode: () => extra.mode }),
    ...(extra.carried && { carried: () => extra.carried }),
    messaging: () => ({
      notice: (to: string, text: string, options?: { always?: boolean }) =>
        notices.push({ to, text, ...options }),
    }),
  } as unknown as BindingsHost
  const bindings = new Bindings(host)
  vi.spyOn(bindings, "publishAgent").mockImplementation(() => {})
  const record = {
    summary: { id: "t1" },
    closed: false,
    nudges: noNudges,
    bound: bound
      ? {
          binding: { agent: "claude", sessionId: "s1", instance: "41" },
          activity: started(0),
          telemetry: null,
        }
      : null,
    transcript: null,
    actorWatches: new Map(),
  } as unknown as Record
  let at = 0
  const fill = (occupied: number, capacity: number | null = 1000) =>
    bindings.appliedFact(record, {
      type: "telemetry-observed",
      agent: "claude",
      sessionId: "s1",
      instance: "41",
      startedAt: (at += 1000),
      context: { occupied, capacity },
    })
  return { notices, fill }
}

describe("the notice that an agent's context fills", () => {
  it("fires once, as the context reaches 70%, and not again on later readings", () => {
    const run = setup()
    run.fill(690)
    expect(run.notices).toEqual([])
    run.fill(720)
    run.fill(760)
    run.fill(900)
    expect(run.notices).toHaveLength(1)
    expect(run.notices[0]).toMatchObject({ to: "t1", always: true })
    expect(run.notices[0]!.text).toBe("Novadeck · Context\nYour context is 72% full.")
  })

  it("fires again only once the context fell below 50%, as after a compaction", () => {
    const run = setup()
    run.fill(800)
    // Down, but not far enough to count as a compaction.
    run.fill(550)
    run.fill(750)
    expect(run.notices).toHaveLength(1)
    run.fill(300)
    run.fill(710)
    expect(run.notices).toHaveLength(2)
    expect(run.notices[1]!.text).toContain("Your context is 71% full.")
  })

  it("says nothing where the capacity isn't known", () => {
    const run = setup()
    run.fill(900_000, null)
    expect(run.notices).toEqual([])
    // And a later reading that knows it does.
    run.fill(900, 1000)
    expect(run.notices).toHaveLength(1)
  })

  it("says what the agent carries, and in a swarm the two ways on", () => {
    const carried = { leads: ["glint", "umbra"], worktrees: ["audio"], asks: 1 }
    const herd = setup(true, { mode: "herd", carried })
    herd.fill(720)
    expect(herd.notices[0]!.text).toBe(
      "Novadeck · Context\nYour context is 72% full. You lead @glint and @umbra, own the " +
        "worktree on audio and have an open ask to the user.",
    )
    const swarm = setup(true, { mode: "swarm", carried })
    swarm.fill(720)
    expect(swarm.notices[0]!.text).toBe(
      "Novadeck · Context\nYour context is 72% full. You lead @glint and @umbra, own the " +
        "worktree on audio and have an open ask to the user. When the context fills, your " +
        "harness compacts it into a summary, and you carry on here. Or, if much of your task is " +
        "left, an agent you open can carry it on with a fresh context. Brief that agent on where " +
        "things stand, then hand it what you lead and own. Pick whichever serves the rest of the task.",
    )
  })

  it("says nothing to a terminal with no agent bound", () => {
    const run = setup(false)
    run.fill(900)
    expect(run.notices).toEqual([])
  })
})

describe("the context check", () => {
  it("changes nothing for an unreadable context", () => {
    expect(contextCheck(true, null)).toEqual({ told: true, fire: false })
    expect(contextCheck(false, { occupied: 5, capacity: 0 })).toEqual({ told: false, fire: false })
  })
})

describe("the context notice's words", () => {
  const full = { occupied: 800, capacity: 1000 }

  it("is the fact alone where nothing is carried, outside a swarm", () => {
    expect(contextNotice(full)).toBe("Novadeck · Context\nYour context is 80% full.")
    expect(contextNotice(full, undefined, "solo")).toBe(
      "Novadeck · Context\nYour context is 80% full.",
    )
  })

  it("hands on only what the agent holds, in a swarm", () => {
    const none = { leads: [], worktrees: [], asks: 0 }
    expect(contextNotice(full, none, "swarm")).toContain(
      "Brief that agent on where things stand. Pick whichever",
    )
    const led = contextNotice(full, { ...none, leads: ["fox"] }, "swarm")
    expect(led).toContain("You lead @fox.")
    expect(led).toContain("then hand it what you lead. Pick")
    const owned = contextNotice(full, { ...none, worktrees: ["a", "b"], asks: 3 }, "swarm")
    expect(owned).toContain("You own the worktrees on a and b and have 3 open asks to the user.")
    expect(owned).toContain("then hand it what you own. Pick")
  })

  it("names the agents a terminal leads, running or asleep, and its worktrees", () => {
    const terminals = [
      { summary: { handle: "umbra", ledBy: "t1" } },
      { summary: { handle: "glint", ledBy: "t1" } },
      { summary: { handle: "moth", ledBy: "t2" } },
      { summary: { handle: "rook", ledBy: null } },
    ]
    expect(carriedBy("t1", terminals, [{ branch: "audio" }], 2)).toEqual({
      leads: ["glint", "umbra"],
      worktrees: ["audio"],
      asks: 2,
    })
  })
})

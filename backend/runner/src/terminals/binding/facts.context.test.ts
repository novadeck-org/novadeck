import { vi } from "vitest"

import { started } from "../../harnesses/activity.js"
import { describe, expect, it } from "../../test.js"
import { contextCheck } from "../context-notice.js"
import { noNudges } from "../nudges.js"
import type { Record } from "../record.js"
import { Bindings, type BindingsHost } from "./facts.js"

// A terminal with a Claude Code session, and what each status line says.
const setup = (bound = true) => {
  const notices: { to: string; text: string; always?: boolean }[] = []
  const host = {
    stopping: () => false,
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

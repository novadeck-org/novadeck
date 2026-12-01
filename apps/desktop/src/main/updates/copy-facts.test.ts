import { readFileSync, writeFileSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, vi } from "vitest"

import { context, describe, expect, it } from "../../test"
import {
  copyAge,
  copyFactsOf,
  followSetup,
  keepCopyFacts,
  launchFactsOf,
  localDay,
  setupWaitMs,
} from "./copy-facts"

let folder: string
let file: string

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "novadeck-copy-facts-"))
  file = join(folder, "copy.json")
})
afterEach(async () => {
  vi.useRealTimers()
  await rm(folder, { recursive: true, force: true })
})

describe("a copy's age", () => {
  it("is the local calendar date, not the time zone's UTC one", () => {
    expect(localDay(new Date(2026, 11, 1, 0, 0, 1))).toBe("2026-12-01")
    expect(localDay(new Date(2026, 11, 1, 23, 59, 59))).toBe("2026-12-01")
    expect(localDay(new Date(2027, 0, 9))).toBe("2027-01-09")
  })

  it("counts calendar days, so a launch just after midnight is a day later", () => {
    const first = localDay(new Date(2026, 11, 1, 23, 59))
    const next = localDay(new Date(2026, 11, 2, 0, 1))
    expect(copyAge(first, first)).toBe("0")
    expect(copyAge(first, next)).toBe("1")
  })

  it("falls in its bucket at each edge", () => {
    const ages = [
      ["2026-12-01", "0"],
      ["2026-12-02", "1"],
      ["2026-12-03", "2-7"],
      ["2026-12-08", "2-7"],
      ["2026-12-09", "8-30"],
      ["2026-12-31", "8-30"],
      ["2027-01-01", "31+"],
      ["2028-06-01", "31+"],
    ] as const
    for (const [today, age] of ages) expect(copyAge("2026-12-01", today), today).toBe(age)
  })

  it("counts a daylight-saving change's short day as one", () => {
    expect(copyAge("2026-03-28", "2026-03-29")).toBe("1")
    expect(copyAge("2026-10-24", "2026-10-25")).toBe("1")
    expect(copyAge("2026-03-01", "2026-03-31")).toBe("8-30")
  })

  it("counts a first day after today, as after the clock moved back, as today", () => {
    expect(copyAge("2026-12-05", "2026-12-01")).toBe("0")
  })

  it("is old for a copy in use before its first day was kept", () => {
    expect(copyAge("old", "2026-12-01")).toBe("old")
  })
})

describe("the copy's facts", () => {
  context("its first day", () => {
    it("is today on a fresh install, and stays at later launches", () => {
      expect(keepCopyFacts(file).settleFirstRun(false, "2026-12-01")).toBe("2026-12-01")
      expect(keepCopyFacts(file).settleFirstRun(true, "2026-12-04")).toBe("2026-12-01")
      expect(keepCopyFacts(file).read().firstRun).toBe("2026-12-01")
    })

    it("is old where the data folder was used before this build", () => {
      expect(keepCopyFacts(file).settleFirstRun(true, "2026-12-01")).toBe("old")
      expect(keepCopyFacts(file).settleFirstRun(true, "2026-12-09")).toBe("old")
    })

    it("is settled again from the data folder when the file is damaged", () => {
      writeFileSync(file, '{"firstRun":"2026-02-30","agentStarted":"yes"')
      expect(keepCopyFacts(file).settleFirstRun(true, "2026-12-01")).toBe("old")
    })
  })

  it("reads each field that isn't a known value as unset", () => {
    expect(copyFactsOf("not json")).toEqual({
      firstRun: undefined,
      agentStarted: false,
      lastSent: undefined,
    })
    expect(
      copyFactsOf(JSON.stringify({ firstRun: "yesterday", agentStarted: 1, lastSent: 5 })),
    ).toEqual({ firstRun: undefined, agentStarted: false, lastSent: undefined })
    expect(
      copyFactsOf(JSON.stringify({ firstRun: "old", agentStarted: true, lastSent: "2026-12-01" })),
    ).toEqual({ firstRun: "old", agentStarted: true, lastSent: "2026-12-01" })
  })

  it("keeps the other fields as each changes", () => {
    const kept = keepCopyFacts(file)
    kept.settleFirstRun(false, "2026-12-01")
    kept.recordAgentStarted()
    kept.recordSent("2026-12-02")
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      firstRun: "2026-12-01",
      agentStarted: true,
      lastSent: "2026-12-02",
    })
  })
})

describe("how far the copy got with agents", () => {
  const following = (started = false) => {
    const recorded: string[] = []
    const setup = followSetup({ started, record: () => void recorded.push("started") })
    return { setup, recorded }
  }

  it("is none or found once the runner says what it found", async () => {
    const { setup } = following()
    setup.found(false)
    expect(await setup.setup()).toBe("none")
    setup.found(true)
    expect(await setup.setup()).toBe("found")
  })

  it("waits for the runner's look when it hasn't answered yet", async () => {
    vi.useFakeTimers()
    const { setup } = following()
    const answer = setup.setup()
    await vi.advanceTimersByTimeAsync(setupWaitMs / 2)
    setup.found(true)
    expect(await answer).toBe("found")
  })

  it("gives up waiting after a while, saying nothing", async () => {
    vi.useFakeTimers()
    const { setup } = following()
    const answer = setup.setup()
    await vi.advanceTimersByTimeAsync(setupWaitMs)
    expect(await answer).toBeUndefined()
  })

  it("is started once an agent ran, kept once, and never goes back", async () => {
    const { setup, recorded } = following()
    setup.found(true)
    setup.started()
    setup.started()
    expect(recorded).toEqual(["started"])
    setup.found(false)
    expect(await setup.setup()).toBe("started")
  })

  it("is started at once at a later launch, before the runner answers", async () => {
    const { setup, recorded } = following(true)
    expect(await setup.setup()).toBe("started")
    setup.started()
    expect(recorded).toEqual([])
  })
})

describe("what the day's first launch check adds", () => {
  const launchOn = (date: Date) =>
    launchFactsOf({
      firstRun: "2026-12-01",
      kept: keepCopyFacts(file),
      setup: () => Promise.resolve("found"),
      now: () => date,
      warn: () => {},
    })

  it("tells the age and setup on the first launch of the day", async () => {
    const facts = await launchOn(new Date(2026, 11, 2, 9))()
    expect(facts).toEqual(expect.objectContaining({ age: "1", setup: "found" }))
  })

  it("adds nothing at a second launch the same day once the first reached the site", async () => {
    ;(await launchOn(new Date(2026, 11, 2, 9))())?.sent()
    expect(await launchOn(new Date(2026, 11, 2, 23, 59))()).toBeUndefined()
  })

  it("tells again on the next local day", async () => {
    ;(await launchOn(new Date(2026, 11, 2, 23, 59))())?.sent()
    const next = await launchOn(new Date(2026, 11, 3, 0, 1))()
    expect(next).toEqual(expect.objectContaining({ age: "2-7", setup: "found" }))
  })

  it("tells the day the check goes out on, when the wait crossed midnight", async () => {
    let now = new Date(2026, 11, 2, 23, 59, 55)
    const facts = await launchFactsOf({
      firstRun: "2026-12-01",
      kept: keepCopyFacts(file),
      setup: () => {
        now = new Date(2026, 11, 3, 0, 0, 10)
        return Promise.resolve("none")
      },
      now: () => now,
      warn: () => {},
    })()
    expect(facts).toEqual(expect.objectContaining({ age: "2-7", setup: "none" }))
    facts?.sent()
    expect(keepCopyFacts(file).read().lastSent).toBe("2026-12-03")
  })

  it("leaves the day to tell when the check didn't reach the site", async () => {
    await launchOn(new Date(2026, 11, 2, 9))()
    expect(await launchOn(new Date(2026, 11, 2, 10))()).toEqual(
      expect.objectContaining({ age: "1" }),
    )
  })
})

import { describe, expect, it } from "../test.js"
import {
  allowClose,
  closeLimit,
  readCloseRequest,
  runnerCloseLimit,
  closeNotice,
  waitingRefusal,
} from "./closes.js"
import { openLimit, runnerOpenLimit } from "./opens.js"

describe("reading a request to close a terminal", () => {
  it("takes the handle of the terminal to close", () => {
    expect(readCloseRequest({ to: "fox" })).toEqual({
      ok: true,
      request: { to: "fox" },
    })
    expect(readCloseRequest({ to: "@fox" })).toEqual({
      ok: true,
      request: { to: "fox" },
    })
  })

  it("refuses a request without a handle, or with anything more", () => {
    const refused = {
      ok: false,
      reason:
        "A close needs `to`, the exact handle of a terminal, and may give `why`, a reason up to 1024 characters; nothing else.",
    }
    expect(readCloseRequest({})).toEqual(refused)
    expect(readCloseRequest({ to: "" })).toEqual(refused)
    expect(readCloseRequest({ to: 2 })).toEqual(refused)
    expect(readCloseRequest({ to: "t".repeat(66) })).toEqual(refused)
    expect(readCloseRequest({ to: "fox", force: true })).toEqual(refused)
    expect(readCloseRequest({ to: "fox", why: "" })).toEqual({ ok: true, request: { to: "fox" } })
    expect(readCloseRequest({ to: "fox", why: "x".repeat(1025) })).toEqual(refused)
  })

  it("takes the reason the person reads, trimmed", () => {
    expect(readCloseRequest({ to: "@fox", why: "  its work is done " })).toEqual({
      ok: true,
      request: { to: "fox", why: "its work is done" },
    })
  })
})

describe("what an agent is told about a close that waits for the person", () => {
  it("refuses a request while one already waits", () => {
    expect(waitingRefusal("fox")).toBe(
      "Your other request about @fox is still waiting for the user's answer, so nothing " +
        "changed. Try again once it is answered. If the user told you yes, call this again " +
        "with exactly the same arguments as the request that waits: Novadeck then asks them to " +
        "confirm.",
    )
  })

  it("tells the outcome of the person's answer, or of a request that ended without it", () => {
    expect(closeNotice.confirmed("fox", "api", "Codex")).toBe(
      "Novadeck · Terminals\nThe user confirmed closing @fox · api, which ran Codex. It is closed. Messages " +
        "waiting for it never arrive.",
    )
    expect(closeNotice.confirmed("fox", "api", undefined)).toContain(
      "closing @fox · api. It is closed.",
    )
    expect(closeNotice.declined("fox", "api")).toBe(
      "Novadeck · Terminals\nThe user kept @fox · api open. Novadeck did not close it.",
    )
    expect(closeNotice.vanished("fox")).toBe(
      "Novadeck · Terminals\n@fox closed, or its shell ended, before the user answered. Nothing is left to confirm.",
    )
    expect(closeNotice.gone("fox")).toBe(
      "Novadeck · Terminals\nNothing closed. Novadeck's window went away before the user answered the ask to close @fox.\n→ Ask again if it still should.",
    )
  })
})

describe("how many terminals agents may close", () => {
  it("allows as many as they may open, from budgets of their own", () => {
    expect(closeLimit).toEqual(openLimit)
    expect(runnerCloseLimit).toEqual(runnerOpenLimit)
  })

  it("allows five a minute, then one more as each falls out of the minute", () => {
    let times: readonly number[] = []
    for (const now of [0, 1_000, 2_000, 3_000, 4_000]) {
      const next = allowClose(times, now)
      expect(next).toBeDefined()
      times = next!
    }
    expect(allowClose(times, 5_000)).toBeUndefined()
    expect(allowClose(times, 59_999)).toBeUndefined()
    expect(allowClose(times, 60_000)).toEqual([1_000, 2_000, 3_000, 4_000, 60_000])
  })

  it("holds the runner to its own limit across every chain", () => {
    const times = Array.from({ length: 20 }, (_, index) => index)
    expect(allowClose(times, 100, runnerCloseLimit)).toBeUndefined()
    expect(allowClose(times.slice(1), 100, runnerCloseLimit)).toHaveLength(20)
  })
})

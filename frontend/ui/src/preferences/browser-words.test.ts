import { describe, expect, it } from "../test"
import { seenText } from "./browser-words"

const at = (day: number, hour: number, minute = 0): number =>
  new Date(2026, 11, day, hour, minute).getTime()

describe("seenText", () => {
  const now = at(5, 18)

  it("says a connected browser is here now", () => {
    expect(seenText({ connected: true, lastSeenAt: at(5, 9) }, now)).toBe("Connected now")
  })

  it("says when it was last seen: today, yesterday, or the date", () => {
    expect(seenText({ connected: false, lastSeenAt: at(5, 9, 5) }, now)).toMatch(
      /^Last seen today, /,
    )
    expect(seenText({ connected: false, lastSeenAt: at(4, 21, 14) }, now)).toMatch(
      /^Last seen yesterday, /,
    )
    expect(seenText({ connected: false, lastSeenAt: at(1, 12) }, now)).not.toMatch(
      /today|yesterday/,
    )
  })

  it("gives the year of a browser last seen in another one", () => {
    const old = new Date(2025, 2, 9, 12).getTime()
    expect(seenText({ connected: false, lastSeenAt: old }, now)).toContain("2025")
    expect(seenText({ connected: false, lastSeenAt: at(1, 12) }, now)).not.toContain("2026")
  })

  it("says one never seen hasn't been", () => {
    expect(seenText({ connected: false, lastSeenAt: null }, now)).toBe("Not seen yet")
  })
})

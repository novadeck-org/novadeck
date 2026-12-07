import { context, describe, expect, it } from "../test"
import { closedText, seenText } from "./browser-words"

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

describe("closedText", () => {
  const words: Readonly<Record<string, string>> = { a: "vps1", b: "vps2", d: "laptop" }
  const wordOf = (id: string): string => words[id] ?? id

  context("with only this desktop app", () => {
    it("says to let other devices reach it, or to link a server", () => {
      expect(closedText({ d: { reason: "desktop" } }, wordOf)).toBe(
        "A browser comes in through a machine with a public address. Let other devices reach this computer above, or link a server with NOVADECK_PUBLIC_URL set.",
      )
    })
  })

  context("with servers that have no public address", () => {
    it("names the one, or says none of them has one", () => {
      expect(closedText({ a: { reason: "no-address" }, d: { reason: "desktop" } }, wordOf)).toBe(
        "vps1 has no public address. Set NOVADECK_PUBLIC_URL there.",
      )
      expect(closedText({ a: { reason: "no-address" }, b: { reason: "no-address" } }, wordOf)).toBe(
        "None of your servers has a public address. Set NOVADECK_PUBLIC_URL on one.",
      )
    })
  })

  it("says each server's own reason, never the desktop app's", () => {
    expect(
      closedText(
        { a: { reason: "no-page" }, b: { reason: "off" }, d: { reason: "desktop" } },
        wordOf,
      ),
    ).toBe("vps1 has no web UI to serve. Update Novadeck there. Machines is off on vps2.")
    expect(closedText({ a: { reason: "unreachable" } }, wordOf)).toBe("Can't reach vps1 now.")
  })

  it("says it's still checking before any door is known", () => {
    expect(closedText({}, wordOf)).toBe("Checking which servers can let a browser in.")
  })
})

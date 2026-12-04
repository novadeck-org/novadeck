import { describe, expect, it } from "vitest"

import { maxStamp, stamp, winsTie } from "./preferences.js"

describe("a stamp on the hybrid clock", () => {
  it("is a whole number of ms no later than a Date holds, so one more is still newer", () => {
    expect(stamp.safeParse(Date.now()).success).toBe(true)
    expect(stamp.safeParse(maxStamp).success).toBe(true)
    expect(stamp.safeParse(maxStamp + 1).success).toBe(false)
    expect(stamp.safeParse(1.5).success).toBe(false)
    expect(maxStamp + 1).toBeGreaterThan(maxStamp)
  })

  it("settles a tie by the later text, a forgotten key's counting as empty", () => {
    expect(winsTie('"noon"', '"dusk"')).toBe(true)
    expect(winsTie('"dusk"', '"noon"')).toBe(false)
    expect(winsTie('"dusk"', '"dusk"')).toBe(false)
    expect(winsTie('"dusk"', null)).toBe(true)
    expect(winsTie(null, '"dusk"')).toBe(false)
  })
})

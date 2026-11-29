import { describe, expect, it } from "vitest"

import { stepFontSize, versionText, volumeLevelOf } from "./settings"

describe("the version Preferences shows", () => {
  it("is the release's version", () => {
    expect(versionText("0.4.2")).toBe("0.4.2")
    expect(versionText("1.0.0-beta.3")).toBe("1.0.0-beta.3")
  })

  it("names a build that carries 0.0.0 a development build", () => {
    expect(versionText("0.0.0")).toBe("Development build")
  })
})

describe("the terminal text size's steps", () => {
  it("moves a pixel at a time, within 10 to 32", () => {
    expect(stepFontSize(13, 1)).toBe(14)
    expect(stepFontSize(13, -1)).toBe(12)
    expect(stepFontSize(10, -1)).toBe(10)
    expect(stepFontSize(31, 4)).toBe(32)
  })
})

describe("the bell's volume level", () => {
  it("is the level a volume is", () => {
    expect(volumeLevelOf(0.25).value).toBe("quiet")
    expect(volumeLevelOf(0.6).value).toBe("normal")
    expect(volumeLevelOf(1).value).toBe("max")
  })

  it("is the nearest level for a volume saved before the levels", () => {
    expect(volumeLevelOf(0).value).toBe("quiet")
    expect(volumeLevelOf(0.45).value).toBe("normal")
    expect(volumeLevelOf(0.75).value).toBe("loud")
    expect(volumeLevelOf(0.95).value).toBe("max")
  })
})

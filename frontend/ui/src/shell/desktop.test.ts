import { afterEach, vi } from "vitest"

import { context, describe, expect, it } from "../test"
import { isDesktop, markLayout, phoneScreen } from "./desktop"

// A browser window `wide` or not, its pointer a finger's or not, on a device whose screen is
// `width`×`height` CSS pixels.
const device = (wide: boolean, touch: boolean, width: number, height: number): void => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("width") ? wide : touch,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  vi.stubGlobal("screen", { width, height })
}
afterEach(() => vi.unstubAllGlobals())

describe("the phone's layout against the desktop's", () => {
  context("on a phone held sideways, wide enough for the sidebar", () => {
    it("is the phone's", () => {
      device(true, true, 844, 390)
      expect(isDesktop()).toBe(false)
    })
  })

  context("on a 7-inch tablet held sideways, its page short under the browser's bars", () => {
    it("is the desktop's, as the tablet's screen has room", () => {
      device(true, true, 1024, 600)
      expect(isDesktop()).toBe(true)
    })
  })

  context("in a short, wide window on a computer with a mouse", () => {
    it("is the desktop's, however small its screen", () => {
      device(true, false, 1024, 500)
      expect(isDesktop()).toBe(true)
    })
  })

  context("in a narrow window", () => {
    it("is the phone's, on any screen", () => {
      device(false, false, 2560, 1440)
      expect(isDesktop()).toBe(false)
    })
  })
})

describe("a phone's screen", () => {
  it("is one whose shorter side is a phone's, held either way", () => {
    expect(phoneScreen({ width: 390, height: 844 })).toBe(true)
    expect(phoneScreen({ width: 932, height: 430 })).toBe(true)
  })

  it("isn't a small tablet's, nor an iPad mini's", () => {
    expect(phoneScreen({ width: 1005, height: 600 })).toBe(false)
    expect(phoneScreen({ width: 744, height: 1133 })).toBe(false)
  })

  it("isn't one the browser tells no size of", () => {
    expect(phoneScreen({ width: 0, height: 0 })).toBe(false)
  })
})

describe("the mark of the phone's layout", () => {
  it("is on the root while the layout is the phone's, and off once undone or desktop", () => {
    const root = document.createElement("div")
    const undo = markLayout(root, false)
    expect(root.dataset.layout).toBe("phone")
    undo()
    expect(root.dataset.layout).toBeUndefined()
    markLayout(root, false)
    markLayout(root, true)
    expect(root.dataset.layout).toBeUndefined()
  })
})

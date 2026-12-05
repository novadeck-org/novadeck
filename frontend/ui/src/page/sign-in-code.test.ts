import { describe, expect, it } from "../test"
import { formatCode, isComplete, isLink } from "./sign-in-code"

describe("formatCode", () => {
  it("groups the letters in fours as they're typed", () => {
    expect(formatCode("k7qm")).toBe("K7QM")
    expect(formatCode("k7qm3")).toBe("K7QM-3")
    expect(formatCode("K7QM-3XRD-9PWA-T2HC")).toBe("K7QM-3XRD-9PWA-T2HC")
  })

  it("drops spaces and other marks, and stops at sixteen letters", () => {
    expect(formatCode(" k7qm 3xrd_9pwa.t2hc extra")).toBe("K7QM-3XRD-9PWA-T2HC")
  })

  it("leaves a pasted link whole", () => {
    const link = "https://vps1.example.com/#sign-in=K7QM3XRD9PWAT2HC"
    expect(formatCode(` ${link} `)).toBe(link)
    expect(isLink(link)).toBe(true)
  })
})

describe("isComplete", () => {
  it("wants all sixteen letters, or a link", () => {
    expect(isComplete("K7QM-3XRD-9PWA-T2H")).toBe(false)
    expect(isComplete("K7QM-3XRD-9PWA-T2HC")).toBe(true)
    expect(isComplete("https://vps1.example.com/#sign-in=K7QM3XRD9PWAT2HC")).toBe(true)
  })
})

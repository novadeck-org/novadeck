import { describe, expect, it } from "../test.js"
import { addressOf, projectWord, projectWordMost, projectsNamed } from "./addresses.js"

describe("a project's word", () => {
  it("is its name in lowercase, each run of anything but letters and digits one dash", () => {
    expect(projectWord("Novadeck Website")).toBe("novadeck-website")
    expect(projectWord("  API · Server!  ")).toBe("api-server")
    expect(projectWord("Żółw 2")).toBe("żółw-2")
  })

  it("keeps a name of nothing but other characters, so it still has one", () => {
    expect(projectWord("+++")).toBe("+++")
  })

  it("stays short, whatever a name grows to once read", () => {
    const word = projectWord("ﷺ".repeat(200))
    expect(word.length).toBeLessThanOrEqual(projectWordMost)
    expect(projectsNamed([{ id: "p", name: "ﷺ".repeat(200) }], word)).toHaveLength(1)
  })
})

describe("an address", () => {
  it("is a bare handle, or a handle and a project's word after its @", () => {
    expect(addressOf("moth")).toEqual({ handle: "moth", project: null })
    expect(addressOf("moth@API Server")).toEqual({ handle: "moth", project: "api-server" })
  })
})

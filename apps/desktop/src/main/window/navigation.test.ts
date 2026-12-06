import { describe, expect, it } from "../../test"
import { reloadsItself } from "./navigation"

describe("where a window's page may navigate itself", () => {
  it("loads its own page again, whatever view the address names", () => {
    const page = "file:///opt/Novadeck/resources/app.asar/dist/index.html#/projects/p/focus"
    expect(reloadsItself(page, page)).toBe(true)
    expect(reloadsItself("file:///opt/Novadeck/resources/app.asar/dist/index.html", page)).toBe(
      true,
    )
    expect(reloadsItself("http://127.0.0.1:5173/#/a", "http://127.0.0.1:5173/#/b")).toBe(true)
  })

  it("goes nowhere else", () => {
    const page = "file:///opt/Novadeck/resources/app.asar/dist/index.html"
    expect(reloadsItself("https://example.com/", page)).toBe(false)
    expect(reloadsItself("file:///etc/passwd", page)).toBe(false)
    expect(reloadsItself(`${page}?next=1`, page)).toBe(false)
    // As a form sent to the page itself would load it: not a reload.
    expect(reloadsItself(`${page}?`, page)).toBe(false)
    expect(reloadsItself("not an address", page)).toBe(false)
  })
})

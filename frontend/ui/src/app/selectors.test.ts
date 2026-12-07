import { describe, expect, it } from "../test"
import { shownView, shownViews } from "./selectors"

describe("the view a page shows", () => {
  it("is the one chosen on the desktop's layout", () => {
    expect(shownView("canvas", true)).toBe("canvas")
    expect(shownViews(["focus", "grid"], true)).toEqual(["focus", "grid"])
  })

  it("is Focus alone on a phone's, whatever was chosen", () => {
    expect(shownView("canvas", false)).toBe("focus")
    expect(shownView("grid", false)).toBe("focus")
    expect(shownViews(["focus", "grid", "canvas"], false)).toEqual(["focus"])
  })
})

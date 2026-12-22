import { hideSidebar, initialShell } from "../shell/shell-state"
import { describe, expect, it } from "../test"
import { atTerminals, shownView, shownViews } from "./selectors"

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

describe("whether the person is at the terminals", () => {
  const shell = { ...initialShell(false), sidebar: true }
  const listed = { pageFocused: true, shell }
  const opened = { pageFocused: true, shell: hideSidebar(shell) }

  it("is while the page has their focus, the sidebar beside them on a desktop", () => {
    expect(atTerminals(listed, true)).toBe(true)
    expect(atTerminals({ ...listed, pageFocused: false }, true)).toBe(false)
  })

  it("isn't on a phone until the list over them closes", () => {
    expect(atTerminals(listed, false)).toBe(false)
    expect(atTerminals(opened, false)).toBe(true)
  })
})

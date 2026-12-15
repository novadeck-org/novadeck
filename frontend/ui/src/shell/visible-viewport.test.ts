import { afterEach, vi } from "vitest"

import { context, describe, expect, it } from "../test"
import { visibleOf, watchVisibleViewport } from "./visible-viewport"

describe("the part of the page in view", () => {
  it("is the visual viewport's height, rounded down so the page never scrolls by a fraction", () => {
    expect(visibleOf({ height: 400.5, scale: 1 }, 401, false)).toEqual({
      height: 400,
      below: 1,
      short: false,
    })
  })

  context("when a pinch has zoomed the page", () => {
    it("leaves the workspace the page's own height", () => {
      expect(visibleOf({ height: 200, scale: 2 }, 400, true)).toEqual({
        height: undefined,
        below: 0,
        short: false,
      })
    })
  })

  context("on a phone held sideways with its keyboard up", () => {
    it("is short, with what the keyboard covers below it", () => {
      expect(visibleOf({ height: 170, scale: 1 }, 390, true)).toEqual({
        height: 170,
        below: 220,
        short: true,
      })
    })
  })

  context("on a phone held sideways with no keyboard, however short the screen", () => {
    it("isn't short: the header and footer stay", () => {
      expect(visibleOf({ height: 280, scale: 1 }, 280, true).short).toBe(false)
    })
  })

  context("where the layout itself shrank for the keyboard, as in the Android app", () => {
    it("is short by the height the layout had, with nothing covered", () => {
      expect(visibleOf({ height: 122, scale: 1 }, 122, true, 360)).toEqual({
        height: 122,
        below: 0,
        short: true,
      })
    })
  })

  context("on a tablet with its keyboard up, with room left", () => {
    it("isn't short", () => {
      expect(visibleOf({ height: 400, scale: 1 }, 744, true).short).toBe(false)
    })
  })

  context("in a short window on a computer, with a mouse", () => {
    it("isn't short", () => {
      expect(visibleOf({ height: 170, scale: 1 }, 390, false).short).toBe(false)
    })
  })

  context("where the browser has no visual viewport", () => {
    it("leaves the page's own height", () => {
      expect(visibleOf(undefined, 390, true)).toEqual({ height: undefined, below: 0, short: false })
    })
  })
})

// A window 744px tall whose visual viewport, pointer and focus the test sets. Its `innerHeight`
// shrinks with the keyboard, as on browsers that resize the whole page, so only the root
// element's height tells the layout's.
const fakeWindow = (touch: boolean) => {
  const viewport = Object.assign(new EventTarget(), { height: 744, scale: 1, pageTop: 0 })
  const pointer = Object.assign(new EventTarget(), { matches: touch })
  const scrollTo = vi.fn<(x: number, y: number) => void>()
  const page = Object.assign(new EventTarget(), {
    documentElement: { clientWidth: 390, clientHeight: 744 },
    body: document.body,
    activeElement: document.body as Element | null,
  })
  const view = {
    get innerHeight() {
      return viewport.height
    },
    document: page,
    visualViewport: viewport,
    matchMedia: () => pointer,
    scrollTo,
  } as unknown as Window
  const resize = (height: number, pageTop = 0): void => {
    Object.assign(viewport, { height, pageTop })
    viewport.dispatchEvent(new Event("resize"))
  }
  // Focuses `element`, as a tap on a field does.
  const focus = (element: Element): void => {
    page.activeElement = element
    page.dispatchEvent(new Event("focusin"))
  }
  const blur = async (): Promise<void> => {
    page.dispatchEvent(new Event("focusout"))
    page.activeElement = document.body
    await Promise.resolve()
  }
  // The whole layout changes size, as the Android app's does for its keyboard or a turn.
  const relayout = (clientWidth: number, clientHeight: number): void => {
    page.documentElement = { clientWidth, clientHeight }
    resize(clientHeight)
  }
  return { view, resize, relayout, scrollTo, focus, blur }
}

describe("following the part of the page in view", () => {
  const root = document.createElement("div")
  const undos: (() => void)[] = []
  afterEach(() => undos.splice(0).forEach((undo) => undo()))

  it("lays the workspace out in the visible height, and follows it as the keyboard comes and goes", () => {
    const page = fakeWindow(true)
    undos.push(watchVisibleViewport(page.view, root))
    expect(root.style.getPropertyValue("--visible-height")).toBe("744px")
    page.resize(400)
    expect(root.style.getPropertyValue("--visible-height")).toBe("400px")
    expect(root.dataset.visible).toBeUndefined()
    page.resize(300)
    expect(root.dataset.visible).toBe("short")
    page.resize(744)
    expect(root.dataset.visible).toBeUndefined()
  })

  it("knows the keyboard by a layout that shrank, and a turned phone by its new width", () => {
    const page = fakeWindow(true)
    undos.push(watchVisibleViewport(page.view, root))
    page.focus(document.createElement("textarea"))
    page.relayout(744, 350)
    expect(root.dataset.visible).toBeUndefined()
    page.relayout(744, 122)
    expect(root.dataset.visible).toBe("short")
    page.relayout(744, 350)
    expect(root.dataset.visible).toBeUndefined()
  })

  it("knows a keyboard that stayed up as the phone was turned", () => {
    const page = fakeWindow(true)
    undos.push(watchVisibleViewport(page.view, root))
    page.focus(document.createElement("textarea"))
    page.relayout(390, 430)
    page.relayout(744, 122)
    expect(root.dataset.visible).toBe("short")
    page.relayout(744, 350)
    expect(root.dataset.visible).toBeUndefined()
  })

  it("takes a window made short for what it is while no field is in use", async () => {
    const page = fakeWindow(true)
    undos.push(watchVisibleViewport(page.view, root))
    page.relayout(390, 330)
    expect(root.dataset.visible).toBeUndefined()
    page.focus(document.createElement("textarea"))
    expect(root.dataset.visible).toBe("short")
    await page.blur()
    expect(root.dataset.visible).toBeUndefined()
  })

  it("tells what the keyboard covers, for what is fixed to the page's bottom", () => {
    const page = fakeWindow(true)
    undos.push(watchVisibleViewport(page.view, root))
    expect(root.style.getPropertyValue("--visible-below")).toBe("")
    page.resize(300)
    expect(root.style.getPropertyValue("--visible-below")).toBe("444px")
    expect(root.dataset.visible).toBe("short")
    page.resize(744)
    expect(root.style.getPropertyValue("--visible-below")).toBe("")
  })

  context("where the browser moved the view down for the keyboard", () => {
    // A field of the workspace's, as the terminal's, and one in a sheet over it.
    const fields = () => {
      const workspace = document.createElement("div")
      workspace.className = "workspace"
      const terminal = workspace.appendChild(document.createElement("textarea"))
      const sheet = document.createElement("input")
      document.body.append(workspace, sheet)
      undos.push(() => {
        workspace.remove()
        sheet.remove()
      })
      return { terminal, sheet }
    }

    it("brings the workspace's top back into view for a field of its own", () => {
      const page = fakeWindow(true)
      page.focus(fields().terminal)
      undos.push(watchVisibleViewport(page.view, root))
      page.resize(170, 220)
      expect(page.scrollTo).toHaveBeenCalledWith(0, 0)
    })

    it("leaves the view to a sheet's field, and brings the top back once the workspace has the focus", () => {
      const page = fakeWindow(true)
      const { terminal, sheet } = fields()
      page.focus(sheet)
      undos.push(watchVisibleViewport(page.view, root))
      page.resize(170, 220)
      expect(page.scrollTo).not.toHaveBeenCalled()
      page.focus(terminal)
      expect(page.scrollTo).toHaveBeenCalledWith(0, 0)
    })
  })

  it("leaves the page as it found it once undone", () => {
    const page = fakeWindow(true)
    const undo = watchVisibleViewport(page.view, root)
    page.resize(170)
    undo()
    expect(root.style.getPropertyValue("--visible-height")).toBe("")
    expect(root.dataset.visible).toBeUndefined()
    page.resize(100)
    expect(root.style.getPropertyValue("--visible-height")).toBe("")
  })
})

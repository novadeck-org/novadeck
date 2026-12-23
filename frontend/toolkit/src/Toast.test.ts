import { render } from "@novadeck/test-kit/render"
import { act, createElement } from "react"
import { vi } from "vitest"

import { describe, expect, it } from "./test"
import { createToasts, ToastRegion } from "./Toast"
import { clickGraceMs } from "./toast-rules"

// jsdom has no layout, so no `elementFromPoint`, which Zag asks once the stack has settled whether
// the pointer is still on it: here that is what the pointer last moved over.
let under: Element | null = null
for (const move of ["mousemove", "pointermove"])
  document.addEventListener(move, (event) => (under = event.target as Element), true)
document.elementFromPoint = () => under

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

// The clock the click guard reads, which a test moves by hand.
let clock = 1000
const mount = (onMore = () => {}, fake = true, banner = false) => {
  if (fake) vi.spyOn(performance, "now").mockImplementation(() => clock)
  const toasts = createToasts<string>()
  const selected: string[] = []
  const props = {
    toasts,
    label: "Things",
    onSelect: (data: string) => void selected.push(data),
    onMore,
    children: (data: string) => createElement("span", { className: "body" }, data),
    banner,
  }
  const view = render(createElement(ToastRegion<string>, props))
  const doc = view.container.ownerDocument
  const all = (selector: string): HTMLElement[] => [...doc.querySelectorAll<HTMLElement>(selector)]
  const standing = (): string[] =>
    all(".toast:not([data-state=closed]) .body").map((each) => each.textContent ?? "")
  const later = (ms: number) =>
    act(async () => {
      if (fake) {
        clock += ms
        await sleep(30)
      } else await sleep(ms)
    })
  // Waits, a step at a time, until what the stack does on its own clock, Zag's timers and
  // frames, has come to pass, so a slow machine waits longer rather than failing.
  const until = async (done: () => boolean): Promise<void> => {
    const end = Date.now() + 2000
    while (!done() && Date.now() < end)
      // eslint-disable-next-line no-await-in-loop -- Each look comes after the one before.
      await act(async () => sleep(10))
  }
  // The pointer travels onto the stack: Zag hears a move over it.
  const hover = () =>
    act(async () => {
      const move = new MouseEvent("mousemove", { bubbles: true })
      Object.defineProperty(move, "movementX", { value: 8 })
      doc.querySelector(".toasts")!.dispatchEvent(move)
      await sleep(10)
    })
  return { toasts, selected, view, standing, all, later, until, hover, doc }
}

describe("a toast stack", () => {
  it("shows the newest first, and a key's newer toast replaces its older", async () => {
    const { toasts, standing, view } = mount()
    await act(async () => {
      toasts.show("a", "first")
      toasts.show("b", "second")
    })
    expect(standing()).toEqual(["second", "first"])
    await act(async () => toasts.show("a", "first again"))
    expect(standing()).toEqual(["first again", "second"])
    view.unmount()
  })

  it("shows one at a time as a banner, the rest standing hidden and counted", async () => {
    const { toasts, all, view } = mount(undefined, true, true)
    await act(async () => {
      toasts.show("a", "first")
      toasts.show("b", "second")
      toasts.show("c", "third")
    })
    expect(all(".toasts[data-banner]")).toHaveLength(1)
    const shown = all(".toast:not([data-beyond]) .body").map((each) => each.textContent)
    expect(shown).toEqual(["third"])
    expect(all(".toast-more").map((each) => each.textContent)).toEqual(["+2 more"])
    expect(all(".toast-grab")).toHaveLength(3)
    view.unmount()
  })

  it("ignores a click as a toast lands, and answers one after", async () => {
    const { toasts, selected, standing, view, later, until, all } = mount()
    await act(async () => toasts.show("a", "ring"))
    await act(async () => all(".body")[0]!.click())
    expect(selected).toEqual([])
    expect(standing()).toEqual(["ring"])
    await later(clickGraceMs + 1)
    await act(async () => all(".body")[0]!.click())
    expect(selected).toEqual(["ring"])
    await later(300)
    await until(() => standing().length === 0)
    expect(standing()).toEqual([])
    view.unmount()
  })

  it("ignores a click on its close button too, until the guard has passed", async () => {
    const { toasts, standing, view, later, until, all } = mount()
    await act(async () => toasts.show("a", "ring"))
    await act(async () => all(".toast-close")[0]!.click())
    expect(standing()).toEqual(["ring"])
    await later(clickGraceMs + 1)
    await act(async () => all(".toast-close")[0]!.click())
    await later(10)
    await until(() => standing().length === 0)
    expect(standing()).toEqual([])
    view.unmount()
  })

  it("ignores a click on a toast that is leaving, or on its ghost layer", async () => {
    const { toasts, selected, view, later, all } = mount()
    await act(async () => toasts.show("a", "old"))
    await later(clickGraceMs + 1)
    await act(async () => all("[data-ghost=after]")[0]!.click())
    expect(selected).toEqual([])
    await act(async () => toasts.show("a", "new"))
    await later(clickGraceMs + 1)
    const old = all(".toast").find((each) => each.textContent?.includes("old"))
    expect(old?.getAttribute("data-state")).toBe("closed")
    await act(async () => old!.click())
    expect(selected).toEqual([])
    view.unmount()
  })

  it("ignores a click on a toast that has just moved to where the pointer is", async () => {
    const { toasts, selected, view, later, all } = mount()
    await act(async () => {
      toasts.show("a", "back")
      toasts.show("b", "front")
    })
    await later(clickGraceMs + 1)
    // A third lands in front: "front" moves back a place.
    await act(async () => toasts.show("c", "newest"))
    const moved = all(".toast").find((each) => each.textContent?.includes("front"))!
    await act(async () => moved.click())
    expect(selected).toEqual([])
    view.unmount()
  })

  it("takes no focus from a press, and is chosen by a key", async () => {
    const { toasts, selected, view, later, all, doc } = mount(undefined, false)
    const field = doc.createElement("input")
    doc.body.append(field)
    field.focus()
    await act(async () => toasts.show("a", "ring"))
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true })
    all(".toast")[0]!.dispatchEvent(press)
    expect(press.defaultPrevented).toBe(true)
    // Tab into the toast, then Enter on it.
    await act(async () => all(".toast")[0]!.focus())
    await later(clickGraceMs + 1)
    await act(async () => {
      all(".toast")[0]!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      )
    })
    // The person's own answer (the Inbox's sheet) takes focus on; the toast gives none back.
    expect(selected).toEqual(["ring"])
    field.remove()
    view.unmount()
  })

  it("lets a toast that is leaving fade out where it stood", async () => {
    const { toasts, view, later, until, all } = mount()
    await act(async () => {
      toasts.show("a", "back")
      toasts.show("b", "front")
    })
    await later(10)
    await act(async () => toasts.close("b"))
    await later(10)
    const front = () => all(".toast").find((each) => each.textContent?.includes("front"))
    await until(() => front()?.getAttribute("data-state") === "closed")
    const leaving = front()
    expect(leaving?.getAttribute("data-state")).toBe("closed")
    expect(leaving?.getAttribute("data-rank")).toBe("0")
    view.unmount()
  })
})

describe("a stack the pointer holds", () => {
  it("stops holding once its last toast is gone, so the next runs its own time", async () => {
    const { toasts, view, later, until, hover, all } = mount()
    await act(async () => toasts.show("a", "ring"))
    await hover()
    await until(() => all(".toast")[0]!.hasAttribute("data-paused"))
    expect(all(".toast")[0]!.hasAttribute("data-paused")).toBe(true)
    await later(clickGraceMs + 1)
    await act(async () => all(".toast-close")[0]!.click())
    await later(400)
    await act(async () => toasts.show("b", "again"))
    await later(50)
    expect(all(".toast")[0]!.hasAttribute("data-paused")).toBe(false)
    view.unmount()
  })

  it("spreads a toast that lands while it is held", async () => {
    const { toasts, view, later, until, hover, all } = mount()
    const matches = HTMLElement.prototype.matches
    vi.spyOn(HTMLElement.prototype, "matches").mockImplementation(function (
      this: HTMLElement,
      selector: string,
    ) {
      return selector.includes(":hover") || matches.call(this, selector)
    })
    await act(async () => toasts.show("a", "ring"))
    await hover()
    await act(async () => toasts.show("b", "more"))
    await later(50)
    const more = () => all(".toast").find((each) => each.textContent?.includes("more"))
    await until(() => more()?.hasAttribute("data-stack") === true)
    expect(more()!.hasAttribute("data-stack")).toBe(true)
    view.unmount()
  })
})

describe("focus a toast is reached with", () => {
  const key = (name: string) =>
    new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })

  const goesBack = async (how: "escape" | "close"): Promise<void> => {
    const { toasts, view, later, until, all, doc } = mount(undefined, false)
    const field = doc.createElement("input")
    doc.body.append(field)
    field.focus()
    await act(async () => toasts.show("a", "ring"))
    await later(clickGraceMs + 1)
    const toast = all(".toast")[0]!
    await act(async () => toast.focus())
    expect(doc.activeElement).toBe(toast)
    await act(async () => {
      if (how === "escape") toast.dispatchEvent(key("Escape"))
      else toast.querySelector<HTMLElement>(".toast-close")!.click()
    })
    await until(() => doc.activeElement === field)
    expect(doc.activeElement).toBe(field)
    field.remove()
    view.unmount()
  }

  it("goes back to where it was after Escape", () => goesBack("escape"))
  it("goes back to where it was after the close button, pressed by a key", () => goesBack("close"))

  it("is not taken back once the person has gone to another field", async () => {
    const { toasts, view, later, all, doc } = mount(undefined, false)
    const first = doc.createElement("input")
    const second = doc.createElement("input")
    doc.body.append(first, second)
    first.focus()
    await act(async () => toasts.show("a", "ring"))
    await later(clickGraceMs + 1)
    const toast = all(".toast")[0]!
    await act(async () => toast.focus())
    await act(async () => second.focus())
    await act(async () => {
      toast.dispatchEvent(key("Escape"))
    })
    await later(10)
    expect(doc.activeElement).toBe(second)
    first.remove()
    second.remove()
    view.unmount()
  })
})

describe("the pill that counts the rest", () => {
  it("lets the stack pause and spread again once the pill is gone from under the pointer", async () => {
    const { toasts, view, later, until, all, doc, hover } = mount()
    await act(async () => {
      for (const key of ["a", "b", "c", "d", "e"]) toasts.show(key, key)
    })
    await later(clickGraceMs + 1)
    const pill = all('.toast-more[data-pose="rest"]')[0]!
    await act(async () => pill.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })))
    await act(async () => pill.click())
    await later(400)
    await act(async () => toasts.show("f", "fresh"))
    await later(10)
    await hover()
    await until(() => doc.querySelector(".toast[data-stack]") !== null)
    expect(doc.querySelector(".toast[data-stack]")).not.toBeNull()
    view.unmount()
  })

  it("is pressed where the pointer reached it, the stack not spreading under it", async () => {
    let more = 0
    const { toasts, view, later, all, doc } = mount(() => void (more += 1))
    await act(async () => {
      for (const key of ["a", "b", "c", "d", "e"]) toasts.show(key, key)
    })
    await later(clickGraceMs + 1)
    const pill = all('.toast-more[data-pose="rest"]')[0]!
    await act(async () => {
      pill.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }))
      const move = new MouseEvent("mousemove", { bubbles: true })
      Object.defineProperty(move, "movementX", { value: 20 })
      pill.dispatchEvent(move)
      await sleep(10)
    })
    expect(doc.querySelector(".toast[data-stack]")).toBeNull()
    await act(async () => pill.click())
    expect(more).toBe(1)
    view.unmount()
  })
})

describe("focus in the stack", () => {
  it("is still heard by the page's own listeners", async () => {
    const { toasts, view, all, doc } = mount(undefined, false)
    const heard: string[] = []
    const listen = (event: Event): void => {
      if ((event.target as Element).closest(".toast")) heard.push(event.type)
    }
    window.addEventListener("focusin", listen)
    window.addEventListener("focusout", listen)
    await act(async () => toasts.show("a", "ring"))
    await act(async () => all(".toast")[0]!.focus())
    await act(async () => all(".toast")[0]!.blur())
    window.removeEventListener("focusin", listen)
    window.removeEventListener("focusout", listen)
    expect(heard).toEqual(["focusin", "focusout"])
    view.unmount()
    expect(doc.activeElement).toBeTruthy()
  })

  it("lets go of the stack once focus is off it, as a key or code takes it away", async () => {
    const { toasts, view, later, until, all, doc } = mount(undefined, false)
    await act(async () => {
      toasts.show("a", "back")
      toasts.show("b", "front")
    })
    await later(clickGraceMs + 1)
    // Focus came from nowhere, so Escape has nowhere to send it back to.
    await act(async () => all(".toast")[0]!.focus())
    expect(doc.querySelector(".toast[data-stack]")).not.toBeNull()
    await act(async () => {
      all(".toast")[0]!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      )
      ;(doc.activeElement as HTMLElement).blur()
    })
    await later(50)
    await until(() => doc.querySelector(".toast[data-stack]") === null)
    expect(doc.querySelector(".toast[data-stack]")).toBeNull()
    view.unmount()
  })
})

describe("a page hidden and shown again", () => {
  const setHidden = (hidden: boolean): void => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (hidden ? "hidden" : "visible"),
    })
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden })
    document.dispatchEvent(new Event("visibilitychange"))
  }

  it("holds the timers while hidden and leaves the stack at rest", async () => {
    const { toasts, view, doc } = mount(undefined, false)
    await act(async () => {
      toasts.show("a", "a")
      toasts.show("b", "b")
    })
    // The pointer moves somewhere on the page, not over the stack.
    await act(async () => {
      const move = new MouseEvent("mousemove", { bubbles: true })
      Object.defineProperty(move, "movementX", { value: 8 })
      doc.body.dispatchEvent(move)
    })
    try {
      await act(async () => {
        setHidden(true)
        await sleep(30)
      })
      expect(doc.querySelector(".toast[data-paused]")).not.toBeNull()
      expect(doc.querySelector(".toast[data-stack]")).toBeNull()
      await act(async () => {
        setHidden(false)
        await sleep(30)
      })
      expect(doc.querySelector(".toast[data-paused]")).toBeNull()
      expect(doc.querySelector(".toast[data-stack]")).toBeNull()
    } finally {
      delete (document as { hidden?: boolean }).hidden
      delete (document as { visibilityState?: string }).visibilityState
      view.unmount()
    }
  })
})

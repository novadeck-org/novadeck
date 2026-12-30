import { afterEach, onTestFinished } from "vitest"
import { page, userEvent } from "vitest/browser"

import { watchBarDrag } from "../support/bar-drag"
import { settled } from "../support/canvas"
import {
  cancelPointerOver,
  chooseFromIconMenu,
  chooseFromIconSubmenu,
  companionPane,
  dragCardToBar,
  dragIconToBar,
  dragIconToFreeSpace,
  iconMenu,
  openShowcase,
  taskbar,
  taskbarIcon,
  taskbarIcons,
  windowMenu,
} from "../support/companions"
import { expectStaysTrue, gridView } from "../support/layouts"
import {
  chooseView,
  expectStaysAbsent,
  isMac,
  nextFrames,
  openWorkspace,
  terminal,
  terminalTab,
} from "../support/workspace"
import { context, describe, expect, it } from "../test"

/** The plan's title in its pane's row, the one item alone there. */
const planTitle = (pane: ReturnType<typeof companionPane>) =>
  pane.getByRole("heading", { level: 2, name: "A home for Studio" })

describe("A terminal's taskbar", () => {
  it("shows its agent's plan, what it showed, and its messages, stacked by kind", async () => {
    await openShowcase()
    await expect.element(taskbarIcon("Build Studio", "Plan: A home for Studio")).toBeVisible()
    expect(taskbarIcons("Build Studio")).toEqual([
      "Plan: A home for Studio, new",
      "2 images",
      "2 files",
      "Messages",
    ])
  })

  // dnd-kit's Accessibility plugin writes its own `aria-pressed` (whether the icon is being
  // dragged) onto each icon, its sortable handle: the app's (whether the pane shows it) wins.
  it("marks the icon of what the pane shows as pressed", async () => {
    await openShowcase()
    await expect
      .element(companionPane("Build Studio").getByRole("tab", { name: "projects.json" }))
      .toBeVisible()
    await expect
      .element(taskbarIcon("Build Studio", "2 files"), { timeout: 1000 })
      .toHaveAttribute("aria-pressed", "true")
  })

  it("takes something new as seen once the person has peeked at it", async () => {
    await openShowcase()
    const icon = taskbarIcon("Build Studio", "Plan: A home for Studio")
    await expect.element(icon).toHaveAttribute("data-state", "new")

    await userEvent.hover(icon)
    // The peek's card for it, still marked new while it shows.
    await expect.element(page.getByRole("button", { name: "A home for Studio, new" })).toBeVisible()
    await userEvent.unhover(icon)

    await expect.element(icon).toHaveAttribute("data-state", "seen")
    await expect
      .element(companionPane("Build Studio").getByRole("tab", { name: "projects.json" }))
      .toBeVisible()
  })

  it("minimizes its pane back to the taskbar, for what was shown and for messages", async () => {
    await openShowcase()
    const pane = companionPane("Build Studio")
    const file = pane.getByRole("tab", { name: "projects.json" })
    await expect.element(file).toBeVisible()

    await pane.getByRole("button", { name: "Minimize to the taskbar" }).click()

    await expect.element(pane).not.toBeInTheDocument()
    await taskbarIcon("Build Studio", "2 files").click()
    await expect.element(file).toBeVisible()

    await taskbarIcon("Build Studio", "Messages").click()
    await expect
      .element(pane.getByRole("button", { name: "Pause all agents' messages" }))
      .toBeVisible()
    await expect
      .element(taskbarIcon("Build Studio", "2 files"))
      .toHaveAttribute("data-state", "behind")
    // Minimizing the messages uncovers the file open behind them, and then the pane goes.
    await pane.getByRole("button", { name: "Minimize to the taskbar" }).click()
    await expect.element(file).toBeVisible()
    await pane.getByRole("button", { name: "Minimize to the taskbar" }).click()
    await expect.element(pane).not.toBeInTheDocument()
  })

  context("when an item is closed from its menu", () => {
    it("no longer shows the item", async () => {
      await openShowcase()
      await chooseFromIconMenu("Refactor auth", "Plan: refactor-auth.md", "Close")
      await expect
        .element(taskbarIcon("Refactor auth", "Plan: refactor-auth.md"))
        .not.toBeInTheDocument()
      await expect.element(taskbarIcon("Refactor auth", "Messages")).toBeVisible()
    })
  })

  it("shows a stack's things as tabs, and what else is open as labelled sheets behind", async () => {
    await openShowcase()
    const pane = companionPane("Build Studio")
    await expect.element(pane.getByRole("tab", { name: "projects.json" })).toBeVisible()
    await expect
      .element(pane.getByRole("tab", { name: "projects.json", selected: true }))
      .toBeVisible()

    await taskbarIcon("Build Studio", "2 images").click()
    const tabs = pane.getByRole("tablist", { name: "Open in the pane" })
    await expect.element(tabs).toBeVisible()
    const other = tabs.getByRole("tab", { selected: false })
    const name = other.element().textContent!
    await other.click()
    await expect.element(pane.getByText(name, { exact: true }).first()).toBeVisible()
    await expect.element(tabs.getByRole("tab", { name, selected: true })).toBeVisible()

    // The files wait behind, named by the one in front, and come forward with it.
    const files = page.getByRole("button", {
      name: "Bring forward 2 files, projects.json in front",
    })
    await files.click()
    await expect.element(pane.getByRole("tab", { name: "projects.json" })).toBeVisible()
  })

  it.each(["focus", "grid", "canvas"] as const)(
    "keeps stacked panes compact on hover and keyboard focus in %s",
    async (view) => {
      await openShowcase(view)
      if (view === "focus") await terminalTab("Build Studio").click()
      await taskbarIcon("Build Studio", "2 images").click()
      await taskbarIcon("Build Studio", "Plan: A home for Studio").click()
      const sheets = terminal("Build Studio")
        .element()
        .querySelectorAll<HTMLElement>(".pane-stack-sheet")
      expect(sheets).toHaveLength(2)
      const stack = sheets[0]!.parentElement!
      const bounds = () =>
        [stack, ...sheets].map((element) => {
          const { top, height } = element.getBoundingClientRect()
          return { top, height }
        })
      const before = await settled(bounds)
      expect(stack.offsetHeight).toBe(22)
      const check = async (sheet: HTMLElement) => {
        await userEvent.hover(page.elementLocator(sheet))
        await nextFrames(2)
        expect(bounds()).toEqual(before)
        expect(getComputedStyle(sheet.querySelector("b")!).opacity).toBe("0")
        sheet.focus()
        await nextFrames(2)
        expect(bounds()).toEqual(before)
      }
      await check(sheets[0]!)
      await check(sheets[1]!)
      await userEvent.keyboard("{Enter}")
      await expect.element(companionPane("Build Studio").getByRole("tablist")).toBeVisible()
    },
  )

  it("closes all of a pane's tabs, revealing the next pane or uncovering the terminal", async () => {
    await openShowcase()
    const pane = companionPane("Build Studio")
    await expect.element(pane.getByRole("tab", { name: "projects.json" })).toBeVisible()
    await taskbarIcon("Build Studio", "2 images").click()
    await expect.element(pane.getByRole("tablist")).toBeVisible()
    await pane.getByRole("button", { name: "Close all tabs", exact: true }).click()
    await expect.element(taskbarIcon("Build Studio", "2 images")).not.toBeInTheDocument()
    await expect.element(pane.getByRole("tab", { name: "projects.json" })).toBeVisible()
    expect(pane.getByRole("tab").elements()).toHaveLength(2)

    await pane.getByRole("button", { name: "Close all tabs", exact: true }).click()
    await expect.element(pane).not.toBeInTheDocument()
    expect(taskbarIcons("Build Studio")).toEqual(["Plan: A home for Studio, new", "Messages"])
  })

  it("closes what its pane shows, off the taskbar, and the pane with it", async () => {
    await openShowcase()
    const pane = companionPane("Build Studio")
    await expect.element(pane.getByRole("tab", { name: "projects.json" })).toBeVisible()

    // Its tab's close, Delete on the tab: the other file shows, alone now, so as a title
    // without tabs, and closing that one from its row takes the pane.
    await pane.getByRole("tab", { name: "projects.json" }).click()
    await userEvent.keyboard("{Delete}")
    await expect
      .element(pane.getByRole("heading", { level: 2, name: "brand-voice.md" }))
      .toBeVisible()
    expect(pane.getByRole("tab").query()).toBeNull()
    await pane.getByRole("button", { name: "Close brand-voice.md", exact: true }).click()

    await expect.element(pane).not.toBeInTheDocument()
    await expect
      .poll(() => taskbarIcons("Build Studio"))
      .toEqual(["Plan: A home for Studio, new", "2 images", "Messages"])
    // Focus goes back to the taskbar, not out of the page with the pane.
    expect(taskbar("Build Studio").element().contains(document.activeElement)).toBe(true)

    await taskbarIcon("Build Studio", "Messages").click()
    await pane.getByRole("button", { name: "Close Messages", exact: true }).click()
    await expect.element(pane).not.toBeInTheDocument()
    await expect.element(taskbarIcon("Build Studio", "Messages")).not.toBeInTheDocument()
  })
})

// Whether a terminal's pane covers its terminal, as the window's width decides (pane.css).
const covers = (name: string): boolean =>
  getComputedStyle(companionPane(name).element().closest(".pane-split")!)
    .getPropertyValue("--_pane-cover")
    .trim() === "1"

describe("The pane in Canvas", () => {
  it("opens inside its terminal's window and covers the terminal, as in a narrow Grid window", async () => {
    await openShowcase("canvas")
    await taskbarIcon("Build Studio", "Plan: A home for Studio").click()
    const pane = companionPane("Build Studio")
    await expect.element(pane).toBeVisible()
    expect(terminal("Build Studio").element().contains(pane.element())).toBe(true)
    expect(covers("Build Studio")).toBe(true)
    // What's drawn at the middle of the window is the pane, not the terminal beneath.
    await expect
      .poll(() => {
        const box = terminal("Build Studio").element().getBoundingClientRect()
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
        return pane.element().contains(hit)
      })
      .toBe(true)
  })

  it("goes on Enter in the terminal, which the key does not reach", async () => {
    await openShowcase("canvas")
    await taskbarIcon("Build Studio", "Plan: A home for Studio").click()
    const pane = companionPane("Build Studio")
    await expect.element(pane).toBeVisible()
    const input = terminal("Build Studio")
      .element()
      .querySelector<HTMLElement>("[data-terminal-input]")!
    input.focus({ preventScroll: true })
    const reached: string[] = []
    input.addEventListener("keydown", (event) => reached.push(event.key))
    await userEvent.keyboard("{Enter}")
    await expect.poll(() => pane.query()).toBeNull()
    expect(reached).toEqual([])
  })

  it("lets the wheel zoom the canvas over an unselected window with its pane open, and the pane is live once selected", async () => {
    await openShowcase("canvas")
    await taskbarIcon("Build Studio", "Plan: A home for Studio").click()
    const pane = companionPane("Build Studio")
    await expect.element(pane).toBeVisible()
    const reader = pane.element().closest<HTMLElement>(".pane-split-reader")!
    const node = terminal("Build Studio").element().closest(".canvas-node")!
    expect(node.classList.contains("selected")).toBe(true)
    expect(getComputedStyle(reader).pointerEvents).not.toBe("none")
    await taskbarIcon("Refactor auth", "Messages").click()
    await expect.poll(() => node.classList.contains("selected")).toBe(false)
    expect(getComputedStyle(reader).pointerEvents).toBe("none")
  })

  context("with its window selected", () => {
    const width = (): number => terminal("Build Studio").element().getBoundingClientRect().width
    const ctrlWheel = async (over: Element, deltaY: number): Promise<void> => {
      await userEvent.keyboard("{Control>}")
      await userEvent.wheel(over, { delta: { y: deltaY } })
      await userEvent.keyboard("{/Control}")
    }

    it("keeps the wheel over the pane, and lets Ctrl+wheel zoom the canvas", async () => {
      await openShowcase("canvas")
      await taskbarIcon("Build Studio", "Plan: A home for Studio").click()
      const pane = companionPane("Build Studio")
      await expect.element(pane).toBeVisible()
      const before = await settled(width)
      // What the page's own handlers see of it, as the pane's row and its waking do.
      const reached: WheelEvent[] = []
      const reach = (event: WheelEvent): number => reached.push(event)
      window.addEventListener("wheel", reach)
      onTestFinished(() => window.removeEventListener("wheel", reach))

      await userEvent.wheel(pane, { delta: { y: -300 } })
      expect(await settled(width)).toBe(before)
      expect(reached).toHaveLength(1)

      await ctrlWheel(pane.element(), -100)
      await expect.poll(width).toBeGreaterThan(before + 20)
    })

    it("leaves Ctrl+wheel to an image, which zooms itself, not the canvas", async () => {
      await openShowcase("canvas")
      await taskbarIcon("Build Studio", "2 images").click()
      const image = companionPane("Build Studio").getByRole("img")
      await expect.element(image).toBeVisible()
      await expect.poll(() => image.element().closest("[data-sized]")).not.toBeNull()
      const fitted = image.element().getBoundingClientRect().width
      const before = await settled(width)
      // The image keeps its zoom for the next time it shows, in a later test too: fitted again,
      // whatever this one comes to.
      onTestFinished(async () => {
        const zoom = companionPane("Build Studio").getByRole("button", {
          name: /^Zoomed to .+ Back to fit$/,
        })
        if (!zoom.query()) return
        await zoom.click()
        await expect.poll(() => zoom.query()).toBeNull()
      })

      await ctrlWheel(image.element().closest(".image-viewer")!, -100)

      await expect.poll(() => image.element().getBoundingClientRect().width).toBeGreaterThan(fitted)
      expect(await settled(width)).toBe(before)
    })
  })
})

describe("The pane in Grid", () => {
  afterEach(() => page.viewport(1440, 900))

  it("covers its terminal in a window of 864px or less, and shares the window above that", async () => {
    await openShowcase("grid")
    await taskbarIcon("Build Studio", "Plan: A home for Studio").click()
    await expect.element(companionPane("Build Studio")).toBeVisible()
    expect(terminal("Build Studio").element().clientWidth).toBeLessThanOrEqual(864)
    expect(covers("Build Studio")).toBe(true)
    // One column, wider than a Canvas window.
    await page.viewport(1260, 900)
    await expect.poll(() => terminal("Build Studio").element().clientWidth).toBeGreaterThan(864)
    expect(covers("Build Studio")).toBe(false)
  })
})

describe("The pane in Focus", () => {
  afterEach(() => page.viewport(1440, 900))

  it("splits the window above 640px, where Grid and Canvas would cover it", async () => {
    await page.viewport(1000, 900)
    await openShowcase("focus")
    await taskbarIcon("Build Studio", "Plan: A home for Studio").click()
    await expect.element(companionPane("Build Studio")).toBeVisible()
    const width = terminal("Build Studio").element().clientWidth
    expect(width).toBeGreaterThan(640)
    expect(width).toBeLessThanOrEqual(864)
    expect(covers("Build Studio")).toBe(false)
  })
})

describe("Escape in the pane", () => {
  for (const view of ["grid", "canvas"] as const)
    it(`hides it and puts focus back on the taskbar, in ${view === "grid" ? "Grid" : "Canvas"}`, async () => {
      await openShowcase(view)
      if (view === "grid") await taskbarIcon("Build Studio", "Plan: A home for Studio").click()
      const pane = companionPane("Build Studio")
      await expect.element(pane).toBeVisible()
      // An open tooltip takes the first Escape to close itself: none is, with the pointer
      // on the pane's page.
      await userEvent.hover(pane)
      await expect.poll(() => document.querySelector('[role="tooltip"]')).toBeNull()
      pane.getByRole("button", { name: "Undock to its own window" }).element().focus()
      await userEvent.keyboard("{Escape}")
      await expect.poll(() => pane.query()).toBeNull()
      await expect
        .poll(() => taskbar("Build Studio").element().contains(document.activeElement))
        .toBe(true)
    })
})

describe("An image", () => {
  // Where the image is drawn in its viewer.
  const placeOf = (image: Element) => {
    const viewer = image.closest(".image-viewer")!.getBoundingClientRect()
    const box = image.getBoundingClientRect()
    return { x: box.left - viewer.left, y: box.top - viewer.top, width: box.width }
  }

  // The viewer takes the pointer: Grid's layout leaves its images none.
  const viewerOf = (pane: ReturnType<typeof companionPane>) =>
    pane.getByRole("region", { name: pane.getByRole("img").element().getAttribute("alt")! })

  it("zooms and moves under its row, which stays in view", async () => {
    await openShowcase()
    await taskbarIcon("Build Studio", "2 images").click()
    const pane = companionPane("Build Studio")
    const image = pane.getByRole("img")
    await expect.element(image).toBeVisible()
    await expect.poll(() => image.element().closest("[data-sized]")).not.toBeNull()
    // Fitted, it has no zoom to show.
    expect(pane.getByRole("button", { name: /^Zoomed to/ }).query()).toBeNull()

    await viewerOf(pane).dblClick()
    const zoom = pane.getByRole("button", { name: "Zoomed to 100%. Back to fit" })
    await expect.element(zoom).toBeVisible()
    await expect.poll(() => placeOf(image.element()).width).toBe(1600)

    const before = placeOf(image.element())
    const viewer = image.element().closest(".image-viewer")!
    viewer.dispatchEvent(new WheelEvent("wheel", { deltaX: 120, bubbles: true, cancelable: true }))
    await expect.poll(() => placeOf(image.element()).x).toBeLessThan(before.x)

    const area = viewer.parentElement!
    expect(area.scrollHeight).toBe(area.clientHeight)
    // The row, with the tabs of the two images, one of which names it.
    await expect
      .element(pane.getByText(image.element().getAttribute("alt")!, { exact: true }).first())
      .toBeInViewport()

    await zoom.click()
    await expect.poll(() => zoom.query()).toBeNull()
    expect(placeOf(image.element()).width).toBeLessThan(1600)
  })

  it("opens as it was left, zoomed and moved, after the pane showed something else", async () => {
    await openShowcase()
    await taskbarIcon("Build Studio", "2 images").click()
    const pane = companionPane("Build Studio")
    const image = pane.getByRole("img")
    await expect.element(image).toBeVisible()
    await expect.poll(() => image.element().closest("[data-sized]")).not.toBeNull()
    await viewerOf(pane).dblClick()
    await expect.poll(() => placeOf(image.element()).width).toBe(1600)
    const viewer = image.element().closest(".image-viewer")!
    viewer.dispatchEvent(new WheelEvent("wheel", { deltaX: 40, bubbles: true, cancelable: true }))
    const first = image.element()
    await expect.poll(() => placeOf(first).x).toBeLessThan(0)
    const left = placeOf(first)

    await taskbarIcon("Build Studio", "2 files").click()
    await expect
      .element(pane.getByRole("tree", { name: "src/content/projects.json" }))
      .toBeVisible()
    await taskbarIcon("Build Studio", "2 images").click()

    await expect
      .element(pane.getByRole("button", { name: "Zoomed to 100%. Back to fit" }))
      .toBeVisible()
    const again = pane.getByRole("img").element()
    expect(again).not.toBe(first)
    await expect.poll(() => placeOf(again)).toEqual(left)
  })
})

// projects.json, a data file, shows as a tree: its rows scroll as a listing's lines do.
describe("A file", () => {
  it("scrolls its lines under its row, which stays in view", async () => {
    // The showcase opens with Build Studio showing this file.
    await openShowcase()
    const pane = companionPane("Build Studio")
    const region = pane.getByRole("tree", { name: "src/content/projects.json" })
    await expect.element(region).toBeVisible()
    const lines = region.element()
    await expect.poll(() => lines.scrollHeight).toBeGreaterThan(lines.clientHeight)

    lines.scrollTop = lines.scrollHeight

    await expect.poll(() => lines.scrollTop).toBeGreaterThan(0)
    await expect.element(pane.getByRole("tab", { name: "projects.json" })).toBeInViewport()
  })

  it("opens where it was left, after the pane showed something else", async () => {
    // The showcase opens with Build Studio showing this file.
    await openShowcase()
    const pane = companionPane("Build Studio")
    const region = () => pane.getByRole("tree", { name: "src/content/projects.json" })
    await expect.element(region()).toBeVisible()
    const lines = region().element()
    await expect.poll(() => lines.scrollHeight).toBeGreaterThan(lines.clientHeight + 40)
    lines.scrollTop = 40
    await expect.poll(() => lines.scrollTop).toBe(40)

    await taskbarIcon("Build Studio", "2 images").click()
    await expect.element(pane.getByRole("img")).toBeVisible()
    await taskbarIcon("Build Studio", "2 files").click()

    await expect.element(region()).toBeVisible()
    expect(region().element()).not.toBe(lines)
    expect(region().element().scrollTop).toBe(40)
  })
})

describe("A pane's row", () => {
  it("keeps the undock button in one place, beside a file, an image or a plan", async () => {
    // The showcase opens with Build Studio showing a file.
    await openShowcase()
    const pane = companionPane("Build Studio")
    const undock = pane.getByRole("button", { name: "Undock to its own window" })
    // Within its row, once the pane has its width.
    const offset = (): number => {
      const button = undock.element()
      const row = button.closest(".pane-row")!
      return button.getBoundingClientRect().top - row.getBoundingClientRect().top
    }
    await expect
      .element(pane.getByRole("tree", { name: "src/content/projects.json" }))
      .toBeVisible()
    const besideFile = await settled(offset)

    await taskbarIcon("Build Studio", "2 images").click()
    await expect.element(pane.getByRole("img")).toBeVisible()
    expect(await settled(offset)).toBe(besideFile)

    // A plan has the same row across the pane, its outline and document under it.
    await taskbarIcon("Build Studio", "Plan: A home for Studio").click()
    await expect.element(planTitle(pane)).toBeVisible()
    expect(await settled(offset)).toBe(besideFile)
  })

  it("keeps its buttons at the row's end while the tabs scroll under them", async () => {
    await openShowcase()
    const pane = companionPane("Build Studio")
    const tab = pane.getByRole("tab", { name: "projects.json" })
    await expect.element(tab).toBeVisible()
    const row = tab.element().closest<HTMLElement>(".pane-row")!
    // Narrower than the tabs and the buttons together.
    row.style.width = "180px"
    const box = (element: Element): DOMRect => element.getBoundingClientRect()
    const minimize = pane.getByRole("button", { name: "Minimize to the taskbar" }).element()
    const tabs = row.querySelector(".pane-tabs")!
    expect(box(minimize).right).toBeLessThanOrEqual(box(row).right)
    expect(box(minimize).top).toBeGreaterThanOrEqual(box(row).top)
    expect(box(minimize).bottom).toBeLessThanOrEqual(box(row).bottom)
    // The tabs give way to them: they scroll, and run under nothing.
    expect(box(tabs).right).toBeLessThanOrEqual(box(minimize).left)
    expect(tabs.scrollWidth).toBeGreaterThan(tabs.clientWidth)
  })

  it("holds the messages' pause as an icon among its buttons, however narrow", async () => {
    await openShowcase()
    await taskbarIcon("Build Studio", "Messages").click()
    const pane = companionPane("Build Studio")
    const pause = pane.getByRole("button", { name: "Pause all agents' messages" })
    await expect.element(pause).toBeVisible()
    const row = pause.element().closest<HTMLElement>(".pane-row")!
    row.style.width = "300px"
    const box = (element: Element): DOMRect => element.getBoundingClientRect()
    const minimize = pane.getByRole("button", { name: "Minimize to the taskbar" }).element()
    expect(box(pause.element()).right).toBeLessThanOrEqual(box(minimize).left)
    expect(Math.abs(box(pause.element()).top - box(minimize).top)).toBeLessThan(4)
  })
})

describe("A plan", () => {
  it("scrolls under its row, which stays in view", async () => {
    await openShowcase()
    await taskbarIcon("Build Studio", "Plan: A home for Studio").click()
    const pane = companionPane("Build Studio")
    const path = planTitle(pane)
    await expect.element(path).toBeVisible()
    const scroll = path.element().closest(".pane-reader")!.querySelector(".pane-document-scroll")!
    await expect.poll(() => scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight)

    scroll.scrollTop = scroll.scrollHeight

    await expect.poll(() => scroll.scrollTop).toBeGreaterThan(0)
    await expect.element(path).toBeInViewport()
  })
})

describe("A plan whose edits can't be saved", () => {
  // Opens Build Studio's plan with the debug panel's fault in place, and types into it.
  const typeInto = async (fault: string): Promise<void> => {
    await openWorkspace(`/projects/studio/sessions/initial/grid?demo=showcase&planFault=${fault}`)
    await taskbarIcon("Build Studio", "Plan: A home for Studio").click()
    const content = (): HTMLElement | null =>
      companionPane("Build Studio").element().querySelector<HTMLElement>(".cm-content")
    await expect.poll(content).not.toBeNull()
    content()!.focus()
    await userEvent.keyboard("Draft ")
    await expect.poll(() => content()!.textContent).toContain("Draft ")
  }

  it("says why, keeps the edits, and offers to copy them or try again", async () => {
    await typeInto("folder")
    const pane = companionPane("Build Studio")
    await expect
      .element(
        pane.getByText(
          "Novadeck can't write to this plan's folder, so your edits can't be saved. Your edits are kept here until you close this plan.",
        ),
      )
      .toBeVisible()
    await expect.element(pane.getByRole("button", { name: "Copy my edits" })).toBeVisible()
    const notice = (): Element | null => pane.element().querySelector(".pane-notice")
    const before = notice()
    await pane.getByRole("button", { name: "Try saving again" }).click()
    // A new save was tried, which the folder refused again: the notice went and came back.
    await expect.poll(() => notice() !== null && notice() !== before).toBe(true)
    await expect.element(pane.getByText(/Novadeck can't write to this plan's folder/)).toBeVisible()
    expect(pane.element().querySelector(".cm-content")!.textContent).toContain("Draft ")
  })

  it("asks before closing the plan once it was placed elsewhere, copying the edits first", async () => {
    await typeInto("folder")
    await dragIconToBar("Build Studio", "Plan: A home for Studio", "Refactor auth")
    // Beside Refactor auth's own plan, which only hides; the placed one would be lost.
    await chooseFromIconMenu("Refactor auth", "2 plans", "Close 2 plans")
    const dialog = page.getByRole("alertdialog")
    await expect.element(dialog.getByText(/Closing this plan loses them/)).toBeVisible()
    await dialog.getByRole("button", { name: "Cancel" }).click()
    await expect.element(dialog).not.toBeInTheDocument()
    const placed = taskbarIcon("Refactor auth", "Plan: A home for Studio")
    await expect.element(placed).toBeVisible()

    await chooseFromIconMenu("Refactor auth", "Plan: A home for Studio", "Close")
    await page.getByRole("button", { name: "Copy my edits and close" }).click()
    await expect.element(placed).not.toBeInTheDocument()
  })

  it("keeps saying a plan in its agent's messages is read-only", async () => {
    await openWorkspace("/projects/studio/sessions/initial/grid?demo=showcase&planFault=transcript")
    await taskbarIcon("Build Studio", "Plan: A home for Studio").click()
    await expect
      .element(companionPane("Build Studio").getByText(/^Read-only: this plan lives in Codex/))
      .toBeVisible()
  })

  it("only says a save is being tried again while a failure may pass", async () => {
    await typeInto("failing")
    const pane = companionPane("Build Studio")
    await expect.element(pane.getByText("Not saved yet. Trying again.")).toBeVisible()
  })
})

describe("Switching terminals in Focus", () => {
  it("finds a plan's pane as it was left, without building it again", async () => {
    await openShowcase("focus")
    await terminalTab("Build Studio").click()
    await taskbarIcon("Build Studio", "Plan: A home for Studio").click()
    const path = planTitle(companionPane("Build Studio"))
    await expect.element(path).toBeVisible()
    const scroll = path.element().closest(".pane-reader")!.querySelector(".pane-document-scroll")!
    await expect.poll(() => scroll.querySelector(".cm-editor")).not.toBeNull()
    const editor = scroll.querySelector(".cm-editor")
    await expect.poll(() => scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight + 100)
    // Reader input takes over from any saved-anchor restoration still measuring layout.
    scroll.dispatchEvent(new WheelEvent("wheel"))
    scroll.scrollTop = 100
    await expect.poll(() => scroll.scrollTop).toBe(100)

    await terminalTab("Refactor auth").click()
    // Past its fade out, parked.
    await expect.poll(() => scroll.closest("[data-parked]")).not.toBeNull()
    await terminalTab("Build Studio").click()

    await expect.element(path).toBeVisible()
    expect(scroll.isConnected).toBe(true)
    expect(scroll.querySelector(".cm-editor")).toBe(editor)
    expect(scroll.scrollTop).toBe(100)
  })
})

const starving = new Set<ReturnType<typeof setInterval>>()
/**
 * Keeps the page's main thread busy for `milliseconds`, in stretches longer than a frame, as a
 * loaded CI machine does: seen to end a restored scroll too early (Windows and Linux CI).
 */
const starve = (milliseconds: number): void => {
  const timer = setInterval(() => {
    const end = performance.now() + 220
    while (performance.now() < end) {
      // Busy.
    }
  }, 260)
  starving.add(timer)
  setTimeout(() => {
    clearInterval(timer)
    starving.delete(timer)
  }, milliseconds)
}
/** Ends any stalls still running, so none reaches the next test. */
const calm = (): void => {
  for (const timer of starving) clearInterval(timer)
  starving.clear()
}

describe("Switching views", () => {
  afterEach(calm)

  it("keeps a restored plan at its saved line when its layout changes later", async () => {
    await openShowcase("grid")
    await taskbarIcon("Build Studio", "Plan: A home for Studio").click()
    const plan = (): HTMLElement =>
      companionPane("Build Studio").element().querySelector<HTMLElement>(".pane-document-scroll")!
    await expect.poll(() => plan()?.querySelector(".cm-content")).not.toBeNull()
    plan().dispatchEvent(new WheelEvent("wheel"))
    plan().scrollTop = 200
    await expect.poll(() => plan().scrollTop).toBe(200)
    const place = (): { line: string; top: number } => {
      const { top } = plan().getBoundingClientRect()
      const line = [...plan().querySelectorAll(".cm-line")].find(
        (each) => each.getBoundingClientRect().bottom > top + 1 && each.textContent?.trim(),
      )!
      return { line: line.textContent ?? "", top: line.getBoundingClientRect().top - top }
    }
    const saved = place()
    await chooseView("Focus")
    await terminalTab("Build Studio").click()
    await expect.poll(() => place().line).toBe(saved.line)
    // A layout change beyond the old finite restoration window, in the real editor.
    await new Promise((resolve) => setTimeout(resolve, 600))
    plan().querySelector<HTMLElement>(".cm-content")!.style.paddingTop = "150px"
    await expect.poll(() => place().line).toBe(saved.line)
    await expect.poll(() => Math.abs(place().top - saved.top)).toBeLessThan(1)

    // Once the reader takes over, a later layout change must not restore the old place.
    plan().style.overflowAnchor = "none"
    plan().dispatchEvent(new WheelEvent("wheel"))
    plan().scrollTop += 100
    const chosen = plan().scrollTop
    plan().querySelector<HTMLElement>(".cm-content")!.style.paddingTop = "250px"
    // Past the half second a restore may take.
    await expectStaysTrue(() => plan().scrollTop === chosen, "the reader's place", { ms: 600 })
  })

  it("opens a plan that wasn't scrolled at its very top again", async () => {
    await openShowcase("grid")
    await taskbarIcon("Refactor auth", "Plan: refactor-auth.md").click()
    const plan = (): HTMLElement | null | undefined =>
      companionPane("Refactor auth").element().querySelector<HTMLElement>(".pane-document-scroll")
    await expect.poll(() => plan()?.querySelector(".cm-content")).toBeTruthy()

    await chooseView("Focus")
    await chooseView("Grid")

    await expect.poll(() => plan()?.querySelector(".cm-content")).toBeTruthy()
    // Past the half second a restore may take.
    await expectStaysTrue(() => plan()!.scrollTop === 0, "the plan at its top", { ms: 600 })
  })

  for (const busy of [true, false])
    it(`opens a plan's editor as it was left: scrolled, and with what can be undone${busy ? ", though the page is busy" : ""}`, async () => {
      await openShowcase("grid")
      await taskbarIcon("Build Studio", "Plan: A home for Studio").click()
      const plan = (): HTMLElement =>
        companionPane("Build Studio").element().querySelector<HTMLElement>(".pane-document-scroll")!
      const content = (): HTMLElement => plan().querySelector<HTMLElement>(".cm-content")!
      await expect.poll(() => plan()?.querySelector(".cm-content")).not.toBeNull()
      content().focus()
      await userEvent.keyboard("Draft ")
      await expect.poll(() => content().textContent).toContain("Draft ")
      // Typing scrolls the caret into view, in the editor's next measure, back to the top
      // where a restored pane was elsewhere: a scroll set before it is undone by it.
      await nextFrames(2)
      await expect.poll(() => plan().scrollHeight).toBeGreaterThan(plan().clientHeight + 200)
      plan().scrollTop = 200
      await expect.poll(() => plan().scrollTop).toBe(200)

      // The first line with words showing at the pane's top, and how far down it the top
      // is, as a share of the line, which holds however wide or zoomed the pane is.
      const place = (): { readonly line: string; readonly into: number } | undefined => {
        const { top } = plan().getBoundingClientRect()
        const line = [...plan().querySelectorAll(".cm-line")].find(
          (each) => each.getBoundingClientRect().bottom > top + 1 && each.textContent?.trim(),
        )
        if (!line) return undefined
        const box = line.getBoundingClientRect()
        return { line: line.textContent ?? "", into: (top - box.top) / box.height }
      }
      const reading = place()!
      expect(reading.line).toBeTruthy()
      const backAt = async (): Promise<void> => {
        await expect.poll(() => place()?.line).toBe(reading.line)
        await expect.poll(() => Math.abs(place()!.into - reading.into)).toBeLessThan(0.1)
      }

      await chooseView("Focus")
      await terminalTab("Build Studio").click()
      await backAt()
      // Canvas shows the pane zoomed, as it fits the board. A busy page draws few frames in
      // which the editor measures and the pane zooms: the place is kept all the same.
      if (busy) starve(1500)
      await chooseView("Canvas")
      await backAt()
      await chooseView("Grid")

      await expect
        .poll(() => companionPane("Build Studio").element().querySelector(".cm-content"))
        .not.toBeNull()
      await expect.poll(() => Math.abs(plan().scrollTop - 200)).toBeLessThan(24)
      content().focus()
      await userEvent.keyboard(isMac() ? "{Meta>}z{/Meta}" : "{Control>}z{/Control}")
      await expect.poll(() => content().textContent).not.toContain("Draft ")

      // The undo reached the plan, not only the editor.
      await chooseView("Focus")
      await chooseView("Grid")
      await expect
        .poll(() => companionPane("Build Studio").element().querySelector(".cm-content"))
        .not.toBeNull()
      expect(content().textContent).not.toContain("Draft ")
    })
})

/** The states of what a tab shows of its terminal's bar, in order. */
const tabKinds = (name: string): string[] =>
  [...terminalTab(name).element().querySelectorAll(".terminal-tab-kind")].map(
    (kind) => kind.getAttribute("data-state") ?? "",
  )

/** The opacity of a part of a terminal's tab, its actions or what its bar holds. */
const tabPartOpacity = (name: string, selector: string): number =>
  Number(
    getComputedStyle(terminalTab(name).element().closest(".terminal-tab")!.querySelector(selector)!)
      .opacity,
  )

describe("A terminal's tab", () => {
  it("shows what its bar holds, in the bar's order, marking what's new", async () => {
    await openShowcase()
    await expect.element(taskbarIcon("Build Studio", "Plan: A home for Studio")).toBeVisible()
    // The plan is new; the images, files and messages have been seen.
    await expect.poll(() => tabKinds("Build Studio")).toEqual(["new", "seen", "seen", "seen"])
    expect(tabKinds("Refactor auth").length).toBeGreaterThan(0)
  })

  it("shows what its bar holds on the name's line, above the actions", async () => {
    await openShowcase()
    const tab = terminalTab("Refactor auth").element().closest(".terminal-tab")!
    const kinds = tab.querySelector(".terminal-tab-kinds")!.getBoundingClientRect()
    const actions = tab.querySelector(".sidebar-item-actions")!.getBoundingClientRect()
    expect(kinds.bottom).toBeLessThanOrEqual(actions.top)
    expect(tabPartOpacity("Refactor auth", ".sidebar-item-actions")).toBe(1)
  })
})

describe("A stack's menu", () => {
  it("offers only what's done with all of it, and each of its things to open", async () => {
    await openShowcase()
    const menu = await iconMenu("Dev server", "18 files")
    const entries = menu
      .getByRole("menuitem")
      .elements()
      .map((entry) => entry.textContent)
    expect(entries).toEqual(["Open", "Move left", "Move right", "Close 18 files"])

    await menu.getByRole("menuitem", { name: "Close 18 files" }).click()

    await expect.element(taskbarIcon("Dev server", "18 files")).not.toBeInTheDocument()
  })
})

describe("A stack of more than fits a short window", () => {
  const inWindow = (element: Element): boolean => {
    const box = element.getBoundingClientRect()
    return box.top >= 0 && box.bottom <= window.innerHeight
  }
  const openShort = async (): Promise<void> => {
    onTestFinished(() => page.viewport(1440, 900))
    await page.viewport(1440, 520)
    await openShowcase()
  }

  it("scrolls its peek, wide enough for its cards", async () => {
    await openShort()
    await userEvent.hover(taskbarIcon("Dev server", "18 files"))
    const peek = () => document.querySelector(".floating.peek[data-state=open]")
    await expect.poll(peek).not.toBeNull()
    await expect.poll(() => inWindow(peek()!)).toBe(true)
    expect(peek()!.scrollHeight).toBeGreaterThan(peek()!.clientHeight)
    expect(peek()!.scrollWidth).toBe(peek()!.clientWidth)
  })

  it("scrolls the list of things to open in its menu", async () => {
    await openShort()
    const menu = await iconMenu("Dev server", "18 files")
    await menu.getByRole("menuitem", { name: "Open", exact: true }).click()
    const file = page.getByRole("menuitem", { name: "notes.md", exact: true })
    await expect.element(file).toBeInTheDocument()
    const list = file.element().closest('[role="menu"]')!
    await expect.poll(() => inWindow(list)).toBe(true)
    expect(list.scrollHeight).toBeGreaterThan(list.clientHeight)

    await userEvent.keyboard("{End}")
    await expect
      .poll(() => inWindow([...list.querySelectorAll('[role="menuitem"]')].at(-1)!))
      .toBe(true)
  })
})

describe("File manager actions in the pane", () => {
  const checkMenu = async (dismiss = false) => {
    const menu = page.getByRole("menu")
    await expect
      .element(
        menu.getByRole("menuitem", {
          name: isMac() ? "Open in Finder" : /^Open in (Explorer|file manager)$/,
        }),
      )
      .toBeVisible()
    await expect.element(menu.getByRole("menuitem", { name: "Copy path" })).toBeVisible()
    if (dismiss) {
      await expect.element(menu).toHaveFocus()
      await userEvent.keyboard("{Escape}")
    } else await menu.getByRole("menuitem", { name: /^Open in / }).click()
    await expect.element(menu).not.toBeInTheDocument()
  }

  it("offers the same paths from a tab and a lone title even with no preview", async () => {
    await openShowcase()
    const file = companionPane("Build Studio").getByRole("tab", { name: "projects.json" })
    await file.click({ button: "right" })
    await checkMenu(true)
    await expect.element(file).toBeVisible()
    await taskbarIcon("Dev server", "screen-recording.png").click()
    const pane = companionPane("Dev server")
    await pane.getByRole("heading", { name: "screen-recording.png" }).click({ button: "right" })
    await checkMenu()
    await expect.element(pane.getByText(/too large to preview/)).toBeVisible()
  })

  it("offers the folder on its icon and title, and its entries in the grid and list", async () => {
    await openShowcase()
    await iconMenu("Dev server", "render")
    await checkMenu(true)
    await taskbarIcon("Dev server", "render").click()
    const pane = companionPane("Dev server")
    await pane.getByRole("heading", { name: "render" }).click({ button: "right" })
    await checkMenu()
    await pane.getByRole("button", { name: /checkout-desktop.svg/ }).click({ button: "right" })
    await checkMenu()
    await pane.getByRole("button", { name: "Show as a list" }).click()
    await pane.getByRole("row", { name: /old-runs/ }).click({ button: "right" })
    await checkMenu()
    await expect.element(pane.getByRole("table", { name: "render" })).toBeVisible()
  })
})

describe("Something that can't show", () => {
  it("says why, with its path to copy", async () => {
    await openShowcase()
    await chooseFromIconSubmenu("Dev server", "18 files", "Open", "notes.md")
    const pane = companionPane("Dev server")
    await expect.element(pane.getByText("notes.md isn't there any more.")).toBeVisible()
    await expect.element(pane.getByRole("button", { name: "Copy path" })).toBeVisible()

    await taskbarIcon("Dev server", "screen-recording.png").click()
    await expect
      .element(pane.getByText("screen-recording.png is too large to preview (140.0 MB)."))
      .toBeVisible()

    // A plan in its agent's conversation has no file of its own to copy.
    await taskbarIcon("Dev server", "Subagent plan: old-migration.md").click()
    await expect.element(pane.getByText("old-migration.md is gone.")).toBeVisible()
    await expect.element(pane.getByRole("button", { name: "Copy path" })).not.toBeInTheDocument()
  })

  it("shows what may hold secrets once the person picks it, and never in a peek", async () => {
    await openShowcase()
    await taskbarIcon("Dev server", "18 files").hover()
    await expect.element(page.getByText("May hold secrets. Click to open.")).toBeVisible()
    await chooseFromIconSubmenu("Dev server", "18 files", "Open", ".env.local")
    const pane = companionPane("Dev server")
    await expect.element(pane.getByText("VITE_API_URL=http://localhost:8787")).toBeVisible()
  })
})

describe("A delimited file", () => {
  it("shows a long one as a table, its header held as it scrolls, drawing the rows in view", async () => {
    await openShowcase()
    await chooseFromIconSubmenu("Dev server", "18 files", "Open", "visits.csv")
    const pane = companionPane("Dev server")
    await expect.element(pane.getByRole("columnheader", { name: "visits" })).toBeVisible()
    await expect
      .element(pane.getByText("Only part of the file is shown: lines 1–400 of a longer file."))
      .toBeVisible()
    const scroller = pane.getByRole("region", { name: "visits.csv" }).element() as HTMLElement
    expect(scroller.querySelectorAll("tbody tr[data-line]").length).toBeLessThan(120)
    scroller.scrollTop = 6000
    await nextFrames(3)
    const head = scroller.querySelector("thead th")!.getBoundingClientRect()
    expect(Math.abs(head.top - scroller.getBoundingClientRect().top)).toBeLessThan(2)
    const first = [...scroller.querySelectorAll<HTMLElement>("tbody tr[data-line]")].find(
      (row) => row.getBoundingClientRect().bottom > head.bottom,
    )
    expect(Number(first?.dataset.line)).toBeGreaterThan(150)

    // Sorted by visits, most first, over every row, not only those drawn.
    await pane.getByRole("columnheader", { name: "visits" }).getByRole("button").click()
    await pane.getByRole("columnheader", { name: "visits" }).getByRole("button").click()
    scroller.scrollTop = 0
    await nextFrames(3)
    expect(scroller.querySelector("tbody tr[data-line] td:nth-of-type(3)")?.textContent).toBe(
      "1013",
    )
  })
  it("holds a long cell to its first lines, and shows it whole from its button", async () => {
    await openShowcase()
    await chooseFromIconSubmenu("Dev server", "18 files", "Open", "visits.csv")
    const pane = companionPane("Dev server")
    await expect.element(pane.getByRole("columnheader", { name: "visits" })).toBeVisible()
    const scroller = pane.getByRole("region", { name: "visits.csv" }).element() as HTMLElement
    // The pasted note on line 202, wherever a sort kept from before puts it: scrolled to.
    const row = () => scroller.querySelector<HTMLElement>('tbody tr[data-line="202"]')
    for (let top = 0; !row() && top < scroller.scrollHeight; top += 300) {
      scroller.scrollTop = top
      // oxlint-disable-next-line no-await-in-loop -- Each step drawn before the next.
      await nextFrames(2)
    }
    expect(row()!.offsetHeight).toBeLessThan(200)
    const more = pane.getByRole("button", { name: "Show all of note, line 202" })
    await more.click()
    await nextFrames(2)
    expect(row()!.offsetHeight).toBeGreaterThan(400)
    await expect
      .element(pane.getByRole("button", { name: "Show less of note, line 202" }))
      .toHaveAttribute("aria-expanded", "true")
    await pane.getByRole("button", { name: "Show less of note, line 202" }).click()
    await nextFrames(2)
    expect(row()!.offsetHeight).toBeLessThan(200)
  })
})

describe("Placing an item on another terminal's taskbar", () => {
  context("when an image is dragged onto it in Grid", () => {
    it("shows there, from its terminal, and goes back from its menu", async () => {
      await openShowcase()
      await dragCardToBar("Build Studio", "2 images", "hero.png", "Refactor auth")
      await expect
        .element(taskbarIcon("Refactor auth", "hero.png, from @moth · Build Studio"))
        .toBeVisible()
      await expect.element(taskbarIcon("Build Studio", "about.png")).toBeVisible()
      await expectStaysAbsent(taskbarIcon("Build Studio", "2 images"))

      await chooseFromIconMenu(
        "Refactor auth",
        "hero.png, from @moth · Build Studio",
        "Send back to @moth · Build Studio",
      )
      await expect.element(taskbarIcon("Build Studio", "2 images")).toBeVisible()
      await expect
        .element(taskbarIcon("Refactor auth", "hero.png, from @moth · Build Studio"))
        .not.toBeInTheDocument()
    })
  })

  context("when the pointer is cancelled while an image is dragged over it", () => {
    it("stays where it was", async () => {
      await openShowcase()
      const cancelled = cancelPointerOver(taskbar("Refactor auth"))
      await dragCardToBar("Build Studio", "2 images", "hero.png", "Refactor auth")
      expect(cancelled()).toBe(true)
      await expectStaysAbsent(taskbarIcon("Refactor auth", "hero.png, from @moth · Build Studio"))
      await expect.element(taskbarIcon("Build Studio", "2 images")).toBeVisible()
    })
  })

  context("when an image is dragged onto it in Canvas", () => {
    it("shows there, from its terminal", async () => {
      await openShowcase("canvas")
      // Build Studio's open pane hangs over its teammate's window, which Canvas sets beside
      // it: put it away so Refactor auth's taskbar is bare.
      await companionPane("Build Studio")
        .getByRole("button", { name: "Minimize to the taskbar" })
        .click()
      await expect.poll(() => companionPane("Build Studio").query()).toBeNull()
      await expect.element(taskbar("Refactor auth")).toBeVisible()
      await dragCardToBar("Build Studio", "2 images", "about.png", "Refactor auth")
      await expect
        .element(taskbarIcon("Refactor auth", "about.png, from @moth · Build Studio"))
        .toBeVisible()
      await expect.element(taskbarIcon("Build Studio", "hero.png")).toBeVisible()
    })
  })

  context("when the messages are dragged onto it", () => {
    it("keeps them on their own terminal's taskbar", async () => {
      await openShowcase()
      await dragIconToBar("Build Studio", "Messages", "Refactor auth")
      await expect.element(taskbarIcon("Build Studio", "Messages")).toBeVisible()
      await expectStaysAbsent(taskbarIcon("Refactor auth", "Messages, from @moth · Build Studio"))
      expect(taskbarIcons("Refactor auth")).toEqual([
        "Plan: refactor-auth.md, new",
        "Messages, 1 message waiting",
      ])
    })
  })
})

describe("Undocking an item into a window of its own", () => {
  context("when chosen from its icon's menu", () => {
    it("opens a window that docks back into its terminal from the window's menu", async () => {
      await openShowcase()
      await chooseFromIconMenu(
        "Build Studio",
        "Plan: A home for Studio",
        "Undock to its own window",
      )
      await expect.element(terminal("A home for Studio")).toBeVisible()
      await expect.element(terminalTab("A home for Studio")).toBeVisible()
      await expect
        .element(taskbarIcon("Build Studio", "Plan: A home for Studio"))
        .not.toBeInTheDocument()

      const menu = await windowMenu("A home for Studio")
      await menu.getByRole("menuitem", { name: "Dock in Build Studio" }).click()
      await expect.element(terminal("A home for Studio")).not.toBeInTheDocument()
      await expect.element(terminalTab("A home for Studio")).not.toBeInTheDocument()
      await expect.element(taskbarIcon("Build Studio", "Plan: A home for Studio")).toBeVisible()
      await expect
        .element(
          companionPane("Build Studio").getByRole("heading", {
            level: 2,
            name: "A home for Studio",
          }),
        )
        .toBeVisible()
    })
  })

  context("when let go just past its bar, before it pulls free", () => {
    it("resists as it leaves, and stays on its bar", async () => {
      watchBarDrag()
      await openShowcase()
      await chooseView("Grid")
      const icon = taskbarIcon("Build Studio", "Plan: A home for Studio")
      const from = icon.element().getBoundingClientRect()
      const bar = taskbar("Build Studio").element().getBoundingClientRect()
      let taut = false
      const moved = (): void => {
        taut ||= document.querySelector('[data-taskbar] [data-pull="taut"]') !== null
      }
      window.addEventListener("pointermove", moved, true)
      await userEvent.dragAndDrop(icon, page.elementLocator(document.body), {
        sourcePosition: { x: from.width / 2, y: from.height / 2 },
        // Above the bar, short of where it breaks free.
        targetPosition: { x: from.left + from.width / 2, y: bar.top - 30 },
        steps: 12,
        force: true,
        scroll: "none",
      })
      window.removeEventListener("pointermove", moved, true)

      expect(taut).toBe(true)
      await expect.poll(() => document.querySelector("[data-pull]")).toBeNull()
      await expect.element(icon).toBeVisible()
      await expectStaysAbsent(terminal("A home for Studio"))
    })
  })

  context("when dragged onto the Grid between its tiles", () => {
    it("opens a window there", async () => {
      watchBarDrag()
      await openShowcase()
      await dragIconToFreeSpace("Refactor auth", "Plan: refactor-auth.md", gridView())
      await expect.element(terminal("refactor-auth.md")).toBeVisible()
      await expect.element(terminalTab("refactor-auth.md")).toBeVisible()
      await expect
        .element(taskbarIcon("Refactor auth", "Plan: refactor-auth.md"))
        .not.toBeInTheDocument()
    })
  })

  context("when dropped on the Grid between its tiles by the move that starts the drag", () => {
    it("opens a window there", async () => {
      watchBarDrag()
      await openShowcase()
      await dragIconToFreeSpace("Refactor auth", "Plan: refactor-auth.md", gridView(), {
        one: true,
      })
      await expect.element(terminal("refactor-auth.md")).toBeVisible()
      await expect.element(terminalTab("refactor-auth.md")).toBeVisible()
      await expect
        .element(taskbarIcon("Refactor auth", "Plan: refactor-auth.md"))
        .not.toBeInTheDocument()
    })
  })
})

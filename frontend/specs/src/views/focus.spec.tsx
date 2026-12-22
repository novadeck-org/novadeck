import { onTestFinished, vi } from "vitest"
import { page, userEvent } from "vitest/browser"

import { bounds, focusView, gridView, headerGap } from "../support/layouts"
import {
  chooseView,
  expectSelected,
  expectStaysAbsent,
  focusStage,
  openWorkspace,
  press,
  sidebarPanel,
  terminal,
  terminalTab,
  view,
  viewSwitcher,
  labelled,
  nextFrames,
} from "../support/workspace"
import { context, describe, expect, it } from "../test"

/** How far each edge of a terminal sits from the matching edge of the Focus view. */
const edgeGaps = (name: string): number[] => {
  const region = bounds(focusView())
  const shown = bounds(terminal(name))
  return (["top", "right", "bottom", "left"] as const).map((edge) =>
    Math.abs(shown[edge] - region[edge]),
  )
}

describe("Focus view", () => {
  context("when a terminal is selected", () => {
    it("shows it edge to edge in the view", async () => {
      await openWorkspace()

      await expect.element(focusView().getByRole("region", { name: /terminal$/ })).toBeVisible()
      await expect
        .poll(() => Math.max(...edgeGaps("Checkout implementation")))
        .toBeLessThanOrEqual(16)
    })

    it("shows another terminal when its tab is selected", async () => {
      await openWorkspace()

      await terminalTab("Tests").click()

      await expect.element(terminal("Tests")).toBeVisible()
      await expect.element(terminal("Checkout implementation")).not.toBeInTheDocument()
      await expect.element(focusView().getByRole("region", { name: /terminal$/ })).toHaveLength(1)
    })
  })

  context("when choosing Open in Grid from the header", () => {
    it("shows the terminal selected in Grid", async () => {
      await openWorkspace()
      await terminalTab("Runtime").click()

      await terminal("Runtime").getByRole("button", { name: "Open in Grid" }).click()

      await expect.element(view("Grid")).toBeChecked()
      await expect
        .element(gridView().getByRole("region", { name: labelled("", "Runtime", " terminal") }))
        .toBeVisible()
      await expect.element(terminal("Build")).toBeInTheDocument()
      await expectSelected("Runtime")
    })
  })

  context("when double-clicking the header outside the name", () => {
    it("has no effect", async () => {
      await openWorkspace()
      await expect.element(view("Focus")).toBeChecked()

      await terminal("Checkout implementation").dblClick({
        position: headerGap("Checkout implementation"),
      })

      await expectStaysAbsent(
        page.getByRole("textbox", { name: labelled("Rename ", "Checkout implementation") }),
      )
      await expectStaysAbsent(gridView())
      await expect.element(view("Focus")).toBeChecked()
      await expect
        .element(
          terminal("Checkout implementation").getByRole("heading", {
            name: "Checkout implementation",
          }),
        )
        .toBeVisible()
    })
  })

  context("when pressing Escape on the stage outside navigate mode", () => {
    it("keeps showing the selected terminal", async () => {
      await openWorkspace()
      await expectSelected("Checkout implementation")
      await focusStage()

      await press("{Escape}")

      await expectSelected("Checkout implementation")
      await expect.element(terminal("Checkout implementation")).toBeVisible()
    })
  })

  context("on a phone's layout, which has room for Focus alone", () => {
    it("shows Focus with no view to switch to, and the chosen view once there's room again", async () => {
      await openWorkspace()
      await chooseView("Grid")
      onTestFinished(() => page.viewport(1440, 900))

      await page.viewport(390, 800)
      // The phone's home, the sidebar, makes way for the view.
      await sidebarPanel("Terminals").click()

      await expect.element(focusView()).toBeVisible()
      await expect.element(gridView()).not.toBeInTheDocument()
      await expect.element(viewSwitcher()).not.toBeInTheDocument()

      await page.viewport(1440, 900)

      await expect.element(gridView()).toBeVisible()
      await expect.element(view("Grid")).toBeChecked()
    })

    it("slides a terminal over the panel, and the panel's rail toggle back, the terminal kept", async () => {
      await openWorkspace()
      onTestFinished(() => page.viewport(1440, 900))
      // A phone's home, the sidebar, shows Terminals.
      await page.viewport(390, 800)
      await terminalTab("Checkout review").click()
      await expect.element(terminal("Checkout review")).toBeVisible()

      await sidebarPanel("Terminals").click()
      await expect.element(terminalTab("Checkout review")).toBeVisible()
    })

    it("slides a file opened from Files over the panel, and the Files toggle back", async () => {
      await openWorkspace("/?demo=agents")
      onTestFinished(() => page.viewport(1440, 900))
      await page.viewport(390, 800)
      await sidebarPanel("Files").click()
      await expect.element(page.getByRole("tree", { name: "Project files" })).toBeVisible()
      const file = page.getByRole("treeitem", { name: /^useCart\.ts(,|$)/ })
      await file.click()
      await expect.element(page.getByRole("heading", { name: "useCart.ts" }).first()).toBeVisible()
      await expect.element(file).not.toBeInTheDocument()

      await sidebarPanel("Files").click()
      await expect.element(file).toBeVisible()
    })

    it("goes back on a swipe from the window's left edge, and stays on a short one", async () => {
      await openWorkspace()
      onTestFinished(() => page.viewport(1440, 900))
      await page.viewport(390, 800)
      await terminalTab("Checkout review").click()
      await expect.element(terminal("Checkout review")).toBeVisible()
      // A finger's moves, a frame apart.
      // A finger's moves, a frame apart; `hold` keeps it still before it lets go, and `lift: false`
      // keeps it down.
      const swipe = async (
        by: number,
        { hold = 0, lift = true }: { hold?: number; lift?: boolean } = {},
      ): Promise<void> => {
        const edge = document.querySelector<HTMLElement>(".phone-stage-edge")!
        const { left, top } = edge.getBoundingClientRect()
        const at = (type: string, x: number) =>
          edge.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              pointerId: 7,
              pointerType: "touch",
              isPrimary: true,
              clientX: x,
              clientY: top + 200,
            }),
          )
        at("pointerdown", left + 4)
        for (let step = 1; step <= 8; step += 1) {
          // eslint-disable-next-line no-await-in-loop -- Each move comes a frame after the last.
          await new Promise((resolve) => setTimeout(resolve, 16))
          at("pointermove", left + 4 + (by * step) / 8)
        }
        if (hold) await new Promise((resolve) => setTimeout(resolve, hold))
        if (lift) at("pointerup", left + 4 + by)
      }

      await swipe(40)
      await expectStaysAbsent(terminalTab("Checkout review"))
      await expect.element(terminal("Checkout review")).toBeVisible()

      // Quick but held still before letting go, it is no flick.
      await swipe(80, { hold: 300 })
      await expectStaysAbsent(terminalTab("Checkout review"))

      // A finger still down as the rail brings the panel back leaves the next swipe working.
      await swipe(100, { lift: false })
      await sidebarPanel("Terminals").click()
      await terminalTab("Checkout review").click()
      await expect.element(terminal("Checkout review")).toBeVisible()

      await swipe(260)
      await expect.element(terminalTab("Checkout review")).toBeVisible()
    })

    it("hides the panel on Escape, the keyboard on its toggle", async () => {
      await openWorkspace()
      onTestFinished(() => page.viewport(1440, 900))
      await page.viewport(390, 800)
      await sidebarPanel("Sessions").click()
      const create = page.getByRole("complementary").getByRole("button", { name: "New session" })
      await expect.element(create).toBeVisible()
      create.element().focus()

      await userEvent.keyboard("{Escape}")
      // Hidden, the panel's controls are out of reach.
      await expect.element(create).not.toBeInTheDocument()
      await expect.element(sidebarPanel("Sessions")).toHaveFocus()
    })

    it("keeps the keyboard on that toggle when the frame after its click comes late", async () => {
      await openWorkspace()
      onTestFinished(() => page.viewport(1440, 900))
      await page.viewport(390, 800)
      await expect.element(sidebarPanel("Terminals")).toBeChecked()
      // As on a busy machine, the frame the click asks for comes only after Escape.
      const late: FrameRequestCallback[] = []
      const hold = (): void => {
        vi.spyOn(window, "requestAnimationFrame").mockImplementation((run) => late.push(run))
      }
      window.addEventListener("click", hold, { capture: true, once: true })
      await sidebarPanel("Sessions").click()
      const create = page.getByRole("complementary").getByRole("button", { name: "New session" })
      await expect.element(create).toBeVisible()
      create.element().focus()
      await userEvent.keyboard("{Escape}")
      await expect.element(create).not.toBeInTheDocument()

      vi.mocked(window.requestAnimationFrame).mockRestore()
      expect(late).not.toHaveLength(0)
      for (const run of late) run(performance.now())
      await nextFrames(3)

      await expect.element(sidebarPanel("Sessions")).toHaveFocus()
    })
  })
})

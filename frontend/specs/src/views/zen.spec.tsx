import { onTestFinished } from "vitest"
import { page, type Locator } from "vitest/browser"

import { canvasBackground, clickBackground, settled } from "../support/canvas"
import { findDialog, pressShortcut, shortcut, newTerminalName } from "../support/keyboard"
import { emptyWorkspace, pressNewSession } from "../support/sessions"
import { anyRenameField } from "../support/terminals"
import {
  chooseView,
  clickInto,
  commandInput,
  draftOf,
  expectNothingSelected,
  expectSelected,
  expectStaysAbsent,
  openWorkspace,
  press,
  reloadWorkspace,
  sidebar,
  sidebarPanel,
  terminal,
  terminalTab,
  typeInto,
  viewSwitcher,
  visibleTerminalCounts,
} from "../support/workspace"
import { context, describe, expect, it } from "../test"

const enterZen = () => page.getByRole("button", { name: "Enter Zen mode" })
const dock = () => page.getByRole("group", { name: "Zen controls" })
const showControls = () => dock().getByRole("button", { name: "Show Zen controls" })
const hideControls = () => dock().getByRole("button", { name: "Hide Zen controls" })
const dockView = (name: "Focus" | "Grid" | "Canvas") =>
  dock().getByRole("button", { name: `${name} view` })
const exitZen = () => dock().getByRole("button", { name: "Exit Zen" })
const newTerminalOpacity = (): number =>
  Number(getComputedStyle(dock().getByRole("button", { name: "New terminal" }).element()).opacity)
const sidebarActions = () => page.getByRole("radiogroup", { name: "Sidebar actions" })
const expectInZen = async (): Promise<void> => {
  await expect.element(dock()).toBeVisible()
  await expect.element(enterZen()).not.toBeInTheDocument()
  await expect.element(viewSwitcher()).not.toBeInTheDocument()
  await expect.element(sidebar()).not.toBeInTheDocument()
  await expect.element(sidebarActions()).not.toBeInTheDocument()
  await expect.poll(visibleTerminalCounts).toHaveLength(0)
}

const expectOutOfZen = async (): Promise<void> => {
  await expect.element(dock()).not.toBeInTheDocument()
  await expect.element(enterZen()).toBeVisible()
  await expect.element(viewSwitcher()).toBeVisible()
  await expect.element(sidebarActions()).toBeVisible()
  await expect.poll(visibleTerminalCounts).not.toHaveLength(0)
}

const buildWidth = (): number => terminal("Build").element().getBoundingClientRect().width
const focusedBox = (): DOMRect =>
  terminal("Checkout implementation").element().getBoundingClientRect()
const viewArea = (name: "Focus" | "Grid" | "Canvas") =>
  page.getByRole("region", { name: `${name.toLowerCase()} view` })
const sampleTerminals = [
  "Checkout implementation",
  "Dev server",
  "Tests",
  "Checkout review",
  "Runtime",
  "Build",
]

/**
 * Clicks bare Canvas near its top-left corner, and confirms the click landed there: the
 * background takes the keyboard focus, for the Canvas keys.
 */
const focusCanvasBackground = async (): Promise<void> => {
  await clickBackground({ x: 12, y: 12 })
  await expect.element(canvasBackground()).toHaveFocus()
}

describe("Zen mode", () => {
  for (const name of ["Focus", "Grid", "Canvas"] as const) {
    context(`when entering Zen in ${name}`, () => {
      it("hides the header, sidebar, rail, and footer but keeps the view, terminal, and draft", async () => {
        await openWorkspace()
        await chooseView(name)
        await terminalTab("Checkout implementation").click()
        await typeInto("Checkout implementation", "unfinished command")

        await enterZen().click()

        await expectInZen()
        await expect.element(commandInput("Checkout implementation")).toBeVisible()
        await expect.poll(() => draftOf("Checkout implementation")).toBe("unfinished command")
        await expect.element(dockView(name)).toHaveAttribute("aria-pressed", "true")
      })
    })
  }

  context("when projects are pinned", () => {
    it("hides the bar of pins with the header, and brings it back", async () => {
      localStorage.setItem(
        "novadeck.project-arrangement",
        JSON.stringify({ order: ["storefront"], pinned: ["storefront"] }),
      )
      await openWorkspace()
      const pins = page.getByRole("group", { name: "Pinned projects" })
      await expect.element(pins).toBeVisible()

      await enterZen().click()
      await expectInZen()
      await expect.element(pins).not.toBeInTheDocument()

      await exitZen().click()
      await expectOutOfZen()
      await expect.element(pins).toBeVisible()
    })
  })

  context("when entering Zen in Focus", () => {
    it("shows the terminal edge to edge", async () => {
      await openWorkspace()
      const before = focusedBox()

      await enterZen().click()
      await expectInZen()

      await expect.poll(() => focusedBox().width).toBeGreaterThanOrEqual(window.innerWidth * 0.95)
      await expect.poll(() => focusedBox().height).toBeGreaterThan(before.height)
    })
  })

  context("when entering Zen in Canvas", () => {
    it("keeps the camera zoom", async () => {
      await openWorkspace()
      await chooseView("Canvas")
      const initial = await settled(buildWidth)
      await focusCanvasBackground()
      await expectNothingSelected()
      await press("+")
      await expect.poll(buildWidth).toBeGreaterThan(initial * 1.1)
      const zoomed = await settled(buildWidth)

      await enterZen().click()
      await expectInZen()

      await expect.poll(() => Math.abs(buildWidth() / zoomed - 1)).toBeLessThan(0.01)
    })

    it("keeps the active terminal", async () => {
      await openWorkspace()
      await chooseView("Canvas")
      await terminalTab("Runtime").click()

      await enterZen().click()
      await expectInZen()
      await expect.element(terminal("Runtime")).toBeInTheDocument()
      await exitZen().click()

      await expectSelected("Runtime")
    })
  })

  for (const name of ["Grid", "Canvas"] as const) {
    context(`when entering Zen in ${name}`, () => {
      it("gives the view the space of the hidden header, sidebar, and footer", async () => {
        await openWorkspace()
        await chooseView(name)
        const box = () => viewArea(name).element().getBoundingClientRect()
        const before = box()

        await enterZen().click()
        await expectInZen()

        await expect.poll(() => box().width).toBeGreaterThan(before.width + 100)
        await expect.poll(() => box().height).toBeGreaterThan(before.height + 50)
      })
    })
  }

  context("when using Canvas keys on the background in Zen", () => {
    it("zooms in with + and out with −", async () => {
      await openWorkspace()
      await chooseView("Canvas")
      await enterZen().click()
      await expectInZen()
      const initial = await settled(buildWidth)
      await focusCanvasBackground()

      await press("+")
      await expect.poll(buildWidth).toBeGreaterThan(initial * 1.1)
      const zoomed = await settled(buildWidth)

      await press("-")
      await expect.poll(buildWidth).toBeLessThan(zoomed * 0.9)
      await expectInZen()
    })

    it("fits every terminal in view with 0", async () => {
      await openWorkspace()
      await chooseView("Canvas")
      await enterZen().click()
      await expectInZen()
      await focusCanvasBackground()
      await press("+++")
      const area = canvasBackground().element().getBoundingClientRect()
      const inside = (name: string): boolean => {
        const box = terminal(name).element().getBoundingClientRect()
        return (
          box.left >= area.left - 1 &&
          box.right <= area.right + 1 &&
          box.top >= area.top - 1 &&
          box.bottom <= area.bottom + 1
        )
      }
      await expect.poll(() => sampleTerminals.every(inside)).toBe(false)

      await press("0")

      await expect.poll(() => sampleTerminals.every(inside)).toBe(true)
      await expectInZen()
    })
  })

  context(`when pressing ${shortcut.find().label} in Zen`, () => {
    it("opens search and stays in Zen", async () => {
      await openWorkspace()
      await enterZen().click()
      await expectInZen()

      await pressShortcut("find")

      await expect.element(page.getByRole("dialog", { name: "Find a terminal" })).toBeVisible()
      await expectStaysAbsent(enterZen())
    })
  })

  context(`when pressing ${shortcut.zen().label} on the workspace`, () => {
    it("toggles Zen", async () => {
      await openWorkspace()
      await expectOutOfZen()

      await pressShortcut("zen")
      await expectInZen()

      await pressShortcut("zen")
      await expectOutOfZen()
      await expect.element(dock()).not.toBeInTheDocument()
    })

    it("toggles Zen from a terminal input without typing into it", async () => {
      await openWorkspace()
      await clickInto("Checkout implementation")

      await pressShortcut("zen")
      await expectInZen()
      await expect.element(commandInput("Checkout implementation")).toHaveFocus()
      await expect.poll(() => draftOf("Checkout implementation")).toBe("")

      await pressShortcut("zen")
      await expectOutOfZen()
      await expect.poll(() => draftOf("Checkout implementation")).toBe("")
    })

    it("moves focus the header hides to New terminal", async () => {
      await openWorkspace()
      page.getByRole("button", { name: "Workspace preferences" }).element().focus()

      await pressShortcut("zen")
      await expectInZen()

      await expect.element(dock().getByRole("button", { name: "New terminal" })).toHaveFocus()
    })

    it("does nothing while a dialog is open", async () => {
      await openWorkspace()
      await pressShortcut("find")
      await expect.element(findDialog()).toBeVisible()

      await pressShortcut("zen")

      await expectStaysAbsent(dock())
      await expect.element(findDialog()).toBeVisible()
    })
  })

  context("when the app reloads", () => {
    it("starts outside Zen", async () => {
      await openWorkspace()
      await enterZen().click()
      await expectInZen()

      await reloadWorkspace()

      await expectOutOfZen()
      await expect.element(dock()).not.toBeInTheDocument()
    })
  })
})

describe("Zen on a phone", () => {
  context("when the workspace opens on a phone", () => {
    it("offers no Zen, and its shortcut does nothing", async () => {
      onTestFinished(() => page.viewport(1440, 900))
      await page.viewport(390, 800)
      await openWorkspace()
      await expect.element(page.getByRole("button", { name: "Find a terminal" })).toBeVisible()
      await expect.element(enterZen()).not.toBeInTheDocument()

      await pressShortcut("zen")
      await expectStaysAbsent(dock())
    })
  })

  context("when a window in Zen narrows to a phone's", () => {
    it("leaves Zen, and brings it back as it widens only when asked", async () => {
      onTestFinished(() => page.viewport(1440, 900))
      await openWorkspace()
      await enterZen().click()
      await expectInZen()

      await page.viewport(390, 800)
      await expect.element(dock()).not.toBeInTheDocument()
      await expect.element(page.getByRole("button", { name: "Find a terminal" })).toBeVisible()

      await page.viewport(1440, 900)
      await expectOutOfZen()
    })
  })
})

describe("Zen dock", () => {
  context("when Zen starts", () => {
    it("unfolds to New terminal, the view choices and Exit Zen", async () => {
      await openWorkspace()

      await enterZen().click()

      await expect.element(dock().getByRole("button", { name: "New terminal" })).toBeVisible()
      await expect.element(hideControls()).toHaveAttribute("aria-expanded", "true")
      await expect.element(dockView("Grid")).toBeVisible()
      await expect.element(exitZen()).toBeVisible()
    })

    it("shows at full strength until folded, then rests faint until hovered", async () => {
      await openWorkspace()
      await enterZen().click()
      await expect.poll(newTerminalOpacity).toBe(1)

      await terminal("Checkout implementation")
        .getByRole("heading", { name: "Checkout implementation" })
        .click()

      await expect.element(showControls()).toHaveAttribute("aria-expanded", "false")
      await expect.poll(newTerminalOpacity).toBe(0.75)

      await dock().getByRole("button", { name: "New terminal" }).hover()
      await expect.poll(newTerminalOpacity).toBe(1)
    })

    it("stays at full strength while unfolded, after choosing a view", async () => {
      await openWorkspace()
      await enterZen().click()

      await dockView("Grid").click()
      await page.getByRole("region", { name: "grid view" }).hover()

      await expect.element(hideControls()).toHaveAttribute("aria-expanded", "true")
      await expect.poll(newTerminalOpacity).toBe(1)
    })
  })

  context("when clicking the chevron", () => {
    it("hides and shows the view choices and Exit Zen", async () => {
      await openWorkspace()
      await enterZen().click()

      await hideControls().click()
      await expect.element(showControls()).toHaveAttribute("aria-expanded", "false")
      await expect.element(exitZen()).not.toBeInTheDocument()

      await showControls().click()
      await expect.element(hideControls()).toHaveAttribute("aria-expanded", "true")
      for (const name of ["Focus", "Grid", "Canvas"] as const) {
        // eslint-disable-next-line no-await-in-loop -- Checks each view choice in turn.
        await expect.element(dockView(name)).toBeVisible()
      }
      await expect.element(exitZen()).toBeVisible()
    })
  })

  context("when activating the chevron from the keyboard", () => {
    it("toggles with Enter and Space", async () => {
      await openWorkspace()
      await activateWithKeyboard(enterZen())
      await expect.element(dock().getByRole("button", { name: "New terminal" })).toHaveFocus()
      await press("{Tab}")
      await expect.element(hideControls()).toHaveFocus()

      await press("{Enter}")
      await expect.element(showControls()).toHaveAttribute("aria-expanded", "false")
      await expect.element(exitZen()).not.toBeInTheDocument()

      await press(" ")
      await expect.element(exitZen()).toBeVisible()
    })
  })

  context("when the unfolded dock loses attention", () => {
    it("folds after a click outside", async () => {
      await openWorkspace()
      await enterZen().click()
      await expect.element(exitZen()).toBeVisible()

      await terminal("Checkout implementation")
        .getByRole("heading", { name: "Checkout implementation" })
        .click()

      await expect.element(showControls()).toHaveAttribute("aria-expanded", "false")
      await expect.element(exitZen()).not.toBeInTheDocument()
      await expectStaysAbsent(enterZen())
      await expectInZen()
    })

    it("folds on Escape and returns focus to New terminal", async () => {
      await openWorkspace()
      await enterZen().click()
      await expect.element(exitZen()).toBeVisible()
      // The dock hears keys from inside it: focus comes to it a frame after it shows, and a
      // key pressed before that goes to the page. From another of its controls, then.
      await expect.element(dock().getByRole("button", { name: "New terminal" })).toHaveFocus()
      await press("{Tab}")
      await expect.element(hideControls()).toHaveFocus()

      await press("{Escape}")

      await expect.element(showControls()).toHaveAttribute("aria-expanded", "false")
      await expect.element(dock().getByRole("button", { name: "New terminal" })).toHaveFocus()
      await expectStaysAbsent(enterZen())
      await expectInZen()
    })

    it("folds when keyboard focus leaves it", async () => {
      await openWorkspace()
      await activateWithKeyboard(enterZen())
      await expect.element(dock().getByRole("button", { name: "New terminal" })).toHaveFocus()
      await expect.element(exitZen()).toBeVisible()

      await press("{Shift>}{Tab}{/Shift}")

      await expect.element(showControls()).toHaveAttribute("aria-expanded", "false")
      await expect.element(exitZen()).not.toBeInTheDocument()
    })
  })

  for (const name of ["Grid", "Canvas"] as const) {
    context(`when choosing ${name} in the dock`, () => {
      it("switches view and stays in Zen", async () => {
        await openWorkspace()
        await enterZen().click()

        await dockView(name).click()

        await expect.element(dockView(name)).toHaveAttribute("aria-pressed", "true")
        await expect.element(dockView("Focus")).toHaveAttribute("aria-pressed", "false")
        await expect.element(terminal("Build")).toBeInTheDocument()
        await expectStaysAbsent(enterZen())
        await expectInZen()
      })
    })
  }

  context("when choosing New terminal in the dock", () => {
    it("creates a terminal and focuses its input", async () => {
      await openWorkspace()
      await enterZen().click()

      await dock().getByRole("button", { name: "New terminal" }).click()

      await expect.element(terminal(newTerminalName)).toBeVisible()
      await expect.element(commandInput(newTerminalName)).toHaveFocus()
      await expectStaysAbsent(anyRenameField())
      await expectInZen()
    })
  })
})

/** Activates a button from the keyboard, as Tab then Enter does. */
const activateWithKeyboard = async (button: Locator): Promise<void> => {
  button.element().focus()
  await expect.element(button).toHaveFocus()
  await press("{Enter}")
}

describe("Leaving Zen", () => {
  context("when choosing Exit Zen", () => {
    it("restores the sidebar panel that was open", async () => {
      await openWorkspace()
      await sidebarPanel("Sessions").click()
      await expect.element(sidebar()).toHaveAccessibleName("Sessions")
      await enterZen().click()
      await expectInZen()

      await exitZen().click()

      await expectOutOfZen()
      await expect.element(sidebar()).toHaveAccessibleName("Sessions")
      await expect.element(sidebarPanel("Sessions")).toBeChecked()
      await expect.element(enterZen()).toHaveFocus()
    })

    it("keeps a hidden sidebar hidden", async () => {
      await openWorkspace()
      await sidebarPanel("Terminals").click()
      await expect.element(sidebar()).not.toBeInTheDocument()
      await enterZen().click()
      await dock().getByRole("button", { name: "New terminal" }).click()
      await expect.element(terminal(newTerminalName)).toBeVisible()
      await expect.element(commandInput(newTerminalName)).toHaveFocus()
      await showControls().click()

      await exitZen().click()

      await expectOutOfZen()
      await expectStaysAbsent(sidebar())
    })
  })

  context("when pressing a sidebar shortcut", () => {
    it("leaves Zen showing Terminals for the terminal sidebar shortcut", async () => {
      await openWorkspace()
      await sidebarPanel("Sessions").click()
      await enterZen().click()
      await expectInZen()

      await pressShortcut("terminals")

      await expectOutOfZen()
      await expect.element(sidebar()).toHaveAccessibleName("Terminals")
      await expect.element(sidebarPanel("Terminals")).toBeChecked()
    })

    it("leaves Zen showing Sessions for the session sidebar shortcut", async () => {
      await openWorkspace()
      await enterZen().click()
      await expectInZen()

      await pressShortcut("sessions")

      await expectOutOfZen()
      await expect.element(sidebar()).toHaveAccessibleName("Sessions")
    })

    it("leaves Zen showing Terminals when the sidebar was hidden", async () => {
      await openWorkspace()
      await sidebarPanel("Terminals").click()
      await expect.element(sidebar()).not.toBeInTheDocument()
      await enterZen().click()
      await expectInZen()

      await pressShortcut("terminals")

      await expectOutOfZen()
      await expect.element(sidebar()).toHaveAccessibleName("Terminals")
    })
  })

  context("when choosing Browse sessions in an empty session", () => {
    it("leaves Zen showing Sessions", async () => {
      await openWorkspace()
      await pressNewSession()
      await expect.element(emptyWorkspace()).toBeVisible()
      await sidebarPanel("Terminals").click()
      await enterZen().click()
      await expectInZen()

      await page.getByRole("button", { name: "Browse sessions" }).click()

      await expectOutOfZen()
      await expect.element(sidebar()).toHaveAccessibleName("Sessions")
    })
  })
})

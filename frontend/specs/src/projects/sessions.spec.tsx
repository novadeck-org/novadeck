import { afterEach, vi } from "vitest"
import { page, userEvent, type Locator } from "vitest/browser"

import { escapeFrom, pressShortcut, newTerminalName } from "../support/keyboard"
import { expectStaysTrue } from "../support/layouts"
import {
  pickSession,
  currentSessionName,
  emptyWorkspace,
  expectCurrentSession,
  listedProjects,
  newSessionName,
  pressNewSession,
  run,
  savedSession,
  savedSessions,
  switchProject,
  workspaceSwitcher,
} from "../support/sessions"
import { confirmClose } from "../support/terminals"
import {
  chooseView,
  clickInto,
  commandInput,
  draftOf,
  expectSelected,
  expectStaysAbsent,
  isMac,
  labelled,
  openWorkspace,
  press,
  sidebar,
  sidebarPanel,
  terminal,
  terminalLine,
  terminalsShow,
  terminalsText,
  terminalTab,
  terminalText,
  typeInto,
  view,
  viewSwitcher,
} from "../support/workspace"
import { context, describe, expect, it } from "../test"

const switchMenu = (): Locator => page.getByRole("dialog", { name: "Switch workspace" })

describe("projects", () => {
  context("when opening the Switch workspace menu", () => {
    it("lists every project and marks the current one", async () => {
      await openWorkspace()

      await workspaceSwitcher().click()

      const menu = switchMenu()
      await expect
        .element(menu.getByRole("button", { name: /^storefront / }))
        .toHaveAttribute("aria-current", "true")
      await expect
        .element(menu.getByRole("button", { name: /^api-service / }))
        .not.toHaveAttribute("aria-current")
    })

    it("opens under its button and gives the focus back to it on Escape", async () => {
      await openWorkspace()
      const trigger = workspaceSwitcher()

      await trigger.click()

      const menu = switchMenu()
      await expect.element(menu).toBeVisible()
      await expect.element(trigger).toHaveAttribute("aria-expanded", "true")
      const button = trigger.element().getBoundingClientRect()
      await expect
        .poll(() => menu.element().getBoundingClientRect().top)
        .toBeGreaterThanOrEqual(button.bottom)
      expect(Math.abs(menu.element().getBoundingClientRect().left - button.left)).toBeLessThan(2)

      await escapeFrom(menu)

      await expect.element(menu).not.toBeInTheDocument()
      await expect.element(trigger).toHaveFocus()
    })
  })

  context("when pinning projects", () => {
    // The demo's projects after its first two, as the switcher lists them.
    const others = ["docs-site", "mobile-app", "design-system", "infra", "dotfiles"]
    const row = (name: string): Locator =>
      switchMenu().getByRole("button", { name: new RegExp(`^${name} `) })

    it("moves a pinned project to a Pinned group at the top, and back on unpin", async () => {
      await openWorkspace()
      await workspaceSwitcher().click()
      await expect
        .element(switchMenu().getByText("Pinned", { exact: true }))
        .not.toBeInTheDocument()
      expect(listedProjects()).toEqual(["storefront", "api-service", ...others])

      await switchMenu().getByRole("button", { name: "Pin api-service" }).click()

      await expect.element(switchMenu().getByText("Pinned", { exact: true })).toBeVisible()
      expect(listedProjects()).toEqual(["api-service", "storefront", ...others])

      await switchMenu().getByRole("button", { name: "Unpin api-service" }).click()

      await expect
        .element(switchMenu().getByText("Pinned", { exact: true }))
        .not.toBeInTheDocument()
    })

    it("moves the focused project with Alt and the arrows, keeping the focus on it", async () => {
      await openWorkspace()
      await workspaceSwitcher().click()
      const storefront = switchMenu().getByRole("button", { name: /^storefront / })
      storefront.element().focus()

      await press("{Alt>}{ArrowDown}{/Alt}")

      await expect.poll(listedProjects).toEqual(["api-service", "storefront", ...others])
      await expect.element(switchMenu().getByRole("button", { name: /^storefront / })).toHaveFocus()

      await press("{Alt>}{ArrowUp}{/Alt}")

      await expect.poll(listedProjects).toEqual(["storefront", "api-service", ...others])
      await expect.element(switchMenu().getByRole("button", { name: /^storefront / })).toHaveFocus()
    })

    it("keeps the moved project's focus when the popover's initial autofocus arrives later", async () => {
      await openWorkspace()
      const scheduled: FrameRequestCallback[] = []
      const frame = window.requestAnimationFrame.bind(window)
      // Exercise the installed Ark popover's deferred focus action after the person has
      // already interacted, without delaying unrelated layout or pointer frames.
      const frames = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
        if (new Error().stack?.includes("setInitialFocus")) {
          scheduled.push(callback)
          return frame(() => {})
        }
        return frame(callback)
      })
      try {
        await workspaceSwitcher().click()
        const storefront = switchMenu().getByRole("button", { name: /^storefront / })
        storefront.element().focus()
        await press("{Alt>}{ArrowDown}{/Alt}")
        await expect.poll(listedProjects).toEqual(["api-service", "storefront", ...others])
        await expect.element(storefront).toHaveFocus()
        expect(scheduled.length).toBeGreaterThan(0)
        for (const callback of scheduled) callback(performance.now())
        await expect.element(storefront).toHaveFocus()
      } finally {
        frames.mockRestore()
      }
    })

    it("pins the top project with Alt and Up when nothing is pinned", async () => {
      await openWorkspace()
      await workspaceSwitcher().click()
      switchMenu()
        .getByRole("button", { name: /^storefront / })
        .element()
        .focus()

      await press("{Alt>}{ArrowUp}{/Alt}")

      await expect
        .element(switchMenu().getByRole("button", { name: "Unpin storefront" }))
        .toBeVisible()
    })

    it("pins and unpins in place when Alt and an arrow cross the rule", async () => {
      await openWorkspace()
      await workspaceSwitcher().click()
      await switchMenu().getByRole("button", { name: "Pin api-service" }).click()
      row("storefront").element().focus()

      await press("{Alt>}{ArrowUp}{/Alt}")

      await expect
        .element(switchMenu().getByRole("button", { name: "Unpin storefront" }))
        .toBeVisible()
      await expect.poll(listedProjects).toEqual(["api-service", "storefront", ...others])
      await expect.element(row("storefront")).toHaveFocus()

      await press("{Alt>}{ArrowDown}{/Alt}")

      await expect
        .element(switchMenu().getByRole("button", { name: "Pin storefront" }))
        .toBeVisible()
      await expect.poll(listedProjects).toEqual(["api-service", "storefront", ...others])
      await expect.element(row("storefront")).toHaveFocus()
    })

    it("pins a project dragged above the rule and keeps the menu open", async () => {
      await openWorkspace()
      await workspaceSwitcher().click()
      await switchMenu().getByRole("button", { name: "Pin api-service" }).click()
      const { height } = row("api-service").element().getBoundingClientRect()

      await userEvent.dragAndDrop(row("storefront"), row("api-service"), {
        targetPosition: { x: 40, y: height / 4 },
        steps: 20,
      })

      await expect.poll(listedProjects).toEqual(["storefront", "api-service", ...others])
      await expect
        .element(switchMenu().getByRole("button", { name: "Unpin storefront" }))
        .toBeInTheDocument()
      await expect.element(switchMenu()).toBeVisible()
    })

    it("keeps the focus in the menu, on the dragged project, after a drag", async () => {
      await openWorkspace()
      await workspaceSwitcher().click()
      await switchMenu().getByRole("button", { name: "Pin api-service" }).click()
      const { height } = row("api-service").element().getBoundingClientRect()

      await userEvent.dragAndDrop(row("storefront"), row("api-service"), {
        targetPosition: { x: 40, y: height / 4 },
        steps: 20,
      })

      await expect.element(row("storefront")).toHaveFocus()
    })
  })

  context("when switching to another project", () => {
    it("shows that project's terminals", async () => {
      await openWorkspace()
      await expect
        .poll(() => terminalText("Checkout implementation"))
        .toContain("~/projects/storefront")

      await switchProject("api-service")

      await expect
        .poll(() => terminalText("Checkout implementation"))
        .toContain("~/projects/api-service")
      await expect.poll(terminalsText).not.toContain("~/projects/storefront")
    })

    it("keeps each project's terminals, output, and selection separate", async () => {
      await openWorkspace()
      await terminalTab("Checkout review").click()
      await run("Checkout review", "echo storefront history")
      await sidebar()
        .getByRole("button", { name: labelled("Close ", "Build") })
        .click()
      // Its worktree holds work, so closing it asks first.
      await confirmClose()
      await expect.element(terminalTab("Build")).not.toBeInTheDocument()

      await switchProject("api-service")

      await expect.element(terminalTab("Build")).toBeVisible()
      await expectSelected("Checkout implementation")
      await expectStaysAbsent(terminalLine("storefront history"))

      await switchProject("storefront")

      await expect.element(terminalTab("Build")).not.toBeInTheDocument()
      await expectSelected("Checkout review")
      await expect.poll(() => terminalsShow("storefront history")).toBe(true)
    })
  })
})

// Presses a session row's Rename or Delete, which come in under the pointer: the row first.
const sessionAction = async (action: "Rename" | "Delete", name: string): Promise<void> => {
  await savedSession(name).hover()
  await savedSessions()
    .getByRole("button", { name: `${action} ${name}` })
    .click()
}

describe("sessions sidebar", () => {
  context("when opening the Sessions panel", () => {
    it("lists the project's saved sessions with their terminal counts", async () => {
      await openWorkspace()

      await sidebarPanel("Sessions").click()

      await expect.element(sidebar()).toHaveAccessibleName("Sessions")
      // Its line says the most pressing of what they show; the count is always in its
      // description, with their names.
      await expect
        .element(savedSessions().getByRole("button", { name: /^Open / }))
        .toHaveAccessibleDescription(/6 terminals: /)
      // The sample workspace has one session, and it is the one shown.
      await expect
        .element(savedSessions().getByRole("button", { name: /^Open / }))
        .toHaveAttribute("aria-current", "true")
      await expect.element(terminalTab("Runtime")).not.toBeInTheDocument()
      // A project's last session can't be deleted.
      await expect
        .element(savedSessions().getByRole("button", { name: /^Delete / }))
        .not.toBeInTheDocument()
    })
  })

  context("when choosing New session", () => {
    it("creates and selects an empty session in the current project", async () => {
      await openWorkspace()
      await sidebarPanel("Sessions").click()
      const original = await currentSessionName()

      await page.getByRole("button", { name: "New session" }).click()

      await expect.element(emptyWorkspace()).toBeVisible()
      await expect.element(sidebar()).toHaveAccessibleName("Terminals")
      await expect.element(sidebarPanel("Terminals")).toBeChecked()
      await expect.element(sidebar().getByRole("button", { name: "New terminal" })).toHaveFocus()
      await sidebarPanel("Sessions").click()
      const fresh = await newSessionName(original)
      await expect.poll(() => savedSessions().getByRole("listitem").elements()).toHaveLength(2)
      await expect
        .element(savedSession(fresh).getByText("0 terminals", { exact: true }))
        .toBeVisible()
      await expect.element(savedSession(original)).toHaveAccessibleDescription(/6 terminals: /)
      await expect.element(workspaceSwitcher()).toHaveTextContent("storefront")
    })
  })

  context("when pressing the new-session shortcut", () => {
    it("creates an empty session and opens the Terminals sidebar", async () => {
      await openWorkspace()
      await sidebarPanel("Terminals").click()
      await expect.element(sidebar()).not.toBeInTheDocument()
      await clickInto("Checkout implementation")

      await pressNewSession()

      await expect.element(emptyWorkspace()).toBeVisible()
      await expect.element(sidebarPanel("Terminals")).toBeChecked()
      await expect.element(sidebar()).toHaveAccessibleName("Terminals")
      await expect.element(sidebar().getByRole("button", { name: "New terminal" })).toHaveFocus()
      await sidebarPanel("Sessions").click()
      await expect.poll(() => savedSessions().getByRole("listitem").elements()).toHaveLength(2)
      await expect
        .element(savedSessions().getByRole("button").getByText("0 terminals", { exact: true }))
        .toBeVisible()
      await expect
        .element(savedSessions().getByRole("button").filter({ hasText: "0 terminals" }))
        .toHaveAttribute("aria-current", "true")
    })

    it("shows the shortcut on the New session control", async () => {
      await openWorkspace()

      await sidebarPanel("Sessions").click()

      await expect
        .element(
          page
            .getByRole("button", { name: "New session" })
            .getByText(isMac() ? "⌘ Shift N" : "Ctrl Shift N", { exact: true }),
        )
        .toBeVisible()
    })
  })

  context("when selecting a saved session", () => {
    it("switches back to its terminals with their output and drafts", async () => {
      await openWorkspace()
      await terminalTab("Checkout review").click()
      await run("Checkout review", "echo saved output")
      await typeInto("Checkout review", "echo unfinished")
      await sidebarPanel("Sessions").click()
      const original = await currentSessionName()
      await page.getByRole("button", { name: "New session" }).click()
      await expect.element(emptyWorkspace()).toBeVisible()
      await sidebarPanel("Sessions").click()

      await pickSession(original)

      // The sidebar turns to the session's terminals, to pick one from.
      await expect.element(sidebar()).toHaveAccessibleName("Terminals")
      await expect.element(terminal("Checkout review")).toBeVisible()
      await expect.poll(() => draftOf("Checkout review")).toBe("echo unfinished")
      await expect.poll(() => terminalsShow("saved output")).toBe(true)
      await expectCurrentSession(original)
    })

    it("hands the keyboard to the Terminals toggle when picked with Enter", async () => {
      await openWorkspace()
      await sidebarPanel("Sessions").click()
      const original = await currentSessionName()
      await page.getByRole("button", { name: "New session" }).click()
      await expect.element(emptyWorkspace()).toBeVisible()
      await sidebarPanel("Sessions").click()

      savedSession(original).element().focus()
      await userEvent.keyboard("{Enter}")
      await expect.element(sidebar()).toHaveAccessibleName("Terminals")
      await expect.element(sidebarPanel("Terminals")).toHaveFocus()
    })

    it("keeps a new session's terminals apart from the original session", async () => {
      await openWorkspace()
      await sidebarPanel("Sessions").click()
      const original = await currentSessionName()
      await page.getByRole("button", { name: "New session" }).click()
      await expect.element(emptyWorkspace()).toBeVisible()
      await sidebar().getByRole("button", { name: "New terminal" }).click()
      await expect.element(commandInput(newTerminalName)).toHaveFocus()
      await typeInto(newTerminalName, "new draft")

      await sidebarPanel("Sessions").click()
      const fresh = await newSessionName(original)
      await pickSession(original)
      await expect.element(terminal("Checkout implementation")).toBeVisible()
      await expectStaysAbsent(terminal(newTerminalName))
      await sidebarPanel("Sessions").click()
      await expect
        .element(savedSession(fresh).getByText("1 terminal", { exact: true }))
        .toBeVisible()

      await pickSession(fresh)
      await expect.poll(() => draftOf(newTerminalName)).toBe("new draft")
    })

    it("restores the terminal and view each session last had selected", async () => {
      await openWorkspace()
      await chooseView("Grid")
      await terminalTab("Tests").click()
      await sidebarPanel("Sessions").click()
      const original = await currentSessionName()
      await page.getByRole("button", { name: "New session" }).click()
      await expect.element(emptyWorkspace()).toBeVisible()
      await sidebarPanel("Sessions").click()
      const fresh = await newSessionName(original)
      await chooseView("Canvas")

      await pickSession(original)

      await expect.element(view("Grid")).toBeChecked()
      await expect.element(sidebar()).toHaveAccessibleName("Terminals")
      await expectSelected("Tests")

      await sidebarPanel("Sessions").click()
      await pickSession(fresh)

      await expect.element(view("Canvas")).toBeChecked()
      await expect.element(emptyWorkspace()).toBeVisible()
    })
  })

  context("when switching projects after creating a session", () => {
    it("lists only that project's sessions and returns to the last active one", async () => {
      await openWorkspace()
      await sidebarPanel("Sessions").click()
      const original = await currentSessionName()
      await page.getByRole("button", { name: "New session" }).click()
      await expect.element(emptyWorkspace()).toBeVisible()
      await sidebarPanel("Sessions").click()
      const fresh = await newSessionName(original)

      await switchProject("api-service")

      await expect.poll(() => savedSessions().getByRole("listitem").elements()).toHaveLength(1)
      await expectStaysAbsent(savedSession(fresh))
      await expect.element(terminal("Checkout implementation")).toBeVisible()

      await switchProject("storefront")

      await expectCurrentSession(fresh)
      await expect.element(savedSession(original)).toBeVisible()
      await expect.element(emptyWorkspace()).toBeVisible()
    })
  })

  context("when renaming a session", () => {
    it("saves the name typed in its row on Enter", async () => {
      await openWorkspace()
      await sidebarPanel("Sessions").click()
      const original = await currentSessionName()

      await sessionAction("Rename", original)
      const field = savedSessions().getByRole("textbox", { name: `Rename ${original}` })
      await expect.element(field).toHaveFocus()
      await userEvent.fill(field, "Checkout work")
      await press("{Enter}")

      await expectCurrentSession("Checkout work")
      await expect.element(field).not.toBeInTheDocument()
    })

    it("keeps the old name on Escape", async () => {
      await openWorkspace()
      await sidebarPanel("Sessions").click()
      const original = await currentSessionName()

      await savedSession(original).dblClick()
      const field = savedSessions().getByRole("textbox", { name: `Rename ${original}` })
      await expect.element(field).toHaveFocus()
      await userEvent.fill(field, "Something else")
      await press("{Escape}")

      await expectCurrentSession(original)
    })
  })

  context("when deleting a session", () => {
    it("deletes an empty one at once", async () => {
      await openWorkspace()
      await sidebarPanel("Sessions").click()
      const original = await currentSessionName()
      await page.getByRole("button", { name: "New session" }).click()
      await sidebarPanel("Sessions").click()
      const fresh = await newSessionName(original)

      await sessionAction("Delete", fresh)

      await expect.poll(() => savedSessions().getByRole("listitem").elements()).toHaveLength(1)
      await expectCurrentSession(original)
      await expect.element(terminal("Checkout implementation")).toBeVisible()
    })

    it("asks first when it has terminals, and closes them", async () => {
      await openWorkspace()
      await sidebarPanel("Sessions").click()
      const original = await currentSessionName()
      await page.getByRole("button", { name: "New session" }).click()
      await sidebarPanel("Sessions").click()
      const fresh = await newSessionName(original)

      await sessionAction("Delete", original)
      const dialog = page.getByRole("alertdialog", { name: "Delete this session?" })
      await expect.element(dialog).toBeVisible()
      await expect
        .element(
          dialog.getByText("Its 6 terminals close. You can bring them back from History.", {
            exact: true,
          }),
        )
        .toBeVisible()
      await dialog.getByRole("button", { name: "Delete session" }).click()

      await expect.poll(() => savedSessions().getByRole("listitem").elements()).toHaveLength(1)
      await expectCurrentSession(fresh)
      await expectStaysAbsent(savedSession(original))
    })

    it("keeps it when the person cancels", async () => {
      await openWorkspace()
      await sidebarPanel("Sessions").click()
      const original = await currentSessionName()
      await page.getByRole("button", { name: "New session" }).click()
      await sidebarPanel("Sessions").click()
      await newSessionName(original)

      await sessionAction("Delete", original)
      const dialog = page.getByRole("alertdialog", { name: "Delete this session?" })
      await dialog.getByRole("button", { name: "Cancel" }).click()

      await expect.element(dialog).not.toBeInTheDocument()
      await expect.poll(() => savedSessions().getByRole("listitem").elements()).toHaveLength(2)
    })
  })

  context("when reordering sessions", () => {
    const listedSessions = (): string[] =>
      savedSessions()
        .getByRole("button", { name: /^Open / })
        .elements()
        .map((entry) => entry.getAttribute("aria-label")!.replace(/^Open /, ""))

    it("moves the focused session with Space and the arrows, and keeps the focus on it", async () => {
      await openWorkspace()
      await sidebarPanel("Sessions").click()
      const original = await currentSessionName()
      await page.getByRole("button", { name: "New session" }).click()
      await sidebarPanel("Sessions").click()
      const fresh = await newSessionName(original)
      expect(listedSessions()).toEqual([fresh, original])

      savedSession(fresh).element().focus()
      await press(" ")
      await press("{ArrowDown}")
      await press(" ")

      await expect.poll(listedSessions).toEqual([original, fresh])
      await expect.element(savedSession(fresh)).toHaveFocus()
      await expectCurrentSession(fresh)
    })
  })

  context("when choosing Browse sessions in an empty session", () => {
    it("opens the Sessions sidebar", async () => {
      await openWorkspace()
      await pressNewSession()
      await expect.element(emptyWorkspace()).toBeVisible()
      await sidebarPanel("Terminals").click()
      await expect.element(sidebar()).not.toBeInTheDocument()

      await page.getByRole("button", { name: "Browse sessions" }).click()

      await expect.element(sidebar()).toHaveAccessibleName("Sessions")
      await expect.element(sidebarPanel("Sessions")).toBeChecked()
    })
  })
})

// A real viewport resize; it persists across tests in this file, so each test restores it.
const phone = (): Promise<void> => page.viewport(390, 800)

describe("narrow screens", () => {
  afterEach(async () => {
    await page.viewport(1440, 900)
  })

  context("when the workspace opens on a phone", () => {
    it("shows the sidebar, its home there, in the workspace's place below the header", async () => {
      await phone()
      await openWorkspace()

      await expect.element(sidebar()).toHaveAccessibleName("Terminals")
      await expect.element(sidebarPanel("Terminals")).toBeChecked()
      // It is the home there, with no × to hide it.
      expect(sidebar().getByRole("button", { name: "Hide terminals" }).query()).toBeNull()
      // Nothing dims or covers the header: the panel runs from the rail to the screen's edge.
      const rail = page.getByRole("radiogroup", { name: "Sidebar actions" }).element()
      const panel = sidebar().element().getBoundingClientRect()
      const header = document.querySelector(".app-header")!.getBoundingClientRect()
      expect(panel.top).toBeGreaterThanOrEqual(header.bottom)
      expect(Math.round(panel.left)).toBe(Math.round(rail.getBoundingClientRect().right))
      expect(Math.round(panel.right)).toBe(document.documentElement.clientWidth)
      expect(document.querySelector(".sidebar-scrim, [role=dialog]")).toBeNull()
    })

    it("keeps the header actions on screen", async () => {
      await phone()
      await openWorkspace()

      // No view switch: a phone shows Focus alone; and no Zen, its screen being the terminal.
      await expect.element(viewSwitcher()).not.toBeInTheDocument()
      expect(page.getByRole("button", { name: "Enter Zen mode" }).query()).toBeNull()
      const actions = [
        workspaceSwitcher(),
        page.getByRole("button", { name: "Find a terminal" }),
        page.getByRole("button", { name: "Workspace preferences" }),
      ]
      for (const action of actions) {
        // eslint-disable-next-line no-await-in-loop -- Checks each header action in turn.
        await expect.element(action).toBeVisible()
      }
      for (const action of actions) {
        const box = action.element().getBoundingClientRect()
        expect(box.left).toBeGreaterThanOrEqual(0)
        expect(box.right).toBeLessThanOrEqual(window.innerWidth)
      }
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth)
    })
  })

  context("when pressing the new-terminal shortcut on a phone", () => {
    it("keeps the sidebar closed so the new terminal is visible and focused", async () => {
      await phone()
      await openWorkspace()
      await sidebar()
        .getByRole("button", { name: labelled("Select ", "Checkout implementation") })
        .click()
      await clickInto("Checkout implementation")

      await pressShortcut("newTerminal")

      await expect.element(terminal(newTerminalName)).toBeVisible()
      await expectStaysAbsent(sidebar())
      await expect.element(commandInput(newTerminalName)).toHaveFocus()
    })
  })

  context("when a toggle on a phone's rail is moved with Alt and the arrows", () => {
    it("keeps the focus on the toggle", async () => {
      await phone()
      await openWorkspace()
      const toggles = page.getByRole("radiogroup", { name: "Sidebar actions" }).getByRole("radio")
      const place = () => toggles.elements().findIndex((toggle) => toggle.id === "terminals-toggle")
      expect(place()).toBe(0)

      toggles.first().element().focus()
      await press("{Alt>}{ArrowDown}{/Alt}")

      await expect.poll(place).toBe(1)
      await expect.poll(() => document.activeElement?.id).toBe("terminals-toggle")
      await expectStaysTrue(
        () => document.activeElement?.id === "terminals-toggle",
        "focus on the moved toggle",
      )
    })
  })

  context("when choosing from the sidebar on a phone", () => {
    it("opens what was chosen in the sidebar's place, and the rail brings the sidebar back", async () => {
      await phone()
      await openWorkspace()

      await sidebar()
        .getByRole("button", { name: labelled("Select ", "Runtime") })
        .click()

      await expect.element(terminal("Runtime")).toBeVisible()
      await expectStaysAbsent(sidebar())
      await expect.element(sidebarPanel("Terminals")).not.toBeChecked()

      await sidebarPanel("Terminals").click()
      await expect.element(sidebar()).toHaveAccessibleName("Terminals")
      // The terminal stays laid out behind it, out of sight and out of reach.
      await expect.element(terminal("Runtime")).not.toBeInTheDocument()
    })

    it("lists saved sessions and creates new ones in the Sessions panel", async () => {
      await phone()
      await openWorkspace()

      await sidebarPanel("Sessions").click()

      await expect.element(sidebar()).toHaveAccessibleName("Sessions")
      await expect.element(sidebar().getByRole("list", { name: "Saved sessions" })).toBeVisible()
      const original = await currentSessionName()

      await sidebar().getByRole("button", { name: "New session" }).click()

      await expect.element(sidebar()).toHaveAccessibleName("Terminals")
      await expect.element(sidebar().getByRole("button", { name: "New terminal" })).toHaveFocus()
      await escapeFrom(sidebar())
      await expectStaysAbsent(sidebar())
      await pressShortcut("sessions")
      await expect.element(sidebar()).toHaveAccessibleName("Sessions")
      const fresh = await newSessionName(original)
      await expect.poll(() => savedSessions().getByRole("listitem").elements()).toHaveLength(2)
      await expect
        .element(savedSession(fresh).getByText("0 terminals", { exact: true }))
        .toBeVisible()

      // A session picked there turns the sidebar, still on screen, to its terminals.
      await pickSession(original)
      await expect.element(sidebar()).toHaveAccessibleName("Terminals")
      await expect
        .element(sidebar().getByRole("button", { name: labelled("Select ", "Runtime") }))
        .toBeVisible()
    })
  })
})

import { demoGpuBox, demoVpsMachine } from "@novadeck/demo/machines"
import { page, userEvent } from "vitest/browser"

import { awayProjects, listMachines } from "../support/backend"
import { newTerminalButton } from "../support/terminals"
import { openWorkspace, sidebar } from "../support/workspace"
import { context, describe, expect, it } from "../test"

// With Machines on, "+ Terminal" offers every machine the demo lists.
const vps = demoVpsMachine

const openWithMachines = async (on = true) => {
  localStorage.setItem("novadeck.preferences", JSON.stringify({ machines: on }))
  await openWorkspace()
}
const switcher = () => page.getByRole("button", { name: "Switch workspace" })
const awayRow = (id: string) => document.querySelector<HTMLElement>(`[data-away-project="${id}"]`)

const machinesButton = () =>
  sidebar().getByRole("button", { name: "Choose the machine for a new terminal" })
const menuItem = (name: RegExp) => page.getByRole("menuitem", { name })
const textOf = (name: RegExp) => () => menuItem(name).element().textContent
const tabCount = () => document.querySelectorAll("#terminal-sidebar .terminal-tab").length

// The badged icons and header marks on screen for a machine, and whether each can be reached.
const badges = (machine: string) => [
  ...document.querySelectorAll<HTMLElement>(
    `#terminal-sidebar .machine-icon[data-machine="${machine}"]`,
  ),
]
const headerMark = (machine: string) =>
  document.querySelector<HTMLElement>(`[data-terminal-machine="${machine}"]`)
// The selected tab's machine, as its icon says; undefined where it runs here.
const selectedMachine = () =>
  document.querySelector<HTMLElement>(`#terminal-sidebar [data-selected="true"] .machine-icon`)
    ?.dataset.machine

/** Opens a terminal on `name` from "+ Terminal"'s menu. */
const openOn = async (name: RegExp) => {
  await machinesButton().click()
  await menuItem(name).click()
}

describe("Terminals on other machines", () => {
  context("while the backend lists no other machine", () => {
    it("leaves + Terminal on its own, with no menu and no marks", async () => {
      await openWithMachines()
      await expect.element(newTerminalButton()).toBeVisible()
      await expect.element(machinesButton()).not.toBeInTheDocument()
      expect(document.querySelector(".machine-icon")).toBeNull()
    })
  })

  context("with the Machines switch off", () => {
    it("shows one machine's worth, whatever the backend lists", async () => {
      await openWithMachines(false)
      listMachines([vps])
      awayProjects(vps.id, [{ id: "away-api", name: "api" }])
      await expect.element(newTerminalButton()).toBeVisible()
      await expect.element(machinesButton()).not.toBeInTheDocument()
      await switcher().click()
      await expect.poll(() => document.querySelector(".workspace-switcher-project")).not.toBeNull()
      expect(awayRow("away-api")).toBeNull()
    })
  })

  context("once it lists one", () => {
    it("offers this computer and the other machine, and opens a terminal there", async () => {
      await openWithMachines()
      listMachines([vps])
      await machinesButton().click()
      await expect.poll(textOf(/^laptop/)).toContain("this computer")
      await expect.element(menuItem(/^vps/)).toBeVisible()
      await menuItem(/^vps/).click()
      await expect.poll(() => badges("vps").length).toBe(1)
      await expect.poll(() => headerMark("vps")?.textContent).toBe("on vps")
      expect(badges("vps")[0]!.dataset.reachable).toBe("true")
    })

    it("opens the next terminal beside the selected one, on its machine", async () => {
      await openWithMachines()
      listMachines([vps])
      await openOn(/^vps/)
      await expect.poll(selectedMachine).toBe("vps")
      // The button, not the shortcut, whose keys differ on a Mac: both open the same default.
      await newTerminalButton().click()
      await expect.poll(() => badges("vps").length).toBe(2)
      // Picking this computer opens one here, unmarked, whatever is selected.
      await expect.poll(selectedMachine).toBe("vps")
      const tabs = tabCount()
      await openOn(/^laptop/)
      await expect.poll(tabCount).toBe(tabs + 1)
      expect(selectedMachine()).toBeUndefined()
      expect(badges("vps")).toHaveLength(2)
    })

    it("says so where that machine can't be reached, and opens new terminals here", async () => {
      await openWithMachines()
      listMachines([vps])
      await openOn(/^vps/)
      await expect.poll(() => badges("vps").length).toBe(1)
      listMachines([{ ...vps, state: "unreachable" }])
      await expect.poll(() => badges("vps")[0]?.dataset.reachable).toBe("false")
      await expect.poll(() => headerMark("vps")?.dataset.reachable).toBe("false")
      await machinesButton().click()
      await expect.element(menuItem(/^vps/)).toHaveAttribute("data-disabled")
      await expect.poll(textOf(/^vps/)).toContain("can't reach")
      await userEvent.keyboard("{Escape}")
      const tabs = tabCount()
      await newTerminalButton().click()
      await expect.poll(tabCount).toBe(tabs + 1)
      expect(selectedMachine()).toBeUndefined()
      expect(badges("vps")).toHaveLength(1)
    })
  })

  context("while a machine needs an update", () => {
    it("greys it in the menu with why, and its terminals' headers say where to update", async () => {
      await openWithMachines()
      listMachines([vps, demoGpuBox])
      await openOn(/^vps/)
      await expect.poll(() => badges("vps").length).toBe(1)
      listMachines([{ ...vps, state: "incompatible", update: "there" }, demoGpuBox])
      await expect.poll(() => headerMark("vps")?.dataset.reachable).toBe("false")
      await machinesButton().click()
      await expect.element(menuItem(/^vps/)).toHaveAttribute("data-disabled")
      await expect.poll(textOf(/^vps/)).toContain("needs an update")
      await expect.element(menuItem(/^gpu-box/)).not.toHaveAttribute("data-disabled")
    })
  })

  context("while a machine can't be reached", () => {
    it("lists its kept projects greyed in the switcher, until it lists them itself", async () => {
      await openWithMachines()
      listMachines([{ ...vps, state: "unreachable" }])
      awayProjects(vps.id, [{ id: "away-api", name: "api" }])
      await switcher().click()
      await expect.poll(() => awayRow("away-api")?.textContent).toContain("api")
      expect(awayRow("away-api")?.textContent).toContain("on vps · can't be reached")
      expect(awayRow("away-api")?.getAttribute("aria-disabled")).toBe("true")
      awayProjects(vps.id, [])
      await expect.poll(() => awayRow("away-api")).toBeNull()
    })
  })
})

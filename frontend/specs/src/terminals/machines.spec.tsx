import { page, userEvent } from "vitest/browser"

import { listMachines } from "../support/backend"
import { newTerminalButton } from "../support/terminals"
import { openWorkspace, sidebar } from "../support/workspace"
import { context, describe, expect, it } from "../test"

// Terminals on other machines (machines.ts): no runner lists any yet, so the demo lists them as a
// spec asks. "+ Terminal" then gets a menu of them, and a terminal that runs on one carries a
// server in its icon's corner and says "on <machine>" in its header.

const vps = { name: "vps", reachable: true }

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
      await openWorkspace()
      await expect.element(newTerminalButton()).toBeVisible()
      await expect.element(machinesButton()).not.toBeInTheDocument()
      expect(document.querySelector(".machine-icon")).toBeNull()
    })
  })

  context("once it lists one", () => {
    it("offers this computer and the other machine, and opens a terminal there", async () => {
      await openWorkspace()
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
      await openWorkspace()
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
      await openWorkspace()
      listMachines([vps])
      await openOn(/^vps/)
      await expect.poll(() => badges("vps").length).toBe(1)
      listMachines([{ ...vps, reachable: false }])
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
})

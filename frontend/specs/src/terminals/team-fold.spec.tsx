import { page, userEvent } from "vitest/browser"

import { windowMenu } from "../support/companions"
import { pressShortcut } from "../support/keyboard"
import { openMessagesDemo } from "../support/messages"
import { tabDescription, terminalTab } from "../support/workspace"
import { describe, expect, it } from "../test"

// In the messages demo, Checkout implementation leads Checkout review; Dev server is in no team.
const lead = "Checkout implementation"
const worker = "Checkout review"

// A tab found by its name in the page, as one folded out of the list is out of the
// accessibility tree too.
const tabOf = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("[data-terminal-tab-id]")].find((tab) =>
    tab
      .querySelector(".sidebar-item-select")
      ?.getAttribute("aria-label")
      ?.startsWith(`Select ${name}`),
  )!
const foldOf = (name: string) => tabOf(name).getAttribute("data-team-fold")
const laidOut = (name: string) => tabOf(name).getClientRects().length > 0
const gutterElement = () => document.querySelector<HTMLElement>("[data-team-wire-gutter]")
const shape = () => document.querySelector<HTMLElement>(".team-wire-shape")
const rows = () => tabOf(lead).querySelector<HTMLElement>("[data-team-fold-rows]")
const rowOf = (id: string) => rows()?.querySelector<HTMLElement>(`[data-team-fold-row="${id}"]`)
const segmentFaded = () => {
  const segment = shape()?.querySelector(".team-wire-segment")
  return segment ? getComputedStyle(segment).opacity === "0" : true
}

// Points at the gutter beside the lead's tab, as a person does on purpose, then away.
const pointBeside = async () => {
  await expect.poll(gutterElement).not.toBeNull()
  await userEvent.hover(gutterElement()!)
}
const pointAway = async () => userEvent.hover(terminalTab("Dev server"))

describe("Folding a lead's teammates out of the list", () => {
  it("leaves every teammate a top-level tab until the person folds", async () => {
    await openMessagesDemo()
    await terminalTab("Dev server").click()
    await expect.poll(() => foldOf(worker)).toBe("shown")
    expect(laidOut(worker)).toBe(true)
    expect(foldOf(lead)).toBeNull()
    expect(rows()).toBeNull()
  })

  it("arms only from the gutter beside the lead's tab, never from the tab itself", async () => {
    await openMessagesDemo()
    await terminalTab("Dev server").click()
    await userEvent.hover(terminalTab(lead))
    await expect.poll(() => shape()?.hasAttribute("data-armed")).toBe(false)
    expect(foldOf(worker)).toBe("shown")
    // The gutter ends where the tab begins.
    await expect.poll(gutterElement).not.toBeNull()
    const zone = gutterElement()!.getBoundingClientRect()
    expect(Math.round(zone.right)).toBe(Math.round(tabOf(lead).getBoundingClientRect().left))
    await pointBeside()
    await expect.poll(() => shape()?.hasAttribute("data-armed")).toBe(true)
    // Its teammates show what a click does.
    expect(foldOf(worker)).toBe("preview")
    await pointAway()
    await expect.poll(() => foldOf(worker)).toBe("shown")
  })

  it("folds them on a click there, keeping the lead's cursor, and lists them under the lead", async () => {
    await openMessagesDemo()
    await terminalTab("Dev server").click()
    await pointBeside()
    await userEvent.click(gutterElement()!)
    await expect.poll(() => laidOut(worker)).toBe(false)
    expect(foldOf(worker)).toBe("away")
    // The wire is its lead's cursor alone; the hover waits for the pointer to leave.
    expect(document.querySelectorAll(".team-wire-tap")).toHaveLength(0)
    expect(document.querySelectorAll(".team-wire-cursor")).toHaveLength(1)
    expect(shape()?.hasAttribute("data-armed")).toBe(false)
    // The lead's tab grows a row for the teammate, with what it needs of the person.
    await expect.poll(rows).not.toBeNull()
    const row = rowOf(tabOf(worker).getAttribute("data-terminal-tab-id")!)!
    expect(row.textContent).toContain(worker)
    expect(row.querySelector(".need-mark[data-need='unblock']")).not.toBeNull()
    // Its wire fades out; the cursor stays.
    expect(shape()?.hasAttribute("data-faded")).toBe(true)
    await expect.poll(segmentFaded).toBe(true)
    expect(tabDescription(lead)).toMatch(
      /Its teammate is folded out of this list\. Runs on Opus 5\.5$/,
    )
  })

  it("shows them again from the gutter, which ties a ghost wire to the lead's rows, and fades the wire in", async () => {
    await openMessagesDemo()
    await terminalTab("Dev server").click()
    await pointBeside()
    await userEvent.click(gutterElement()!)
    await expect.poll(() => laidOut(worker)).toBe(false)
    await pointAway()
    await pointBeside()
    // A ghost tick into each row the lead holds for a teammate, at the row's middle.
    await expect.poll(() => document.querySelectorAll(".team-wire-ghost-tap").length).toBe(1)
    const tick = document
      .querySelector<HTMLElement>(".team-wire-ghost-tap")!
      .getBoundingClientRect()
    const row = rows()!.querySelector(".team-fold-row")!.getBoundingClientRect()
    expect(Math.abs(tick.top - (row.top + row.height / 2))).toBeLessThanOrEqual(1)
    // It ends on the lead's tab's edge, drawing nothing over the tab.
    expect(Math.round(tick.right)).toBe(Math.round(tabOf(lead).getBoundingClientRect().left))
    await userEvent.click(gutterElement()!)
    await expect.poll(() => laidOut(worker)).toBe(true)
    expect(rows()).toBeNull()
    expect(shape()?.hasAttribute("data-faded")).toBe(false)
    await expect.poll(segmentFaded).toBe(false)
  })

  it("goes to a folded teammate from its row, which shows its tab in place while there", async () => {
    await openMessagesDemo()
    await terminalTab("Dev server").click()
    await pointBeside()
    await userEvent.click(gutterElement()!)
    await expect.poll(rows).not.toBeNull()
    const id = tabOf(worker).getAttribute("data-terminal-tab-id")!
    await userEvent.click(rowOf(id)!)
    await expect.poll(() => tabOf(worker).getAttribute("data-selected")).toBe("true")
    expect(laidOut(worker)).toBe(true)
    expect(rowOf(id)!.hasAttribute("data-selected")).toBe(true)
    // Focus follows the teammate into its terminal, as a click on its tab sends it, never
    // resting on the lead's button.
    await expect
      .poll(() => document.activeElement?.getAttribute("aria-label") ?? "")
      .toBe(`Input for ${worker}`)
    // The lead isn't selected by it, and its tie to the teammate shows while there.
    expect(tabOf(lead).getAttribute("data-selected")).toBe("false")
    expect(shape()?.hasAttribute("data-faded")).toBe(false)
  })

  it("folds and shows them from the lead's menu, the keyboard's way", async () => {
    await openMessagesDemo()
    await terminalTab("Dev server").click()
    let menu = await windowMenu(lead)
    await menu.getByRole("menuitem", { name: "Fold 1 teammate", exact: true }).click()
    await expect.poll(() => laidOut(worker)).toBe(false)
    menu = await windowMenu(lead)
    await menu.getByRole("menuitem", { name: "Show 1 teammate", exact: true }).click()
    await expect.poll(() => laidOut(worker)).toBe(true)
    // A teammate, and a terminal in no team, offer no fold.
    menu = await windowMenu(worker)
    await expect.element(menu.getByRole("menuitem", { name: /teammate/ })).not.toBeInTheDocument()
    await userEvent.keyboard("{Escape}")
  })

  it("shows a folded teammate in its place while the person is on it", async () => {
    await openMessagesDemo()
    await terminalTab(worker).click()
    const menu = await windowMenu(lead)
    await menu.getByRole("menuitem", { name: "Fold 1 teammate", exact: true }).click()
    // It's selected, so it stays until the person moves on.
    await expect.poll(() => foldOf(worker)).toBe("shown")
    expect(laidOut(worker)).toBe(true)
    await terminalTab("Dev server").click()
    await expect.poll(() => laidOut(worker)).toBe(false)
  })

  it("ends what pointing armed when the gutter goes away under the pointer", async () => {
    await openMessagesDemo()
    await terminalTab("Dev server").click()
    await pointBeside()
    await expect.poll(() => foldOf(worker)).toBe("preview")
    // Hiding the sidebar takes the gutter away with no leave heard. Its shortcut is the
    // platform's: ⌘⇧E on a Mac, where Ctrl+Shift+E does nothing.
    await pressShortcut("terminals")
    await expect.poll(gutterElement).toBeNull()
    // The pointer moves on to the header while it's hidden, then the sidebar comes back.
    await userEvent.hover(page.getByRole("radiogroup", { name: "Workspace layout" }))
    await pressShortcut("terminals")
    await expect.poll(gutterElement).not.toBeNull()
    await expect.poll(() => foldOf(worker)).toBe("shown")
    expect(shape()?.hasAttribute("data-armed")).toBe(false)
  })

  it("unrolls a team once as it comes back, not again when its tabs mount later", async () => {
    await openMessagesDemo()
    await terminalTab("Dev server").click()
    const menu = await windowMenu(lead)
    await menu.getByRole("menuitem", { name: "Fold 1 teammate", exact: true }).click()
    await expect.poll(() => laidOut(worker)).toBe(false)
    const again = await windowMenu(lead)
    await again.getByRole("menuitem", { name: "Show 1 teammate", exact: true }).click()
    await expect.poll(() => foldOf(worker)).toBe("unfolding")
    await expect.poll(() => foldOf(worker), { timeout: 3000 }).toBe("shown")
  })

  it("keeps a folded lead's team right after it through drags, on screen and on unfold", async () => {
    await openMessagesDemo()
    await terminalTab("Dev server").click()
    let menu = await windowMenu(lead)
    await menu.getByRole("menuitem", { name: "Fold 1 teammate", exact: true }).click()
    await expect.poll(() => laidOut(worker)).toBe(false)
    // The order on screen, every tab, folded away or not.
    const onScreen = () =>
      [...document.querySelectorAll<HTMLElement>("[data-terminal-tab-id]")].map(
        (tab) => tab.querySelector("strong")?.textContent,
      )
    const afterLead = () => onScreen().indexOf(worker) - onScreen().indexOf(lead)
    // In several moves, as a person drags: dnd-kit may not hear a single one before the release.
    const steps = { steps: 12 }
    await userEvent.dragAndDrop(terminalTab(lead), terminalTab("Runtime"), steps)
    await expect.poll(afterLead).toBe(1)
    await userEvent.dragAndDrop(terminalTab(lead), terminalTab("Dev server"), steps)
    await expect.poll(afterLead).toBe(1)
    menu = await windowMenu(lead)
    await menu.getByRole("menuitem", { name: "Show 1 teammate", exact: true }).click()
    await expect.poll(() => laidOut(worker)).toBe(true)
    expect(afterLead()).toBe(1)
  })
})

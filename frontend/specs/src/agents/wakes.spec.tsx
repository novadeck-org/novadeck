import { page } from "vitest/browser"

import { wakes } from "../support/backend"
import { openWorkspace, press } from "../support/workspace"
import { describe, expect, it } from "../test"

// Novadeck opened again soon after it stopped: it asks which of the agents it cut short carry on.

const moth = "storefront-initial-01"
const crow = "storefront-initial-04"
const asking = (name: RegExp) => page.getByRole("alertdialog", { name })
const several = () => asking(/^Wake these agents\?$/)

describe("The agents a stop cut short", () => {
  it("wakes the one agent the person says yes to", async () => {
    await openWorkspace("/")
    wakes.ask([{ terminalId: moth, why: "running" }])
    const question = asking(/^Wake this agent\?$/)
    await expect.element(question.getByText("@moth")).toBeVisible()
    await expect.element(question).toHaveAccessibleDescription(/in the middle of its turn/)
    await expect.element(question).toHaveAccessibleDescription(/uses tokens/)
    expect(question.getByRole("checkbox").elements()).toHaveLength(0)
    const wake = question.getByRole("button", { name: "Wake agent", exact: true })
    await expect.element(wake).toBeEnabled()
    await wake.click()
    expect(wakes.answers()).toEqual([{ terminalIds: [moth], wake: true }])
  })

  it("takes focus on Wake, so Enter wakes, but not one typed ahead", async () => {
    await openWorkspace("/")
    wakes.ask([
      { terminalId: moth, why: "running" },
      { terminalId: crow, why: "messages" },
    ])
    const wake = several().getByRole("button", { name: "Wake all 2", exact: true })
    await expect.element(wake).toHaveFocus()
    await press("{Enter}")
    expect(wakes.answers()).toEqual([])
    await expect.element(wake).toBeEnabled()
    await expect.element(wake).toHaveFocus()
    await press("{Enter}")
    expect(wakes.answers()).toEqual([{ terminalIds: [moth, crow], wake: true }])
  })

  it("wakes those ticked and leaves the rest asleep", async () => {
    await openWorkspace("/")
    wakes.ask([
      { terminalId: moth, why: "running" },
      { terminalId: crow, why: "messages" },
    ])
    await several().getByRole("checkbox").nth(1).click()
    const wake = several().getByRole("button", { name: "Wake 1", exact: true })
    await expect.element(wake).toBeEnabled()
    await wake.click()
    expect(wakes.answers()).toEqual([
      { terminalIds: [moth], wake: true },
      { terminalIds: [crow], wake: false },
    ])
  })

  it("can wake the last one asked about, though it was unticked among several", async () => {
    await openWorkspace("/")
    wakes.ask([
      { terminalId: moth, why: "running" },
      { terminalId: crow, why: "messages" },
    ])
    await several().getByRole("checkbox").nth(1).click()
    wakes.ask([{ terminalId: crow, why: "messages" }])
    const question = asking(/^Wake this agent\?$/)
    await expect.element(question).toHaveAccessibleDescription(/before it read its messages/)
    const wake = question.getByRole("button", { name: "Wake agent", exact: true })
    await expect.element(wake).toBeEnabled()
    await wake.click()
    expect(wakes.answers()).toEqual([{ terminalIds: [crow], wake: true }])
  })

  it("leaves them all asleep on Escape", async () => {
    await openWorkspace("/")
    wakes.ask([
      { terminalId: moth, why: "running" },
      { terminalId: crow, why: "waking" },
    ])
    await expect.element(several()).toBeVisible()
    await press("{Escape}")
    expect(wakes.answers()).toEqual([{ terminalIds: [moth, crow], wake: false }])
  })
})

import { page } from "vitest/browser"

import { offerComputer, holdComputer } from "../support/backend"
import { closePreferences, openPreferencesOn, preferencesDialog } from "../support/keyboard"
import { chooseView, openWorkspace } from "../support/workspace"
import { describe, expect, it } from "../test"

const toggle = () => preferencesDialog().getByRole("switch", { name: "Computer use" })
const stop = () => page.getByRole("button", { name: "Stop", exact: true })
const active = () => page.getByRole("status").filter({ hasText: "@moth is using your computer" })

describe("computer use", () => {
  it("starts off under Agents on stable builds and can still be turned off when unavailable", async () => {
    await openWorkspace("/?computer=on&update=ready")
    await openPreferencesOn("Agents")
    await expect.element(toggle()).toBeVisible()
    await expect
      .element(toggle())
      .toHaveAccessibleDescription(/screenshots of your whole screen go to its model provider/)
    await expect.element(toggle()).not.toBeChecked()
    offerComputer(false)
    await expect.element(toggle()).not.toBeInTheDocument()
    offerComputer(true)
    await toggle().click()
    await expect.element(toggle()).toBeChecked()
    offerComputer(false)
    await expect.element(toggle()).toBeChecked()
    await toggle().click()
    await expect.element(toggle()).not.toBeInTheDocument()
  })

  it("keeps the choice under Agents when Experimental builds are turned off", async () => {
    await openWorkspace("/?computer=on&channel=experimental")
    await openPreferencesOn("Experimental")
    await expect.element(toggle()).not.toBeInTheDocument()
    await preferencesDialog().getByRole("tab", { name: "Agents" }).click()
    await toggle().click()
    await expect.element(toggle()).toBeChecked()
    await closePreferences()
    await openPreferencesOn("About")
    const builds = preferencesDialog().getByRole("switch", { name: "Experimental builds" })
    await builds.click()
    await expect.element(builds).not.toBeChecked()
    await closePreferences()
    await openPreferencesOn("Agents")
    await expect.element(toggle()).toBeChecked()
  })

  it("keeps Stop within reach across views and in Zen", async () => {
    await openWorkspace("/?computer=on")
    holdComputer()
    await chooseView("Focus")
    expect(page.getByText("Ctrl Shift F12").query()).toBeNull()
    await expect.element(active()).toBeVisible()
    await chooseView("Grid")
    await expect.element(active()).toBeVisible()
    await chooseView("Canvas")
    await expect.element(active()).toBeVisible()
    await page.getByRole("button", { name: "Enter Zen mode" }).click()
    await expect.element(active()).toBeVisible()
    await stop().click()
    await expect.element(active()).not.toBeInTheDocument()
    await expect.element(stop()).not.toBeInTheDocument()
  })

  it("keeps Stop available when the request fails", async () => {
    await openWorkspace("/?computer=on")
    holdComputer({ failOnce: true })
    await stop().click()
    await expect
      .element(active())
      .toHaveTextContent("@moth is using your computer. Couldn't stop it. Try again.")
    await stop().click()
    await expect.element(active()).not.toBeInTheDocument()
  })
})

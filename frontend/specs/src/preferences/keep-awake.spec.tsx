import { cleanup } from "vitest-browser-react"
import { page, type Locator } from "vitest/browser"

import { setAgentsWorking } from "../support/backend"
import { closePreferences, openPreferencesOn, preferencesDialog } from "../support/keyboard"
import { expectStaysAbsent, openWorkspace, press } from "../support/workspace"
import { context, describe, expect, it } from "../test"

const cup = (): Locator => page.getByRole("button", { name: "Keep awake" })
const rows = (): Locator => page.getByRole("menuitemcheckbox")
// Its name may end in the time left, as "For 1 hour 1 h left".
const row = (name: string): Locator =>
  page.getByRole("menuitemcheckbox", { name: new RegExp(`^${name}`) })
const awakeSwitch = (): Locator =>
  preferencesDialog().getByRole("switch", { name: "Keep awake while agents work" })

/** Turns Keep awake on in Preferences, as the person does, and closes it. */
const turnOn = async (): Promise<void> => {
  await openPreferencesOn("Agents")
  await awakeSwitch().click()
  await expect.element(awakeSwitch()).toHaveAttribute("aria-checked", "true")
  await closePreferences()
}

const kept = (): string | undefined => document.documentElement.dataset.keepAwakeHolding

describe("the footer's coffee cup", () => {
  it("is absent in a browser, where nothing keeps the computer awake", async () => {
    await openWorkspace()
    await expectStaysAbsent(cup())
  })

  context("in the desktop app", () => {
    it("shows only while Keep awake is on, and goes with its switch", async () => {
      await openWorkspace("/?awake=desktop")
      await expectStaysAbsent(cup())
      await turnOn()
      await expect.element(cup()).toBeVisible()
      await openPreferencesOn("Agents")
      await awakeSwitch().click()
      await closePreferences()
      await expectStaysAbsent(cup())
    })

    it("opens its menu above it, with three choices and none checked", async () => {
      await openWorkspace("/?awake=desktop")
      await turnOn()
      await cup().click()
      await expect.element(page.getByText("Keep this computer awake")).toBeVisible()
      expect(
        rows()
          .elements()
          .map((each) => each.textContent),
      ).toEqual(["For 1 hour", "For 3 hours", "Until you turn it off"])
      expect(
        rows()
          .elements()
          .map((each) => each.getAttribute("aria-checked")),
      ).toEqual(["false", "false", "false"])
    })

    it("holds as agents work with no choice, the cup quiet throughout", async () => {
      await openWorkspace("/?awake=desktop")
      await turnOn()
      await expect.poll(kept).toBe("false")
      setAgentsWorking(true)
      await expect.poll(kept).toBe("true")
      await expect.element(cup()).not.toHaveAttribute("data-chosen")
      setAgentsWorking(false)
      await expect.poll(kept).toBe("false")
    })

    it("holds whatever agents do for an hour, and shows its time left", async () => {
      await openWorkspace("/?awake=desktop")
      await turnOn()
      await cup().click()
      await row("For 1 hour").click()
      await expect.poll(kept).toBe("true")
      await expect.element(cup()).toHaveAttribute("data-chosen")
      await expect.element(cup()).toHaveAttribute("aria-label", "Keep awake")
      await cup().click()
      await expect.element(row("For 1 hour")).toHaveAttribute("aria-checked", "true")
      expect(row("For 1 hour").element().textContent).toContain("1 h left")
    })

    it("holds until it is turned off, by picking it again", async () => {
      await openWorkspace("/?awake=desktop")
      await turnOn()
      await cup().click()
      await row("Until you turn it off").click()
      await expect.poll(kept).toBe("true")
      await expect.element(cup()).toHaveAttribute("data-chosen")
      await cup().click()
      await row("Until you turn it off").click()
      await expect.poll(kept).toBe("false")
      await expect.element(cup()).not.toHaveAttribute("data-chosen")
    })

    it("keeps its choice across a reload, and forgets it with the switch", async () => {
      await openWorkspace("/?awake=desktop")
      await turnOn()
      await cup().click()
      await row("For 3 hours").click()
      // Taken before the reload, as its siblings check: a slow page can close the menu after
      // the click, and a reload meanwhile would come back to no choice.
      await expect.element(cup()).toHaveAttribute("data-chosen")
      await cleanup()
      await openWorkspace("/?awake=desktop")
      await cup().click()
      await expect.element(row("For 3 hours")).toHaveAttribute("aria-checked", "true")
      await press("{Escape}")
      await openPreferencesOn("Agents")
      await awakeSwitch().click()
      await awakeSwitch().click()
      await closePreferences()
      await expect.element(cup()).not.toHaveAttribute("data-chosen")
    })
  })
})

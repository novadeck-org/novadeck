import { page } from "vitest/browser"

import { closePreferences, openPreferencesOn, preferencesDialog } from "../support/keyboard"
import { switchProject, workspaceSwitcher } from "../support/sessions"
import { closing, coachSays } from "../support/tour"
import {
  walks,
  beginTour,
  askLine,
  answerPitch,
  allowRun,
  playUntil,
  playToClosing,
} from "../support/tour-story"
import { expectSelected, openWorkspace, sidebarPanel, view } from "../support/workspace"
import { describe, expect, it } from "../test"

describe("The tour's story", () => {
  it(
    "has Nyx's first line come a beat after the act's wipe has gone, never under it",
    walks,
    async () => {
      await openWorkspace("/?channel=experimental")
      // When the wipe last left the page, and whether it was there as the first box showed.
      let wipeGone = 0
      let shownAt = 0
      let underWipe = false
      const watch = new MutationObserver(() => {
        const wipe = document.querySelector(".tour-wipe") !== null
        if (!wipe && wipeGone === 0 && document.querySelector(".tour-print"))
          wipeGone = performance.now()
        if (wipe) wipeGone = 0
        if (
          shownAt === 0 &&
          document.querySelector('section[aria-label="Tour step"][data-shown]')
        ) {
          shownAt = performance.now()
          underWipe = wipe
        }
      })
      watch.observe(document.body, { childList: true, subtree: true, attributes: true })
      try {
        await beginTour()
        await coachSays("That's your agent. It does the work. I talk.")
      } finally {
        watch.disconnect()
      }
      expect(underWipe).toBe(false)
      expect(wipeGone).toBeGreaterThan(0)
      expect(shownAt - wipeGone).toBeGreaterThanOrEqual(450)
    },
  )

  it(
    "shows the Worktrees panel in the tour's project even with Agent worktrees off, and only there",
    walks,
    async () => {
      await openWorkspace("/?channel=experimental")
      await openPreferencesOn("Agents")
      const worktrees = preferencesDialog().getByRole("switch", { name: "Agent worktrees" })
      if ((await worktrees.element().getAttribute("aria-checked")) === "true")
        await worktrees.click()
      await expect.element(worktrees).toHaveAttribute("aria-checked", "false")
      await closePreferences()
      expect(sidebarPanel("Worktrees").query()).toBeNull()
      await beginTour()
      await allowRun()
      // The builders open their worktrees once the person picked the game: the panel is there to
      // show them.
      await playUntil(askLine)
      await answerPitch()
      await expect.poll(() => sidebarPanel("Worktrees").query(), { timeout: 15_000 }).not.toBeNull()
      await sidebarPanel("Worktrees").click()
      await expect.element(page.getByText("rules", { exact: true }).first()).toBeVisible()
      await expect.element(page.getByText("world", { exact: true }).first()).toBeVisible()
      // Another project has none, as the setting says.
      await switchProject("storefront")
      await expect.poll(() => sidebarPanel("Worktrees").query()).toBeNull()
    },
  )

  it(
    "plays from the agent's start to its closing card, the person's answers and yes included",
    walks,
    async () => {
      await playToClosing()
      // The tour is the person's now: the card offers a way on, and to remove the project. The
      // demo has no folder picker to open a project with, so it offers none.
      expect(closing().getByRole("button", { name: "Open your own project" }).query()).toBeNull()
      await closing().getByRole("button", { name: "Remove the Tour project" }).click()
      await expect.poll(() => workspaceSwitcher().element().textContent ?? "").not.toContain("Tour")
      expect(closing().getByRole("button", { name: "Remove the Tour project" }).query()).toBeNull()
      await closing().getByRole("button", { name: "Close" }).click()
      await expect.element(closing()).not.toBeInTheDocument()
    },
  )

  it(
    "keeps the project by itself as the story ends, says why where that fails with another try, and Keep building lands on the lead in Focus",
    walks,
    async () => {
      await playToClosing("/?channel=experimental&tourKeep=fails")
      await expect
        .poll(() => closing().query()?.textContent ?? "", { timeout: 10_000 })
        .toContain("Novadeck couldn't keep the project: AGENTS.md can't be written in this folder.")
      await closing().getByRole("button", { name: "Try again" }).click()
      await expect
        .poll(() => closing().query()?.textContent ?? "", { timeout: 10_000 })
        .not.toContain("couldn't keep")
      await closing().getByRole("button", { name: "Keep building" }).click()
      await expect.element(closing()).not.toBeInTheDocument()
      // The lead's terminal is in view in Focus, for the person to tell it what to build next.
      await expect.element(view("Focus")).toBeChecked()
      // The Files panel the tour showed is still open: the terminals are listed in their panel.
      await sidebarPanel("Terminals").click()
      await expectSelected("Game lead")
      // The project stays.
      await expect.poll(() => workspaceSwitcher().element().textContent ?? "").toContain("Tour")
    },
  )

  it(
    "closes the card with its own button, keeping nothing and removing nothing",
    walks,
    async () => {
      await playToClosing()
      await closing().getByRole("button", { name: "Close" }).click()
      await expect.element(closing()).not.toBeInTheDocument()
      await expect.poll(() => workspaceSwitcher().element().textContent ?? "").toContain("Tour")
    },
  )
})

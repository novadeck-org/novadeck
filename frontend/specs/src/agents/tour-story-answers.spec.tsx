import { userEvent } from "vitest/browser"

import { closing, coachSays, windowNamed } from "../support/tour"
import {
  walks,
  startTour,
  approval,
  askLine,
  openPitch,
  steerLine,
  allowRun,
  teamLine,
  meetTeam,
  testLine,
  testCue,
  changeLine,
  playUntil,
} from "../support/tour-story"
import { describe, expect, it } from "../test"

describe("The tour's story, as the person answers it", () => {
  it(
    "drops the run, page and playtest steps where the person says no, ending as the builders finish",
    walks,
    async () => {
      await startTour()
      await coachSays("It wants to run the game. The yes is yours.", 40_000)
      await approval().getByRole("button", { name: "Don't run" }).click()
      // Within seconds, with no terminal opened and no page shown, the story goes on without
      // them: the lead hires its builders all the same, and they pitch.
      await coachSays(teamLine, 40_000)
      expect(windowNamed("Game server")).toBeUndefined()
      await playUntil("They're finishing it. Almost yours.")
      expect(windowNamed("Playtester")).toBeUndefined()
      await expect.element(closing(), { timeout: 30_000 }).toBeVisible()
    },
  )

  it("takes the person's own words for the game, from the Inbox's pitch", walks, async () => {
    await startTour()
    await allowRun()
    await playUntil(askLine)
    const sheet = await openPitch()
    await sheet.getByRole("textbox").fill("underwater taxi")
    await sheet.getByRole("textbox").click()
    await userEvent.keyboard("{Enter}")
    await expect.element(sheet).not.toBeInTheDocument()
    // The builders build it: their first versions land on the page.
    await playUntil([changeLine, testCue, testLine, steerLine], 60_000)
  })

  it(
    "leaves out the run, page and playtest steps where there is no page, and ends as the builders finish",
    walks,
    async () => {
      await startTour("/?channel=experimental&tourPage=none")
      // No command to approve: the next thing is the team.
      await meetTeam()
      expect(approval().query()).toBeNull()
      expect(windowNamed("Game server")).toBeUndefined()
      await playUntil("They're finishing it. Almost yours.", 150_000)
      expect(windowNamed("Playtester")).toBeUndefined()
      // Nothing to play: the closing card comes once they're done.
      await expect.element(closing(), { timeout: 30_000 }).toBeVisible()
    },
  )

  it("nudges a builder gone quiet, whose part then lands", walks, async () => {
    await startTour("/?channel=experimental&tourMate=quiet&tourPatienceMs=1500")
    await allowRun()
    // Silent, it never names itself; the tour rings it, or the lead, after its wait, and the
    // story goes on: the builders pitch, and the person picks.
    await playUntil(teamLine, 30_000)
    await expect.poll(() => windowNamed("Rules"), { timeout: 20_000 }).toBeDefined()
    await playUntil("They're finishing it. Almost yours.", 120_000)
  })
})

import { page } from "vitest/browser"

import { closeConfirmation, confirmClose, pressTabAction, tabAction } from "../support/terminals"
import {
  clicked,
  coach,
  coachSays,
  expectClickAt,
  paneOf,
  showMe,
  windowNamed,
} from "../support/tour"
import {
  standsStill,
  walks,
  startTour,
  pressRow,
  askLine,
  allowRun,
  captionNow,
  talkLine,
  talkCue,
  hearTalk,
  playUntil,
} from "../support/tour-story"
import { sidebarPanel, terminalTab } from "../support/workspace"
import { describe, expect, it } from "../test"

describe("The tour's story, as it points the way", () => {
  it(
    "offers to bring back what the step is about once the person has gone elsewhere, and never takes them back by itself",
    walks,
    async () => {
      await startTour()
      await allowRun()
      await playUntil([talkCue, talkLine])
      // The person opens a file instead of reading Rules' Messages: its preview takes the view,
      // and Rules is out of sight.
      await sidebarPanel("Files").click()
      await page
        .getByRole("treeitem", { name: /^index\.html/ })
        .first()
        .click()
      await expect.poll(() => clicked().length, { timeout: 15_000 }).toBe(0)
      const show = showMe()
      await expect.element(show, { timeout: 15_000 }).toBeVisible()
      // It waits: the view stays where the person took it.
      await new Promise((resolve) => setTimeout(resolve, 2_000))
      expect(clicked()).toEqual([])
      // A press on the box's line, not only its eye, brings it: "Go listen." is what a person
      // reaches for.
      await coach()
        .getByText(new RegExp(`^(${talkCue}|${talkLine})$`))
        .click()
      await expectClickAt(() => paneOf("Rules"))
      await coachSays(talkLine)
      // There now, the box has nothing more to bring: its eye goes.
      await expect.element(show).not.toBeInTheDocument()
      await hearTalk()
    },
  )

  it("offers to open the Inbox in Zen, where the rail is hidden", walks, async () => {
    await startTour()
    await allowRun()
    await playUntil(askLine)
    await page.getByRole("button", { name: "Enter Zen mode" }).click()
    // Its button out of sight, the step says so a moment later and offers to open it.
    const show = page.getByRole("region", { name: "Tour step" }).getByRole("button", {
      name: "Show me",
    })
    await expect.poll(captionNow, { timeout: 40_000 }).toContain(askLine)
    await expect.element(show, { timeout: 15_000 }).toBeVisible()
    await show.click()
    await expect
      .poll(() => clicked()[0]?.textContent ?? "", { timeout: 15_000 })
      .toContain("Which game shall we build?")
  })

  it(
    "has a builder's question arrive in the Inbox while the other works, and points at it until the person answers",
    walks,
    async () => {
      await startTour("/?channel=experimental&tourMate=asks")
      await allowRun()
      // World asks while Rules works on: the tour points at the question, whatever step it is
      // at, until the person answers it, and opens the Inbox no more than anything else: it
      // points at its button.
      await playUntil(
        ["One of them waits on you. The rest keep working.", "A teammate has a question for you."],
        90_000,
      )
      await pressRow("What should the world add?")
      const sheet = page.getByRole("dialog", { name: "World" })
      const pick = sheet.getByRole("button", { name: /Cover to hide behind/ })
      await standsStill(pick)
      await pick.click()
      // Answered, the story goes on where it was, to the game.
      await playUntil(["Your game's done. Go open it.", "A whole team, one game. Go play."])
    },
  )

  it(
    "frames the whole team on the eye once the window the person last pressed has closed itself",
    walks,
    async () => {
      await startTour()
      await allowRun()
      await playUntil("They're finishing it. Almost yours.", 200_000)
      // The playtester the person clicked at its beat is the one selected, and it closes, as a
      // real teammate does once its part is done: in Canvas nothing is selected after.
      await sidebarPanel("Terminals").click()
      await terminalTab("Playtester").click()
      await pressTabAction(tabAction("Close Playtester"))
      if (closeConfirmation().query()) await confirmClose()
      await expect.poll(() => windowNamed("Playtester")).toBeUndefined()
      expect(document.querySelector(".react-flow__node.selected")).toBeNull()
      const flow = document.querySelector<HTMLElement>(".react-flow")!
      const inSight = (): boolean => {
        const edge = flow.getBoundingClientRect()
        return [...flow.querySelectorAll<HTMLElement>(".react-flow__node")].every((node) => {
          const box = node.getBoundingClientRect()
          return (
            box.left >= edge.left - 1 &&
            box.right <= edge.right + 1 &&
            box.top >= edge.top - 1 &&
            box.bottom <= edge.bottom + 1
          )
        })
      }
      // The person zooms in, the windows going off screen.
      const { left, top } = flow.getBoundingClientRect()
      for (let step = 0; step < 10; step += 1)
        flow.querySelector(".react-flow__pane")!.dispatchEvent(
          new WheelEvent("wheel", {
            deltaY: -100,
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
            clientX: left + 200,
            clientY: top + 200,
          }),
        )
      await expect.poll(inSight).toBe(false)
      // Still the finish's box, whose eye frames every window (the next beat's travels): the
      // step holds a few seconds past its line.
      expect(captionNow()).toContain("They're finishing it.")
      await showMe().click()
      await expect.poll(inSight).toBe(true)
      // Every window whole on screen, however small, the box has nothing more to bring: its eye
      // goes while it holds (a frame of the whole team may sit below a readable zoom).
      await expect
        .poll(() => !captionNow().includes("They're finishing it.") || showMe().query() === null)
        .toBe(true)
    },
  )
})

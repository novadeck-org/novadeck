import { onTestFinished } from "vitest"
import { page, type Locator } from "vitest/browser"

import { takeTourFromHelp } from "../support/help"
import { findDialog, pressShortcut } from "../support/keyboard"
import { switchProject, workspaceSwitcher } from "../support/sessions"
import { closeConfirmation, confirmClose, tabAction } from "../support/terminals"
import { closing, coach, coachSays, consent, expectLookAt, windowNamed } from "../support/tour"
import {
  expectSelected,
  openWorkspace,
  press,
  sidebarPanel,
  terminalTabNames,
} from "../support/workspace"
import { context, describe, expect, it } from "../test"

// Its demo agent stops after the first step: these specs are about the driver, not the story.
const offered = "/?tourStory=off&channel=experimental"

const bar = (): Locator => page.getByRole("region", { name: "Tour", exact: true })

// Waits for the bar that stands in for the tour to say `words`.
const barSays = (words: string): Promise<void> =>
  expect.poll(() => bar().query()?.textContent ?? "").toContain(words)

// Starts the tour from the footer's Help menu; the demo has Pi in place.
const startTour = async (address = offered): Promise<void> => {
  await openWorkspace(address)
  await takeTourFromHelp()
  await consent().getByRole("button", { name: "Start the tour" }).click()
  await expect.element(consent()).not.toBeInTheDocument()
}

// The tour's lead names itself once its agent has taken the brief, and its first step goes on
// after its caption has shown and been held.
const leadNamed = { timeout: 10_000 }

// The step the tour's run is at, as it keeps it through a reload (frontend/tour's `storageKey`).
const keptStep = (): unknown =>
  (JSON.parse(sessionStorage.getItem("novadeck.tour") ?? "null") as { stepId?: unknown } | null)
    ?.stepId

describe("The tour's driver", () => {
  it("points at the agent as it starts, and moves on once it has taken its brief", async () => {
    await startTour()
    await coachSays("That's your agent. It does the work. I talk.")
    await expect.element(page.getByText(/^Act 1, Your agent\./)).toBeInTheDocument()
    // The one window, in view as the tour began: its box has no eye to bring it.
    expect(coach().getByRole("button", { name: "Show me" }).query()).toBeNull()
    // The agent describes itself as the tour's lead: its step is done, and holds until its
    // caption has been on screen 4 s, however soon the agent named itself.
    await expect.poll(terminalTabNames, leadNamed).toContain("Game lead")
    // Its next step, still the first act's, is its ask to run the game: the demo's lead makes none
    // here, so no act begins and nothing is marked to press.
    await expect.poll(keptStep, leadNamed).toBe("run")
    expect(page.getByText(/^Act 2,/).query()).toBeNull()
    expect(document.querySelectorAll("[data-tour-click]")).toHaveLength(0)
  })

  it("moves a held step on at its hold's end, even where the page's timers fire a moment early", async () => {
    // As Windows' Chromium can: a timer's callback runs a millisecond or more before the clock
    // reads the time it was set for. Only the long waits a hold ends by are moved.
    const set = window.setTimeout
    window.setTimeout = ((handler: TimerHandler, ms?: number, ...rest: unknown[]) =>
      set(handler, ms !== undefined && ms > 1_000 ? ms - 5 : ms, ...rest)) as typeof setTimeout
    onTestFinished(() => {
      window.setTimeout = set
    })
    await startTour()
    await coachSays("That's your agent. It does the work. I talk.")
    await expect.poll(terminalTabNames, leadNamed).toContain("Game lead")
    await expect.poll(keptStep, leadNamed).toBe("run")
  })

  it("says each line in Nyx's voice as its box shows, from the take's own file", async () => {
    const played: string[] = []
    const play = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
      played.push(this.src)
      return Promise.resolve()
    }
    try {
      await startTour(`${offered}&tourAgent=quiet&tourPatienceMs=60000`)
      await coachSays("That's your agent. It does the work. I talk.")
      await expect.poll(() => played.length).toBe(1)
      expect(played[0]).toMatch(/\/voice\/start\.mp3/)
      const take = await fetch(played[0]!)
      expect(take.ok).toBe(true)
      expect((await take.arrayBuffer()).byteLength).toBeGreaterThan(10_000)
    } finally {
      HTMLMediaElement.prototype.play = play
    }
  })

  it("keeps a line's box on screen till Nyx has said it, however soon its step moves on", async () => {
    const takes: HTMLMediaElement[] = []
    const play = HTMLMediaElement.prototype.play
    // Her takes play and never end by themselves: the spec ends them.
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
      takes.push(this)
      return Promise.resolve()
    }
    try {
      await startTour()
      const line = "That's your agent. It does the work. I talk."
      await coachSays(line)
      // The lead names itself and its step's hold passes: the story is at the run step, but she's
      // still saying the first line, so its box stays. (The demo's lead names itself before the
      // box shows, so the run step comes 4 s after the box, well before the take's 6 s cap lets
      // it go.)
      await expect.poll(keptStep, leadNamed).toBe("run")
      expect(coach().query()?.textContent).toContain(line)
      // Her take ends: the box goes with it, as the run step marks nothing yet.
      takes[0]!.dispatchEvent(new Event("ended"))
      await expect.element(coach()).not.toBeInTheDocument()
    } finally {
      HTMLMediaElement.prototype.play = play
    }
  })

  it("turns Nyx's narration off and on beside End tour, keeping the choice for the next tour", async () => {
    await startTour(`${offered}&tourAgent=quiet&tourPatienceMs=60000`)
    await coachSays("That's your agent. It does the work. I talk.")
    const narration = page.getByRole("button", { name: "Narration" })
    await expect.element(narration).toHaveAttribute("aria-pressed", "true")
    await narration.click()
    await expect.element(narration).toHaveAttribute("aria-pressed", "false")
    expect(localStorage.getItem("novadeck.tour.voice-off")).toBe("1")
    await narration.click()
    await expect.element(narration).toHaveAttribute("aria-pressed", "true")
    expect(localStorage.getItem("novadeck.tour.voice-off")).toBeNull()
  })

  it("marks the agent's window to look at while it starts, in the page's own element", async () => {
    await startTour(`${offered}&tourAgent=quiet&tourPatienceMs=60000`)
    await coachSays("That's your agent. It does the work. I talk.")
    await expectLookAt(() => windowNamed(terminalTabNames()[0]!))
    // The mark is drawn inside what it marks, not over the page.
    const marked = document.querySelector("[data-tour-look]")!
    expect(marked.matches("[data-terminal]")).toBe(true)
    expect(document.querySelectorAll("[data-tour-click]")).toHaveLength(0)
  })

  it("drops a run kept by a version whose steps were others, rather than follow it at the wrong one", async () => {
    sessionStorage.setItem(
      "novadeck.tour",
      JSON.stringify({
        terminalId: "gone",
        agent: "claude",
        brief: "launch",
        command: "claude",
        page: true,
        step: 3,
        waitingSince: 0,
        nudged: false,
        briefed: true,
        asked: false,
        doneAt: null,
        // The step it was at is another's here.
        stepId: "model",
      }),
    )
    await openWorkspace(offered)
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(coach().query()).toBeNull()
    expect(bar().query()).toBeNull()
  })

  it("leaves the keyboard's focus where it was", async () => {
    await startTour()
    await coachSays("That's your agent. It does the work. I talk.")
    expect(coach().element().contains(document.activeElement)).toBe(false)
  })

  it("leaves the workspace's shortcuts, and Escape, to the person", async () => {
    await startTour(`${offered}&tourAgent=quiet&tourPatienceMs=60000`)
    await coachSays("That's your agent. It does the work. I talk.")
    await pressShortcut("find")
    await expect.element(findDialog()).toBeVisible()
    await press("{Escape}")
    await expect.element(findDialog()).not.toBeInTheDocument()
    // The coach stays, as nothing it asked for was dismissed.
    await coachSays("That's your agent. It does the work. I talk.")
  })

  context("while the agent asks the person something of its own first", () => {
    // How long the demo's agent holds its screen before answering it itself. Nyx's lines wait
    // for the act's wipe (1.3 s) and a settled view (0.5 s, then up to 2.5 s for smooth frames),
    // so the screen has to outlast that on a slow runner, or it's answered before she speaks.
    const screenMs = 10_000

    it("says so, with its screen's own words, and goes on once it's answered", async () => {
      await startTour(`${offered}&tourScreen=sign-in&tourScreenMs=${screenMs}`)
      await coachSays("It wants an answer first. From you.")
      await coachSays("Answer it here, in its terminal")
      await expect
        .poll(terminalTabNames, { timeout: screenMs + leadNamed.timeout })
        .toContain("Game lead")
    })

    it("says it's the agent's own question, such as folder trust, to answer in its terminal", async () => {
      await startTour(`${offered}&tourScreen=startup&tourScreenMs=${screenMs}`)
      await coachSays("Answer it here, in its terminal")
    })

    it("says Novadeck can't follow it until a screen of its hooks is answered", async () => {
      await startTour(`${offered}&tourScreen=hooks&tourScreenMs=${screenMs}`)
      await coachSays("Novadeck can't follow it until that's answered")
    })
  })

  context("while the agent asks the person's permission", () => {
    // Its longest walk: the tour started, 2.3 s of waits, a switch of project, an answer in the
    // Inbox and two polls of up to 10 s; on a loaded machine (load 48) it ran past 30 s, its
    // last click left 129 ms.
    it(
      "points at its terminal, and goes on once the person has answered",
      { timeout: 60_000 },
      async () => {
        await startTour(`${offered}&tourAgent=permission&tourPatienceMs=500`)
        await coachSays("It's asking your permission. Read it first.")
        await coachSays("Answer it here, in its terminal")
        // The person's wait isn't the agent's silence: no nudge or move on comes meanwhile.
        await new Promise((resolve) => setTimeout(resolve, 1500))
        await coachSays("It's asking your permission. Read it first.")
        expect(terminalTabNames()).not.toContain("Game lead")

        // The terminal on screen holds its own agent's rows out of the Inbox, so the person looks
        // away first, and answers there.
        await switchProject("storefront")
        await sidebarPanel("Inbox").click()
        await page
          .getByRole("list", { name: "Messages from your agents" })
          .getByRole("button", { name: /^Unblock: Run pnpm lint/ })
          .first()
          .click()
        // The agent's context comes in late, and a click just after the card moved is held back.
        await new Promise((resolve) => setTimeout(resolve, 800))
        await page
          .getByRole("dialog")
          .getByRole("button", { name: "Yes, proceed", exact: true })
          .click()

        await bar().getByRole("button", { name: "Back to the tour" }).click()
        await expect.poll(keptStep, leadNamed).toBe("run")
        // The Inbox the person answered in is still open: the terminals are listed in their panel.
        await sidebarPanel("Terminals").click()
        await expect.poll(terminalTabNames, leadNamed).toContain("Game lead")
      },
    )
  })

  context("while the agent's program has ended and its shell is back", () => {
    it("says it didn't start, pointing at its terminal, and what to do", async () => {
      await startTour(`${offered}&tourAgent=shell&tourPatienceMs=60000`)
      await coachSays("What? It didn't even start.")
      await coachSays("Its terminal says why. End the tour and take it again.")
      expect(document.querySelectorAll("[data-tour-click]")).toHaveLength(1)
      await page.getByRole("button", { name: "End tour" }).click()
      await expect.element(coach()).not.toBeInTheDocument()
    })
  })

  context("once the tour's model service ran out", () => {
    it("says so, pointing at the agent it ran out under, and once ended keeps the game as theirs", async () => {
      await startTour(`${offered}&tourAgent=spent&tourPatienceMs=60000`)
      await coachSays("Out of model time. The game's still yours.")
      await coachSays("End the tour and the game stays as a project of yours")
      expect(document.querySelectorAll("[data-tour-click]")).toHaveLength(1)
      await page.getByRole("button", { name: "End tour" }).click()
      await expect.element(coach()).not.toBeInTheDocument()
      // The project is kept as a finished one is, and the card says why it ended.
      await expect
        .poll(() => closing().query()?.textContent ?? "")
        .toContain("The tour's free model calls ran out")
      await closing().getByRole("button", { name: "Close" }).click()
      // Its terminal stays, its error there to read.
      expect(terminalTabNames()).toHaveLength(1)
    })
  })

  it("nudges an agent gone quiet, which then goes on", async () => {
    await startTour(`${offered}&tourAgent=quiet&tourPatienceMs=600`)
    await coachSays("That's your agent. It does the work. I talk.")
    // Quiet, it never names itself unless nudged.
    await expect.poll(terminalTabNames, leadNamed).toContain("Game lead")
  })

  context("as the person leaves it", () => {
    it("ends, leaving its terminal as it is", async () => {
      await startTour(`${offered}&tourAgent=quiet&tourPatienceMs=60000`)
      await page.getByRole("button", { name: "End tour" }).click()
      await expect.element(coach()).not.toBeInTheDocument()
      expect(bar().query()).toBeNull()
      expect(terminalTabNames()).toHaveLength(1)
    })

    it("gives way while the person is in another project, and takes them back", async () => {
      await startTour(`${offered}&tourAgent=quiet&tourPatienceMs=60000`)
      await coachSays("That's your agent. It does the work. I talk.")
      await switchProject("storefront")
      await expect.element(coach()).not.toBeInTheDocument()
      await barSays("The tour goes on in its project.")
      await bar().getByRole("button", { name: "Back to the tour" }).click()
      await expect.poll(() => workspaceSwitcher().element().textContent ?? "").toContain("Tour")
      await expectSelected(terminalTabNames()[0]!)
      await coachSays("That's your agent. It does the work. I talk.")
    })
  })

  it("ends when its lead's terminal closes", async () => {
    await startTour(`${offered}&tourAgent=quiet&tourPatienceMs=60000`)
    await coachSays("That's your agent. It does the work. I talk.")
    await tabAction(`Close ${terminalTabNames()[0]}`).click()
    // A running agent asks first.
    if (closeConfirmation().query()) await confirmClose()
    await expect.element(coach()).not.toBeInTheDocument()
    expect(bar().query()).toBeNull()
  })
})

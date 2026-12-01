import { page, userEvent, type Locator } from "vitest/browser"

import { takeTourFromHelp } from "../support/help"
import { closePreferences, openPreferencesOn, preferencesDialog } from "../support/keyboard"
import { switchProject, workspaceSwitcher } from "../support/sessions"
import { closeConfirmation, confirmClose, pressTabAction, tabAction } from "../support/terminals"
import {
  clicked,
  closing,
  coach,
  coachSays,
  coachSaysAny,
  consent,
  expectClickAt,
  paneOf,
  showMe,
  topTab,
  touchStep,
  windowNamed,
} from "../support/tour"
import {
  expectSelected,
  nameOf,
  openWorkspace,
  sidebarPanel,
  terminalTab,
  terminalTabNames,
  view,
} from "../support/workspace"
import { describe, expect, it } from "../test"

// Waits until what `locator` finds stops moving: a sheet's card moves as its context comes in.
const standsStill = async (locator: Locator): Promise<void> => {
  let last = Number.NaN
  await expect
    .poll(
      async () => {
        const before = last
        last = locator.element().getBoundingClientRect().top
        await new Promise((resolve) => setTimeout(resolve, 450))
        return before === last && locator.element().getBoundingClientRect().top === last
      },
      { timeout: 10_000, interval: 0 },
    )
    .toBe(true)
}

// The whole story, with its holds, takes about a minute on screen.
const walks = { timeout: 240_000 }

// Starts the tour from the footer's Help menu: the one agent every part of the story runs on is
// Nova, which the demo has in place.
const startTour = async (address = "/?channel=experimental"): Promise<void> => {
  await openWorkspace(address)
  await beginTour()
}

// The same, in the workspace already open. Nyx's voice is off: a beat that comes while she's still
// saying a line waits for her to finish (the driver's specs hear her), and these play the story.
const beginTour = async (): Promise<void> => {
  localStorage.setItem("novadeck.tour.voice-off", "1")
  await takeTourFromHelp()
  await consent().getByRole("button", { name: "Start the tour" }).click()
  await expect.element(consent()).not.toBeInTheDocument()
}

const approval = (): Locator => page.getByRole("alertdialog")

// Presses what the tour marks until it marks the row saying `words`, then presses that: the
// Inbox's button first where it's shut, the row in the Inbox or in its toast.
const pressRow = async (words: string): Promise<void> => {
  const pressed = new Set<HTMLElement>()
  await expect
    .poll(
      async () => {
        const marked = clicked()[0]
        if (!marked) return false
        if (marked.textContent?.includes(words)) {
          await page.elementLocator(marked).click()
          return true
        }
        if (!pressed.has(marked)) {
          pressed.add(marked)
          await page.elementLocator(marked).click()
        }
        return false
      },
      { timeout: 20_000, interval: 400 },
    )
    .toBe(true)
}

// The pitches the lead offers, as its builders settled them (the demo's,
// `frontend/demo/src/tour/content.ts`).
const pitches = ["Neon Heist", "Static Hill", "Grid Tag"] as const

// Opens the lead's pitch from the Inbox, as the tour points the person to: the Inbox's button,
// the row, then the sheet, whose answers it points at.
const askLine = "Your call. What game? Make it a good one."
const openPitch = async (): Promise<Locator> => {
  await coachSays(askLine, 30_000)
  await pressRow("Which game shall we build?")
  const sheet = page.getByRole("dialog", { name: "Game lead" })
  // Pressed once the card stands still: a click just after it moved is held back.
  await standsStill(sheet.getByRole("group", { name: "Answers" }))
  // The tour now points at the answers.
  await expect
    .poll(() => clicked()[0]?.textContent ?? "", { timeout: 15_000 })
    .toContain(pitches[0])
  return sheet
}

// Answers the lead's pitch: the game picked.
const answerPitch = async (game: (typeof pitches)[number] = pitches[0]): Promise<void> => {
  const sheet = await openPitch()
  await sheet.getByRole("button", { name: new RegExp(`^${game}`) }).click()
  await expect.element(sheet).not.toBeInTheDocument()
}

// The directions the lead offers once the playtester has played (the demo's,
// `frontend/demo/src/tour/story.ts`).
const directions = ["A boss bot", "Power-ups", "Sudden death"] as const

// The lead's second question, where the game goes next: the Inbox's button, the row, then the
// sheet, whose answers the tour points at; the direction picked.
const steerLine = "It plays. Now say what it becomes."
const answerSteer = async (
  direction: (typeof directions)[number] = directions[0],
): Promise<void> => {
  await coachSays(steerLine, 60_000)
  await pressRow("Where should it go next?")
  const sheet = page.getByRole("dialog", { name: "Game lead" })
  await standsStill(sheet.getByRole("group", { name: "Answers" }))
  await expect.poll(() => clicked()[0]?.textContent ?? "", { timeout: 15_000 }).toContain(direction)
  await sheet.getByRole("button", { name: new RegExp(`^${direction}`) }).click()
  await expect.element(sheet).not.toBeInTheDocument()
}

// The person lets the lead run the game's server, which it asks for before it hires anyone.
const allowRun = async (): Promise<void> => {
  await coachSays("It wants to run the game. The yes is yours.", 40_000)
  await approval().getByRole("button", { name: "Run command" }).click()
  await expect.element(approval()).not.toBeInTheDocument()
}

const captionNow = (): string =>
  document.querySelector('section[aria-label="Tour step"][data-shown]')?.textContent ?? ""

// The person clicks into the lead's page, as the tour waits for them to.
const pageLine = "Just the kit's showcase for now. Your game replaces it."
const seePage = (): Promise<void> =>
  touchStep(pageLine, () => [paneOf("Game lead")], { cue: "Your game's running. Go look." })

// The person clicks one of the builders the lead hired.
const teamLine = "It hired its own team. One agent per part."
const builders = ["Rules", "World"] as const
const meetTeam = (timeout = 40_000): Promise<void> =>
  touchStep(teamLine, () => builders.map(windowNamed), {
    timeout,
    cue: "New agents just opened. Take a look.",
  })

// The person reads the Messages of the builder that wrote to the other first, Rules, with its
// pitches.
const talkLine = "They're talking to each other. No meeting needed."
const talkCue = "They're talking. Go listen."
const hearTalk = (): Promise<void> => touchStep(talkLine, () => [paneOf("Rules")], { cue: talkCue })

// The person clicks the playtester the lead opened once both first versions were in.
const testLine = "A playtester. It breaks your game before you do."
const testCue = "Another agent just joined. Go see."
const meetTester = (): Promise<void> =>
  touchStep(testLine, () => [windowNamed("Playtester")], { cue: testCue })

// The person opens Files from its button, as the box asks, which is all the step asks: its line
// about the blinks comes only then, held a moment before the story goes on. The line waits for
// the act's wipe and a settled view first (#1379), and a team that polishes meanwhile skips the
// step (`filesStep.skip`): the story then goes on without the line, to its next step or the
// closing card, as it did where the person said no to the run and the builders finished fast.
const filesCue = "Code's going in. Open your Files."
const filesLine = "See the files blink? That's an agent, writing."
const openFiles = async (): Promise<void> => {
  if ((await coachSaysAny([filesCue, filesLine])) !== filesLine) {
    const movedOn = (): boolean => {
      const now = captionNow()
      return (now !== "" && !now.includes(filesCue)) || closing().query() !== null
    }
    // Skipped while its cue shows, untouched (frontend/tour's driver), the step takes its mark
    // with it: the story has gone on, with nothing left to press.
    let moved = false
    await expect
      .poll(() => (moved = movedOn()) || clicked().length > 0, { timeout: 15_000 })
      .toBe(true)
    if (moved) return
    await page.elementLocator(clicked()[0]!).click()
    await expect.poll(movedOn, { timeout: 15_000 }).toBe(true)
    if (!captionNow().includes(filesLine)) return
  }
  await expect.poll(captionNow, { timeout: 20_000 }).not.toContain(filesLine)
}

// The person reads the changes of Rules, the first builder to write a file.
const diffLine = "Every line it wrote. Nothing hidden."
const readDiff = (): Promise<void> =>
  touchStep(diffLine, () => [paneOf("Rules")], { cue: "The code's in. Want to read it?" })

// The person looks at the lead's page as it changes, as the tour waits for them to, after the
// first versions land and again once their direction is built.
const changeLine = "First versions are in. Watch your page change."
const growLine = "Your call's in. Watch it grow."
const seeChange = (line: string) => (): Promise<void> =>
  touchStep(line, () => [paneOf("Game lead")], { timeout: 60_000 })

// What the person does at each step that waits on them, by its line or its cue.
const personSteps: Readonly<Record<string, () => Promise<void>>> = {
  "Your game's running. Go look.": seePage,
  [pageLine]: seePage,
  "New agents just opened. Take a look.": meetTeam,
  [teamLine]: meetTeam,
  [talkCue]: hearTalk,
  [talkLine]: hearTalk,
  [askLine]: () => answerPitch(),
  [filesCue]: openFiles,
  [filesLine]: openFiles,
  "The code's in. Want to read it?": readDiff,
  [diffLine]: readDiff,
  [changeLine]: seeChange(changeLine),
  [testCue]: meetTester,
  [testLine]: meetTester,
  [steerLine]: () => answerSteer(),
  [growLine]: seeChange(growLine),
}

// Plays on as the person, whatever step the tour is at, until its caption says `line`.
const playUntil = async (words: string | readonly string[], timeout = 150_000): Promise<void> => {
  const lines = typeof words === "string" ? [words] : words
  const line = lines.join('" or "')
  const deadline = Date.now() + timeout
  for (;;) {
    const now = captionNow()
    if (lines.some((each) => now.includes(each))) return
    if (Date.now() > deadline) throw new Error(`The tour never said "${line}": it says "${now}"`)
    const step = Object.keys(personSteps).find((each) => now.includes(each))
    // eslint-disable-next-line no-await-in-loop -- Each step waits for the one before.
    await (step ? personSteps[step]!() : new Promise((resolve) => setTimeout(resolve, 300)))
  }
}

// Plays the story from the start to the closing card, with the person's answer and yes, checking
// what each step marks.
const playToClosing = async (address?: string): Promise<void> => {
  await startTour(address)

  // Act 1: the person's own agent, in Canvas.
  await coachSays("That's your agent. It does the work. I talk.")
  await expect.element(view("Canvas")).toBeChecked()
  await expect.poll(terminalTabNames, { timeout: 15_000 }).toContain("Game lead")

  // Still act 1: it asks to run the game, which only the person allows, and hires no one before
  // they have: the approval has the screen to itself.
  await coachSays("It wants to run the game. The yes is yours.", 30_000)
  await expect.element(page.getByText(/^Act 1, Your agent\./)).toBeInTheDocument()
  await expect.element(approval()).toBeVisible()
  for (const name of builders) expect(windowNamed(name)).toBeUndefined()
  const run = approval().getByRole("button", { name: "Run command" })
  await expect.poll(() => clicked()).toEqual([run.element()])
  await run.click()
  await expect.element(approval()).not.toBeInTheDocument()

  // A terminal of its own opens, and the lead shows the game: the seed's grey placeholder, until
  // the team's work lands. It waits for the person to click into it, however long.
  await expect.poll(() => windowNamed("Game server"), { timeout: 15_000 }).toBeDefined()
  await coachSaysAny([pageLine, "Your game's running. Go look."])
  await expectClickAt(() => paneOf("Game lead"))
  await expect.poll(() => topTab(paneOf("Game lead"))).toContain("127.0.0.1")
  await new Promise((resolve) => setTimeout(resolve, 3_000))
  await coachSaysAny([pageLine, "Your game's running. Go look."])
  await seePage()

  // Act 2: the lead hires its two builders, wired to it, and the person clicks one. The tour
  // opens nothing and moves on only once the person does.
  await coachSays(teamLine, 20_000)
  await expect.element(page.getByText(/^Act 2, The team\./)).toBeInTheDocument()
  await expect
    .poll(
      () =>
        clicked()
          .map((each) => nameOf(each.getAttribute("aria-label") ?? "").replace(/ terminal$/, ""))
          .filter((name) => (builders as readonly string[]).includes(name)).length,
      { timeout: 15_000 },
    )
    .toBeGreaterThanOrEqual(1)
  expect(windowNamed("Game lead")).toBeDefined()
  await meetTeam()

  // The builders pitch and argue with each other, not through the lead: the person reads Rules'
  // Messages.
  await coachSaysAny([talkLine, talkCue], 20_000)
  await hearTalk()

  // Act 3: Rules sent the lead the three they settled, and the lead asks the person which.
  await coachSays(askLine, 30_000)
  await expect.element(page.getByText(/^Act 3, Your call\./)).toBeInTheDocument()
  await answerPitch(pitches[0])

  // The Files panel, where every agent's write blinks: the tour asks the person to open it and
  // points at its button, as it opens no panel itself; the line about the blinks waits for it.
  await coachSays("Code's going in. Open your Files.", 60_000)
  await expect
    .poll(() => clicked().map((each) => each.getAttribute("data-tour-rail") ?? each.id))
    .toEqual(["files"])
  expect(captionNow()).not.toContain(filesLine)
  await openFiles()
  // src/game.js, the one Rules works on (kit/game.js has no agent's handle).
  await expect.element(page.getByRole("treeitem", { name: /^game\.js,.*@/ })).toBeVisible()

  // Rules' changes, for the person to read: while its pane isn't showing them the box says
  // they're in and marks its window, whose press brings them.
  await playUntil(["The code's in. Want to read it?", diffLine], 60_000)
  await readDiff()
  await expect.poll(() => topTab(paneOf("Rules"))).toContain("rules")

  // The first versions land and the page changes, then a playtester joins and plays (beats the
  // lead's next question takes the place of, where it has come before the person looked); the
  // lead asks the person where the game goes next: the team builds that, and the page changes
  // again, only once the person says. The team finishes what it started and says so: only then
  // does the story end.
  await playUntil(steerLine, 90_000)
  expect(windowNamed("Playtester")).toBeDefined()
  await answerSteer()
  await playUntil("They're finishing it. Almost yours.", 60_000)

  // Act 4: the game in the lead's pane: the closing card comes a while after the person clicks
  // into it, never before. Where the lead's pane isn't showing it, the box's eye brings it.
  const playLine = "A whole team, one game. Go play."
  if ((await coachSaysAny(["Your game's done. Go open it.", playLine])) !== playLine) {
    await showMe().click()
    await coachSays(playLine)
  }
  await expect.element(page.getByText(/^Act 4, The result\./)).toBeInTheDocument()
  await expectClickAt(() => paneOf("Game lead"))
  await new Promise((resolve) => setTimeout(resolve, 3_000))
  expect(closing().query()).toBeNull()
  // The step holds 20 s after the touch (frontend/tour's playStep), then the card comes.
  await touchStep("A whole team, one game. Go play.", () => [paneOf("Game lead")], {
    holdMs: 20_000,
  })
  await expect.element(closing(), { timeout: 10_000 }).toBeVisible()
  await expect.element(coach()).not.toBeInTheDocument()
  await expect
    .poll(() => closing().query()?.textContent ?? "")
    .toContain("It's yours now, choomie. Don't break it.")
}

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

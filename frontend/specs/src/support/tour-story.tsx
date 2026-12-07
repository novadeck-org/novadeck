// The tour's story as the person plays it, for the specs that walk it (agents/tour-story*.spec.tsx):
// they are three files so their walks, a minute or more each, run on several workers at once.

import { page, type Locator } from "vitest/browser"

import { expect } from "../test"
import { takeTourFromHelp } from "./help"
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
} from "./tour"
import { nameOf, openWorkspace, terminalTabNames, view } from "./workspace"

// Waits until what `locator` finds stops moving: a sheet's card moves as its context comes in.
export const standsStill = async (locator: Locator): Promise<void> => {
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
export const walks = { timeout: 240_000 }

// Starts the tour from the footer's Help menu: the one agent every part of the story runs on is
// Nova, which the demo has in place.
export const startTour = async (address = "/?channel=experimental"): Promise<void> => {
  await openWorkspace(address)
  await beginTour()
}

// The same, in the workspace already open. Nyx's voice is off: a beat that comes while she's still
// saying a line waits for her to finish (the driver's specs hear her), and these play the story.
export const beginTour = async (): Promise<void> => {
  localStorage.setItem("novadeck.tour.voice-off", "1")
  await takeTourFromHelp()
  await consent().getByRole("button", { name: "Start the tour" }).click()
  await expect.element(consent()).not.toBeInTheDocument()
}

export const approval = (): Locator => page.getByRole("alertdialog")

// Presses what the tour marks until it marks the row saying `words`, then presses that: the
// Inbox's button first where it's shut, the row in the Inbox or in its toast.
export const pressRow = async (words: string): Promise<void> => {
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
export const pitches = ["Neon Heist", "Static Hill", "Grid Tag"] as const

// Opens the lead's pitch from the Inbox, as the tour points the person to: the Inbox's button,
// the row, then the sheet, whose answers it points at.
export const askLine = "Your call. What game? Make it a good one."
export const openPitch = async (): Promise<Locator> => {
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
export const answerPitch = async (game: (typeof pitches)[number] = pitches[0]): Promise<void> => {
  const sheet = await openPitch()
  await sheet.getByRole("button", { name: new RegExp(`^${game}`) }).click()
  await expect.element(sheet).not.toBeInTheDocument()
}

// The directions the lead offers once the playtester has played (the demo's,
// `frontend/demo/src/tour/story.ts`).
export const directions = ["A boss bot", "Power-ups", "Sudden death"] as const

// The lead's second question, where the game goes next: the Inbox's button, the row, then the
// sheet, whose answers the tour points at; the direction picked.
export const steerLine = "It plays. Now say what it becomes."
export const answerSteer = async (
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
export const allowRun = async (): Promise<void> => {
  await coachSays("It wants to run the game. The yes is yours.", 40_000)
  await approval().getByRole("button", { name: "Run command" }).click()
  await expect.element(approval()).not.toBeInTheDocument()
}

export const captionNow = (): string =>
  document.querySelector('section[aria-label="Tour step"][data-shown]')?.textContent ?? ""

// The person clicks into the lead's page, as the tour waits for them to.
export const pageLine = "Just the kit's showcase for now. Your game replaces it."
export const seePage = (): Promise<void> =>
  touchStep(pageLine, () => [paneOf("Game lead")], { cue: "Your game's running. Go look." })

// The person clicks one of the builders the lead hired.
export const teamLine = "It hired its own team. One agent per part."
export const builders = ["Rules", "World"] as const
export const meetTeam = (timeout = 40_000): Promise<void> =>
  touchStep(teamLine, () => builders.map(windowNamed), {
    timeout,
    cue: "New agents just opened. Take a look.",
  })

// The person reads the Messages of the builder that wrote to the other first, Rules, with its
// pitches.
export const talkLine = "They're talking to each other. No meeting needed."
export const talkCue = "They're talking. Go listen."
export const hearTalk = (): Promise<void> =>
  touchStep(talkLine, () => [paneOf("Rules")], { cue: talkCue })

// The person clicks the playtester the lead opened once both first versions were in.
export const testLine = "A playtester. It breaks your game before you do."
export const testCue = "Another agent just joined. Go see."
export const meetTester = (): Promise<void> =>
  touchStep(testLine, () => [windowNamed("Playtester")], { cue: testCue })

// The person opens Files from its button, as the box asks, which is all the step asks: its line
// about the blinks comes only then, held a moment before the story goes on. The line waits for
// the act's wipe and a settled view first (#1379), and a team that polishes meanwhile skips the
// step (`filesStep.skip`): the story then goes on without the line, to its next step or the
// closing card, as it did where the person said no to the run and the builders finished fast.
export const filesCue = "Code's going in. Open your Files."
export const filesLine = "See the files blink? That's an agent, writing."
export const openFiles = async (): Promise<void> => {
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
export const diffLine = "Every line it wrote. Nothing hidden."
export const readDiff = (): Promise<void> =>
  touchStep(diffLine, () => [paneOf("Rules")], { cue: "The code's in. Want to read it?" })

// The person looks at the lead's page as it changes, as the tour waits for them to, after the
// first versions land and again once their direction is built.
export const changeLine = "First versions are in. Watch your page change."
export const growLine = "Your call's in. Watch it grow."
export const seeChange = (line: string) => (): Promise<void> =>
  touchStep(line, () => [paneOf("Game lead")], { timeout: 60_000 })

// What the person does at each step that waits on them, by its line or its cue.
export const personSteps: Readonly<Record<string, () => Promise<void>>> = {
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
export const playUntil = async (
  words: string | readonly string[],
  timeout = 150_000,
): Promise<void> => {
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
export const playToClosing = async (address?: string): Promise<void> => {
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

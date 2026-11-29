import { messagesKey } from "@novadeck/core/items/companion-bar"

import {
  beginRun,
  coachNow,
  captionWaitMs,
  declineMs,
  nextTick,
  showAgain,
  stepRun,
  stepsFor as stepsOfRun,
  type TourRun,
} from "./driver"
import { noTeam, type LeadState, type TourSignals } from "./signals"
import { screenCoach, spentCoach, startStep, stepsOf, tourSteps, type TourStep } from "./steps"
import { context, describe, expect, it } from "./test"
import { readTourRun } from "./useTourDriver"

const patience = 1_000

const signals = (
  lead: LeadState,
  onScreen = true,
  story: Partial<TourSignals> = {},
): TourSignals => ({
  lead,
  onScreen,
  ...noTeam,
  ...story,
})
// The lead's agent there: quiet by default, `working` on a turn, `named` once it described itself.
const agent = (named = false, working = false): TourSignals =>
  signals({ kind: "agent", working, named, answered: false })
const starting = signals({ kind: "starting" })

// Two steps: the start, then one waiting on the person.
const asked: TourStep = {
  id: "asked",
  act: 3,
  show: [{ kind: "travel" }],
  coach: { click: ["asking-row"], line: "Your call." },
  done: () => false,
  wait: "patient",
}
const steps = [startStep, asked]

const begin = (brief: TourRun["brief"] = "launch") =>
  beginRun({ terminalId: "t1", agent: "claude", brief, command: "claude", page: true }, 0)

// Feeds the run each event in turn, gathering what came of them.
const play = (run: TourRun, events: Parameters<typeof stepRun>[2][]) => {
  let current: TourRun | null = run
  const seen = []
  for (const event of events) {
    if (!current) break
    const outcome = stepRun(current, steps, event, patience)
    seen.push(outcome)
    current = outcome.run
  }
  return { run: current, seen }
}

describe("The tour's driver", () => {
  context("as a step begins", () => {
    it("moves nothing of its own: what follows from an event has no moves or tab", () => {
      const { seen } = play(begin(), [
        { type: "signals", signals: starting, now: 1 },
        { type: "signals", signals: agent(true), now: 2 },
        { type: "tick", signals: agent(true), now: 2 + captionWaitMs + 4_000 },
      ])
      for (const outcome of seen) {
        expect(outcome).not.toHaveProperty("moves")
        expect(outcome).not.toHaveProperty("tab")
      }
    })
  })

  context("with a lead whose launch line takes no first line", () => {
    it("rings it once its agent shows, past any screen of its own", () => {
      const { seen } = play(begin("doorbell"), [
        { type: "signals", signals: signals({ kind: "screen", screen: "startup" }), now: 1 },
        { type: "signals", signals: agent(), now: 2 },
        { type: "signals", signals: agent(), now: 3 },
      ])
      expect(seen.map(({ brief }) => brief)).toEqual([false, true, false])
    })

    it("rings it again at the next signal where the backend refused", () => {
      const { seen } = play(begin("doorbell"), [
        { type: "signals", signals: agent(), now: 1 },
        { type: "brief-failed" },
        { type: "signals", signals: agent(), now: 2 },
      ])
      expect(seen[2]!.brief).toBe(true)
    })
  })

  context("while it waits on the agent", () => {
    it("moves on once the step's signal comes, beginning the next at once", () => {
      // It holds first, for its caption (which never shows here): then the next step begins.
      const { run, seen } = play(begin(), [
        { type: "signals", signals: agent(true), now: 1 },
        { type: "tick", signals: agent(true), now: 1 + captionWaitMs + 4_000 },
      ])
      expect(seen[0]!.run).toMatchObject({ step: 0, doneAt: 1 })
      expect(run).toMatchObject({ step: 1, nudged: false })
    })

    it("nudges the agent once after its patience, then moves on after as long again", () => {
      const { seen, run } = play(begin(), [
        { type: "signals", signals: agent(), now: 0 },
        { type: "tick", signals: agent(), now: patience },
        { type: "tick", signals: agent(), now: patience + 10 },
        { type: "tick", signals: agent(), now: 2 * patience },
      ])
      expect(seen.map(({ nudge }) => nudge)).toEqual([null, "t1", null, null])
      expect(run?.step).toBe(1)
    })

    it("counts only while the agent is quiet: a long turn is no silence", () => {
      const { seen } = play(begin(), [
        { type: "signals", signals: agent(false, true), now: 0 },
        { type: "tick", signals: agent(false, true), now: 5 * patience },
        { type: "signals", signals: agent(), now: 5 * patience + 1 },
        { type: "tick", signals: agent(), now: 5 * patience + 500 },
      ])
      expect(seen.some(({ nudge }) => nudge !== null)).toBe(false)
    })

    it("moves on once the agent's first turn ends, where it skipped describing itself", () => {
      const answered = signals({ kind: "agent", working: false, named: false, answered: true })
      const { run } = play(begin(), [
        { type: "signals", signals: answered, now: 1 },
        { type: "tick", signals: answered, now: 1 + captionWaitMs + 4_000 },
      ])
      expect(run?.step).toBe(1)
    })

    it("counts only while the agent is there, starting over after a screen of its own", () => {
      const { seen } = play(begin(), [
        { type: "signals", signals: agent(), now: 0 },
        { type: "signals", signals: signals({ kind: "screen", screen: "sign-in" }), now: 900 },
        { type: "signals", signals: agent(), now: 1_200 },
        { type: "tick", signals: agent(), now: 1_500 },
      ])
      expect(seen.some(({ nudge }) => nudge !== null)).toBe(false)
    })

    it("says when its wait ends, and nothing at a screen", () => {
      const run = { ...begin(), waitingSince: 50 }
      expect(nextTick(run, steps, agent(), patience)).toBe(1_050)
      expect(
        nextTick(run, steps, signals({ kind: "screen", screen: "hooks" }), patience),
      ).toBeNull()
    })
  })

  context("while it waits on the person", () => {
    it("waits as long as it takes, nudging no one", () => {
      const atAsk = { ...begin(), step: 1, entered: true }
      const outcome = stepRun(
        atAsk,
        steps,
        { type: "tick", signals: agent(true), now: 1e9 },
        patience,
      )
      expect(outcome).toMatchObject({ nudge: null, run: { step: 1 } })
      expect(nextTick(atAsk, steps, agent(true), patience)).toBeNull()
    })
  })

  context("as it ends", () => {
    it("keeps a run whose last step ends as its first line rings, to ring it again if refused", () => {
      const lastOnly = [startStep]
      const at = beginRun(
        { terminalId: "t1", agent: "agy", brief: "doorbell", command: "agy", page: true },
        0,
      )
      const done = stepRun(
        at,
        lastOnly,
        { type: "signals", signals: agent(true), now: 1 },
        patience,
      )
      expect(done).toMatchObject({ brief: true })
      expect(done.run).not.toBeNull()
      const refused = stepRun(done.run!, lastOnly, { type: "brief-failed" }, patience)
      const again = stepRun(
        refused.run!,
        lastOnly,
        { type: "signals", signals: agent(true), now: 2 },
        patience,
      )
      expect(again.brief).toBe(true)
    })

    it("ends when the person ends it", () => {
      expect(stepRun(begin(), steps, { type: "end" }, patience)).toMatchObject({
        run: null,
        end: "ended",
      })
    })
  })

  it("ends when its lead's terminal closes", () => {
    const outcome = stepRun(
      begin(),
      steps,
      { type: "signals", signals: signals({ kind: "gone" }), now: 1 },
      patience,
    )
    expect(outcome).toMatchObject({ run: null, end: "gone" })
  })

  context("in what it says", () => {
    it("coaches a screen of the agent's own first, whatever the step", () => {
      const run = { ...begin(), step: 1 }
      expect(coachNow(run, steps, signals({ kind: "screen", screen: "sign-in" }))).toEqual(
        screenCoach("sign-in"),
      )
    })

    it("says each screen's own words", () => {
      expect(screenCoach("sign-in").note).toMatch(/its own question/)
      expect(screenCoach("startup").note).toMatch(/its own question/)
      expect(screenCoach("hooks").note).toMatch(/until that's answered/)
    })

    it("says what its step says otherwise", () => {
      expect(coachNow(begin(), steps, agent())).toBe(startStep.coach)
      expect(coachNow(begin(), steps, signals({ kind: "ended" }))?.line).toBe(
        "Your agent stopped. Ugh. Rude.",
      )
    })
  })
})

describe("The tour's story", () => {
  const quiet: LeadState = { kind: "agent", working: false, named: true, answered: true }
  // The parts as the story casts them: Rules (t2) is the teammate to ring and the first to write
  // to Arena (t3); the playtester (t4) comes up third.
  const cast = { lead: "t1", mate: "t2", talker: "t2", writer: "t3", tester: "t4" }
  // The team as the lead opened it: its two builders, named, nothing yet told to the lead.
  const crew = (part: Partial<TourSignals["team"]> = {}): TourSignals["team"] => ({
    count: 2,
    named: 2,
    ids: ["t2", "t3"],
    firstIn: 0,
    polished: 0,
    pitched: false,
    working: false,
    asked: false,
    written: false,
    worksKnown: true,
    ...part,
  })
  // The same, once the lead opened the playtester too.
  const withTester = (part: Partial<TourSignals["team"]> = {}): TourSignals["team"] =>
    crew({ count: 3, named: 3, ids: ["t2", "t3", "t4"], ...part })
  // Signals with the lead and the teammate to ring found and nothing yet done, changed by `story`.
  const world = (story: Partial<TourSignals> = {}): TourSignals =>
    signals(quiet, true, {
      roles: { lead: "t1", mate: "t2" },
      team: crew({ count: 0, named: 0, ids: [] }),
      ...story,
    })
  const bare = (story: Partial<TourSignals> = {}): TourSignals =>
    signals(quiet, true, { roles: { lead: "t1" }, ...story })
  const item = (id: string) => id as TourSignals["shown"]["page"]
  const sheet = (asking: boolean, answered = false): Partial<TourSignals> => ({
    sheet: { asking, row: asking ? "r1" : null, answered },
  })
  const everything: Partial<TourSignals> = {
    served: true,
    ...sheet(false, true),
    roles: cast,
    team: withTester({ firstIn: 3, polished: 3, asked: true, written: true }),
    shown: { page: item("page"), model: null, changes: item("changes") },
  }
  const at = (page = true): TourRun =>
    beginRun(
      { terminalId: "t1", agent: "claude", brief: "launch", command: "claude --model haiku", page },
      0,
    )
  const stepsFor = (run: TourRun) => stepsOfRun(run)
  const idAt = (run: TourRun) => stepsFor(run)[run.step]?.id
  const atStep = (id: string, page = true): TourRun => {
    const run = at(page)
    return { ...run, step: stepsFor(run).findIndex((step) => step.id === id) }
  }
  const feed = (run: TourRun, now1: TourSignals, now = 1) =>
    stepRun(run, stepsFor(run), { type: "signals", signals: now1, now }, patience)
  const tick = (run: TourRun, now1: TourSignals, now: number) =>
    stepRun(run, stepsFor(run), { type: "tick", signals: now1, now }, patience)
  // The person touches what the run's step shows, its caption on screen.
  const touch = (run: TourRun, now1: TourSignals, now: number, line?: string) =>
    stepRun(
      run,
      stepsFor(run),
      { type: "touched", line: line ?? stepsFor(run)[run.step]!.coach.line, signals: now1, now },
      patience,
    )

  it("plays four acts, in order", () => {
    expect(tourSteps.map(({ id, act }) => [id, act])).toEqual([
      ["start", 1],
      ["run", 1],
      ["page", 1],
      ["team", 2],
      ["talk", 2],
      ["ask", 3],
      ["mate-ask", 3],
      ["files", 3],
      ["diff", 3],
      ["first", 3],
      ["test", 3],
      ["steer", 3],
      ["polish", 3],
      ["finish", 3],
      ["play", 4],
    ])
  })

  it("leaves out the run, the page and the playtest where this computer has no way to serve it", () => {
    expect(stepsOf(true)).toBe(tourSteps)
    expect(stepsOf(false).map(({ id }) => id)).toEqual([
      "start",
      "team",
      "talk",
      "ask",
      "mate-ask",
      "files",
      "diff",
      "steer",
      "finish",
    ])
  })

  // Plays a run through the world's stages, each state kept as the next comes: the run's step
  // after each, with the clock moved past any hold.
  const through = (page: boolean, stages: Partial<TourSignals>[]) => {
    let run: TourRun | null = at(page)
    let now = 0
    let state: Partial<TourSignals> = {}
    const after: string[] = []
    // Every step the run was at, in passing too.
    const visited: string[] = []
    const visit = (here: TourRun | null) => {
      const id = here && idAt(here)
      if (id && visited.at(-1) !== id) visited.push(id)
    }
    let end: string | undefined
    for (const stage of stages) {
      if (!run) break
      state = { ...state, ...stage }
      now += 1
      let outcome = feed(run, world(state), now)
      run = outcome.run
      visit(run)
      // A step done holds a while, or until the person touches what it shows: the clock moves
      // past it, or they touch it.
      for (let turns = 0; turns < 5 && run && typeof run.doneAt === "number"; turns += 1) {
        const step = stepsFor(run)[run.step]
        now += step?.person && run.touched === null ? 1 : 60_000
        outcome =
          step?.person && run.touched === null
            ? touch(run, world(state), now)
            : tick(run, world(state), now)
        run = outcome.run
        visit(run)
      }
      end = outcome.end ?? end
      after.push(run ? (idAt(run) ?? "end") : "end")
    }
    return { after, end, visited }
  }
  const named = { team: crew() }
  // Rules wrote to Arena: its pitches.
  const talking = { roles: { lead: "t1", mate: "t2", talker: "t2" }, team: crew() }
  const questioned = { askingRow: "q1", team: crew({ asked: true }) }
  const answered = { askingRow: null, team: crew({ asked: true }) }
  // A teammate has written: the Files blink, and its changes are on its bar.
  const written = {
    team: crew({ asked: true, written: true }),
    shown: { page: item("page"), model: null, changes: item("changes") },
  }
  const firstIn = { team: crew({ asked: true, written: true, firstIn: 2 }) }
  // The lead opened the playtester, which hasn't reported yet.
  const testing = { roles: cast, team: withTester({ asked: true, written: true, firstIn: 2 }) }
  const steering = {
    team: withTester({ asked: true, written: true, firstIn: 3 }),
    steer: { asking: true, row: "s1", answered: false },
  }
  const steered = { steer: { asking: false, row: null, answered: true } }
  const polished = {
    team: withTester({ asked: true, written: true, firstIn: 3, polished: 3 }),
  }
  const showing = (part: Partial<TourSignals["shown"]>): Partial<TourSignals> => ({
    shown: { ...world().shown, ...part },
  })

  it("plays the whole story in order, as the agents do it", () => {
    // After each stage of the world, the step the run is at.
    const { after, end, visited } = through(true, [
      {},
      { approving: true },
      { approving: false, served: true },
      showing({ page: item("page") }),
      named,
      talking,
      sheet(true),
      sheet(false, true),
      questioned,
      answered,
      written,
      firstIn,
      testing,
      steering,
      steered,
      polished,
      {},
    ])
    expect(after).toEqual([
      "run",
      "run",
      "page",
      "team",
      "talk",
      "ask",
      "ask",
      "mate-ask",
      "mate-ask",
      "files",
      "first",
      "test",
      "steer",
      "steer",
      "polish",
      // The team finishes and the person plays, touching it: the story ends in the same stage.
      "end",
    ])
    expect(end).toBe("done")
    // Each beat was played, though the person's touch carried the run past some within a stage.
    expect(visited).toEqual([
      "start",
      "run",
      "page",
      "team",
      "talk",
      "ask",
      "mate-ask",
      "files",
      "diff",
      "first",
      "test",
      "steer",
      "polish",
      "finish",
      "play",
    ])
  })

  it("lets agents finish steps out of order: each step stays done, held until the person has seen it", () => {
    // The talk, the pick and the rest are all done before the tour reaches the talk.
    const all = world(everything)
    const held = feed(atStep("talk"), all, 100)
    expect(held.run).toMatchObject({ step: 4, doneAt: 100 })
    // However long it waits: the person hasn't touched it.
    expect(tick(held.run!, all, 1e9).run?.step).toBe(4)
    const next = touch(held.run!, all, 5_000)
    // Every teammate is polished: the first versions, the playtest and the person's say are
    // overtaken, and the polish takes their place.
    expect(idAt(tick(next.run!, all, 5_000).run!)).toBe("polish")
  })

  context("a held step's caption", () => {
    // The lead named itself, nothing else yet: the start is done, and the run waits for the yes.
    const all = world()
    const caption = (run: TourRun, line: string, now: number) =>
      stepRun(run, stepsFor(run), { type: "caption", line, signals: all, now }, patience)
    const line = "That's your agent. It does the work. I talk."
    // The start, done at 100 with no caption yet: it holds 4 s for its line, long enough for Nyx
    // to say it.
    const done = () => feed(atStep("start"), all, 100).run!
    const unnamed = signals(
      { kind: "agent", working: false, named: false, answered: false },
      true,
      {
        roles: cast,
      },
    )

    it("lets go at once where the lead's approval is up, so its beat can point at it", () => {
      const shown = caption(done(), line, 3_000).run!
      const approving = world({ approving: true })
      expect(idAt(tick(shown, approving, 3_100).run!)).toBe("run")
    })

    it("is done by the lead's approval alone, before it has named itself", () => {
      const asking = signals(
        { kind: "agent", working: true, named: false, answered: false },
        true,
        {
          roles: cast,
          approving: true,
        },
      )
      const run = feed(atStep("start"), asking, 100).run!
      // Done and let go in the same look, to the run's beat that points at the approval.
      expect(idAt(run)).toBe("run")
    })

    it("holds its full time from when the caption shows, however late", () => {
      const shown = caption(done(), line, 3_000).run!
      expect(shown).toMatchObject({ doneAt: 100, captionAt: 3_000 })
      expect(nextTick(shown, tourSteps, all, patience)).toBe(7_000)
      expect(idAt(tick(shown, all, 6_999).run!)).toBe("start")
      expect(idAt(tick(shown, all, 7_000).run!)).toBe("run")
    })

    it("waits for the caption, up to the cap, then holds from there", () => {
      const waiting = done()
      expect(nextTick(waiting, tourSteps, all, patience)).toBe(100 + captionWaitMs + 4_000)
      expect(idAt(tick(waiting, all, 100 + captionWaitMs + 3_999).run!)).toBe("start")
      expect(idAt(tick(waiting, all, 100 + captionWaitMs + 4_000).run!)).toBe("run")
    })

    it("ignores a caption that comes after the wait for it ran out", () => {
      const last = done()
      const ends = 100 + captionWaitMs + 4_000
      const late = caption(last, line, 100 + captionWaitMs - 1)
      // One just inside the wait counts; one at its end, or after, doesn't move the end out.
      expect(late.run!.captionAt).toBe(100 + captionWaitMs - 1)
      const over = caption(last, line, 100 + captionWaitMs)
      expect(over.run!.captionAt).toBeNull()
      expect(nextTick(over.run!, tourSteps, all, patience)).toBe(ends)
    })

    it("holds from when it was done where the caption showed before that", () => {
      const early = stepRun(
        atStep("start"),
        tourSteps,
        { type: "caption", line, signals: unnamed, now: 50 },
        patience,
      ).run!
      expect(early.captionAt).toBe(50)
      const held = feed(early, all, 100).run!
      expect(nextTick(held, tourSteps, all, patience)).toBe(4_100)
    })

    it("ignores a box for any other line, or a step that holds none", () => {
      expect(
        caption(done(), "A teammate wants an answer first. From you.", 3_000).run!.captionAt,
      ).toBeNull()
      const run = atStep("run")
      expect(caption(run, stepsFor(run)[run.step]!.coach.line, 3_000).run!.captionAt).toBeNull()
    })

    it("counts its hold from the done step as before for a step with no line", () => {
      const quietStep: TourStep = { ...tourSteps[1]!, coach: { line: "" }, holdMs: 3_000 }
      const run = { ...at(), step: 0, doneAt: 100 }
      expect(nextTick(run, [quietStep], all, patience)).toBe(3_100)
    })

    it("starts over, as does its done time, while the project is away", () => {
      const shown = caption(done(), line, 3_000).run!
      const away = feed(shown, signals(quiet, false, { roles: cast }), 4_000).run!
      expect(away).toMatchObject({ doneAt: 4_000, captionAt: null })
    })

    it("is waited for again after a reload, never stuck and never skipped", () => {
      const shown = caption(done(), line, 3_000).run!
      sessionStorage.setItem("novadeck.tour", JSON.stringify({ ...shown, stepId: "start" }))
      const reloaded = readTourRun()!
      expect(reloaded.captionAt).toBeNull()
      // The reload makes it done as of now (useTourDriver); the box shows again a moment later.
      const again = { ...reloaded, doneAt: 20_000 }
      expect(nextTick(again, tourSteps, all, patience)).toBe(20_000 + captionWaitMs + 4_000)
      const reshown = caption(again, line, 21_500).run!
      expect(nextTick(reshown, tourSteps, all, patience)).toBe(25_500)
      expect(idAt(tick(reshown, all, 25_500).run!)).toBe("run")
    })
  })

  context("a step that waits on the person", () => {
    const all = world(everything)
    // The page step, done at 100.
    const done = () => feed(atStep("page"), all, 100).run!

    it("stays, done, however long they take, nudging no one", () => {
      const waiting = done()
      expect(waiting.doneAt).toBe(100)
      expect(nextTick(waiting, tourSteps, all, patience)).toBeNull()
      expect(tick(waiting, all, 1e9)).toMatchObject({ nudge: null, run: { step: waiting.step } })
    })

    it("moves on once they touch what it shows, its own caption on screen", () => {
      expect(idAt(touch(done(), all, 5_000).run!)).toBe("team")
      // A touch under another caption (a teammate's question) isn't its.
      const other = touch(done(), all, 5_000, "A teammate has a question for you.")
      expect(other.run).toMatchObject({ touched: null })
      expect(idAt(other.run!)).toBe("page")
    })

    it("moves on as it is done where they touched it before that", () => {
      const early = touch({ ...atStep("page") }, world(), 50).run!
      expect(early).toMatchObject({ touched: 50, doneAt: null })
      const held = feed(early, all, 100).run!
      expect(nextTick(held, tourSteps, all, patience)).toBe(100)
      expect(idAt(tick(held, all, 100).run!)).toBe("team")
    })

    it("is touched again after a reload", () => {
      const touched = { ...done(), touched: 4_000 }
      sessionStorage.setItem("novadeck.tour", JSON.stringify({ ...touched, stepId: "page" }))
      expect(readTourRun()!.touched).toBeNull()
    })

    it("brings what it is about back only when the person asks, the calm way", () => {
      // The playtester: its terminal again, with no tab of its own.
      expect(showAgain(atStep("test"), tourSteps, all)).toEqual({
        moves: [{ kind: "travel", terminalId: "t4" }],
        tab: null,
      })
      // The teammate that wrote to another: its terminal, and its Messages.
      expect(showAgain(atStep("talk"), tourSteps, all)).toEqual({
        moves: [{ kind: "travel", terminalId: "t2" }],
        tab: { terminalId: "t2", key: messagesKey },
      })
      // The team, once there: every window framed.
      const hired = world({ ...everything, team: crew({ count: 1, named: 1, ids: ["t2"] }) })
      expect(showAgain(atStep("team"), tourSteps, hired)).toEqual({
        moves: [{ kind: "fit-all" }],
        tab: null,
      })
    })

    // A step whose subject on screen counts as the touch, its line coming a moment after.
    const opening: TourStep = {
      ...startStep,
      id: "opening",
      person: true,
      holdMs: 5_000,
      coach: {
        click: ["files", "files-button"],
        opened: true,
        cue: { line: "Code's going in. Open your Files.", note: "On the left." },
        line: "See the files blink? That's an agent, writing.",
      },
    }

    it("holds a while from its line's caption where that comes after the touch", () => {
      // Done at 100, opened at 4 000; its line shows a second later.
      const here = { ...at(), step: 0, doneAt: 100, touched: 4_000 }
      expect(nextTick(here, [opening], all, patience)).toBe(4_000 + captionWaitMs + 5_000)
      const line = opening.coach.line
      const read = stepRun(
        here,
        [opening],
        { type: "caption", line, signals: all, now: 5_000 },
        patience,
      ).run!
      expect(nextTick(read, [opening], all, patience)).toBe(10_000)
      // Its cue's box is no caption of its own.
      const cue = stepRun(
        here,
        [opening],
        { type: "caption", line: "Code's going in. Open your Files.", signals: all, now: 5_000 },
        patience,
      ).run!
      expect(cue.captionAt).toBeNull()
    })

    it("leaves a step that waits on the agents alone", () => {
      expect(touch(atStep("finish"), all, 50).run!.touched).toBeNull()
    })
  })

  it("waits on the person's touch at each step that shows them something, and holds only the agents' steps a while", () => {
    expect(tourSteps.filter(({ person }) => person).map(({ id }) => id)).toEqual([
      "page",
      "team",
      "talk",
      "files",
      "diff",
      "first",
      "test",
      "polish",
      "play",
    ])
    const holds = Object.fromEntries(tourSteps.map(({ id, holdMs }) => [id, holdMs]))
    expect(holds).toMatchObject({
      start: 4_000,
      first: 5_000,
      polish: 5_000,
      finish: 4_000,
      play: 20_000,
    })
    expect(holds.ask).toBeUndefined()
    expect(holds.page).toBeUndefined()
    // The code and the playtester stay a moment once touched: a quick click doesn't swallow them.
    expect(holds).toMatchObject({ diff: 4_000, test: 4_000 })
  })

  it("gives a button to bring a role or the team into view, never a view or a sidebar panel", () => {
    for (const step of tourSteps)
      for (const move of step.show) expect(["travel", "fit-all"]).toContain(move.kind)
    expect(tourSteps.filter(({ show }) => show.length === 0).map(({ id }) => id)).toEqual([
      "start",
      "run",
      "ask",
      "files",
      "steer",
    ])
  })

  it("says nothing at a step until what it's about is there", () => {
    const silent = (id: string, story: Partial<TourSignals>) =>
      coachNow(atStep(id), tourSteps, world(story))
    expect(silent("page", {})).toBeNull()
    expect(silent("page", { shown: { ...world().shown, page: item("p1") } })?.line).toBe(
      "Just the kit's showcase for now. Your game replaces it.",
    )
    expect(silent("team", {})).toBeNull()
    expect(silent("talk", { roles: { lead: "t1" } })).toBeNull()
    expect(silent("mate-ask", {})).toBeNull()
    expect(silent("first", {})).toBeNull()
    expect(silent("test", {})).toBeNull()
    expect(silent("polish", {})).toBeNull()
    // Its button brings nothing yet either.
    expect(showAgain(atStep("test"), tourSteps, world())).toEqual({ moves: [], tab: null })
  })

  it("has a cue for the person's part wherever its line would come before its subject", () => {
    const cued = tourSteps.filter(({ coach }) => coach.cue).map(({ id }) => id)
    expect(cued).toEqual(["page", "team", "talk", "files", "diff", "test", "play"])
    expect(tourSteps.find(({ id }) => id === "talk")!.coach).toMatchObject({
      cue: { line: "They're talking. Go listen." },
      line: "They're talking to each other. No meeting needed.",
    })
    expect(tourSteps.find(({ id }) => id === "test")!.coach).toMatchObject({
      cue: { line: "Another agent just joined. Go see." },
      line: "A playtester. It breaks your game before you do.",
    })
  })

  context("at the ask", () => {
    it("points at the sheet's answers, else its row, else the Inbox's button", () => {
      const begun = feed(atStep("ask"), world())
      expect(coachNow(begun.run!, tourSteps, world(sheet(true)))).toMatchObject({
        click: ["answers", "asking-row", "inbox-button"],
        line: "Your call. What game? Make it a good one.",
      })
    })

    it("takes the sheet gone from the Inbox, once seen, as the person's answer", () => {
      const asking = feed(atStep("ask"), world(sheet(true)))
      expect(asking.run).toMatchObject({ step: 5, asked: true })
      expect(idAt(feed(asking.run!, world(sheet(false))).run!)).toBe("mate-ask")
    })

    it("is done once answered, even before the tour came to it", () => {
      expect(idAt(feed(atStep("ask"), world(sheet(false, true))).run!)).toBe("mate-ask")
    })

    it("nudges no one while the person has the sheet to answer", () => {
      const run = { ...atStep("ask"), asked: true, waitingSince: 0 }
      expect(nextTick(run, stepsFor(run), world(sheet(true)), patience)).toBeNull()
    })

    it("waits on the builders while they pitch, ringing one only once they're quiet", () => {
      const run = { ...atStep("ask"), waitingSince: 0 }
      const arguing = world({ team: crew({ working: true }) })
      expect(nextTick(run, stepsFor(run), arguing, patience)).toBeNull()
      expect(tick(run, arguing, patience * 10)).toMatchObject({ nudge: null, run: { step: 5 } })
      expect(tick(run, world({ team: crew() }), patience).nudge).toBe("t2")
    })

    it("says the model ran out, at the agent it ran out under, and rings no one while it is", () => {
      const run = { ...atStep("ask"), waitingSince: 0 }
      const spent = world({ team: crew(), spent: { terminalId: "t3" } })
      expect(coachNow(run, stepsFor(run), spent)).toEqual(spentCoach("t3"))
      expect(nextTick(run, stepsFor(run), spent, patience)).toBeNull()
      expect(tick(run, spent, patience).nudge).toBeNull()
    })

    it("rings the lead once the builders sent it their pitches and the sheet hasn't come", () => {
      const run = { ...atStep("ask"), waitingSince: 0 }
      const pitched = world({ team: crew({ pitched: true, working: true }) })
      expect(nextTick(run, stepsFor(run), pitched, patience)).toBe(patience)
      expect(tick(run, pitched, patience).nudge).toBe("t1")
    })
  })

  context("at the team", () => {
    it("waits for every builder that is there to be named, two in all", () => {
      const one = bare({ team: crew({ count: 1, named: 0, ids: ["t2"] }) })
      expect(feed(atStep("team"), one).run?.doneAt).toBeNull()
      const unnamed = bare({ team: crew({ named: 1 }) })
      expect(feed(atStep("team"), unnamed).run?.doneAt).toBeNull()
      expect(feed(atStep("team"), bare({ team: crew() })).run?.doneAt).toBe(1)
      // Both builders are there: done, though the lead works on (sending Rules Arena's handle).
      const busy = signals({ kind: "agent", working: true, named: true, answered: true }, true, {
        roles: { lead: "t1" },
        team: crew(),
      })
      expect(feed(atStep("team"), busy).run?.doneAt).toBe(1)
      // One builder, the lead still at work: the other is coming. The lead quiet: none is.
      const alone = crew({ count: 1, named: 1, ids: ["t2"] })
      expect(feed(atStep("team"), { ...busy, team: alone }).run?.doneAt).toBeNull()
      expect(feed(atStep("team"), bare({ team: alone })).run?.doneAt).toBe(1)
    })
  })

  context("at the run", () => {
    const run = { ...atStep("run"), waitingSince: 0 }

    it("comes right after the agent names itself, before anyone is hired", () => {
      expect(idAt(feed(atStep("start"), world(), 1).run!)).toBe("start")
      expect(tourSteps.findIndex(({ id }) => id === "run")).toBeLessThan(
        tourSteps.findIndex(({ id }) => id === "team"),
      )
    })

    it("waits on the agent until its approval shows, then on the person as long as they take", () => {
      expect(nextTick(run, stepsFor(run), world(), patience)).toBe(patience)
      const asking = world({ approving: true })
      expect(nextTick(run, stepsFor(run), asking, patience)).toBeNull()
      expect(tick(run, asking, patience * 10)).toMatchObject({ nudge: null, run: { step: 1 } })
    })

    it("is done once allowed, or once the page shows, with no mind to who was quicker", () => {
      expect(feed(run, world({ served: true })).run).toMatchObject({ step: 2 })
      expect(feed(run, world()).run?.step).toBe(1)
    })

    it("points at the approval dialog's button", () => {
      expect(coachNow(run, stepsFor(run), world())).toMatchObject({ click: ["approve"] })
    })
  })

  context("at the files", () => {
    const writing = world({ roles: cast, team: crew({ written: true }) })

    it("says nothing until a teammate's work has changed a file", () => {
      expect(feed(atStep("files"), world({ roles: cast, team: crew() })).run?.doneAt).toBeNull()
      expect(coachNow(atStep("files"), tourSteps, world({ roles: cast, team: crew() }))).toBeNull()
      expect(feed(atStep("files"), writing).run?.doneAt).toBe(1)
    })

    it("asks for the panel with its button marked, then its line once it is open", () => {
      const coach = coachNow(atStep("files"), tourSteps, writing)!
      expect(coach).toMatchObject({
        click: ["files", "files-button"],
        opened: true,
        cue: { line: "Code's going in. Open your Files." },
        line: "See the files blink? That's an agent, writing.",
      })
    })

    it("waits for the person once done, then holds from their touch", () => {
      const held = feed(atStep("files"), writing, 100).run!
      expect(tick(held, writing, 1e9).run?.step).toBe(held.step)
      const touched = touch(held, writing, 5_000).run!
      expect(nextTick(touched, tourSteps, writing, patience)).toBe(5_000 + captionWaitMs + 5_000)
    })

    it("stays through the first versions and the lead's question, but is skipped, though untouched, once the team polished", () => {
      const early = world({
        roles: cast,
        team: crew({ written: true, firstIn: 3 }),
        steer: { asking: true, row: "s1", answered: false },
      })
      expect(idAt(feed(atStep("files"), early, 100).run!)).toBe("files")
      const late = world({ roles: cast, team: crew({ written: true, polished: 1 }) })
      expect(idAt(feed(atStep("files"), late, 100).run!)).not.toBe("files")
      // A team that never wrote (no changes to blink) is left behind the same way.
      const never = world({ roles: cast, team: crew({ firstIn: 3 }) })
      expect(idAt(feed(atStep("files"), never, 100).run!)).not.toBe("files")
      // Not while the works are unknown, as on a page just loaded: a reload mustn't skip it.
      const unknown = world({ roles: cast, team: crew({ firstIn: 3, worksKnown: false }) })
      expect(idAt(feed(atStep("files"), unknown, 100).run!)).toBe("files")
    })
  })

  context("at the diff", () => {
    const changed = world({
      roles: cast,
      team: crew({ written: true, firstIn: 1 }),
      shown: { page: item("page"), model: null, changes: item("c1") },
    })

    it("says nothing until the writer's changes are on its bar", () => {
      const none = world({ roles: cast, team: crew({ written: true, firstIn: 1 }) })
      expect(feed(atStep("diff"), none).run?.doneAt).toBeNull()
      expect(coachNow(atStep("diff"), tourSteps, none)).toBeNull()
      expect(showAgain(atStep("diff"), tourSteps, none)).toEqual({ moves: [], tab: null })
      expect(feed(atStep("diff"), changed).run?.doneAt).toBe(1)
    })

    it("points at the writer's changes tab, or its window, and its button opens the tab", () => {
      expect(coachNow(atStep("diff"), tourSteps, changed)).toMatchObject({
        click: ["writer-pane", "writer"],
        tab: "changes",
        cue: { line: "The code's in. Want to read it?", note: "Open it: the eye, or its window." },
        line: "Every line it wrote. Nothing hidden.",
      })
      expect(showAgain(atStep("diff"), tourSteps, changed)).toEqual({
        moves: [{ kind: "travel", terminalId: "t3" }],
        tab: { terminalId: "t3", key: "c1" },
      })
    })

    it("waits for the person's touch once done", () => {
      const held = feed(atStep("diff"), changed, 100).run!
      expect(tick(held, changed, 1e9).run?.step).toBe(held.step)
      const touched = touch(held, changed, 5_000).run!
      expect(idAt(touched)).toBe("diff")
      expect(idAt(tick(touched, changed, 9_000).run!)).toBe("first")
    })

    it("stays through the lead's question, but is skipped, though untouched, once the team polished", () => {
      const asking = { ...changed, steer: { asking: true, row: "s1", answered: false } }
      expect(idAt(feed(atStep("diff"), asking, 100).run!)).toBe("diff")
      const later = { ...changed, team: crew({ written: true, firstIn: 3, polished: 1 }) }
      expect(idAt(feed(atStep("diff"), later, 100).run!)).not.toBe("diff")
    })

    it("is skipped where every first version is in and no changes were shown", () => {
      const none = world({ roles: cast, team: crew({ firstIn: 1 }) })
      expect(idAt(feed(atStep("diff"), none, 100).run!)).toBe("diff")
      const all = world({ roles: cast, team: crew({ firstIn: 2 }) })
      expect(idAt(feed(atStep("diff"), all, 100).run!)).not.toBe("diff")
      // Not while the works are unknown, as on a page just loaded: nothing says none were written.
      const unknown = world({ roles: cast, team: crew({ firstIn: 2, worksKnown: false }) })
      expect(idAt(feed(atStep("diff"), unknown, 100).run!)).toBe("diff")
    })

    it("stays in a run without a page, and a dropped first step lands on the step after it", () => {
      expect(stepsFor(at(false)).map(({ id }) => id)).toContain("diff")
      expect(stepsFor(at(false)).map(({ id }) => id)).toContain("files")
      // A run at `first` whose page is declined moves on to the step that follows it: the lead's
      // question, not the end.
      const run = { ...atStep("first"), approvalSeen: true, approvalGoneAt: 0 }
      const declined = feed(run, world(), declineMs)
      expect(declined.run).toMatchObject({ declined: true })
      expect(idAt(declined.run!)).toBe("steer")
    })
  })

  context("at the talk", () => {
    it("is silent until a teammate has written to another, then marks the sender's Messages", () => {
      const lone = world({ roles: { lead: "t1" } })
      expect(feed(atStep("talk"), lone).run?.doneAt).toBeNull()
      expect(coachNow(atStep("talk"), tourSteps, lone)).toBeNull()
      const said = world({ roles: cast, open: { talker: "messages" } })
      expect(feed(atStep("talk"), said).run?.doneAt).toBe(1)
      expect(coachNow(atStep("talk"), tourSteps, said)).toMatchObject({
        click: ["talker-pane", "talker"],
        tab: "messages",
      })
    })

    it("waits on a teammate, and nudges it", () => {
      const waiting = { ...atStep("talk"), waitingSince: 0 }
      expect(tick(waiting, world({ roles: { lead: "t1", mate: "t4" } }), patience).nudge).toBe("t4")
    })
  })

  context("at a teammate's question", () => {
    const row = world({ askingRow: "q1", team: crew({ asked: true }) })

    it("says its own words while a question waits, pointing at the team and the Inbox", () => {
      expect(coachNow(atStep("mate-ask"), tourSteps, row)).toMatchObject({
        look: "team",
        click: ["answers", "asking-row", "inbox-button"],
        line: "One of them waits on you. The rest keep working.",
      })
    })

    it("is done once the question is answered, or once both first versions are in without one", () => {
      // It holds no time: done, it is over, and the run is at the next step.
      const over = (story: Partial<TourSignals>) =>
        idAt(feed(atStep("mate-ask"), world(story)).run!) !== "mate-ask"
      expect(over({ askingRow: "q1", team: crew({ asked: true }) })).toBe(false)
      expect(over({ team: crew() })).toBe(false)
      expect(over({ team: crew({ asked: true }) })).toBe(true)
      expect(over({ team: crew({ firstIn: 1 }) })).toBe(false)
      // Their polish waits on the person's say, which comes after this step: never on polish.
      expect(over({ team: crew({ firstIn: 2 }) })).toBe(true)
    })
  })

  context("at the page", () => {
    it("brings the lead and the page's tab only by its button, once the page is shown", () => {
      const begun = feed(atStep("page"), world({ served: true }))
      expect(showAgain(begun.run!, tourSteps, world({ served: true }))).toEqual({
        moves: [],
        tab: null,
      })
      const page = world({ shown: { ...world().shown, page: item("p1") } })
      const shown = feed(begun.run!, page, 2)
      expect(shown.run).toMatchObject({ doneAt: 2 })
      expect(showAgain(shown.run!, tourSteps, page)).toEqual({
        moves: [{ kind: "travel", terminalId: "t1" }],
        tab: { terminalId: "t1", key: "p1" },
      })
    })
  })

  context("at the playtest", () => {
    const allIn = { team: crew({ asked: true, firstIn: 2 }) }
    const tester = { roles: cast, team: withTester({ asked: true, firstIn: 2 }) }

    it("is silent until the playtester is there, then marks its window", () => {
      const entered = feed(atStep("test"), world(allIn))
      expect(entered.run?.doneAt).toBeNull()
      expect(coachNow(entered.run!, tourSteps, world(allIn))).toBeNull()
      const there = world(tester)
      expect(feed(entered.run!, there, 2)).toMatchObject({ run: { doneAt: 2 } })
      expect(coachNow(atStep("test"), tourSteps, there)).toMatchObject({
        click: ["tester"],
        line: "A playtester. It breaks your game before you do.",
        note: "Click it.",
      })
    })

    it("waits for the person to click it, then goes on to their say", () => {
      const there = world(tester)
      const done = feed(atStep("test"), there, 1).run!
      expect(idAt(tick(done, there, 1e9).run!)).toBe("test")
      const clicked = touch(done, there, 2).run!
      expect(idAt(clicked)).toBe("test")
      expect(idAt(tick(clicked, there, 4_002).run!)).toBe("steer")
    })

    it("holds while the lead's next question waits, and gives way once it's answered or built", () => {
      const done = feed(atStep("test"), world(tester), 1).run!
      // The question waits in the Inbox: the playtester is still the beat, until the click.
      const asking = world({ ...tester, steer: { asking: true, row: "s1", answered: false } })
      expect(idAt(tick(done, asking, 2).run!)).toBe("test")
      expect(idAt(tick(touch(done, asking, 3).run!, asking, 4_003).run!)).toBe("steer")
      const said = world({ ...tester, steer: { asking: false, row: null, answered: true } })
      expect(idAt(tick(done, said, 2).run!)).toBe("polish")
      // A builder polished before any say: the playtest is past, and the say waits its turn.
      const polishing = world({ ...tester, team: withTester({ firstIn: 3, polished: 1 }) })
      expect(idAt(tick(done, polishing, 2).run!)).toBe("steer")
    })

    it("rings the lead, which opens the playtester, while it hasn't come", () => {
      const waiting = { ...atStep("test"), waitingSince: 0 }
      expect(tick(waiting, world(allIn), patience).nudge).toBe("t1")
    })

    it("waits as long as a builder whose first version isn't in is at work, then rings it", () => {
      const waiting = { ...atStep("test"), waitingSince: 0 }
      const oneIn = { team: crew({ asked: true, firstIn: 1, working: true }) }
      expect(tick(waiting, world(oneIn), 10 * patience).nudge).toBeNull()
      expect(idAt(tick(waiting, world(oneIn), 10 * patience).run!)).toBe("test")
      const quietOneIn = { team: crew({ asked: true, firstIn: 1 }) }
      expect(tick(waiting, world(quietOneIn), patience).nudge).toBe("t2")
    })
  })

  context("at the first versions and the polish", () => {
    it("say nothing until a teammate has told the lead, then mark the lead's page", () => {
      expect(
        feed(atStep("first"), world({ ...everything, team: crew({ firstIn: 1 }) })).run?.doneAt,
      ).toBe(1)
      expect(feed(atStep("first"), world({ team: crew() })).run?.doneAt).toBeNull()
      expect(feed(atStep("polish"), world({ team: crew({ firstIn: 2 }) })).run?.doneAt).toBeNull()
      expect(coachNow(atStep("polish"), tourSteps, world(everything))).toMatchObject({
        click: ["lead-pane", "lead"],
        tab: "page",
        line: "Your call's in. Watch it grow.",
      })
    })

    it("wait for the person to look, unless a later beat has come meanwhile", () => {
      const first = world({ team: crew({ firstIn: 1 }) })
      const done = feed(atStep("first"), first, 1).run!
      // However long it waits: the person hasn't looked.
      expect(idAt(tick(done, first, 1e9).run!)).toBe("first")
      // The lead's next question has come: it takes the first versions' place, and the playtest,
      // the newcomer, comes before it.
      const nextAsk = world({
        roles: cast,
        team: withTester({ firstIn: 3 }),
        steer: { asking: true, row: "s1", answered: false },
      })
      expect(idAt(tick(done, nextAsk, 2).run!)).toBe("test")
    })
  })

  context("at the person's say in where the game goes", () => {
    const allIn = withTester({ firstIn: 3 })

    it("says nothing until the lead asks, and is done once the person answers", () => {
      expect(feed(atStep("steer"), world({ team: allIn })).run?.doneAt).toBeNull()
      const asking = world({ team: allIn, steer: { asking: true, row: "s1", answered: false } })
      expect(coachNow(atStep("steer"), tourSteps, asking)).toMatchObject({
        line: "It plays. Now say what it becomes.",
      })
      expect(feed(atStep("steer"), asking).run?.doneAt).toBeNull()
      const said = world({ team: allIn, steer: { asking: false, row: null, answered: true } })
      expect(idAt(feed(atStep("steer"), said, 3).run!)).toBe("polish")
    })

    it("rings a teammate whose first version is late, then the lead, never while anyone works or the person decides", () => {
      const waiting = (team: TourSignals["team"], steer?: TourSignals["steer"]) =>
        tick(
          { ...atStep("steer"), waitingSince: 0 },
          world({ team, ...(steer && { steer }) }),
          patience,
        )
      // A first version is still to come, and the team is quiet: the teammate is rung, so the
      // story never waits on it for ever.
      expect(waiting(crew({ firstIn: 1 })).nudge).toBe("t2")
      expect(waiting(crew({ firstIn: 1, working: true })).nudge).toBeNull()
      expect(waiting(allIn).nudge).toBe("t1")
      expect(waiting(allIn, { asking: true, row: "s1", answered: false }).nudge).toBeNull()
    })

    it("rings the playtester once it is the one left to report, not a builder", () => {
      const run = { ...atStep("steer"), waitingSince: 0 }
      const story = (team: TourSignals["team"]) =>
        world({ roles: cast, mates: { mate: quiet, tester: quiet }, team })
      expect(tick(run, story(withTester({ firstIn: 2 })), patience).nudge).toBe("t4")
      // Before both builders are in, a builder is rung.
      expect(tick(run, story(withTester({ firstIn: 1 })), patience).nudge).toBe("t2")
    })

    it("takes no question of the lead's before a first version is in for the person's say", () => {
      const early = world({ team: crew(), steer: { asking: true, row: "s1", answered: false } })
      expect(coachNow(atStep("steer"), tourSteps, early)).toBeNull()
      const settled = world({ team: crew(), steer: { asking: false, row: null, answered: true } })
      expect(idAt(feed(atStep("steer"), settled, 1).run!)).toBe("steer")
    })

    it("is over once the question, seen waiting, has left the Inbox", () => {
      const asking = world({ team: allIn, steer: { asking: true, row: "s1", answered: false } })
      const seen = feed(atStep("steer"), asking, 1).run!
      expect(seen.steered).toBe(true)
      // Gone, answered or not, as the Inbox lets settled entries go.
      expect(idAt(feed(seen, world({ team: allIn }), 2).run!)).toBe("polish")
    })

    it("goes where the team finished without the question", () => {
      const finished = world({ team: withTester({ firstIn: 3, polished: 3 }) })
      expect(idAt(feed(atStep("steer"), finished, 1).run!)).not.toBe("steer")
    })
  })

  context("with a teammate's own question", () => {
    const asking = world({ askingRow: "q1" })

    it("points at it in the Inbox, whatever the step, until it is answered", () => {
      for (const id of ["team", "talk", "first", "test"])
        expect(coachNow(atStep(id), tourSteps, asking)).toMatchObject({
          click: ["answers", "asking-row", "inbox-button"],
          line: "A teammate has a question for you.",
        })
      expect(coachNow(atStep("test"), tourSteps, world({ roles: cast }))?.line).toBe(
        "A playtester. It breaks your game before you do.",
      )
    })

    it("nudges no one while it waits", () => {
      const run = { ...atStep("first"), waitingSince: 0 }
      expect(nextTick(run, stepsFor(run), asking, patience)).toBeNull()
      expect(tick(run, asking, patience * 3)).toMatchObject({ nudge: null, run: { step: 9 } })
    })

    it("lets a step that holds a while, done, show its own caption first", () => {
      const held = { ...atStep("finish"), doneAt: 100 }
      expect(coachNow(held, tourSteps, asking)?.line).toBe("They're finishing it. Almost yours.")
      expect(coachNow({ ...held, doneAt: null }, tourSteps, asking)?.line).toBe(
        "A teammate has a question for you.",
      )
    })

    it("comes before a step waiting on the person's touch, which may wait long", () => {
      const waiting = { ...atStep("first"), doneAt: 100 }
      expect(coachNow(waiting, tourSteps, asking)?.line).toBe("A teammate has a question for you.")
    })

    it("lets a permission come first", () => {
      const both = world({ askingRow: "q1", permission: { terminalId: "t3" } })
      expect(coachNow(atStep("first"), tourSteps, both)?.line).toBe(
        "It's asking your permission. Read it first.",
      )
    })
  })

  context("at the finish", () => {
    const team = (part: Partial<TourSignals["team"]>): Partial<TourSignals> => ({
      team: withTester({ firstIn: 3, polished: 3, ...part }),
    })

    it("waits for every teammate, the playtester too, to say it is polished, quiet, with nothing asked of the person", () => {
      const done = (story: Partial<TourSignals>) => feed(atStep("finish"), world(story)).run?.doneAt
      // Both builders are polished; the playtester's last round is still to come.
      expect(done(team({ polished: 2 }))).toBeNull()
      expect(done(team({ working: true }))).toBeNull()
      expect(done({ ...team({}), askingRow: "q1" })).toBeNull()
      expect(done({ ...team({}), permission: { terminalId: "t2" } })).toBeNull()
      expect(done(team({}))).toBe(1)
    })

    it("moves on after its cap, whatever the team is doing", () => {
      const busy = world(team({ working: true }))
      const run = { ...atStep("finish"), stepAt: 0, waitingSince: 0 }
      expect(nextTick(run, stepsFor(run), busy, patience)).toBe(8 * 60_000)
      expect(idAt(tick(run, busy, 8 * 60_000 - 1).run!)).toBe("finish")
      expect(idAt(tick(run, busy, 8 * 60_000).run!)).toBe("play")
    })

    it("keeps the closing card back while a teammate's question waits", () => {
      const asking = feed(atStep("play"), world({ askingRow: "q1" }), 100)
      expect(asking.run?.doneAt).toBeNull()
      expect(tick(asking.run!, world({ askingRow: "q1" }), 1e9).run).not.toBeNull()
    })
  })

  context("in its nudges", () => {
    const patient = (id: string, seen: TourSignals, now = 0) => {
      const run = { ...atStep(id), waitingSince: now }
      return tick(run, seen, now + patience)
    }

    it("go to the lead by default", () => {
      expect(
        patient("team", world({ team: crew({ count: 1, named: 0, ids: ["t2"] }) })).nudge,
      ).toBe("t1")
    })

    it("go to the lead in a teammate's place while none is found", () => {
      expect(patient("first", bare()).nudge).toBe("t1")
    })

    it("go to a teammate while the files wait for one to write", () => {
      expect(patient("files", world()).nudge).toBe("t2")
    })

    it("move a step on after the nudge and as long again", () => {
      const run = { ...atStep("first"), waitingSince: 0 }
      const nudged = tick(run, world(), patience)
      expect(nudged).toMatchObject({ nudge: "t2", run: { nudged: true } })
      expect(idAt(tick(nudged.run!, world(), 2 * patience).run!)).toBe("test")
    })
  })

  context("at the end", () => {
    it("plays the game in the lead's pane: 20 seconds after the person clicks into it, the story ends", () => {
      const run = atStep("play")
      const held = feed(run, world(everything), 100)
      expect(showAgain(held.run!, tourSteps, world(everything))).toEqual({
        moves: [{ kind: "travel", terminalId: "t1" }],
        tab: { terminalId: "t1", key: "page" },
      })
      expect(coachNow(held.run!, tourSteps, world(everything))).toMatchObject({
        click: ["lead-pane", "lead"],
        line: "A whole team, one game. Go play.",
      })
      // Until they click into it, it waits.
      expect(nextTick(held.run!, tourSteps, world(), patience)).toBeNull()
      const playing = touch(held.run!, world(), 2_000).run!
      expect(nextTick(playing, tourSteps, world(), patience)).toBe(22_000)
      expect(tick(playing, world(), 21_999).run).not.toBeNull()
      expect(tick(playing, world(), 22_000)).toMatchObject({ run: null, end: "done" })
    })

    it("ends the story as the team finishes where there is no page to play", () => {
      const noPage = atStep("finish", false)
      const all = world({
        ...everything,
        served: false,
        shown: { page: null, model: null, changes: item("changes") },
      })
      const held = feed(noPage, all, 100)
      expect(held.run).toMatchObject({ doneAt: 100 })
      expect(coachNow(held.run!, stepsFor(noPage), all)?.line).toBe(
        "They're finishing it. Almost yours.",
      )
      expect(tick(held.run!, all, 100 + captionWaitMs + 4_000)).toMatchObject({
        run: null,
        end: "done",
      })
    })
  })

  context("with no page to run", () => {
    it("goes from the start to the team, then the pick, and plays the whole story to its end", () => {
      const { after, end } = through(false, [
        {},
        named,
        talking,
        sheet(true),
        sheet(false, true),
        questioned,
        answered,
        written,
        { team: crew({ asked: true, written: true, firstIn: 2, polished: 2 }) },
      ])
      // The lead asks nothing more here: its say waits until the builders are polished, then goes.
      expect(after).toEqual([
        "team",
        "talk",
        "ask",
        "ask",
        "mate-ask",
        "mate-ask",
        "files",
        "steer",
        "end",
      ])
      expect(end).toBe("done")
    })
  })
})

describe("The tour, with a run kept through a reload", () => {
  it("is dropped where its steps are another story's", () => {
    // A run of the old story, whose step ids differ, has no `page` and no `command`: not a run.
    sessionStorage.setItem(
      "novadeck.tour",
      JSON.stringify({
        terminalId: "t1",
        agent: "claude",
        brief: "launch",
        step: 2,
        stepId: "yours",
      }),
    )
    expect(readTourRun()).toBeNull()
  })

  it("is followed again at the same step", () => {
    const run: TourRun = {
      ...beginRun(
        { terminalId: "t1", agent: "claude", brief: "doorbell", command: "claude", page: true },
        0,
      ),
      step: 10,
    }
    sessionStorage.setItem("novadeck.tour", JSON.stringify({ ...run, stepId: "test" }))
    expect(readTourRun()).toMatchObject({ step: 10 })
    // At another index, the same id isn't there: dropped.
    sessionStorage.setItem("novadeck.tour", JSON.stringify({ ...run, stepId: "first" }))
    expect(readTourRun()).toBeNull()
    // Without a page, the story is shorter: the index names another step.
    sessionStorage.setItem("novadeck.tour", JSON.stringify({ ...run, page: false, stepId: "test" }))
    expect(readTourRun()).toBeNull()
  })

  it("drops a run kept at a beat the story no longer plays, as its model's", () => {
    const run = {
      ...beginRun(
        { terminalId: "t1", agent: "claude", brief: "doorbell", command: "claude", page: true },
        0,
      ),
      step: 7,
    }
    sessionStorage.setItem("novadeck.tour", JSON.stringify({ ...run, stepId: "shape" }))
    expect(readTourRun()).toBeNull()
  })

  it("drops a run of the story before, with its artist's steps", () => {
    const run = {
      ...beginRun(
        { terminalId: "t1", agent: "claude", brief: "doorbell", command: "claude", page: true },
        0,
      ),
      step: 10,
      artist: "t4",
      artistBriefed: true,
      artistDropped: false,
      startingSince: null,
    }
    sessionStorage.setItem("novadeck.tour", JSON.stringify({ ...run, stepId: "talk" }))
    expect(readTourRun()).toBeNull()
  })
})

describe("The tour, with a teammate at a screen of its own", () => {
  const quiet: LeadState = { kind: "agent", working: false, named: true, answered: true }
  const run = { ...begin(), step: 1 }
  const held = signals(quiet, true, {
    roles: { lead: "t1" },
    teamScreen: { terminalId: "t3", screen: "startup", program: "codex" },
  })

  it("points at that teammate, in its harness's words", () => {
    expect(coachNow(run, tourSteps, held)).toMatchObject({
      line: "A teammate wants an answer first. From you.",
      terminalId: "t3",
      click: ["terminal"],
    })
  })

  it("nudges no one while it holds", () => {
    expect(nextTick(run, tourSteps, held, patience)).toBeNull()
  })
})

describe("The tour, with an agent asking the person's permission", () => {
  const quiet: LeadState = { kind: "agent", working: false, named: true, answered: true }
  const wanted = signals(quiet, true, { permission: { terminalId: "t3" } })
  const run = { ...begin(), step: 1 }

  it("points at that agent's terminal, in a person's words", () => {
    expect(coachNow(run, steps, wanted)).toMatchObject({
      line: "It's asking your permission. Read it first.",
      terminalId: "t3",
      click: ["terminal"],
    })
  })

  it("lets a screen of the agent's own come first", () => {
    const screen = signals({ kind: "screen", screen: "startup" }, true, {
      permission: { terminalId: "t3" },
    })
    expect(coachNow(run, steps, screen)?.line).toBe("It wants an answer first. From you.")
  })

  it("counts no wait while it asks: no nudge, and none right after", () => {
    expect(nextTick(run, steps, wanted, patience)).toBeNull()
    const waited = stepRun(
      run,
      steps,
      { type: "tick", signals: wanted, now: patience * 3 },
      patience,
    )
    expect(waited.nudge).toBeNull()
    expect(waited.run!.step).toBe(run.step)
    expect(waited.run!.waitingSince).toBe(patience * 3)
  })
})

describe("The tour, with an agent whose program ended", () => {
  const quiet: LeadState = { kind: "agent", working: false, named: false, answered: false }
  const roles = { lead: "t1" }
  const startFor = (brief: "launch" | "doorbell" = "doorbell") =>
    beginRun({ terminalId: "t1", agent: "claude", brief, command: "claude", page: true }, 0)

  it("says it didn't start, with the lead's terminal marked, and counts no wait", () => {
    const run = startFor()
    const left = signals({ kind: "left" })
    expect(coachNow(run, tourSteps, left)).toMatchObject({
      line: "What? It didn't even start.",
      click: ["lead"],
    })
    expect(coachNow(run, tourSteps, left)?.note).toMatch(/End the tour and take it again/)
    expect(nextTick(run, tourSteps, left, patience)).toBeNull()
  })

  it("rings the lead's brief once its agent shows again, and the run carries on", () => {
    const run = startFor()
    const gone = stepRun(
      run,
      tourSteps,
      { type: "signals", signals: signals({ kind: "left" }), now: 1 },
      patience,
    )
    expect(gone).toMatchObject({ brief: false, nudge: null, run: { briefed: false, step: 0 } })
    const back = stepRun(
      gone.run!,
      tourSteps,
      { type: "signals", signals: signals(quiet), now: 2 },
      patience,
    )
    expect(back.brief).toBe(true)
    expect(back.run).toMatchObject({ briefed: true })
  })

  it("tells a teammate that left to take the tour again", () => {
    const left = signals(quiet, true, { roles, teamLeft: { terminalId: "t3" } })
    expect(coachNow(startFor(), tourSteps, left)).toMatchObject({
      line: "A teammate quit.",
      terminalId: "t3",
      note: "Its terminal says why. End the tour and take it again.",
    })
  })

  it("takes a normal start for no leaving", () => {
    const run = startFor()
    const outcome = stepRun(
      run,
      tourSteps,
      { type: "signals", signals: signals({ kind: "starting" }), now: 1 },
      patience,
    )
    expect(coachNow(run, tourSteps, signals({ kind: "starting" }))).toBe(tourSteps[0]!.coach)
    expect(outcome.run?.step).toBe(0)
  })
})

describe("The tour's parts that drop out", () => {
  const quiet: LeadState = { kind: "agent", working: false, named: true, answered: true }
  const working: LeadState = { kind: "agent", working: true, named: true, answered: true }
  const cast = { lead: "t1", mate: "t2", talker: "t2", tester: "t4" }
  const world = (story: Partial<TourSignals> = {}): TourSignals =>
    signals(quiet, true, {
      roles: cast,
      mates: { mate: quiet, talker: quiet, tester: quiet },
      ...story,
    })
  const run0 = (): TourRun =>
    beginRun(
      { terminalId: "t1", agent: "claude", brief: "doorbell", command: "claude", page: true },
      0,
    )
  const at = (id: string, parts: Partial<TourRun> = {}): TourRun => {
    const run = { ...run0(), briefed: true, ...parts }
    return { ...run, step: stepsOfRun(run).findIndex((step) => step.id === id) }
  }
  const feed = (run: TourRun, story: TourSignals, now: number) =>
    stepRun(run, stepsOfRun(run), { type: "signals", signals: story, now }, patience)
  const ids = (run: TourRun) => stepsOfRun(run).map(({ id }) => id)

  context("when the lead's run is declined", () => {
    it("goes on as it did when allowed: the page steps stay", () => {
      let run: TourRun = at("run")
      run = feed(run, world({ approving: true }), 1).run!
      run = feed(run, world({ served: true }), 2).run!
      expect(run).toMatchObject({ declined: false })
      expect(ids(run)).toContain("page")
      expect(stepsOfRun(run)[run.step]?.id).toBe("page")
      // Nothing is taken as declined later, however long it takes.
      expect(feed(run, world({ served: true }), 2 + 10 * declineMs).run?.declined).toBe(false)
    })

    it("drops the page steps once the approval is gone and no terminal opened, then plays on", () => {
      let run: TourRun = at("run")
      run = feed(run, world({ approving: true }), 1).run!
      // Gone, not served: a few seconds are allowed for the terminal to open.
      run = feed(run, world(), 100).run!
      expect(run.declined).toBe(false)
      expect(nextTick(run, stepsOfRun(run), world(), 1e9)).toBe(100 + declineMs)
      const after = feed(run, world(), 100 + declineMs)
      expect(after.run).toMatchObject({ declined: true })
      // The lead opens its team whether or not the person let it run the server.
      expect(stepsOfRun(after.run!)[after.run!.step]?.id).toBe("team")
      expect(ids(after.run!)).not.toContain("page")
      expect(ids(after.run!)).not.toContain("first")
      expect(ids(after.run!)).not.toContain("test")
      expect(ids(after.run!)).not.toContain("run")
    })

    // Declined at a later step (the lead asked only after the run step had moved on): the run
    // goes on at the next step of the whole story it still plays, or ends where none is left.
    it.each([
      ["page", "team"],
      ["first", "steer"],
      ["test", "steer"],
      ["polish", "finish"],
      ["play", "end"],
    ])("goes on from a dropped %s to %s", (from, to) => {
      let run: TourRun = at(from, { approvalSeen: true })
      run = feed(run, world(), 100).run!
      const after = feed(run, world(), 100 + declineMs)
      if (to === "end") return expect(after).toMatchObject({ run: null, end: "done" })
      expect(after.run).toMatchObject({ declined: true })
      expect(stepsOfRun(after.run!)[after.run!.step]?.id).toBe(to)
    })

    it("is not brought back by a reload", () => {
      const run: TourRun = { ...at("talk", { declined: true }), approvalSeen: true }
      sessionStorage.setItem("novadeck.tour", JSON.stringify({ ...run, stepId: "talk" }))
      expect(readTourRun()).toMatchObject({ declined: true, approvalSeen: false })
      // The same index of a story with the page would be another step: dropped.
      sessionStorage.setItem(
        "novadeck.tour",
        JSON.stringify({ ...run, declined: false, stepId: "talk" }),
      )
      expect(readTourRun()).toBeNull()
    })
  })

  context("in whom a step waits on", () => {
    const tickAt = (id: string, story: TourSignals) =>
      stepRun(
        { ...at(id), waitingSince: 0 },
        stepsOfRun(at(id)),
        { type: "tick", signals: story, now: patience },
        patience,
      )

    it("nudges the teammate the story waits on at the talk, the first versions and the finish", () => {
      expect(tickAt("talk", world({ roles: { lead: "t1", mate: "t2" } })).nudge).toBe("t2")
      expect(tickAt("first", world()).nudge).toBe("t2")
      expect(tickAt("finish", world()).nudge).toBe("t2")
    })

    it("counts no silence while that teammate works on its turn, though the lead is quiet", () => {
      const busy = world({ mates: { mate: working, tester: quiet } })
      expect(tickAt("first", busy).nudge).toBeNull()
      const run = { ...at("first"), waitingSince: 0 }
      expect(nextTick(run, stepsOfRun(run), busy, patience)).toBeNull()
      expect(nextTick(run, stepsOfRun(run), world(), patience)).toBe(patience)
    })
  })
})

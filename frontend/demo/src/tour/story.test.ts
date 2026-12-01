import { workspaceFromSeed } from "@novadeck/core/seed"
import { createWorkspaceStore } from "@novadeck/core/store"
import type { TerminalMetadata, Workspace } from "@novadeck/core/types"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { demoTurns } from "../agents/turns"
import { plainDemo } from "../index"
import { demoTourFolder, isDemoTour, type DemoTour } from "../tour"
import { demoRun } from "../tour-runs"
import {
  diffsOf,
  heroOf,
  hunkOf,
  mainOf,
  pageContent,
  pitches,
  playtester,
  gameFile,
  teamParts,
  worldFile,
  tourEntries,
  written,
} from "./content"
import {
  buildLine,
  chosenDirection,
  chosenHero,
  chosenOption,
  directions,
  firstVersion,
  mateAskOptions,
  mateAskSubject,
  pickOption,
  pitchAsk,
  pitchSubject,
  pitchesNote,
  playtestNote,
  playtestReport,
  polishedNote,
  replayLine,
  serverName,
  steerAsk,
  steerSubject,
  teammateCommand,
  teammateLines,
  tourStoryMs,
} from "./story"

const key = { projectId: "p", workspaceSessionId: "s", terminalId: "t" }

// The words of a page's snapshot, as its SVG writes them.
const drawn = (hero: Parameters<typeof pageContent>[0]) => {
  const content = pageContent(hero, 1)
  if (content.state !== "ready" || content.content.kind !== "page") throw new Error("no page")
  return decodeURIComponent(content.content.snapshot!.split(",")[1]!)
}

describe("the story's pieces", () => {
  it("starts a teammate on its harness and the lead's model", () => {
    expect(teammateCommand("claude")).toBe("claude --model haiku")
  })

  it("pitches the builders' three games as the runner's ask does: options with a title and a line each", () => {
    const terminal = { id: "t", name: "Game lead", handle: "fox" } as TerminalMetadata
    const entry = pitchAsk(key, terminal, "claude", "Tour", 5)
    expect(entry).toMatchObject({
      kind: "ask",
      stopped: false,
      source: { terminalId: "t", handle: "fox", agent: "claude", projectName: "Tour" },
      ask: { subject: pitchSubject, shape: { type: "options" } },
    })
    if (entry.kind !== "ask" || entry.ask.shape.type !== "options") throw new Error("no pitch")
    expect(entry.ask.shape.options.map(({ label, summary }) => [label, summary])).toEqual(
      pitches.map(({ title, line }) => [title, line]),
    )
  })

  it("has Rules send the lead the three as its task words them: Pitches:, then one per line", () => {
    const [first, ...lines] = pitchesNote.split("\n")
    expect(first).toBe("Pitches:")
    expect(lines).toEqual(pitches.map(({ title, line }) => `${title}: ${line}`))
  })

  it("takes the pitch picked, else the person's own words, else the first pitch", () => {
    expect(chosenHero(pickOption(1))).toMatchObject({ title: pitches[1].title, goal: "hill" })
    expect(chosenHero(pickOption(0))).toMatchObject({ title: pitches[0].title, goal: "vault" })
    expect(chosenHero(pickOption("Bank job"))).toMatchObject({ title: "Bank job", goal: "vault" })
    expect(chosenHero(pickOption("Pirates"))).toMatchObject({ title: "Pirates", goal: "tag" })
    expect(chosenHero(pickOption(7))).toMatchObject({ title: pitches[0].title })
    expect(chosenHero(undefined)).toMatchObject({ title: pitches[0].title })
    expect(chosenOption(pickOption(1), mateAskOptions)).toBe("Cover to hide behind")
    expect(chosenOption(pickOption("teleport"), mateAskOptions)).toBe("teleport")
    expect(chosenOption(undefined, mateAskOptions)).toBe("Hazards that hurt")
  })

  it("asks where the game goes next with the playtester's three directions, which its report lists", () => {
    const terminal = { id: "t", name: "Game lead", handle: "fox" } as TerminalMetadata
    const entry = steerAsk(key, terminal, "claude", "Tour", 5)
    expect(entry).toMatchObject({
      kind: "ask",
      source: { terminalId: "t", handle: "fox" },
      ask: { subject: steerSubject, shape: { type: "options" } },
    })
    if (entry.kind !== "ask" || entry.ask.shape.type !== "options") throw new Error("no ask")
    expect(entry.ask.shape.options.map(({ label }) => label)).toEqual(
      directions.map(({ label }) => label),
    )
    expect(chosenDirection(pickOption(1))).toBe(directions[1])
    expect(chosenDirection(pickOption("a flood"))).toBe("a flood")
    expect(chosenDirection(undefined)).toBe(directions[0])
    // "Playtester: first version in", then a direction a line, as its task words it.
    const [first, ...lines] = playtestReport.split("\n")
    expect(first).toBe(firstVersion(playtester.role))
    expect(lines).toEqual(directions.map(({ label, summary }) => `${label}: ${summary}`))
  })

  it("draws the grey placeholder with its bots, and the game picked in its world", () => {
    expect(drawn(undefined)).toContain("YOUR GAME GOES HERE")
    const heist = drawn(heroOf(0))
    expect(heist).toContain("NEON HEIST")
    expect(heist).not.toBe(drawn(heroOf(1)))
    // Each pitch is in a world of its own, and own words find theirs.
    expect(new Set([0, 1, 2].map((n) => heroOf(n).world)).size).toBe(3)
    expect(heroOf("Pirates on the docks")).toMatchObject({ world: "docks", actor: "drone" })
    // The bots are there from the start.
    expect(drawn(undefined).match(/class="bot"/g)).toHaveLength(4)
  })

  it("changes the seed's two files, and only those, in the merged preview and the diffs", () => {
    for (const path of [gameFile, worldFile]) {
      expect(mainOf(path)?.length).toBeGreaterThan(4)
      expect(hunkOf(path, undefined)).toBeUndefined()
      expect(hunkOf(path, heroOf(0))).toMatchObject({ at: 5, applies: true })
    }
    expect(mainOf("src/main.js")).toBeUndefined()
    expect(hunkOf(gameFile, heroOf(0))!.lines.join("\n")).toContain('"vault"')
    expect(hunkOf(worldFile, heroOf(0))!.lines.join("\n")).toContain('setting: "streets"')
    const diffs = diffsOf([written.game, written.world], heroOf(2))
    expect(Object.keys(diffs)).toEqual([gameFile, worldFile])
    expect(diffs[worldFile]!.run!.after).toContain("GRID TAG")
    expect(diffs[worldFile]!.run!.after).toContain('hero: "mech"')
    // The counts the changes list shows are the diffs' own.
    for (const file of [written.game, written.world]) {
      const lines = diffsOf([file], heroOf(0))[file.path]!.run!.hunks.flatMap((hunk) => hunk.lines)
      expect(lines.filter(({ kind }) => kind === "add")).toHaveLength(file.added)
      expect(lines.filter(({ kind }) => kind === "remove")).toHaveLength(file.removed)
    }
  })

  it("lists the new seed", () => {
    expect(tourEntries).toContain(gameFile)
    expect(tourEntries).toContain(worldFile)
    expect(tourEntries).toContain("kit/settings/streets.js")
    expect(tourEntries).toContain("kit/README.md")
  })
})

// The demo's workspace whose first project is the tour's, with the lead's terminal started there.
const open = async (setup?: (tour: DemoTour) => void) => {
  const backend = plainDemo("plain", undefined, undefined, demoTurns(), true)
  const tour = backend.tour
  if (!isDemoTour(tour)) throw new Error("no demo tour")
  const seeded = workspaceFromSeed(backend.seed, { view: "grid", windowedView: "grid", now: 0 })
  const store = createWorkspaceStore(
    {
      ...seeded,
      projects: seeded.projects.map((each, index) =>
        index === 0 ? { ...each, directory: demoTourFolder } : each,
      ),
    },
    backend.commit,
  )
  backend.commit(store.getSnapshot(), [])
  backend.start!({ dispatch: (actions) => store.transact(actions as never), open: () => {} })
  setup?.(tour)
  await tour.prepare().catch(() => undefined)
  const project = store.getSnapshot().projects[0]!
  const target = { projectId: project.id, workspaceSessionId: project.history[0]!.id }
  const add = async (command?: string) => {
    const terminal = backend.newTerminal({
      target,
      directory: demoTourFolder,
      ...(command && { launch: { command } }),
    })
    store.transact([{ type: "terminal/add", target, terminal }])
    await vi.dynamicImportSettled()
    return terminal.id
  }
  const lead = await add(demoRun("claude").command)
  const session = () =>
    store
      .getSnapshot()
      .projects.find((each) => each.id === project.id)!
      .history.find((each) => each.id === target.workspaceSessionId)!
  const workspace = (): Workspace => store.getSnapshot()
  const at = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms)
  }
  const terminals = () => session().state.roster.terminals
  const items = () => session().state.items
  const works = () => backend.works!.state.getSnapshot().works
  const approvals = () => backend.approvals!.pending.getSnapshot()
  // The person answers the lead's ask to run the game's server, which it makes as the sheet is
  // answered.
  const allow = async (approved = true) => {
    const most = tourStoryMs.ask + 3_000
    // eslint-disable-next-line no-await-in-loop -- The clock moves on until the ask is there.
    for (let waited = 0; approvals().length === 0 && waited < most; waited += 100) await at(100)
    backend.approvals!.answer(approvals()[0]!.requestId, approved)
  }
  return {
    backend,
    tour,
    session,
    workspace,
    at,
    lead,
    project: project.id,
    add,
    terminals,
    items,
    works,
    approvals,
    allow,
  }
}

type Demo = Awaited<ReturnType<typeof open>>

const messagesOf = (backend: Demo["backend"]) => {
  const state = backend.messages!.state.getSnapshot()
  const distinct = new Map(
    Object.values(state.terminals)
      .flatMap((each) => each.threads.flatMap((thread) => thread.messages))
      .map((message) => [message.id, message]),
  )
  return [...distinct.values()]
}

const sheetOf = (backend: Demo["backend"]) =>
  backend.inbox!.state.getSnapshot().items.filter((entry) => entry.kind === "ask")

// The person answers a question of the lead's, by its subject, once it waits.
const answerAsk = (backend: Demo["backend"], subject: string, answer: number | string = 0) => {
  const entry = sheetOf(backend).find(
    (each) => each.kind === "ask" && each.ask.subject === subject && !each.settled,
  )
  if (!entry) throw new Error(`no "${subject}" waits`)
  backend.inbox!.answer(entry.id, pickOption(answer))
}

// Whether a question by that subject waits in the Inbox.
const waits = (backend: Demo["backend"], subject: string) =>
  sheetOf(backend).some((each) => each.ask.subject === subject && !each.settled)

// The texts of the messages from one terminal to another.
const between = (backend: Demo["backend"], from: string, to: string) =>
  messagesOf(backend)
    .filter(
      (each) =>
        each.from.kind === "agent" &&
        each.from.terminalId === from &&
        each.to.kind === "agent" &&
        each.to.terminalId === to,
    )
    .map(({ text }) => text)

describe("the story in the demo", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  // The clock moves on, a little at a time, until `ready` holds, as the story's timers fire.
  const until = async (demo: Demo, ready: () => boolean, most = 30_000) => {
    // eslint-disable-next-line no-await-in-loop -- The clock moves on until it holds.
    for (let waited = 0; !ready() && waited < most; waited += 100) await demo.at(100)
    expect(ready()).toBe(true)
  }
  // The lead's team, as it opened it, in order.
  const teamOf = (demo: Demo) => demo.terminals().filter((each) => each.ledBy === demo.lead)
  // Plays the story up to the lead's pitch waiting in the Inbox: the run allowed (or not).
  const toPitch = async (demo: Demo, allowed = true) => {
    await demo.allow(allowed)
    await until(demo, () => waits(demo.backend, pitchSubject))
  }
  // Then the pick, up to the lead's second question waiting.
  const toSteer = async (demo: Demo, pick: number | string = 0) => {
    await toPitch(demo)
    demo.tour.answerSheet(pick)
    await until(demo, () => waits(demo.backend, steerSubject))
  }
  // Then where the game goes next, up to the lead's end of turn: every teammate polished.
  const toEnd = async (demo: Demo, direction: number | string = 0) => {
    await toSteer(demo)
    answerAsk(demo.backend, steerSubject, direction)
    await until(demo, () =>
      messagesOf(demo.backend).some(({ text }) => text === polishedNote(playtester.role)),
    )
  }

  it("asks to run the game's server before anything else; allowed, opens a terminal of its own and shows the grey placeholder, then its builders", async () => {
    const demo = await open()
    const { backend, at, lead, terminals, items, approvals } = demo
    // It opens nobody while the person has the approval to answer, however long they take.
    await at(60_000)
    expect(teamOf(demo)).toEqual([])
    expect(sheetOf(backend)).toEqual([])
    expect(approvals()).toHaveLength(1)
    expect(approvals()[0]).toMatchObject({
      from: lead,
      terminalId: lead,
      action: { type: "run", command: "node dev.mjs 5173", cwd: demoTourFolder },
    })
    expect(items().some((item) => item.kind === "page")).toBe(false)
    backend.approvals!.answer(approvals()[0]!.requestId, true)
    await at(500)
    expect(approvals()).toEqual([])
    const server = terminals().find((each) => each.name === serverName)!
    expect(server).toMatchObject({ openedBy: lead })
    expect(server.ledBy).toBeUndefined()
    // The page first, the skeleton playing already, then the builders.
    await until(demo, () => items().some((item) => item.kind === "page"))
    expect(items().find((item) => item.kind === "page")).toMatchObject({
      holder: { terminalId: lead },
      url: "http://127.0.0.1:5173/",
    })
    expect(teamOf(demo)).toEqual([])
    await until(demo, () => teamOf(demo).length === 2)
  })

  it("opens Rules and World, which pitch each other and argue before Rules sends the lead the three, and builds nothing before the person picks", async () => {
    const demo = await open()
    await toPitch(demo)
    const [rules, world] = teamOf(demo) as [TerminalMetadata, TerminalMetadata]
    expect(teamOf(demo).map((each) => each.name)).toEqual(teamParts.map(({ role }) => role))
    for (const mate of teamOf(demo)) expect(mate.titleSource?.kind).toBe("agent")
    // The lead gave Rules World's handle; the builders traded two pitches each, and a take.
    expect(between(demo.backend, demo.lead, rules.id)).toEqual([`World is ${world.handle}.`])
    expect(between(demo.backend, rules.id, world.id)).toHaveLength(2)
    expect(between(demo.backend, world.id, rules.id)).toHaveLength(2)
    const first = messagesOf(demo.backend).find(
      ({ from, to }) => from.kind === "agent" && to.kind === "agent" && to.terminalId === world.id,
    )
    expect(first?.from).toMatchObject({ terminalId: rules.id })
    // Rules sent the lead the three, and the lead asks the person.
    expect(between(demo.backend, rules.id, demo.lead)).toEqual([pitchesNote])
    expect(sheetOf(demo.backend)).toEqual([
      expect.objectContaining({
        source: expect.objectContaining({ terminalId: demo.lead }),
        ask: expect.objectContaining({ subject: pitchSubject }),
      }),
    ])
    // However long the person takes, nobody builds.
    await demo.at(60_000)
    expect(
      demo.works().filter((work) => teamOf(demo).some(({ id }) => id === work.terminalId)),
    ).toEqual([])
    expect(waits(demo.backend, pitchSubject)).toBe(true)
  })

  it("builds the game picked: each builder's worktree changes its own seed file, and they tell each other what they export", async () => {
    const demo = await open()
    await toSteer(demo, 1)
    const [rules, world] = teamOf(demo) as [TerminalMetadata, TerminalMetadata]
    const hero = heroOf(1)
    expect(between(demo.backend, demo.lead, rules.id)).toContain(buildLine("Rules", hero))
    expect(between(demo.backend, demo.lead, world.id)).toContain(buildLine("World", hero))
    const filesOf = (terminalId: string) =>
      demo.works().find((work) => work.terminalId === terminalId)?.files
    expect(filesOf(rules.id)).toEqual([expect.objectContaining({ path: gameFile })])
    expect(filesOf(world.id)).toEqual([expect.objectContaining({ path: worldFile })])
    expect(
      demo
        .items()
        .filter((item) => item.kind === "changes")
        .map((item) => item.holder),
    ).toEqual([{ terminalId: rules.id }, { terminalId: world.id }])
    expect(between(demo.backend, rules.id, world.id)).toContain(teammateLines.game)
    expect(between(demo.backend, world.id, rules.id)).toContain(teammateLines.world)
    for (const { role } of teamParts)
      expect(messagesOf(demo.backend).map(({ text }) => text)).toContain(firstVersion(role))
    // Its writes are in the Files feed, under its handle.
    const feed = demo.backend.files!.state.getSnapshot()
    const touched = Object.values(feed.projects).flatMap((project) =>
      Object.entries(project.changes).filter(([path]) => path === gameFile),
    )
    expect(touched[0]?.[1].touched).toHaveProperty(rules.handle!)
    // The merged preview of the rules shows the game picked.
    const preview = await demo.backend.works!.preview(demo.project, gameFile)
    expect(preview.works).toHaveLength(1)
    expect(preview.works[0]!.hunks[0]!.lines.join("\n")).toContain('"hill"')
  })

  it("opens the playtester third, once both first versions are in, which tells Rules what's broken and the lead three directions", async () => {
    const demo = await open()
    await toPitch(demo)
    demo.tour.answerSheet()
    await until(demo, () => teamOf(demo).length === 3)
    const said = () => messagesOf(demo.backend).map(({ text }) => text)
    for (const { role } of teamParts) expect(said()).toContain(firstVersion(role))
    const [rules, , tester] = teamOf(demo) as [TerminalMetadata, TerminalMetadata, TerminalMetadata]
    await until(demo, () => tester.id !== undefined && teamOf(demo)[2]!.name === playtester.role)
    // It plays a while before it reports: the lead hasn't asked yet.
    expect(waits(demo.backend, steerSubject)).toBe(false)
    await until(demo, () => waits(demo.backend, steerSubject))
    expect(between(demo.backend, tester.id, rules.id)).toEqual([playtestNote])
    expect(between(demo.backend, tester.id, demo.lead)).toEqual([playtestReport])
    // It changes no file.
    expect(demo.works().some((work) => work.terminalId === tester.id)).toBe(false)
  })

  it("has each builder polish only once its part comes, then the playtester play once more before the lead ends", async () => {
    const demo = await open()
    await toSteer(demo)
    const [rules, world, tester] = teamOf(demo) as [
      TerminalMetadata,
      TerminalMetadata,
      TerminalMetadata,
    ]
    const said = () => messagesOf(demo.backend).map(({ text }) => text)
    // However long the person takes, nobody polishes.
    await demo.at(60_000)
    for (const { role } of teamParts) expect(said()).not.toContain(polishedNote(role))
    answerAsk(demo.backend, steerSubject, 2)
    await until(demo, () => said().includes(polishedNote(playtester.role)))
    expect(between(demo.backend, demo.lead, rules.id)).toContain(directions[2].parts.Rules)
    expect(between(demo.backend, demo.lead, world.id)).toContain(directions[2].parts.World)
    for (const { role } of teamParts) expect(said()).toContain(polishedNote(role))
    expect(between(demo.backend, demo.lead, tester.id)).toEqual([replayLine])
    // The playtester's polish comes last, after the lead's word to play once more.
    expect(said().indexOf(polishedNote(playtester.role))).toBeGreaterThan(
      said().indexOf(replayLine),
    )
    expect(sheetOf(demo.backend).filter((entry) => !entry.settled)).toEqual([])
  })

  it("hands out the person's own words as the builders' part, and takes the first direction where the question is dismissed", async () => {
    const own = await open()
    await toEnd(own, "a flood")
    const said = messagesOf(own.backend).map(({ text }) => text)
    expect(said).toEqual(expect.arrayContaining(teamParts.map(({ role }) => `${role}: a flood`)))
    const dismissed = await open()
    await toSteer(dismissed)
    const entry = sheetOf(dismissed.backend).find((each) => !each.settled)!
    dismissed.backend.inbox!.dismiss?.(entry.id)
    await until(dismissed, () =>
      messagesOf(dismissed.backend).some(({ text }) => text === directions[0].parts.Rules),
    )
  })

  it("takes the first pitch where the sheet is dismissed", async () => {
    const demo = await open()
    await toPitch(demo)
    demo.backend.inbox!.dismiss?.(sheetOf(demo.backend)[0]!.id)
    const [rules] = teamOf(demo) as [TerminalMetadata]
    await until(demo, () => between(demo.backend, demo.lead, rules.id).length > 1)
    expect(between(demo.backend, demo.lead, rules.id)).toContain(buildLine("Rules", heroOf(0)))
  })

  it("goes on without a page where the person says no: the builders pitch and build, with no playtester and no second question", async () => {
    const demo = await open()
    await toPitch(demo, false)
    expect(demo.items().some((item) => item.kind === "page")).toBe(false)
    expect(demo.terminals().some((each) => each.name === serverName)).toBe(false)
    demo.tour.answerSheet()
    await until(demo, () =>
      teamParts.every(({ role }) =>
        messagesOf(demo.backend).some(({ text }) => text === polishedNote(role)),
      ),
    )
    await demo.at(10_000)
    expect(teamOf(demo)).toHaveLength(2)
    expect(waits(demo.backend, steerSubject)).toBe(false)
  })

  it("has no page to run where the computer has no Node or Python", async () => {
    vi.useRealTimers()
    const backend = plainDemo("plain", undefined, undefined, demoTurns())
    const tour = backend.tour
    if (!isDemoTour(tour)) throw new Error("no demo tour")
    tour.follow(() => undefined)
    tour.goNoPage()
    await expect(tour.prepare()).resolves.toMatchObject({ page: false })
    // The lead's player takes the plan as it starts; the run after has its page again.
    tour.take()
    await expect(tour.prepare()).resolves.toMatchObject({ page: true })
  })

  it("opens its builders at once where there is no page, asking for no command", async () => {
    const demo = await open((each) => each.goNoPage())
    await until(demo, () => waits(demo.backend, pitchSubject))
    expect(demo.approvals()).toEqual([])
    expect(teamOf(demo)).toHaveLength(2)
  })

  it("has World ask its own question while Rules works on, and polish only once it is answered and the lead sent its part", async () => {
    const demo = await open((each) => each.goMateAsks())
    await toSteer(demo)
    const world = teamOf(demo).find((each) => each.name === "World")!
    const asks = () => sheetOf(demo.backend).filter((entry) => !entry.settled)
    const own = () => asks().filter(({ ask }) => ask.subject === mateAskSubject)
    expect(own()).toHaveLength(1)
    expect(own()[0]).toMatchObject({
      source: { terminalId: world.id },
      ask: { subject: mateAskSubject, shape: { type: "options" } },
    })
    const said = () => messagesOf(demo.backend).map(({ text }) => text)
    // Both first versions are in: the playtester played and the lead asks where next as well.
    expect(said()).toEqual(expect.arrayContaining(teamParts.map(({ role }) => firstVersion(role))))
    answerAsk(demo.backend, steerSubject)
    await until(demo, () => said().includes(polishedNote("Rules")))
    // World, which waits on the person's answer, did not polish.
    await demo.at(60_000)
    expect(said()).not.toContain(polishedNote("World"))
    expect(said()).not.toContain(replayLine)
    demo.tour.answerMate(1)
    await until(demo, () => said().includes(polishedNote(playtester.role)))
    expect(asks()).toHaveLength(0)
    expect(said()).toContain(polishedNote("World"))
  })

  it("keeps Rules quiet until nudged, the pitches with it, and stops with the agent", async () => {
    const demo = await open((each) => each.goQuietMate())
    await demo.allow()
    await until(demo, () => teamOf(demo).length === 2)
    await demo.at(10_000)
    const rules = teamOf(demo)[0]!
    expect(rules.name).not.toBe("Rules")
    expect(sheetOf(demo.backend)).toEqual([])
    await demo.tour.nudge!(rules.id)
    await until(demo, () => waits(demo.backend, pitchSubject))
    expect(demo.terminals().find((each) => each.id === rules.id)?.name).toBe("Rules")
    demo.tour.stop()
    expect(demo.terminals().find((each) => each.id === demo.lead)?.state).toBe("exited")
  })

  it("waits for a nudge before opening its team, once its page is up", async () => {
    const demo = await open((each) => each.goQuietTeam())
    await demo.allow()
    await until(demo, () => demo.items().some((item) => item.kind === "page"))
    await demo.at(10_000)
    expect(teamOf(demo)).toEqual([])
    await demo.tour.nudge!(demo.lead)
    await until(demo, () => teamOf(demo).length === 2)
  })

  it("leaves the lead's program ended, its shell back, where it exits to its shell", async () => {
    const { tour, at, lead, terminals } = await open()
    await at(100)
    tour.exitToShell()
    expect(terminals().find((each) => each.id === lead)).toMatchObject({
      state: "idle",
      agentRan: true,
    })
  })

  it("lists the tour's repo in its Files panel, and no other project's", async () => {
    const { backend, project } = await open()
    const root = await backend.files!.list(project, "")
    expect(root.entries.map((entry) => entry.name)).toContain("src")
    expect(root.entries.find((entry) => entry.name === "vendor")).toMatchObject({ ignored: true })
  })

  it("keeps the project, or fails to once, as the closing card says", async () => {
    const { tour } = await open()
    await expect(tour.keep!()).resolves.toBeUndefined()
    tour.failKeep()
    await expect(tour.keep!()).rejects.toThrow("can't be written")
    await expect(tour.keep!()).resolves.toBeUndefined()
  })
})

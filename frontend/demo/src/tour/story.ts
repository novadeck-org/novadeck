import type { AgentName } from "@novadeck/core/harnesses"
import type { InboxAnswer, InboxEntry } from "@novadeck/core/inbox"
import type { BackendAction, TerminalKey } from "@novadeck/core/port"
import type { TerminalMetadata } from "@novadeck/core/types"

import type { DemoTurns } from "../agents/turns"
import { demoTourFolder, type DemoTour, type TourStage } from "../tour"
import { demoRun } from "../tour-runs"
import { planFile, worktreeRoot } from "../works"
import { terminalOf } from "../workspace"
import {
  builderPitches,
  changesOf,
  diffsOf,
  heroOf,
  pageContent,
  pitchTakes,
  pitches,
  playtester,
  serverCommand,
  teamParts,
  written,
  type Hero,
  type Written,
} from "./content"

// The story of the tour, as a runner would report it once the lead described itself: the lead
// asks to run the game's server, and once the person has allowed that, shows its page, the
// seed's grey placeholder. It opens two builders, Rules and World, who pitch each other games
// (each a world, a hero and the play), argue over them and settle three, which Rules sends the lead ("Pitches:"); the lead asks the
// person which one to build. With the pick it sends each builder its part; they tell each other
// what they export, one of them asks the person a question of its own, and each shows its work
// and tells the lead its first version is in. Once both are in, the lead opens a playtester,
// which plays, tells a builder what's broken, and sends the lead three directions; the lead asks
// the person where the game goes next and sends each builder its part. Each builds it and says it
// is polished, the lead has the playtester play once more, and it says it is polished too.
// Every step reaches the UI as the real thing does: terminals the lead leads, messages between
// them, Inbox asks, works that change files, items on the agents' bars, writes in the Files
// panel.

// How long each step takes: short and fixed, so specs run fast. The person's answers, and their
// yes to the command, wait as long as they take. The lead asks to run its command a moment after
// it named itself (`ask`), as a real one takes a while to: the tour's first line holds for its
// box to show and be read, but gives way to an approval at once, so an ask in the first moment
// would skip it on a slow screen: the line waits for its act's wipe (1.3 s), then a settled view
// (0.5 s, up to 2.5 s more on a screen that doesn't settle: frontend/tour's Stage), up to 4.3 s,
// which a 2 s ask beat on a loaded macOS runner (2026-11-30). The playtester's first round is
// long enough for the tour to come to it after the first versions' beat, as a real one's game
// takes a while.
export const tourStoryMs = {
  open: 300,
  ask: 6_000,
  bind: 300,
  work: 300,
  talk: 300,
  show: 400,
  play: 8_000,
} as const

export const serverName = "Game server"

export const pitchSubject = "Which game shall we build?"

// The builder that asks the person a question of its own, where the story is told to: World,
// about what its world adds.
export const mateAskSubject = "What should the world add?"
export const mateAskOptions = [
  "Hazards that hurt",
  "Cover to hide behind",
  "Lights on the goal",
] as const

// The lead's second question, once the playtester has played: where the game goes next, the
// playtester's three directions, and what each builder is told its part is.
export const steerSubject = "Where should it go next?"
export const directions = [
  {
    label: "A boss bot",
    summary: "One big bot guards the goal, with moves of its own.",
    parts: {
      Rules: "Rules: add the boss bot, its health, its gun and its moves.",
      World: "World: make the boss a mech twice the size, and give it a lair.",
    },
  },
  {
    label: "Power-ups",
    summary: "Pickups that change how you play for a few seconds.",
    parts: {
      Rules: "Rules: make each pickup change the rules for five seconds.",
      World: "World: give each pickup its look, and say the active one in the HUD.",
    },
  },
  {
    label: "Sudden death",
    summary: "The last 30 seconds close the world in, and one hit knocks you out.",
    parts: {
      Rules: "Rules: in the last 30 seconds, one hit knocks you out.",
      World: "World: close the world in for the last 30 seconds, and flash the HUD.",
    },
  },
] as const

type Direction = (typeof directions)[number]

// What a teammate tells the lead as its work comes along, as its task words it.
export const firstVersion = (role: string): string => `${role}: first version in`
export const polishedNote = (role: string): string => `${role}: polished`

// What Rules sends the lead once the builders settled their three: "Pitches:", then one per line.
export const pitchesNote = `Pitches:\n${pitches.map(({ title, line }) => `${title}: ${line}`).join("\n")}`

// What the lead sends a builder with the person's pick: its part of the plan.
export const buildLine = (role: string, hero: Hero): string =>
  `Build: ${hero.title}, ${role === "Rules" ? "its rules and bots in src/game.js" : "its world, hero and look in src/world.js"}. ${planFile} has the rest.`

// What the playtester tells the builder at fault, and the lead, after its first round.
export const playtestNote = "Rules: the bots only wander. Point bot() at the goal."
export const playtestReport = `${firstVersion(playtester.role)}\n${directions
  .map(({ label, summary }) => `${label}: ${summary}`)
  .join("\n")}`
export const replayLine = "The pick is built: play it once more."

const target = ({ projectId, workspaceSessionId }: TerminalKey) => ({
  projectId,
  workspaceSessionId,
})

// The command a teammate's terminal runs, as `open_agent` starts an agent: its harness, on the
// model the tour's lead runs on.
export const teammateCommand = (harness: AgentName): string =>
  `${harness} --model ${demoRun(harness).model}`

// A terminal the lead opened: led by it, as `open_agent` makes it.
export const openedTeammate = (
  key: TerminalKey,
  terminal: TerminalMetadata,
  lead: string,
): BackendAction => ({
  type: "terminal/add",
  target: target(key),
  terminal: { ...terminal, ledBy: lead, openedBy: lead },
  // As the runner opens an agent's terminal: beside the person's, not over it.
  select: false,
})

// A terminal the lead opened with `open_terminal`: its own, led by no one, titled by the lead.
export const openedShell = (
  key: TerminalKey,
  terminal: TerminalMetadata,
  lead: string,
  by: string,
): BackendAction => ({
  type: "terminal/add",
  target: target(key),
  terminal: {
    ...terminal,
    name: serverName,
    titleSource: { kind: "agent", by },
    openedBy: lead,
  },
  select: false,
})

// An agent's describe: its terminal takes the name, as the agent's own, by its handle.
export const namedAs = (key: TerminalKey, name: string, by: string): BackendAction => ({
  type: "terminal/update",
  target: target(key),
  terminalId: key.terminalId,
  name,
  titleSource: { kind: "agent", by },
})

const sourceOf = (
  key: TerminalKey,
  terminal: TerminalMetadata,
  harness: AgentName,
  projectName: string,
): InboxEntry["source"] => ({
  projectId: key.projectId,
  workspaceSessionId: key.workspaceSessionId,
  terminalId: key.terminalId,
  handle: terminal.handle ?? "",
  agent: harness,
  title: terminal.name,
  projectName,
})

// An ask for options, as the runner's `ask` makes its entry: from `key`'s terminal.
const optionsAsk = (
  id: string,
  key: TerminalKey,
  terminal: TerminalMetadata,
  harness: AgentName,
  projectName: string,
  at: number,
  ask: { readonly subject: string; readonly body: string },
  options: readonly { readonly label: string; readonly summary: string | null }[],
): InboxEntry => ({
  id,
  kind: "ask",
  source: sourceOf(key, terminal, harness, projectName),
  at,
  stopped: false,
  seen: false,
  ask: {
    subject: ask.subject,
    body: ask.body,
    details: null,
    hardToUndo: null,
    shape: {
      type: "options",
      options: options.map(({ label, summary }) => ({ label, summary, details: null, code: null })),
      recommend: null,
    },
  },
})

// The lead's pitch: the three games its builders settled, each a title and a line, from the
// lead's own terminal, the agent waiting.
export const pitchAsk = (
  key: TerminalKey,
  terminal: TerminalMetadata,
  harness: AgentName,
  projectName: string,
  at: number,
): InboxEntry =>
  optionsAsk(
    `tour-ask-${key.terminalId}`,
    key,
    terminal,
    harness,
    projectName,
    at,
    { subject: pitchSubject, body: "Pick one, or write your own: the team builds it." },
    pitches.map(({ title, line }) => ({ label: title, summary: line })),
  )

// A builder's own question, from its terminal, the agent working on meanwhile.
export const mateAsk = (
  key: TerminalKey,
  terminal: TerminalMetadata,
  harness: AgentName,
  projectName: string,
  at: number,
): InboxEntry =>
  optionsAsk(
    `tour-ask-${key.terminalId}`,
    key,
    terminal,
    harness,
    projectName,
    at,
    {
      subject: mateAskSubject,
      body: "Each takes the game another way. Pick one, or say your own.",
    },
    mateAskOptions.map((label) => ({ label, summary: null })),
  )

// The lead's second question: the playtester's three directions, each a label and a line.
export const steerAsk = (
  key: TerminalKey,
  terminal: TerminalMetadata,
  harness: AgentName,
  projectName: string,
  at: number,
): InboxEntry =>
  optionsAsk(
    `tour-steer-${key.terminalId}`,
    key,
    terminal,
    harness,
    projectName,
    at,
    { subject: steerSubject, body: "Play it, then pick: the team builds it." },
    directions,
  )

// What the person gives a question: the option's index, or their own words.
export type Given = number | string

// The answer picking option `option` of an options ask, or giving the person's own words.
export const pickOption = (answer: Given): InboxAnswer => ({
  kind: "ask",
  answer:
    typeof answer === "number"
      ? { type: "reply", option: answer, text: "" }
      : { type: "reply", option: null, text: answer },
})

// The words an options answer gives: the option picked, else the person's own, else the first
// option.
export const chosenOption = (
  answer: InboxAnswer | undefined,
  labels: readonly string[],
): string => {
  const reply = answer?.kind === "ask" && answer.answer.type === "reply" ? answer.answer : undefined
  const picked = reply?.option === null || reply === undefined ? undefined : labels[reply.option]
  return picked ?? (reply?.text.trim() || labels[0]!)
}

// The game an answer to the pitch names: the pitch picked, or the person's own words. An ask that
// ended unanswered (dismissed, withdrawn) leaves the first pitch.
export const chosenHero = (answer: InboxAnswer | undefined): Hero => {
  const reply = answer?.kind === "ask" && answer.answer.type === "reply" ? answer.answer : undefined
  if (reply?.option !== null && reply?.option !== undefined) return heroOf(reply.option)
  return heroOf(reply?.text.trim() || 0)
}

// The direction an answer to the second question names: the option picked, else the person's own
// words (which the lead hands out as they are), else the first.
export const chosenDirection = (answer: InboxAnswer | undefined): Direction | string => {
  const reply = answer?.kind === "ask" && answer.answer.type === "reply" ? answer.answer : undefined
  if (reply?.option !== null && reply?.option !== undefined)
    return directions[reply.option] ?? directions[0]
  return reply?.text.trim() || directions[0]
}

type Story = {
  readonly key: TerminalKey
  readonly harness: AgentName
  readonly tour: DemoTour
  readonly turns: DemoTurns
  readonly dispatch: (actions: BackendAction[]) => void
  readonly stage: TourStage
  // The lead's terminal as the workspace holds it now; none once it's closed.
  readonly terminal: () => TerminalMetadata | undefined
  // The lead opens its team only once nudged again.
  readonly quietTeam: boolean
  // The first builder, Rules, does nothing, once it is there, until nudged.
  readonly quietMate: boolean
  // World asks the person a question of its own, and keeps working until it is answered; it
  // doesn't polish its work before.
  readonly mateAsks: boolean
  // There is no page: this computer has neither Node nor Python.
  readonly noPage: boolean
  // Ends the lead's turn once every teammate has said it is polished.
  readonly finish: () => void
}

const handleOf = (found: TerminalMetadata | undefined, fallback: string) =>
  found?.handle ?? fallback

export type Teammate = {
  readonly key: TerminalKey
  readonly handle: string
  readonly harness: AgentName
  // Its part: the role it names itself by, and the branch its worktree is on (none for the
  // playtester, which changes no file).
  readonly role: string
  readonly branch: string | null
}

// What the builders tell each other once they build, as their tasks ask: the zone and thing
// kinds one makes and the other styles, and the words.
export const teammateLines = {
  game: 'Rules: src/game.js makes the goal as zones of kind "goal" and spawns "loot". Style both.',
  world:
    "World: src/world.js sets the world and hero, and styles goal and loot. Name new kinds to me.",
} as const

// Plays the story after the lead described itself, answering a function that stops it.
export const playTourStory = ({
  key,
  harness,
  tour,
  turns,
  dispatch,
  stage,
  terminal,
  quietTeam,
  quietMate,
  mateAsks,
  noPage,
  finish,
}: Story): (() => void) => {
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const stops = new Set<() => void>()
  let over = false
  const later = (ms: number, then: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer)
      if (!over) then()
    }, ms)
    timers.add(timer)
  }
  const current = (at: TerminalKey) => terminalOf(stage.workspace(), at)
  const sessionTarget = target(key)
  const lead = () => {
    const found = terminal()
    if (!found) over = true
    return found
  }

  // A message from a teammate to the lead (or another teammate, or the lead to one), then `then`.
  const say = (
    from: Teammate | "lead",
    text: string,
    then?: () => void,
    to: Teammate | "lead" = "lead",
  ) => {
    const found = lead()
    if (!found) return
    const handle = (who: Teammate | "lead") =>
      who === "lead" ? handleOf(found, harness) : who.handle
    const sent = stage.messages?.send(sessionTarget, handle(from), handle(to), text, then, then)
    // A refused send, or no messages here, goes on as if it landed.
    if (!sent && then) later(tourStoryMs.talk, then)
  }
  // Messages one after the other, each once the one before landed, then `then`.
  const sayInTurn = (
    lines: readonly [Teammate | "lead", string, Teammate | "lead"][],
    then?: () => void,
  ) => {
    const [first, ...rest] = lines
    if (!first) return then?.()
    const [from, text, to] = first
    say(from, text, () => later(tourStoryMs.talk, () => sayInTurn(rest, then)), to)
  }

  // The game the person's pick named, once they answered; how many first versions and polished
  // parts the lead has heard of from its builders; and whether the lead showed its page, which it
  // shows again as each lands.
  let hero: Hero | undefined
  let paged = false
  let landed = 0
  let polished = 0
  // Whether there is a page to play (the person allowed the server): the lead opens the
  // playtester and asks where the game goes next only then. Per builder, what releases its
  // polishing: the lead's line with its part.
  let steering = false
  let asking = false
  let tester: Teammate | undefined
  const told = new Map<string, () => void>()
  const builders: Teammate[] = []
  const showPage = () => {
    paged = true
    stage.page(
      key,
      hero && landed > 0 ? pageContent(hero, 1 + landed + polished) : pageContent(undefined, 1),
    )
  }

  // A builder's first version is in: the lead looks at the page, which now shows it; once both
  // are, it opens the playtester where there is a page to play.
  // Each counts as it lands: the two may land within one look at the page.
  const firstIn = () => {
    landed += 1
    const both = landed === teamParts.length
    later(tourStoryMs.show, () => {
      if (paged) showPage()
      if (steering && both) playtest()
    })
  }

  // A builder is polished: once both are, the lead has the playtester play once more, or, where
  // there is none, shows the finished game and ends its turn.
  const polishedIn = () => {
    polished += 1
    const both = polished === teamParts.length
    later(tourStoryMs.show, () => {
      if (paged) showPage()
      if (!both) return
      if (tester) replay(tester)
      else finish()
    })
  }

  // A teammate binds, works and names itself, then goes on with `named`.
  const settle = (mate: Teammate, named: () => void) => {
    stage.messages?.join(sessionTarget, { terminalId: mate.key.terminalId, handle: mate.handle })
    later(tourStoryMs.bind, () => {
      if (!current(mate.key)) return
      turns.as(mate.harness).work(mate.key, current(mate.key))
      later(tourStoryMs.work, () => {
        if (!current(mate.key)) return
        dispatch([namedAs(mate.key, mate.role, mate.handle)])
        named()
      })
    })
  }

  // The builder opens its worktree (`open_worktree`) on its branch.
  const worktree = (mate: Teammate) =>
    mate.branch &&
    stage.works?.openBranch(
      {
        projectId: key.projectId,
        terminalId: mate.key.terminalId,
        root: worktreeRoot("tour", mate.branch),
      },
      mate.branch,
    )
  // It writes `files` there: the work changes exactly these, and the Files panel shows each as
  // the agent writes it, its cursor on the last.
  const write = (mate: Teammate, files: readonly Written[]) => {
    stage.works?.setFiles(
      mate.key.terminalId,
      files.map(({ path, added, removed, status }) =>
        planFile(path, added, removed, status ? { status } : {}),
      ),
      Date.now(),
    )
    for (const file of files) stage.files?.write(mate.handle, file.path, file.status ?? "modified")
  }
  // Its turn ends.
  const rest = (mate: Teammate, reply = `${mate.role} is polished.`) => {
    stage.files?.end(mate.handle)
    turns.as(mate.harness).finish(mate.key, current(mate.key), "completed", {
      after: tourStoryMs.talk,
      reply,
    })
  }

  // The lead opens a teammate: a terminal it leads, with a handle at once.
  const hire = (role: string, branch: string | null): Teammate | undefined => {
    const found = lead()
    if (!found) return undefined
    const base = stage.newTerminal({
      target: sessionTarget,
      directory: demoTourFolder,
      launch: { command: teammateCommand(harness) },
    })
    const mate: Teammate = {
      key: { ...sessionTarget, terminalId: base.id },
      handle: handleOf(base, branch ?? role.toLowerCase()),
      harness,
      role,
      branch,
    }
    dispatch([openedTeammate(mate.key, base, found.id)])
    return mate
  }

  // Puts `entry` in the Inbox, from `asker`'s terminal, and calls `answered` once the person
  // has dealt with it, as long as that takes: answered, which takes the entry away, or
  // dismissed or withdrawn, which settles it. `listen` hears an answer the debug panel or a spec
  // gives, which answers the entry as the person would.
  const asked = (
    entry: InboxEntry,
    listen: (on: (answer: InboxAnswer) => void) => () => void,
    answered: (given: InboxAnswer | undefined) => void,
  ) => {
    let seen = false
    let ended = false
    const end = () => {
      if (ended) return
      ended = true
      stop()
      stops.delete(stop)
      stopAnswer()
      stops.delete(stopAnswer)
      answered(stage.answeredWith(entry.id))
    }
    const check = () => {
      const state = stage.inbox?.state.getSnapshot()
      const held = state?.items.find(({ id }) => id === entry.id)
      if (held && !held.settled) {
        seen = true
        return
      }
      if (seen || held?.settled) end()
    }
    const stop = stage.inbox?.state.subscribe(check) ?? (() => {})
    const stopAnswer = listen((answer) => stage.answerEntry(entry.id, answer))
    stops.add(stop)
    stops.add(stopAnswer)
    if (!stage.inbox) return later(tourStoryMs.talk, end)
    stage.inbox.add(entry)
    check()
  }

  const projectName = () =>
    stage.workspace()?.projects.find(({ id }) => id === key.projectId)?.name ?? ""

  // The lead asks the person where the game goes next, and waits as long as they take; then it
  // sends each builder one line, its part of the direction, which sets it polishing.
  const steer = () => {
    if (asking) return
    asking = true
    const found = lead()
    if (!found) return
    asked(
      steerAsk(key, found, harness, projectName(), Date.now()),
      () => () => {},
      (given) => {
        const direction = chosenDirection(given)
        for (const [index, mate] of builders.entries())
          later(tourStoryMs.talk * index, () => {
            const line =
              typeof direction === "string"
                ? `${mate.role}: ${direction}`
                : direction.parts[mate.role as keyof Direction["parts"]]
            say("lead", line, told.get(mate.key.terminalId), mate)
          })
      },
    )
  }

  // The lead opens the playtester, which names itself, plays the game a while, tells Rules what's
  // broken in its part, and sends the lead its first version's report with three directions:
  // the lead then asks the person where the game goes next.
  const playtest = () => {
    if (tester) return
    const mate = hire(playtester.role, null)
    if (!mate) return
    tester = mate
    settle(mate, () =>
      later(tourStoryMs.play, () => {
        const rules = builders[0]
        sayInTurn(
          [
            ...(rules ? [[mate, playtestNote, rules] as [Teammate, string, Teammate]] : []),
            [mate, playtestReport, "lead"],
          ],
          () => {
            rest(mate, "Reported to the lead.")
            steer()
          },
        )
      }),
    )
  }

  // Both builders polished: the lead has the playtester play once more, which says it's polished
  // too; then the lead ends its turn.
  const replay = (mate: Teammate) =>
    say(
      "lead",
      replayLine,
      () => {
        turns.as(mate.harness).work(mate.key, current(mate.key))
        later(tourStoryMs.show, () =>
          say(mate, polishedNote(mate.role), () => {
            rest(mate)
            finish()
          }),
        )
      },
      mate,
    )

  // A builder's build, once the lead sent its part: its worktree, its file written, its first
  // version shown and told to the lead; then, where its question to the person (if it asks one)
  // has been answered, and the lead has sent it its part of the direction the person gave (where
  // a page is served), one polishing change and its word that it is polished.
  const build = (mate: Teammate, files: readonly Written[], question: Promise<void>) => {
    turns.as(mate.harness).work(mate.key, current(mate.key))
    worktree(mate)
    later(tourStoryMs.work, () => {
      write(mate, files)
      later(tourStoryMs.show, () => {
        if (hero) showChanges(mate, hero, files)
        // Released by the lead's line with its part where the lead asks the person; at once
        // where it doesn't.
        const line = new Promise<void>((release) => {
          if (steering) told.set(mate.key.terminalId, release)
          else release()
        })
        say(mate, firstVersion(mate.role), () => {
          firstIn()
          void Promise.all([question, line]).then(() => {
            if (over) return
            // The polishing change: a few more lines in its file.
            write(
              mate,
              files.map((file) => ({ ...file, added: file.added + 4 })),
            )
            later(tourStoryMs.show, () =>
              say(mate, polishedNote(mate.role), () => {
                polishedIn()
                rest(mate)
              }),
            )
          })
        })
      })
    })
  }

  // What a builder shows of its changes: its changes item, with the diffs of its code.
  const showChanges = (mate: Teammate, chosen: Hero, files: readonly Written[]) => {
    if (!mate.branch) return
    const root = worktreeRoot("tour", mate.branch)
    const lines = files.reduce((sum, file) => sum + file.added, 0)
    stage.show(mate.key, {
      kind: "changes",
      name: mate.branch,
      detail: `${files.length} file${files.length === 1 ? "" : "s"} · +${lines}`,
      path: root,
      url: null,
      content: { state: "ready", stamp: "1", content: changesOf(root, files) },
      diffs: diffsOf(files, chosen),
    })
  }

  // With the person's pick, the lead sends each builder its part; they tell each other what they
  // export, and build. World, where asked to, asks the person a question of its own, working on
  // meanwhile.
  const startBuild = (chosen: Hero) => {
    const [rules, world] = builders
    if (!rules || !world) return
    sayInTurn([
      ["lead", buildLine(rules.role, chosen), rules],
      ["lead", buildLine(world.role, chosen), world],
    ])
    later(tourStoryMs.talk, () => build(rules, [written.game], Promise.resolve()))
    // Resolved once the person has dealt with its question, or at once where it asks none.
    const question = new Promise<void>((answered) =>
      later(tourStoryMs.talk + tourStoryMs.work, () => {
        const found = current(world.key)
        if (!mateAsks || !found) return answered()
        asked(
          mateAsk(world.key, found, world.harness, projectName(), Date.now()),
          (on) => tour.mate((given) => on(pickOption(given))),
          () => answered(),
        )
      }),
    )
    later(tourStoryMs.talk * 2, () => build(world, [written.world], question))
    later(tourStoryMs.talk * 3, () =>
      sayInTurn([
        [rules, teammateLines.game, world],
        [world, teammateLines.world, rules],
      ]),
    )
  }

  // The lead asks the person which of the builders' three to build, and waits as long as they
  // take; then the build starts.
  const pick = () => {
    const found = lead()
    if (!found) return
    asked(
      pitchAsk(key, found, harness, projectName(), Date.now()),
      (on) => tour.sheet((given) => on(pickOption(given))),
      (given) => {
        hero = chosenHero(given)
        stage.chose(hero)
        startBuild(hero)
      },
    )
  }

  // The builders' pitch round, once both are named: each pitches the other two games, each says
  // what it makes of the other's, and Rules sends the lead the three they settled. Each ends its
  // turn then; the lead asks the person.
  const pitchRound = () => {
    const [rules, world] = builders
    if (!rules || !world) return
    sayInTurn(
      [
        [rules, builderPitches.Rules.join("\n"), world],
        [world, builderPitches.World.join("\n"), rules],
        [rules, pitchTakes.Rules, world],
        [world, pitchTakes.World, rules],
        [rules, pitchesNote, "lead"],
      ],
      () => {
        rest(world, "Pitched with Rules.")
        rest(rules, "Sent the lead our three.")
        later(tourStoryMs.talk, pick)
      },
    )
  }

  // The lead opens its two builders, one after the other, sends Rules World's handle, and ends its
  // turn: its builders are at their pitches, and each message that comes back wakes it. A lead at
  // rest is what the tour's wait on it counts.
  const team = () => {
    let named = 0
    const both = () => {
      named += 1
      if (named === teamParts.length) later(tourStoryMs.talk, pitchRound)
    }
    const open = (at: number) => {
      const part = teamParts[at]
      const mate = part && hire(part.role, part.branch)
      if (!mate) return
      builders.push(mate)
      if (at === 0 && quietMate) {
        // Held at its prompt, no turn begun, until the tour nudges (the lead, which the tour
        // can't tell from it, or the builder itself).
        const before = nudged(mate.key.terminalId)
        const wake = () => {
          if (nudged(mate.key.terminalId) <= before) return
          stop()
          stops.delete(stop)
          settle(mate, both)
        }
        const stop = tour.nudged.subscribe(wake)
        stops.add(stop)
        turns.as(mate.harness).rest(mate.key, current(mate.key))
        stage.messages?.join(sessionTarget, {
          terminalId: mate.key.terminalId,
          handle: mate.handle,
        })
      } else settle(mate, both)
      if (at < teamParts.length - 1) return later(tourStoryMs.open, () => open(at + 1))
      // Both are there: Rules learns World's handle, and the lead rests.
      const [rules, world] = builders
      if (rules && world) say("lead", `World is ${world.handle}.`, undefined, rules)
      turns.as(harness).finish(key, terminal(), "completed", {
        after: tourStoryMs.talk,
        reply: "Two builders are dreaming up your game.",
      })
    }
    open(0)
  }

  // The lead opens its team: at once, or, told to wait, once nudged again after the point it's
  // at now.
  const hireTeam = () => {
    if (!quietTeam) return team()
    const before = nudged(key.terminalId)
    const wake = () => {
      if (nudged(key.terminalId) <= before) return
      stop()
      stops.delete(stop)
      team()
    }
    const stop = tour.nudged.subscribe(wake)
    stops.add(stop)
  }

  // The lead asks to run the game's server in a new terminal, which waits on the person's yes,
  // and opens nobody before they answer; allowed, a terminal of its own opens, it shows the
  // game's page (the grey placeholder) and opens its team; declined, it opens its team and shows no
  // page.
  const serve = () => {
    const found = lead()
    if (!found) return
    void stage.approve(key, serverCommand, demoTourFolder).then((approved) => {
      if (over || !lead()) return
      if (!approved) return hireTeam()
      steering = true
      const base = stage.newTerminal({
        target: sessionTarget,
        directory: demoTourFolder,
        title: serverName,
      })
      dispatch([openedShell(key, base, found.id, handleOf(found, harness))])
      later(tourStoryMs.show, () => {
        showPage()
        later(tourStoryMs.open, hireTeam)
      })
    })
  }

  // Nudges the tour rang a terminal (or the lead, which stands for a teammate it can't name yet).
  const nudged = (terminalId: string) =>
    tour.nudged.getSnapshot().filter((id) => id === terminalId || id === key.terminalId).length

  const found = lead()
  if (found) {
    stage.messages?.join(sessionTarget, {
      terminalId: key.terminalId,
      handle: handleOf(found, harness),
    })
    later(tourStoryMs.ask, () => (noPage ? hireTeam() : serve()))
  }

  return () => {
    over = true
    timers.forEach(clearTimeout)
    timers.clear()
    stops.forEach((stop) => stop())
    stops.clear()
  }
}

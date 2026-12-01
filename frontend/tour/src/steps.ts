import type { ViewMode } from "@novadeck/core/types"

import type { LeadState, PaneTab, TourRole, TourSignals } from "./signals"

// What the tour marks on the page (`anchors.ts`): the window of a role, or its companion pane
// (its tabs: the page, the model, Messages), the terminal the coach
// names, the teammates' windows, the approval dialog's button, the Inbox row waiting on the
// person, the answers of the request sheet open now, the Files panel, and the sidebar rail's
// buttons that open the Inbox and Files.
export type TourTarget =
  | TourRole
  | `${TourRole}-pane`
  | "terminal"
  | "team"
  | "approve"
  | "asking-row"
  | "answers"
  | "files"
  | "inbox-button"
  | "files-button"

// The tour's four acts, each opened by a wipe with its number and name. A step belongs to one.
export const tourActs = ["Your agent", "The team", "Your call", "The result"] as const
export type TourAct = 1 | 2 | 3 | 4

// What the tour says at a step: the line its caption box letters, beside what it marks, and for
// a moment the person has to act on, a note of what to do, under the box. It marks where to
// look (`look`) apart from what to press (`click`, the first of its targets drawn now). A step
// that waits on the person (`TourStep.person`) lists its subject first among them, then what
// opens it: only a touch on the subject counts.
export type Coach = {
  readonly look?: TourTarget
  readonly click?: readonly TourTarget[]
  // The terminal its `terminal` target means where not the lead's own, as a teammate's.
  readonly terminalId?: string
  // The pane tab a `<role>-pane` look is about: it marks only while that tab is the open, top
  // one of the role's pane, so nothing is marked (and no caption shows) before its subject is.
  readonly tab?: PaneTab
  readonly line: string
  readonly note?: string
  // Whether its subject being on screen counts as the person's touch, however it came (they
  // opened a sidebar panel by its rail button, a key, or had it open already): what they'd press
  // in it next (a file) would take them away from the story.
  readonly opened?: true
  // What the box says instead of `line` while the step's subject (the first of its `click`
  // targets) isn't on screen yet and the person can bring it there: by what opens it, marked, or
  // the box's own button. The line is the beat, said only once its subject is in front of them;
  // without a cue, the line is said wherever any of its targets is marked.
  readonly cue?: { readonly line: string; readonly note?: string }
  // Whether its box may lie over windows. A box keeps clear of every window where any free
  // space fits it; one whose step turns the person's eyes away from the windows (to the Inbox,
  // a question's sheet, the approval) goes beside what it marks instead, over them if need be.
  readonly overWindows?: boolean
}

// What the caption box's button moves, as the person presses it: never the tour on its own, which
// opens, pans and zooms nothing. The view, a role's terminal brought into view for a look and
// selected (`travel`: in Canvas the camera moves only where its window isn't on screen at a size
// to read, out to every window first and then in to it; the lead's where none is named), every
// window framed (Canvas). A move naming a role is made only once that role is found. No sidebar
// panel either: the tour marks the rail's button for the person.
export type TourMove =
  | { readonly kind: "view"; readonly view: ViewMode }
  | { readonly kind: "travel"; readonly role?: TourRole }
  | { readonly kind: "fit-all" }

// The tab of a role's companion pane the caption box's button opens, beside its moves: what an
// agent showed (a page, a model, its changes, an image) or its Messages, once the item is there.
export type TourTab = {
  readonly role: TourRole
  readonly tab: PaneTab
}

// How a step waits: on the agent (`nudge`: it rings the agent once after the tour's patience,
// and moves on after as long again), or on the person's own doing (`patient`: as long as it
// takes).
export type TourWait = "nudge" | "patient"

// What a run remembers across its signals: whether the lead's sheet was seen waiting, so its
// going away is the person's answer.
export type TourMemory = { readonly asked: boolean; readonly steered: boolean }

// A step of the tour's story: its act, what its caption box's button brings into view, what it
// says while it waits, the signal that ends it, and how it waits (which may change once the run
// has seen something).
export type TourStep = {
  readonly id: string
  readonly act: TourAct
  // What the box's button moves, as the person presses it; none, no button (but where what the
  // step marks is out of sight: "Show me" then brings it back).
  readonly show: readonly TourMove[]
  // The pane tab the button opens too, once the item is there.
  readonly open?: TourTab
  // Whether what the step is about is there to see yet: until it is (the agent hasn't shown it,
  // or hired anyone), the step says nothing, so no beat comes before its subject. Always, where
  // none is given.
  readonly ready?: (signals: TourSignals) => boolean
  // Once done, the step waits for the person to touch its subject (the first of its coach's
  // `click` targets: a click or a focus in it, as spinning a model or clicking into a page),
  // however long they take, before the run moves on; its hold (`holdMs`), where it has one,
  // counts from that touch, or from its line's caption showing where that comes later (a cue
  // said until then).
  readonly person?: true
  // How long the step's caption stays on screen once done, for the person to look at what it
  // shows, before the run moves on: counted from when the caption is shown.
  readonly holdMs?: number
  // Whether the next beat needs the screen at once, so a done step lets go before its hold ends:
  // the lead's approval up while its first line still holds, say.
  readonly lets?: (signals: TourSignals) => boolean
  // How long the step waits at most, from when it began, before the run moves on all the same:
  // for a step that waits on agents at work, which no nudge counts.
  readonly capMs?: number
  // Whether the step's subject will never come, so the run moves on at once, as at its cap: for a
  // beat the agents may leave out. For one that waits on the person (`person`), also while it is
  // done and they haven't touched it yet: a later beat that has come since takes its place.
  readonly skip?: (signals: TourSignals) => boolean
  readonly coach: Coach
  readonly done: (signals: TourSignals, memory: TourMemory) => boolean
  readonly wait: TourWait | ((memory: TourMemory, signals: TourSignals) => TourWait)
  // Whom the step waits on, and so whom its nudge rings: the lead where none is named.
  readonly nudges?: TourRole | ((signals: TourSignals) => TourRole)
  // Whether the step is about a teammate's question in the Inbox: its own coach then speaks while
  // one waits, in place of the general one (`questionCoach`).
  readonly asks?: true
}

export const waitOf = (step: TourStep, memory: TourMemory, signals: TourSignals): TourWait =>
  typeof step.wait === "function" ? step.wait(memory, signals) : step.wait

export const nudgeOf = (step: TourStep, signals: TourSignals): TourRole =>
  typeof step.nudges === "function" ? step.nudges(signals) : (step.nudges ?? "lead")

// How long a step that's done in moments keeps its caption box on screen, counted from when the
// box shows, so it is there long enough to read and for Nyx to say it (her `start` take runs about
// 3.5 s): for a step the agents end, which has nothing for the person to do.
const lineMs = 4_000

// Act 1: in Canvas, a terminal opens and the tour's Pi agent starts there, with its brief,
// and describes itself as the tour's lead.
export const startStep: TourStep = {
  id: "start",
  act: 1,
  // No button: the run began on its window, in Canvas, as the person started it, the one window
  // there ("Show me", once it's out of sight, travels back to it all the same).
  show: [],
  // A lead that names itself at once is done before its caption shows: it holds, so the first
  // beat is read; but not over its approval, which the run's beat points at as it comes.
  holdMs: lineMs,
  lets: ({ approving }) => approving,
  coach: { look: "lead", line: "That's your agent. It does the work. I talk." },
  // It describes itself, as its brief asks; or, where a cheap model skips that, its first turn
  // ends.
  // Its approval counts too: a lead that asks before it names itself has begun all the same, and
  // the `lets` release above needs this step over to reach the run's beat.
  done: ({ lead, approving }) =>
    approving || (lead.kind === "agent" && (lead.named || lead.answered)),
  wait: "nudge",
}

// Act 3, the person's first call: once its builders have settled three pitches between them, the
// lead asks the person, in the Inbox, which game to build: one of the three, or their own words.
// It waits on the agent until the question shows, then on the person, as long as they take: they
// open the Inbox (its button marked), its row, and answer.
export const askStep: TourStep = {
  id: "ask",
  act: 3,
  show: [],
  coach: {
    click: ["answers", "asking-row", "inbox-button"],
    line: "Your call. What game? Make it a good one.",
    note: "Open your Inbox: pick a game, or write your own.",
    overWindows: true,
  },
  done: ({ sheet }, { asked }) => sheet.answered || (asked && !sheet.asking),
  // Never while the person decides, nor while the builders are still at their pitches. Quiet
  // before they've sent them, it rings a builder; after, the lead, which asks.
  wait: ({ asked }, { team }) => (asked || (!team.pitched && team.working) ? "patient" : "nudge"),
  nudges: ({ team }) => (team.pitched ? "lead" : "mate"),
}

// Still act 1: right after it names itself, the lead asks to run the game's server in a new
// terminal (the seed's skeleton plays already), which Novadeck asks the person to allow, and
// opens nobody before they have answered: the approval has the screen to itself. It waits on the
// agent until the question shows, then on the person. Done once it was allowed (the lead opened a
// terminal) or the page is shown.
export const runStep: TourStep = {
  id: "run",
  act: 1,
  show: [],
  coach: {
    click: ["approve"],
    line: "It wants to run the game. The yes is yours.",
    note: "An agent asks before its command runs in a new terminal.",
    overWindows: true,
  },
  // Not while its approval is still up: the terminal it asks for may be there before the yes.
  done: ({ served, approving }) => served && !approving,
  wait: (_, { approving }) => (approving ? "patient" : "nudge"),
}

// Act 2: the lead opens its two builders, which come up on the canvas, wired to it, and name
// themselves. Silent until the first is there; where they landed out of sight, the box's button
// frames every window. Done once every one that came up has named itself, as the lead opens them
// one after another, and then it waits for the person to click one.
export const teamStep: TourStep = {
  id: "team",
  act: 2,
  show: [{ kind: "fit-all" }],
  ready: ({ team }) => team.count > 0,
  person: true,
  coach: {
    click: ["team"],
    cue: {
      line: "New agents just opened. Take a look.",
      note: "They're off screen. Click here to see them.",
    },
    line: "It hired its own team. One agent per part.",
    note: "Click one.",
  },
  done: ({ team, lead }) =>
    team.count > 0 &&
    team.named >= team.count &&
    (team.count >= 2 || (lead.kind === "agent" && !lead.working)),
  wait: "nudge",
}

// Still act 1: allowed, the lead shows the game's page in its pane, which opens on the seed's
// skeleton game, a start the team changes. Silent until the page is there; then, until the person
// has it on screen, it says so; it waits for them to click into it.
export const pageStep: TourStep = {
  id: "page",
  act: 1,
  show: [{ kind: "travel" }],
  open: { role: "lead", tab: "page" },
  ready: ({ shown }) => shown.page !== null,
  person: true,
  coach: {
    click: ["lead-pane", "lead"],
    tab: "page",
    cue: { line: "Your game's running. Go look.", note: "Click here, or open its window." },
    line: "Just the kit's showcase for now. Your game replaces it.",
    note: "Click into it.",
  },
  done: ({ shown }) => shown.page !== null,
  wait: "nudge",
}

// Still act 2: a builder wrote to the other, not to the lead: its pitches, its take on the other's,
// or later what it exports or needs. Silent until one has; the box's button opens the sender's Messages, where the lines are.
export const talkStep: TourStep = {
  id: "talk",
  act: 2,
  show: [{ kind: "travel", role: "talker" }],
  open: { role: "talker", tab: "messages" },
  ready: ({ roles }) => roles.talker !== undefined,
  person: true,
  coach: {
    click: ["talker-pane", "talker"],
    tab: "messages",
    cue: {
      line: "They're talking. Go listen.",
      note: "Click here, or open its Messages.",
    },
    line: "They're talking to each other. No meeting needed.",
    note: "Click a thread to read it.",
  },
  done: ({ roles }) => roles.talker !== undefined,
  wait: "nudge",
  nudges: "mate",
}

// Still act 3: a teammate's question to the person arrives in the Inbox while the others carry on:
// the windows show who is at work and who waits on you. Silent until it does; done once none
// waits, or where every teammate's first version is in without a question (they ask while they
// build it), as the team's polish waits on the person's say, which comes after this step.
export const mateAskStep: TourStep = {
  id: "mate-ask",
  act: 3,
  show: [{ kind: "fit-all" }],
  ready: ({ askingRow }) => askingRow !== null,
  asks: true,
  coach: {
    look: "team",
    click: ["answers", "asking-row", "inbox-button"],
    line: "One of them waits on you. The rest keep working.",
    note: "Answer it in the Inbox, or dismiss it and it decides itself.",
    overWindows: true,
  },
  done: ({ team, askingRow }) =>
    askingRow === null && (team.asked || (team.count > 0 && team.firstIn >= team.count)),
  wait: "nudge",
  nudges: "mate",
}

// Still act 3: the teammates write in their own worktrees, and the Files panel shows each blink.
// Silent until one's work has changed a file. Until the person has the panel open (its rail
// button marked), the box asks them to open it; the line about the blinks comes only with the
// panel on screen, which is all the step asks, and holds a moment from then. Like the beats
// around it it waits for the person, unless the team has polished meanwhile (the blinks are over)
// or finished its first versions without writing a file.
export const filesStep: TourStep = {
  id: "files",
  act: 3,
  show: [],
  ready: ({ team }) => team.written,
  person: true,
  holdMs: 5_000,
  coach: {
    click: ["files", "files-button"],
    opened: true,
    cue: {
      line: "Code's going in. Open your Files.",
      note: "On the left. See what they're writing.",
    },
    line: "See the files blink? That's an agent, writing.",
  },
  done: ({ team }) => team.written,
  skip: ({ team }) =>
    team.polished > 0 ||
    (team.worksKnown && !team.written && team.count > 0 && team.firstIn >= team.count),
  wait: "nudge",
  nudges: "mate",
}

// Still act 3: the first versions land, and the lead's page changes under the person's eyes.
// Silent until a teammate has told the lead its first version is in; the page is the subject, its
// pane or the lead's window marked where it isn't on top, and the beat waits for the person to
// look, unless the lead's next question has come meanwhile, which takes its place.
export const firstStep: TourStep = {
  id: "first",
  act: 3,
  show: [{ kind: "travel" }],
  open: { role: "lead", tab: "page" },
  ready: ({ team }) => team.firstIn > 0,
  person: true,
  holdMs: 5_000,
  coach: {
    click: ["lead-pane", "lead"],
    tab: "page",
    line: "First versions are in. Watch your page change.",
  },
  done: ({ team }) => team.firstIn > 0,
  skip: ({ steer, team }) => steer.asking || steer.answered || team.polished > 0,
  wait: "nudge",
  nudges: "mate",
}

// Still act 3: once both builders' first versions are in, the lead opens a playtester, which
// plays the game and tells the builders what's broken: silent until it's there, it waits for the
// person to click its window. The lead's next question waits in the Inbox meanwhile; only once the
// person has answered it, or a builder has built the answer, has the playtest gone by.
export const testStep: TourStep = {
  id: "test",
  act: 3,
  show: [{ kind: "travel", role: "tester" }],
  ready: ({ roles }) => roles.tester !== undefined,
  person: true,
  holdMs: 4_000,
  coach: {
    click: ["tester"],
    cue: {
      line: "Another agent just joined. Go see.",
      note: "It's off screen. Click here to see it.",
    },
    line: "A playtester. It breaks your game before you do.",
    note: "Click it.",
  },
  done: ({ roles }) => roles.tester !== undefined,
  skip: ({ steer, team }) => steer.answered || team.polished > 0,
  // Never while a builder whose first version isn't in is at work. Quiet, it rings that builder,
  // then the lead, which opens the playtester once both are in.
  wait: (_, { team }) => (team.working && team.firstIn < team.count ? "patient" : "nudge"),
  nudges: ({ team, roles }) =>
    roles.tester === undefined && team.firstIn < team.count ? "mate" : "lead",
}

// Still act 3: the changes a teammate wrote, in its pane, for the person to read: the writer's
// (the first teammate whose work has changed a file). Silent until its changes are on its bar;
// the beat waits for the person to look, unless the team has polished meanwhile or finished its
// first versions with none to read.
export const diffStep: TourStep = {
  id: "diff",
  act: 3,
  show: [{ kind: "travel", role: "writer" }],
  open: { role: "writer", tab: "changes" },
  ready: ({ shown }) => shown.changes !== null,
  person: true,
  holdMs: 4_000,
  coach: {
    click: ["writer-pane", "writer"],
    tab: "changes",
    cue: { line: "The code's in. Want to read it?", note: "Click here, or open its window." },
    line: "Every line it wrote. Nothing hidden.",
    note: "Click a file to see its lines.",
  },
  done: ({ shown }) => shown.changes !== null,
  skip: ({ shown, team }) =>
    team.polished > 0 ||
    (team.worksKnown && shown.changes === null && team.count > 0 && team.firstIn >= team.count),
  wait: "nudge",
  nudges: "mate",
}

// Still act 3, the person's say in what the game becomes: once every first version is in, the
// lead asks them, in the Inbox, where the game goes next (three directions, or their own words),
// and the team builds that. It waits on the lead until the question shows, then on the person.
// A team that finished without the question has nothing left to steer: the beat goes.
export const steerStep: TourStep = {
  id: "steer",
  act: 3,
  show: [],
  // Only once a first version is in: a question of the lead's before that (a trouble of its own)
  // is none of the person's say.
  ready: ({ steer, team }) => team.firstIn > 0 && (steer.asking || steer.answered),
  coach: {
    click: ["answers", "asking-row", "inbox-button"],
    line: "It plays. Now say what it becomes.",
    note: "Open your Inbox: pick where it goes, or write your own.",
    overWindows: true,
  },
  // Answered, or gone from the Inbox once seen waiting there (as the sheet is).
  done: ({ steer, team }, { steered }) =>
    team.firstIn > 0 && (steer.answered || (steered && !steer.asking)),
  skip: ({ team }) => team.count > 0 && team.polished >= team.count,
  // Never while the person decides, nor while a teammate is at work. Quiet, it rings a teammate
  // whose first version isn't in yet, then the lead, which asks once every one is.
  wait: (_, { steer, team }) => (steer.asking || team.working ? "patient" : "nudge"),
  // The playtester, once it's the one left to report; a builder before that; the lead after.
  nudges: ({ team, roles }) =>
    team.firstIn < team.count
      ? roles.tester !== undefined && team.firstIn >= team.count - 1
        ? "tester"
        : "mate"
      : "lead",
}

// Still act 3: the person's direction lands, as the first teammate says its part of it is built:
// the page changes again, and the beat waits for the person to look.
export const polishStep: TourStep = {
  id: "polish",
  act: 3,
  show: [{ kind: "travel" }],
  open: { role: "lead", tab: "page" },
  ready: ({ team }) => team.polished > 0,
  person: true,
  holdMs: 5_000,
  coach: {
    click: ["lead-pane", "lead"],
    tab: "page",
    line: "Your call's in. Watch it grow.",
  },
  done: ({ team }) => team.polished > 0,
  wait: "nudge",
  nudges: "mate",
}

// Still act 3: the team finishes what it started, its answers to the person's questions taken
// in; the story ends only then, so the project keeps the whole game. Done once every teammate
// has told the lead its part is polished and none is at work or waits on the person, and held a
// moment, as a teammate may take up a new turn right after. A run that never settles ends all
// the same: the game is meant to be playable about seven minutes in.
export const finishStep: TourStep = {
  id: "finish",
  act: 3,
  show: [{ kind: "fit-all" }],
  holdMs: lineMs,
  capMs: 8 * 60_000,
  coach: { look: "team", line: "They're finishing it. Almost yours." },
  done: ({ team, askingRow, permission }) =>
    team.count > 0 &&
    team.polished >= team.count &&
    !team.working &&
    askingRow === null &&
    permission === null,
  // No nudge while a teammate is at work: the lead is rung only once all are quiet.
  wait: (_, { team }) => (team.working ? "patient" : "nudge"),
  nudges: "mate",
}

// Act 4: the result's wipe, then the game in the lead's pane, for the person to play: a while
// after they first click into it, the story ends and the closing card comes.
export const playStep: TourStep = {
  id: "play",
  act: 4,
  show: [{ kind: "travel" }],
  open: { role: "lead", tab: "page" },
  ready: ({ shown }) => shown.page !== null,
  person: true,
  holdMs: 20_000,
  coach: {
    click: ["lead-pane", "lead"],
    tab: "page",
    cue: { line: "Your game's done. Go open it.", note: "Click here, or open its window." },
    line: "A whole team, one game. Go play.",
    note: "It's live in the pane: click it.",
  },
  // Never while a teammate's question waits: the closing card waits for the person's answer.
  done: ({ askingRow }) => askingRow === null,
  wait: "patient",
}

const played = {
  page: [
    startStep,
    runStep,
    pageStep,
    teamStep,
    talkStep,
    askStep,
    mateAskStep,
    filesStep,
    diffStep,
    firstStep,
    testStep,
    steerStep,
    polishStep,
    finishStep,
    playStep,
  ],
  // Steer stays, skipped once all are polished: a lead whose server the person declined is told
  // to ask nothing more, but one that asks all the same still gets its question pointed at.
  noPage: [
    startStep,
    teamStep,
    talkStep,
    askStep,
    mateAskStep,
    filesStep,
    diffStep,
    steerStep,
    finishStep,
  ],
} as const

// The tour's steps, in order: the story the briefs ask the agents to play.
export const tourSteps: readonly TourStep[] = played.page

// The steps a run plays: without a page (no Node or Python 3 here, or the person declined the
// run) the run, page, page-change and playtester steps are left out (the playtester plays the
// page; steer stays, see `noPage`), and the story ends as the team finishes. The Files and changes beats stay, as the
// builders write all the same, and the person still picks the game.
export const stepsOf = (page: boolean): readonly TourStep[] => played[page ? "page" : "noPage"]

// The closing card's line, the last thing the tour says.
export const closingLine = "It's yours now, choomie. Don't break it."

// What the tour says while the lead's agent holds at a screen of its own, whatever the step:
// the person answers it in the agent's terminal, and the tour waits as long as that takes.
// Pi holds at none in practice (Nova has no trust, sign-in or hooks-review screen);
// the words are for a screen it might show all the same.
export const screenCoach = (screen: Extract<LeadState, { kind: "screen" }>["screen"]): Coach => ({
  click: ["terminal"],
  line: "It wants an answer first. From you.",
  note:
    screen === "hooks"
      ? "Novadeck can't follow it until that's answered. Answer it in its terminal, then the tour goes on."
      : "Answer it here, in its terminal: it's its own question. The tour goes on once you have.",
})

// What the tour says over `screenCoach`'s words while a teammate, not the lead, holds at a screen
// of its own.
export const teamScreenLine = "A teammate wants an answer first. From you."

// What the tour says while a teammate's own question to the person waits in the Inbox: it isn't
// part of the story, and the tour points at it until they answer or dismiss it.
export const questionCoach: Coach = {
  click: ["answers", "asking-row", "inbox-button"],
  line: "A teammate has a question for you.",
  note: "Answer it in the Inbox, or dismiss it and it decides itself.",
  overWindows: true,
}

// What the tour says while an agent of the team asks the person's permission: it isn't part of
// the story, and the tour waits until they answer.
export const permissionCoach = (terminalId: string): Coach => ({
  click: ["terminal"],
  terminalId,
  line: "It's asking your permission. Read it first.",
  note: "It wants to do something in the tour's folder. Answer it here, in its terminal, and the tour goes on.",
})

// What the tour says once the lead's agent has stopped: its terminal is still there to read.
export const endedCoach: Coach = {
  click: ["lead"],
  line: "Your agent stopped. Ugh. Rude.",
  note: "Its terminal shows why. Start it again there and the tour goes on, or end the tour.",
}

// What the tour says once the tour's model service ran out under an agent of the team (its
// ticket's calls used, the free model off): the team can't go on, and the game so far is the
// person's. Ending the tour keeps it as a project of theirs, where their own agents carry on.
export const spentCoach = (terminalId: string): Coach => ({
  click: ["terminal"],
  terminalId,
  line: "Out of model time. The game's still yours.",
  note: "The tour's free model calls ran out, so the team stops here. End the tour and the game stays as a project of yours: open your own agent in it and carry on.",
})

// What the tour says while an agent's program has ended and its shell is back, as Claude Code
// leaves where the person doesn't trust the tour's folder: the tour starts over. The lead's
// terminal where none is named.
export const leftCoach = (terminalId?: string): Coach => ({
  click: terminalId === undefined ? ["lead"] : ["terminal"],
  ...(terminalId !== undefined && { terminalId }),
  // The lead's never got going; a teammate's may have worked a while first.
  line: terminalId === undefined ? "What? It didn't even start." : "A teammate quit.",
  // The same for any of them: the shell's history doesn't hold the command the tour started it
  // with, so there is nothing the person could run again by a key.
  note: "Its terminal says why. End the tour and take it again.",
})

// Every line the caption box letters, which Nyx's voice-over says, by the key its take is named
// for (`NARRATION.md`, the takes in `voice/`): a step's line by its id and its cue as
// `<id>.cue`, then the coaches off the story and the closing card's.
export const narration = (): ReadonlyMap<string, string> => {
  const lines = new Map<string, string>()
  const add = (key: string, coach: Coach): void => {
    lines.set(key, coach.line)
    if (coach.cue) lines.set(`${key}.cue`, coach.cue.line)
  }
  for (const step of played.page) add(step.id, step.coach)
  lines.set("screen", screenCoach("startup").line)
  lines.set("team-screen", teamScreenLine)
  add("question", questionCoach)
  add("permission", permissionCoach(""))
  add("ended", endedCoach)
  add("spent", spentCoach(""))
  add("left", leftCoach())
  add("left.team", leftCoach(""))
  lines.set("closing", closingLine)
  return lines
}

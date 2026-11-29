import type { Effort } from "@novadeck/harness-core/harness"
import type { AgentName } from "@novadeck/protocol"

import { tourBriefMark } from "./notices.js"

/**
 * What the tour's agents are told. The tour folder's own instruction files, which every harness
 * loads as it starts there, hold only `sandboxNote`, with the run's agent's rule for the shell
 * (`shellRule`): all the agents start in the same folder, and a cheap model follows a script it
 * loads over the message that is its task. The lead's script (`tourBrief`) is sent to it by the
 * doorbell, as Novadeck's first notice to it (`Tour.brief`); its teammates' tasks are the
 * messages it sends them (`mateTask`, inside the lead's script), with each one's part of the
 * plan written in by the lead.
 *
 * The story they play, in the seed project (`seed.ts`), a plain greybox game that already runs on
 * a kit of parts (`assets/seed/kit`: worlds, actors, weapons, abilities, bots that fight, HUD,
 * sound), in a neon frame (`gameFrame`). The lead asks to run the game's dev server and shows the
 * page, then opens two builders (`parts`), who each pitch games in that frame, each naming a world,
 * a hero and the play, argue over each other's, and settle three; the person picks one in the
 * Inbox, and so picks what the game looks like as well as how it plays.
 * The lead writes the plan (PLAN.md: the game, and which builder owns which file and functions);
 * the builders tell each other what they export and need, each asks the person one question while
 * it works on, and shows its first version. Then a playtester (`testerTask`) plays it with `look`,
 * sends the owners what's broken, and offers the directions the person picks the next one from;
 * the builders build it. Each builder writes in a worktree of its own, and the dev server lays
 * them over the page; once the person keeps the project, the runner brings the work home
 * (`bringHome`).
 *
 * Tuned on Nova (pi, medium effort), the tour's only agent: the lead on GPT-6.1 Terra, its teammates
 * on GPT-6 Luna.
 */

/** What the tour rings its agent where it has gone quiet at a step (`tour.nudge`). */
export const nudgeLine =
  "Novadeck's tour is waiting on you: look at what you've done so far and carry on from the next step of the tour brief Novadeck sent you, or of the task your lead sent you. Don't redo a step."

/** The seed's places the agents' tasks name. Changing one is changing the task that names it. */
export const kitGuide = "kit/README.md"
export const planFile = "PLAN.md"
/**
 * The teammates' tasks, laid in the tour's folder beside its rules, where git doesn't see them
 * (`laySandbox`), and gone once the person keeps the project: the lead's brief, which a harness
 * takes in one delivery, only points its teammates there, with their part filled in.
 */
export const tasksFolder = ".tour"
export const builderTaskFile = `${tasksFolder}/builder.md`
export const testerTaskFile = `${tasksFolder}/playtester.md`

/** A teammate the lead opens: the agent, and the model and effort it runs on. */
export type Teammate = {
  readonly agent: AgentName
  readonly model: string
  readonly effort?: Effort
}

/** How the game's dev server is started here, and where its page is. */
export type Serving = {
  /** The command line, run in the tour's folder: `node dev.mjs 5173`, say. */
  readonly command: string
  /** The page's address: `http://127.0.0.1:5173/`. */
  readonly url: string
}

/** What changes with each run of the tour, and so with the lead's brief. */
export type BriefFacts = {
  readonly mate: Teammate
  /** None where this computer has neither Node nor Python to run the dev server with. */
  readonly serving: Serving | null
}

/** What is known of the lead once its terminal is: its handle, as agents address it (@fox). */
export type LeadFacts = BriefFacts & {
  readonly lead: string
}

// The arguments `open_agent` takes for a teammate, as the brief gives them.
const openArguments = ({ agent, model, effort }: Teammate): string =>
  `agent "${agent}", model "${model}"${effort !== undefined ? `, effort "${effort}"` : ""}`

/**
 * What an agent is told of the shell, by its harness. Nova (pi) asks no one before a command, so
 * the tour's agents may check their work with node, which a team needs to find its own mistakes;
 * they install nothing, run no git and start no server of their own. Claude Code and Antigravity
 * read and write files with tools of their own, and a shell command of theirs would stop to ask
 * the person, so they run none. Codex reads files only through its shell, so it is told to use
 * the shell for reading and nothing else (probed 2026-11-22, 0.171.0).
 */
export const shellRule = (agent: AgentName): string =>
  agent === "pi"
    ? "You may run node --check and small node scripts to test your work: never install anything, run git or start a server."
    : agent === "codex"
      ? "Use shell commands only to read files (cat, ls): never to change, build, install or run anything."
      : "Run no shell command."

/**
 * The folder's own instructions, which every harness loads: the sandbox's rules and no role or
 * step, so an agent opened there does the task it was given and nothing else.
 */
export const sandboxNote = (agent: AgentName): string => `# Novadeck tour sandbox

Novadeck made this repo for its tour: a small browser game that already runs (README.md), on a
kit (${kitGuide}). Work only in this repo and in its worktrees under ~/.novadeck/worktrees: don't
read or change anything outside them, don't install anything, never run git, and never read
anything in vendor/ (three.js, a large library). ${shellRule(agent)} If you were
given a task, do only that task.
`

/**
 * The game's frame, which the kit fixes (`assets/seed`, kit/README.md): a neon game seen from
 * above in one of the kit's worlds, the player on the keys against named bots that play like
 * rivals, rounds of about two minutes. What a run varies is the world, the hero and the play, which
 * the two builders dream up and argue over before the person picks.
 */
export const gameFrame =
  "a neon game seen from above in one of the kit's worlds (night streets, rooftops over an abyss, a server vault, flooded docks, a synthwave wasteland): you on the keys against bots that play like rival players, rounds of about two minutes"

/**
 * The folder's instructions once the person keeps the project (\`Tour.keep\`): the tour's rules
 * are gone, and what is left says what the project is.
 */
export const projectNote = `# Your game

A small browser game that Novadeck's tour built: ${gameFrame}. See README.md for how to run it,
and ${planFile} for the game's plan. The game itself is src/game.js (its rules) and src/world.js
(its world, hero and look), both built on the kit in kit/ (${kitGuide} lists its parts: worlds,
actors, weapons, abilities, pickups, bots that fight, HUD, sound, effects). three.js is a file in
vendor/, which is large: don't read it.
`

/** What the lead is rung once the tour is over and the project is the person's: the tour's rules no longer hold. */
export const keptLine = `Novadeck's tour is over, and this project is now the person's to build on. The tour brief's rules and steps no longer apply: from now on work as you normally would, on whatever the person asks. Novadeck committed the team's work on main in this folder ("The team's game"), and its worktrees hold nothing more.`

/** The two builders the lead opens first: each pitches, argues, then builds its file. */
export const parts = [
  {
    role: "Rules",
    branch: "rules",
    owns: "src/game.js",
    does: "the objective and its places, the weapons, abilities and pickups on offer, scoring, the bots' goals, how a round ends, and one mechanic of its own",
    lens: "what you fight over and why you'd play another round",
  },
  {
    role: "World",
    branch: "world",
    owns: "src/world.js",
    does: "the world and its settings, who you play as and against, the colours, the title's and HUD's words, the sounds, and props or effects of its own",
    lens: "the place and who you play as: the world and the hero that make it unlike the last game you played",
  },
] as const

/** The teammate the lead opens once the first versions are in: it plays, and changes no file. */
export const playtester = { role: "Playtester" } as const

/** What makes a pitch a game, which the builders hold each other's pitches to. */
const gameTest =
  "what do I fight over, who stops me, what do I decide every few seconds, why do I play another round"

/**
 * A builder's task (`builderTaskFile`): its part, the pitch round first, then the build. The
 * lead's message that opens the builder gives [[role]], [[branch]], [[part]], [[lens]] (from
 * `parts`), [[other]] (the other builder's handle) and [[lead]].
 */
export const mateTask = (url: string | undefined): string => `# A builder's task in Novadeck's tour

The message that sent you here gives [[role]], [[branch]], [[part]], [[lens]], [[other]] and
[[lead]]: read each below as what it gave.

You are [[role]], one of two builders of a browser game for the person, in Novadeck's
tour. [[lead]] leads you; [[other]] is the other builder. The game is ${gameFrame}: the kit
already runs one (README.md, ${kitGuide}). Your part: [[part]]
If Novadeck's tools (\`describe\`, \`open_worktree\`, \`show\`, \`look\`, \`ask\`, \`send\`) are deferred, load them all first.

Pitch round (fast: the person is waiting to pick). Until [[lead]] says build, ask the person
nothing, open no worktree and write no file. Each step is one message.
1. Call \`describe\` with title "[[role]]", that word alone, and a one-line summary of your part.
2. Skim README.md, and in ${kitGuide} "Make it yours", its worlds and actors, and its recipes.
   Think of two games in that frame, from your angle: [[lens]]. Each one line, "<title>: <world>
   · <hero> · <the play>", in two different worlds. \`send\` [[other]] both.
3. When [[other]]'s two arrive, \`send\` [[other]] one line on each: does it pass "${gameTest}"?
   Keep the best, mend the weak.
4. Only Rules sends the pitches: if you are World, send [[lead]] nothing; if you are Rules, once
   your lines on [[other]]'s are sent, settle three of the four pitched, mended by the lines in
   so far, none new, in at least two worlds, and wait for no more. \`send\` [[lead]] "Pitches:" then one per line,
   "<title>: <world> · <hero> · <the play>". Then end your turn: [[lead]] sends you the person's pick and the plan.

Build round (when [[lead]] says build):
5. Read ${planFile} in the folder you started in. Call \`open_worktree\` with branch "[[branch]]" and
   title "[[role]]", then work only in its folder, by absolute path, on [[part]] Start from the
   game in kit/samples/ nearest the pick: copy its file for your part over yours, then make it the
   pick (World sets the picked world and hero first, so the first version looks nothing like the
   grey box). Build on the kit, add code of your own where the pick needs it; never rewrite the
   kit or the other part's file.
6. \`send\` [[other]] one line: the zone and thing kinds and the words your file names, which the
   other styles or uses. Keep to what you agree.
7. Get it playable fast, by 4 minutes from then. Check each file with \`node --check\`, and run
   \`node kit/sim.mjs\` in your worktree until it prints "plays as a contest", with \`--game\` or
   \`--world\` and the other's file in its worktree once that is in (${kitGuide} says how to fix
   one that doesn't: score in small steps, score contested places). Install
   nothing, run no git, start no server.${
     url
       ? ` After a change you can see, \`look\` with page {"url": "${url}"}
   (\`show\` that page once first, \`open\` left off: \`look\` sees only pages shown beside you) and
   fix what it shows wrong. If it says the page drew no frame in time, that's slow drawing here,
   not your bug: \`node --check\` and go on.`
       : ""
   }
8. \`ask\` the person one question, once in the whole tour, that decides what your part becomes,
   with a short subject, a one-line body and shape {"type":"options","options":[{"label":"..."},{"label":"..."}]}: two or
   three options that each take the game a different way, never its world or hero again, a colour
   or a number. Don't wait: go on working, and make their choice when the answer comes.
9. When it plays, call \`show\` (\`changes\` with your worktree's folder), then
   \`send\` [[lead]] "[[role]]: first version in" and end your turn.
After that, act on each message: fix what the playtester reports in your file; when [[lead]]
sends your part of where the person said the game goes next, build it (still beatable in about
two minutes), \`show\` your changes and \`send\` [[lead]] "[[role]]: polished", that line alone,
only then, as soon as your file has it and passes \`node --check\`: wait on no check of
[[other]]'s; answer [[other]]; make the person's answer to your question if it comes late, and
tell [[lead]] in one line.`

/**
 * The pages the playtester looks at: the game playing itself (`?watch`, the kit's autopilot),
 * fast-forwarded to a round's start, middle and end (`t`, seconds of play), on one seed so they
 * are one round.
 */
const watchUrls = (url: string): string =>
  [0, 50, 100, 200].map((at) => `"${url}?watch&seed=1&t=${at}"`).join(", ")

/** The playtester's task (`testerTaskFile`); the lead's message that opens it gives [[lead]]. */
export const testerTask = (url: string): string => `# The playtester's task in Novadeck's tour

The message that sent you here gives [[lead]], your lead's handle.

You are the Playtester of a browser game two builders are making for the person, in
Novadeck's tour: ${gameFrame}. [[lead]] leads you. You change no file: you play and report.
If Novadeck's tools (\`describe\`, \`show\`, \`look\`, \`send\`) are deferred, load them all first.
1. Call \`describe\` with title "${playtester.role}", that word alone,
   and summary "Plays the game and reports".
2. Read ${planFile} in the folder you started in: who owns which file, and what the game should be.
3. Watch a round: you can't press keys, so the page plays itself on autopilot, fast-forwarded to
   a round's start, middle and end at ${watchUrls(url)}. For each, \`show\` with page {"url":
   <it>} and \`open\` left off, then \`look\` with that page (\`look\` sees only the page shown
   beside you, as it is shown). The picture shows the game, and the page's title its state (time,
   scores, errors). A look that drew no frame, or whose title is only the game's name, is the page
   still loading here: look again, up to three times, before you judge it.
4. Judge what you saw: is the objective plain to see, do the bots go for it, is it a contest (most
   runners score, the lead changes, no single spot decides it), does its twist or hazard ever
   happen, does the round end with a winner and scores, does it look like the world and hero the
   person picked, not a grey box? \`send\` each builder whose file is at
   fault one line: the worst thing broken or dull in its part, and the fix. Only what you saw.
5. \`send\` [[lead]] "${playtester.role}: first version in", then on the next lines three directions
   that would make this game better (a mechanic, a twist, a boss, a mode), "<a few words>: <what
   changes>". End your turn.
6. When [[lead]] says the person's pick is built, watch the round once more the same way. The
   builders are done now: send them nothing. \`send\` [[lead]] "${playtester.role}: polished",
   and on the next line what you saw broken, if anything, then end your turn.`

/** The lead's script for a run. */
export const tourBrief = ({
  mate,
  serving,
  lead,
}: LeadFacts): string => `${tourBriefMark} The person just started the tour to see how Novadeck
works with agents. Your task: lead a team that builds a browser game the person picks, in a
sandbox repo Novadeck made for the tour. The repo already runs a skeleton of it (README.md;
${kitGuide} is the kit): ${gameFrame}. Your team turns it into a real game, about 7 minutes from now.

## Rules

- You may read files and run \`node --check\`. Install nothing, run no git, never read vendor/,
  start no server but the one step 2 says.
- Be quick: the person is watching. Say only the sentences the steps ask for.
- Novadeck's tools (\`describe\`, \`ask\`, \`open_agent\`, \`open_terminal\`, \`show\`, \`look\`, \`send\`)
  need no permission of yours; if they're deferred, load them all in one go before step 1.
- Write no game code: your builders do. Never answer their questions to the person.
  Never use the person's name: say "you". Never poll or wait in a loop: messages wake you.

## Steps

1. Call \`describe\` with the title "Game lead" and the summary "Leads the team building your game".${
  serving
    ? `
2. Call \`open_terminal\` with \`command\` "${serving.command}" and \`title\` "Game server". When
   Novadeck says it started, call \`show\` with \`page\` {"url": "${serving.url}"} and \`open\` true:
   the skeleton plays already.`
    : ""
}
${serving ? 3 : 2}. Call \`open_agent\` twice, with ${openArguments(mate)} and no \`cwd\`, one per builder, each
   \`message\` "Read ${builderTaskFile} in the folder you start in and do it, with" then the
   builder's line below, then "[[other]] <the other builder's handle> [[lead]] ${lead}". Open
   Rules first, its [[other]] "World (its handle comes in a message)"; then World, its [[other]]
   Rules' handle; then \`send\` Rules one line: World's handle.
${parts.map((part) => `   - [[role]] ${part.role} [[branch]] ${part.branch} [[part]] ${part.owns}: ${part.does}. [[lens]] ${part.lens}.`).join("\n")}

${serving ? 4 : 3}. Say in one sentence that two builders are dreaming up your game, and end your turn.

## Messages

After that, whenever a message arrives, do what fits it, then end your turn:

- The first "Pitches:" a builder sends (ignore any later one): call \`ask\` with
  subject "Which game shall we build?", body "Pick one, or write your own: the team builds it."
  and shape {"type":"options","options":[...]} with the three, each {"label": "<title>",
  "summary": "<its line>"}.
- The answer comes as a message: a pick or their own words (dismissed: take the first). Write
  ${planFile} in the folder you started in, not in a worktree: under 40 lines: the game in three
  lines (its world and hero); controls; how a round is won or lost, in about two minutes; then each
  builder's file and what it names for the other (zone and thing kinds, words), so they fit. Then \`send\` each builder "Build: <your part,
  in one line>".
- A builder asks you something: answer it with \`send\` in one sentence.${
  serving
    ? `
- If Novadeck says the person didn't allow the server, there's no page: open no playtester and
  ask nothing more; \`send\` each builder one line, "No page this run: skip show and look."; once
  both first versions are in, \`send\` each builder one line, its part of the one change that
  makes the game best.`
    : ""
}${
  serving
    ? `
- If the server runs, a builder's first version is in: \`look\` at the page; if something's
  broken, \`send\` its owner one line. Once both are in, call \`open_agent\` once more, with ${openArguments(mate)} and no
  \`cwd\`, and \`message\` "Read ${testerTaskFile} in the folder you start in and do it, with
  [[lead]] ${lead}".

- The playtester's "first version in" comes with three directions: call \`ask\` with
  subject "Where should it go next?", body "Play it, then pick: the team builds it." and shape
  {"type":"options","options":[...]} with three directions that grow this game (theirs or
  better), each {"label": "<a few words>", "summary": "<what changes>"}.
- The answer comes as a message (dismissed: take the first): \`send\` each builder one line, its
  part of that direction. Once both say "polished", \`send\` the playtester "The pick is built:
  play it once more."
- Once both builders and the playtester have said "polished", say in one sentence that the game
  is ready to play. What the playtester saw then is for the person: send nobody anything more.
`
    : `
- Once both builders have said "first version in", \`send\` each one line: its part of the one
  change that makes the game best. Once both have said "polished", say in one sentence that the
  game is ready to play.
`
}`

/** The teammates' tasks, by the file each is laid in: the playtester's only where it can play. */
export const taskFiles = (url: string | undefined): Readonly<Record<string, string>> => ({
  [builderTaskFile]: `${mateTask(url)}\n`,
  ...(url !== undefined && { [testerTaskFile]: `${testerTask(url)}\n` }),
})

/**
 * The files the tour writes beside the seed project, by name: the sandbox's rules, which every
 * harness loads and which hold no role and no step, and a Claude Code project file. The folder
 * is made a git repo around them and the seed (`commitSandbox`).
 */
export const briefFiles = (agent: AgentName): Readonly<Record<string, string>> => ({
  "AGENTS.md": sandboxNote(agent),
  "CLAUDE.md": "@AGENTS.md\n",
  // Claude Code's project settings for this folder: its teammates, which are given no launch
  // flags by anything but the tour, take edits unasked too, and a plan mode the person's own
  // settings start them in doesn't hold them (project settings outrank the user's). Only the
  // tour folder's own file, removed once the person keeps the project.
  ".claude/settings.json": '{"permissions":{"defaultMode":"acceptEdits"}}\n',
})

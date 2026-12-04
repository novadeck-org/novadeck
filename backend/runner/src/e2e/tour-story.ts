import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { samePath } from "@novadeck/harness-core/paths"
import { novaDefaultModel } from "@novadeck/harness-nova/model"
import type { AgentName, Approval } from "@novadeck/protocol"
import {
  builderTaskFile,
  keptLine,
  parts,
  planFile,
  playtester,
  projectNote,
  tasksFolder,
  testerTaskFile,
} from "@novadeck/tour-runner/brief"
import { tourMarker } from "@novadeck/tour-runner/folder"
import { tourEffort } from "@novadeck/tour-runner/launch"
import { tourBriefMark } from "@novadeck/tour-runner/notices"

import { worktreesRoot } from "../worktrees/root.js"
import type { AgentSetup } from "./agents/agent.js"
import { arrivals, poll, type DeckTerminal } from "./deck.js"
import { expect, type E2E } from "./fixture.js"
import { asked, tool, type Call, type Reply, type Rule } from "./model/script.js"
import {
  deliveries,
  holds,
  messages,
  own,
  prompted,
  received,
  result,
  through,
} from "./scenarios.js"

// Novadeck's tour story (backend/tour/src/brief.ts): the lead asks to run the game's dev server
// and opens two builders, Rules and World, with `open_agent`, each told in one line to read its
// task (.tour/builder.md) with its role, branch, part, lens, the other builder and the lead
// written in. Once the person approves the server, the lead shows its page. The builders pitch two
// games each, argue over each other's, and Rules sends the lead the three they settle; the lead
// asks the person which to build, writes PLAN.md and sends each builder "Build:". Each builder
// opens a worktree, tells the other what it exports, asks the person one thing and goes on
// working without waiting, writes its file, shows it and tells the lead its first version is in.
// Then the lead opens a Playtester (.tour/playtester.md), which `look`s at the page, sends each
// builder a fix and the lead three directions; the lead asks the person where the game goes next
// and sends each builder its part. A builder that has that line and its own answer builds it and
// tells the lead it is polished; the playtester plays once more and says so too. Once the person
// keeps the project, the runner commits the work on main. The fake model plays all four, each by
// the brief or task it was given: what a step says (a title, a branch, the words to send) is read
// out of the brief's or the task file's text, so a brief that changes in a way the story can't
// follow breaks the test. It has no tool call for writing a file in every harness, so its rules
// make each edit themselves, in the worktree its agent opened, where the agent's model would write
// it. A conversation's role is told by what it was briefed with, so one script serves the four.

/** The tour's folder, as the sandbox's home holds it. */
export const folder = join(".novadeck", "tour")

/** A git name in the sandbox's config, which no brief calls the person by. */
export const gitName = "Ada Lovelace"

/** What the sandbox needs before the tour is readied: a git name. */
export const seedTour = async (run: E2E): Promise<void> => {
  await writeFile(join(run.sandbox.home, ".gitconfig"), `[user]\n\tname = ${gitName}\n`)
}

/**
 * Points Nova's model service at the fake model's own (`/nova/v1/tickets` gives its one
 * credential as the ticket, `/nova/v1/chat/completions` is its chat dialect), which the runner
 * reads as it asks. Returns what puts the endpoint back.
 */
export const fakeNovaService = (run: E2E): (() => void) => {
  const before = process.env.NOVADECK_NOVA_ENDPOINT
  process.env.NOVADECK_NOVA_ENDPOINT = `${run.model.url}/nova/v1`
  return () => {
    if (before === undefined) delete process.env.NOVADECK_NOVA_ENDPOINT
    else process.env.NOVADECK_NOVA_ENDPOINT = before
  }
}

/**
 * Starts the agent of a prepared tour as the client does: it is rung its brief (`ring`, which
 * is `tour.brief`) once its prompt shows, and the ring is retried until the
 * runner takes it, as the client retries on a CONFLICT.
 */
export const begin = async (
  terminal: DeckTerminal,
  setup: AgentSetup,
  ring: (terminalId: string) => void,
): Promise<void> => {
  await terminal.reached("ready", { timeoutMs: 60_000 })
  await prompted(terminal, setup)
  await poll(
    () => {
      try {
        ring(terminal.id)
        return true
      } catch {
        return undefined
      }
    },
    `${terminal.handle}'s agent to take the tour's brief`,
    30_000,
  )
}

/** An `open_agent` call as the lead's brief gives it: its arguments, and the message to pass. */
export type Opening = {
  readonly agent: AgentName
  readonly model: string
  readonly effort?: string
}

// The text of a brief with its line breaks and indents as single spaces.
const flat = (words: string): string => words.replace(/\s+/g, " ")

// What a brief says, by a pattern with one group per thing wanted; a brief that no longer says
// it fails the test with what was looked for.
const read = (brief: string | undefined, pattern: RegExp, what: string): string[] => {
  const found = pattern.exec(flat(brief ?? ""))
  if (!found) throw new Error(`The brief has no ${what}: ${String(pattern)}`)
  return found.slice(1) as string[]
}

const openingOf = (found: readonly string[]): Opening => {
  const [agent, model, effort] = found
  return {
    agent: agent as AgentName,
    model: model!,
    ...(effort !== undefined && { effort }),
  }
}

/** What the lead's brief says a builder's `open_agent` call is: its arguments, each builder's line, and what Rules is given for [[other]]. */
export const builderOpening = (
  brief: string,
): Opening & { readonly lines: Readonly<Record<Mate, string>>; readonly rulesOther: string } => {
  const [agent, model, effort] = read(
    brief,
    /Call `open_agent` twice, with agent "(\w+)", model "([^"]+)"(?:, effort "(\w+)")? and no `cwd`, one per builder/,
    "open_agent call for its builders",
  )
  const [rulesOther] = read(brief, /Open Rules first, its \[\[other\]\] "([^"]+)"/, "Rules' other")
  const lines = Object.fromEntries(
    parts.map((part) => {
      const line = new RegExp(`^ *- (\\[\\[role\\]\\] ${part.role} .*)$`, "m").exec(brief)?.[1]
      if (!line) throw new Error(`The brief has no line for ${part.role}`)
      return [mateOf(part), line.trim()]
    }),
  ) as Record<Mate, string>
  return {
    ...openingOf([agent!, model!, ...(effort === undefined ? [] : [effort])]),
    lines,
    rulesOther: rulesOther!,
  }
}

/** The message a builder is opened with, as the brief words it, with `other` as its other builder. */
export const builderMessage = (brief: string, mate: Mate, other: string): string => {
  const [before, after] = read(
    brief,
    /each `message` "([^"]+)" then the builder's line below, then "([^"]+)"/,
    "builder message",
  ) as [string, string]
  const line = builderOpening(brief).lines[mate]
  return `${before} ${line} ${after.replace("<the other builder's handle>", other)}`
}

/** What the lead's brief says the playtester's `open_agent` call is. */
export const testerOpening = (brief: string): Opening & { readonly message: string } => {
  const [agent, model, effort, message] = read(
    brief,
    /call `open_agent` once more, with agent "(\w+)", model "([^"]+)"(?:, effort "(\w+)")? and no `cwd`, and `message` "([^"]+)"/,
    "open_agent call for its playtester",
  )
  return {
    ...openingOf([agent!, model!, ...(effort === undefined ? [] : [effort])]),
    message: message!,
  }
}

const text = (words: string): Reply => ({ text: words })

// The messages an agent was sent by other agents: Novadeck's own notices, as the lead's brief,
// are no teammate's task.
const fromAgents = (call: Call) => received(call).filter((one) => one.from !== "novadeck")

const noticeIn = (call: Call, mark: string): string | undefined =>
  received(call).find((one) => one.from === "novadeck" && one.text.startsWith(mark))?.text

/** A builder: the part it has, by the role its title reads. */
type Part = (typeof parts)[number]
type Mate = Lowercase<Part["role"]>
type Role = Mate | "playtester" | "lead"

const mateOf = (part: Part): Mate => part.role.toLowerCase() as Mate
const otherOf = (mate: Mate): Part => parts.find((part) => mateOf(part) !== mate)!

/** What a conversation was briefed with: its role, the message it was opened with, its task as it reads it with the message's values written in, and its lead. */
type Briefing = {
  readonly role: Role
  readonly message?: string | undefined
  readonly task?: string | undefined
  readonly values?: Readonly<Record<string, string>>
  readonly lead?: string | undefined
}

// A conversation by the doorbell's first notice to it, whose id no other's shares (a harness's
// first user turn can be its own preamble, the same in every session, as Antigravity's is), else
// by its first user turn: the harness may stop carrying a delivered brief in later calls
// (Antigravity does), so what an agent was briefed with is kept by it.
const known = (call: Call): string => {
  const users = call.turns.filter((turn) => turn.role === "user").map((turn) => turn.text)
  const rung = users
    .map((turn) => /ring=["']([A-Za-z0-9]+)["']|agent messages waiting, (\w+)\]/.exec(turn))
    .map((found) => found?.[1] ?? found?.[2])
    .find(Boolean)
  return rung ?? users[0] ?? ""
}

/** The values a task's opening message gives, by name: "[[role]] Rules [[branch]] rules …". */
export const valuesIn = (message: string): Record<string, string> =>
  Object.fromEntries(
    [...message.matchAll(/\[\[(\w+)\]\] ([\s\S]*?)(?= \[\[\w+\]\] |$)/g)].map(([, name, value]) => [
      name!,
      value!.trim(),
    ]),
  )

/** A task file's text with the message's values written in for its [[name]]s. */
const filledIn = (task: string, values: Readonly<Record<string, string>>): string =>
  task.replace(/\[\[(\w+)\]\]/g, (whole, name: string) => values[name] ?? whole)

/** Who a call is for, and what it was briefed with: a teammate by the message that sent it to its task file, or else the lead. */
const briefing = (call: Call, kept: Map<string, Briefing>, directory: string): Briefing => {
  const key = known(call)
  const message = fromAgents(call).find(
    (one) => one.text.includes(builderTaskFile) || one.text.includes(testerTaskFile),
  )
  // A copy of the message with no sender (as Antigravity quotes it back in a tool's error) never
  // takes the place of the lead it was first seen from. The lead is named in the message: its
  // handle, the one address `send` takes, never the id the message came `from`.
  if (message && (message.from || !kept.has(key))) {
    const values = valuesIn(message.text)
    const file = message.text.includes(builderTaskFile) ? builderTaskFile : testerTaskFile
    // The agent reads its task in the folder it started in, as its model would.
    const task = filledIn(readFileSync(join(directory, file), "utf8"), values)
    const role: Role =
      file === testerTaskFile ? "playtester" : ((values.role ?? "").toLowerCase() as Mate)
    kept.set(key, { role, message: message.text, task, values, lead: values.lead })
  }
  return kept.get(key) ?? { role: "lead" }
}

/** Whether the call is the agent's first look at something new, not after its own tool's result. */
const fresh = (call: Call): boolean => asked(call, "")

// What the person's answer to an ask says: their own words, else the option they picked.
const answerIn = (words: string): string =>
  /<reply>([\s\S]*?)<\/reply>/.exec(words)?.[1]?.trim() ||
  /<quoted-option>([\s\S]*?)<\/quoted-option>/.exec(words)?.[1]?.trim() ||
  ""

/** The two games each fake builder pitches, from its angle. */
export const ideas: Readonly<Record<Mate, readonly { label: string; summary: string }[]>> = {
  rules: [
    { label: "Vault Rush", summary: "Grab gold from the vault and bank it before the bots do." },
    { label: "Hill King", summary: "Hold the glowing hill while bots shove you off it." },
  ],
  world: [
    { label: "Laser Tag", summary: "Tag bots through sweeping laser walls." },
    { label: "Floor Is Lava", summary: "Tiles melt under you; outlast the bots." },
  ],
}

/** The three the builders settle and Rules sends the lead: both of Rules', and World's first. */
export const pitches = [...ideas.rules, ideas.world[0]!] as const

/** The one question each fake builder asks the person, and the answers it offers. */
export const questions: Readonly<Record<Mate, { subject: string; labels: readonly string[] }>> = {
  rules: { subject: "How should a round end?", labels: ["First to ten", "Last one standing"] },
  world: {
    subject: "What should the world throw at you?",
    labels: ["Moving walls", "Laser sweeps"],
  },
}

/** The three directions the fake playtester sends the lead, which it asks the person about. */
export const directions = [
  { label: "A boss bot", summary: "One big bot hunts the leader." },
  { label: "Power-ups", summary: "Pick-ups that change how you play." },
  { label: "Shrinking arena", summary: "The floor closes in as the round ends." },
] as const

/** The one line the fake lead sends a builder with its part of the direction the person chose. */
export const partOf = (part: Part, direction: string): string =>
  `${part.role}: build "${direction}" into your part.`

/** The fake playtester's one line to a builder: what it saw broken in its part. */
export const fixFor = (part: Part): string =>
  `Playtest: in ${part.owns} the bots stand still at the start; make them move at once.`

/** What each fake builder says to the lead as its work comes along, as its task words it. */
export const firstVersion = (part: { readonly role: string }): string =>
  `${part.role}: first version in`
export const polished = (part: { readonly role: string }): string => `${part.role}: polished`

/** The file a builder writes, by its part (the first of `owns`). */
export const fileOf = (part: Part): string => part.owns

// The plan the fake lead writes: the game in a line, then each builder and its file.
const planOf = (pick: string): string =>
  `# Plan\n\nA neon game: ${pick}.\n\n${parts
    .map((part) => `- ${part.role} (branch ${part.branch}), ${part.owns}: ${part.does}.`)
    .join("\n")}\n`

// ---- The files the agents write, as their models would. ----

// A builder's file: its part of the game, then each change it made as asked, one per line.
const codeOf = (part: Part, pick: string, notes: readonly string[]): string =>
  `// ${pick}: ${part.does}.
export const ${mateOf(part)} = { game: ${JSON.stringify(pick)} }
${notes.map((note) => `// ${note}\n`).join("")}`

/** What the story's rules learned from the conversations, for the test to check. */
export type Learned = {
  /** The lead's brief as Novadeck's notice delivered it. */
  readonly script: () => string
  /** The messages the teammates were opened with, as they held them. */
  readonly tasks: () => Readonly<Partial<Record<Mate | "playtester", string>>>
  /** The game the lead read in the person's answer. */
  readonly pick: () => string | undefined
}

// A conversation's plan: steps to take one at a time, each as the agent's tool call or, for a
// file its model writes, as the side effect alone (nothing returned: the next step goes on), and
// the messages it has acted on.
type Step = (call: Call) => Reply | undefined
type Mind = { begun: boolean; queue: Step[]; readonly seen: Set<string>; last?: Step }
const mind = (): Mind => ({ begun: false, queue: [], seen: new Set() })

// A pause in the agent's shell: bash where it has one, else PowerShell's.
const pausing: Step = (call) =>
  tool(call, "bash")
    ? { calls: [{ name: "bash", input: { command: "sleep 10" } }] }
    : { calls: [{ name: "powershell", input: { command: "Start-Sleep -Seconds 10" } }] }

// The messages of the conversation the mind hasn't acted on yet, each once, whichever turn
// brought it (a lead's message can come with a tool's result, mid-turn).
const news = (one: Mind, call: Call) =>
  received(call).filter((message) => {
    const id = `${message.from}|${message.text}`
    if (one.seen.has(id)) return false
    one.seen.add(id)
    return true
  })

// Whether `from`, as a delivery names its sender, is `handle` (@fox).
const by = (from: string, handle: string | undefined): boolean =>
  handle !== undefined && `@${from.replace(/^@/, "")}` === handle

// Gives the next step's reply, those that only write passed over; none left, the turn ends. A
// send Novadeck refused for its rate (the fake model plays a whole tour inside a minute) is
// tried again after a pause, as its answer says.
const proceed = (one: Mind, call: Call, closing: string): Reply => {
  if (one.last && result(call)?.includes("try again shortly")) one.queue.unshift(pausing, one.last)
  for (let step = one.queue.shift(); step; step = one.queue.shift()) {
    const reply = step(call)
    if (reply) {
      one.last = step
      return reply
    }
  }
  return text(closing)
}

// The handles a call's own `open_agent` calls opened, in the order it opened them.
const openedBy = (call: Call): string[] =>
  call.turns
    .filter((turn) => turn.role === "tool")
    .flatMap((turn) =>
      [...turn.text.matchAll(/Opened a new terminal, (@[\w-]+)/g)].map((m) => m[1]!),
    )

/**
 * The rules of the whole story. A tool's name is found among those any call of the run
 * offered, as the first call of an agent goes out before its MCP tools load. `directory` is the
 * tour's folder, where the lead writes its plan and the teammates' tasks are laid.
 */
export const storyRules = (run: E2E, directory: string): { rules: Rule[] } & Learned => {
  // The lead's brief, kept from the first call that carries it: a harness may drop an old
  // delivery from the calls after.
  let script: string | undefined
  const tasks: Partial<Record<Mate | "playtester", string>> = {}
  let pick: string | undefined
  const kept = new Map<string, Briefing>()
  const minds = Object.fromEntries(
    ["lead", "playtester", ...parts.map(mateOf)].map((role) => [role, mind()]),
  ) as Record<Role, Mind>
  // The team's handles as the lead opened them: what `agents` would tell any of them.
  const team: Partial<Record<Mate | "playtester", string | undefined>> = {}
  const named = (call: Call, name: string): string | undefined =>
    [call, ...run.model.calls].map((one) => tool(one, name)).find(Boolean)
  const using =
    (name: string, input: (call: Call) => Record<string, unknown>): Step =>
    (from) => {
      const found = named(from, name)
      if (!found) throw new Error(`The model was never offered ${name}`)
      return { calls: [{ name: found, input: input(from) }] }
    }
  const sending = (to: () => string | undefined, said: () => string): Step =>
    using("send", () => {
      const handle = to()
      if (!handle) throw new Error(`No handle to send "${said()}" to`)
      return { to: handle, text: said() }
    })
  // The worktree an agent opened, by its branch: where its model would write.
  const worktree = (branch: string): string => {
    const row = run.deck.worktrees.all().find((each) => each.branch === branch)
    if (!row) throw new Error(`No worktree on ${branch}`)
    return row.path
  }
  const describing = (task: string, summary: string): Step =>
    using("describe", () => {
      const [title] = read(task, /Call `describe` with title "([^"]+)"/, "describe") as [string]
      return { title, summary }
    })
  // The person's answer to a teammate's question: what it says.
  const answers: Partial<Record<Mate, string>> = {}
  const game = (): string => pick ?? "the game"

  // A builder's rule. Briefed, it describes itself and, once it knows the other builder's
  // handle, pitches it two games; it gives one line on each of the other's; Rules, with both
  // sides heard, sends the lead the three. On "Build:" it opens its worktree, tells the other what
  // it exports, asks the person its one question and goes on without waiting, writes its file,
  // shows it and tells the lead its first version is in. A playtester's fix goes in its file; once
  // it has the person's answer and the lead's line with its part of the direction, it builds that,
  // shows it and says it is polished.
  const builder = (part: Part): Rule => {
    const mate = mateOf(part)
    const other = otherOf(mate)
    const state = {
      other: undefined as string | undefined,
      pitched: false,
      theirs: false,
      judged: false,
      onMine: false,
      toLead: false,
      building: false,
      direction: undefined as string | undefined,
      polishing: false,
      notes: [] as string[],
    }
    return own((one) => {
      const { role, task, message, lead } = briefing(one, kept, directory)
      if (role !== mate || !task) return undefined
      if (message) tasks[mate] ??= message
      const mine = minds[mate]
      const where = (): string => {
        const [branch] = read(task, /call `open_worktree` with branch "([^"]+)"/i, "open_worktree")
        return worktree(branch!)
      }
      const writing = (): Step => () => {
        writeFileSync(join(where(), fileOf(part)), codeOf(part, game(), state.notes))
        return undefined
      }
      const showing = (): Step =>
        using("show", () => {
          read(task, /call `show` \(`changes` with your worktree's folder/i, "show")
          return { changes: { path: where() }, open: true }
        })
      if (!mine.begun) {
        if (!fresh(one) || one.turns.some((turn) => turn.role === "assistant")) return undefined
        mine.begun = true
        state.other = /(@[\w-]+) is the other builder/.exec(task)?.[1]
        news(mine, one)
        mine.queue.push(describing(task, part.does))
      } else
        for (const said of news(mine, one)) {
          if (said.from === "you") {
            const words = answerIn(said.text)
            if (words && answers[mate] === undefined) answers[mate] = words
          } else if (said.text.startsWith(`${other.role} pitches:`)) {
            state.theirs = true
            state.other ??= `@${said.from}`
          } else if (said.text.startsWith("On your pitches:")) state.onMine = true
          else if (by(said.from, lead) && said.text.startsWith("Build:")) state.building = true
          else if (by(said.from, lead) && said.text.startsWith(`${part.role}: build "`))
            state.direction = /build "([^"]+)"/.exec(said.text)?.[1]
          else if (by(said.from, lead) && state.other === undefined)
            state.other = /@[\w-]+/.exec(said.text)?.[0]
          else if (said.text.startsWith("Playtest:")) {
            state.notes.push(said.text)
            mine.queue.push(writing())
          }
        }
      // The pitch round.
      if (state.other && !state.pitched) {
        state.pitched = true
        mine.queue.push(
          sending(
            () => state.other,
            () =>
              `${part.role} pitches:\n${ideas[mate].map((idea) => `${idea.label}: ${idea.summary}`).join("\n")}`,
          ),
        )
      }
      if (state.theirs && !state.judged && state.other) {
        state.judged = true
        mine.queue.push(
          sending(
            () => state.other,
            () =>
              `On your pitches: ${ideas[mateOf(other)]
                .map((idea, at) => `${idea.label} ${at === 0 ? "passes" : "is weak"}`)
                .join("; ")}.`,
          ),
        )
      }
      if (
        task.includes("if you are Rules") &&
        mate === "rules" &&
        state.theirs &&
        state.onMine &&
        state.judged &&
        !state.toLead
      ) {
        state.toLead = true
        read(task, /"Pitches:" then one per\s+line/, "pitches to the lead")
        mine.queue.push(
          sending(
            () => lead,
            () => `Pitches:\n${pitches.map((idea) => `${idea.label}: ${idea.summary}`).join("\n")}`,
          ),
        )
      }
      // The build round.
      if (state.building) {
        state.building = false
        mine.queue.push(
          using("open_worktree", () => {
            const [branch, title] = read(
              task,
              /call `open_worktree` with branch "([^"]+)" and title "([^"]+)"/i,
              "open_worktree",
            )
            return { branch: branch!, title: title! }
          }),
          sending(
            () => state.other,
            () => `${part.role}: ${part.owns} exports ${mate}; I need nothing back.`,
          ),
          using("ask", () => ({
            subject: questions[mate].subject,
            body: "Pick one, or write your own.",
            shape: { type: "options", options: questions[mate].labels.map((label) => ({ label })) },
          })),
          writing(),
          showing(),
          sending(
            () => lead,
            () => {
              const [said] = read(task, /`send` \S+ "([^"]+: first version in)"/, "first version")
              return said!
            },
          ),
        )
      }
      // Where the person said the game goes next, with their answer to its own question.
      const answer = answers[mate]
      if (state.direction !== undefined && answer !== undefined && !state.polishing) {
        state.polishing = true
        state.notes.push(`As asked: ${answer}`, `Next: ${state.direction}`)
        mine.queue.push(
          writing(),
          showing(),
          sending(
            () => lead,
            () => polished(part),
          ),
        )
      }
      return proceed(mine, one, "Done.")
    })
  }

  // The playtester's rule: it describes itself, looks at the page, sends each builder a fix and
  // the lead its three directions; told the pick is built, it looks again and says it's polished.
  let replayed = false
  const tester: Rule = own((one) => {
    const { role, task, message, lead } = briefing(one, kept, directory)
    if (role !== "playtester" || !task) return undefined
    if (message) tasks.playtester ??= message
    const mine = minds.playtester
    // A look takes the page shown beside the looker's own terminal, as it is shown: the task
    // shows each view of the round playing itself (its start, middle and end), then looks at it.
    read(
      task,
      /For each, `show` with page \{"url":\s+<it>\} and `open` left off/,
      "show before look",
    )
    const watched = [...task.matchAll(/"(http[^"]+\?watch[^"]*)"/g)].map(([, each]) => each!)
    if (watched.length < 3)
      throw new Error(`The playtester's task names no round to watch: ${task}`)
    const looks = watched.flatMap((each) => [
      using("show", () => ({ page: { url: each } })),
      using("look", () => ({ page: { url: each } })),
    ])
    if (!mine.begun) {
      if (!fresh(one) || one.turns.some((turn) => turn.role === "assistant")) return undefined
      mine.begun = true
      news(mine, one)
      const [title, summary] = read(
        task,
        /Call `describe` with title "([^"]+)", that word alone,\s+and summary "([^"]+)"/,
        "describe",
      ) as [string, string]
      mine.queue.push(
        using("describe", () => ({ title, summary })),
        ...looks,
        ...parts.map((part) =>
          sending(
            () => team[mateOf(part)],
            () => fixFor(part),
          ),
        ),
        sending(
          () => lead,
          () =>
            `${firstVersion(playtester)}\n${directions.map((each) => `${each.label}: ${each.summary}`).join("\n")}`,
        ),
      )
    } else
      for (const said of news(mine, one))
        if (by(said.from, lead) && /pick is built/.test(said.text) && !replayed) {
          replayed = true
          mine.queue.push(
            ...looks,
            sending(
              () => lead,
              () => polished(playtester),
            ),
          )
        }
    return proceed(mine, one, "Played.")
  })

  // The lead, by the brief's steps and what it is told after.
  const state = {
    shown: false,
    asked: false,
    firsts: new Set<string>(),
    testerOpened: false,
    steerAsked: false,
    steered: false,
    done: new Set<string>(),
    toldBuilt: false,
  }
  const leader: Rule = own((one) => {
    const { role } = briefing(one, kept, directory)
    if (role !== "lead") return undefined
    script ??= noticeIn(one, tourBriefMark)
    const lead = minds.lead
    if (!lead.begun) {
      if (!asked(one, "brief for Novadeck") || script === undefined) return undefined
      lead.begun = true
      news(lead, one)
      const brief = script
      const opening = builderOpening(brief)
      const opener = (mate: Mate): Step =>
        using("open_agent", (from) => ({
          agent: opening.agent,
          model: opening.model,
          ...(opening.effort !== undefined && { effort: opening.effort }),
          message: builderMessage(
            brief,
            mate,
            mate === "rules" ? opening.rulesOther : (openedBy(from)[0] ?? ""),
          ),
        }))
      lead.queue.push(
        using("describe", () => {
          const [title, summary] = read(
            brief,
            /Call `describe` with the title "([^"]+)" and the summary "([^"]+)"/,
            "describe",
          ) as [string, string]
          return { title, summary }
        }),
      )
      if (/Call `open_terminal`/.test(brief))
        lead.queue.push(
          using("open_terminal", () => {
            const [command, title] = read(
              brief,
              /Call `open_terminal` with `command` "([^"]+)" and `title` "([^"]+)"/,
              "open_terminal",
            ) as [string, string]
            return { command, title }
          }),
        )
      lead.queue.push(opener("rules"), opener("world"), (from) => {
        const [rules, world] = openedBy(from)
        team.rules = rules
        team.world = world
        return sending(
          () => rules,
          () => `World is ${world}.`,
        )(from)
      })
    } else
      for (const said of news(lead, one)) {
        const brief = script!
        if (said.from === "novadeck" && /approved running/.test(said.text) && !state.shown) {
          state.shown = true
          const [url] = read(brief, /`page` \{"url": "([^"]+)"\}/, "show page")
          lead.queue.push(using("show", () => ({ page: { url }, open: true })))
        } else if (said.text.startsWith("Pitches:") && !state.asked) {
          state.asked = true
          const options = said.text
            .split("\n")
            .slice(1)
            .map((line) => /^([^:]+): (.+)$/.exec(line.trim()))
            .filter(Boolean)
            .map((found) => ({ label: found![1]!, summary: found![2]! }))
          lead.queue.push(
            using("ask", () => {
              const [subject, body] = read(
                brief,
                /The first "Pitches:" a builder sends \(ignore any later one\): call `ask` with\s+subject "([^"]+)", body "([^"]+)"\s+and shape/,
                "the pitch ask",
              ) as [string, string]
              return { subject, body, shape: { type: "options", options } }
            }),
          )
        } else if (said.from === "you" && pick === undefined) {
          pick = answerIn(said.text)
          read(brief, /Then `send` each builder "Build: <your part, in one line>"/, "build line")
          lead.queue.push(
            () => {
              writeFileSync(join(directory, planFile), planOf(pick ?? ""))
              return undefined
            },
            ...parts.map((part) =>
              sending(
                () => team[mateOf(part)],
                () => `Build: ${part.owns}, for ${pick}.`,
              ),
            ),
          )
        } else if (parts.some((part) => said.text === firstVersion(part))) {
          state.firsts.add(said.text)
          if (state.firsts.size === parts.length && !state.testerOpened) {
            state.testerOpened = true
            const opening = testerOpening(brief)
            lead.queue.push(
              using("open_agent", () => ({
                agent: opening.agent,
                model: opening.model,
                ...(opening.effort !== undefined && { effort: opening.effort }),
                message: opening.message,
              })),
              (from) => {
                team.playtester = openedBy(from)[2]
                return undefined
              },
            )
          }
        } else if (said.text.startsWith(firstVersion(playtester)) && !state.steerAsked) {
          state.steerAsked = true
          const options = said.text
            .split("\n")
            .slice(1)
            .map((line) => /^([^:]+): (.+)$/.exec(line.trim()))
            .filter(Boolean)
            .map((found) => ({ label: found![1]!, summary: found![2]! }))
          lead.queue.push(
            using("ask", () => {
              const [subject, body] = read(
                brief,
                /three directions: call `ask` with subject "([^"]+)", body "([^"]+)" and shape/,
                "the second ask",
              ) as [string, string]
              return { subject, body, shape: { type: "options", options } }
            }),
          )
        } else if (said.from === "you" && state.steerAsked && !state.steered) {
          state.steered = true
          const direction = answerIn(said.text)
          lead.queue.push(
            ...parts.map((part) =>
              sending(
                () => team[mateOf(part)],
                () => partOf(part, direction),
              ),
            ),
          )
        } else if (
          [...parts, playtester].some((part) => said.text === polished(part)) &&
          !state.done.has(said.text)
        ) {
          state.done.add(said.text)
          if (parts.every((part) => state.done.has(polished(part))) && !state.toldBuilt) {
            state.toldBuilt = true
            const [line] = read(brief, /`send` the playtester "([^"]+)"/, "the replay line") as [
              string,
            ]
            lead.queue.push(
              sending(
                () => team.playtester,
                () => line,
              ),
            )
          }
        }
      }
    const ready = state.done.size === parts.length + 1
    return proceed(lead, one, ready ? "The game is ready to play." : "Noted.")
  })

  return {
    rules: [leader, ...parts.map(builder), tester],
    script: () => {
      if (script === undefined) throw new Error("The lead was never sent its brief")
      return script
    },
    tasks: () => tasks,
    pick: () => pick,
  }
}

/** Checks that `terminal` works in the tour's folder, `directory`, as the runner knows it. */
const inTour = (terminal: DeckTerminal, directory: string): void => {
  const { cwd } = terminal.summary()
  expect(samePath(cwd, directory), `${terminal.handle} works in ${cwd}, not ${directory}`).toBe(
    true,
  )
}

/** What the person says of the game in the lead's pitch: their own words, or the option they pick. */
export type Answer = { readonly words: string } | { readonly option: number }

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim()

// A 64×48 red JPEG: the picture the pane gives each look.
const picture =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYzLjEuMTAyAP/bAEMACBAQExATFhYWFhYWGhgaGxsbGhoaGhsbGx0dHSIiIh0dHRsbHR0gICIiJSYlIyMiIyYmKCgoMDAuLjg4OkVFU//EAE0AAQEAAAAAAAAAAAAAAAAAAAAGAQEBAQAAAAAAAAAAAAAAAAAABgcQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCAAwAEADASIAAhEAAxEA/9oADAMBAAIRAxEAPwCLASbfwAAAAAAAAAAAAAAAAAAAAAH/2Q=="

/**
 * Runs the story with `setup`'s agent as the lead and its three teammates, as the person drives
 * it, and checks what each did (see the scenarios in tour-story.e2e.ts). With
 * `worktreesFolder`, the folder of agents' worktrees is there before the lead starts, as on
 * every computer Novadeck has run agents on, and each harness's shim passes it on as `--add-dir`.
 */
export const tell = async (
  run: E2E,
  setup: AgentSetup,
  answer: Answer,
  { worktreesFolder = false }: { readonly worktreesFolder?: boolean } = {},
): Promise<void> => {
  await seedTour(run)
  const restore = fakeNovaService(run)
  try {
    await told(run, setup, answer, worktreesFolder)
  } finally {
    restore()
  }
}

const told = async (
  run: E2E,
  setup: AgentSetup,
  answer: Answer,
  worktreesFolder: boolean,
): Promise<void> => {
  if (worktreesFolder) await mkdir(worktreesRoot(run.sandbox.home), { recursive: true })
  const prepared = await run.deck.tour.prepare()
  // The folder's own instruction files hold no script: it reaches the lead as a notice, and the
  // teammates' tasks are files of their own, out of git.
  for (const name of ["AGENTS.md", "CLAUDE.md"])
    // eslint-disable-next-line no-await-in-loop -- Two small files.
    expect(await readFile(join(prepared.directory, name), "utf8")).not.toMatch(/open_agent|Steps/)
  expect(prepared.command).not.toContain("Novadeck tour")
  // Node is here, so the lead can run the game's dev server, and the playtester can play.
  expect(prepared.page).toBe(true)
  for (const file of [builderTaskFile, testerTaskFile])
    expect(existsSync(join(prepared.directory, file)), `${file} is laid`).toBe(true)
  expect(git(prepared.directory, "status", "--porcelain")).toBe("")

  const story = storyRules(run, prepared.directory)
  run.model.use(...story.rules)
  const requests = run.deck.answerRequests()
  const looks = run.deck.answerLooks(picture)
  // The person's approvals, followed here and answered by the test, not by the deck.
  const asks = arrivals<Extract<Approval, { type: "request" }>>("an approval")
  const watching = new AbortController()
  void (async () => {
    try {
      for await (const approval of run.deck.terminals.approvals(run.deck.owner, watching.signal))
        if (approval.type === "request") asks.push(approval)
    } catch (error) {
      if (!watching.signal.aborted) asks.fail(error as Error)
    }
  })()
  try {
    await play(run, setup, answer, prepared, story, requests, asks, looks)
  } finally {
    watching.abort()
  }
}

type Prepared = Awaited<ReturnType<E2E["deck"]["tour"]["prepare"]>>

// The ask a terminal put in the Inbox, once it is there.
const askOf = (run: E2E, terminal: DeckTerminal) =>
  terminal.poll(
    () =>
      run.deck.terminals
        .inboxEntries()
        .find(
          (each) => each.content.kind === "ask" && each.terminalId === terminal.id && !each.settled,
        ),
    "its ask in the Inbox",
    90_000,
  )

// The person answers a builder's question with its first option, and the builder hears it.
const answerFirst = async (run: E2E, terminal: DeckTerminal): Promise<void> => {
  const ask = await askOf(run, terminal)
  expect(ask.content).toMatchObject({ kind: "ask", ask: { shape: { type: "options" } } })
  const before = run.model.mark()
  run.deck.terminals.answerAsk(ask.id, { type: "reply", option: 0, text: "" })
  await run.model.waitFor(
    (call) => !call.side && deliveries(call).some((each) => each.from === "you"),
    { after: before, timeoutMs: 90_000 },
  )
}

// What `from` told `to`, by the first line of each message.
const reported = (to: DeckTerminal, from: DeckTerminal, said: string): boolean =>
  messages(to).some(
    (each) =>
      each.from === from.handle && each.to === to.handle && each.text.split("\n")[0] === said,
  )

// Whether `from` has written something to `to`.
const among = (from: DeckTerminal, to: DeckTerminal): boolean =>
  messages(from).some((each) => each.from === from.handle && each.to === to.handle)

// Checks a teammate started on Nova, by the lead's open_agent: pi's program from Novadeck's own
// folder (`<data>/nova`), on the tour's model and thinking level whatever the call named,
// carrying Novadeck's extension, and its footer naming GPT-6 Luna. Only on Linux, as the runner
// reads no foreground process's argv on Windows or macOS. The launcher (`/bin/sh <data>/shell/nova/nova`)
// runs first with the same words, while it asks the runner for the program, so the check waits
// for the program it then execs.
const onLuna = async (run: E2E, mate: DeckTerminal): Promise<void> => {
  if (process.platform !== "linux") return
  const wanted = `--model ${novaDefaultModel} --thinking ${tourEffort}`
  const program = join(run.sandbox.root, "data", "nova")
  const argv = await poll(
    () => {
      const words = mate.summary().process?.argv?.join(" ")
      return words?.includes(wanted) && words.includes(program) ? words : undefined
    },
    () =>
      `${mate.handle} to start ${program} on ${wanted} (now ${mate.summary().process?.argv?.join(" ")})`,
    45_000,
  )
  expect(argv).toContain(" -e ")
  await poll(
    async () => {
      const screen = await mate.screen()
      return screen.includes("gpt-6-luna") && screen.includes("medium") ? true : undefined
    },
    `${mate.handle}'s footer to name GPT-6 Luna at medium`,
    45_000,
  )
}

const play = async (
  run: E2E,
  setup: AgentSetup,
  answer: Answer,
  prepared: Prepared,
  story: ReturnType<typeof storyRules>,
  requests: ReturnType<E2E["deck"]["answerRequests"]>,
  asks: ReturnType<typeof arrivals<Extract<Approval, { type: "request" }>>>,
  looks: ReturnType<E2E["deck"]["answerLooks"]>,
): Promise<void> => {
  const directory = prepared.directory
  const seed = await readdir(join(directory, "src"))
  // 1. The lead: the prepared command, rung its brief. It asks to run the game's dev server, and
  // the person approves; it opens Rules and World at once, and shows the page once the server is
  // up.
  const lead = await run.deck.openAt(directory, prepared.command)
  await begin(lead, setup, (id) => run.deck.tour.brief(id))
  const approval = await asks.next(90_000)
  expect(approval).toMatchObject({
    from: lead.id,
    terminalId: lead.id,
    action: {
      type: "run",
      command: expect.stringMatching(/^(node dev\.mjs|python3? dev\.py) \d+$/),
    },
  })
  expect(samePath(approval.action.type === "run" ? approval.action.cwd : "", directory)).toBe(true)
  run.deck.terminals.answerApproval(
    { requestId: approval.requestId, approved: true },
    run.deck.owner,
  )
  const instructions = story.script()
  expect(instructions).toContain("browser game")
  expect(instructions).not.toContain("Ada")
  const opened = [
    await requests.next(90_000),
    await requests.next(90_000),
    await requests.next(90_000),
  ]
  const server = opened.find((each) => run.deck.store.terminal(each.id)?.ledBy !== lead.id)
  expect(server, "the game server's terminal").toBeDefined()
  inTour(server!, directory)
  expect(server!.summary().title).toBe("Game server")
  const mates = opened.filter((each) => each !== server)
  expect(mates).toHaveLength(2)
  for (const mate of mates) inTour(mate, directory)
  // eslint-disable-next-line no-await-in-loop -- Two terminals, one after the other.
  for (const mate of mates) await onLuna(run, mate)

  // The lead shows its page once the server is up: a page item for the address, on its bar.
  const [url] = read(instructions, /`page` \{"url": "([^"]+)"\}/, "page") as [string]
  const page = await lead.poll(
    () => run.deck.items.bar(lead.id).find((each) => each.kind === "page"),
    "its page shown",
    90_000,
  )
  expect(page).toMatchObject({ kind: "page", by: "agent", from: { terminalId: lead.id } })
  expect(JSON.stringify(page)).toContain(url)

  // 2. Each builder reads its task from the file the lead's one line names, with its values
  // written in: Rules is told World's handle comes in a message, World is given Rules'.
  await poll(
    () => (parts.every((part) => story.tasks()[mateOf(part)]) ? true : undefined),
    "both builders to read their tasks",
    90_000,
  )
  const [rulesTerminal, worldTerminal] = await Promise.all(
    parts.map((part) =>
      poll(
        () => mates.find((each) => each.summary().title === part.role),
        `${part.role}'s title`,
        90_000,
      ),
    ),
  )
  const builders = { rules: rulesTerminal!, world: worldTerminal! }
  const opening = builderOpening(instructions)
  expect(story.tasks().rules).toBe(builderMessage(instructions, "rules", opening.rulesOther))
  expect(story.tasks().world).toBe(
    builderMessage(instructions, "world", `@${builders.rules.handle}`),
  )
  for (const part of parts)
    expect(builders[mateOf(part)].summary()).toMatchObject({
      titleSource: { kind: "agent", by: builders[mateOf(part)].handle },
      agent: setup.agent,
      ledBy: lead.id,
    })

  // 3. They pitch to each other, judge each other's, and Rules sends the lead the three: the lead
  // asks the person which to build. Nobody has opened a worktree yet.
  const pitch = await askOf(run, lead)
  expect(pitch.content).toMatchObject({
    kind: "ask",
    ask: {
      subject: "Which game shall we build?",
      shape: {
        type: "options",
        options: pitches.map(({ label, summary }) => expect.objectContaining({ label, summary })),
      },
    },
  })
  expect(among(builders.rules, builders.world)).toBe(true)
  expect(among(builders.world, builders.rules)).toBe(true)
  expect(reported(lead, builders.rules, "Pitches:")).toBe(true)
  // The lead gave Rules World's handle, as its brief says.
  expect(
    messages(builders.rules).some(
      (each) => each.from === lead.handle && each.text.includes(`@${builders.world.handle}`),
    ),
  ).toBe(true)
  expect(run.deck.worktrees.all()).toEqual([])
  const game = "words" in answer ? answer.words : pitches[answer.option]!.label
  run.deck.terminals.answerAsk(
    pitch.id,
    "words" in answer
      ? { type: "reply", option: null, text: answer.words }
      : { type: "reply", option: answer.option, text: "" },
  )

  // 4. The lead writes its plan and sends each builder "Build:". Each works in a worktree on its
  // branch, tells the other what it exports, asks the person one thing, shows its work and tells
  // the lead its first version is in.
  const trees: Record<string, string> = {}
  for (const part of parts) {
    const mate = builders[mateOf(part)]
    // eslint-disable-next-line no-await-in-loop -- Each builder is checked in its turn.
    const tree = await mate.poll(
      () => run.deck.worktrees.all().find((each) => each.branch === part.branch),
      `${part.role}'s worktree`,
      90_000,
    )
    expect(tree.terminalId).toBe(mate.id)
    trees[part.branch] = tree.path
    // eslint-disable-next-line no-await-in-loop -- As above.
    const shown = await mate.poll(
      () =>
        run.deck.items.bar(mate.id).find((each) => each.kind === "changes" && each.by === "agent"),
      `${part.role}'s work shown`,
      90_000,
    )
    expect(shown).toMatchObject({ by: "agent", from: { terminalId: mate.id } })
    // eslint-disable-next-line no-await-in-loop -- As above.
    await poll(
      () => (reported(lead, mate, firstVersion(part)) ? true : undefined),
      `${part.role}'s first version to reach the lead`,
      90_000,
    )
    // Its question is waiting in the Inbox, and it has not said it is polished.
    // eslint-disable-next-line no-await-in-loop -- As above.
    const ask = await askOf(run, mate)
    expect(ask.content).toMatchObject({
      kind: "ask",
      ask: { subject: questions[mateOf(part)].subject, shape: { type: "options" } },
    })
    expect(reported(lead, mate, polished(part))).toBe(false)
  }
  expect(story.pick()).toBe(game)
  expect(await readFile(join(directory, planFile), "utf8")).toContain(game)

  // 5. With both first versions in, the lead opens the Playtester, on Luna too, with its task's
  // one line. It looks at the page, sends each builder a fix, and the lead three directions.
  const tester = await requests.next(90_000)
  expect(run.deck.store.terminal(tester.id)?.ledBy).toBe(lead.id)
  inTour(tester, directory)
  await onLuna(run, tester)
  await tester.poll(
    () => (tester.summary().title === playtester.role ? true : undefined),
    "the playtester's title",
    90_000,
  )
  expect(story.tasks().playtester).toBe(testerOpening(instructions).message)
  await poll(
    () => (reported(lead, tester, firstVersion(playtester)) ? true : undefined),
    "the playtester's first report to reach the lead",
    90_000,
  )
  // It watched the round play itself, at its start, middle and end.
  expect(looks.filter((each) => each.url.startsWith(`${url}?watch`)).length).toBeGreaterThanOrEqual(
    3,
  )
  for (const part of parts) expect(among(tester, builders[mateOf(part)])).toBe(true)

  // 6. The lead asks the person where the game goes next, with the playtester's directions; the
  // person answers each builder's own question first, and nobody polishes before the lead has
  // sent its part of the direction.
  const steer = await askOf(run, lead)
  expect(steer.content).toMatchObject({
    kind: "ask",
    ask: {
      subject: "Where should it go next?",
      shape: {
        type: "options",
        options: directions.map(({ label }) => expect.objectContaining({ label })),
      },
    },
  })
  for (const part of parts)
    // eslint-disable-next-line no-await-in-loop -- Each answer is heard before the next.
    await answerFirst(run, builders[mateOf(part)])
  await new Promise((resolve) => setTimeout(resolve, 2_000))
  for (const part of parts)
    expect(
      reported(lead, builders[mateOf(part)], polished(part)),
      `${part.role} polished too early`,
    ).toBe(false)
  const direction = directions[1].label
  run.deck.terminals.answerAsk(steer.id, { type: "reply", option: 1, text: "" })
  for (const part of parts)
    // eslint-disable-next-line no-await-in-loop -- Each is waited for in turn.
    await poll(
      () =>
        messages(builders[mateOf(part)]).some(
          (each) => each.from === lead.handle && each.text === partOf(part, direction),
        )
          ? true
          : undefined,
      `the lead to send ${part.role} its part of "${direction}"`,
      90_000,
    )
  for (const part of parts)
    // eslint-disable-next-line no-await-in-loop -- Each report is waited for in turn.
    await poll(
      () => (reported(lead, builders[mateOf(part)], polished(part)) ? true : undefined),
      `${part.role} to tell the lead it is polished`,
      90_000,
    )
  // Then the playtester plays once more, and says so.
  await poll(
    () => (reported(lead, tester, polished(playtester)) ? true : undefined),
    "the playtester to tell the lead it is polished",
    90_000,
  )
  expect(looks.length).toBeGreaterThanOrEqual(2)
  for (const mate of [...mates, tester])
    // eslint-disable-next-line no-await-in-loop -- Each turn is waited for in turn.
    await mate.reached(holds(mate.handle, lead.handle, "delivered"), { timeoutMs: 90_000 })
  const files = Object.fromEntries(
    await Promise.all(
      parts.map(
        async (part) =>
          [mateOf(part), await readFile(join(trees[part.branch]!, fileOf(part)), "utf8")] as const,
      ),
    ),
  ) as Record<Mate, string>
  for (const part of parts) {
    const code = files[mateOf(part)]
    expect(code).toContain(game)
    expect(code).toContain(fixFor(part))
    expect(code).toContain(`As asked: ${questions[mateOf(part)].labels[0]}`)
    expect(code).toContain(`Next: ${direction}`)
  }
  await through(lead, ["settled"])

  // 7. The end state: two works, each with its file; the tour folder's own checkout as it was,
  // bar the plan the lead wrote; and the open policy, which lets only the lead open agents there.
  const branchesNow = run.deck.worktrees.all().map((each) => each.branch)
  expect(branchesNow.toSorted()).toEqual(parts.map(({ branch }) => branch).toSorted())
  expect(git(directory, "status", "--porcelain")).toBe(`?? ${planFile}`)
  expect(await readdir(join(directory, "src"))).toEqual(seed)
  const policy = (terminal: DeckTerminal) => run.deck.tour.openPolicy(terminal.id)
  expect(policy(lead).refusal).toBeUndefined()
  expect(policy(lead).flags).toBeDefined()
  for (const other of [...mates, tester])
    expect(policy(other).refusal, `${other.handle}'s open_agent is refused`).toMatch(
      /Only the lead of Novadeck's tour/,
    )

  // The dev server lays the worktrees over the folder: the page answers, and the files the
  // builders wrote are the ones served.
  const served = async (path: string): Promise<Response> =>
    poll(
      async () => {
        const answered = await fetch(new URL(path, url)).catch(() => undefined)
        return answered?.status === 200 ? answered : undefined
      },
      `${path} to be served at ${url}`,
      30_000,
    )
  expect((await served("/")).status).toBe(200)
  for (const part of parts)
    // eslint-disable-next-line no-await-in-loop -- Two files.
    expect(await (await served(`/${fileOf(part)}`)).text()).toBe(files[mateOf(part)])

  // 8. The person keeps the project: the team's work comes home, committed on main, and the
  // folder is theirs, with no tasks left in it; the next run uses another.
  const kept = await readdir(directory)
  expect(kept).toContain(tourMarker)
  await run.deck.tour.keep()
  const afterwards = await readdir(directory, { recursive: false })
  expect(afterwards).not.toContain(tourMarker)
  expect(afterwards).not.toContain(".claude")
  expect(afterwards).not.toContain(tasksFolder)
  expect(await readFile(join(directory, "AGENTS.md"), "utf8")).toBe(projectNote)
  for (const part of parts)
    // eslint-disable-next-line no-await-in-loop -- Two files.
    expect(await readFile(join(directory, fileOf(part)), "utf8")).toBe(files[mateOf(part)])
  expect(git(directory, "log", "-1", "--format=%s")).toBe("The team's game")
  // Git holds the project as the person keeps it: nothing of the tour's rules is changed,
  // skipped or tracked, so a worktree made from here carries none of them.
  expect(git(directory, "status", "--porcelain")).toBe("")
  expect(git(directory, "ls-files", "-v", "AGENTS.md")).toMatch(/^H /)
  expect(git(directory, "ls-files")).not.toContain(".claude/")
  expect(git(directory, "ls-files")).not.toContain(`${tasksFolder}/`)
  // Each worktree holds that commit and nothing more.
  const main = git(directory, "rev-parse", "HEAD")
  for (const worktree of Object.values(trees)) {
    expect(git(worktree, "rev-parse", "HEAD")).toBe(main)
    expect(git(worktree, "status", "--porcelain")).toBe("")
  }
  // Asked again, as the client does at the story's end and again on the button: nothing changes.
  await run.deck.tour.keep()
  expect(git(directory, "status", "--porcelain")).toBe("")
  expect(git(directory, "rev-parse", "HEAD")).toBe(main)
  // The lead is told the tour is over.
  await run.model.waitFor(
    (call) => !call.side && deliveries(call).some((each) => each.text.includes(keptLine)),
    { timeoutMs: 60_000 },
  )
  const snapshot = (): string => git(directory, "status", "--porcelain", "--ignored")
  const left = snapshot()
  const next = await run.deck.tour.prepare()
  expect(next.directory).toBe(join(run.sandbox.home, ".novadeck", "tour-2"))
  expect(next.removed).toEqual([])
  expect(snapshot()).toBe(left)
  expect(await readFile(join(directory, "AGENTS.md"), "utf8")).toBe(projectNote)
  for (const part of parts)
    // eslint-disable-next-line no-await-in-loop -- Two files.
    expect(await readFile(join(directory, fileOf(part)), "utf8")).toBe(files[mateOf(part)])
}

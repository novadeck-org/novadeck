import { createTelemetryStore, dropTerminal, setUsage } from "@novadeck/core/agents/telemetry"
import type { ChatImage } from "@novadeck/core/conversation"
import type { AgentName } from "@novadeck/core/harnesses"
import type { BackendAction, BackendSink, TerminalKey } from "@novadeck/core/port"
import { isAgentProgram } from "@novadeck/core/terminals/process"
import { terminalKeyId } from "@novadeck/core/terminals/registry"
import type {
  AgentStatus,
  AgentTurnEnd,
  AgentWaiting,
  TerminalMetadata,
} from "@novadeck/core/types"

import { chatAgent } from "../samples"
import type { DemoAgentVerbs, DemoShell, DemoWaiting } from "./link"
import { demoOutputPath } from "./shell-output"

// How long a demo agent's turn works before it finishes.
export const demoTurnMs = 1500

// How far apart the calls of an agent that `work`s with `tools` come.
const toolGapMs = 700

// The longest delay setTimeout takes as asked, in milliseconds: past it, it fires at once.
const longestTimerMs = 2 ** 31 - 1

// What a demo agent's turn does that its conversation shows: it began, with the prompt
// that started it where one did, ran a tool halfway through, and ended with a reply or
// said nothing; or the agent went back to rest, with no turn behind it.
export type TurnEvent =
  | {
      readonly type: "begin"
      readonly key: TerminalKey
      readonly prompt?: string
      // The prompt was a fixed line an Inbox button sent, not the person's words.
      readonly automatic?: true
      // When the person submitted the prompt, for one that waited behind a turn.
      readonly submittedAt?: number
      // The images the prompt carried, as its record lists them.
      readonly images?: readonly ChatImage[]
    }
  | { readonly type: "tool"; readonly key: TerminalKey }
  // Words it wrote mid-turn, going on working after them.
  | { readonly type: "say"; readonly key: TerminalKey; readonly text: string }
  | {
      readonly type: "end"
      readonly key: TerminalKey
      readonly outcome: AgentTurnEnd["outcome"]
      readonly reply?: string
      // The report the agent made through its MCP `done` as the turn ended.
      readonly done?: { readonly subject: string; readonly body: string }
    }
  | { readonly type: "rest"; readonly key: TerminalKey }

type Timers = ReturnType<typeof setTimeout>[]

// What a turn ends with, by how it ends, as an agent's harness reports its last reply.
const replies: Record<AgentTurnEnd["outcome"], string | undefined> = {
  completed: "Done. The checkout total now rounds per line, and the tests pass.",
  failed: "I could not finish: the test suite fails to compile.",
  interrupted: "Stopped before the second file.",
  unknown: undefined,
}

// The subagents `work` has an agent run.
const subagents = [
  { id: "sub-1", type: "Explore" },
  { id: "sub-2", type: "code-reviewer" },
  { id: "sub-3", type: null },
]

// What a demo agent's ended turn waits on, as the status reports it at `now`.
const waitingOf = (waits: DemoWaiting, now: number): AgentWaiting =>
  "job" in waits
    ? {
        jobs: [{ id: "demo-job", ...waits.job, since: now - waits.minutes * 60_000, until: null }],
        wake: null,
      }
    : { jobs: [], wake: { at: now + waits.inMinutes * 60_000, reason: waits.wake.reason } }

// The background shells an agent reports at `now`, started their minutes ago, running unless
// they ended. Their output is where `demoShellOutput` finds it.
// An empty list is a status that lists none, which the shells item's pane says in words.
const shellsOf = (list: readonly DemoShell[] | undefined, now: number) =>
  list
    ? {
        shells: list.map(({ command, minutes, ended, output }, index) => ({
          id: `demo-shell-${index + 1}`,
          command,
          since: now - minutes * 60_000,
          exit: ended ? { at: now - (ended.ago ?? 1) * 60_000, code: ended.code } : null,
          output: demoOutputPath(output ?? "ready"),
        })),
      }
    : {}

// What its ended turn left running, which the next status keeps.
const left = (agent: AgentStatus | undefined) => ({
  ...(agent?.background ? { background: agent.background } : {}),
  ...(agent?.shells ? { shells: agent.shells } : {}),
})

const contextOf = ({ projectId, workspaceSessionId }: TerminalKey): string =>
  `${projectId}/${workspaceSessionId}`

const statusOf = (terminal: TerminalMetadata | undefined): AgentStatus | undefined =>
  terminal?.state === "running" ? terminal.agent : undefined

// The demo agents' turns, and the one owner of each demo agent: every status they report
// goes through here, so what the chat, the screen and the app's marks show follow from it,
// as they do from a real agent. A prompt to one of them idle at its prompt works for a
// moment, then finishes with the reply it shows, as its hooks would report it, anything it
// left running still running, and a task reporting itself done (a question gets only its
// reply). `prompt` starts a turn and `interrupt` ends one early, as Escape does; `resume`
// takes an agent past what it asked; the verbs `work`, `ask`, `finish`, `rest` and `usage`
// put an agent in a state of the seeds' and the debug panel's choosing (see
// `DemoAgentVerbs`), each cancelling what an earlier one or a turn still had pending;
// `watch` hears every turn's events; and `start` takes the sink the statuses go to.
export const demoTurns = (requestedMs = demoTurnMs) => {
  // As long as asked, up to what a timer can wait, as an address may ask for more.
  const turnMs = Math.min(requestedMs, longestTimerMs)
  let sink: BackendSink | undefined
  const watchers = new Set<(event: TurnEvent) => void>()
  // Hears every status an agent reports, which `watch`'s events don't carry whole: whether
  // it works, waits on the person or rests.
  const statusWatchers = new Set<(key: TerminalKey, agent: AgentStatus) => void>()
  // What the demo agents say of their tokens and quotas, which the seeds fill and `usage`
  // sets.
  const telemetry = createTelemetryStore()
  // The timers of each turn in flight, by terminal.
  const active = new Map<string, Timers>()
  // How many times each terminal's agent was taken some other way: a verb, a prompt, a Stop
  // or a release. What waits to act on it, an answer on its way, checks it hasn't moved.
  const epochs = new Map<string, number>()
  // The terminals whose agent's `done` still stands: looking never ends it, only the agent
  // being taken some other way, as the person's prompt does.
  const reported = new Set<string>()
  const bump = (id: string): void => {
    epochs.set(id, (epochs.get(id) ?? 0) + 1)
    reported.delete(id)
  }
  const emit = (event: TurnEvent): void => watchers.forEach((watcher) => watcher(event))
  const cancel = (id: string): void => {
    active.get(id)?.forEach(clearTimeout)
    active.delete(id)
  }
  // Reports the agent's status; `program` first makes the terminal's process one.
  const status = (key: TerminalKey, agent: AgentStatus, program?: string): void => {
    const { projectId, workspaceSessionId, terminalId } = key
    const target = { projectId, workspaceSessionId }
    statusWatchers.forEach((watcher) => watcher(key, agent))
    const actions: BackendAction[] = [
      ...(program
        ? [
            {
              type: "terminal/process" as const,
              target,
              terminalId,
              process: program,
            },
          ]
        : []),
      {
        type: "terminal/status",
        target,
        terminalId,
        status: {
          state: "running",
          agent: reported.has(terminalKeyId(key)) ? { ...agent, reported: true } : agent,
        },
      },
    ]
    sink?.dispatch(actions)
  }
  // Works for a moment, running a tool halfway where it `tools`, then ends with the reply.
  // Where the turn finished a task, the agent reports it through `done`.
  const run = (
    key: TerminalKey,
    agent: AgentStatus,
    reply: string,
    tools: boolean,
    done?: { readonly subject: string; readonly body: string },
  ): void => {
    const id = terminalKeyId(key)
    // An agent in plan mode stays in it through the turn, as Claude Code does.
    const mode = agent.planning ? { planning: true as const } : {}
    const timers: Timers = [
      ...(tools ? [setTimeout(() => emit({ type: "tool", key }), turnMs / 2)] : []),
      setTimeout(() => {
        active.delete(id)
        if (done) reported.add(id)
        status(key, {
          working: false,
          ...mode,
          ...left(agent),
          lastTurn: { outcome: "completed", reply, at: Date.now() },
        })
        emit({ type: "end", key, outcome: "completed", reply, ...(done ? { done } : {}) })
      }, turnMs),
    ]
    active.set(id, timers)
    // After the engine's own update: a status is a workspace commit of its own.
    queueMicrotask(() => {
      if (active.get(id) === timers) status(key, { working: true, ...mode })
    })
  }
  // Starts the turn of an agent idle at its prompt; whether it started. Nothing for any
  // other terminal.
  const prompt = (
    text: string,
    terminal: TerminalMetadata,
    key: TerminalKey,
    options: {
      readonly automatic?: boolean
      readonly submittedAt?: number
      readonly images?: readonly ChatImage[]
    } = {},
  ): boolean => {
    const id = terminalKeyId(key)
    const agent = terminal.state === "running" ? (terminal.agent ?? { working: false }) : undefined
    if (!chatAgent(terminal) || !agent || agent.working || agent.attention || active.has(id))
      return false
    bump(id)
    const line = text.trim()
    const reply = `Done: ${line}. Nothing else changed.`
    emit({
      type: "begin",
      key,
      prompt: line,
      ...(options.automatic && { automatic: true as const }),
      ...(options.submittedAt !== undefined && { submittedAt: options.submittedAt }),
      ...(options.images && { images: options.images }),
    })
    // An agent Novadeck hears nothing from reports no status, so a turn can't show: its
    // screen takes the person's line and the reply, which moves it past what it showed.
    if (terminal.state === "running" && !terminal.agent) {
      emit({ type: "end", key, outcome: "completed", reply })
      return true
    }
    // The demo's convention: a prompt ending in `?` is a question, answered in the reply with
    // no `done` call; any other prompt is a task, reported finished through `done`.
    const asked = line.endsWith("?")
    run(key, agent, reply, true, asked ? undefined : { subject: line.split("\n")[0]!, body: reply })
    return true
  }
  // Takes an agent past what it asked, once the person answered: it waits no more, and
  // goes on to say `reply`, or, with the person's words as a `prompt`, to a turn on them,
  // or, where it `waits`, stops at its prompt for the person's next words. One whose plan
  // the person declined stays `planning`.
  const resume = (
    key: TerminalKey,
    terminal: TerminalMetadata,
    next: ({ readonly reply: string } | { readonly prompt: string } | { readonly waits: true }) & {
      readonly planning?: true
    },
  ): void => {
    if (terminal.state !== "running" || active.has(terminalKeyId(key))) return
    const agent = terminal.agent ?? { working: false }
    bump(terminalKeyId(key))
    const resting: AgentStatus = {
      working: false,
      ...(next.planning ? { planning: true as const } : {}),
      ...left(agent),
    }
    status(key, resting)
    if ("waits" in next) return
    if ("prompt" in next) prompt(next.prompt, { ...terminal, agent: resting }, key)
    else run(key, resting, next.reply, false)
  }

  // The verbs for a terminal that runs no agent to become `harness`.
  const verbsAs = (harness: AgentName): DemoAgentVerbs => {
    // What every verb starts with: it cancels what the terminal had pending, and says whether
    // the terminal's process must become an agent, and whether a turn begins.
    const take = (key: TerminalKey, terminal: TerminalMetadata | undefined) => {
      cancel(terminalKeyId(key))
      bump(terminalKeyId(key))
      const agent = statusOf(terminal)
      const program = terminal && isAgentProgram(terminal.process) ? undefined : harness
      return { agent, program, began: !agent?.working || program !== undefined }
    }
    return {
      work: (key, terminal, how) => {
        const { program, began } = take(key, terminal)
        if (began) emit({ type: "begin", key })
        status(
          key,
          {
            working: true,
            ...(how?.planning ? { planning: true as const } : {}),
            ...(how?.subagents ? { subagents } : {}),
            ...shellsOf(how?.shells, Date.now()),
          },
          program,
        )
        // Its calls come one after another, as an agent's do, until another verb takes it.
        const tools = how?.tools ?? 0
        const says = how?.says
        const timers: Timers = [
          ...Array.from({ length: tools }, (_, index) =>
            setTimeout(() => emit({ type: "tool", key }), (index + 1) * toolGapMs),
          ),
          // Its words, which the status carries, the rest as it was.
          ...(says === undefined
            ? []
            : [
                setTimeout(() => {
                  status(key, {
                    working: true,
                    ...(how?.planning ? { planning: true as const } : {}),
                    ...(how?.subagents ? { subagents } : {}),
                    ...shellsOf(how?.shells, Date.now()),
                    wordsAt: Date.now(),
                  })
                  if (how?.words) emit({ type: "say", key, text: how.words })
                }, says),
              ]),
        ]
        if (timers.length > 0) active.set(terminalKeyId(key), timers)
      },
      ask: (key, terminal, kind, count) => {
        const { agent, program, began } = take(key, terminal)
        if (began) emit({ type: "begin", key })
        status(
          key,
          {
            working: true,
            ...(kind === "plan" ? { planning: true as const } : {}),
            attention: { kind, count },
            // What it runs beside the request keeps running.
            ...(agent?.working && agent.subagents ? { subagents: agent.subagents } : {}),
          },
          program,
        )
      },
      finish: (key, terminal, outcome, options) => {
        const { program, began } = take(key, terminal)
        const id = terminalKeyId(key)
        const after = Math.min(options?.after ?? turnMs, longestTimerMs)
        const { background, error, waiting: waits, done, limit, shells } = options ?? {}
        // A turn that ends in the harness's or the API's error has said nothing of its own.
        const reply = error ? undefined : (options?.reply ?? replies[outcome])
        if (began) emit({ type: "begin", key })
        status(key, { working: true }, program)
        active.set(id, [
          setTimeout(() => {
            const lastTurn: AgentTurnEnd = {
              outcome,
              ...(reply ? { reply } : {}),
              ...(error ? { error } : {}),
              ...(limit ? { limit } : {}),
              at: Date.now(),
            }
            if (done) reported.add(id)
            // Its subagents keep it working until they finish, as the runner reports it.
            const waiting = background !== undefined && background.agents > 0
            status(key, {
              working: waiting,
              ...(background ? { background } : {}),
              ...(waits ? { waiting: waitingOf(waits, lastTurn.at) } : {}),
              ...shellsOf(shells, lastTurn.at),
              lastTurn,
            })
            emit({
              type: "end",
              key,
              outcome,
              ...(reply ? { reply } : {}),
              ...(done ? { done } : {}),
            })
            if (!waiting) {
              active.delete(id)
              return
            }
            active.set(id, [
              setTimeout(() => {
                active.delete(id)
                status(key, { working: false, lastTurn })
              }, after),
            ])
          }, after),
        ])
      },
      rest: (key, terminal, keeps) => {
        const { program } = take(key, terminal)
        if (keeps?.reported) reported.add(terminalKeyId(key))
        status(key, { working: false }, program)
        emit({ type: "rest", key })
      },
      usage: (key, terminal, usage) => {
        const agent = statusOf(terminal)
        // An agent Novadeck hears nothing from has no status to set it in.
        if (terminal?.state === "running" && !terminal.agent && isAgentProgram(terminal.process))
          return
        const program = terminal && isAgentProgram(terminal.process) ? undefined : harness
        telemetry.update((held) => setUsage(held, contextOf(key), key.terminalId, usage))
        // Only a terminal that is no running agent needs a status; an agent's stays as it was.
        if (program || terminal?.state !== "running")
          status(key, agent ?? { working: false }, program)
      },
      release: (key) => {
        cancel(terminalKeyId(key))
        bump(terminalKeyId(key))
        telemetry.update((held) => dropTerminal(held, contextOf(key), key.terminalId))
      },
      as: verbsAs,
    }
  }
  const verbs = verbsAs("claude")
  return {
    ...verbs,
    // How long a turn works, which a request of the demo's own may scale.
    turnMs,
    telemetry,
    prompt,
    resume,
    // How many times the terminal's agent was taken some other way (see `epochs`).
    epoch: (key: TerminalKey): number => epochs.get(terminalKeyId(key)) ?? 0,
    // Answering one of several requests: the agent waits on one fewer, and all else about
    // it stays as it was.
    lower: (key: TerminalKey, terminal: TerminalMetadata, count: number): void => {
      const agent = statusOf(terminal)
      if (agent?.attention) status(key, { ...agent, attention: { ...agent.attention, count } })
    },
    // Whether a turn started here still runs.
    working: (key: TerminalKey): boolean => active.has(terminalKeyId(key)),
    // Ends the agent's turn as Escape does, refusing whatever it asked: the turn it runs
    // here stops, and any other it shows stops showing. Whether it had one to stop.
    interrupt: (key: TerminalKey, agent: AgentStatus): boolean => {
      const id = terminalKeyId(key)
      if (!active.has(id) && !agent.working && !agent.attention) return false
      cancel(id)
      bump(id)
      status(key, {
        working: false,
        ...left(agent),
        lastTurn: { outcome: "interrupted", at: Date.now() },
      })
      emit({ type: "end", key, outcome: "interrupted" })
      return true
    },
    watch: (watcher: (event: TurnEvent) => void): (() => void) => {
      watchers.add(watcher)
      return () => watchers.delete(watcher)
    },
    // Hears each agent status as it is reported (see `statusWatchers`).
    watchStatus: (watcher: (key: TerminalKey, agent: AgentStatus) => void): (() => void) => {
      statusWatchers.add(watcher)
      return () => statusWatchers.delete(watcher)
    },
    // The turns in flight stop with the sink they report to.
    start: (next: BackendSink): (() => void) => {
      sink = next
      return () => {
        if (sink !== next) return
        sink = undefined
        active.forEach((timers) => timers.forEach(clearTimeout))
        active.clear()
      }
    },
  }
}

export type DemoTurns = ReturnType<typeof demoTurns>

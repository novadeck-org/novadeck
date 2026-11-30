import type { Conversations } from "@novadeck/core/conversation"
import type { AgentName } from "@novadeck/core/harnesses"
import type { TerminalKey } from "@novadeck/core/port"
import type { AgentTurnEnd, AgentUsage, TerminalMetadata } from "@novadeck/core/types"

// The demo's agents have one owner, `demoTurns`: each terminal's agent status, the
// requests its conversation holds and what its screen shows all follow from it, as the
// runner's do from its agents. These are its verbs, for the debug panel and the demo's
// seeds; a prompt, an answer or a Stop from the chat or the screen drives the same agent.

export type DemoAsk = "permission" | "question" | "plan"

// What work its ended turn leaves running, counted or not (both zero).
export type DemoBackground = { readonly agents: number; readonly tasks: number }

// What its ended turn waits on, which wakes it with no word from anyone: a job it left
// running, in its own words, that has run for `minutes`, or a wake-up it set, due in
// `inMinutes`.
export type DemoWaiting =
  | {
      readonly job: { readonly description: string; readonly command: string }
      readonly minutes: number
    }
  | { readonly wake: { readonly reason: string }; readonly inMinutes: number }

// A background shell the agent left: its command, and how long ago it started. It runs on
// unless `ended` says how it ended (`code` null for a shell that was stopped, `ago` minutes
// ago, 1 where not said). Its output reads from what the demo has for the command, unless
// `output` says the harness keeps none Novadeck can read (`none`: a command run in a terminal
// of its own), that its file is there and can't be read now (`unreadable`) or that the agent
// cleared it with its session (`gone`).
export type DemoShell = {
  readonly command: string
  readonly minutes: number
  readonly ended?: { readonly code: number | null; readonly ago?: number }
  readonly output?: "none" | "unreadable" | "gone"
}

export type DemoAgentVerbs = {
  // Starts a turn that works until another verb ends it: in plan mode, with three
  // subagents running, or running `tools` calls one after another. A terminal that runs no
  // agent becomes one first (see `as`).
  readonly work: (
    key: TerminalKey,
    terminal: TerminalMetadata | undefined,
    how?: {
      readonly planning?: true
      readonly subagents?: true
      readonly shells?: readonly DemoShell[]
      readonly tools?: number
      // Writes words `says` ms in, as an agent writing out the question it asked does: its status
      // then carries `wordsAt`, which ends the hold on an ask of the terminal being viewed.
      readonly says?: number
      // What it writes then, mid-turn, where given: its chat and its screen show the words as
      // its text, and it goes on working.
      readonly words?: string
    },
  ) => void
  // Stops the agent's turn on `count` requests of `kind`, each answerable from the chat
  // and the screen; a plan in plan mode.
  readonly ask: (
    key: TerminalKey,
    terminal: TerminalMetadata | undefined,
    kind: DemoAsk,
    count: number,
  ) => void
  // Works, if not already, and ends the turn `after` ms later the way asked, with its
  // reply (the agent's own words, where given), what it leaves running, where given, and its
  // `done` report where it calls that.
  readonly finish: (
    key: TerminalKey,
    terminal: TerminalMetadata | undefined,
    outcome: AgentTurnEnd["outcome"],
    options?: {
      readonly after?: number
      readonly reply?: string
      // What the harness or the API said where the turn failed; the agent says no reply then.
      readonly error?: string
      readonly background?: DemoBackground
      readonly waiting?: DemoWaiting
      // The background shells it leaves running, which stay after the turn.
      readonly shells?: readonly DemoShell[]
      // The agent calls its MCP `done` as the turn ends: this report becomes an Update.
      readonly done?: { readonly subject: string; readonly body: string }
      // The turn failed on the agent's usage limit, which resets at `resetsAt`, of the models
      // `scope` names where not all of them, as the runner reports it on the end: a state of
      // the agent, never a stored turn.
      readonly limit?: {
        readonly minutes: number
        readonly resetsAt: number
        readonly scope?: string
      }
    },
  ) => void
  // Back at its prompt with no turn behind it: nothing works, waits or reads unread. A `done`
  // that stood before, as a sleeper's does when a resume of the same session wakes it, goes
  // on standing where `keeps` says so.
  readonly rest: (
    key: TerminalKey,
    terminal: TerminalMetadata | undefined,
    keeps?: { readonly reported: true },
  ) => void
  // Sets the agent's context and limits in the telemetry: its status stays as it was, a
  // turn or request included, and later turns keep them. A terminal that runs no agent
  // becomes one first (see `as`).
  readonly usage: (
    key: TerminalKey,
    terminal: TerminalMetadata | undefined,
    usage: AgentUsage,
  ) => void
  // Lets the terminal go, saying nothing of it: what its agent had pending is called off
  // and its usage forgotten, as before the panel sets its state some other way (an exit, a
  // shell, a fixture).
  readonly release: (key: TerminalKey) => void
  // These verbs for a terminal that runs no agent to become `harness`, as the panel chooses;
  // Claude Code unless asked. A terminal already running an agent stays that agent.
  readonly as: (harness: AgentName) => DemoAgentVerbs
}

// What a demo terminal's screen reads of its agent: its conversation, as the chat reads
// it, and how many of its items it opened with, which the screen's intro stands for; the
// screen shows those after, and answers and prompts through `conversations` as the chat
// does.
export type DemoAgentLink = {
  readonly conversations: Conversations
  readonly opening: (key: TerminalKey) => number
}

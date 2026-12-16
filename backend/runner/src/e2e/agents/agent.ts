import type { AgentName } from "@novadeck/protocol"
import type { Watch } from "@novadeck/sandbox/tripwire"

import type { DeckTerminal } from "../deck.js"
import type { Installed } from "../install.js"
import type { Sandbox } from "../keychain.js"
import type { Dialect } from "../model/dialect.js"
import type { Call, Reply, Rule } from "../model/script.js"
import type { FakeModel } from "../model/server.js"

/**
 * How a test may seed a harness differently from the default, which starts it trusted
 * and straight at its prompt. A harness with no such step ignores the option.
 */
export type Seed = {
  /** False: the project folder is not trusted, so the harness asks first. */
  readonly folderTrusted?: boolean
  /**
   * Folders inside the project, by name, trusted with it where a harness trusts a folder
   * alone and not those inside it (Antigravity's `trustedWorkspaces`).
   */
  readonly trustedInside?: readonly string[]
  /**
   * Folders of the sandbox's home, relative to it, trusted too (the tour's `.novadeck/tour`),
   * for a harness that asks for any folder it doesn't know; those that never ask ignore it.
   */
  readonly trustedInHome?: readonly string[]
  /** False: Novadeck's hooks are not trusted (Codex's "Hooks need review"), so they don't run. */
  readonly hooksTrusted?: boolean
  /**
   * True: the account seeded as one the harness's `popup` may show for, where it shows it
   * only for some (Claude Code's cost warning, only for a billing admin).
   */
  readonly popup?: boolean
  /**
   * Shell commands a scenario's agent runs unasked besides its nested runs, each named
   * whole, for a harness whose rules allow only the command they name whole (Antigravity on
   * Windows). Elsewhere a harness's rule for its nested run allows them already, so it
   * ignores them.
   */
  readonly commands?: readonly string[]
  /**
   * A script in the project, which the test writes, that Node runs besides Novadeck's on the
   * hook its prompts go through (Antigravity's runs before each model call). It prints `{}`,
   * as Antigravity reads every hook's answer as JSON. Named, not quoted, so that no shell's
   * quoting comes into it (Antigravity's cmd on Windows keeps a command's escaped quotes).
   */
  readonly promptHook?: string
  /** A script in the project that Node runs after each tool, where a harness's spinner tells of it (Claude Code's). */
  readonly toolHook?: string
}

/**
 * What a harness shows when a `Seed` leaves something untrusted, for the steps it has: a
 * harness without the step leaves its part out, ignores that seed, and the scenario
 * needing it skips.
 */
export type Trust = {
  /** With `folderTrusted: false`: its question about the project folder. */
  readonly folder?: FolderQuestion
  /**
   * With `hooksTrusted: false`: the screen asking to review Novadeck's hooks (`shows`),
   * when the harness shows one, and the keys that leave it without trusting them
   * (`skip`, pressed without Enter). Its hooks then don't run, so no session binds.
   */
  readonly hooks?: { readonly shows: RegExp; readonly skip: string }
}

/**
 * Grok Build's welcome card before the first session (Resume / New worktree): scenarios
 * dismiss it before waiting on the chat prompt.
 */
export type Welcome = {
  /** Text while the card holds the UI (Thanks for trying, Resume, …). */
  readonly shows: RegExp
  /**
   * Keys sent without Enter to start a session (Grok Build used to use ctrl+w for New
   * worktree). Empty when the prompt is already usable under the card — stay in the
   * project folder so transcript locate and MCP keep working.
   */
  readonly dismiss: string
  /** When dismiss opens a follow-up dialog, text `confirm` waits for before Enter. */
  readonly dialog?: RegExp
  /** Text once a session is active and the card is gone. */
  readonly gone: RegExp
}

/** A folder-trust question, as a scenario answers it. */
export type FolderQuestion = {
  /** Text the question shows, whatever is selected. */
  readonly shows: RegExp
  /**
   * The keys that select the option trusting the folder, pressed without Enter (Down),
   * or "" when the question shows that option selected and needs no key (and no `probe`).
   */
  readonly select: string
  /** That option as the screen shows it selected, which `confirm` takes. */
  readonly trusts: RegExp
  /**
   * For a TUI that draws the question before it reads keys, and drops the Enter pressed
   * then: `away` selects another option (Down), `moved` is the screen showing it
   * selected. A key seen to take proves the TUI reads, so `select` pressed after puts
   * the selection back, and the Enter that follows lands. It needs a `select` that isn't
   * "", which is what puts the selection back.
   */
  readonly probe?: { readonly away: string; readonly moved: RegExp }
  /**
   * A key that answers the question itself, with no Enter after it (Grok Build's `y`).
   * The dialog leaves when the key lands. Absent where Enter confirms the selected option.
   */
  readonly key?: string
}

/**
 * The traits a scenario may need of a setup, which a harness may not have. `pluginCopy` is
 * the one a harness has unless its `absent` says otherwise: it installs a copy of Novadeck's
 * plugin in its home, which another build's connect can rewrite.
 */
export type Trait =
  | "approval"
  | "background"
  | "background.command"
  | "idleCommand"
  | "trust.folder"
  | "trust.hooks"
  | "hooks.off"
  | "shell"
  | "rewind"
  | "popup"
  | "questions"
  | "multiSelect"
  | "plan"
  | "mode"
  | "forms"
  | "fork.picker"
  | "fork.inPlace"
  | "image"
  | "pluginCopy"

/**
 * How a scenario makes the harness ask the person before a tool runs, and what that
 * question looks like, so the same scenario runs for every harness.
 */
export type Approval = {
  /**
   * A reply that has the agent call a tool its harness asks the person about before
   * running it, as seeded (a shell command no setting allows), given the call it answers.
   */
  readonly request: (call: Call) => Reply
  /** Text the question shows while it waits, for `confirm` and for telling it is up. */
  readonly shows: RegExp
  /**
   * The labels, in the chat's choices, of the option that allows the tool this once and of
   * the one that refuses it: `^Yes` and `^No` unless the harness words them otherwise
   * (opencode's are "Allow once" and "Reject").
   */
  readonly yes?: RegExp
  readonly no?: RegExp
  /** The keys that refuse it, pressed without Enter. */
  readonly deny: string
  /** What the screen shows once it is refused, the harness's own account of the refusal. */
  readonly denied: RegExp
}

/** A question a scenario has the agent ask the person, in the words of any harness's tool. */
export type Question = {
  readonly question: string
  readonly header: string
  readonly options: readonly { readonly label: string; readonly description: string }[]
  readonly multiSelect: boolean
}

/**
 * How a scenario has the agent ask the person questions with its own tool (Claude Code's
 * AskUserQuestion, Codex's request_user_input, Antigravity's ask_question), which the chat
 * answers.
 */
export type Asking = {
  /** A reply that asks `questions` through the tool, given the call it answers. */
  readonly questions: (call: Call, questions: readonly Question[]) => Reply
  /**
   * Whether it lets the person pick several options of a question (the `multiSelect`
   * trait); one that doesn't has its tool take one.
   */
  readonly multiSelect: boolean
  /** Puts a started terminal into the mode its tool needs (Codex offers it in Plan mode only). */
  readonly enter?: (terminal: DeckTerminal) => Promise<void>
}

/**
 * How a scenario has the agent call an MCP tool that asks the person to fill a form (an
 * elicitation), which the chat accepts with values or declines.
 */
export type Forms = {
  /**
   * Registers `server`, the stdio MCP server of `mcp-elicit-server.mjs`, in the harness
   * (its `elicit` tool, allowed without asking), before any terminal starts.
   */
  readonly prepare: (sandbox: Sandbox, server: string) => void
  /** A reply that calls the server's `elicit` tool, given the call it answers. */
  readonly ask: (call: Call) => Reply
}

/**
 * How a scenario has the agent propose a plan the person reviews, which the chat approves
 * or rejects with feedback.
 */
export type Planning = {
  /** Seeds the sandbox before any terminal starts: the harness in its planning mode. */
  readonly seed?: (sandbox: Sandbox) => void
  /** Puts a started terminal into planning (Codex's `/plan`). */
  readonly enter?: (terminal: DeckTerminal) => Promise<void>
  /** Rules that have the agent answer `prompt` with a plan for review, given the sandbox. */
  readonly rules: (sandbox: Sandbox, prompt: string) => readonly Rule[]
  /** What the agent's next call holds once the person approved the plan. */
  readonly approved: RegExp
}

/**
 * How a scenario has the agent start work that runs on after its turn ends, as a
 * background subagent or task, so its end can wake the agent again.
 */
export type Background = {
  /** A reply that has the agent start background work, given the call it answers. */
  readonly start: (call: Call) => Reply
  /** Whether a call is the background work's own, rather than the agent's turn. */
  readonly owns: (call: Call) => boolean
  /**
   * A reply that has the agent run `command` through its shell tool in the background,
   * without asking, its turn going on and ending while it runs, given the call it answers.
   */
  readonly command?: (call: Call, command: string) => Reply
}

/**
 * How a scenario has the agent run a command through its shell tool without asking, as
 * its seed allows, unlike `approval`'s command: a nested run of the harness itself
 * inside the agent's turn.
 */
export type Shell = {
  /**
   * A reply that has the agent run `command` through its shell tool, given the call it
   * answers, waiting for it to finish. Only a command the seed allows runs without
   * asking: `nested`'s.
   */
  readonly run: (call: Call, command: string) => Reply
  /**
   * The command that runs the harness once, non-interactively, on `prompt` and prints its
   * answer (`claude -p`, `codex exec`, `agy -p`), which its seed lets `run` run unasked.
   * It inherits the agent's environment, so it reaches the fake model too. `prompt` is
   * plain words, with no quotes.
   */
  readonly nested: (prompt: string) => string
}

/**
 * How the person forks a session: its conversation goes on in a session of its own, the
 * parent left as it was.
 */
export type Fork = {
  /**
   * Starting the harness with `command` in a new terminal shows a picker of the project's
   * sessions, latest first, Down selecting the next, and forks the one picked.
   * `picked(prompt)` matches, as selected, the row of the session whose first prompt was
   * `prompt`, for `confirm`.
   */
  readonly picker?: { readonly command: string; readonly picked: (prompt: string) => RegExp }
  /** The command, typed at its prompt, that forks its conversation in place. */
  readonly inPlace?: string
}

/**
 * A popup the harness raises by itself once its turn has ended, a menu waiting on the
 * person, which the fake model can bring about.
 */
export type Popup = {
  /**
   * A reply ending the turn with `text` that makes the harness raise the popup once the
   * turn has ended, through what the API reports beside it (its usage, its rate limits).
   */
  readonly reply: (text: string) => Reply
  /** What the popup shows, its first option selected. */
  readonly shows: RegExp
}

/**
 * What the person opens with Esc-Esc at an idle prompt (two Escapes about 300 ms apart):
 * a picker or mode for going back to an earlier prompt. Escape is a neutral key, so the
 * terminal stays Settled and a ring reaches the test paste with it open.
 */
export type Rewind = {
  /** What the screen shows while it is open. */
  readonly shows: RegExp
  /**
   * Whether it swallows a paste, so the ring fails and nothing is pressed (true), or the
   * paste leaves it and lands in the prompt, so the ring goes on as at an empty prompt
   * (false).
   */
  readonly swallows: boolean
}

/**
 * One harness, as an end-to-end test runs it: its pinned program, pointed at the fake
 * model, in a sandbox of its own, starting straight at its prompt with Novadeck's plugin
 * connected.
 */
export type AgentSetup = {
  readonly agent: AgentName
  /**
   * True for Nova (agents/nova.ts): the runner downloads it itself, from the e2e
   * cache's copy (nova-cache.ts), so nothing is installed for it and no connection of the person's
   * pi is made.
   */
  readonly own?: true
  /** The product's name, as a scenario names its tests: "Claude Code", "Codex", "Antigravity". */
  readonly name: string
  readonly dialect: Dialect
  /** What its first screen shows once it is at its prompt. */
  readonly banner: string | RegExp
  /**
   * What its screen shows while its prompt is drawn but a resumed session still loads, when keys
   * typed are dropped: a scenario types only once it has gone.
   */
  readonly loading?: RegExp
  /**
   * Whether a session binds as soon as it is at its prompt, before any prompt: Claude Code
   * reports its session as it starts; Codex and Antigravity only with their first prompt.
   */
  readonly bindsAtReady: boolean
  /**
   * Whether what its hooks print stays in its later model calls, by the release that runs:
   * Claude Code's and Codex's do, and their deliveries' rules note is given in full once and
   * pointed to after (`MessagingProfile.lasting`); Antigravity's prompt-time injection lasts one
   * call before 1.5.18 and stays from it, each of its deliveries carrying the note either way.
   */
  readonly keepsHookText: boolean | ((version: string) => boolean)
  /**
   * Whether a prompt given as its turn starts may join that turn, as Codex steers a running
   * turn with what is queued: one model call then holds both prompts.
   */
  readonly steers?: true
  /**
   * Why a Stop gives back nothing queued behind a running turn, where what is queued is the
   * agent's already: Codex steers the turn with it, and opencode adds it to the session's
   * messages as it is sent, where the next turn's model call reads it. Undefined where the
   * queue waits, as words a Stop gives back to the person.
   */
  readonly queuedTaken?: string
  /**
   * Why a Stop may bring a message before the prompt queued behind a running turn, in a model
   * call of its own: the harness runs that prompt's hook after its turn can end, so a turn that
   * ends first goes on with the message, and the prompt follows. pi's input handler runs as
   * its queued prompt is entered, and a reply held until then may come first. Undefined where
   * the prompt's own hook carries the message, or where a Stop always does.
   */
  readonly stopsFirst?: string
  /**
   * What the screen shows under messages queued behind a running turn, which the scenarios
   * wait for: Claude Code's and Antigravity's `Press up to edit queued messages` where omitted.
   */
  readonly queueHint?: RegExp
  /**
   * What stands between messages a Stop gives back to the box: a line break where omitted;
   * pi's box puts a blank line between them.
   */
  readonly queuedJoin?: string
  /**
   * How many Escapes a person presses to stop a turn: 2 where the first only arms the interrupt
   * (opencode's `esc again to interrupt`, which lapses in about 5 s), 1 where omitted.
   */
  readonly stops?: 2
  /**
   * A slash command of the harness that opens a view of its own (the live slice's test types it
   * and closes the view): `/permissions` where omitted.
   */
  readonly view?: string
  /**
   * Whether prompts queued behind a running turn reach its agent as one message, their
   * texts joined by line breaks, as Antigravity sends them to its model as one input step:
   * its transcript then holds them as one prompt, which the chat shows as it was sent.
   */
  readonly merges?: true
  /**
   * Whether prompts queued behind a running turn reach its agent one at a time, each answered
   * before the next goes in, as pi's steering does by default (`steeringMode`, the person's own
   * setting): its transcript then holds each prompt before its own answer.
   */
  readonly oneByOne?: true
  /**
   * Hosts it tries through the proxy on every run, which no setting turns off: their
   * refused tunnels are expected. Any other refused tunnel is not.
   */
  readonly refused: readonly string[]
  /** Extra words after the launch command (`agent --sandbox read-only`). */
  readonly argv?: readonly string[]
  /**
   * What the tripwire watches of the harness in the developer's home (see `Watch`):
   * `searched` its configuration files, which its own sessions rewrite as they start or
   * run and only a connect or trust that leaked out of the sandbox would write the
   * sandbox's root to; `listed` folders a leak would add an entry named after the sandbox
   * to; `stamped` its login and plugin folders, which change only when a plugin is
   * installed or removed.
   */
  readonly watch: Watch
  /**
   * Seeds the harness's configuration inside the sandbox, so it starts at its own prompt
   * with no trust, onboarding, sign-in, update or key screen, for the version installed.
   * Returns what the sandbox's environment gains for it: its config home, the fake
   * model's address and the fake credential. The test's deck then connects Novadeck's
   * plugin through the harness's own commands, with that environment, as the Connect
   * button does.
   */
  readonly prepare: (
    sandbox: Sandbox,
    model: FakeModel,
    installed: Pick<Installed, "version" | "tools">,
    seed?: Seed,
  ) => Promise<Readonly<Record<string, string>>>
  /** How it asks before a tool runs. */
  readonly approval?: Approval
  /** How its agent asks the person questions. */
  readonly asking?: Asking
  /** How its agent calls an MCP tool that elicits a form. */
  readonly forms?: Forms
  /** How its agent proposes a plan for the person's review. */
  readonly planning?: Planning
  /**
   * How the person takes its agent out of its default mode, to the first other mode a key or
   * command reaches, and what its screen shows once there, on a 40-column window too.
   */
  readonly mode?: {
    readonly enter: (terminal: DeckTerminal) => Promise<void>
    readonly shows: RegExp
  }
  /** How its agent starts work that outlives its turn. */
  readonly background?: Background
  /** How its agent runs a command, a nested run of the harness, without asking. */
  readonly shell?: Shell
  /**
   * How the person gives its agent an image in a prompt typed into its box: pasting the
   * image file's path, which the box then shows as `shows`. Where `inline`, `shows` holds
   * the image's place in the prompt's text, as the transcript records it too (`[Image #1]`);
   * otherwise the image goes beside the text, which is the prompt as the chat shows it.
   */
  readonly image?: {
    readonly shows: string
    readonly inline: boolean
    /** Whether Enter sends images with no words (Antigravity does nothing then). */
    readonly alone: boolean
  }
  /**
   * The command that leaves the agent, typed at its prompt: `/exit` where omitted (pi's is
   * `/quit`).
   */
  readonly exit?: string
  /**
   * The command that clears its conversation and starts a new session, typed at its prompt:
   * `/clear` where omitted (pi has none: its `/new`).
   */
  readonly clear?: string
  /** A command its prompt runs that submits nothing to the model, as `/status`. */
  readonly idleCommand?: string
  /** How the person forks a session, in a new terminal or in place. */
  readonly fork?: Fork
  /** What Esc-Esc opens at its idle prompt, and what it does with a paste. */
  readonly rewind?: Rewind
  /** A popup it raises by itself after its Stop, seeded `popup: true`. */
  readonly popup?: Popup
  /**
   * What the screen shows while a turn runs, once its TUI reads Escape as an interrupt: a
   * key pressed as the turn begins can reach it before, and be read as an idle one.
   */
  readonly running?: RegExp
  /**
   * What the screen shows once Escape has interrupted the turn of `prompt` before its
   * reply came, the harness's own account of the interruption.
   */
  readonly interrupted: (prompt: string) => RegExp
  /**
   * What the screen shows once `prompt`, queued behind a running turn, is through what the
   * harness runs before it can send it, where the harness runs anything then.
   */
  readonly queued?: (prompt: string) => RegExp
  /**
   * What the screen shows while prompts queued behind a running turn go through that, the
   * latest out of the box. A tool's hook may stand in for theirs, as Claude Code's spinner
   * names only the latest event.
   */
  readonly queueing?: RegExp
  /** What it shows while a tool's hook has taken over that, where one can. */
  readonly toolHooking?: RegExp
  /** What it shows when a seed leaves the folder or Novadeck's hooks untrusted. */
  readonly trust?: Trust
  /** A first-run welcome to dismiss before its session prompt counts (Grok Build). */
  readonly welcome?: Welcome
  /**
   * Why it has none of a trait it lacks: the harness doesn't have the behaviour, as a
   * probe of the pinned version found, which the skipped test's name carries. Never a
   * gap in Novadeck's support of it: that goes to `known-gaps.ts`, raised as a blocker.
   * `lacking` fails on a missing trait with no reason here.
   */
  readonly absent?: Readonly<Partial<Record<Trait, string>>>
  /**
   * Finishes what only the connected plugin makes possible, before any harness starts:
   * Codex trusts Novadeck's hooks, whose hashes are of the hooks the plugin installed.
   */
  readonly connected?: (sandbox: Sandbox, model: FakeModel, seed?: Seed) => Promise<void>
  /**
   * When true, teardown ignores fake-model `foreign` credential counts. Use only while a
   * harness's background service still sends credentials other than the sandbox's through
   * the proxy (Grok Build agent-host, probed 2.0.21).
   */
  readonly allowForeignCredentials?: boolean
  /**
   * The hosts of the harness's real API and login, which no request may even try to
   * reach: one that does fails the test, as the fake model was bypassed.
   */
  readonly hosts?: readonly string[]
  /**
   * On Windows, the Credential Manager targets the harness keeps its login under, where it
   * keeps it there: no environment moves that store into the sandbox, so a test of it
   * refuses to start while one is there, and fails should one appear.
   */
  readonly credentials?: readonly RegExp[]
  /**
   * On macOS, the Keychain items the harness keeps its login as, under a fixed name: as
   * Windows' targets, a test of it refuses to start while one is there, and fails should
   * one appear, named `service:account` as Windows names its target.
   */
  readonly keychain?: readonly KeychainItem[]
}

/** A generic password in the macOS Keychain, by the attributes that name it. */
export type KeychainItem = { readonly service: string; readonly account: string }

/** Whether what its hooks print stays in its later model calls in the release `version`. */
export const keepsHookTextIn = (setup: AgentSetup, version: string): boolean =>
  typeof setup.keepsHookText === "function" ? setup.keepsHookText(version) : setup.keepsHookText

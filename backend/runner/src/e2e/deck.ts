import { randomUUID } from "node:crypto"
import { join } from "node:path"

import { createScreen, readScreen, type ScreenText } from "@novadeck/emulator/headless"
import type {
  AgentActivity,
  AgentDetail,
  AgentName,
  InterruptResult,
  PageLook,
  RequestAnswer,
  TerminalMessages,
  Approval,
  TerminalRequest,
  TerminalSummary,
  TranscriptChange,
  TranscriptItem,
} from "@novadeck/protocol"

import type { HttpServer } from "../http.js"
import { serveWired, wire, type RunnerOptions } from "../runner.js"
import { listenRunner } from "../server.js"
import { shellPaths, type ShellPaths } from "../shell/scripts.js"
import { handleWords } from "../terminals/handles.js"
import type { Terminals } from "../terminals/index.js"
import type { Prompted } from "../terminals/typing.js"
import type { WorkspaceStore } from "../workspaces/store.js"
import { worktreesRoot } from "../worktrees/root.js"
import { createHistory, type Reach, type ReachOptions, type Snapshot } from "./history.js"

/** The client the deck drives terminals as: it creates them, so it controls them. */
const owner = "e2e"

/**
 * A snapshot's visible rows as plain text, as the person would read them: the snapshot
 * draws spaces as cursor moves and colours as escapes, so it is replayed on a screen of
 * its own.
 */
const render = async (snapshot: string, cols: number, rows: number): Promise<ScreenText> => {
  const screen = createScreen({ cols, rows, scrollback: 0 })
  try {
    await new Promise<void>((resolve) => screen.write(snapshot, resolve))
    return readScreen(screen)
  } finally {
    screen.dispose()
  }
}

/** One terminal of the deck, driven as the person would and read as a client would. */
export type DeckTerminal = {
  readonly id: string
  /** Its handle, as agents name it to each other: `moth`, `fox`… */
  readonly handle: string
  /** Its screen's text now. */
  readonly screen: () => Promise<string>
  /** Its rendered screen, including dim placeholders and cursor position for box readers. */
  readonly screenText: () => Promise<ScreenText | undefined>
  /** Waits until its screen shows the text, and returns the screen. */
  readonly until: (text: string | RegExp, timeoutMs?: number) => Promise<string>
  /**
   * Types the text, waits for it to show once more than it did before, then presses
   * Enter: Enter only ever follows text seen to land, so it can't confirm a dialog or
   * pick from a menu.
   */
  readonly submit: (text: string) => Promise<void>
  /**
   * The one deliberate way to confirm a dialog or pick from a menu: counts what the screen
   * shows of `shows`, the option or dialog expected, runs `trigger`, the action that brings
   * it up, then waits until it shows once more and presses Enter. Text left from an
   * earlier dialog can't let it through, and a dialog drawn before `trigger` returns isn't
   * missed.
   */
  readonly confirm: (
    shows: string | RegExp,
    trigger: () => Promise<unknown>,
    options?: { readonly timeoutMs?: number },
  ) => Promise<void>
  /**
   * Sends keys other than Enter, such as Escape (`\x1b`), as typed. Anything holding a
   * carriage return or line feed, the keypad's Enter (`\x1bOM`) or the kitty keyboard
   * protocol's (`\x1b[13u`, `\x1b[13;…u`), is refused: `submit` and `confirm` press it.
   */
  readonly press: (keys: string) => void
  /**
   * Waits until its screen has settled, as `confirm` does before its Enter (see `quiet`):
   * for keys that answer a dialog without Enter, which it may drop while still drawing.
   */
  readonly settled: () => Promise<void>
  /**
   * Presses Escape on its own: sends `keys` (`\x1b` unless given),
   * and resolves only `escapeWindowMs` later. Escapes go one at a time, each waiting for
   * the one before, so two `escape()` calls never reach the TUI as one Esc-Esc, even
   * unawaited. Like `press`, it refuses Enter.
   */
  readonly escape: (keys?: string) => Promise<void>
  /** Resizes its window, as the app does whenever its pane changes size. */
  readonly resize: (cols: number, rows: number) => void
  /**
   * The one deliberate Enter besides `submit` and `confirm`: a bare Enter on a box known
   * empty, mid-turn. It goes only while the turn of the prompt this terminal last
   * submitted is working, with nothing sent to the terminal since that prompt's Enter;
   * otherwise it throws, sending nothing.
   */
  readonly enterEmpty: () => void
  /**
   * Polls `read` until it gives a value, as `poll` does, for something of this terminal;
   * a failure says what its agent is doing and shows its screen.
   */
  readonly poll: <T>(
    read: () => T | undefined | Promise<T | undefined>,
    what: string,
    timeoutMs?: number,
  ) => Promise<T>
  /**
   * Gives its agent a prompt as the chat does, `agents.prompt`: pasted into its box, and
   * Enter once it shows; resolves once that Enter is out, with the ref of its receipt in
   * `detail` and whether one follows, and rejects as the call would. Given `images`, they
   * are saved on the runner and pasted ahead of the text, as the chat sends them, or with
   * `at`, each at its offset in the text.
   */
  readonly prompt: (
    text: string,
    images?: readonly DeckImage[],
    at?: readonly number[],
    /** As the chat's own Send gives it, setting aside the questions these refs name. */
    setAside?: readonly string[],
  ) => Promise<Prompted>
  /**
   * Presses Escape in its agent as the chat does, `agents.interrupt`; with `setAside`, as its
   * own Stop does, setting aside the questions these refs name.
   */
  readonly interrupt: (setAside?: readonly string[]) => Promise<InterruptResult>
  /**
   * Answers a request through its dialog as the chat does, `agents.answer`: resolves once
   * the dialog went as the answer should have it go, rejects as the call would.
   */
  readonly answer: (request: string, answer: RequestAnswer) => Promise<void>
  /**
   * The items of its root actor's transcript as `agents.transcript` gives them now, read
   * as a client does with the root's ref from `agents.detail`; empty before a session binds.
   */
  readonly transcript: () => Promise<readonly TranscriptItem[]>
  /** What a client's terminal listing says of it now: its agent and that agent's activity. */
  readonly summary: () => TerminalSummary
  /** Its messages and how its agent can take one now. */
  readonly messages: () => TerminalMessages
  /** The prompt that started the person's running turn, as its harness told the runner (probes). */
  readonly personPrompt: () => string | undefined
  /**
   * What Novadeck knows of its agent now, as a client's detail view reads it: the session
   * bound, its activity, and the requests it waits on the person for.
   */
  readonly detail: () => Promise<AgentDetail>
  /**
   * Every change to its messages and delivery state since it opened, in order, as a
   * client watching them saw it, so no state between two looks is missed.
   */
  readonly history: () => readonly Snapshot[]
  /** How far its history goes now: a cursor `reached` takes as `after`. */
  readonly mark: () => number
  /**
   * Waits until its history holds a snapshot from `after` on that is in the state asked
   * for, or passes the test, and returns it; at once if one already does. On timeout it
   * fails with the delivery states it went through from the mark on, and its screen.
   */
  readonly reached: (what: Reach, options?: ReachOptions) => Promise<Snapshot>
}

export type Deck = {
  /** The terminals of the runner wired now: a restart replaces them. */
  readonly terminals: Terminals
  /** The store of the runner wired now: a restart opens it again. */
  readonly store: WorkspaceStore
  /**
   * Starts stopping idle agents, after the deck's seconds (`hibernated`): no agent is stopped
   * until a test calls it, so no other scenario's agent rests mid-test.
   */
  readonly stopIdleAgents: () => void
  /** What agents show beside the terminals, as the runner wired now keeps them. */
  readonly items: ReturnType<typeof wire>["items"]
  readonly sessionId: string
  /** Which terminals the clients have in sight, as `terminals.seen` tells it: none unless a test says. */
  readonly seen: ReturnType<typeof wire>["seen"]
  /** The runner's tour, as `tour.prepare` and `tour.brief` answer. */
  readonly tour: ReturnType<typeof wire>["tour"]
  /** The windows the runner knows, as the router reports them (`showing`, `active`). */
  readonly clients: ReturnType<typeof wire>["clients"]
  /** The id the deck's window controls its terminals by. */
  readonly owner: string
  /** The project's works, as `works.preview` reads them. */
  readonly works: ReturnType<typeof wire>["works"]
  /** The git worktrees agents opened, as the runner keeps them. */
  readonly worktrees: ReturnType<typeof wire>["worktrees"]
  /**
   * Opens a shell in the project and session of `beside`, as the person's New terminal does,
   * plain or, with `command`, running it at its first prompt.
   */
  readonly openBeside: (
    beside: Pick<DeckTerminal, "id">,
    cwd?: string,
    command?: string,
  ) => Promise<DeckTerminal>
  /**
   * Makes a project at `cwd`, as a client's `projects.create` does, with a session, and opens
   * a terminal there that runs `command` at its shell's first prompt.
   */
  readonly openAt: (cwd: string, command?: string) => Promise<DeckTerminal>
  /**
   * The terminal with that handle in the deck's session, once there is one, as a client that
   * connects later shows it: one the runner opened itself for an agent's request while no
   * client followed (no window open).
   */
  readonly shown: (handle: string, timeoutMs?: number) => Promise<DeckTerminal>
  /** Novadeck's shell files, as its shells read them: the same across restarts. */
  readonly shell: ShellPaths
  /** Installs Novadeck's plugin into the harness through its own commands, as Connect does. */
  readonly connect: (agent: AgentName) => Promise<void>
  /** Opens a terminal in the project that runs `command` at its shell's first prompt. */
  readonly open: (
    command?: string,
    options?: {
      /**
       * Whether the deck's window uses it, as it does each terminal it opens unless told: false
       * for one that keeps a terminal's lowered share however the test drives it (see `inUse`).
       */
      readonly inUse?: boolean
    },
  ) => Promise<DeckTerminal>
  /**
   * Starts a saved terminal again, as the app does for each terminal it shows once the
   * runner has restarted: `terminals.create` with its id and `restore`, and with `resume`
   * the agent that ran there, which the runner resumes in the session that agent last
   * reported in it, from the new shell's own startup. Without `resume`, or should the
   * runner not resume it, the shell starts plain with its transcript above it.
   */
  readonly restore: (
    terminal: Pick<DeckTerminal, "id">,
    options?: { readonly resume?: AgentName },
  ) => Promise<DeckTerminal>
  /**
   * Restores a terminal closed in History as a new one, as the app does: `terminals.create`
   * with a new id and the row's `closed`. A refusal throws.
   */
  readonly restoreClosed: (closed: string) => Promise<DeckTerminal>
  /**
   * Answers agents' requests for a new terminal (`open_terminal`, `open_agent`) as the app does: opens
   * one in the request's folder, starting its command, created for the request, and
   * answers with it once its shell has started. It answers every request from the call
   * on, across restarts, until the deck closes, and gives the terminals it opened in the
   * order they opened.
   */
  readonly answerRequests: () => Requests
  /**
   * Answers agents' asks as the person would: to close a terminal (`close_terminal` on one
   * that runs an agent its caller doesn't lead) or to lead one (`lead`), approving each, or
   * keeping things as they are when `approved` is false. It answers every ask from the call
   * on, across restarts, until the deck closes, and gives the asks in the order they came.
   */
  readonly answerApprovals: (approved: boolean) => Approvals
  /**
   * Answers agents' looks at a page (`look`) as the pane would, with `picture`, a JPEG data
   * URL, for the page at the address its show gave, and gives the looks in the order they
   * came. It answers every look from the call on, across restarts, until the deck closes.
   */
  readonly answerLooks: (picture: string, delayMs?: number) => readonly PageLook[]
  /**
   * Closes the runner as Novadeck does when it quits, saving every terminal and ending
   * its shells, then wires another, as Novadeck starts again, on the same database, shell
   * folder and environment. Between the two it looks for processes the first left behind
   * (`DeckOptions.leftovers`), and fails, as a leak, should it find any. Terminals of the
   * first runner are gone; their saved records stay for `restore`. With `serves`, a harness's
   * background service runs on, as it does on a person's machine: nothing is looked for, and
   * what is left is for the sandbox's own end to find.
   */
  readonly restart: (options?: { readonly serves?: boolean }) => Promise<void>
  /**
   * What each terminal of the runner wired now is doing and its screen's last rows, for a
   * failure that isn't a wait on one terminal, such as one for a model call. Bounded.
   */
  readonly report: () => Promise<string>
  readonly close: () => Promise<void>
}

/** The requests to close a terminal or lead one that the deck answered. */
export type Approvals = {
  /** The next request no earlier call took, once it comes; fails after the timeout (a minute unless given). */
  readonly next: (timeoutMs?: number) => Promise<Extract<Approval, { type: "request" }>>
}

/** The terminals the deck opened for agents' requests. */
export type Requests = {
  /**
   * The next terminal opened for a request that no earlier call took, once it opens;
   * fails should opening it have failed, or after the timeout (a minute unless given).
   */
  readonly next: (timeoutMs?: number) => Promise<DeckTerminal>
}

export type DeckOptions = {
  /** The data folder: the workspace's database and Novadeck's shell files. */
  readonly data: string
  /** The name of the project its terminals open in; "E2E" unless given. */
  readonly projectName?: string
  /**
   * Serves the runner as a standalone runner does, on `port` with the owner's `token`, under
   * `name`, so two decks link as two runners (`machines.*`); with `publicUrl`, it makes
   * invites. Without it, the deck drives its parts in process only.
   */
  readonly serve?: {
    readonly name: string
    readonly port: number
    readonly token: string
    readonly publicUrl?: string
  }
  /** The project folder terminals open in. */
  readonly project: string
  /** The whole environment of every process the deck starts. */
  readonly env: Readonly<Record<string, string>>
  /** The terminals' shell; by default bash, or on Windows cmd. */
  readonly shell?: string
  /** The key terminals' transcripts are sealed with; without it, as bare, none is saved. */
  readonly transcriptKey?: Promise<Uint8Array>
  /**
   * Whether each terminal's PATH also gains what the registry's has now, as the app's do on
   * Windows (`TerminalOptions.freshPath`). Off by default: it would reach past the sandbox.
   */
  readonly freshPath?: boolean
  /**
   * The words the project gives handles from, in order, and how long a closed terminal's
   * handle rests before a new terminal is given it again, in milliseconds: only for a
   * scenario of a handle given again (`e2e.recycling`). By default every word, and an hour.
   */
  readonly handles?: { readonly words: readonly string[]; readonly cooldownMs: number }
  /**
   * Ends what a closed runner left running, and names each process it had to end; a
   * restart fails on any. Without it, a restart looks for nothing.
   */
  readonly leftovers?: () => Promise<readonly string[]>
  /**
   * The fake model the harnesses talk to (see `FakeModel`), for the terminals' waits: a
   * wait fails at once with `rejection`, the harness refusing a call the model made, and
   * a wait that fails otherwise quotes the model's `trail`. Without it, they do neither.
   */
  readonly model?: {
    readonly rejection: () => string | undefined
    readonly trail: () => string
    /** Runs `work`, a close of the deck, during which a harness may hang up mid-request. */
    readonly ending?: (work: () => Promise<void>) => Promise<void>
  }
}

/**
 * How long `escape` waits after its keys: past the window in which a TUI reads a second
 * Escape as Esc-Esc rather than two presses. Claude Code 2.1.287's is about 800 ms: two
 * Escapes 300 or 700 ms apart opened its Rewind picker, 1000 or 1500 ms apart didn't
 * (probed in the sandbox). That also covers the far shorter wait a TUI gives a lone ESC
 * byte before taking it as Escape rather than the start of a sequence.
 */
const escapeWindowMs = 1200

// Enter's keys, as `press` and `escape` refuse them: a carriage return or line feed, the
// keypad's Enter or the kitty keyboard protocol's.
// eslint-disable-next-line no-control-regex -- Enter's escape sequences start with ESC.
const enterKeys = /[\r\n]|\x1bOM|\x1b\[13[;u]/

const refuseEnter = (keys: string): void => {
  if (enterKeys.test(keys))
    throw new Error("Enter only follows text or a dialog seen: use submit or confirm")
}

/**
 * A terminal's `escape`: writes each press's keys (`\x1b` unless given) only once the
 * press before has waited out `windowMs`, and resolves once its own has, so presses never
 * come closer than that, awaited or not. Refuses Enter, as `press` does.
 */
export const escaper = (write: (keys: string) => void, windowMs = escapeWindowMs) => {
  let last: Promise<void> = Promise.resolve()
  return (keys = "\x1b"): Promise<void> => {
    refuseEnter(keys)
    const pressed = last.then(async () => {
      write(keys)
      await new Promise((resolve) => setTimeout(resolve, windowMs))
    })
    last = pressed.catch(() => {})
    return pressed
  }
}

/**
 * Why `enterEmpty` mustn't press Enter now, or undefined when it may: `prompted` is where
 * the history stood as the terminal's last prompt was submitted, undefined once anything
 * else was sent to it since (or before any prompt). It may only while that prompt's turn
 * has been working ever since it started, and still is.
 */
export const emptyEnterRefusal = (
  prompted: number | undefined,
  snapshots: readonly Pick<Snapshot, "delivery">[],
): string | undefined => {
  if (prompted === undefined)
    return "A bare Enter goes only on a box known empty: submit a prompt, then send nothing else"
  const since = snapshots.slice(prompted)
  const started = since.findIndex((one) => one.delivery === "working")
  if (started < 0 || since.slice(started).some((one) => one.delivery !== "working"))
    return "A bare Enter goes only while the turn of the prompt submitted is working"
  return undefined
}

/** How many times the text, or a match of the pattern, appears on the screen. */
export const occurrences = (shown: string, text: string | RegExp): number =>
  typeof text === "string"
    ? shown.split(text).length - 1
    : (shown.match(
        new RegExp(text.source, text.flags.includes("g") ? text.flags : `${text.flags}g`),
      )?.length ?? 0)

/** What `enterAfter` needs of a terminal: its handle, its screen, and its Enter key. */
export type Screen = {
  readonly handle: string
  readonly screen: () => Promise<string>
  readonly enter: () => void
  /** What its agent is doing, as a failure states it. */
  readonly state?: () => string
  /** What the fake model has seen, as a failure quotes it (see `DeckOptions.model`). */
  readonly trail?: () => string
  /** Why waiting is pointless, when it is: the wait fails at once with it. */
  readonly fault?: () => string | undefined
}

/**
 * A screen as a failure quotes it: its non-blank rows, the last `rows` of them at most,
 * saying how many came before those.
 */
export const excerpt = (shown: string, rows = 30): string => {
  const lines = shown.split("\n").filter((line) => line.trim() !== "")
  if (lines.length === 0) return "(blank)"
  const above = lines.length - rows
  return [...(above > 0 ? [`(${above} more rows above)`] : []), ...lines.slice(-rows)].join("\n")
}

/**
 * An agent's activity as a failed wait states it: its state and the requests waiting on
 * the person, `working, 1 request waiting (permission)`.
 */
export const stated = (activity: AgentActivity | null): string => {
  if (activity === null) return "no agent"
  const { pending, kind } = activity.attention
  const waiting =
    pending === 0
      ? "no request waiting"
      : `${pending} request${pending === 1 ? "" : "s"} waiting${kind === null ? "" : ` (${kind})`}`
  return `${activity.state}, ${waiting}`
}

// What a failure says of something it couldn't read.
const unread = (cause: unknown): string =>
  `(can't be read: ${cause instanceof Error ? cause.message : String(cause)})`

/**
 * A failed wait's error, its message followed by what the terminal's agent is doing
 * (`state`, when given), its screen as it is now and the fake model's latest calls
 * (`trail`, when given), so a timeout shows what the terminal and its model were doing
 * instead; a screen or trail that can't be read says why.
 */
export const withScreen = async (
  error: unknown,
  screen: () => Promise<string>,
  state?: () => string,
  trail?: () => string,
): Promise<Error> => {
  const message = error instanceof Error ? error.message : String(error)
  let doing = ""
  if (state)
    try {
      doing = `. Its agent: ${state()}`
    } catch (cause) {
      doing = `. Its agent: ${unread(cause)}`
    }
  const shown = await screen().then(excerpt, unread)
  let calls = ""
  if (trail)
    try {
      calls = `\n${trail()}`
    } catch (cause) {
      calls = `\nThe fake model's latest calls: ${unread(cause)}`
    }
  return new Error(`${message}${doing}. Its screen:\n${shown}${calls}`, { cause: error })
}

/**
 * What the terminals were doing, for a failure: each one's agent and screen, in its own
 * share of `limit` characters (3000 unless given), so the newest isn't what a cut drops.
 * A screen over its share keeps its last rows, behind a mark.
 */
export const terminalsReport = (
  terminals: readonly {
    readonly handle: string
    readonly doing: string
    readonly screen: string
  }[],
  limit = 3000,
): string => {
  const share = Math.floor(limit / Math.max(terminals.length, 1))
  return (
    terminals
      .map(({ handle, doing, screen }) => {
        const head = `${handle}, its agent: ${doing}. Its screen:\n`
        const room = Math.max(share - head.length, 0)
        const fit = screen.length > room ? `… (cut)\n${screen.slice(screen.length - room)}` : screen
        return head + fit
      })
      .join("\n") || "(no terminals)"
  )
}

/**
 * Counts what the screen shows of `shows`, runs `trigger`, waits until the screen shows it
 * once more and has gone quiet (see `quiet`), and only then presses Enter: Enter follows
 * only what `trigger` was seen to bring, never what was there before it. Claude Code drops
 * an Enter pressed as its permission dialog first draws, while its PermissionRequest hook
 * still runs (seen 2026-10-11, 2.1.287, 25 ms after, on a fast Mac). The deck can't see
 * that hook end, so a quiet screen makes the race rare rather than ruling it out. Fails
 * after the timeout, with the screen.
 */
export const enterAfter = async (
  { handle, screen, enter, state, trail, fault }: Screen,
  shows: string | RegExp,
  trigger: () => Promise<unknown>,
  timeoutMs = 30_000,
): Promise<void> => {
  const before = occurrences(await screen(), shows)
  await trigger()
  await poll(
    async () => (occurrences(await screen(), shows) > before ? true : undefined),
    `${handle} to show ${String(shows)} once more`,
    timeoutMs,
    fault,
  ).catch(async (error: unknown) => {
    throw await withScreen(error, screen, state, trail)
  })
  await quiet(screen)
  enter()
}

/**
 * Waits until two reads of the screen `stillMs` apart are alike, or `quietLongestMs` has passed:
 * a dialog drawn whole goes still at once, while a working agent's screen may never, and
 * its keys then go anyway. Unlike `calm` in `requests.e2e.ts`, which fails, it carries on.
 * Novadeck's own answers wait alike, two reads 100 ms apart (`answers.ts`).
 */
const quiet = async (screen: () => Promise<string>): Promise<void> => {
  const deadline = Date.now() + quietLongestMs
  let last = await screen()
  while (Date.now() < deadline) {
    // eslint-disable-next-line no-await-in-loop -- Reads again after the pause.
    await new Promise((resolve) => setTimeout(resolve, stillMs))
    // eslint-disable-next-line no-await-in-loop -- As above.
    const now = await screen()
    if (now === last) return
    last = now
  }
}

/** The longest `quiet` waits for a screen to go still, in milliseconds. */
const quietLongestMs = 1_000

/** How far apart two reads of a screen that say it settled are, in milliseconds. */
const stillMs = 150

/**
 * Polls `read` until it gives a value, and returns it; fails with `what` after the
 * timeout, read then when it's a function, so it can say how things stand at the end.
 * Should `fault` say why the value can no longer come, it fails at once with that.
 */
export const poll = async <T>(
  read: () => T | undefined | Promise<T | undefined>,
  what: string | (() => string),
  timeoutMs = 30_000,
  fault?: () => string | undefined,
): Promise<T> => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    // eslint-disable-next-line no-await-in-loop -- Polls until the value comes.
    const value = await read()
    if (value !== undefined) return value
    const why = fault?.()
    if (why !== undefined)
      throw new Error(`Gave up waiting for ${typeof what === "string" ? what : what()}: ${why}`)
    // eslint-disable-next-line no-await-in-loop -- As above.
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(
    `Timed out after ${timeoutMs} ms waiting for ${typeof what === "string" ? what : what()}`,
  )
}

/**
 * Values as they arrive, each taken once, in order, by `next`: at once when one is
 * waiting, else as the next arrives. A failure arrives as a value does, and fails the
 * `next` that takes it.
 */
export const arrivals = <T>(what: string) => {
  type Arrival =
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly error: Error }
  const waiting: Arrival[] = []
  const takers: ((arrival: Arrival) => void)[] = []
  const arrive = (arrival: Arrival) => {
    const taker = takers.shift()
    if (taker) taker(arrival)
    else waiting.push(arrival)
  }
  return {
    push: (value: T) => arrive({ ok: true, value }),
    fail: (error: Error) => arrive({ ok: false, error }),
    next: (timeoutMs = 60_000): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const settle = (arrival: Arrival) =>
          arrival.ok ? resolve(arrival.value) : reject(arrival.error)
        const first = waiting.shift()
        if (first) {
          settle(first)
          return
        }
        const taker = (arrival: Arrival) => {
          clearTimeout(timer)
          settle(arrival)
        }
        const timer = setTimeout(() => {
          takers.splice(takers.indexOf(taker), 1)
          reject(new Error(`Timed out after ${timeoutMs} ms waiting for ${what}`))
        }, timeoutMs)
        takers.push(taker)
      }),
  }
}

/** An image file a chat pastes into a prompt: the runner saves it and pastes its path. */
export type DeckImage = { readonly name: string; readonly data: Buffer }

/**
 * Tells the runner the deck's window uses `terminalId`, as the app's window tells it of the
 * terminal the person opens or types in (`terminals.active`): the deck tells it as it opens a
 * terminal itself and as it writes, prompts, answers or interrupts through one. The runner gives
 * that terminal the app's share and lowers the others': on Windows normal priority and below, on
 * Linux the active and the terminal CPU weight. On macOS its programs stay below normal either
 * way, as only root may raise them again.
 */
const inUse = (on: Runner, terminalId: string): void => on.activity.report(owner, terminalId)

/** One runner the deck wired, from `wire` until it closes. */
type Runner = {
  readonly store: WorkspaceStore
  readonly alive: ReturnType<typeof wire>["alive"]
  readonly agents: ReturnType<typeof wire>["agents"]
  readonly terminals: Terminals
  readonly items: ReturnType<typeof wire>["items"]
  readonly uploads: ReturnType<typeof wire>["uploads"]
  readonly tour: ReturnType<typeof wire>["tour"]
  readonly works: ReturnType<typeof wire>["works"]
  readonly worktrees: ReturnType<typeof wire>["worktrees"]
  readonly seen: ReturnType<typeof wire>["seen"]
  /** The terminals a window uses, which run at the app's priority; see `inUse`. */
  readonly activity: ReturnType<typeof wire>["activity"]
  /** Which project each window shows and which was used last, as `terminals.showing` and `active` tell it. */
  readonly clients: ReturnType<typeof wire>["clients"]
  /** Aborts as the runner closes, ending every watch of it. */
  readonly closing: AbortController
  /** Its listener, where the deck serves it (`DeckOptions.serve`), which closes it. */
  readonly listener?: HttpServer
}

// Closes the runner, once: ends every watch of it, saves and ends its terminals.
const stop = async (runner: Runner, model?: DeckOptions["model"]): Promise<void> => {
  if (runner.closing.signal.aborted) return
  runner.closing.abort()
  const end = async () => {
    if (runner.listener) return runner.listener.close()
    // As the runner closes: no worktree sweep starts once it does, and one under way ends
    // before the store, which a sweep the closing terminals asked for would read closed.
    const tidying = runner.worktrees.stop()
    try {
      await runner.terminals.shutdown()
    } finally {
      await tidying
      await runner.alive.close()
      runner.store.close()
    }
  }
  await (model?.ending ? model.ending(end) : end())
}

/**
 * The items a transcript stream holds now: what it sent until it had nothing more to say
 * for `quietMs`, once it has read the record to its end. A busy runner's stall fires the
 * quiet's timer before the read's own callbacks, and the record would seem empty or cut
 * short (seen on Windows CI, 2026-12-06). So no quiet counts before the stream's first
 * change (its items, or for a record that gives none, `read`), however long the read takes;
 * nor one the process was stalled through, told by its timer firing a whole `quietMs` late,
 * as where a record past one read's chunk sends a batch of items before its end.
 */
const itemsNow = async (
  stream: (signal: AbortSignal) => AsyncGenerator<TranscriptChange>,
  quietMs = 300,
): Promise<TranscriptItem[]> => {
  const controller = new AbortController()
  const changes = stream(controller.signal)
  const items: TranscriptItem[] = []
  let read = false
  try {
    // One asked at a time: a quiet that doesn't count leaves it to come.
    let pending = changes.next()
    for (;;) {
      const armed = Date.now()
      const silence: Promise<undefined>[] = read
        ? [new Promise<undefined>((resolve) => setTimeout(resolve, quietMs))]
        : []
      // eslint-disable-next-line no-await-in-loop -- Changes are taken in order.
      const next: IteratorResult<TranscriptChange> | undefined = await Promise.race([
        pending,
        ...silence,
      ])
      if (next === undefined) {
        if (Date.now() - armed < 2 * quietMs) return items
        continue
      }
      if (next.done) return items
      pending = changes.next()
      // A reset reads the record again from its start.
      read = next.value.type !== "reset"
      if (next.value.type === "reset") items.length = 0
      else if (next.value.type === "items") items.push(...next.value.items)
    }
  } finally {
    controller.abort()
    await changes.return(undefined)
  }
}

// The first of a stream's snapshots: how things stand now.
const now = async <T>(stream: (signal: AbortSignal) => AsyncGenerator<T>): Promise<T> => {
  const controller = new AbortController()
  const snapshots = stream(controller.signal)
  try {
    const first = await snapshots.next()
    if (first.done) throw new Error("The stream ended before its first snapshot")
    return first.value
  } finally {
    controller.abort()
    await snapshots.return(undefined)
  }
}

/**
 * A runner's store, terminals and harness connections, in process, for one test: wired by
 * the runner's own `wire`, with every process the deck starts given exactly `env`, so
 * nothing of the developer's reaches a shell. A restart wires another on the same files.
 */
export const createDeck = async (options: DeckOptions): Promise<Deck> => {
  const shellFolder = join(options.data, "shell")
  // Whether idle agents are stopped: people can't turn it off, so the deck holds it here.
  let stopsIdle = false
  const wired: RunnerOptions = {
    database: join(options.data, "workspace.sqlite"),
    uploads: join(options.data, "uploads"),
    shell: shellFolder,
    // The sandbox's own, never the developer's, which the shims would pass to every agent.
    worktreesRoot: worktreesRoot(options.env.HOME!),
    ...(options.transcriptKey && { transcriptKey: options.transcriptKey }),
    // Plugin commands run with the sandbox's environment as it is: a login shell's
    // startup files, even the system's own in /etc/profile, could put another PATH
    // before the pinned harnesses.
    agents: { env: options.env, home: options.env.HOME!, login: false },
    // bash, or on Windows cmd, whose integration reports its prompts as bash's does.
    terminals: {
      shell:
        options.shell ??
        (process.platform === "win32" ? (options.env.ComSpec ?? "cmd.exe") : "/bin/bash"),
      baseEnv: options.env,
      freshPath: options.freshPath ?? false,
      // The list's order, not each session's shuffle, so scenarios know the handles given.
      handleOrder: () => options.handles?.words ?? handleWords,
      ...(options.handles && { handleCooldown: options.handles.cooldownMs }),
      // Seconds, not the setting's minutes, once a scenario turns stopping idle agents on
      // (`hibernated`); off until then, so no other scenario's agent is stopped mid-test.
      hibernateAfterMinutes: () => (stopsIdle ? 1 : null),
      hibernation: { windowMs: 5_000, sweepMs: 1_000 },
      // No window reports what it looks at here: a held dialog is scrolled in after a moment.
      answers: { graceMs: 300 },
    },
    ...(options.serve && {
      name: options.serve.name,
      ...(options.serve.publicUrl !== undefined && { publicUrl: options.serve.publicUrl }),
    }),
  }
  const start = async (): Promise<Runner> => {
    const parts = wire(wired)
    const {
      store,
      shellFiles,
      alive,
      agents,
      terminals,
      items,
      uploads,
      tour,
      works,
      worktrees,
      seen,
      activity,
      clients,
    } = parts
    // The runner carries on without its shell files; a test can't, as no agent would report.
    if ((await shellFiles) === undefined) {
      await terminals.shutdown()
      await alive.close()
      store.close()
      throw new Error("Novadeck's shell files could not be written")
    }
    // Served, as a standalone runner is, its listener closes it.
    const listener = options.serve
      ? await listenRunner(serveWired(wired, parts), {
          port: options.serve.port,
          token: options.serve.token,
        })
      : undefined
    return {
      ...(listener && { listener }),
      store,
      alive,
      agents,
      terminals,
      items,
      uploads,
      tour,
      works,
      worktrees,
      seen,
      activity,
      clients,
      closing: new AbortController(),
    }
  }

  let runner = await start()
  // The terminals opened, for `report`.
  const watched: {
    readonly on: Runner
    readonly handle: string
    readonly look: () => Promise<string>
    readonly state: () => string
  }[] = []
  const project = await runner.store.createProject({
    id: randomUUID(),
    name: options.projectName ?? "E2E",
    cwd: options.project,
  })
  const session = runner.store.createSession({
    id: randomUUID(),
    projectId: project.id,
    name: "E2E",
  })

  const screen = async (
    { terminals }: Runner,
    terminalId: string,
  ): Promise<ScreenText | undefined> => {
    const controller = new AbortController()
    const stream = terminals.attach({ terminalId, mode: "observe" }, "reader", controller.signal)
    try {
      for await (const event of stream) {
        if (event.type !== "snapshot") continue
        const { cols, rows } = terminals.get(terminalId)
        return await render(event.data, cols, rows)
      }
      return undefined
    } finally {
      controller.abort()
      await stream.return(undefined)
    }
  }

  const terminal = async (
    on: Runner,
    summary: TerminalSummary,
    uses = true,
  ): Promise<DeckTerminal> => {
    const { terminals } = on
    const id = summary.id
    const use = (): void => {
      if (uses) inUse(on, id)
    }
    const history = createHistory(summary.handle)
    // Its screen, read one look at a time: a terminal takes one reader at once, and a
    // failed wait may look while another wait still polls.
    let looking: Promise<unknown> = Promise.resolve()
    const capture = (): Promise<ScreenText | undefined> => {
      const shown = looking.then(() => screen(on, id))
      looking = shown.catch(() => {})
      return shown
    }
    const look = (): Promise<string> =>
      capture().then((shown) => shown?.rows.map((row) => row.trimEnd()).join("\n") ?? "")
    void (async () => {
      try {
        for await (const listing of terminals.watchMessages(id, on.closing.signal))
          history.push(listing)
        history.end(on.closing.signal.aborted ? "its runner closed" : "its terminal is gone")
      } catch (error) {
        history.end(`its messages can't be watched: ${(error as Error).message}`)
      }
    })()
    const state = () => stated(terminals.get(id).activity)
    watched.push({ on, handle: summary.handle, look, state })
    const fault = () => options.model?.rejection()
    const trail = options.model?.trail
    // A failed wait's error, with what its agent is doing, its screen and its model's calls.
    const explain = (error: unknown) => withScreen(error, look, state, trail)
    // The watch's first listing is the terminal's state as it opened.
    await history.reached(() => true, { timeoutMs: 5000 })
    // Waits until the screen passes `shows`, and returns it.
    const showing = (shows: (shown: string) => boolean, what: string, timeoutMs = 30_000) =>
      poll(
        async () => {
          const shown = await look()
          return shows(shown) ? shown : undefined
        },
        `${summary.handle} to show ${what}`,
        timeoutMs,
        fault,
      ).catch(async (error: unknown) => {
        throw await explain(error)
      })
    const write = (data: string) => {
      use()
      terminals.write({ terminalId: id, data }, owner)
    }
    // Where its history stood as its last prompt was submitted, while nothing else has
    // been sent to it since: what `enterEmpty` needs to know the box is empty.
    let prompted: number | undefined
    const send = (data: string) => {
      prompted = undefined
      write(data)
    }
    const view: Screen = {
      handle: summary.handle,
      screen: look,
      enter: () => send("\r"),
      state,
      ...(trail && { trail }),
      fault,
    }
    const until = (text: string | RegExp, timeoutMs = 30_000) =>
      showing(
        (shown) => (typeof text === "string" ? shown.includes(text) : text.test(shown)),
        String(text),
        timeoutMs,
      )
    return {
      id,
      handle: summary.handle,
      screen: look,
      until,
      screenText: capture,
      // The text may be on screen already, as an earlier prompt: only one more of it
      // shows that this one landed.
      submit: async (text) => {
        if (/[\r\n]/.test(text)) throw new Error("A prompt is one line")
        const entered = {
          ...view,
          enter: () => {
            write("\r")
            prompted = history.mark()
          },
        }
        await enterAfter(entered, text, async () => send(text))
      },
      confirm: (shows, trigger, { timeoutMs } = {}) => enterAfter(view, shows, trigger, timeoutMs),
      settled: () => quiet(look),
      press: (keys) => {
        refuseEnter(keys)
        send(keys)
      },
      escape: escaper(send),
      resize: (cols, rows) => terminals.resize({ terminalId: id, cols, rows }, owner),
      enterEmpty: () => {
        const refusal = emptyEnterRefusal(prompted, history.snapshots())
        if (refusal) throw new Error(refusal)
        write("\r")
      },
      poll: (read, what, timeoutMs) =>
        poll(read, `${summary.handle}: ${what}`, timeoutMs, fault).catch(async (error: unknown) => {
          throw await explain(error)
        }),
      summary: () => terminals.get(id),
      messages: () => terminals.messages(id),
      personPrompt: () =>
        (
          terminals as unknown as {
            messaging: { personPrompt: (id: string) => string | undefined }
          }
        ).messaging.personPrompt(id),
      prompt: async (text, images = [], at, setAside) => {
        prompted = undefined
        use()
        // Without images it joins the terminal's input queue in this same tick, as the router's
        // does: prompts given at once keep their order.
        if (images.length === 0)
          return terminals.prompt({ terminalId: id, text, along: true, setAside })
        // As the router does for the chat: the images saved by an upload, then checked.
        const paths = await Promise.all(
          images.map((image) =>
            on.uploads.save({ name: image.name, data: image.data.toString("base64") }),
          ),
        )
        const checked = await on.uploads.checkImages(paths)
        return await terminals.prompt({
          terminalId: id,
          text,
          along: true,
          images: checked,
          files: paths,
          ...(at && { at }),
          setAside,
        })
      },
      interrupt: async (setAside) => {
        prompted = undefined
        use()
        return await terminals.interrupt({ terminalId: id, setAside })
      },
      answer: async (request, answer) => {
        prompted = undefined
        use()
        await terminals.answer({ terminalId: id, request, answer })
      },
      transcript: async () => {
        const detail = await now((signal) => terminals.detail(id, signal))
        const root = detail.actors.find((actor) => actor.role === "root")
        if (!root) return []
        return itemsNow((signal) => terminals.transcript(id, root.ref, signal))
      },
      detail: () => now((signal) => terminals.detail(id, signal)),
      history: history.snapshots,
      mark: history.mark,
      reached: (what, reach) =>
        history.reached(what, { ...reach, fault }).catch(async (error: unknown) => {
          throw await explain(error)
        }),
    }
  }

  // Every terminal the deck opens is 120 by 40.
  const created = (on: Runner, input: Omit<Parameters<Terminals["create"]>[0], "cols" | "rows">) =>
    on.terminals.create({ ...input, cols: 120, rows: 40 }, owner)
  // A terminal the deck opens itself, in use as the app's window uses the one it opens, unless
  // `uses` is false.
  const openInUse = async (
    on: Runner,
    input: Omit<Parameters<Terminals["create"]>[0], "cols" | "rows">,
    uses = true,
  ): Promise<DeckTerminal> => {
    const summary = await created(on, input)
    if (uses) inUse(on, summary.id)
    return terminal(on, summary, uses)
  }

  // Opens a terminal for an agent's request, as the app does, and answers the request with
  // it once its shell has started, or with why it couldn't.
  const respond = async (on: Runner, request: TerminalRequest): Promise<DeckTerminal> => {
    const { requestId } = request
    try {
      const opened = await terminal(
        on,
        await created(on, {
          id: randomUUID(),
          sessionId: request.sessionId,
          cwd: request.cwd,
          ...(request.command !== undefined && { command: request.command }),
          requestId,
        }),
      )
      on.terminals.answerRequest({ requestId, terminalId: opened.id }, owner)
      return opened
    } catch (error) {
      try {
        on.terminals.answerRequest({ requestId, reason: "The deck couldn't open it." }, owner)
      } catch {
        // The runner no longer waits for it.
      }
      throw error
    }
  }

  // The terminals opened for requests, once the test asks the deck to answer them.
  let requests: ReturnType<typeof arrivals<DeckTerminal>> | undefined
  // Follows the runner's requests until it closes, answering each.
  const answer = (on: Runner) => {
    const opened = requests
    if (!opened) return
    void (async () => {
      try {
        for await (const request of on.terminals.requests(owner, on.closing.signal))
          respond(on, request).then(opened.push, opened.fail)
      } catch (error) {
        if (!on.closing.signal.aborted) opened.fail(error as Error)
      }
    })()
  }

  // The requests to close or lead a terminal, once the test asks the deck to answer them, and how.
  let approvalRequests:
    | ReturnType<typeof arrivals<Extract<Approval, { type: "request" }>>>
    | undefined
  let confirming = true
  // Follows the runner's approvals until it closes, answering each as the person would.
  const confirm = (on: Runner) => {
    const arrived = approvalRequests
    if (!arrived) return
    void (async () => {
      try {
        for await (const approval of on.terminals.approvals(owner, on.closing.signal)) {
          if (approval.type !== "request") continue
          on.terminals.answerApproval(
            { requestId: approval.requestId, approved: confirming },
            owner,
          )
          arrived.push(approval)
        }
      } catch (error) {
        if (!on.closing.signal.aborted) arrived.fail(error as Error)
      }
    })()
  }

  // The looks the deck answered, once the test asks it to, and with what.
  const looked: PageLook[] = []
  let picture: string | undefined
  let lookDelay = 0
  // Follows the runner's looks until it closes, answering each with the picture.
  const see = (on: Runner) => {
    if (picture === undefined) return
    void (async () => {
      try {
        for await (const look of on.items.followLooks(owner, on.closing.signal)) {
          looked.push(look)
          if (lookDelay > 0) await new Promise((resolve) => setTimeout(resolve, lookDelay))
          on.items.answerLook(
            {
              lookId: look.lookId,
              picture: picture ?? "",
              url: look.url,
              title: "Deck page",
              taken: "pane",
              size: { width: 800, height: 600 },
              troubles: [],
            },
            owner,
          )
        }
      } catch {
        // The runner is closing.
      }
    })()
  }

  return {
    get terminals() {
      return runner.terminals
    },
    get clients() {
      return runner.clients
    },
    get seen() {
      return runner.seen
    },
    get store() {
      return runner.store
    },
    stopIdleAgents: () => {
      stopsIdle = true
    },
    get items() {
      return runner.items
    },
    sessionId: session.id,
    get tour() {
      return runner.tour
    },
    owner,
    get works() {
      return runner.works
    },
    get worktrees() {
      return runner.worktrees
    },
    openBeside: async ({ id }, cwd, command) => {
      const { sessionId, cwd: at } = runner.terminals.get(id)
      return openInUse(runner, {
        id: randomUUID(),
        sessionId,
        cwd: cwd ?? at,
        ...(command !== undefined && { command }),
      })
    },
    shown: async (handle, timeoutMs = 30_000) => {
      const until = Date.now() + timeoutMs
      for (;;) {
        const summary = runner.terminals.list(session.id).find((each) => each.handle === handle)
        if (summary) return terminal(runner, summary)
        if (Date.now() > until)
          throw new Error(`No terminal @${handle} opened within ${timeoutMs} ms.`)
        // eslint-disable-next-line no-await-in-loop -- Looks again until it is there.
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    },
    openAt: async (cwd, command) => {
      const made = await runner.store.createProject({ id: randomUUID(), name: "Tour", cwd })
      const own = runner.store.createSession({
        id: randomUUID(),
        projectId: made.id,
        name: "Tour",
      })
      return openInUse(runner, {
        id: randomUUID(),
        sessionId: own.id,
        cwd,
        ...(command !== undefined && { command }),
      })
    },
    shell: shellPaths(shellFolder),
    connect: async (agent) => {
      const result = await runner.agents.set(agent, true)
      if (!result.connected) throw new Error(`${agent} did not connect`)
    },
    open: async (command, { inUse: uses = true } = {}) =>
      openInUse(
        runner,
        {
          id: randomUUID(),
          sessionId: session.id,
          cwd: options.project,
          ...(command !== undefined && { command }),
        },
        uses,
      ),
    restore: async ({ id }, { resume } = {}) =>
      openInUse(runner, {
        id,
        // Its own session: a terminal of the tour's project (`openAt`) is saved in that project's.
        sessionId: runner.store.terminal(id)?.sessionId ?? session.id,
        // As the router gives a create without a folder; a saved terminal starts in its own.
        cwd: options.project,
        restore: true,
        ...(resume !== undefined && { resume }),
      }),
    restoreClosed: async (closed) =>
      openInUse(runner, {
        id: randomUUID(),
        sessionId: session.id,
        cwd: options.project,
        closed,
      }),
    answerRequests: () => {
      if (!requests) {
        requests = arrivals<DeckTerminal>("a terminal opened for an agent's request")
        answer(runner)
      }
      return { next: requests.next }
    },
    answerApprovals: (approved) => {
      confirming = approved
      if (!approvalRequests) {
        approvalRequests = arrivals("a request to close or lead a terminal")
        confirm(runner)
      }
      return { next: approvalRequests.next }
    },
    answerLooks: (shown, delayMs = 0) => {
      if (picture === undefined) {
        picture = shown
        lookDelay = delayMs
        see(runner)
      }
      return looked
    },
    restart: async ({ serves = false } = {}) => {
      await stop(runner, options.model)
      const left = serves ? [] : ((await options.leftovers?.()) ?? [])
      if (left.length > 0)
        throw new Error(
          `process(es) outlived the runner as it restarted, ended before the next: ${left.join(", ")}`,
        )
      runner = await start()
      answer(runner)
      confirm(runner)
      see(runner)
    },
    report: async () => {
      const open = watched.filter((one) => one.on === runner)
      return terminalsReport(
        await Promise.all(
          open.map(async (one) => {
            let doing: string
            try {
              doing = one.state()
            } catch (cause) {
              doing = unread(cause)
            }
            const rows = await one.look().then((shown) => excerpt(shown, 12), unread)
            return { handle: one.handle, doing, screen: rows }
          }),
        ),
      )
    },
    close: () => stop(runner, options.model),
  }
}

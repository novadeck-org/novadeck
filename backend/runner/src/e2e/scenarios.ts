import { doorbell } from "@novadeck/harness-core/prompts"
import type { AgentName, MessageState } from "@novadeck/protocol"

import { harnesses } from "../harnesses/registry.js"
import { expectedAgent, resolveLaunchCommand } from "../terminals/commands.js"
import type { AgentSetup, Trait } from "./agents/agent.js"
import { poll, withScreen, type DeckTerminal } from "./deck.js"
import type { E2E } from "./fixture.js"
import {
  named,
  nameOf,
  transitions,
  wanted,
  type Reach,
  type ReachOptions,
  type Snapshot,
} from "./history.js"
import {
  asked,
  latest,
  novadeckCall,
  tool,
  type Call,
  type Reply,
  type Rule,
} from "./model/script.js"

/**
 * What the scenarios share, whichever harness they run: starting a terminal and taking a
 * turn, the rules an agent's turns follow, what Novadeck's state goes through, and what a
 * call delivered.
 */

const has = (setup: AgentSetup, trait: Trait): boolean => {
  if (trait === "trust.folder") return setup.trust?.folder !== undefined
  if (trait === "trust.hooks") return setup.trust?.hooks !== undefined
  if (trait === "fork.picker") return setup.fork?.picker !== undefined
  if (trait === "fork.inPlace") return setup.fork?.inPlace !== undefined
  if (trait === "background.command") return setup.background?.command !== undefined
  if (trait === "questions") return setup.asking !== undefined
  if (trait === "multiSelect") return setup.asking?.multiSelect === true
  if (trait === "plan") return setup.planning !== undefined
  if (trait === "forms") return setup.forms !== undefined
  if (trait === "pluginCopy") return setup.absent?.pluginCopy === undefined
  if (trait === "hooks.off") return setup.absent?.["hooks.off"] === undefined
  return setup[trait] !== undefined
}

/** The label of the chat's option that allows its permission dialog's tool this once. */
export const allowLabel = (setup: AgentSetup): RegExp => setup.approval?.yes ?? /^Yes/

/** The label of the chat's option that refuses it. */
export const refuseLabel = (setup: AgentSetup): RegExp => setup.approval?.no ?? /^No/

/**
 * Why the setup can't run a scenario that needs `traits`, as its skipped test says, or
 * undefined when it has them all. A scenario skips on this, never on which harness it is.
 * Each trait it lacks must say why in the setup's `absent`, the harness not having the
 * behaviour; one that doesn't fails, as a gap would hide behind the skip.
 */
export const lacking = (setup: AgentSetup, ...traits: readonly Trait[]): string | undefined => {
  const missing = traits.filter((trait) => !has(setup, trait))
  if (missing.length === 0) return undefined
  const reasons = missing.map((trait) => {
    const why = setup.absent?.[trait]
    if (why === undefined)
      throw new Error(
        `${setup.name} lacks the ${trait} trait with no reason in its absent: probe the harness, and record a gap in known-gaps.ts if it has the behaviour`,
      )
    return `${trait}: ${why}`
  })
  return `${setup.name} has no ${reasons.join("; no ")}`
}

/**
 * Waits until the terminal shows the harness at its prompt, ready for one to be typed: its
 * `banner` on screen, with none of its startup questions (folder trust, hooks review)
 * still there. Ready alone doesn't say the prompt reads keys: once its folder is trusted,
 * Claude Code 2.1.287 reports its session about 190 ms before its prompt draws, while the
 * terminal still echoes what's typed, so a prompt typed then looks landed and its Enter
 * is lost. A scenario submits only after this, which `start` waits for.
 */
const pastWelcome = async (
  terminal: Pick<DeckTerminal, "confirm" | "handle" | "press" | "screen">,
  welcome: NonNullable<AgentSetup["welcome"]>,
  timeoutMs: number,
): Promise<void> => {
  const { shows, dismiss, dialog, gone } = welcome
  await poll(
    async () => {
      const shown = await terminal.screen()
      if (gone.test(shown) && !shows.test(shown)) return true
      if (shows.test(shown)) return true
      return undefined
    },
    `${terminal.handle} to show its welcome card or an active session`,
    timeoutMs,
  ).catch(async (error: unknown) => {
    throw await withScreen(error, terminal.screen)
  })
  let shown = await terminal.screen()
  // Already past the card, or the prompt is usable under it (Grok Build: Fake composer on
  // the welcome screen; dismiss is empty so no New worktree).
  if (gone.test(shown) && (!shows.test(shown) || dismiss === "")) return
  if (dialog) {
    await terminal.confirm(
      dialog,
      async () => {
        terminal.press(dismiss)
      },
      { timeoutMs },
    )
  } else {
    terminal.press(dismiss)
    await poll(
      async () => {
        shown = await terminal.screen()
        if (gone.test(shown) && (!shows.test(shown) || dismiss === "")) return true
        return undefined
      },
      `${terminal.handle} past its welcome card`,
      timeoutMs,
    ).catch(async (error: unknown) => {
      throw await withScreen(error, terminal.screen)
    })
  }
  await poll(
    async () => {
      shown = await terminal.screen()
      if (gone.test(shown) && (!shows.test(shown) || dismiss === "")) return true
      return undefined
    },
    `${terminal.handle} past its welcome card`,
    timeoutMs,
  ).catch(async (error: unknown) => {
    throw await withScreen(error, terminal.screen)
  })
}

export const prompted = async (
  terminal: Pick<DeckTerminal, "confirm" | "handle" | "press" | "screen">,
  setup: AgentSetup,
  timeoutMs = 60_000,
): Promise<void> => {
  if (setup.welcome) await pastWelcome(terminal, setup.welcome, timeoutMs)
  const { banner } = setup
  const welcomeShows = setup.welcome?.shows
  // Empty dismiss: the prompt is usable under the welcome card (Grok Build Fake composer).
  const welcomeBlocks = setup.welcome?.dismiss !== ""
  const questions = [setup.trust?.folder?.shows, setup.trust?.hooks?.shows].filter(
    (question) => question !== undefined,
  )
  // A loading line seen once stays seen: a resumed session's replayed conversation can scroll
  // its banner away before that line goes, so once it has gone the prompt is drawn, banner or
  // not. Otherwise the banner itself is on screen (a startup question can name the harness, so
  // a banner seen once with it says nothing of the screen after).
  let loaded = false
  await poll(
    async () => {
      const shown = await terminal.screen()
      const loading = setup.loading?.test(shown) === true
      loaded ||= loading
      const at = typeof banner === "string" ? shown.includes(banner) : banner.test(shown)
      return (at || (loaded && shown.trim() !== "")) &&
        !loading &&
        !(welcomeBlocks && welcomeShows?.test(shown) === true) &&
        !questions.some((question) => question.test(shown))
        ? true
        : undefined
    },
    `${terminal.handle} to show its prompt (${String(banner)}), past any startup question`,
    timeoutMs,
  ).catch(async (error: unknown) => {
    throw await withScreen(error, terminal.screen)
  })
}

/**
 * Opens a terminal running the harness and waits until Novadeck sees it Ready and its
 * prompt shows (`prompted`), so a prompt can be submitted at once; `options` as `deck.open`
 * takes them.
 */
/** The shell command e2e opens for a harness (`deck.open` resolves Grok Build's `agent` program). */
export const openCommand = (setup: AgentSetup): string => {
  const base = resolveLaunchCommand(setup.agent) ?? harnesses[setup.agent].launch.start[0]!
  return setup.argv === undefined || setup.argv.length === 0
    ? base
    : `${base} ${setup.argv.join(" ")}`
}

export const start = async (
  { deck }: E2E,
  setup: AgentSetup,
  options?: Parameters<E2E["deck"]["open"]>[1],
): Promise<DeckTerminal> => {
  const terminal = await deck.open(openCommand(setup), options)
  await terminal.reached("ready", { timeoutMs: 60_000 })
  await prompted(terminal, setup)
  return terminal
}

/**
 * Takes a started agent out of its default mode as the person would (its setup's `mode`), and
 * waits until its screen says so.
 */
export const changeMode = async (setup: AgentSetup, terminal: DeckTerminal): Promise<void> => {
  const { mode } = setup
  if (!mode) throw new Error(`${setup.name} has no mode to change`)
  await mode.enter(terminal)
  await terminal.until(mode.shows)
}

/**
 * How long a terminal is watched for a ring that mustn't come: past the doorbell's settle
 * window (6 s from when a terminal shows Ready or Settled), so a ring had every chance.
 */
export const unrung = 8000

/**
 * Opens a terminal whose command runs `first`, then `then` once it exits, and waits until
 * the first is Ready at its prompt: the person leaving the first starts the second, with
 * no key pressed at the shell's prompt. Novadeck expects the first there, by its command's
 * first word, which `;` set apart keeps whole: `&` in cmd, the terminals' shell on
 * Windows, which takes `;` as a word of the command.
 */
export const handing = async (
  { deck }: E2E,
  first: AgentSetup,
  then: AgentSetup,
): Promise<DeckTerminal> => {
  const command = `${first.agent} ${process.platform === "win32" ? "&" : ";"} ${then.agent}`
  if (expectedAgent(command, undefined) !== first.agent)
    throw new Error(`Novadeck doesn't expect ${first.agent} first in \`${command}\``)
  const terminal = await deck.open(command)
  await terminal.reached("ready", { timeoutMs: 60_000 })
  await prompted(terminal, first)
  return terminal
}

/** A snapshot holding a message from `from` to `to` in `state`. */
export const holds = (from: string, to: string, state: MessageState): Reach =>
  named(`${from} → ${to} ${state}`, (snapshot) =>
    snapshot.messages.some(
      (message) => message.from === from && message.to === to && message.state === state,
    ),
  )

/**
 * Runs `act` as the runner leases a message from `from` to `to` that `terminal` holds, before
 * the hook's acknowledgement of the lease can be read, and settles as `act` does. It hears
 * each change to the runner's messages as it is made, and starts `act` once the change that
 * leased the message has run its course (`process.nextTick`), before the event loop next
 * reads a socket. A watch of the terminal's messages can't promise that: it lists them once
 * per tick, and a lease made late in one, as after macOS's `ps` call for the foreground, is
 * listed only in the next, after an acknowledgement that came meanwhile marked it delivered.
 */
export const whenLeased = (
  { deck }: E2E,
  terminal: Pick<DeckTerminal, "messages" | "summary" | "history">,
  from: string,
  to: string,
  act: () => Promise<void>,
  timeoutMs = 30_000,
): Promise<void> => {
  const leased = (): boolean => {
    try {
      return terminal
        .messages()
        .threads.some((thread) =>
          thread.messages.some(
            (message) =>
              nameOf(message.from) === from &&
              nameOf(message.to) === to &&
              message.state === "leased",
          ),
        )
    } catch {
      // The runner is closing.
      return false
    }
  }
  // Read now, while the runner holds the terminal: a timeout's message can't ask a closed one.
  const { handle } = terminal.summary()
  return new Promise<void>((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined
    const stop = deck.terminals.messaging.subscribe(() => {
      if (!leased()) return
      stop()
      clearTimeout(timer)
      process.nextTick(() => {
        act().then(resolve, reject)
      })
    })
    timer = setTimeout(() => {
      stop()
      reject(
        new Error(
          `${from} → ${to} was never leased in ${timeoutMs} ms. ${transitions(handle, terminal.history())}`,
        ),
      )
    }, timeoutMs)
  })
}

/**
 * Waits until the terminal's history has gone through each step in order, from `after`
 * on, whatever came between them, and returns the snapshot of the last. Each step is met
 * at or after the one before: changes the runner makes in one handling come as one
 * snapshot, so two steps may be met by the same. A failure says which steps were met and
 * every transition from `after` on.
 */
export const through = async (
  terminal: Pick<DeckTerminal, "reached">,
  steps: readonly Reach[],
  { after = 0, timeoutMs }: ReachOptions = {},
): Promise<Snapshot | undefined> => {
  let last: Snapshot | undefined
  for (const [index, step] of steps.entries()) {
    try {
      // eslint-disable-next-line no-await-in-loop -- Each step is looked for after the one before.
      last = await terminal.reached(step, {
        after: last ? last.index : after,
        since: after,
        ...(timeoutMs !== undefined && { timeoutMs }),
      })
    } catch (error) {
      const met = steps.slice(0, index).map(wanted).join(", ") || "none"
      throw new Error(`met: ${met}; waiting for: ${wanted(step)}. ${(error as Error).message}`, {
        cause: error,
      })
    }
  }
  return last
}

/**
 * Submits a prompt the model answers by showing `shows`, and waits until Novadeck saw the
 * turn work and end, Settled.
 */
export const turn = async (
  terminal: DeckTerminal,
  prompt: string,
  shows: string,
): Promise<void> => {
  const mark = terminal.mark()
  await terminal.submit(prompt)
  await terminal.until(shows)
  await through(terminal, ["working", "settled"], { after: mark })
}

/**
 * How long a test waits for an idle agent to be stopped to rest: the deck stops one after 5 s
 * idle, looking each second, once its descendants' baseline is taken (10 s after it binds).
 */
export const hibernateMs = 60_000

/**
 * Lets the terminal's agent sit idle until the runner stops it to rest, and waits until the
 * terminal is listed asleep on its agent. Nothing reads its screen meanwhile, as a client
 * would be one and keep it awake.
 */
export const hibernated = async (
  { deck }: Pick<E2E, "deck">,
  terminal: Pick<DeckTerminal, "id" | "handle">,
  agent: AgentName,
): Promise<void> => {
  deck.stopIdleAgents()
  await poll(
    () => {
      const listed = deck.terminals.list(deck.sessionId).find((one) => one.id === terminal.id)
      return listed?.sleeping === true && listed.restingAgent === agent ? listed : undefined
    },
    `${terminal.handle} to be stopped to rest`,
    hibernateMs,
  )
}

/**
 * What the suite's nested runs of a harness are asked, which only their own conversations
 * hold as a person's words: one a command left running starts (controls.e2e.ts), one
 * inside an agent's turn (nested.e2e.ts), and one held while prompts queue behind it
 * (chat.e2e.ts). A harness that allows a command only by its whole text is allowed each.
 */
export const nestedRuns = {
  leftRunning: "novadeck-e2e-background command: say done",
  inTurn: "novadeck-e2e-nested run: say the nested word",
  whileQueued: "novadeck-e2e-held run: say the held word",
} as const

/** A rule for the agent's own turns, never a call the harness makes for itself, as a title. */
export const own =
  (rule: Rule): Rule =>
  (call) =>
    call.side ? undefined : rule(call)

/** Answers the agent's first look at a user turn holding `text` with `reply`. */
export const replies = (text: string, reply: string): Rule =>
  own((call) => (asked(call, text) ? { text: reply } : undefined))

/**
 * Answers the agent's first look at a user turn holding `text` by sending `message` to
 * `to`. The calls after the tool answered go to the next rules.
 */
export const sends = (text: string, to: string, message: string): Rule =>
  own((call) => {
    if (!asked(call, text)) return undefined
    const call_ = novadeckCall(call, "send", { to, text: message })
    return call_ ? { calls: [call_] } : undefined
  })

/**
 * Answers the agent's first look at a user turn holding `text` by opening a terminal that
 * starts `agent` with `message` as its task (`open_agent`). The calls after the tool
 * answered go to the next rules.
 */
export const opens = (text: string, agent: AgentName, message: string): Rule =>
  own((call) => {
    if (!asked(call, text)) return undefined
    const call_ = novadeckCall(call, "open_agent", { agent, message })
    return call_ ? { calls: [call_] } : undefined
  })

/**
 * Answers the agent's first look at a user turn holding `text` by closing the terminal
 * whose handle is `to` (`close_terminal`). The calls after the tool answered go to the
 * next rules.
 */
export const closes = (text: string, to: string): Rule =>
  own((call) => {
    if (!asked(call, text)) return undefined
    const call_ = novadeckCall(call, "close_terminal", { to })
    return call_ ? { calls: [call_] } : undefined
  })

/**
 * Answers the agent's first look at a user turn holding `text` by asking to lead the
 * terminal whose handle is `to` with `message` as its brief (`lead`). The calls after the
 * tool answered go to the next rules.
 */
export const leads = (text: string, to: string, message: string): Rule =>
  own((call) => {
    if (!asked(call, text)) return undefined
    const call_ = novadeckCall(call, "lead", { to, message })
    return call_ ? { calls: [call_] } : undefined
  })

/**
 * Answers the agent's first look at a user turn holding `text` by ending its lead of the
 * terminal whose handle is `to` (`release`).
 */
export const releases = (text: string, to: string): Rule =>
  own((call) => {
    if (!asked(call, text)) return undefined
    const call_ = novadeckCall(call, "release", { to })
    return call_ ? { calls: [call_] } : undefined
  })

/** Whether the call is the agent's next look after its `lead` asked the person about `handle`. */
export const askedToLead = (call: Call, handle: string): boolean => {
  const last = call.turns.at(-1)
  return (
    last?.role === "tool" &&
    lead("Asked the user, in their Inbox, to let you lead ", handle).test(last.text)
  )
}

/** Whether the call is the agent's next look after its `release` ended its lead of `handle`. */
export const released = (call: Call, handle: string): boolean => {
  const last = call.turns.at(-1)
  return last?.role === "tool" && lead("Released ", handle).test(last.text)
}

/**
 * Answers the agent's first look at a user turn holding `text` with `reply`, a reply that
 * depends on the call, such as an `approval`'s request or a `background`'s start.
 */
export const answers = (text: string, reply: (call: Call) => Reply): Rule =>
  own((call) => (asked(call, text) ? reply(call) : undefined))

/** What the tool the agent last called answered, when the call is its look at that answer. */
export const result = (call: Call): string | undefined => {
  const [before, last] = call.turns.slice(-2)
  if (last?.role === "tool") return last.text
  // Codex from 0.174.0 follows a result, while a command of the thread still runs, with a
  // snapshot of its command sessions (`<command_sessions>`, seen in CI, 2026-12-04).
  return last?.role === "user" &&
    last.text.startsWith("<command_sessions>") &&
    before?.role === "tool"
    ? before.text
    : undefined
}

/** Removes the sandbox path as CLIs and JSON print it, before checking tool output. */
export const withoutSandbox = (text: string, root: string): string => {
  const forms = [root, root.replaceAll("\\", "/")]
  for (const path of [...forms, ...forms.map((form) => JSON.stringify(form).slice(1, -1))])
    text = text.replaceAll(path, "")
  return text
}

/** Whether the call is the agent's next look after its `open_agent` or `open_terminal` opened `handle`. */
export const opened = (call: Call, handle: string): boolean => {
  const last = call.turns.at(-1)
  return last?.role === "tool" && lead("Opened a new terminal, ", handle).test(last.text)
}

/** Whether the call is the agent's next look after its `close_terminal` closed `handle`. */
export const closed = (call: Call, handle: string): boolean => {
  const last = call.turns.at(-1)
  return last?.role === "tool" && lead("Closed ", handle).test(last.text)
}

/** Whether the call is the agent's next look after its `close_terminal` asked the person, in their Inbox, to let it close `handle`. */
export const askedToClose = (call: Call, handle: string): boolean => {
  const last = call.turns.at(-1)
  return (
    last?.role === "tool" &&
    lead("Asked the user, in their Inbox, to let you close ", handle).test(last.text)
  )
}

/** Whether the call is the agent's next look after its `close_terminal` closed its own terminal, `handle`. */
export const closingSelf = (call: Call, handle: string): boolean => {
  const last = call.turns.at(-1)
  return last?.role === "tool" && lead("Closing ", handle).test(last.text)
}

/**
 * `before` and then `@handle`, ending where the handle does: "Closed @fox." and
 * "Closed @fox · Build, which ran…" name fox, never another handle that begins the same, as @foxz.
 */
const lead = (before: string, handle: string): RegExp => new RegExp(`${before}@${handle}(?![\\w])`)

/** Whether the call is the agent's next look after its send to `to` went. */
export const sent = (call: Call, to: string): boolean => {
  const last = call.turns.at(-1)
  return last?.role === "tool" && new RegExp(` to @?${to} is queued`).test(last.text)
}

/** The doorbell's line, whatever its nonce (see dev-docs/agent-messaging.md). */
export const ring = new RegExp(doorbell.source)

/** One message a delivery carried, as its recipient's model read it. */
export type Delivery = { readonly from: string; readonly text: string }

const entities: Readonly<Record<string, string>> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
  "#39": "'",
  "#x27": "'",
}

// One level of HTML escaping undone, in a single pass so `&amp;lt;` becomes `&lt;`.
const unescape = (text: string): string =>
  text.replace(
    /&(lt|gt|amp|quot|apos|#39|#x27);/g,
    (whole, name: string) => entities[name] ?? whole,
  )

const block = /<novadeck-messages\b[^>]*>[\s\S]*?<\/novadeck-messages>/g
const escapedBlock = /&lt;novadeck-messages\b[\s\S]*?&lt;\/novadeck-messages&gt;/g
const message = /<message\b([^>]*)>([\s\S]*?)<\/message>/g

const messagesIn = (wrapped: string): Delivery[] =>
  [...wrapped.matchAll(message)].map(([, attributes = "", text = ""]) => ({
    from: /\bfrom="([^"]*)"/.exec(attributes)?.[1] ?? "",
    text: unescape(text),
  }))

/**
 * The messages the call's latest user turn delivered, in order, as Novadeck wraps them in
 * `<novadeck-messages>`: beside a prompt, as a hook adds them, or HTML-escaped inside a
 * Codex Stop hook's continuation. Text that only looks like a wrapper inside a message
 * stays that message's text.
 */
export const deliveries = (call: Call): Delivery[] => deliveriesIn(latest(call))

const deliveriesIn = (text: string): Delivery[] => {
  const plain = [...text.matchAll(block)].map(([wrapped]) => wrapped)
  const rest = text.replace(block, "")
  const escaped = [...rest.matchAll(escapedBlock)].map(([wrapped]) => unescape(wrapped))
  return [...plain, ...escaped].flatMap(messagesIn)
}

/**
 * Every message the call's whole conversation was delivered, oldest first, as `deliveries`
 * reads each turn: what the agent has been told so far, whichever turn brought it.
 */
export const received = (call: Call): Delivery[] =>
  call.turns.flatMap((each) => (each.role === "assistant" ? [] : deliveriesIn(each.text)))

/** One delivery wrapper as the model read it: its rules, and its messages' ids. */
export type Wrapper = { readonly rules: string; readonly ids: readonly string[] }

const wrapperOf = (wrapped: string): Wrapper => ({
  rules: unescape(/^<novadeck-messages>\s*<rules>([\s\S]*?)<\/rules>/.exec(wrapped)?.[1] ?? ""),
  ids: [...wrapped.matchAll(message)].map(
    ([, attributes = ""]) => /\bid="([^"]*)"/.exec(attributes)?.[1] ?? "",
  ),
})

/**
 * Every delivery wrapper in the call's whole conversation, oldest first, beside a prompt or
 * a tool's result, or inside a Codex Stop hook's escaped continuation: what the model reads
 * of every delivery the session was given, each as many times as it reads it.
 */
export const wrappers = (call: Call): Wrapper[] =>
  call.turns.flatMap((entry) => {
    if (entry.role === "assistant") return []
    const plain = [...entry.text.matchAll(block)].map(([wrapped]) => wrapped)
    const rest = entry.text.replace(block, "")
    const escaped = [...rest.matchAll(escapedBlock)].map(([wrapped]) => unescape(wrapped))
    return [...plain, ...escaped].map(wrapperOf)
  })

/** Whether a wrapper's rules only point to the full ones the session was given before. */
export const pointsBack = (wrapper: Wrapper): boolean =>
  wrapper.rules.includes("Rules as given earlier.")

/** Whether the call's latest user turn delivered a message from `from`. */
export const delivered = (call: Call, from: string): boolean =>
  !call.side && deliveries(call).some((one) => one.from === from)

/**
 * Every message a terminal sent or received, oldest first within each thread, its sender
 * and recipient named as `nameOf` does.
 */
export const messages = (terminal: DeckTerminal) =>
  terminal
    .messages()
    .threads.flatMap((thread) => thread.messages)
    .map((each) => ({ ...each, from: nameOf(each.from), to: nameOf(each.to) }))

/** `reply`'s first call, running each of `commands` in place of its own, at once. */
export const running = (reply: Reply, ...commands: readonly string[]): Reply => {
  const [call] = reply.calls ?? []
  if (!call) throw new Error("Expected a call")
  return {
    ...reply,
    calls: commands.map((command) => ({
      ...call,
      input: Object.fromEntries(
        Object.entries(call.input).map(([key, value]) => [
          key,
          ["command", "cmd", "CommandLine"].includes(key) ? command : value,
        ]),
      ),
    })),
  }
}

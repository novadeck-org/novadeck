import type { AgentStatus, TerminalMetadata } from "../types"
import { isAgentProgram } from "./process"
import { waitingOf, waitingText as waitingNote, whenText } from "./waiting"

// How a terminal's session ended, in words for its end-of-session bar and its sidebar
// tab. The tone ranks it: a warning for a shell that exited with an error code, danger
// for one killed or that never started. A terminal still starting, running or idle has
// none; a clean exit closes it.
export type TerminalEnding = {
  readonly tone: "danger" | "warning"
  readonly status: string
  // Why, where known: the code, the signal or running out of memory, or what stopped it
  // starting.
  readonly reason: string | null
}

export const terminalEnding = (terminal: TerminalMetadata): TerminalEnding | null => {
  if (terminal.state === "exited") {
    if (terminal.signal)
      return {
        tone: "danger",
        status: "Killed",
        reason: terminal.cause === "out-of-memory" ? "out of memory" : terminal.signal,
      }
    return {
      tone: "warning",
      status: "Exited",
      reason: terminal.exitCode === null ? null : `code ${terminal.exitCode}`,
    }
  }
  if (terminal.state === "failed")
    return {
      tone: "danger",
      status: "Failed to start",
      reason: terminal.message.replace(/\.$/, "") || null,
    }
  return null
}

// The ending in one line, e.g. "Exited · code 1".
export const endingText = ({ status, reason }: TerminalEnding): string =>
  reason ? `${status} · ${reason}` : status

// What a terminal shows at a glance, in its tab and on its window, as the state of what it
// does: a shell starting, an agent asleep with its session saved or waking, idle at its prompt, running a program, waiting on something that
// wakes it, paused at a usage limit, done, unheard, or ended. An agent that reports through
// its hooks reads as running only while it works, its turn or what that left running. An
// agent Novadeck hears nothing from, as its hooks aren't connected or trusted, is unheard:
// whether it works or waits, nothing tells. A clean exit closes the terminal, so a finished
// one reads as idle for the moment it remains.
//
// `outcome` is what the caller says is unseen and final: a report the agent made itself
// (its MCP `done` call) or a turn that stopped on an error, never a turn that merely ended.
// A reply the person hasn't read leaves an idle agent idle, for its tab to brighten its
// program. A dialog the agent waits on (`attention`) rests it too, but for a request it
// asked without waiting, which it works on through. A limit pauses an agent that stopped on
// one until it works again. What an agent needs of the person, a dialog or a question, is
// no phase: see `terminalNeedMark`.
export type TerminalPhase =
  | "starting"
  | "waking"
  | "sleeping"
  | "idle"
  | "done"
  | "running"
  | "waiting"
  | "paused"
  | "unheard"
  | "ended"

// When the usage limit an agent is paused at resets, in epoch milliseconds: set while its
// last turn ended on a limit with a known window and the agent does not work.
export const pausedUntil = (terminal: TerminalMetadata): number | undefined =>
  terminal.state === "running" && terminal.agent && !terminal.agent.working
    ? terminal.agent.lastTurn?.limit?.resetsAt
    : undefined

// Whether its agent rests on a turn that failed: the error stands, as a done report does,
// until its next turn, whether or not the person has read its entry, and through its sleep.
// Not a usage limit, which pauses it, nor while something its turn left running will wake it
// by itself.
export const restsFailed = (terminal: TerminalMetadata, now = Date.now()): boolean =>
  terminal.state === "sleeping"
    ? terminal.failed === true
    : terminal.state === "running" &&
      !!terminal.agent &&
      !terminal.agent.working &&
      terminal.agent.lastTurn?.outcome === "failed" &&
      !terminal.agent.lastTurn.limited &&
      pausedUntil(terminal) === undefined &&
      !waitingOf(terminal, now)

// Whether a dialog its agent shows holds it: a request that asks without waiting holds
// nothing, as the agent works on.
export const heldByDialog = (terminal: TerminalMetadata): boolean =>
  terminal.state === "running" &&
  terminal.agent?.attention !== undefined &&
  terminal.agent.attention.detached !== true

export const terminalPhase = (
  terminal: TerminalMetadata,
  outcome = false,
  now = Date.now(),
): TerminalPhase => {
  if (terminal.state === "exited" || terminal.state === "failed") return "ended"
  // A shell that starts to resume an agent, a sleeper's or one a restart brought back, is
  // waking until the agent draws and the shell reports.
  if (terminal.state === "starting")
    return terminal.restoredProcess && isAgentProgram(terminal.restoredProcess)
      ? "waking"
      : "starting"
  if (terminal.state === "sleeping") return outcome ? "done" : "sleeping"
  if (terminal.state !== "running") return outcome ? "done" : "idle"
  if (!terminal.agent && isAgentProgram(terminal.process)) return "unheard"
  // A dialog it shows stops it: its harness keeps the turn open, but nothing works until the
  // person answers, so it rests as far as the glyph and the window's line say.
  if (terminal.agent && (!terminal.agent.working || heldByDialog(terminal))) {
    // A command the person runs in its shell mode busies it, whatever its turn left; a
    // dialog still holds it.
    if (terminal.agent.shellCommand && !heldByDialog(terminal)) return "running"
    if (pausedUntil(terminal) !== undefined) return "paused"
    if (outcome) return "done"
    return waitingOf(terminal, now) ? "waiting" : "idle"
  }
  return "running"
}

// The terminals whose agent has ended its turn to wait on something that wakes it, which
// the footer counts apart from those at work. One held on a dialog waits on the person
// instead, so it isn't among them.
export const waitingAgents = (
  terminals: readonly TerminalMetadata[],
  now = Date.now(),
): TerminalMetadata[] =>
  terminals.filter(
    (terminal) => terminalPhase(terminal, false, now) === "waiting" && !heldByDialog(terminal),
  )

// What a terminal needs of the person, for the mark right after its program: `unblock` (a
// permission, a plan, a held message, an action only they can do) or `ask` (a question).
export type TerminalNeed = "unblock" | "ask"

// What a dialog its agent shows now needs, which shows at once, before the Inbox's entry:
// a question asks, a permission or a plan unblocks.
const attentionNeed = (terminal: TerminalMetadata): TerminalNeed | undefined => {
  const agent = terminal.state === "running" ? terminal.agent : undefined
  if (agent?.startup) return "unblock"
  if (!agent?.attention) return undefined
  return agent.attention.kind === "question" ? "ask" : "unblock"
}

// The mark: the need the Inbox's entries make (`terminalNeed` in inbox.ts) and the one its
// live dialog makes, an unblock winning.
export const terminalNeedMark = (
  terminal: TerminalMetadata,
  inbox?: TerminalNeed,
): TerminalNeed | undefined =>
  inbox === "unblock" || attentionNeed(terminal) === "unblock"
    ? "unblock"
    : (inbox ?? attentionNeed(terminal))

// What a done terminal says, in words for its tab's description, its window and assistive
// technology: it reported its task done, which stands until the person or a message gives
// it more to do, or its turn stopped on an error, which stands until its next turn and is
// unread until the person looks.
export const doneText = (failed = false, unread = failed): string =>
  failed
    ? unread
      ? "Stopped with an error · reply unread"
      : "Stopped with an error"
    : "Done · reported"

// What a paused agent says: it stopped at its usage limit, with when it resets as the clock
// reads it within a day ("Paused at its usage limit · resets 15:40"), the weekday or the days
// off beyond ("resets Thu 09:00", "resets in 6d · 09:00"), or, once that time has passed, that
// the limit has reset and it waits to be continued.
export const pausedText = (terminal: TerminalMetadata, now = Date.now()): string | undefined => {
  const at = pausedUntil(terminal)
  if (at === undefined) return undefined
  return at <= now
    ? "Paused at its usage limit · it has reset and waits to be continued"
    : `Paused at its usage limit · resets ${whenText(at, now)}`
}

// The longest a shell command shows in a description before it is cut.
const shellCommandWidth = 60

// What a terminal runs in its agent's shell mode, in words for its tab's description:
// "Runs ! sleep 15", cut to fit. Undefined when it runs none.
export const shellCommandText = (terminal: TerminalMetadata): string | undefined => {
  const cut = shellCommandCut(terminal)
  if (cut === undefined) return undefined
  return cut ? `Runs ! ${cut}` : "Runs a shell command"
}

// The command cut to fit a sentence, by characters; undefined when none runs, empty for a bare `!`.
export const shellCommandCut = (terminal: TerminalMetadata): string | undefined => {
  const line = shellCommandLine(terminal)
  if (line === undefined) return undefined
  const chars = [...line]
  return chars.length > shellCommandWidth
    ? `${chars.slice(0, shellCommandWidth - 1).join("")}…`
    : line
}

// The command a terminal runs in its agent's shell mode as one line, without the `!` it was
// typed with; undefined when it runs none, empty when the box held only the `!`.
export const shellCommandLine = (terminal: TerminalMetadata): string | undefined => {
  const shell = terminal.state === "running" ? terminal.agent?.shellCommand : undefined
  return shell?.command.replace(/\s+/g, " ").trim().replace(/^!\s*/, "")
}

// What a sleeping terminal says: its agent has a saved session and no process, and starts again
// when someone needs it.
export const sleepingText = "Asleep · wakes when you open it"
// One of a harness a newer Novadeck integrates, which this one never wakes.
export const sleepingNewerText = "Asleep · a newer Novadeck wakes it"
export const wakingText = "Waking…"

// Joins the parts of a tab's or window's description into one sentence: a part after the
// first reads on from it, so it isn't capitalised ("Needs you, paused at its usage limit ·
// resets 15:40").
export const joinNote = (parts: readonly (string | undefined)[]): string =>
  parts
    .filter((part): part is string => !!part)
    .map((part, index) => (index === 0 ? part : part.charAt(0).toLowerCase() + part.slice(1)))
    .join(", ")

// What the terminal's phase leaves unsaid at a glance, in words for its tooltip and
// assistive technology: that Novadeck can't hear from its agent. Undefined otherwise.
export const unheardText = (terminal: TerminalMetadata): string | undefined =>
  terminalPhase(terminal) === "unheard"
    ? "Not reporting · Novadeck can't hear from this agent"
    : undefined

// What waits on the person, with how many do when several: "Asks a question · 2 waiting".
const waitingText = (what: string, count: number): string =>
  count > 1 ? `${what} · ${count} waiting` : what

// What holds an agent for the person, and what they do about it. Codex runs Novadeck's
// hooks once trusted; the others' are off only as the person's own settings say, which
// Novadeck never changes for them.
const startupText = (startup: NonNullable<AgentStatus["startup"]>, program: string): string =>
  startup === "sign-in"
    ? "Waiting for you to sign in, in its terminal"
    : startup === "hooks"
      ? program === "codex"
        ? "Novadeck's hooks aren't trusted · Trust them in its hooks review or /hooks"
        : "Novadeck's hooks are off for it in your settings, so messages and the Inbox can't reach it"
      : "Waiting at its startup screen"

// What the agent in a terminal waits on the person for, in a few words; undefined when
// nothing waits.
export const attentionText = (terminal: TerminalMetadata): string | undefined => {
  const agent = terminal.state === "running" ? terminal.agent : undefined
  if (agent?.startup) return startupText(agent.startup, terminal.process)
  const attention = agent?.attention
  if (!attention) return undefined
  const what =
    attention.kind === "question"
      ? "Asks a question"
      : attention.kind === "plan"
        ? "Plan ready for review"
        : "Needs permission"
  return waitingText(what, attention.count)
}

// The kind of dialog a need comes from: what the agent's harness shows, or the request an
// Inbox entry stands for.
export type NeedDialog = "permission" | "question" | "plan"

const dialogLead: Record<NeedDialog, string> = {
  question: "Asks",
  permission: "Needs permission",
  plan: "Plan ready for review",
}

const dialogBare: Record<NeedDialog, string> = { ...dialogLead, question: "Asks a question" }

// What a terminal needs, in words for its description, from whichever source decided its mark
// (`terminalNeedMark`). The kind comes first and the subject of the Inbox's entry after it
// where there is one: "Needs permission: pnpm test …", "Plan ready for review: Checkout flow",
// "Asks: Where should feedback go?", "Needs you: wrangler login" for a row that is no dialog
// (a held message, a sign-in, a limit). The kind is the row's own (`dialog`) while the Inbox
// decided the mark, so the words keep their kind from the dialog's first moment, before the
// Inbox's entry, to the row. With no subject: what the live dialog says when it decided the mark
// (as in "Plan ready for review"), else the row's kind, else the need alone. `inbox` is the
// Inbox's need, not the mark.
export const needText = (
  terminal: TerminalMetadata,
  inbox: TerminalNeed | undefined,
  subject?: string,
  dialog?: NeedDialog,
): string | undefined => {
  const need = terminalNeedMark(terminal, inbox)
  if (!need) return undefined
  const fromInbox = inbox === need
  const kind = fromInbox ? dialog : undefined
  if (fromInbox && subject) {
    const lead = kind ? dialogLead[kind] : need === "ask" ? "Asks" : "Needs you"
    return `${lead}: ${subject}`
  }
  if (attentionNeed(terminal) === need) return attentionText(terminal)
  if (kind) return dialogBare[kind]
  return need === "ask" ? "Asks a question" : "Needs you"
}

// What the Inbox says of one terminal, for its tab, its window and its project's status: the
// need its rows make, and the subject and the dialog kind of the row that makes the need
// (`inboxMarks` in inbox/marks.ts). Its done report is no mark of the Inbox: it stands with
// the agent (`AgentStatus.reported`).
export type InboxMarks = {
  readonly need: TerminalNeed | undefined
  readonly subject?: string | undefined
  readonly dialog?: NeedDialog | undefined
  // What it would need the person for, all snoozed: it shows it set aside. Its live dialogs
  // make no mark while they are no more than its snoozed requests (`snoozedRequests`),
  // snoozed or not; one more, as a new prompt, is marked as ever.
  readonly snoozed?: true | undefined
  readonly snoozedRequests?: number | undefined
}

// How a terminal reads at a glance, once, for its tab, its window and its project's status, so
// that they cannot drift apart.
export type TerminalGlance = {
  readonly phase: TerminalPhase
  // The mark after the program: none for an ended terminal, nor where what it needs is snoozed.
  readonly need: TerminalNeed | undefined
  // What it needs the person for is snoozed: a bell-off takes the mark's place.
  readonly snoozed: boolean
  // Its final outcome shows as a stopped turn rather than a report: a failed turn unread, or
  // one its agent still rests on (`restsFailed`), read or not.
  readonly failed: boolean
  // A reply the person hasn't read, on an agent that rests: its program brightens.
  readonly brightened: boolean
}

// Whether a terminal's live dialogs are all its snoozed requests', which make no mark.
const asleep = (terminal: TerminalMetadata, marks: InboxMarks): boolean => {
  const agent = terminal.state === "running" ? terminal.agent : undefined
  // No Inbox entry stands behind a startup screen, so no snooze can set it aside.
  if (agent?.startup) return false
  return (agent?.attention?.count ?? 0) <= (marks.snoozedRequests ?? 0)
}

// `unread` is how the terminal's last turn ended while the person looked away, if it did. A
// failed turn marks it either way while its agent rests on it: looking reads it, and the error
// stands.
export const terminalGlance = (
  terminal: TerminalMetadata,
  marks: InboxMarks,
  unread: "unread" | "failed" | undefined,
  now = Date.now(),
): TerminalGlance => {
  const failed = unread === "failed" || restsFailed(terminal, now)
  const reported =
    (terminal.state === "running" && terminal.agent?.reported === true) ||
    (terminal.state === "sleeping" && terminal.reported === true)
  const phase = terminalPhase(terminal, reported || failed, now)
  const quiet = asleep(terminal, marks)
  const snoozed = phase !== "ended" && marks.snoozed === true && marks.need === undefined && quiet
  return {
    phase,
    need:
      phase === "ended" || snoozed
        ? undefined
        : quiet
          ? marks.need
          : terminalNeedMark(terminal, marks.need),
    snoozed,
    failed,
    brightened: unread === "unread" && (phase === "idle" || phase === "sleeping"),
  }
}

// The glance with its description, in words for assistive technology and the tab's tooltip:
// what the terminal needs, then whichever of these describes it first: not reporting, paused at
// its limit, waiting on something that wakes it, done, a reply unread. Undefined text when it
// says nothing.
export type TerminalNote = TerminalGlance & { readonly text: string | undefined }

// The note of what has no terminal to read, as a window that runs no program.
export const idleNote: TerminalNote = {
  phase: "idle",
  need: undefined,
  snoozed: false,
  failed: false,
  brightened: false,
  text: undefined,
}

export const terminalNote = (
  terminal: TerminalMetadata,
  marks: InboxMarks,
  unread: "unread" | "failed" | undefined,
  now = Date.now(),
): TerminalNote => {
  const glance = terminalGlance(terminal, marks, unread, now)
  const { phase, failed, brightened, snoozed } = glance
  // The dialogs of snoozed requests say nothing either.
  const heard = ((): TerminalMetadata => {
    if (!asleep(terminal, marks) || terminal.state !== "running" || !terminal.agent) return terminal
    const { attention: _attention, ...agent } = terminal.agent
    return { ...terminal, agent }
  })()
  const need = snoozed
    ? `Snoozed${marks.subject ? `: ${marks.subject}` : ""}`
    : needText(heard, marks.need, marks.subject, marks.dialog)
  const state =
    unheardText(terminal) ??
    (phase === "paused" ? pausedText(terminal, now) : undefined) ??
    (phase === "waiting" ? waitingNote(terminal, now) : undefined) ??
    (phase === "running" ? shellCommandText(terminal) : undefined) ??
    (phase === "done" ? doneText(failed, unread === "failed") : undefined) ??
    (phase === "waking" ? wakingText : undefined) ??
    (brightened && phase !== "sleeping" ? "Reply unread" : undefined)
  // Waking is a state of its own, set apart by a dot as "asleep" is, not read on from the need.
  const said = phase === "waking" && need && state ? `${need} · ${state}` : joinNote([need, state])
  // An asleep terminal says so after whatever else it says.
  const text =
    terminal.state !== "sleeping"
      ? said
      : said
        ? `${said} · asleep`
        : brightened
          ? "Asleep · reply unread"
          : terminal.agent === "newer"
            ? sleepingNewerText
            : sleepingText
  return { ...glance, text: text || undefined }
}

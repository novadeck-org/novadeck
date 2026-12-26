import { ref } from "@novadeck/harness-core/decode"
import type { ActivityEvent, Background, PlanSource } from "@novadeck/harness-core/events"
import { samePath } from "@novadeck/harness-core/paths"
import {
  agentLimits,
  maxTurnError,
  maxTurnFilePath,
  maxTurnFiles,
  type AgentActivity,
} from "@novadeck/protocol"

import { cut } from "../text.js"
import type { Binding } from "./bindings.js"
import {
  type Output,
  shellEnded,
  shellOutput,
  shellStarted,
  shellsListed,
  shellsOf,
  type Shell,
} from "./shells.js"
import { endless } from "./waits.js"

/** The reference clients know a subagent by. */
export const subagentRef = (id: string): string => ref("subagent", id)

/** A request waiting on the person, as its harness identified it. */
export type Request = {
  readonly requestId: string
  readonly actor: string | null
  readonly toolName: string
  readonly kind: "permission" | "question" | "plan"
  readonly subject: string | null
  readonly choices: readonly string[]
  /** The tool's input as its hook gave it, for the dialog adapter to check its dialog against. */
  readonly input?: unknown
  /** The directory its hook said the agent ran in, where it said one. */
  readonly cwd?: string
  /** The files it asks to write, where its harness told them (see the event's `writes`). */
  readonly writes?: readonly string[]
  /** Whether only the screen told it (see `DialogAdapter.screenRequest`), no hook. */
  readonly screen?: true
  /** Whether it asks without waiting (see the `attention-requested` event's `detached`). */
  readonly detached?: true
  /** Whether its harness's reviewer may decide it (see the event's `reviewable`). */
  readonly reviewable?: true
  /**
   * Whether its harness's reviewer decides it now, in the person's place: it waits on no one
   * the person can answer, so it counts as no request of theirs (`asking`) until it settles,
   * or until its dialog shows after all (`dialog-shown`).
   */
  readonly reviewing?: true
  /** The questions it asks where each is answered on its own (see the event's `parts`). */
  readonly parts?: readonly string[]
  /** Which of its parts are answered already, by index. */
  readonly answered?: readonly number[]
  /** When its hook started: asked again later, the same call is another request. */
  readonly askedAt: number
}

/** Whether a permission request asks to write `path`, whole paths compared. */
const asksToWrite = (request: Request, path: string): boolean =>
  request.kind === "permission" && (request.writes ?? []).some((file) => samePath(file, path))

/** An actor's latest plan, as the hook that named it started. */
type Plan = { readonly actor: string | null; readonly source: PlanSource; readonly at: number }

// One plan per actor, and no more actors than an agent runs.
const maxPlans = 33

/** A subagent running a turn under the bound agent, since the hook that started it. */
type Subagent = {
  readonly id: string
  readonly type: string | null
  readonly startedAt: number
}

// How many ended subagents are remembered, so a start arriving after its end is ignored.
// A resumed one keeps its id, and starts after that end.
const maxEnded = 64
// The most parts a request is asked in that are told apart: more than a harness asks at once.
const maxParts = 16
// How many background tasks' starts are remembered.
const maxTasks = 64

/**
 * A background task the agent started, as its call's result named it: when, and until when
 * its harness lets it run (a Monitor's timeout); a `persistent` one runs until stopped.
 */
type Task = {
  readonly id: string
  readonly at: number
  readonly until: number | null
  readonly persistent: boolean
}

/** What an ended turn waits on, as `AgentActivity.waiting` tells it. */
type Waiting = NonNullable<AgentActivity["waiting"]>

/**
 * What the bound agent is doing, as its hooks said. `turnAt` is when the hook of the
 * latest turn start or end started: a fact from a hook that started before it belongs to
 * a turn already over, however late it arrives. Requests of one turn arrive in any order.
 * Subagents outlive turns, as a background one does, so no turn fences them; `ended`
 * says when each stopped, and `interrupted` spans the latest interrupted turn, whose
 * subagents stopped with it, so a start that arrives late is not taken for a new run.
 * `planning` is what the latest hook to name the agent's mode said, at `planningAt`.
 * `idled` says an idle status line, not a Stop, ended the latest turn, at `turnAt`.
 * `background` is what the latest turn's end left running that wakes the agent once
 * done: the agent works on while subagents of it run (see `summary`). `continued` says
 * Novadeck continued the turn at its latest Stop, at `turnAt`, and `skips` counts the
 * records of such Stops yet to come that name no turn: Claude Code records a Stop it
 * continued, once its hook answered, as it does any other, and that record ends nothing.
 * `tasks` are the background tasks started, which a Stop lists by id alone, and `wake` is
 * the wake-up the running turn set, if any (a turn's start clears it); `waits` is what the
 * latest turn's end waits on, from both. `lastTurn` says how the latest turn to end ended, the start of the agent's last reply
 * in it, and when it ended; a turn's start clears it, and a continued Stop keeps it,
 * should the continuation lapse.
 */
export type Activity = {
  readonly state: "working" | "idle"
  readonly pending: readonly Request[]
  readonly subagents: readonly Subagent[]
  readonly ended: readonly { readonly id: string; readonly at: number }[]
  readonly interrupted: { readonly from: number; readonly to: number } | null
  readonly planning: boolean
  readonly planningAt: number
  /**
   * Whether the harness's own reviewer decides the agent's reviewable requests, as the latest
   * `reviewer-observed` said, at `reviewerAt`: from the start of time until one says, as a
   * record from before the binding (its rollout's backlog) still says who decides now.
   */
  readonly reviewer: boolean
  readonly reviewerAt: number
  /** Each actor's latest plan, in the order the actors first planned. */
  readonly plans: readonly Plan[]
  readonly turnAt: number
  readonly idled: boolean
  readonly background: Background | null
  readonly tasks: readonly Task[]
  readonly wake: { readonly at: number; readonly reason: string | null } | null
  /** The task whose end sets the wake-up off. */
  readonly wakeId: string | null
  readonly waits: Waiting | null
  /**
   * The background shells the root agent started that run on or ended last (see
   * `AgentActivity.shells`); a turn's start or end changes none, only their own events do.
   */
  readonly shells: readonly Shell[]
  /** Output files told of shells not started yet, until each shell is (see `shell-output`). */
  readonly outputs: readonly Output[]
  /**
   * How many subagents the running turn's latest working status line counts running; zero
   * once the turn ends, whose `background` tells what runs on then.
   */
  readonly running: number
  /**
   * Whether work a turn leaves running wakes the agent once done, as Claude Code's and
   * Antigravity's does and Codex's never does: where nothing says what runs, its
   * subagents still running count.
   */
  readonly wakes: boolean
  /** Whether its harness says more of an Escaped turn's end than its Stop (`Harness.records`). */
  readonly records: boolean
  /** The latest turn's id, where its harness names one. */
  readonly turn: string | null
  readonly continued: boolean
  readonly skips: number
  /**
   * Whether an idle status line has counted the subagents among what the latest turn's
   * end left running since: until then, work its Stop said only exists may be one.
   */
  readonly listed: boolean
  /**
   * The absolute paths the running turn's write and edit tools wrote, root and subagents,
   * first written first, each once; a turn's start empties it, unless the turn already ran
   * (a continuation, or a call that resumes it).
   */
  readonly files: readonly string[]
  /**
   * The path the running turn wrote last, root and subagents, even once `files` is full
   * or the path is one it already holds; same lifetime as `files`. Only a turn that runs
   * reports it: after its end it is no cursor, and a report of a late write leaves it.
   */
  readonly wrote: string | null
  /**
   * When the root agent last wrote words in the running turn (`words-written`); same
   * lifetime as `wrote`.
   */
  readonly wordsAt: number | null
  readonly lastTurn: LastTurn | null
}

/**
 * How a turn ended, the start of the agent's last reply in it where told, and `at`, when
 * that end was reported, which tells it from any other. `recorded` says only the
 * session's records told it, whose hook may yet come and say more of the same end.
 */
export type LastTurn = {
  readonly outcome: "completed" | "failed" | "interrupted" | "unknown"
  readonly reply: string | null
  readonly at: number
  readonly recorded: boolean
  /** Set while the person's Escape is the only word on how the turn ended. */
  readonly escaped?: Escape
  /** A failed turn's error as its harness said it. */
  readonly error?: string
  /** Its harness said the turn failed on a usage limit. */
  readonly limited?: true
  /** The usage-limit window this end ran into; see `limitOf`. Kept once set. */
  readonly limit?: {
    readonly minutes: number | null
    readonly resetsAt: number
    readonly scope?: string
  }
  /** `limit` was picked as the most-used window, none shown used up yet; one that is replaces it. */
  readonly guessed?: true
  /**
   * The files its turn wrote: as `Activity.files` held them at its end, and any a later
   * report timestamped in the turn adds, until a new turn starts.
   */
  readonly files: readonly string[]
  /** When its turn started, which tells a file written in it from an older one. */
  readonly from: number
}

type TurnEnded = Extract<ActivityEvent, { type: "turn-ended" }>

/**
 * The person's Escape, at `key`, ended the turn that started at `from`, and its harness may
 * not have taken the key: a reply that reached it first finishes the turn, which fires a
 * Stop (and Claude Code's and Codex's fires too when they took the key just after the
 * reply, their records then telling the interruption). `held` is the Stop that came since,
 * waiting for the harness to say more; `stop` is when the hook of the Stop that ended the
 * turn started, held or settled, which a continuation of it names. `settled` says the turn
 * was taken as completed, which a record of its interruption told within the window still
 * corrects.
 */
type Escape = {
  readonly from: number
  readonly key: number
  readonly held: TurnEnded | null
  readonly stop: number | null
  readonly settled: boolean
}

/**
 * How long after the person's Escape the harness has to say how the turn ended: Claude
 * Code and Codex record the interruption, or the finish, within about half a second
 * (probed, dev-docs/harness-coverage.md). Past it, a Stop held since is the end, and without
 * one the Escape stands.
 */
export const escapeVerdictMs = 1500

/**
 * How long past `escapeVerdictMs` a harness that fires no Stop for a reply it kept has to
 * draw its word that the Escape stopped the turn (Antigravity on Windows), which a loaded
 * machine may draw after the reply, not with it: a screen that shows the reply alone is
 * read again for this long before the reply is taken as having won.
 */
export const escapeScreenMs = 1000

/**
 * How long before the hook that bound a session another hook the harness fired with it
 * may have started, in milliseconds: Antigravity fires its status line and a model call's
 * PreInvocation at once, and either may start, and be heard, first. A newly bound
 * session's activity takes facts from that long before the binding's hook fired (its
 * `firedAt`, on Windows its shell's start): each fact is compared by its relay's start,
 * never earlier than its own firing, so one fired with the binding is kept, however long
 * its own shell took to start. The relays' starts alone can't tell: two hooks fired
 * together start their own cmd or PowerShell, and under load their relays start well over
 * 250 ms apart. On CI (2026-10-11, Windows) the
 * PreInvocation that started a session's first turn had started 5 µs, and once 1.4 ms,
 * before the status line that bound the session, was heard after it, and was dropped as
 * older than the binding, with every fact after it: the turn never showed.
 */
const boundTogetherMs = 250

/** When a session bound by `bound`, a hook's fact, takes facts from (see `boundTogetherMs`). */
export const boundSince = (bound: {
  readonly startedAt: number
  readonly firedAt?: number
}): number => (bound.firedAt ?? bound.startedAt) - boundTogetherMs

/** A freshly bound agent waits for its first prompt. */
export const started = (at: number, wakes = true, records = true): Activity => ({
  state: "idle",
  pending: [],
  subagents: [],
  ended: [],
  interrupted: null,
  planning: false,
  planningAt: at,
  reviewer: false,
  reviewerAt: Number.NEGATIVE_INFINITY,
  plans: [],
  turnAt: at,
  idled: false,
  background: null,
  tasks: [],
  wake: null,
  wakeId: null,
  waits: null,
  shells: [],
  outputs: [],
  running: 0,
  wakes,
  records,
  turn: null,
  continued: false,
  skips: 0,
  listed: false,
  files: [],
  wrote: null,
  wordsAt: null,
  lastTurn: null,
})

/**
 * What a turn's end leaves the agent waiting on: what its harness `said`, else the
 * subagents still running where their end wakes it; null for nothing.
 */
const waiting = (
  { wakes }: Activity,
  subagents: readonly Subagent[],
  said?: Background,
): Background | null => {
  return counted(said ?? { agents: wakes ? subagents.length : 0, tasks: 0 })
}

/** Work left running, or null for none: nothing counted, and no more said to run. */
const counted = (background: Background): Background | null =>
  background.agents + background.tasks > 0 || background.more ? background : null

/**
 * What a turn's end waits on, however it ended, as Claude Code wakes the agent all the same: the jobs it left running that end by themselves,
 * and the wake-up it set. A job runs for ever when it is no Monitor on a timeout and its
 * command is a server or a watch mode (see `endless`), or a Monitor told to persist.
 */
const waitsOn = (
  activity: Activity,
  jobs: Background["jobs"] | undefined,
  endedAt: number,
): Waiting | null => {
  // An end that lists none (an Escape, a record of the Stop) leaves the jobs of the turn
  // before it running, as they do.
  if (jobs === undefined) {
    const kept = activity.waits?.jobs ?? []
    return kept.length > 0 || activity.wake ? { jobs: kept, wake: activity.wake } : null
  }
  const waited = jobs.flatMap(({ id, description, command }) => {
    const task = activity.tasks.find((each) => each.id === id)
    if (task?.persistent || (!task?.until && endless(command))) return []
    return [{ id, description, command, since: task?.at ?? endedAt, until: task?.until ?? null }]
  })
  const { wake } = activity
  return waited.length > 0 || wake ? { jobs: waited.slice(0, agentLimits.jobs), wake } : null
}

/** What a turn's start leaves of what the last one waited on: its jobs. */
const carried = (waits: Waiting | null): Waiting | null =>
  waits && waits.jobs.length > 0 ? { jobs: waits.jobs, wake: null } : null

const end = (ended: Activity["ended"], ids: readonly string[], at: number): Activity["ended"] =>
  [...ended.filter(({ id }) => !ids.includes(id)), ...ids.map((id) => ({ id, at }))].slice(
    -maxEnded,
  )

// When the subagent last stopped, if it did.
const endOf = (ended: Activity["ended"], actor: string): number | undefined =>
  ended.find(({ id }) => id === actor)?.at

// Whether there is room for one more subagent: the protocol's limit is more than any agent
// runs at once, so a runaway harness cannot grow the summary.
const room = (subagents: readonly Subagent[]): boolean => subagents.length < agentLimits.subagents

/**
 * Whether a subagent may start running at `startedAt`: not running already, room for it,
 * and no later stop of it, nor the interrupted turn that ended it, says it is over.
 */
const startable = (
  { subagents, ended, interrupted }: Activity,
  id: string,
  startedAt: number,
): boolean =>
  id.length <= agentLimits.name &&
  room(subagents) &&
  !subagents.some((subagent) => subagent.id === id) &&
  startedAt >= (endOf(ended, id) ?? Number.NEGATIVE_INFINITY) &&
  !(interrupted && startedAt >= interrupted.from && startedAt < interrupted.to)

/** Whether an event belongs to the bound session, from its own process where known. */
export const bound = (
  binding: Binding,
  event: Pick<ActivityEvent, "agent" | "sessionId" | "instance">,
): boolean =>
  binding.agent === event.agent &&
  binding.sessionId === event.sessionId &&
  (binding.instance === null || event.instance === null || binding.instance === event.instance)

/**
 * The index of the request a result resolves: its own call, or loosely the actor's oldest,
 * asked no earlier than the result's floor where it names one. A result's hook starts after
 * its request's, so one that started before resolves an earlier ask of the same call, never
 * this one.
 */
const resolved = (
  pending: readonly Request[],
  event: Extract<ActivityEvent, { type: "attention-resolved" }>,
): number => {
  const asked = (request: Request) => event.startedAt >= request.askedAt
  const exact = pending.findIndex(
    (request) => request.requestId === event.requestId && asked(request),
  )
  if (exact >= 0 || !event.loose) return exact
  return pending.findIndex((request) => loosely(request, event))
}

/** Whether a loose result may be the request's: its actor's and tool's, asked in its time. */
const loosely = (
  request: Request,
  event: Extract<ActivityEvent, { type: "attention-resolved" }>,
): boolean =>
  request.actor === event.actor &&
  request.toolName === event.toolName &&
  request.askedAt >= (event.since ?? Number.NEGATIVE_INFINITY) &&
  request.askedAt <= event.startedAt

/**
 * The requests a root turn's start or end leaves waiting: a running subagent's, as a
 * background one's outlives the turn; a detached one, which asked without waiting on any
 * turn; and one only the screen tells, which lasts as long as its screen shows it, whatever
 * the turns (its dialogs' reading clears it once the screen is still without it), as Codex
 * draws a spawned agent's MCP form in its root's screen, under the root's turns. The root's
 * own, and those of a subagent no longer running, are settled.
 */
const outliving = (
  pending: readonly Request[],
  subagents: readonly Subagent[],
): readonly Request[] =>
  pending.filter(
    ({ actor, detached, screen }) =>
      detached === true ||
      screen === true ||
      (actor !== null && subagents.some(({ id }) => id === actor)),
  )

/**
 * The request with the parts at `indices` answered too, or undefined once every part is:
 * it is settled then. A request asked in no parts is settled by any answer.
 */
const answering = (request: Request, indices: readonly number[]): Request | undefined => {
  const { parts } = request
  if (!parts) return undefined
  const answered = [
    ...new Set([
      ...(request.answered ?? []),
      ...indices.filter((index) => Number.isInteger(index) && index >= 0 && index < parts.length),
    ]),
  ].toSorted((a, b) => a - b)
  return answered.length >= parts.length ? undefined : { ...request, answered }
}

/**
 * The requests left once the person's prompt comes with no turn running. One that quotes
 * questions (`answers`) answers those parts of the detached requests, and the detached
 * requests asked before the last it answers go too: Codex shows none of them in the turn
 * the prompt starts, and a question asked after them may be one that replaced them, as
 * when Codex asked again before an answer came (seen 2026-12-17, 0.178.0). Those asked
 * after it stay, to be answered in turn. Any other prompt is the person's next word, after
 * which nothing detached is answered any more: its harness drops such questions at its
 * turn's end, so they all go.
 */
const afterPrompt = (
  pending: readonly Request[],
  answers: readonly string[] | undefined,
): readonly Request[] => {
  if (!answers?.length) return pending.filter(({ detached }) => detached !== true)
  const quotedIn = (request: Request): readonly number[] =>
    (request.parts ?? []).flatMap((part, index) =>
      answers.some((answer) => cut(answer, agentLimits.name) === part) ? [index] : [],
    )
  const quoted = pending.filter(
    (request) => request.detached === true && quotedIn(request).length > 0,
  )
  // Nothing it quotes is asked here: it answers nothing, and leaves them all.
  if (quoted.length === 0) return pending
  const last = Math.max(...quoted.map(({ askedAt }) => askedAt))
  return pending.flatMap((request) => {
    if (!request.detached) return [request]
    const indices = quotedIn(request)
    if (indices.length > 0) {
      const left = answering(request, indices)
      return left ? [left] : []
    }
    return request.askedAt < last ? [] : [request]
  })
}

/** How long after its hook started a detached request may take to show, on a loaded machine. */
const shownMs = 1_000

/**
 * The requests left once the person's prompt goes into the running turn: the detached ones
 * asked before their Enter go, as Codex drops them then, answered by it or not (its panel
 * is gone and its key opens nothing), and shows only those asked since (probed 2026-12-26,
 * 0.180.0). With no Enter known, nothing says which came first, and all stay; so does one
 * asked a moment before it, as Codex shows a question only once its hook has run.
 */
const afterSteer = (
  pending: readonly Request[],
  enteredAt: number | undefined,
): readonly Request[] =>
  enteredAt === undefined
    ? pending
    : pending.filter(({ detached, askedAt }) => detached !== true || askedAt + shownMs > enteredAt)

/**
 * The requests that wait on the person: all but those the harness's reviewer decides now,
 * which ask them nothing (see `Request.reviewing`).
 */
export const asking = (pending: readonly Request[] | undefined): readonly Request[] =>
  (pending ?? []).filter(({ reviewing }) => reviewing !== true)

/**
 * The requests that keep the agent from taking a prompt or a message: all those that wait on
 * the person but the detached ones, which ask without waiting and leave its prompt free.
 */
export const blocking = (pending: readonly Request[] | undefined): readonly Request[] =>
  asking(pending).filter(({ detached }) => detached !== true)

/**
 * The requests in the order the person meets them: those that hold the agent first, then
 * the detached ones, each oldest first. A detached request lasts past its turn, and would
 * otherwise stand ahead of the approval that holds the agent now.
 */
export const ordered = (pending: readonly Request[]): readonly Request[] => [
  ...blocking(pending),
  ...asking(pending).filter(({ detached }) => detached === true),
]

/** The files with `path` added, once each and at most `maxTurnFiles`; undefined where unchanged. */
const withFile = (files: readonly string[], path: string): readonly string[] | undefined =>
  path.length === 0 ||
  path.length > maxTurnFilePath ||
  files.length >= maxTurnFiles ||
  files.includes(path)
    ? undefined
    : [...files, path]

/**
 * The turn's end as the activity takes it, for a root turn still running or one an Escape
 * ended before its harness said more.
 */
const turnEnded = (activity: Activity, event: TurnEnded): Activity | undefined => {
  // Its records end only the turn still running, its own where they name one, and
  // leave its fence where it was, so the hook's own Stop, should it come after all,
  // still says what the turn left. One naming no turn may be of a Stop Novadeck
  // continued, whose continuation runs on: it is used up instead.
  const { recorded, turn: named } = event
  if (
    recorded &&
    (activity.state !== "working" || (named && activity.turn && named !== activity.turn))
  )
    return undefined
  // The hook's own Stop after its records ended the turn says more of that end.
  const again = activity.state === "idle" && activity.lastTurn?.recorded === true && !recorded
  const before = again && activity.lastTurn!.outcome === event.outcome ? activity.lastTurn : null
  const error =
    event.outcome === "failed"
      ? (event.error && cut(event.error, maxTurnError)) || before?.error
      : undefined
  const limited = event.outcome === "failed" && (event.limited || before?.limited)
  const turn = {
    state: "idle",
    turnAt: recorded ? activity.turnAt : event.startedAt,
    idled: false,
    continued: false,
    listed: false,
    running: 0,
    waits: waitsOn(
      activity,
      event.background ? (event.background.jobs ?? []) : undefined,
      event.startedAt,
    ),
    lastTurn: {
      outcome: event.outcome,
      reply: event.reply ?? null,
      // The hook's own Stop after its records ended the turn says more of that end.
      at:
        activity.state === "idle" && activity.lastTurn?.recorded && !recorded
          ? activity.lastTurn.at
          : event.startedAt,
      recorded: recorded === true,
      // The error and limit either way of telling told, and the window latched.
      ...(error && { error }),
      ...(limited && { limited: true as const }),
      ...(before?.limit && { limit: before.limit }),
      ...(before?.guessed && { guessed: true as const }),
      files: activity.files,
      from: before?.from ?? activity.turnAt,
    },
  } as const
  if (event.outcome !== "interrupted" || event.keepsSubagents)
    return {
      ...activity,
      ...turn,
      pending: outliving(activity.pending, activity.subagents),
      background: waiting(activity, activity.subagents, event.background),
    }
  const stopped = activity.subagents.filter(({ startedAt }) => startedAt >= activity.turnAt)
  const subagents = activity.subagents.filter((subagent) => !stopped.includes(subagent))
  return {
    ...activity,
    ...turn,
    background: waiting(activity, subagents, event.background),
    // The subagents it ended wait on the person no longer.
    pending: outliving(activity.pending, subagents),
    subagents,
    ended: end(
      activity.ended,
      stopped.map(({ id }) => id),
      event.startedAt,
    ),
    // A second interrupt of the same turn widens the span rather than replacing it.
    interrupted: {
      from:
        activity.interrupted?.to === activity.turnAt ? activity.interrupted.from : activity.turnAt,
      to: event.startedAt,
    },
  }
}

/** The activity once the harness has said how the Escaped turn ended: the marker goes. */
const confirmed = (activity: Activity): Activity => {
  const { escaped: _, ...lastTurn } = activity.lastTurn!
  return { ...activity, lastTurn }
}

/**
 * A turn's end for the Escaped turn, as `turnEnded` takes it, at a time after the last
 * turn's end, which tells it from the one it replaces. A record of it is taken as for the
 * turn still running, as it ended it.
 */
const ending = (activity: Activity, event: TurnEnded): Activity | undefined =>
  turnEnded(event.recorded ? { ...confirmed(activity), state: "working" } : confirmed(activity), {
    ...event,
    startedAt: Math.max(event.startedAt, activity.lastTurn!.at + 1),
  })

/**
 * A turn the person's Escape ended that its harness finished all the same: the end it
 * reported, kept as a correction's due should the harness yet record the interruption.
 */
const finished = (activity: Activity, escaped: Escape, event: TurnEnded): Activity | undefined => {
  const next = ending(activity, { ...event, outcome: "completed" })
  const stop = event.recorded ? escaped.stop : event.startedAt
  return (
    next && {
      ...next,
      lastTurn: { ...next.lastTurn!, escaped: { ...escaped, held: null, stop, settled: true } },
    }
  )
}

/**
 * A turn's end told after the person's Escape ended it, for the turn the Escape ended
 * only. A turn taken as completed is corrected by its harness's record of the interruption
 * within the window. Otherwise the harness's interruption stands as the Escape said, and a
 * finish counts once the harness has said nothing more: its own record of it settles it at
 * once, as does the Stop of a harness with no other word (`Harness.records`), while a Stop
 * hook alone waits for the interruption its harness may still record, and for the window
 * to pass (`turn-escape-lapsed`). Undefined where it changes nothing, null where the end is
 * for the normal rules.
 */
const afterEscape = (
  activity: Activity,
  escaped: Escape,
  event: TurnEnded,
): Activity | undefined | null => {
  if (event.outcome === "failed") return null
  const other = event.turn && activity.turn && event.turn !== activity.turn
  if (escaped.settled) {
    // Only the turn's own interruption, near the key, corrects what the Stop said.
    return event.outcome === "interrupted" &&
      !other &&
      event.startedAt >= escaped.from &&
      event.startedAt <= escaped.key + escapeVerdictMs
      ? ending(activity, event)
      : null
  }
  if (event.startedAt < escaped.from || other) return undefined
  if (event.outcome === "interrupted") {
    // Its record names the Escape's own end; a hook's end older than the key, too.
    return event.recorded || event.startedAt < activity.turnAt ? confirmed(activity) : null
  }
  if (event.recorded || !activity.records) return finished(activity, escaped, escaped.held ?? event)
  return {
    ...activity,
    lastTurn: {
      ...activity.lastTurn!,
      escaped: { ...escaped, held: event, stop: event.startedAt },
    },
  }
}

/**
 * Novadeck continued the Stop that ended the Escaped turn, held or settled: the turn goes
 * on from that Stop, as if the Escape had not come between.
 */
const continuedAfterEscape = (activity: Activity, escaped: Escape): Activity | undefined => {
  const { held, stop } = escaped
  if (stop === null) return undefined
  const ended = held
    ? turnEnded(confirmed(activity), held)
    : { ...confirmed(activity), turnAt: stop }
  return ended
}

/**
 * The activity after an event, or undefined when it changes nothing: another session's,
 * or from a turn already over. A root turn's start or end settles the root's own requests
 * still waiting: no harness ends a root turn normally while its own dialog waits, a
 * denial ends it abnormally, and one answered with no report, as another hook's denial,
 * would otherwise wait forever. A detached request answers to no turn either: its own
 * results, or the person's prompt once none runs, settle it. A running subagent's requests
 * answer to no root turn: each waits for its own resolution, its turn's abort or its stop. An interrupted turn ends the
 * subagents it started, which report no stop then; a background one from an earlier turn
 * runs on.
 */
export const apply = (
  activity: Activity,
  binding: Binding,
  event: ActivityEvent,
): Activity | undefined => {
  if (!bound(binding, event)) return undefined
  switch (event.type) {
    case "plan-observed": {
      const { actor, plan: source, startedAt: at } = event
      const index = activity.plans.findIndex((plan) => plan.actor === actor)
      const next = { actor, source, at }
      // An actor's plan keeps its place.
      if (index >= 0)
        return activity.plans[index]!.at > at
          ? undefined
          : { ...activity, plans: activity.plans.toSpliced(index, 1, next) }
      // Full, the oldest subagent's plan makes room.
      const evicted =
        activity.plans.length < maxPlans
          ? -1
          : activity.plans.reduce(
              (oldest, plan, position, plans) =>
                plan.actor !== null && (oldest < 0 || plan.at < plans[oldest]!.at)
                  ? position
                  : oldest,
              -1,
            )
      if (activity.plans.length >= maxPlans && evicted < 0) return undefined
      const kept = evicted < 0 ? activity.plans : activity.plans.toSpliced(evicted, 1)
      return { ...activity, plans: [...kept, next] }
    }
    case "file-touched": {
      // A file written in the turn that just ended, told after its Stop (a rollout read
      // late, a subagent running on), joins that turn's files.
      const { lastTurn } = activity
      if (activity.state === "idle" && lastTurn && event.startedAt >= lastTurn.from) {
        const files = withFile(lastTurn.files, event.path)
        return files && { ...activity, lastTurn: { ...lastTurn, files } }
      }
      // Older than the running turn's start, it is some other turn's.
      if (activity.state !== "working" || event.startedAt < activity.turnAt) return undefined
      // A write that landed settles the permission that asked to write it (its `writes`)
      // where no hook does, as Codex fires no PostToolUse for a patch it ran through its
      // shell, and its rollout names the file (probed 2026-10-15, 0.159.3). Left pending,
      // that request would sit ahead of the next, the one on screen. Only a request already
      // asked qualifies, the latest of them: the write follows the approval just before it.
      const asked = event.settles
        ? activity.pending.reduce(
            (found, each, index) =>
              each.actor === event.actor &&
              each.askedAt <= event.startedAt &&
              asksToWrite(each, event.path) &&
              (found < 0 || each.askedAt >= activity.pending[found]!.askedAt)
                ? index
                : found,
            -1,
          )
        : -1
      const pending = asked < 0 ? activity.pending : activity.pending.toSpliced(asked, 1)
      const files = withFile(activity.files, event.path)
      const wrote =
        event.path.length > 0 && event.path.length <= maxTurnFilePath ? event.path : null
      if (!files && asked < 0 && (!wrote || wrote === activity.wrote)) return undefined
      return {
        ...activity,
        pending,
        files: files ?? activity.files,
        wrote: wrote ?? activity.wrote,
      }
    }
    case "words-written":
      // Only the running turn's own words: older than its start, they are some other turn's.
      if (
        activity.state !== "working" ||
        event.startedAt < activity.turnAt ||
        event.startedAt <= (activity.wordsAt ?? Number.NEGATIVE_INFINITY)
      )
        return undefined
      return { ...activity, wordsAt: event.startedAt }
    case "tool-called":
      // Counted by the messaging loop guard alone: it changes nothing here.
      return undefined
    case "task-started": {
      // Remembered across turns: the Stop that lists it may be a later turn's.
      const { id, startedAt: at, until, persistent } = event
      if (id.length > agentLimits.name || activity.tasks.some((task) => task.id === id))
        return undefined
      const task = { id, at, until, persistent: persistent === true }
      return { ...activity, tasks: [...activity.tasks, task].slice(-maxTasks) }
    }
    case "task-ended": {
      // In any state: a job done is no wait, nor is its wake-up once it has gone off.
      const { waits, wake, background } = activity
      const jobs = (waits?.jobs ?? []).filter(({ id }) => id !== event.id)
      const done = (waits?.jobs.length ?? 0) - jobs.length
      const goneOff = event.id === activity.wakeId
      const kept = goneOff ? null : (waits?.wake ?? null)
      // The tasks a Stop counted running are one fewer for a job it listed, a server it
      // left running too.
      const listed = background?.jobs?.find(({ id }) => id === event.id)
      if (done === 0 && !goneOff && !listed) return undefined
      const left =
        background && listed
          ? counted({
              ...background,
              tasks: Math.max(0, background.tasks - 1),
              jobs: background.jobs!.filter(({ id }) => id !== event.id),
            })
          : background
      return {
        ...activity,
        wake: goneOff ? null : wake,
        wakeId: goneOff ? null : activity.wakeId,
        background: left,
        waits: jobs.length > 0 || kept ? { jobs, wake: kept } : null,
      }
    }
    case "shell-started": {
      const held = activity.outputs.find(({ id }) => id === event.id)
      const shells = shellStarted(
        activity.shells,
        event.id,
        event.command,
        event.startedAt,
        held?.path,
      )
      if (shells === activity.shells) return undefined
      return {
        ...activity,
        shells,
        ...(held && { outputs: activity.outputs.filter((each) => each !== held) }),
      }
    }
    case "shell-output": {
      const { shells, held } = shellOutput(activity.shells, activity.outputs, event.id, event.path)
      return shells === activity.shells && held === activity.outputs
        ? undefined
        : { ...activity, shells, outputs: held }
    }
    case "shell-ended": {
      const shells = shellEnded(activity.shells, event.id, event.code, event.startedAt)
      return shells === activity.shells ? undefined : { ...activity, shells }
    }
    case "shells-listed": {
      const shells = shellsListed(activity.shells, event.ids, event.startedAt)
      return shells === activity.shells ? undefined : { ...activity, shells }
    }
    case "wake-scheduled":
      // Only the turn running sets one; a later one replaces it.
      if (activity.state !== "working" || event.startedAt < activity.turnAt) return undefined
      return {
        ...activity,
        wake: { at: event.at, reason: event.reason },
        wakeId: event.id,
      }
    case "mode-observed":
      if (event.startedAt < activity.planningAt) return undefined
      return { ...activity, planning: event.planning, planningAt: event.startedAt }
    case "reviewer-observed":
      return reviewerObserved(activity, event.automatic, event.startedAt)
    case "dialog-shown": {
      const shown = activity.pending.find(
        ({ requestId, reviewing }) => requestId === event.requestId && reviewing === true,
      )
      if (!shown) return undefined
      return {
        ...activity,
        pending: activity.pending.map((request) =>
          request === shown ? withReview(request, false) : request,
        ),
      }
    }
    case "subagent-started": {
      const { actor: id, startedAt } = event
      if (!startable(activity, id, startedAt)) return undefined
      const type = (event.actorType && cut(event.actorType, agentLimits.name)) ?? null
      return { ...activity, subagents: [...activity.subagents, { id, type, startedAt }] }
    }
    case "subagent-stopped": {
      const { subagents, ended } = activity
      const { actor, startedAt } = event
      const running = subagents.some(({ id }) => id === actor)
      if (actor.length > agentLimits.name || (!running && startedAt <= (endOf(ended, actor) ?? -1)))
        return undefined
      // A stop may arrive before its start: remembered, it keeps that start out. A
      // stopped subagent waits on the person no longer, whatever it asked.
      return {
        ...activity,
        pending: activity.pending.filter(
          (request) => request.actor !== actor || request.askedAt > startedAt,
        ),
        // A resumed run that started after this stop runs on.
        subagents: subagents.filter((each) => each.id !== actor || each.startedAt > startedAt),
        ended: end(ended, [actor], startedAt),
      }
    }
    case "subagents-listed": {
      // What its harness lists running is all that runs of what started before the list:
      // the rest ended unseen, as children stopped with their parent do. One that started
      // since, its start racing the list, runs on. One listed that isn't known to run runs,
      // as one wrongly taken to have ended at an interrupt, unless its end came after the
      // list was made.
      const { subagents: listed, startedAt } = event
      const ids = new Set(listed.map(({ id }) => id))
      const gone = activity.subagents
        .filter((each) => each.startedAt < startedAt && !ids.has(each.id))
        .map(({ id }) => id)
      const kept = activity.subagents.filter(({ id }) => !gone.includes(id))
      const found = listed
        .filter(({ id }) => id.length <= agentLimits.name)
        .filter(({ id }) => !kept.some((each) => each.id === id))
        .filter(({ id }) => (endOf(activity.ended, id) ?? Number.NEGATIVE_INFINITY) < startedAt)
        .slice(0, Math.max(0, agentLimits.subagents - kept.length))
        .map(({ id, type }) => ({
          id,
          type: (type && cut(type, agentLimits.name)) ?? null,
          startedAt,
        }))
      if (gone.length === 0 && found.length === 0) return undefined
      return {
        ...activity,
        pending: activity.pending.filter(
          (request) =>
            request.actor === null || !gone.includes(request.actor) || request.askedAt > startedAt,
        ),
        subagents: [...kept, ...found],
        ended: end(
          activity.ended.filter(({ id }) => !found.some((each) => each.id === id)),
          gone,
          startedAt,
        ),
      }
    }
    case "attention-resolved": {
      if (event.every === true) {
        // As below, the root's own results answer to its turns.
        if (event.actor === null && event.startedAt < activity.turnAt) return undefined
        const left = activity.pending.filter((request) => !loosely(request, event))
        return left.length === activity.pending.length ? undefined : { ...activity, pending: left }
      }
      const index = resolved(activity.pending, event)
      // A subagent's request outlives the root's turn, and so does its result; the root's
      // own results answer to its turns, but for a detached request's, which outlives them.
      const request = activity.pending[index]
      if (
        !request ||
        (event.startedAt < activity.turnAt && request.actor === null && !request.detached)
      )
        return undefined
      // A part's answer settles the request only once every part has one.
      const left =
        request.parts && event.part !== undefined ? answering(request, [event.part]) : undefined
      return {
        ...activity,
        pending: left
          ? activity.pending.toSpliced(index, 1, left)
          : activity.pending.toSpliced(index, 1),
      }
    }
    case "attention-requested": {
      // A subagent's request answers to no root turn, as its result doesn't. One not seen
      // running, as its start came before the binding or its harness reported its stop at
      // a turn's end (Codex), runs from its request on, unless it is known to be over.
      const { actor, startedAt } = event
      if (actor === null) break
      if (activity.subagents.some(({ id }) => id === actor)) return asked(activity, event)
      if (startable(activity, actor, startedAt)) {
        const next = asked(activity, event)
        const subagent = { id: actor, type: null, startedAt }
        return next && { ...next, subagents: [...next.subagents, subagent] }
      }
    }
  }
  // The record of a Stop Novadeck continued uses up its skip whenever it is read, even
  // once a later Stop has moved the fence past it, so no skip is left to eat a later end.
  if (event.type === "turn-ended" && event.recorded && !event.turn && activity.skips > 0)
    return { ...activity, skips: activity.skips - 1 }
  const escaped = activity.state === "idle" ? activity.lastTurn?.escaped : undefined
  if (escaped && event.type === "turn-ended") {
    const told = afterEscape(activity, escaped, event)
    if (told !== null) return told
  }
  if (escaped && event.type === "turn-continued" && event.startedAt === escaped.stop) {
    const ended = continuedAfterEscape(activity, escaped)
    return ended && apply(ended, binding, event)
  }
  if (event.startedAt < activity.turnAt) return undefined
  switch (event.type) {
    case "turn-started":
      return {
        ...activity,
        state: "working",
        // The person's prompt once no turn runs is their next word: what was asked without
        // waiting goes with the turn it was asked in, as its harness drops it then, or is
        // the answer itself. One into the running turn is so for what was asked before it.
        pending: outliving(
          event.cause !== "prompt"
            ? activity.pending
            : activity.state === "working"
              ? afterSteer(activity.pending, event.enteredAt)
              : afterPrompt(activity.pending, event.answers),
          activity.subagents,
        ),
        turnAt: event.startedAt,
        idled: false,
        background: null,
        wake: null,
        wakeId: null,
        // The jobs it waited on run on, but for the ones a task end has told done.
        waits: carried(activity.waits),
        running: 0,
        turn: event.turn ?? null,
        continued: false,
        skips: 0,
        // A call that resumes a turn (Antigravity's), even after an Escape ended it, or a
        // continuation, adds to its files.
        files:
          activity.state === "working"
            ? activity.files
            : event.cause === "call"
              ? (activity.lastTurn?.files ?? activity.files)
              : [],
        wrote: activity.state === "working" || event.cause === "call" ? activity.wrote : null,
        wordsAt: activity.state === "working" || event.cause === "call" ? activity.wordsAt : null,
        lastTurn: null,
      }
    case "turn-continued":
      // Only the Stop that just ended the turn; never one after a later fact. What it said
      // runs stays, should the continuation lapse.
      if (activity.state !== "idle" || event.startedAt !== activity.turnAt) return undefined
      return { ...activity, state: "working", continued: true, skips: activity.skips + 1 }
    case "turn-lapsed":
      // The continuation never came: the turn ended at its Stop after all.
      if (activity.state !== "working" || !activity.continued) return undefined
      return {
        ...activity,
        state: "idle",
        pending: outliving(activity.pending, activity.subagents),
        continued: false,
        running: 0,
      }
    case "turn-idle": {
      // Idle after the turn's Stop says nothing new of the turn; without one, the turn
      // ended abnormally. Newer than the Stop, it counts the subagents still running of
      // what that Stop left; what else that Stop said runs, as a command (Antigravity's),
      // which it never lists, stays.
      if (activity.state !== "working") {
        const { background } = activity
        const { agents } = event.background
        if (
          !background ||
          event.startedAt <= activity.turnAt ||
          (activity.listed && background.agents === agents)
        )
          return undefined
        return { ...activity, background: counted({ ...background, agents }), listed: true }
      }
      return {
        ...activity,
        state: "idle",
        pending: outliving(activity.pending, activity.subagents),
        turnAt: event.startedAt,
        idled: true,
        background: waiting(activity, activity.subagents, event.background),
        running: 0,
        listed: true,
        // An Escape or a refusal, which only an idle status line tells.
        lastTurn: {
          outcome: "unknown",
          reply: null,
          at: event.startedAt,
          recorded: false,
          files: activity.files,
          from: activity.turnAt,
        },
      }
    }
    case "turn-escaped":
      // The turn may be over, as delivery takes it: idle, its requests settled, until a
      // later hook moves it on. No working status line resumes it.
      if (activity.state !== "working") return undefined
      return {
        ...activity,
        state: "idle",
        pending: outliving(activity.pending, activity.subagents),
        turnAt: event.startedAt,
        idled: false,
        background: waiting(activity, activity.subagents),
        running: 0,
        lastTurn: {
          outcome: "interrupted",
          reply: null,
          at: event.startedAt,
          recorded: false,
          files: activity.files,
          from: activity.turnAt,
          escaped: {
            from: activity.turnAt,
            key: event.startedAt,
            held: null,
            stop: null,
            settled: false,
          },
        },
      }
    case "turn-working": {
      // Working after the idle that ended its turn, and newer than it: that idle was stale,
      // and the turn goes on. After a Stop it says nothing new. The turn's fence stays at the
      // idle, so a Stop whose hook started before this snapshot still ends it. Within a
      // running turn it only tells how many subagents run, newer than the turn's start by
      // the fence above; one that comes late, after a Stop, is ignored with the rest.
      const running = event.running ?? 0
      if (activity.state === "working")
        return activity.running === running ? undefined : { ...activity, running }
      if (activity.state !== "idle" || !activity.idled || event.startedAt <= activity.turnAt)
        return undefined
      return { ...activity, state: "working", idled: false, running }
    }
    case "turn-ended":
      return turnEnded(activity, event)
    case "turn-escape-lapsed": {
      // The window passed: the Stop held since is the end, else a reply its transcript
      // holds, else the Escape stands.
      const { lastTurn } = activity
      if (
        activity.state !== "idle" ||
        !lastTurn?.escaped ||
        lastTurn.escaped.settled ||
        lastTurn.escaped.key !== event.startedAt
      )
        return undefined
      const { held } = lastTurn.escaped
      if (held) return finished(activity, lastTurn.escaped, held)
      if (event.reply === undefined) return confirmed(activity)
      // The reply came before the key took, though no Stop said so.
      return finished(activity, lastTurn.escaped, {
        type: "turn-ended",
        agent: event.agent,
        sessionId: event.sessionId,
        instance: event.instance,
        startedAt: event.startedAt,
        outcome: "completed",
        reply: event.reply,
      })
    }
    case "attention-requested":
      return asked(activity, event)
  }
}

/**
 * The activity once a request is asked, or undefined when it asks nothing new. Requests
 * arrive in any order, and a subagent's parallel calls may show several dialogs at once,
 * so none settles another: a subagent's waits for its own result, its turn's abort or its
 * stop, as one answered with no report must (a denial); the root's, for the turn's end.
 */
const asked = (
  activity: Activity,
  event: Extract<ActivityEvent, { type: "attention-requested" }>,
): Activity | undefined => {
  if (activity.pending.some(({ requestId }) => requestId === event.requestId)) return undefined
  // One only a turn asks, shown while none runs, is a stale snapshot of the turn a Stop
  // ended: a turn running, or one a working resumed, is the only one it can be.
  if (event.midTurn === true && activity.state !== "working") return undefined
  const { requestId, actor, toolName, kind, subject, choices, startedAt } = event
  // Asked by a subagent before it stopped, it waits on the person no longer.
  const stopped = actor === null ? undefined : endOf(activity.ended, actor)
  if (stopped !== undefined && startedAt < stopped) return undefined
  // An actor shows one plan for review at a time: a revised one replaces it.
  const kept = activity.pending.filter(
    (each) => kind !== "plan" || each.kind !== "plan" || each.actor !== actor,
  )
  return {
    ...activity,
    // The root asks only while its turn runs; a subagent's request, as a background one
    // asks after the root's Stop, neither starts nor resumes the root's turn.
    // A request only the screen tells, as Codex's plan prompt after its Stop, resumes nothing.
    ...(actor === null && event.screen !== true && { state: "working" }),
    pending: [
      ...kept,
      {
        requestId,
        actor,
        toolName,
        kind,
        subject,
        choices,
        ...(event.input !== undefined && { input: event.input }),
        ...(event.cwd !== undefined && { cwd: event.cwd }),
        ...(event.writes !== undefined && { writes: event.writes }),
        ...(event.screen === true && { screen: true as const }),
        ...(event.detached === true && { detached: true as const }),
        ...(event.reviewable === true && { reviewable: true as const }),
        ...(event.reviewable === true && activity.reviewer && { reviewing: true as const }),
        ...(event.parts && {
          parts: event.parts.slice(0, maxParts).map((part) => cut(part, agentLimits.name)),
        }),
        askedAt: startedAt,
      },
    ],
  }
}

/** The request as its harness's reviewer decides it, or no longer does. */
const withReview = (request: Request, reviewing: boolean): Request => {
  const { reviewing: _, ...rest } = request
  return reviewing ? { ...rest, reviewing: true } : rest
}

/**
 * The activity once the harness's records say who decides its reviewable requests from `at`
 * on, or undefined for nothing new. A request asked since is the new reviewer's, as its hook
 * may come before the records it was asked under are read; one asked before stays with the
 * one it was asked under, as its dialog shows or doesn't by then.
 */
const reviewerObserved = (
  activity: Activity,
  automatic: boolean,
  at: number,
): Activity | undefined => {
  if (at < activity.reviewerAt) return undefined
  const pending = activity.pending.map((request) =>
    request.reviewable === true &&
    request.askedAt >= at &&
    (request.reviewing === true) !== automatic
      ? withReview(request, automatic)
      : request,
  )
  return { ...activity, reviewer: automatic, reviewerAt: at, pending }
}

/**
 * The activity with the usage-limit window its last turn ran into, once none runs and the
 * turn has none yet; undefined otherwise.
 */
export const withLimit = (
  activity: Activity,
  limit: {
    readonly minutes: number | null
    readonly resetsAt: number
    readonly scope?: string
    readonly spent: boolean
  },
): Activity | undefined => {
  const { lastTurn } = activity
  if (activity.state === "working" || !lastTurn || (lastTurn.limit && !lastTurn.guessed))
    return undefined
  const { guessed: _, ...kept } = lastTurn
  return {
    ...activity,
    lastTurn: {
      ...kept,
      limit: {
        minutes: limit.minutes,
        resetsAt: limit.resetsAt,
        ...(limit.scope !== undefined && { scope: limit.scope }),
      },
      ...(!limit.spent && { guessed: true as const }),
    },
  }
}

/**
 * The activity as clients see it: working while its turn runs, and after it while
 * subagents it left running, which wake it once done, run on: work its Stop says only
 * exists counts as one until a status line has counted them. Other work it left running,
 * as a command, shows in `background`, but never keeps it working: a dev server may run
 * for ever. How its latest turn ended shows once none runs, a continued one included.
 * `background` shows what the ended turn left running, and while it runs, the subagents a
 * status line counts running.
 */
export const summary = ({
  state,
  pending,
  subagents,
  planning,
  background,
  waits,
  shells,
  running,
  listed,
  wrote,
  wordsAt,
  lastTurn,
}: Activity): AgentActivity => {
  // Those its harness's reviewer decides now ask the person nothing.
  const answerable = asking(pending)
  const detached = answerable.length - blocking(answerable).length
  const working =
    state === "working" ||
    (background !== null && (background.agents > 0 || (background.more === true && !listed)))
  return {
    state: working ? "working" : "idle",
    // While its turn runs, only the subagents its status line counts running.
    background:
      state === "working"
        ? running > 0
          ? { agents: running, tasks: 0 }
          : null
        : !background
          ? null
          : { agents: background.agents, tasks: background.tasks },
    planning,
    // Waiting is for an agent with nothing to do but be woken: not while its turn, or
    // subagents it left, run.
    waiting: working ? null : waits,
    attention: {
      pending: answerable.length,
      kind: ordered(pending)[0]?.kind ?? null,
      ...(detached > 0 && { detached }),
    },
    ...shellsOf(shells),
    subagents: subagents.map(({ id, type }) => ({ id: subagentRef(id), type })),
    // Only while its turn itself runs, not while subagents it left do.
    ...(state === "working" && wrote !== null && { wrote }),
    ...(state === "working" && wordsAt !== null && { wordsAt }),
    lastTurn:
      state === "working" || !lastTurn
        ? null
        : {
            outcome: lastTurn.outcome,
            reply: lastTurn.reply,
            at: lastTurn.at,
            error: lastTurn.error ?? null,
            limit: lastTurn.limit ?? null,
            files: [...lastTurn.files],
            ...(lastTurn.limited && { limited: true as const }),
          },
  }
}

/**
 * The activity a terminal's summary shows: its agent's, with each card the shipping gate holds
 * open there as one more request waiting on the person. A card asks without waiting, as
 * `request_permit` answers at once and the agent's turn may end while it stays open.
 */
export const withCards = (activity: AgentActivity, cards: number): AgentActivity =>
  cards === 0
    ? activity
    : {
        ...activity,
        attention: {
          pending: activity.attention.pending + cards,
          kind: activity.attention.kind ?? "permission",
          detached: (activity.attention.detached ?? 0) + cards,
        },
      }

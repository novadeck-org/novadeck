import type { KeyKind } from "@novadeck/tui-input"

/**
 * How a terminal's agent can take a message now, one state machine per terminal (see
 * dev-docs/agent-messaging.md, "States"). Every terminal with an agent is in one state at
 * all times, derived from what its harness and its person did, so the prompt's emptiness
 * is known before any message arrives. A Settled terminal, or a Ready one (the agent's own
 * prompt shows, with no turn yet: a new session its harness announced there, or none yet
 * where the harness starts one only with the first prompt), is rung by the doorbell
 * (`messaging/doorbell.ts`) and is Ringing, with its ring's nonce, until a doorbell
 * prompt with that nonce confirms it or the ring fails; a Fresh (bound, but nothing
 * shows its prompt is up), Drafting (person busy) or Unknown one is rung too once its
 * screen shows the agent's own box empty and calm (the `emptied` event, from the
 * doorbell's look), and otherwise waits for its next root prompt; so is a Working one
 * waiting only on its background work, where its harness's box takes a prompt then.
 *
 * Working has three phases: a root `turn` running; `continuing`, after a Stop Novadeck
 * continued, until the continuation's first prompt; and `background`, when only work a
 * turn started still runs after its Stop: subagents (Claude Code's, Antigravity's, which
 * its Stop says only that something runs until its status line counts them), never a
 * command alone, which may run for ever. Only in a turn, or continuing, is the person's Enter a prompt their harness
 * queues; in the background it submits one at once. A turn keeps `turnAt`, as the
 * agent's activity does (`harnesses/activity.ts`), so an idle status line older than it
 * belongs to a turn already over.
 *
 * Whether the prompt is untouched (`box`) is decided here, from the person's keys and the
 * turns that follow them; only a draft kept by doubt alone (`Box.doubted`) is settled by
 * the screen, which the terminal manager reads and reports as `emptied`.
 */
export type Delivery = Counts &
  (
    | { readonly state: "unbound" | "fresh" }
    | {
        readonly state: "drafting"
        /** When the last turn completed, if only its uncertain box prevents Settled. */
        readonly completedAt?: number
      }
    | {
        readonly state: "unknown"
        /**
         * When the hook of the idle status line that ended the turn started, where one did
         * (Antigravity's): a working one newer than it resumes the turn.
         */
        readonly idledAt?: number
        /** When the person's Escape that may have cancelled the turn came, where one did. */
        readonly escapedAt?: number
      }
    | { readonly state: "settled" | "ready"; readonly since: number }
    | {
        readonly state: "working"
        readonly phase: "turn"
        /**
         * When the hook of the turn's latest start or model call started, or of the idle
         * status line a working one resumed it after: an idle whose hook started before
         * it was drawn before the turn, and ends nothing.
         */
        readonly turnAt: number
      }
    | {
        readonly state: "working"
        readonly phase: "continuing"
        /** When the hook of the Stop Novadeck continued started, where it was told. */
        readonly stoppedAt?: number
      }
    | { readonly state: "working"; readonly phase: "background" }
    | {
        readonly state: "ringing"
        readonly nonce: string
        readonly touched: boolean
        /** Whether it rings a prompt shown with no session bound, which its own prompt binds. */
        readonly opening: boolean
      }
  )

/**
 * What Novadeck knows of the agent's input box, from the person's keys (see
 * dev-docs/agent-messaging.md, "What counts"). It errs toward a draft.
 */
type Box = {
  /**
   * Whether the prompt is known empty: since the session bound (with nothing typed since
   * the Enter before it) or the person's last confirmed submission, they typed nothing
   * there.
   */
  readonly empty: boolean
  /** Whether the person submitted a prompt during the running turn, which their harness queues. */
  readonly queuing: boolean
  /** When the person's Enter that set `queuing` came; null when its time is unknown. */
  readonly queuingSince: number | null
  /**
   * When the person last pressed their harness's queue key (`queueKey`, Codex's Tab), which
   * holds a prompt for the turn's end rather than steering it into the running turn; null
   * if never. One since `queuingSince` keeps a prompt queued past a steered one (`steered`).
   */
  readonly queueKeyedAt: number | null
  /**
   * When the person's last bare Enter came, outside a request, until a root prompt uses it
   * up; null once a key whose time is unknown came after it.
   */
  readonly enteredAt: number | null
  /**
   * When the person's first key after that Enter came, if one did: a prompt whose hook
   * started before it may still be theirs, one that started after it is not.
   */
  readonly typedAt: number | null
  /**
   * When the person's last Escape came, while their Enter waited for its prompt: one after
   * the prompt's hook started may have cancelled its turn, as no hook tells.
   */
  readonly escapedAt: number | null
  /** Whether the person typed since their last bare Enter: a draft of their own. */
  readonly typedSinceEnter: boolean
  /**
   * Whether Left, Home or End came, with no draft of the person's, while their Enter waited
   * for its prompt or a prompt they queued waited: no caret moved, so the harness may have
   * taken it as its own (Claude Code's Left opens its agents view). That prompt stays
   * theirs, but leaves no box known empty.
   */
  readonly strayed: boolean
  /**
   * Whether the turn that last ended left a prompt the person queued during it, which the
   * harness submits next, with nothing typed after it.
   */
  readonly queued: boolean
  /**
   * When the Stop came that left `queued` set; null otherwise. A harness submits such a
   * prompt itself, with its hook late, so for `queueBarMs` after it the screen cannot say
   * the box is idle.
   */
  readonly queuedAt: number | null
  /**
   * Whether a key that may change the box came while a request waited on the person: a
   * draft, applied once the request clears, that only a confirmed submission undoes.
   */
  readonly draftWhileAsked: boolean
  /**
   * Whether only a late hook keeps the box a draft: a new session at its prompt (a slow
   * /clear), or a turn starting too long after the person's Enter to attribute it. The
   * screen settles it once no turn runs: see `emptied`. Any key ends the doubt.
   */
  readonly doubted: boolean
}

/** What every state carries. */
type Counts = {
  /**
   * Counts root turns and bindings, so what was leased in one turn never acts on a later
   * one, and a later call of a turn finds what its first was given.
   */
  readonly epoch: number
  /** How many of the current turn's Stops Novadeck continued with messages. */
  readonly continued: number
  /**
   * Whether the person's own submission started the current root turn, as told below;
   * never a turn the doorbell or the harness started.
   */
  readonly byPerson: boolean
  /** On the terminal's delivery snapshot, whether agent input remains in its box or queue. */
  readonly agentDraft?: boolean
  readonly agentQueued?: boolean
  readonly box: Box
}

export type DeliveryState = Delivery["state"]

/**
 * How long after a Stop that left the person's prompt queued the screen is not believed to
 * show an idle box, in milliseconds: the harness submits that prompt itself, and its hook
 * may be late (about 4.5 s on a loaded Windows runner), as a ring's confirmation may be
 * (`confirmMs` in `messaging/doorbell.ts`, 5 s plus the hook shell's slack).
 */
export const queueBarMs = (slackMs: number): number => 5_000 + slackMs

/** How much longer the screen is not believed at `now`; 0 once the bar is lifted or none stands. */
export const queueBarLeft = (delivery: Delivery, now: number, slackMs: number): number =>
  delivery.box.queued && delivery.box.queuedAt !== null
    ? Math.max(delivery.box.queuedAt + queueBarMs(slackMs) - now, 0)
    : 0

/** Novadeck continues a root turn at most this often, by its own count, then lets it end. */
export const maxContinuations = 2

/**
 * How soon after the person's bare Enter a root turn's hook must fire for the turn to be
 * their submission, in milliseconds, judged by when its agent fired it: on Windows when
 * the hook's shell started (`firedAt`, see shell/hook.ts), before that shell's own start,
 * which takes seconds on a busy machine; elsewhere when the hook started.
 */
export const submitWindowMs = 2_000

// How much later than `firedAt` a hook may have fired, as the clocks differ: a process's
// creation time moves in Windows' clock ticks (about 15.6 ms), the person's Enter in the
// runner's finer one, so a hook fired within the Enter's tick can read before it.
const firedClockMs = 50

/**
 * When a hook fired, as its delivery event tells, and the window the person's Enter
 * before it is judged in: by its shell's start where told; otherwise by when its relay
 * started, after that shell, so the window grows by how long the shell may take to start
 * (`slackMs`, see `hookShellSlackMs`). That wider window may take a turn the agent starts
 * by itself soon after a bare Enter as the person's.
 */
export const firing = (
  { at, firedAt }: { readonly at: number; readonly firedAt?: number | undefined },
  slackMs: number,
): { readonly at: number; readonly windowMs: number } =>
  firedAt === undefined
    ? { at, windowMs: submitWindowMs + slackMs }
    : { at: firedAt + firedClockMs, windowMs: submitWindowMs + firedClockMs }

/**
 * Whether a root prompt is the person's own submission, as `transition` judges it: their bare
 * Enter shortly before its hook fired, the prompt they queued during the turn that just
 * ended, or the one they queued into the turn still running (`steered`); never mid-ring, nor
 * a turn the harness, a call or the doorbell started. It is judged so whether it starts a
 * turn or comes into one Novadeck continued.
 */
export const personSubmits = (
  delivery: Delivery,
  event: Extract<DeliveryEvent, { type: "prompt" }>,
  slackMs: number,
): boolean => {
  if (event.agentDraft || event.by !== "prompt" || delivery.state === "ringing") return false
  const fired = firing({ at: event.startedAt, firedAt: event.firedAt }, slackMs)
  return (
    pendingEnter(delivery, fired.at, fired.windowMs) !== undefined ||
    delivery.box.queued ||
    steered(delivery, fired.at)
  )
}

/**
 * Whether a prompt whose hook fired at `firedAt`, while a root turn runs, is the one the
 * person queued into it: their Enter during the turn, before the hook, with nothing typed
 * since. A harness that steers a prompt into the running turn fires its hook only as it
 * submits it, once the tool running then ends, however long after the Enter that is: Codex's
 * "Messages to be submitted after next tool call" (0.172.0 and 0.173.0; on 0.173.0 the e2e's
 * nested `codex exec` exits about 2 s after its turn, past `submitWindowMs`, seen in CI
 * 2026-12-02). No other prompt comes into a running turn: the doorbell rings only a settled
 * terminal, and the harness's own turns aren't `prompt`s. Not where the person also pressed
 * the queue key while it queued, as that prompt waits for the turn's end, unsubmitted, nor
 * past keys they typed while a request waited, which may be in the box.
 */
const steered = ({ state, box }: Delivery, firedAt: number): boolean =>
  state === "working" &&
  box.queuing &&
  box.enteredAt !== null &&
  box.enteredAt <= firedAt &&
  box.typedAt === null &&
  !box.typedSinceEnter &&
  !box.draftWhileAsked &&
  (box.queueKeyedAt === null || (box.queuingSince !== null && box.queueKeyedAt < box.queuingSince))

/**
 * What changes a terminal's delivery:
 * - `bound`: a session binds, or its harness announced a new one, `ready` when it
 *   announced it as its own input prompt came up, past its startup screens;
 * - `shown`: the agent's own empty prompt shows, past its startup screens, before the
 *   session it starts there binds (Codex, Antigravity): with no session bound, or
 *   `replaces` the one bound, as Codex's /clear starts a thread that binds only later;
 * - `unbound`: the binding ended, as its instance exited;
 * - `prompt`: a root turn started, as its decoder says: a `prompt` (the person's only if
 *   their bare Enter came shortly before with nothing typed since, or they queued it),
 *   one the `harness` started, a later model `call` of a running turn, or a `doorbell`
 *   prompt with its nonce, its hook started at `startedAt`;
 * - `stop`: a normal root Stop, which Novadeck `continued` or not, with work the turn
 *   started still running in the `background`;
 * - `ended`: a root turn ended abnormally: an Esc, a denial, a failure;
 * - either `recorded`: told by the session's own records where its hook's report never
 *   came, which ends only a turn still running or continuing, as the agent's activity
 *   took it (never the record of a Stop Novadeck continued), never one already ended;
 * - `idle`: the agent shows idle however its turn ended, with work still running in the
 *   `background` or not, as Antigravity's status line does, its hook started at `startedAt`;
 * - `working`: the agent shows working, as Antigravity's status line does, which resumes
 *   only a turn an older idle one ended;
 * - `key`: the person's key, while a request waits on them (`asked`) or not;
 * - `pressed`: Novadeck's own key, answering a request that waits on the person through
 *   the dialog the answer read on screen (`terminals/answers.ts`), never the person's;
 * - `asked-cleared`: no request waits on the person any more;
 * - `emptied`: the screen shows the agent's own box empty, with no turn running: Drafting,
 *   Unknown or Fresh becomes Ready, as does Working on background work only, where
 *   messaging let the doorbell look;
 * - `ring`: the doorbell starts ringing a Settled terminal, with its nonce;
 * - `ring-failed`: that ring's test paste failed, or no doorbell prompt confirmed it.
 * A hook's `bound`, `shown` and `prompt` also tell `firedAt`, when its shell started,
 * where its relay could tell (see `firing`).
 */
export type DeliveryEvent =
  | {
      readonly type: "bound"
      readonly ready: boolean
      readonly at: number
      readonly firedAt?: number
    }
  | {
      readonly type: "shown"
      readonly at: number
      readonly replaces: boolean
      readonly firedAt?: number
    }
  | { readonly type: "unbound" }
  | {
      readonly type: "prompt"
      readonly agentDraft?: boolean | undefined
      readonly moreQueued?: boolean
      readonly by: "prompt" | "harness" | "call" | "doorbell"
      readonly nonce?: string
      readonly at: number
      readonly startedAt: number
      readonly firedAt?: number
    }
  | {
      readonly type: "stop"
      readonly continued: boolean
      readonly background: boolean
      readonly at: number
      readonly recorded?: true
      /** When its hook started, where told. */
      readonly startedAt?: number
    }
  | { readonly type: "ended"; readonly recorded?: true }
  | {
      readonly type: "idle"
      readonly background: boolean
      readonly at: number
      readonly startedAt: number
    }
  | { readonly type: "working"; readonly startedAt: number }
  | { readonly type: "key"; readonly key: KeyKind; readonly asked: boolean; readonly at: number }
  | { readonly type: "pressed"; readonly key: KeyKind; readonly at: number }
  | { readonly type: "asked-cleared" }
  | { readonly type: "emptied"; readonly at: number; readonly epoch: number }
  | {
      readonly type: "ring"
      readonly nonce: string
      readonly opening: boolean
      /**
       * Submits a doorbell line the screen shows alone in the box, as a ring that failed or
       * was abandoned left it, pasting nothing.
       */
      readonly leftover?: true
    }
  | { readonly type: "ring-failed"; readonly nonce: string }

/** A box nothing is known to be in: as a session binds. */
const emptyBox: Box = {
  empty: true,
  queuing: false,
  queuingSince: null,
  queueKeyedAt: null,
  enteredAt: null,
  typedAt: null,
  escapedAt: null,
  typedSinceEnter: false,
  strayed: false,
  queued: false,
  queuedAt: null,
  draftWhileAsked: false,
  doubted: false,
}

export const unbound: Delivery = {
  state: "unbound",
  epoch: 0,
  continued: 0,
  byPerson: false,
  box: { ...emptyBox, empty: false },
}

/** The phase of a working delivery; none otherwise. */
export const phaseOf = (delivery: Delivery): "turn" | "continuing" | "background" | undefined =>
  delivery.state === "working" ? delivery.phase : undefined

/** Whether a root turn runs: in its turn, or about to continue. */
export const running = (delivery: Delivery): boolean => {
  const phase = phaseOf(delivery)
  return phase === "turn" || phase === "continuing"
}

/**
 * Whether a root turn may run: one running, or one an abnormal end may not have ended, as
 * an Escape that only closed a popup. What the person submits then, their harness may
 * queue.
 */
const mayRun = (delivery: Delivery): boolean => running(delivery) || delivery.state === "unknown"

/** Whether a Stop may end a turn here: one running, or one whose start went unseen. */
const stoppable = (delivery: Delivery): boolean =>
  delivery.state === "working" ||
  delivery.state === "unknown" ||
  delivery.state === "fresh" ||
  delivery.state === "ready"

/**
 * Since when the doorbell may ring the terminal, as far as its state goes: Settled since
 * its turn ended, Ready since its session bound; undefined in any other state.
 */
export const ringableSince = (delivery: Delivery): number | undefined =>
  delivery.state === "settled" || delivery.state === "ready" ? delivery.since : undefined

const counts = ({ epoch, continued, byPerson, box }: Delivery): Counts => ({
  epoch,
  continued,
  byPerson,
  box,
})

/** A turn ended normally: Settled with the prompt known empty, else the person drafting. */
const ended = (delivery: Delivery, at: number): Delivery => {
  const { box } = delivery
  const next = {
    ...counts(delivery),
    continued: 0,
    box: { ...box, queuing: false },
  }
  return box.empty && !box.queuing
    ? { ...next, state: "settled", since: at }
    : { ...next, state: "drafting", ...(box.doubted && { completedAt: at }) }
}

const working = (
  delivery: Delivery,
  phase: "continuing" | "background",
  change: Partial<Counts> = {},
): Delivery => ({ ...counts(delivery), ...change, state: "working", phase })

/** A root turn running, as of the hook that started at `turnAt`. */
const turn = (delivery: Delivery, turnAt: number, change: Partial<Counts> = {}): Delivery => ({
  ...counts(delivery),
  ...change,
  state: "working",
  phase: "turn",
  turnAt,
})

/** The box after the person typed, outside a request: a draft, their Enter not alone. */
const typed = (box: Box): Box => ({
  ...box,
  empty: false,
  enteredAt: null,
  typedAt: null,
  typedSinceEnter: true,
  queued: false,
  queuedAt: null,
  doubted: false,
})

/**
 * What a new session there starts from: no turn yet, and the person's keys after their last
 * Enter, or a ring's line, as a draft, as keys typed once an agent's TUI reads input, before Novadeck has taken
 * its binding, reach its box (the probe's earlier ones were dropped). Any doubt is a draft.
 */
const arrived = (delivery: Delivery): Counts => {
  // A ring's line may be in the box too.
  const draft =
    delivery.box.typedSinceEnter ||
    delivery.box.strayed ||
    delivery.box.draftWhileAsked ||
    delivery.state === "ringing"
  return {
    epoch: delivery.epoch + 1,
    continued: 0,
    byPerson: false,
    box: draft ? typed(emptyBox) : emptyBox,
  }
}

/**
 * A new session at the agent's own prompt, announced there or shown before it binds:
 * Ready, unless the box may hold the person's text. One that replaces a session bound here
 * (a /clear, an in-app resume) keeps that box, unless it was known empty or the person's
 * bare Enter just submitted it: an Enter that made a newline or took a suggestion left
 * their text there, and one during a turn queued a prompt the harness may still hold.
 * After an abnormal end, where the turn may have run on, an Enter just before the new
 * session is the command that replaced the old one: what it might have queued was the
 * old session's, now gone, as one Enter can't both queue a prompt and run a /clear.
 */
const atPrompt = (
  delivery: Delivery,
  event: { readonly at: number; readonly firedAt?: number },
  slackMs: number,
): Delivery => {
  const next = arrived(delivery)
  const { box } = delivery
  const fired = firing(event, slackMs)
  const entered = pendingEnter(delivery, fired.at, fired.windowMs) !== undefined
  // Only when that Enter is the one that set `queuing`: one before it queued a prompt that
  // may stay.
  const queuing =
    box.queuing && !(delivery.state === "unknown" && entered && box.queuingSince === box.enteredAt)
  const kept = delivery.state !== "unbound" && (queuing || box.queued || (!box.empty && !entered))
  return next.box.typedSinceEnter || kept
    ? {
        ...next,
        // Doubt only where an Enter too long ago is all that keeps it: not the person's
        // keys, nor a prompt queued, which starts as the new session's first turn.
        box: {
          ...typed(emptyBox),
          doubted: !next.box.typedSinceEnter && !queuing && !box.queued,
        },
        state: "drafting",
      }
    : { ...next, state: "ready", since: event.at }
}

/**
 * The delivery after an event; the same delivery when it changes nothing. `slackMs` is
 * how much later a hook may come for the shell it starts in (see `firing`).
 */
export const transition = (delivery: Delivery, event: DeliveryEvent, slackMs = 0): Delivery => {
  // Left, Home and End move a caret only through a draft the person typed since their last
  // Enter. Anywhere else the harness's box may be empty, even where Novadeck doesn't know
  // it so (a ring's line its Enter just submitted, the person's Enter whose hook hasn't
  // come, a prompt queued mid-turn), and what they do there is the harness's own (Claude
  // Code's Left opens its agents view, whose field would take a ring's line and its
  // Enter): input. One while the person's Enter or queued prompt waits keeps that prompt
  // theirs, but the box after it is a draft. In a request's dialog, it leaves a draft for
  // once the request clears, as one answered with no report has no dialog left.
  if (event.type === "key" && event.key === "neutral") {
    const { box } = delivery
    // A key ends a doubt: it may be input the harness took as its own.
    if (box.doubted) return event.asked ? asked(delivery) : keyed(delivery, false, event.at)
    if (delivery.state === "unbound" || box.typedSinceEnter) return delivery
    if (event.asked) return asked(delivery)
    // Only an Enter still within its window can have a prompt to keep the person's: one
    // that started none is long past, and the key is input as anywhere else. Judged as the
    // key comes, before a hook its shell holds back may have.
    if (
      pendingEnter(delivery, event.at, submitWindowMs + slackMs) === undefined &&
      !box.queuing &&
      !box.queued
    )
      return keyed(delivery, false, event.at)
    return drafted(delivery, {
      ...box,
      empty: false,
      strayed: true,
      doubted: false,
    })
  }
  // The person's Escape may interrupt a root turn, which no hook may tell (Claude Code's
  // before its first reply, which puts the prompt back in its box): Unknown, the box a
  // draft, keeping the counts and any queued prompt for the Stop that comes if it ended
  // nothing. With their Enter waiting for its prompt's hook, it is kept for that prompt,
  // which it may have cancelled; anywhere else it changes nothing.
  if (event.type === "key" && event.key === "escape") {
    if (running(delivery))
      return {
        ...counts(delivery),
        box: { ...typed(delivery.box), queuing: delivery.box.queuing },
        state: "unknown",
        escapedAt: event.at,
      }
    const kept = undoubted(delivery)
    return kept.box.enteredAt === null || kept.state === "unbound"
      ? kept
      : { ...kept, box: { ...kept.box, escapedAt: event.at } }
  }
  if (event.type === "bound") {
    // The session a ring's own prompt starts, where it rang a prompt shown before any
    // session bound (Codex's or Antigravity's first prompt binds one): the ring goes on,
    // for that prompt to confirm. Any other binding mid-ring takes its line as a draft.
    if (delivery.state === "ringing" && delivery.opening)
      return {
        ...arrived(delivery),
        box: delivery.box,
        state: "ringing",
        nonce: delivery.nonce,
        touched: delivery.touched,
        opening: false,
      }
    // Only a session announced at its own prompt may be rung before its first turn.
    if (!event.ready) {
      const fresh: Delivery = { ...arrived(delivery), state: "fresh" }
      // Codex's and Antigravity's first prompt binds the session it starts, so the person's
      // Enter that submitted it came before the binding, while no session was bound: kept
      // for that prompt, which the hook after this one tells, to be judged theirs, if the
      // binding's own hook fired within the window of it.
      const fired = firing(event, slackMs)
      const enteredAt = pendingEnter(delivery, fired.at, fired.windowMs)
      return enteredAt !== undefined && fresh.box.empty
        ? { ...fresh, box: { ...fresh.box, enteredAt } }
        : fresh
    }
    return atPrompt(delivery, event, slackMs)
  }
  // What the person typed after their last Enter outlasts the binding's end, which may be
  // noticed only as the next agent binds.
  if (event.type === "unbound")
    return {
      ...unbound,
      epoch: delivery.epoch + 1,
      box: {
        ...unbound.box,
        typedSinceEnter: delivery.box.typedSinceEnter,
        strayed: delivery.box.strayed,
        draftWhileAsked: delivery.box.draftWhileAsked,
      },
    }
  // The agent's prompt shows before any session binds: as a session announced at its
  // prompt would, from no session, or replacing the one bound.
  if (event.type === "shown")
    return delivery.state === "unbound" || event.replaces
      ? atPrompt(delivery, event, slackMs)
      : delivery
  // With no agent bound, only whether the person typed after their last Enter counts, for
  // the session that binds next. Starting an agent takes an Enter, which clears it all.
  if (delivery.state === "unbound") {
    if (event.type !== "key" || event.asked) return delivery
    const submits = event.key === "enter" || event.key === "queue"
    const after = keyed(delivery, submits, event.at, event.key === "queue")
    return submits
      ? { ...after, box: { ...after.box, draftWhileAsked: false, strayed: false } }
      : after
  }
  const phase = phaseOf(delivery)
  const { box } = delivery
  switch (event.type) {
    case "prompt": {
      if (event.by === "doorbell") {
        // A ring's own prompt confirms it: the box held only its line, unless the person
        // typed while it rang. Another nonce's while ringing is no confirmation.
        if (delivery.state === "ringing" && event.nonce !== delivery.nonce)
          return transition(delivery, { ...event, by: "harness" }, slackMs)
        // Outside a ring it proves nothing of the box: a late hook of a failed ring, an
        // agent's first prompt after the person typed, or a stale line the person's Enter
        // submitted, which may have left text (a newline, a suggestion) in the box. Any
        // Enter of theirs is spent on it.
        const empty = delivery.state === "ringing" ? !delivery.touched : box.empty
        return turn(delivery, event.startedAt, {
          epoch: delivery.epoch + 1,
          continued: 0,
          byPerson: false,
          box: {
            ...box,
            empty,
            queuing: false,
            enteredAt: null,
            typedAt: null,
            strayed: false,
          },
        })
      }
      // A later model call of the running turn only moves its fence, as its activity's
      // does; nor does it end the wait for the continuation of a Stop Novadeck continued:
      // only the continuation's first call starts it.
      if (event.by === "call" && delivery.state === "working" && delivery.phase === "turn")
        return event.startedAt > delivery.turnAt
          ? { ...delivery, turnAt: event.startedAt }
          : delivery
      // A call during the continuation, after the continued Stop's hook started, as
      // Antigravity's past its first, is the continuation running: its turn, with its
      // counts, so an idle status line after it ends it. One from before is the old turn's.
      if (event.by === "call" && delivery.state === "working" && delivery.phase === "continuing")
        return delivery.stoppedAt !== undefined && event.startedAt > delivery.stoppedAt
          ? turn(delivery, event.startedAt)
          : delivery
      // The person's submission: their bare Enter shortly before its hook fired, with
      // nothing typed before that, or a prompt they queued during the turn that just ended
      // and typed nothing after. Judged by when the hook fired, not when it was heard, as a
      // loaded machine boots the hook late (see `firing`). A turn the harness started is
      // never theirs. Any doubt leaves a draft. Mid-ring the box holds the doorbell's line
      // too: no prompt empties it but its own.
      const fired = firing({ at: event.startedAt, firedAt: event.firedAt }, slackMs)
      const person = personSubmits(delivery, event, slackMs)
      // Its hook can arrive after the next prompt's Enter. That later submission
      // belongs to another turn, queued while this one was already running.
      const later = event.by === "prompt" && box.enteredAt !== null && box.enteredAt > fired.at
      // Only a prompt uses up the person's Enter, or the prompt they queued. Keys after
      // its hook started are a new draft.
      const after: Box = later
        ? { ...box, queuing: true, queuingSince: box.queuingSince ?? box.enteredAt }
        : event.by === "prompt"
          ? {
              ...box,
              enteredAt: null,
              typedAt: null,
              queued: false,
              queuedAt: null,
              strayed: false,
              // An expired Enter cannot attribute this turn, but with no later keys or
              // queued prompt the screen can still settle what that Enter left behind.
              // A doubt the binding left (a session that bound after the Enter, past its
              // window, as opencode's does at its first prompt) goes on into its first turn:
              // the screen still decides. Not one of a turn already completed.
              doubted:
                !person &&
                delivery.state !== "ringing" &&
                ((box.doubted &&
                  delivery.state === "drafting" &&
                  delivery.completedAt === undefined) ||
                  (!box.empty &&
                    box.enteredAt !== null &&
                    box.enteredAt <= fired.at &&
                    box.typedAt === null &&
                    box.escapedAt === null &&
                    !box.typedSinceEnter &&
                    !box.strayed &&
                    !box.draftWhileAsked &&
                    (!box.queuing ||
                      (delivery.state === "unknown" && box.queuingSince === box.enteredAt)) &&
                    !box.queued)),
              ...(person && {
                empty: box.typedAt === null && !box.strayed,
                queuing: false,
                draftWhileAsked: false,
              }),
            }
          : box
      // A prompt right after a Stop Novadeck continued is that continuation: the same
      // turn, with its count, as Antigravity starts its model calls again from the first.
      if (phase === "continuing") return turn(delivery, event.startedAt, { box: after })
      // A call while no turn ran (as Antigravity's PreInvocation past the turn's first,
      // after its Stop or an idle status line) resumes the turn it belongs to, with its
      // counts, though nothing says the person started it.
      if (event.by === "call") return turn(delivery, event.startedAt, { byPerson: false })
      const started = turn(delivery, event.startedAt, {
        epoch: delivery.epoch + 1,
        continued: 0,
        byPerson: person,
        box: later ? after : { ...after, queuing: !!event.moreQueued, escapedAt: null },
      })
      // The person's Escape after the Enter it answers and after its hook fired may have
      // cancelled the turn before any other hook ran: Unknown, its prompt back in the box.
      const { enteredAt, escapedAt } = box
      const cancelled =
        event.by === "prompt" &&
        enteredAt !== null &&
        escapedAt !== null &&
        enteredAt <= fired.at &&
        enteredAt <= escapedAt &&
        fired.at < escapedAt
      return cancelled
        ? { ...counts(started), box: typed(started.box), state: "unknown", escapedAt }
        : started
    }
    case "stop": {
      if (event.recorded && phase !== "turn" && phase !== "continuing") return delivery
      if (!stoppable(delivery)) return delivery
      if (event.continued)
        return {
          ...working(delivery, "continuing", { continued: delivery.continued + 1 }),
          ...(event.startedAt !== undefined && { stoppedAt: event.startedAt }),
        }
      // A turn that ends with the person's queued prompt: its harness submits it next.
      const queued: Box = mayRun(delivery)
        ? {
            ...box,
            queued: box.queuing && !box.typedSinceEnter,
            queuedAt: box.queuing && !box.typedSinceEnter ? event.at : null,
          }
        : box
      // What the turn started still runs, and may start another turn by itself.
      if (event.background)
        return working(delivery, "background", {
          continued: 0,
          box: { ...queued, empty: box.empty && !box.queuing, queuing: false },
        })
      return ended({ ...delivery, box: queued }, event.at)
    }
    case "ended":
      if (event.recorded && phase !== "turn" && phase !== "continuing") return delivery
      // The turn's counts stay, as a Stop that raced this end is still that turn's.
      return { ...counts(delivery), state: "unknown" }
    case "idle": {
      // Its subagents finished, as an idle status line listing none running says: the
      // turn they ran after is over, a command it backgrounded (Antigravity's) left to run.
      if (phase === "background") return event.background ? delivery : ended(delivery, event.at)
      // After the turn's Stop, idle says nothing new, nor does one drawn before the turn
      // (its hook started before the turn's); otherwise the turn ended without one,
      // keeping its counts for a Stop that arrives late, or a working status line newer
      // than this one, which tells this one was stale.
      if (delivery.state !== "working" || delivery.phase !== "turn") return delivery
      if (event.startedAt < delivery.turnAt) return delivery
      return { ...counts(delivery), state: "unknown", idledAt: event.startedAt }
    }
    case "working":
      // The turn an older idle status line ended goes on, with its counts, fenced at that
      // idle. Never one a Stop ended: the status line can still say working just after it.
      return delivery.state === "unknown" &&
        delivery.idledAt !== undefined &&
        event.startedAt > delivery.idledAt
        ? turn(delivery, delivery.idledAt)
        : delivery
    case "ring":
      // Its line goes into the box: a draft, until its own prompt confirms it. A line
      // already there, which the screen shows is a doorbell line alone, is submitted where
      // the doorbell looks (`waitsIn`), Working on background work only included, where
      // messaging lets it look (`stalled`).
      return ringableSince(delivery) !== undefined || (event.leftover && waitsIn(delivery, true))
        ? {
            ...counts(delivery),
            box: { ...box, empty: false },
            state: "ringing",
            nonce: event.nonce,
            touched: false,
            opening: event.opening,
          }
        : delivery
    case "ring-failed":
      // Its line may be in the box: a draft, until the screen shows what is there.
      return delivery.state === "ringing" && delivery.nonce === event.nonce
        ? { ...counts(delivery), state: "unknown" }
        : delivery
    case "key": {
      // While a request waits on the person, no key is a submission, and a bare Enter
      // confirms nothing: a key that may change the box leaves a draft for later. Right
      // and Tab may too, as the request may have been answered with no report, its
      // dialog gone, and the prompt take a suggestion.
      if (event.asked)
        return event.key === "content" || event.key === "accept"
          ? asked(delivery)
          : undoubted(delivery)
      // A bare Enter on a box known empty (no draft typed while asked either) while a root
      // turn runs queues nothing in any harness: it answered something Novadeck didn't see
      // (a confirmation between two of Antigravity's status lines), or did nothing. At the
      // agent's prompt it keeps its meaning, as it may take a suggestion there.
      if (
        running(delivery) &&
        event.key === "enter" &&
        box.empty &&
        !box.queuing &&
        !box.draftWhileAsked
      )
        return delivery
      return keyed(
        delivery,
        event.key === "enter" || event.key === "queue",
        event.at,
        event.key === "queue",
      )
    }
    case "pressed":
      // An answer's own key goes where the dialog it read takes it: no draft, and no doubt
      // ended either (one that failed after its keys leaves a draft as the person's key
      // would, see `Typing`). Only its Escape, as Codex's denial and its questions set aside
      // press, may end the turn the dialog stood in, as the person's would; the box stays as
      // it was, as the dialog took the key and no prompt of the turn's comes back.
      return event.key === "escape" && running(delivery)
        ? { ...counts(delivery), state: "unknown", escapedAt: event.at }
        : delivery
    case "emptied":
      // The screen shows the agent's own box empty and calm, where only doubt or an
      // unconfirmed end holds the terminal back: Drafting, Unknown or Fresh, with no turn
      // running. A prompt Novadeck took the person to have queued is no bar: an Enter that
      // answered a dialog before its request was heard looks the same, and the harness shows
      // what it really holds (`BoxProfile.queued`), which the doorbell's reading checks.
      // Nothing was left in it. Not for a box the person typed in since, or a
      // session since (`epoch`). A turn that completed (a Drafting delivery's
      // `completedAt`) is Settled again, since it completed, so its settle window has
      // passed; any other is Ready. Working while only background work runs is Ready too,
      // where messaging lets the doorbell look (`waitsIn`): its work runs on all the same.
      return (delivery.state === "drafting" ||
        delivery.state === "unknown" ||
        delivery.state === "fresh" ||
        phaseOf(delivery) === "background") &&
        event.epoch === delivery.epoch &&
        queueBarLeft(delivery, event.at, slackMs) === 0
        ? delivery.state === "drafting" && delivery.completedAt !== undefined
          ? { ...counts(delivery), box: emptyBox, state: "settled", since: delivery.completedAt }
          : { ...counts(delivery), box: emptyBox, state: "ready", since: event.at }
        : delivery
    case "asked-cleared":
      // What the person typed while it waited counts now, as typing outside a request.
      return box.draftWhileAsked
        ? keyed({ ...delivery, box: { ...box, draftWhileAsked: false } }, false, null)
        : delivery
  }
}

/**
 * When the person's bare Enter came, if a root turn whose hook fired at `now` would be
 * their submission: within `windowMs` after it (see `firing`), and before any key they
 * typed after it. The one check of the window.
 */
export const pendingEnter = (
  delivery: Delivery,
  now: number,
  windowMs = submitWindowMs,
): number | undefined => {
  const { enteredAt: at, typedAt } = delivery.box
  // An Enter after `now`, as one after a title judged as it came, submitted nothing then.
  if (at === null || at > now || now - at > windowMs) return undefined
  return typedAt === null || typedAt > now ? at : undefined
}

/**
 * The delivery after a key, while a request waits on the person, that may change the box
 * should the request be stale, its dialog gone: a draft, applied once the request clears.
 */
const asked = (delivery: Delivery): Delivery =>
  delivery.box.draftWhileAsked && !delivery.box.doubted
    ? delivery
    : { ...delivery, box: { ...delivery.box, draftWhileAsked: true, doubted: false } }

/** The delivery with no doubt left of its draft: any key of the person's ends one. */
const undoubted = (delivery: Delivery): Delivery =>
  delivery.box.doubted ? { ...delivery, box: { ...delivery.box, doubted: false } } : delivery

/** The delivery with the person's key changing the box to `box`: no longer ringable. */
const drafted = (delivery: Delivery, box: Box): Delivery => {
  if (delivery.state === "settled" || delivery.state === "ready")
    return { ...counts(delivery), box, state: "drafting" }
  if (delivery.state === "ringing") return { ...delivery, box, touched: true }
  return { ...delivery, box }
}

/**
 * The delivery after the person's key outside a request: a bare Enter `submits`, as does the
 * harness's queue key, which also `queues`.
 */
const keyed = (
  delivery: Delivery,
  submits: boolean,
  at: number | null,
  queues = false,
): Delivery => {
  const { box } = delivery
  const after: Box = {
    ...(submits && at !== null
      ? { ...box, enteredAt: at, typedAt: null, typedSinceEnter: false }
      : // A key after the Enter keeps it, timed, for a prompt whose hook started first.
        at !== null && box.enteredAt !== null
        ? { ...typed(box), enteredAt: box.enteredAt, typedAt: box.typedAt ?? at }
        : typed(box)),
    empty: false,
    doubted: false,
    // Only while a root turn runs, or may, does the harness queue what the person submits.
    queuing: box.queuing || (mayRun(delivery) && submits),
    queuingSince: box.queuing ? box.queuingSince : mayRun(delivery) && submits ? at : null,
    queueKeyedAt: queues ? at : box.queueKeyedAt,
  }
  return drafted(delivery, after)
}

/**
 * Whether a root Stop's hook may continue the turn with messages: the turn runs, the
 * person queued no prompt of their own during it, and Novadeck has not yet continued it
 * as often as it may. A prompt queued stands in the way only where its own hook delivers:
 * where it doesn't (`promptHookOnQueueing`), nothing else would until the queue runs dry.
 */
export const continues = (delivery: Delivery, pastQueue = false): boolean =>
  stoppable(delivery) &&
  (pastQueue || !delivery.box.queuing) &&
  delivery.continued < maxContinuations

/** The call of a running turn that a lead's message reaches its agent at, in `send`'s words. */
type MidTurnCall = "tool call" | "model call"

/**
 * Where a lead's message reaches the harness's agent while its turn runs: at its next tool
 * call, or, where a hook asks before every model call (`asksEveryCall`, `reinjectPerCall`),
 * its next model call; undefined where it waits for the turn's end.
 */
export const midTurnCall = (
  hasToolHook: boolean,
  asksEveryCall: boolean,
): MidTurnCall | undefined => (hasToolHook ? "tool call" : asksEveryCall ? "model call" : undefined)

/**
 * Whether the state is one the doorbell looks at the screen of, for an empty box: Working
 * too while only background work runs, where its harness takes a prompt then
 * (`MessagingProfile.promptsInBackground`).
 */
export const waitsIn = (delivery: Delivery, inBackground = false): boolean =>
  delivery.state === "fresh" ||
  delivery.state === "drafting" ||
  delivery.state === "unknown" ||
  (inBackground && phaseOf(delivery) === "background")

/**
 * Why the doorbell can't ring a terminal whose agent is idle, from what it saw (see
 * dev-docs/agent-messaging.md, "The doorbell"): its activity saying a turn runs (`working`),
 * a prompt the harness shows queued (`queued`), its box in shell mode (`shell`), text in
 * the agent's box (`draft`), a dialog, picker or screen that isn't the agent's prompt
 * (`dialog`), a question it waits on the person for (`asking`), rings that failed
 * (`failed`), or a terminal not at the agent's prompt (`away`).
 */
export type Waits =
  | "working"
  | "queued"
  | "shell"
  | "draft"
  | "dialog"
  | "asking"
  | "failed"
  | "away"

/** What `send` and the Messages pane say of each, plainly. */
export const waitReasons: Readonly<Record<Waits, string>> = {
  working: "waits: it is working, rung once its turn ends",
  queued: "waits: a prompt is queued in it, rung once that prompt has run",
  shell: "waits: its box is in shell mode, rung once it is back to a prompt",
  draft: "waits: there's text in its box, rung once it is empty",
  dialog: "waits: a dialog or picker is open in its terminal, rung once it closes",
  asking: "waits: it is asking the user a question, rung once answered",
  failed: "waits: its doorbell failed three times, rung again at its next prompt or key",
  away: "waits: its terminal is not at the agent's prompt, rung once it is",
}

/**
 * When a message sent now would reach the agent, in the words `send` answers with. An idle
 * agent the doorbell can't ring (`waits`, as the Messages pane shows) says why and when. A
 * harness that sends nothing when a turn fails, as Codex, may only end its turn with its
 * next prompt. The lead's message (`midTurn`, the call its harness delivers it at, where
 * it does) reaches a running turn at the agent's next such call instead. One whose
 * harness takes a prompt while only background work runs (`inBackground`) is rung then.
 */
export const route = (
  delivery: Delivery,
  silentOnFailure: boolean,
  midTurn: MidTurnCall | undefined,
  waits: Waits | undefined = undefined,
  inBackground = false,
): string => {
  switch (delivery.state) {
    case "fresh":
    case "drafting":
    case "unknown":
      return waits ? waitReasons[waits] : "ringing it once its box reads empty"
    case "ready":
    case "settled":
      return waits ? waitReasons[waits] : "ringing it now"
    case "ringing":
      return "ringing it now"
    case "working":
      if (delivery.phase === "background")
        return inBackground
          ? waits
            ? waitReasons[waits]
            : "ringing it once its box reads empty"
          : "when its next turn starts"
      if (midTurn) return `at its next ${midTurn}`
      return silentOnFailure ? "at its turn's end or its next prompt" : "when its current turn ends"
    default:
      return "when its agent next starts a turn"
  }
}

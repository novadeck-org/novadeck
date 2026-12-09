import { z } from "zod"

import { agentName, agentNameRead } from "./agents.js"
import { id, name } from "./fields.js"
import { door } from "./machines.js"
import { linkThreadId, messageId } from "./messages.js"
import { openEnum, openUnion } from "./open.js"
import { serverState } from "./server.js"
import { handle } from "./terminals.js"

// What linked runners tell each other of their agents and their messages (dev-docs/backend-api.md,
// "Machines"; architecture/multi-runner.md, step 2). Only a linked runner reads these, so every
// output is open: two runners skew further apart than a UI and its runner. No instant crosses a
// link, only durations in seconds, each read by its reader's own clock.

/** The revision linked runners began messaging each other's agents. */
export const linkMessagingSince = 36

export { linkThreadId }

/** What an agent waits on its person for: a permission, a question, a sign-in, or else. */
export const waitingKinds = ["approval", "question", "sign-in", "other"] as const

/**
 * Why an idle recipient's doorbell can't ring it (the long-hold reasons the Messages pane
 * shows), or else.
 */
export const longHoldReasons = [
  "working",
  "queued",
  "shell",
  "draft",
  "dialog",
  "asking",
  "failed",
  "away",
  "other",
] as const

const seconds = z.number().nonnegative()
// A project's word, as an address names it (`moth@api`).
const word = z.string().min(1).max(256)
const title = z.string().max(80)

/**
 * A terminal of the runner's that runs an agent, or was opened to run one, awake or asleep, in
 * any of its projects: as `agents` describes it, with durations in seconds by its runner's clock.
 */
export const linkedAgent = z.strictObject({
  terminalId: id,
  handle,
  projectId: id,
  sessionId: id,
  // The agent bound there, null until one binds; the one it was opened to run.
  agent: agentNameRead.nullable(),
  expecting: agentNameRead.nullable(),
  nova: z.literal(true).optional(),
  title: title.nullable(),
  summary: z.string().max(200).nullable(),
  state: openEnum(["busy", "idle", "asleep"], {
    since: linkMessagingSince,
    unknown: { fallback: "idle" },
  }).nullable(),
  // Seconds in that state.
  for: seconds.nullable(),
  // What it waits on its person for, if anything.
  waiting: z
    .strictObject({
      kind: openEnum(waitingKinds, { since: linkMessagingSince, unknown: { fallback: "other" } }),
      subject: z.string().max(200),
    })
    .nullable(),
  // What its work waits on, in its agent's own words, as its summary.
  waitingFor: z.string().max(200).nullable(),
  // The handle of the terminal that leads it, in its project.
  lead: handle.nullable(),
  // Whether a message can be delivered there now, or once it wakes.
  takes: z.boolean(),
  // Its agent runs, but Novadeck's hooks aren't trusted for it there: nothing is delivered until
  // the person trusts them.
  untrusted: z.literal(true).optional(),
  // Its handle was another terminal's before: how long ago it was given to this one, how long
  // ago that one closed, and that one's title. A caller's agent that may know the other is
  // refused its first send here (the reuse guard).
  reused: z.strictObject({ given: seconds, ago: seconds, title: title.nullable() }).optional(),
  // Its handle was re-handled from this one (a late clash).
  formerly: handle.optional(),
})

/** A project the runner has: its name and word, its home claim, and the handles it holds. */
const rosterProject = z.strictObject({
  type: z.literal("project"),
  id,
  name,
  word,
  home: id,
  generation: z.number().int().nonnegative(),
  // Every terminal's handle, and those resting in their hour after a close.
  held: z.array(handle).max(4096),
  resting: z.array(handle).max(4096),
})

/**
 * What `link.roster` tells the runner that follows it: every agent and project, `synced`, then
 * each change, an agent's at most once a second; a reconnect starts over. From revision 39 its
 * `door` too (where a phone or browser comes in through it), first and on each change; a
 * runner before 39 drops it. From revision 49 its `server` too (its updates, or null where it
 * isn't a server install), the same way; a runner before 49 drops it.
 */
export const rosterChange = openUnion(
  "type",
  [
    z.strictObject({ type: z.literal("agent"), agent: linkedAgent }),
    z.strictObject({ type: z.literal("removed"), terminalId: id }),
    rosterProject,
    z.strictObject({ type: z.literal("forgot"), projectId: id }),
    z.strictObject({ type: z.literal("synced") }),
    z.strictObject({ type: z.literal("door"), door }),
    z.strictObject({ type: z.literal("server"), server: serverState.nullable() }),
  ],
  { since: linkMessagingSince, unknown: "drop" },
)

/** Where a message stands on the runner that delivers it, as a post's answer or `link.follow` says. */
const postedState = openEnum(["queued", "leased", "delivered", "held", "gone"], {
  since: linkMessagingSince,
  unknown: { fallback: "queued" },
})

/** Why a held message waits there: that runner's pause, or its thread's hold for release. */
const postedHold = openEnum(["paused", "release"], {
  since: linkMessagingSince,
  unknown: { fallback: "release" },
})

/** Why the runner refused a post: nothing of it was kept. */
export const postRefusals = [
  // The terminal is gone; or its handle is another terminal's now (`holder` says whose).
  "no-terminal",
  "handle-moved",
  // No agent there to take it; or one whose hooks its person hasn't trusted (`agent` says whose).
  "no-agent",
  "untrusted",
  // The person stopped the thread, for `for` seconds more.
  "stopped",
  // 50 messages wait there already; or ten of the pair's wait for the person's release.
  "full",
  "held-full",
  // Too large for that runner's harnesses once delivered.
  "too-large",
  // That runner is stopping.
  "closing",
] as const

/** A message an agent on the caller's runner sends one on this runner. Idempotent by `id`. */
export const linkPost = z.strictObject({
  // The sender's id for it, minted 24 characters long for another runner.
  id: messageId,
  thread: linkThreadId,
  hop: z.number().int().positive(),
  // Idle messages in a row so far, as the sender counts them.
  run: z.number().int().nonnegative(),
  // The sender's half of the loop rule: whether its end did no work since the thread's previous
  // message.
  quiet: z.boolean(),
  from: z.strictObject({
    terminalId: id,
    handle,
    projectId: id,
    project: word,
    // A harness this runner's revision doesn't know goes as null.
    agent: agentName.nullable(),
  }),
  // The terminal the sender's roster showed for that handle.
  to: z.strictObject({ terminalId: id, handle }),
  text: z.string().min(1).max(4096),
  // Seconds since it was sent, by the sender's clock.
  age: seconds,
})

/**
 * What a post answers: where the message stands there, or why it was refused (an answer, not an
 * error: a refusal is a normal outcome, and carries what the sender's agent is told). The two
 * variants can't grow; their enums are open.
 */
export const linkPostAnswer = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    state: postedState,
    held: postedHold.nullable(),
    // The idle run after this message, as the recipient's runner judged it.
    run: z.number().int().nonnegative(),
    // The recipient is asleep, and is woken for it.
    asleep: z.boolean(),
  }),
  z.strictObject({
    ok: z.literal(false),
    reason: openEnum(postRefusals, { since: linkMessagingSince, unknown: { fallback: "closing" } }),
    holder: z.strictObject({ terminalId: id, handle, title: title.nullable() }).optional(),
    for: seconds.optional(),
    agent: agentNameRead.optional(),
  }),
])

/** Why a message accepted there won't arrive. */
const goneReasons = ["closed", "session-ended", "wake-failed", "stopped", "unknown"] as const

/**
 * What `link.follow` tells the runner whose posts it follows: where each named post stands
 * (`gone: "unknown"` for one this runner no longer has), the threads the two share that are held
 * or stopped, `synced`, then each later change of either.
 */
export const followChange = openUnion(
  "type",
  [
    z.strictObject({
      type: z.literal("message"),
      id: messageId,
      state: postedState,
      held: postedHold.nullable(),
      // Seconds since it was delivered.
      deliveredAgo: seconds.nullable(),
      gone: openEnum(goneReasons, {
        since: linkMessagingSince,
        unknown: { fallback: "unknown" },
      }).optional(),
      // Its idle recipient can't be rung: why, and for how many seconds.
      waits: z
        .strictObject({
          why: openEnum(longHoldReasons, {
            since: linkMessagingSince,
            unknown: { fallback: "other" },
          }),
          for: seconds,
        })
        .optional(),
    }),
    z.strictObject({
      type: z.literal("thread"),
      id: linkThreadId,
      held: z.boolean(),
      stopped: z.boolean(),
    }),
    z.strictObject({ type: z.literal("synced") }),
  ],
  { since: linkMessagingSince, unknown: "drop" },
)

/** The most posts one `link.follow` follows: more open more streams. */
export const maxFollowed = 1000

export type LinkedAgent = z.infer<typeof linkedAgent>
export type RosterChange = z.infer<typeof rosterChange>
export type LinkPost = z.infer<typeof linkPost>
export type LinkPostAnswer = z.infer<typeof linkPostAnswer>
export type FollowChange = z.infer<typeof followChange>
export type PostRefusal = (typeof postRefusals)[number]
export type LongHoldReason = (typeof longHoldReasons)[number]
export type WaitingKind = (typeof waitingKinds)[number]

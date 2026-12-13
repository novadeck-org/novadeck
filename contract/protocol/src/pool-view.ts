import { z } from "zod"

import { machinePool, runnerRef } from "./machines.js"
import { openEnum } from "./open.js"
import { poolHash, poolId, poolRunnerId, poolSlot } from "./pool-fields.js"

/** Full pool snapshots became available after the revision 52 recovery calls. */
export const poolViewSince = 53
export const maxPoolViewBytes = 192 * 1024

const ref = runnerRef.extend({ id: poolRunnerId })
const ordered = <T>(items: readonly T[], key: (item: T) => string): boolean =>
  items.every((item, index) => index === 0 || key(items[index - 1]!) < key(item))
const refs = z
  .array(ref)
  .max(65)
  .refine(
    (items) => ordered(items, (item) => item.id),
    "Machines must be UUID-sorted and distinct.",
  )
const change = z.strictObject({
  tx: poolId,
  action: openEnum(["join", "edge", "remove", "split", "rotate", "forget"], {
    since: poolViewSince,
    unknown: "placeholder",
  }),
  coordinator: ref,
  target: ref.nullable(),
  phase: openEnum(["preparing", "prepared", "uncertain", "delivering", "finished"], {
    since: poolViewSince,
    unknown: "placeholder",
  }),
  pending: refs,
  cut: refs,
  outcome: openEnum(["committed", "aborted"], {
    since: poolViewSince,
    unknown: "placeholder",
  }).nullable(),
})

/** An authoritative replacement snapshot; reading it never creates or joins a pool. */
export const poolView = z
  .strictObject({
    self: ref,
    slot: poolSlot.nullable(),
    version: poolId.nullable(),
    members: z
      .array(
        z.strictObject({
          runner: ref,
          direct: z.boolean(),
          through: poolRunnerId.optional(),
          away: z.literal(true).optional(),
          pool: machinePool,
          blocking: ref.optional(),
        }),
      )
      .max(65)
      .refine(
        (items) => ordered(items, (item) => item.runner.id),
        "Members must be UUID-sorted and distinct.",
      ),
    confirmations: z
      .array(
        z.strictObject({
          peer: poolRunnerId,
          joining: poolRunnerId,
          tx: poolId,
          phones: z.number().int().min(1).max(64),
        }),
      )
      .max(64)
      .optional(),
    requests: z
      .array(
        z.strictObject({
          peer: ref,
          tx: poolId.nullable(),
          phase: openEnum(["requested", "review", "confirming", "waiting", "withdrawn"], {
            since: poolViewSince,
            unknown: "placeholder",
          }),
        }),
      )
      .max(64)
      .refine(
        (items) => ordered(items, (item) => item.peer.id),
        "Requests must be UUID-sorted and distinct.",
      ),
    admissions: z
      .array(
        z.strictObject({
          tx: poolId,
          digest: poolHash,
          sponsor: ref,
          joining: ref,
          slot: poolSlot,
          version: poolId,
          phase: openEnum(["review", "waiting", "withdrawn"], {
            since: poolViewSince,
            unknown: "placeholder",
          }),
        }),
      )
      .max(64)
      .refine(
        (items) => ordered(items, (item) => item.tx),
        "Admissions must be tx-sorted and distinct.",
      ),
    change: change.nullable(),
    lastChange: change.nullable(),
    // Runtime orders the latest finished entries by completion, retaining every active tx.
    recent: z
      .array(change.pick({ tx: true, action: true, phase: true, outcome: true }))
      .max(96)
      .refine(
        (items) =>
          new Set(items.map((item) => item.tx)).size === items.length &&
          items.filter((item) => item.phase === "finished").length <= 32 &&
          items.filter((item) => item.phase !== "finished").length <= 64,
        "Recent changes have distinct transactions, at most 64 active and 32 finished.",
      ),
  })
  .refine(
    (view) =>
      (view.slot === null) === (view.version === null) &&
      (view.slot === null
        ? view.members.length === 0
        : view.members.some((member) => member.runner.id === view.self.id && !member.direct)) &&
      view.members.every((member) => member.runner.id !== view.self.id || !member.direct),
    "A configured view includes self without a direct edge, and an unconfigured view has no roster.",
  )
  .refine(
    (view) => new TextEncoder().encode(JSON.stringify(view)).length <= maxPoolViewBytes,
    "An encoded pool view must fit within 192 KiB.",
  )

export type PoolView = z.infer<typeof poolView>

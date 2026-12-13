import { z } from "zod"

import { runnerRef } from "./machines.js"
import { inputUnion, openEnum } from "./open.js"
import { poolDeviceRevoke } from "./pool-device.js"
import {
  poolLinkSince,
  poolHash,
  poolHostKey,
  poolId,
  poolOrigin,
  poolRecoverySince,
  poolSurrenderSince,
  poolRunnerId,
  poolSlot,
} from "./pool-fields.js"
import { poolAdmissionRequest } from "./pool-machines.js"
import { stamp } from "./preferences.js"

export {
  poolLinkSince,
  poolStatusSince,
  poolHash,
  poolHostKey,
  poolId,
  poolOrigin,
  poolRecoverySince,
  poolSurrenderSince,
  poolRunnerId,
  poolSlot,
} from "./pool-fields.js"

/** Dormant pool readers; sharing requires the later recovery protocol. */
export const linkTunnelSince = 50
export const maxLinkTunnelBytes = 192 * 1024
export const maxPoolMembers = 65
export const maxPoolEdges = 2080
export const maxPoolDrops = 1024

export const poolHead = z.strictObject({ slot: poolSlot, born: stamp, founder: poolRunnerId })

export const poolMember = z.strictObject({
  runnerId: poolRunnerId,
  member: poolId,
  name: runnerRef.shape.name,
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(),
  hostKey: poolHostKey.nullable(),
})

const edge = z.tuple([
  z
    .number()
    .int()
    .min(0)
    .max(maxPoolMembers - 1),
  z
    .number()
    .int()
    .min(0)
    .max(maxPoolMembers - 1),
  poolId,
])

const sorted = (values: readonly string[]): boolean =>
  values.every((value, index) => index === 0 || values[index - 1]! < value)

export const poolRoster = z
  .strictObject({
    head: poolHead.nullable(),
    version: poolId,
    members: z.array(poolMember).min(1).max(maxPoolMembers),
    edges: z.array(edge).max(maxPoolEdges),
    drops: z.number().int().min(0).max(maxPoolDrops),
    dropHash: poolHash,
  })
  .refine((roster) => {
    if (!sorted(roster.members.map((member) => member.runnerId))) return false
    if (new Set(roster.members.map((member) => member.member)).size !== roster.members.length)
      return false
    const keys = roster.members.flatMap((member) =>
      member.hostKey === null ? [] : [member.hostKey],
    )
    if (new Set(keys).size !== keys.length) return false
    if (new Set(roster.edges.map((entry) => entry[2])).size !== roster.edges.length) return false
    return roster.edges.every(([a, b, id], index) => {
      if (a >= b || b >= roster.members.length) return false
      if (index === 0) return true
      const previous = roster.edges[index - 1]!
      return (
        a > previous[0] ||
        (a === previous[0] && (b > previous[1] || (b === previous[1] && id > previous[2])))
      )
    })
  }, "A roster has sorted, distinct members, public keys and valid edges.")

const hashes = z
  .array(poolHash)
  .min(1)
  .max(2)
  .refine(sorted, "Roster hashes must be sorted and distinct.")
const join = z.strictObject({
  edge: poolId,
  issuer: poolRunnerId,
  redeemer: poolRunnerId,
  joining: poolRunnerId,
  destination: poolSlot,
})

export const poolProposal = z
  .strictObject({
    action: z.enum(["join", "edge", "remove", "split", "rotate", "forget"]),
    target: poolRunnerId.nullable(),
    before: hashes,
    after: hashes,
    participants: z.array(poolRunnerId).min(1).max(maxPoolMembers).refine(sorted),
    join: join.optional(),
  })
  .refine(
    (proposal) =>
      (proposal.action === "join") === (proposal.join !== undefined) &&
      (proposal.action === "remove" || proposal.action === "split"
        ? proposal.target !== null && proposal.participants.includes(proposal.target)
        : proposal.target === null) &&
      (proposal.action !== "split" || proposal.after.length === 2),
    "A proposal names its target and includes join details only for a join.",
  )

export const poolChangeRef = z.strictObject({ tx: poolId, coordinator: poolRunnerId })
const change = { ...poolChangeRef.shape, to: poolRunnerId, digest: poolHash }
const total = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const phase = z.enum(["vote", "final"])

export const poolRevokes = z.strictObject({ count: total, hash: poolHash })
export const poolHandoffReceipt = z.strictObject({
  tx: poolId,
  digest: poolHash,
  slot: poolSlot,
  voter: poolRunnerId,
  recipient: poolRunnerId,
  phase,
  ...poolRevokes.shape,
})

const handoff = z
  .strictObject({
    kind: z.literal("handoff"),
    tx: poolId,
    digest: poolHash,
    slot: poolSlot,
    by: poolRunnerId,
    phase,
    ...poolRevokes.shape,
    index: total,
    items: z.array(poolDeviceRevoke).max(64),
  })
  .refine(
    (page) =>
      page.items.every(
        (item, index) =>
          item.key.slot === page.slot &&
          (index === 0 || page.items[index - 1]!.device.id < item.device.id),
      ) &&
      (page.count === 0
        ? page.index === 0 && page.items.length === 0
        : page.items.length > 0 &&
          page.index < page.count &&
          page.items.length <= page.count - page.index),
    "A handoff page is a sorted, bounded part of its immutable slot batch.",
  )

const candidateFields = {
  tx: poolId,
  coordinator: poolRunnerId,
  to: poolRunnerId,
  head: poolHead,
  version: poolId,
}
const candidateParticipants = z.array(poolRunnerId).min(1).max(maxPoolMembers).refine(sorted)

/** Every recovery runner requires the exact willing tree, including on an unrestricted cut.
 * The old wire shape remains readable solely for peers before revision 52. */
export const poolCandidate = z
  .strictObject({
    kind: z.literal("candidate"),
    participants: candidateParticipants,
    ...candidateFields,
  })
  .refine(
    (input) =>
      input.participants.includes(input.coordinator) && input.participants.includes(input.to),
    "A candidate request must name its coordinator and addressee as participants.",
  )

export type PoolCandidate = z.infer<typeof poolCandidate>

/** Apply at dispatch before any revision 52 candidate is routed, staged or forwarded. */
export const isPoolCandidate = (input: unknown): input is PoolCandidate =>
  poolCandidate.safeParse(input).success
const relay = z
  .string()
  .min(1)
  .max(2048)
  .refine((text) => {
    try {
      const url = new URL(text)
      return url.protocol === "https:" && !url.username && !url.password && !url.hash && !url.search
    } catch {
      return false
    }
  }, "A pool relay must be an absolute HTTPS base URL.")
const secret = z
  .string()
  .max(256)
  .refine((text) => {
    const bytes = new TextEncoder().encode(text).length
    return bytes >= 32 && bytes <= 256
  })

/** New recovery and consent tags are gated independently from the revision 50 readers. */
export const linkTunnelInput = inputUnion(
  "kind",
  [
    z.strictObject({
      kind: z.literal("offer"),
      tx: poolId,
      roster: poolRoster,
      // Since 53. Bound to this live verified session and exact committed roster.
      surrender: z.literal(true).optional(),
      // Since 52. Public service hints only. These observations cannot change the voting roster.
      capabilities: z
        .array(
          z.tuple([
            z
              .number()
              .int()
              .min(0)
              .max(maxPoolMembers - 1),
            z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
          ]),
        )
        .max(maxPoolMembers)
        .refine((rows) => rows.every(([index], i) => i === 0 || rows[i - 1]![0] < index))
        .optional(),
    }),
    z.strictObject({
      kind: z.literal("candidate"),
      // Since 52. Required at dispatch, omitted only by the dormant revision 50/51 readers.
      participants: candidateParticipants.optional(),
      ...candidateFields,
    }),
    z.strictObject({ kind: z.literal("snapshot"), tx: poolId, hash: poolHash, roster: poolRoster }),
    z.strictObject({
      kind: z.literal("drop"),
      tx: poolId,
      hash: poolHash,
      slot: poolSlot,
      member: poolId,
      runnerId: poolRunnerId,
      hostKey: poolHostKey.nullable(),
    }),
    z.strictObject({
      kind: z.literal("prepare"),
      ...change,
      proposal: poolProposal,
      surrender: z.literal(true).optional(),
    }),
    z.strictObject({ kind: z.literal("commit"), ...change }),
    z.strictObject({
      kind: z.literal("abort"),
      ...change,
      // Since 52. Reconstruct a lost probe only to reject a never-prepared change.
      route: z
        .strictObject({
          proposal: poolProposal,
          roster: poolRoster,
          // Since 53, preserve the replay floor even when a restart lost the probe.
          surrender: z.literal(true).optional(),
        })
        .optional(),
    }),
    z.strictObject({ kind: z.literal("status"), ...change, contender: poolChangeRef.optional() }),
    z.strictObject({
      kind: z.literal("barrier"),
      tx: poolId,
      phase: z.enum(["dropped", "revoked", "synced"]),
      by: poolRunnerId,
    }),
    z.strictObject({
      kind: z.literal("switch"),
      tx: poolId,
      slot: poolSlot,
      version: poolId,
      enabled: z.boolean(),
      enabledAt: stamp,
    }),
    z.strictObject({
      kind: z.literal("state"),
      tx: poolId,
      head: poolHead,
      version: poolId,
      seed: poolHash,
      enabled: z.boolean(),
      enabledAt: stamp,
      relay,
      secret: secret.nullable(),
      relayAt: stamp,
      origin: poolOrigin.nullable(),
      epoch: poolId.nullable(),
      nextEpoch: poolId.nullable(),
      retired: poolId.nullable(),
    }),
    z.strictObject({
      kind: z.literal("host"),
      tx: poolId,
      slot: poolSlot,
      version: poolId,
      runnerId: poolRunnerId,
      member: poolId,
      hostKey: poolHostKey,
      hosting: z.enum(["pending", "ready", "update-relay", "slot-full"]),
    }),
    z.strictObject({
      kind: z.literal("check"),
      tx: poolId,
      slot: poolSlot,
      runnerId: poolRunnerId,
    }),
    z.strictObject({
      kind: z.literal("enrolled"),
      tx: poolId,
      slot: poolSlot,
      origin: poolOrigin,
      epoch: poolId,
      id: poolId,
      runnerId: poolRunnerId,
      member: poolId,
      hostKey: poolHostKey,
    }),
    z.strictObject({ kind: z.literal("retire"), tx: poolId, slot: poolSlot, epoch: poolId }),
    handoff,
    z.strictObject({ kind: z.literal("receipt"), tx: poolId, digest: poolHash, by: poolRunnerId }),
    z.strictObject({ kind: z.literal("release"), tx: poolId, digest: poolHash }),
    // Only the two authenticated endpoints use these messages. The admission
    // and vote sent to the rest of the roster keep their original format.
    z.strictObject({
      kind: z.literal("linkIntent"),
      edge: poolId,
      issuer: poolRunnerId,
      redeemer: poolRunnerId,
      configured: z.boolean(),
      members: z.number().int().min(1).max(65),
    }),
    // A changed issuer can wake the redeemer. This carries no admission or consent.
    z.strictObject({ kind: z.literal("linkRetry"), edge: poolId }),
    z.strictObject({
      kind: z.literal("confirmJoin"),
      edge: poolId,
      tx: poolId,
      digest: poolHash,
      attempt: poolId,
    }),
    z.strictObject({ kind: z.literal("askJoin"), edge: poolId }),
    z.strictObject({
      kind: z.literal("joinRequest"),
      linked: z
        .strictObject({ attempt: poolId, phones: z.number().int().min(0).max(64) })
        .optional(),
      surrender: z.literal(true).optional(),
      edge: poolId,
      issuer: poolRunnerId,
      redeemer: poolRunnerId,
      joining: runnerRef.extend({ id: poolRunnerId }),
      member: poolId,
      hostKey: poolHostKey,
      version: poolId,
      before: poolHash,
    }),
    z.strictObject({
      kind: z.literal("preview"),
      request: poolAdmissionRequest,
      attempt: poolId.optional(),
    }),
    z.strictObject({
      kind: z.literal("surrender"),
      tx: poolId,
      digest: poolHash,
      edge: poolId,
      member: poolId,
    }),
    z.strictObject({
      kind: z.literal("joinConsent"),
      tx: poolId,
      digest: poolHash,
      edge: poolId,
      member: poolId,
      allow: z.boolean(),
    }),
    z.strictObject({
      kind: z.literal("admission"),
      request: poolAdmissionRequest,
      to: poolRunnerId,
    }),
    z.strictObject({
      kind: z.literal("admissionDecision"),
      tx: poolId,
      digest: poolHash,
      sponsor: poolRunnerId,
      edge: poolId,
      member: poolId,
      slot: poolSlot,
      version: poolId,
      by: poolRunnerId,
      allow: z.boolean(),
    }),
    z.strictObject({
      kind: z.literal("withdrawAdmission"),
      tx: poolId,
      digest: poolHash,
      sponsor: poolRunnerId,
      version: poolId,
      to: poolRunnerId,
    }),
  ],
  {
    since: {
      enrolled: poolRecoverySince,
      retire: poolRecoverySince,
      handoff: poolRecoverySince,
      receipt: poolRecoverySince,
      release: poolRecoverySince,
      linkIntent: poolLinkSince,
      linkRetry: poolLinkSince,
      confirmJoin: poolLinkSince,
      askJoin: poolRecoverySince,
      joinRequest: poolRecoverySince,
      surrender: poolSurrenderSince,
      preview: poolRecoverySince,
      joinConsent: poolRecoverySince,
      admission: poolRecoverySince,
      admissionDecision: poolRecoverySince,
      withdrawAdmission: poolRecoverySince,
    },
  },
).refine(
  (input) => new TextEncoder().encode(JSON.stringify(input)).length <= maxLinkTunnelBytes,
  "A pool call may encode at most 192 KiB.",
)

/** Unknown answers cannot become votes or acknowledgements. No state or secrets are returned. */
export const linkTunnelAnswer = z
  .strictObject({
    result: openEnum(
      [
        "kept",
        "stale",
        "conflict",
        "full",
        "member-limit",
        "link-again",
        "sharing-settings",
        "machines-off",
        "update-relay",
        "merge-required",
        "outdated",
        "insecure-link",
        "ready",
        "pending",
        "prepared",
        "committed",
        "aborted",
        "unknown",
      ],
      { since: linkTunnelSince, unknown: { fallback: "conflict" } },
    ),
    tx: poolId.optional(),
    coordinator: poolRunnerId.optional(),
    digest: poolHash.optional(),
    by: poolRunnerId.optional(),
    version: poolId.nullable().optional(),
    held: poolChangeRef.optional(),
    revokes: poolRevokes.optional(),
    handoff: poolHandoffReceipt.nullable().optional(),
    slot: poolSlot.optional(),
    voter: poolRunnerId.optional(),
    recipient: poolRunnerId.optional(),
    phase: phase.optional(),
    count: total.optional(),
    hash: poolHash.optional(),
  })
  .refine((answer) => {
    const receiptFields = [
      answer.slot,
      answer.voter,
      answer.recipient,
      answer.phase,
      answer.count,
      answer.hash,
    ]
    if (receiptFields.some((field) => field !== undefined))
      return (
        answer.result === "kept" &&
        poolHandoffReceipt.safeParse({
          tx: answer.tx,
          digest: answer.digest,
          slot: answer.slot,
          voter: answer.voter,
          recipient: answer.recipient,
          phase: answer.phase,
          count: answer.count,
          hash: answer.hash,
        }).success &&
        answer.coordinator === undefined &&
        answer.by === undefined &&
        answer.version === undefined &&
        answer.held === undefined &&
        answer.revokes === undefined &&
        answer.handoff === undefined
      )
    if (answer.held !== undefined && answer.result !== "conflict") return false
    const fields = [answer.tx, answer.coordinator, answer.digest, answer.by, answer.version]
    const count = fields.filter((field) => field !== undefined).length
    if (count !== 0 && count !== fields.length) return false
    if (answer.revokes !== undefined || answer.handoff !== undefined) {
      if (answer.revokes === undefined || count !== fields.length) return false
      if (answer.result === "prepared" && answer.handoff === undefined) return false
      if (
        answer.handoff !== undefined &&
        answer.handoff !== null &&
        (answer.handoff.tx !== answer.tx ||
          answer.handoff.digest !== answer.digest ||
          answer.handoff.voter !== answer.by ||
          answer.handoff.count !== answer.revokes.count ||
          answer.handoff.hash !== answer.revokes.hash)
      )
        return false
      if (answer.handoff === null && answer.revokes.count !== 0) return false
    }
    if (["prepared", "committed", "aborted"].includes(answer.result))
      return count === fields.length && answer.version !== null
    return answer.result !== "unknown" || (count === fields.length && answer.version === null)
  }, "A change answer includes every recorded identity and its input version.")

export type PoolHead = z.infer<typeof poolHead>
export type PoolMember = z.infer<typeof poolMember>
export type PoolRoster = z.infer<typeof poolRoster>
export type PoolProposal = z.infer<typeof poolProposal>
export type LinkTunnelInput = z.infer<typeof linkTunnelInput>
export type LinkTunnelAnswer = z.infer<typeof linkTunnelAnswer>
export type PoolChangeRef = z.infer<typeof poolChangeRef>
export type PoolRevokes = z.infer<typeof poolRevokes>
export type PoolHandoffReceipt = z.infer<typeof poolHandoffReceipt>
export type PoolHandoffPhase = z.infer<typeof phase>
export type LinkTunnelKind = LinkTunnelInput["kind"]
export type LinkTunnelPayload<Kind extends LinkTunnelKind> = Extract<
  LinkTunnelInput,
  { kind: Kind }
>
export type LinkTunnelHandoff = LinkTunnelPayload<"handoff">
export type LinkTunnelEnrolled = LinkTunnelPayload<"enrolled">
export type LinkTunnelReceipt = LinkTunnelPayload<"receipt">
export type LinkTunnelRelease = LinkTunnelPayload<"release">
export type LinkTunnelJoinRequest = LinkTunnelPayload<"joinRequest">
export type LinkTunnelJoinConsent = LinkTunnelPayload<"joinConsent">
export type LinkTunnelAdmissionDecision = LinkTunnelPayload<"admissionDecision">

export type LinkTunnelSurrender = LinkTunnelPayload<"surrender">

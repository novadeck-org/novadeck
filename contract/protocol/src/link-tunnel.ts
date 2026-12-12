import { z } from "zod"

import { pageOrigin } from "./devices.js"
import { runnerId, runnerRef } from "./machines.js"
import { inputUnion, openEnum } from "./open.js"
import { stamp } from "./preferences.js"

/** Dormant pool readers; sharing requires the later recovery protocol. */
export const linkTunnelSince = 50
export const maxLinkTunnelBytes = 192 * 1024
export const maxPoolMembers = 65
export const maxPoolEdges = 2080
export const maxPoolDrops = 1024

// The final character checks the unused bits too: every accepted encoding decodes and
// recodes identically, without padding. A public key also has a canonical field element.
export const poolId = z.string().regex(/^[A-Za-z0-9_-]{21}[AQgw]$/)
export const poolHash = z.string().regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/)
export const poolRunnerId = runnerId.regex(/^[0-9a-f-]{36}$/)
export const poolSlot = z.string().regex(/^[a-z2-7]{26}$/)

const prime = (1n << 255n) - 19n
// The five low-order X25519 coordinates (including the quadratic twist's).
const lowOrder = new Set([
  0n,
  1n,
  prime - 1n,
  325606250916557431795983626356110631294008115727848805560023387167927233504n,
  39382357235489614581723060781553021112529911719440698176882885853963445705823n,
])

export const poolHostKey = poolHash.refine((key) => {
  if (!poolHash.safeParse(key).success) return false
  const bytes = atob(key.replaceAll("-", "+").replaceAll("_", "/") + "=")
  let value = 0n
  for (let index = bytes.length - 1; index >= 0; index--)
    value = (value << 8n) | BigInt(bytes.charCodeAt(index))
  return value < prime && !lowOrder.has(value)
}, "A host key must be a canonical, non-low-order X25519 public key.")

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

const poolChangeRef = z.strictObject({ tx: poolId, coordinator: poolRunnerId })
const change = { ...poolChangeRef.shape, to: poolRunnerId, digest: poolHash }
const origin = pageOrigin.refine((text) => {
  try {
    const url = new URL(text)
    return url.protocol === "https:" && url.origin === text
  } catch {
    return false
  }
}, "A pool origin must be a canonical HTTPS origin.")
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

/** Only revision 50 tags: later writers extend this union with their own since marks. */
export const linkTunnelInput = inputUnion(
  "kind",
  [
    z.strictObject({ kind: z.literal("offer"), tx: poolId, roster: poolRoster }),
    z.strictObject({
      kind: z.literal("candidate"),
      tx: poolId,
      coordinator: poolRunnerId,
      to: poolRunnerId,
      head: poolHead,
      version: poolId,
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
    z.strictObject({ kind: z.literal("prepare"), ...change, proposal: poolProposal }),
    z.strictObject({ kind: z.literal("commit"), ...change }),
    z.strictObject({ kind: z.literal("abort"), ...change }),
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
      origin: origin.nullable(),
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
  ],
  { since: {} },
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
  })
  .refine((answer) => {
    if (answer.held !== undefined && answer.result !== "conflict") return false
    const fields = [answer.tx, answer.coordinator, answer.digest, answer.by, answer.version]
    const count = fields.filter((field) => field !== undefined).length
    if (count !== 0 && count !== fields.length) return false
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

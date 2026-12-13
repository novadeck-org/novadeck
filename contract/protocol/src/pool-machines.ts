import { z } from "zod"

import { maxDevices } from "./devices.js"
import { runnerRef } from "./machines.js"
import { poolHash, poolId, poolRunnerId, poolSlot } from "./pool-fields.js"

const ref = runnerRef.extend({ id: poolRunnerId })
const refs = (minimum: number, maximum = 65) =>
  z
    .array(ref)
    .min(minimum)
    .max(maximum)
    .refine(
      (roster) => roster.every((member, index) => index === 0 || roster[index - 1]!.id < member.id),
      "Machines must be distinct and sorted by UUID.",
    )

/** Safe display of a proposed result; it carries names and identities, never prior pool data. */
export const poolAdmissionRequest = z
  .strictObject({
    tx: poolId,
    digest: poolHash,
    sponsor: poolRunnerId,
    edge: poolId,
    issuer: poolRunnerId,
    redeemer: poolRunnerId,
    joining: ref,
    member: poolId,
    slot: poolSlot,
    version: poolId,
    roster: refs(2),
  })
  .refine(
    (request) =>
      request.sponsor !== request.joining.id &&
      request.roster.some((member) => member.id === request.sponsor) &&
      request.roster.some((member) => member.id === request.joining.id),
    "An admission displays both the sponsor and the joining machine.",
  )

/** Only directly authorized destination sessions may list or approve this display. */
export const poolAdmission = z.strictObject({
  tx: poolId,
  digest: poolHash,
  sponsor: ref,
  joining: ref,
  slot: poolSlot,
  roster: refs(2),
})

export const poolLinkPlan = z.strictObject({
  request: poolAdmissionRequest,
  phones: z.number().int().positive().max(maxDevices),
})
export type PoolLinkPlan = z.infer<typeof poolLinkPlan>

export const poolRemovePlan = z.strictObject({
  tx: poolId,
  cut: refs(0),
  away: refs(0),
  keep: refs(1).optional(),
  phones: z.number().int().min(0).max(maxDevices).optional(),
})
export const poolForgetPlan = z.strictObject({
  tx: poolId,
  keep: refs(1),
  away: refs(0),
  excluded: refs(0),
})
export const poolJoinPlan = z.strictObject({
  tx: poolId,
  slot: poolSlot,
  roster: refs(1, 64),
  phones: z.number().int().min(0).max(maxDevices),
})
export const poolRemoval = z.strictObject({ tx: poolId, pending: refs(0), cut: refs(0) })

/** An explicit completion of a decided cut. An absent input retains the legacy edge-only call. */
export const linkDropInput = z.union([
  z.void(),
  z.strictObject({
    scope: z.enum(["edge", "member"]),
    edge: poolId,
    slot: poolSlot,
    member: poolId,
  }),
])

export type PoolAdmissionRequest = z.infer<typeof poolAdmissionRequest>
export type PoolAdmission = z.infer<typeof poolAdmission>
export type PoolRemovePlan = z.infer<typeof poolRemovePlan>
export type PoolForgetPlan = z.infer<typeof poolForgetPlan>
export type PoolJoinPlan = z.infer<typeof poolJoinPlan>
export type PoolRemoval = z.infer<typeof poolRemoval>
export type LinkDropInput = z.infer<typeof linkDropInput>

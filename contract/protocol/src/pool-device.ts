import { z } from "zod"

import { deviceName, linkedDevice, pageOrigin } from "./devices.js"
import { openEnum } from "./open.js"
import { poolId, poolOrigin, poolRecoverySince, poolRunnerId, poolSlot } from "./pool-fields.js"

const prime = (1n << 256n) - (1n << 224n) + (1n << 192n) + (1n << 96n) - 1n
const b = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn
const encoded = z.string().regex(/^[A-Za-z0-9_-]{86}[AEIMQUYcgkosw048]$/)

/** A canonical uncompressed SEC1 P-256 point, not the point at infinity. */
export const poolDevicePublicKey = encoded.refine((key) => {
  if (!encoded.safeParse(key).success) return false
  const bytes = atob(key.replaceAll("-", "+").replaceAll("_", "/") + "=")
  if (bytes.charCodeAt(0) !== 4) return false
  const coordinate = (start: number): bigint => {
    let value = 0n
    for (let index = start; index < start + 32; index++)
      value = (value << 8n) | BigInt(bytes.charCodeAt(index))
    return value
  }
  const x = coordinate(1)
  const y = coordinate(33)
  if (x >= prime || y >= prime) return false
  return (y * y - (x * x * x - 3n * x + b)) % prime === 0n
}, "A device key must be a canonical uncompressed P-256 point.")

const keyFields = {
  slot: poolSlot,
  origin: poolOrigin,
  epoch: poolId,
  publicKey: poolDevicePublicKey,
  pairedBy: poolRunnerId,
}

/** Provenance stays with the original pairing runner through forwarding and removal. */
export const poolDeviceKey = z.strictObject({ kind: z.enum(["enrol", "revoke"]), ...keyFields })

const device = z.strictObject({ id: poolId, name: deviceName })

/** Safe even if an old reader drops `key`: its remaining operation only revokes a ticket. */
export const poolDeviceInput = z.strictObject({
  device,
  revoke: z.literal(true),
  key: poolDeviceKey,
})

export const poolDeviceRevoke = poolDeviceInput.extend({
  key: z.strictObject({ kind: z.literal("revoke"), ...keyFields }),
})

/** Legacy device and desktop-app variants remain intact. Pool calls use the exact form above. */
export const linkDeviceInput = z
  .strictObject({
    device: linkedDevice,
    revoke: z.boolean(),
    asked: z.boolean().optional(),
    origin: pageOrigin.optional(),
    key: poolDeviceKey.optional(),
  })
  .refine(
    (input) => input.key === undefined || poolDeviceInput.safeParse(input).success,
    "A pool key call must revoke the old ticket and carry only its key and device identity.",
  )

export const poolKeyResults = ["enrolled", "revoked", "full", "wrong-pool", "conflict"] as const
export const poolKeyResult = openEnum(poolKeyResults, {
  since: poolRecoverySince,
  unknown: { fallback: "conflict" },
})

export type PoolDeviceKey = z.infer<typeof poolDeviceKey>
export type PoolDeviceInput = z.infer<typeof poolDeviceInput>
export type PoolDeviceRevoke = z.infer<typeof poolDeviceRevoke>
export type LinkDeviceInput = z.infer<typeof linkDeviceInput>
export type PoolKeyResult = z.infer<typeof poolKeyResult>

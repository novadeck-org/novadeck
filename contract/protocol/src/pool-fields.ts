import { z } from "zod"

import { pageOrigin } from "./devices.js"

/** The recovery runner can finish committed sharing decisions without enabling new pools. */
export const poolRecoverySince = 52

/** Configured singleton surrender requires agreement throughout both input pools. */
export const poolSurrenderSince = 53
export const poolLinkSince = 54
export const poolStatusSince = 55

// The final character checks the unused bits too: every accepted encoding decodes and
// recodes identically, without padding. A public key also has a canonical field element.
export const poolId = z.string().regex(/^[A-Za-z0-9_-]{21}[AQgw]$/)
export const poolHash = z.string().regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/)
export const poolRunnerId = z.uuid().regex(/^[0-9a-f-]{36}$/)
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

export const poolOrigin = pageOrigin.refine((text) => {
  try {
    const url = new URL(text)
    return url.protocol === "https:" && url.origin === text
  } catch {
    return false
  }
}, "A pool origin must be a canonical HTTPS origin.")

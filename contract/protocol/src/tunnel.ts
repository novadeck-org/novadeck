import { z } from "zod"

import { openEnum } from "./open.js"

// The tunnel (revision 46): a phone or browser reaches this computer from anywhere through a
// blind relay, end to end encrypted (architecture/tunnel-design.md). The person turns it on,
// picks a relay (Novadeck's, or their own with its admission secret), and pairs a phone with a
// link or QR code. Every call is the owner's alone.

/** How the relay last answered: `ok`, `paused` (drained), `unconfigured`, or `unknown` (unreached). */
export const tunnelRelayStates = ["ok", "paused", "unconfigured", "unknown"] as const

/**
 * Whom a relay that serves one computer at a time is bound to: this computer, another (which
 * `rebind` takes it over from), or none yet. Null for a relay that serves many (each its own
 * origin), or one not read yet.
 */
export const tunnelBindings = ["this", "other", "none"] as const

/** What the person sets: the relay's address (null for Novadeck's), on or off, an owner-mode secret. */
export const tunnelSettings = z.strictObject({
  relay: z.string().min(1).max(2048).nullable(),
  enabled: z.boolean(),
  /** Whether an owner-mode admission secret is kept; the secret itself is never answered. */
  secret: z.boolean(),
})

/** How many UTF-8 bytes a string is, as a relay counts its admission secret. */
const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length

/**
 * A change to the settings: each left out stays; a secret of null forgets it. `rebind` is "Use
 * this relay for this computer": on an owner-mode relay that serves one computer at a time (its
 * binding, `tunnelStatus.binding`), it takes the relay over from whichever computer it serves,
 * as a reinstall or a new computer of the same owner does. Not kept: one change asks once.
 */
export const tunnelChange = z.strictObject({
  relay: z.string().min(1).max(2048).nullable().optional(),
  enabled: z.boolean().optional(),
  // 32 to 256 UTF-8 bytes, as the relay takes it.
  secret: z
    .string()
    .max(256)
    .refine((secret) => utf8Bytes(secret) >= 32 && utf8Bytes(secret) <= 256, {
      message: "A relay's secret is 32 to 256 bytes.",
    })
    .nullable()
    .optional(),
  rebind: z.literal(true).optional(),
})

/**
 * How the tunnel stands: its slot and the slot's origin (none before it was first turned on),
 * the relay and its mode, whether the control connection is admitted now, and the relay's state.
 */
export const tunnelStatus = z.strictObject({
  enabled: z.boolean(),
  slot: z.string().length(26).nullable(),
  origin: z.string().max(2048).nullable(),
  relay: z.string().max(2048),
  mode: openEnum(["open", "owner"] as const, {
    since: 46,
    unknown: { fallback: "owner" },
  }).nullable(),
  connected: z.boolean(),
  relayState: openEnum(tunnelRelayStates, { since: 46, unknown: { fallback: "unknown" } }),
  // An unknown kind is read as this computer's, which offers nothing to do.
  binding: openEnum(tunnelBindings, { since: 46, unknown: { fallback: "this" } }).nullable(),
  /** Why it isn't connected, in words for the person, where it isn't. */
  problem: z.string().max(512).optional(),
  /** The phones paired on this slot, not revoked. */
  phones: z.number().int().min(0),
})

/** A pairing link: one use, good for ten minutes, bound to this slot and relay. */
export const tunnelInvite = z.strictObject({
  url: z.string().max(4096),
  expiresAt: z.number(),
})

export type TunnelSettings = z.infer<typeof tunnelSettings>
export type TunnelChange = z.infer<typeof tunnelChange>
export type TunnelStatus = z.infer<typeof tunnelStatus>
export type TunnelInvite = z.infer<typeof tunnelInvite>
export type TunnelRelayState = (typeof tunnelRelayStates)[number]
export type TunnelBinding = (typeof tunnelBindings)[number]

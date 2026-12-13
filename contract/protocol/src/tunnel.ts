import { z } from "zod"

import { runnerRef } from "./machines.js"
import { openEnum } from "./open.js"
import { poolRecoverySince } from "./pool-fields.js"
import { poolRemoval } from "./pool-machines.js"

// The tunnel (revision 46): a phone or browser reaches this computer from anywhere through a
// blind relay, end to end encrypted (architecture/tunnel-design.md). The person turns it on,
// picks a relay (Novadeck's, or their own with its admission secret), and pairs a phone with a
// link or QR code. Every call is the owner's alone.

/** The revision that admits typed pairing refusals and reports the relay protocol. */
export const tunnelInviteSince = 51

/** Why no pairing code can be issued on this machine now. */
export const tunnelInviteRefusals = [
  "not-admitted",
  "slot-full",
  "update-relay",
  "outdated",
  "unavailable",
] as const

/**
 * `TUNNEL_UNAVAILABLE` data for an admitted caller at revision 51 or later. An issuer is
 * named only after a live check confirmed it can issue a code; no code crosses machines.
 */
export const tunnelUnavailable = z.strictObject({
  reason: openEnum(tunnelInviteRefusals, {
    since: tunnelInviteSince,
    unknown: { fallback: "unavailable" },
  }),
  issuer: runnerRef.nullable(),
})

/** Relay control protocols; an unknown one cannot establish pairing availability. */
export const tunnelRelayProtocols = ["v1"] as const

const relayVersion = openEnum(tunnelRelayProtocols, {
  since: 57,
  unknown: "placeholder",
})

/** How the relay last answered: `ok`, `paused` (drained), `unconfigured`, or `unknown` (unreached). */
export const tunnelRelayStates = ["ok", "paused", "unconfigured", "unknown"] as const

/**
 * Whom a relay that serves one computer at a time is bound to: this computer, another (which
 * `rebind` takes it over from), or none yet. Null for a relay that serves many (each its own
 * origin), or one not read yet.
 */
export const tunnelBindings = ["this", "other", "none"] as const

/** Whether this build has the channel library that opens the tunnel (revision 47). */
export const tunnelLibraries = ["present", "missing"] as const

/**
 * Why the tunnel isn't connected, or what it lacks, as a kind a UI says in its own words
 * (revision 47), beside `problem`'s: Machines off here; no channel library in this build; a relay
 * address it can't use; the relay unreached, or the control socket lost and retried; this
 * computer's clock off from the relay's; an owner-mode relay not set up, or not taking the secret
 * (yet); the relay paused (no new phones) or taking no new computers; a one-computer relay serving
 * another (`binding: "other"`), or another copy of this computer holding the slot; no channel
 * version shared, where this build or the relay is the older; the relay's limits too tight; any
 * other refusal.
 */
export const tunnelReasons = [
  "machines-off",
  "no-library",
  "bad-address",
  "unreachable",
  "reconnecting",
  "clock",
  "unconfigured",
  "secret",
  "paused",
  "full",
  "other-computer",
  "replaced",
  "update-novadeck",
  "update-relay",
  "limits",
  "refused",
] as const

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
  /** Retired in revision 57. Keep only for the contract window. Never emit or use this field. */
  relayProtocol: openEnum(["r1", "r2"], {
    since: tunnelInviteSince,
    unknown: "placeholder",
  }).optional(),
  // Since 57: absent before admission or on an older runner. `newer` is unavailable.
  relayVersion: relayVersion.optional(),
  // Since 51: distinguishes this slot's host limit from the relay's new-slot limit.
  // Keep reason `full` for older readers whose reason enum cannot grow in this window.
  capacity: openEnum(["slot-full"], {
    since: tunnelInviteSince,
    unknown: "placeholder",
  }).optional(),
  // Since 52: an additive recovery reason; keep `reason:secret` for older readers.
  recovery: openEnum(["change-secret"], {
    since: poolRecoverySince,
    unknown: "placeholder",
  }).optional(),
  removal: poolRemoval.optional(),
  // An unknown kind is read as this computer's, which offers nothing to do.
  binding: openEnum(tunnelBindings, { since: 46, unknown: { fallback: "this" } }).nullable(),
  /**
   * Why it isn't connected, in words for the person, where it isn't; or what it lacks while it is
   * (a new secret the relay doesn't take yet, no channel version shared). While it's off, only
   * Machines off and a build with no library.
   */
  problem: z.string().max(512).optional(),
  /** The phones paired on this slot, not revoked. */
  phones: z.number().int().min(0),
  // From revision 47: whether this build can open the tunnel at all, known with it off too.
  // A value a later revision adds reads as missing: `reason` and `problem` still say why.
  library: openEnum(tunnelLibraries, { since: 47, unknown: { fallback: "missing" } }).optional(),
  // From revision 47: `problem`'s kind, set wherever it is.
  reason: openEnum(tunnelReasons, { since: 47, unknown: { fallback: "refused" } }).optional(),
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
export type TunnelLibrary = (typeof tunnelLibraries)[number]
export type TunnelReason = (typeof tunnelReasons)[number]
export type TunnelInviteRefusal = (typeof tunnelInviteRefusals)[number]
export type TunnelUnavailable = z.infer<typeof tunnelUnavailable>
export type TunnelRelayProtocol = z.infer<typeof relayVersion>

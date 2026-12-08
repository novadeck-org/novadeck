import { z } from "zod"

import { singleLine } from "./text.js"

// Devices with credentials of their own, which reach a standalone runner beside the owner's
// token (NOVADECK_TOKEN) and are revoked one at a time (dev-docs/backend-api.md, "Devices").

// How many devices a runner keeps credentials for at once; revoked ones don't count.
export const maxDevices = 64

/** A device's id: 16 random bytes in base64url, the public part of its credential. */
export const deviceId = z.string().regex(/^[A-Za-z0-9_-]{22}$/)

/** What the person calls a device, as "Phone": one line, 1 to 64 characters. */
export const deviceName = z.string().trim().min(1).max(64).regex(singleLine)

/** A device as the runner lists it; never its credential, which only `mint` answers, once. */
export const device = z.strictObject({
  id: deviceId,
  name: deviceName,
  // When it was minted, and when a session of it last proved itself or ended, in epoch ms.
  createdAt: z.number(),
  lastSeenAt: z.number().nullable(),
  // Whether a session of it is open now.
  connected: z.boolean(),
  // The web page it is bound to (`pageOrigin`), null for one that isn't a page, as a desktop
  // app; and the linked runner that asked for it here (`link.device`), null for one signed in
  // or minted here. Absent before revision 39, as null.
  origin: z.string().max(256).nullable().optional(),
  from: z.uuid().nullable().optional(),
})

/** A device just minted, with the credential it reaches the runner by: shown once, kept nowhere. */
export const mintedDevice = z.strictObject({
  device,
  // `ndd_<id>_<secret>`, given as the handshake's token.
  credential: z.string().min(1).max(512),
})

/**
 * The web page a device's credential is good from, as a browser names it in a request's
 * `Origin`: `https://host[:port]` (or `http:`), no path. A device a page signed in as is bound to
 * it, here and on every machine the page follows (revision 39).
 */
export const pageOrigin = z
  .string()
  .max(256)
  .regex(/^https?:\/\/[^\s/?#]+$/)

// A sign-in code's letters: Crockford's base32, which leaves out I, L, O and U, so what the
// person reads off one screen and types on another has no two letters alike.
const codeLetters = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

/**
 * A sign-in code as a runner makes it: 16 of Crockford's base32 letters (80 random bits) in
 * four groups, as `K7QM-2D9X-PR4T-HV8N`. A page trades it at the runner's `POST /sign-in`.
 */
export const signInCode = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/)

/** What a sign-in link's fragment starts with: `<address>/#sign-in=<code>`. */
export const signInFragment = "sign-in="

/**
 * The sign-in code in `text`, as a runner reads it: a code typed by hand (any case, dashes and
 * spaces anywhere, O read as 0, I and L as 1) or a whole sign-in link pasted, or `undefined` for
 * text that isn't one.
 */
export const readSignInCode = (text: string): string | undefined => {
  const at = text.lastIndexOf(`#${signInFragment}`)
  const given = at < 0 ? text : text.slice(at + 1 + signInFragment.length)
  const letters = given.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1")
  if (letters.length !== 16 || [...letters].some((letter) => !codeLetters.includes(letter)))
    return undefined
  return letters.match(/.{4}/g)!.join("-")
}

/**
 * What a sign-in asks with a code, on either way in: `POST /sign-in` on the runner's listener, and
 * a phone's sign-in over the tunnel, which adds its key. `code` is as the person typed it or the
 * link carried it; the runner reads it with `readSignInCode`. Keys it doesn't name are dropped.
 */
export const signInRequest = z.object({ code: z.string().max(256), name: deviceName })

/**
 * Why a sign-in is refused, checked in this order on either way in: a key's proof that doesn't
 * check, or an earlier device it says it replaces that doesn't (`bad-proof`, the tunnel's only); a
 * key the runner already has a device for, revoked or not (`known-key`, so a sign-in whose answer
 * was lost never comes back as a spent code); a code wrong, spent or expired (`code`, as the
 * runner forgets a spent one and can't tell those apart); and `maxDevices` already (`full`, the
 * code still good). `POST /sign-in` alone is also refused while the Machines switch is off
 * (`off`), or from no web page (`origin`).
 */
export const signInRefusals = ["bad-proof", "known-key", "code", "full", "off", "origin"] as const

/**
 * A sign-in link a phone or browser signs in with (`devices.invite`): one use, good for ten
 * minutes, kept in memory only. `url` is `<NOVADECK_PUBLIC_URL>/#sign-in=<code>`, the code in
 * the fragment so it never reaches a log; `code` is the same, to type by hand.
 */
export const deviceInvite = z.strictObject({
  url: z.string().min(1).max(2048),
  code: signInCode,
  // When it stops being good, in epoch ms.
  expiresAt: z.number(),
})

/**
 * A phone or browser signed in on this runner, as the person is told once (revision 39): the
 * device, when, and whether one of their frontends marked it read (`devices.readSignIns`), as
 * it is once that device is signed out.
 */
export const deviceSignIn = z.strictObject({
  id: z.string().min(1).max(64),
  device: z.strictObject({ id: deviceId, name: deviceName }),
  // In epoch ms.
  at: z.number(),
  read: z.boolean(),
})

/** How many sign-ins a runner keeps to tell (`devices.signIns`): the newest. */
export const maxDeviceSignIns = 16

/**
 * One of the person's frontends as a linked runner names it to this one (`link.device`): a
 * device of that runner, by its id and name there, or that runner's own desktop app, by the id
 * that runner keeps for it. This runner keeps it beside the asking runner's id, so each has one
 * credential here at most.
 */
export const linkedDevice = z.union([
  z.strictObject({ id: deviceId, name: deviceName }),
  z.strictObject({ app: deviceId }),
])

/**
 * The names a runner's own devices go by now, as it tells a linked runner (`link.names`,
 * revision 40), which keeps rows for them: one per device, `maxDevices` at most.
 */
export const linkedNames = z.strictObject({
  devices: z.array(z.strictObject({ id: deviceId, name: deviceName })).max(maxDevices),
})

export type Device = z.infer<typeof device>
export type DeviceInvite = z.infer<typeof deviceInvite>
export type DeviceSignIn = z.infer<typeof deviceSignIn>
export type LinkedDevice = z.infer<typeof linkedDevice>
export type LinkedNames = z.infer<typeof linkedNames>
export type MintedDevice = z.infer<typeof mintedDevice>
export type SignInRequest = z.infer<typeof signInRequest>
export type SignInRefusal = (typeof signInRefusals)[number]

// A device's own credential: `ndd_<id>_<secret>`, where `id` is 16 random bytes and `secret`
// 32, each in base64url. The id is public, the key the runner looks the device up by, so no
// comparison runs over every device; the secret is what proves it, of which the runner keeps
// only a hash. A link's credential, which a linked runner dials in with, is the same but for
// its prefix (`ndl_`) and the label hashed with it (`CredentialKind`).
//
// The hash is SHA-256, not a slow key derivation, and not keyed: the secret is 256 random
// bits, so no guess at it from a leaked hash can succeed, however fast each guess is, and a
// key kept apart from the database would guard nothing a leaked database doesn't already
// show. The id and a label go into it, so a hash proves only the one secret of the one device.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"

/** Whose credential it is: its prefix, and the label its hash is taken with. */
export type CredentialKind = { readonly prefix: string; readonly label: string }

/** A device's own credential. */
export const deviceCredential: CredentialKind = { prefix: "ndd_", label: "device" }
/** A linked runner's, which it dials in with. */
export const linkCredential: CredentialKind = { prefix: "ndl_", label: "link" }

const shape = /^([A-Za-z0-9_-]{22})_([A-Za-z0-9_-]{43})$/

/** A credential as its parts. */
export type Credential = { readonly id: string; readonly secret: string }

/** A new credential of `kind`, its id and its secret, from the system's random source. */
export const mintCredential = (
  kind: CredentialKind = deviceCredential,
): Credential & { readonly token: string } => {
  const id = randomBytes(16).toString("base64url")
  const secret = randomBytes(32).toString("base64url")
  return { id, secret, token: `${kind.prefix}${id}_${secret}` }
}

/** The parts of a token that has the shape of a credential of `kind`, or `undefined`. */
export const readCredential = (
  token: string | undefined,
  kind: CredentialKind = deviceCredential,
): Credential | undefined => {
  if (token === undefined || !token.startsWith(kind.prefix)) return undefined
  const parts = shape.exec(token.slice(kind.prefix.length))
  return parts ? { id: parts[1]!, secret: parts[2]! } : undefined
}

/** What the runner keeps of a credential of `kind`: 32 bytes. */
export const secretHash = (
  { id, secret }: Credential,
  kind: CredentialKind = deviceCredential,
): Buffer =>
  createHash("sha256").update(`novadeck ${kind.label} credential\0${id}\0${secret}`).digest()

// Compared against when the id is unknown, so the answer takes as long either way.
const absent = Buffer.alloc(32)

/** Whether `credential` is the one `kept` is the hash of, in constant time. */
export const proves = (
  credential: Credential,
  kept: Uint8Array | null | undefined,
  kind: CredentialKind = deviceCredential,
): boolean => {
  const given = secretHash(credential, kind)
  const against = kept?.byteLength === 32 ? Buffer.from(kept) : absent
  return timingSafeEqual(given, against) && kept !== undefined && kept !== null
}

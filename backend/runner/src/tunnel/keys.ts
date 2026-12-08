// The tunnel's host keys (architecture/tunnel-design.md, §1; contract 1, §1.2): a slot key
// (Ed25519), whose public key names the slot, and a host key (X25519), the end-to-end identity a
// phone's channel checks and its QR code carries. Both are made when the tunnel is first turned on
// and again by "Forget every phone", which so makes a new slot. Kept as raw 32-byte private keys,
// the form the channel library takes.
import { createHash, createPrivateKey, createPublicKey, randomBytes } from "node:crypto"

/** A key pair as raw bytes: the 32-byte private key (an Ed25519 seed) and the public key. */
export type KeyPair = { readonly secretKey: Uint8Array; readonly publicKey: Uint8Array }

// PKCS #8 for a raw 32-byte private key, by curve (RFC 8410).
const pkcs8 = {
  ed25519: Buffer.from("302e020100300506032b657004220420", "hex"),
  x25519: Buffer.from("302e020100300506032b656e04220420", "hex"),
} as const

const publicOf = (curve: keyof typeof pkcs8, secretKey: Uint8Array): Uint8Array => {
  const key = createPrivateKey({
    key: Buffer.concat([pkcs8[curve], secretKey]),
    format: "der",
    type: "pkcs8",
  })
  const jwk = createPublicKey(key).export({ format: "jwk" })
  return Buffer.from(jwk.x!, "base64url")
}

/** The slot key pair of an Ed25519 seed. */
export const slotKeyOf = (seed: Uint8Array): KeyPair => ({
  secretKey: seed,
  publicKey: publicOf("ed25519", seed),
})

/** The host key pair of an X25519 private key. */
export const hostKeyOf = (secretKey: Uint8Array): KeyPair => ({
  secretKey,
  publicKey: publicOf("x25519", secretKey),
})

/** Two new private keys, from the system's random source: a slot key's seed and a host key. */
export const newKeys = (): { readonly slotKey: Uint8Array; readonly hostKey: Uint8Array } => ({
  slotKey: randomBytes(32),
  hostKey: randomBytes(32),
})

const base32 = "abcdefghijklmnopqrstuvwxyz234567"

/** The slot a slot key names: lowercase base32 of its public key's SHA-256, cut to 26 characters. */
export const slotOf = (slotPublicKey: Uint8Array): string => {
  const digest = createHash("sha256").update(slotPublicKey).digest()
  let bits = 0
  let value = 0
  let slot = ""
  for (const byte of digest) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5 && slot.length < 26) {
      slot += base32[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
    value &= (1 << bits) - 1
  }
  return slot.slice(0, 26)
}

/** The knock a guest sends first, from the host key: SHA-256("novadeck-tunnel knock" || key). */
export const knockOf = (hostPublicKey: Uint8Array): Uint8Array =>
  createHash("sha256").update("novadeck-tunnel knock").update(hostPublicKey).digest()

/** Where a slot lives on a relay: its origin, and the relay's paths on it. */
export type SlotPlace = {
  /** The slot's origin, as the admission signs it and a browser names it. */
  readonly origin: string
  /** Where to dial for the control socket, `/r1/host`. */
  readonly hostUrl: string
  /** Where to dial for a data socket, `/r1/data`. */
  readonly dataUrl: string
  /** The relay's `/version` and `/r1/state` on the slot's origin. */
  readonly versionUrl: string
  readonly stateUrl: string
}

// A relay on this computer, which plain http may reach: the admission header carries an owner's
// secret, never sent in the clear across a network.
const local = (hostname: string): boolean =>
  hostname === "localhost" ||
  hostname.endsWith(".localhost") ||
  hostname === "127.0.0.1" ||
  hostname === "[::1]"

/**
 * How a relay lays out its slots (contract 1, §1.2): each on its own hostname under the relay's
 * (`wildcard`, as Novadeck's), or the one slot it's bound to on its own (`single`, an owner's
 * relay that serves one computer at a time).
 */
export type RelayLayout = "wildcard" | "single"

/**
 * Where `slot` lives on the relay at `relay` (its address, such as `https://novadeck.link`): the
 * slot's own hostname under the relay's (`<slot>.<host>`), or in the single layout the relay's
 * own, over https where the relay's address is https or wss, else http (a relay on this computer
 * only), with the address's port where it isn't the scheme's own. Undefined for an address that
 * isn't one.
 */
export const slotPlace = (
  relay: string,
  slot: string,
  layout: RelayLayout = "wildcard",
): SlotPlace | undefined => {
  let url: URL
  try {
    url = new URL(relay)
  } catch {
    return undefined
  }
  const secure = url.protocol === "https:" || url.protocol === "wss:"
  if (!secure && url.protocol !== "http:" && url.protocol !== "ws:") return undefined
  if (!secure && !local(url.hostname.toLowerCase())) return undefined
  const port = url.port === "" || url.port === (secure ? "443" : "80") ? "" : `:${url.port}`
  const host = `${layout === "single" ? "" : `${slot}.`}${url.hostname.toLowerCase()}${port}`
  const origin = `${secure ? "https" : "http"}://${host}`
  const sockets = `${secure ? "wss" : "ws"}://${host}`
  return {
    origin,
    hostUrl: `${sockets}/r1/host`,
    dataUrl: `${sockets}/r1/data`,
    versionUrl: `${origin}/version`,
    stateUrl: `${origin}/r1/state`,
  }
}

/** Novadeck's own relay, used where the person names none. */
export const defaultRelay = "https://novadeck.link"

/**
 * The pairing link a phone opens: the slot's origin, with the link's format (`t1`), the host
 * key and the sign-in code in the fragment, which never reaches a server.
 */
export const pairingLink = (origin: string, hostPublicKey: Uint8Array, code: string): string =>
  `${origin}/#t1.${Buffer.from(hostPublicKey).toString("base64url")}.${code}`

import { createHash, webcrypto } from "node:crypto"

// A release's signature over its page's build (architecture/signed-builds-rfc.md, §2), checked
// the way a phone's browser will check it: ECDSA P-256 over SHA-256 of the statement's bytes,
// the signature as 64 bytes (P1363, the two integers at 32 bytes each), with WebCrypto.

const algorithm = { name: "ECDSA", namedCurve: "P-256" } as const

// Bytes in a buffer of their own, as WebCrypto takes them.
const own = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(bytes)

/** A public key, as WebCrypto holds one. */
export type PublicKey = webcrypto.CryptoKey

/** A P-256 public key from its SPKI DER bytes, or none for bytes that are no such key. */
export const publicKey = (spki: Uint8Array): Promise<PublicKey | undefined> =>
  webcrypto.subtle.importKey("spki", own(spki), algorithm, true, ["verify"]).catch(() => undefined)

/** A P-256 public key from its JWK, as the relay's policy lists one, or none for another shape. */
export const publicKeyOf = (jwk: unknown): Promise<PublicKey | undefined> =>
  typeof jwk !== "object" || jwk === null
    ? Promise.resolve(undefined)
    : webcrypto.subtle
        .importKey("jwk", jwk as webcrypto.JsonWebKey, algorithm, true, ["verify"])
        .catch(() => undefined)

/** Whether two public keys are the same point. */
export const sameKey = async (a: PublicKey, b: PublicKey): Promise<boolean> => {
  const [one, other] = await Promise.all(
    [a, b].map((key) => webcrypto.subtle.exportKey("jwk", key)),
  )
  return one!.x === other!.x && one!.y === other!.y
}

/** Whether `signature`, 64 bytes, is `key`'s over `statement`. */
export const verified = (
  key: PublicKey,
  signature: Uint8Array,
  statement: Uint8Array,
): Promise<boolean> =>
  signature.byteLength !== 64
    ? Promise.resolve(false)
    : webcrypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        key,
        own(signature),
        own(statement),
      )

/** A build's id: the SHA-256 of its statement's bytes, in hex. */
export const buildId = (statement: Uint8Array): string =>
  createHash("sha256").update(statement).digest("hex")

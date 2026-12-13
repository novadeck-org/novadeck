// A phone's key on the tunnel (architecture/tunnel-design.md, §2): the third kind of device,
// beside a credential and a page's cookie. Its secret is a non-extractable ECDSA P-256 key the
// phone keeps in IndexedDB at the slot's origin; the runner keeps only the public key, the
// uncompressed SEC1 point (65 bytes). Its id is base64url of the first 16 bytes of that point's
// SHA-256: 22 characters, the shape every device id has. The channel library
// (`@novadeck/link-client/host`) checks each proof's signature over its connection; the runner
// checks the device's record.
import { createHash, ECDH } from "node:crypto"

/** What a wire handshake's token starts with when it is a key's proof (the library's `k1.`). */
export const keyTokenPrefix = "k1."

/** The device id of a public key: 22 characters. */
export const keyId = (publicKey: Uint8Array): string =>
  createHash("sha256").update(publicKey).digest().subarray(0, 16).toString("base64url")

/** Whether the exact bytes encode a valid uncompressed SEC1 P-256 point. */
export const keyShaped = (bytes: Uint8Array): boolean => {
  if (bytes.byteLength !== 65 || bytes[0] !== 4) return false
  try {
    return Buffer.from(
      ECDH.convertKey(bytes, "prime256v1", undefined, undefined, "uncompressed"),
    ).equals(bytes)
  } catch {
    return false
  }
}

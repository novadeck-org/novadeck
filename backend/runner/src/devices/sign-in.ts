// Sign-in codes: how a phone or browser becomes one of the runner's devices
// (architecture/multi-runner-frontend.md, "Step 3b"). A device asks for a link
// (`devices.invite`), the person opens it on the phone, and the page the runner serves trades
// its code for a device credential of its own (`devices.pair`), the code its handshake's token.
//
// A code is 16 of Crockford's base32 letters, 80 random bits, short enough to type by hand.
// It is good once, for ten minutes, and kept in memory only, as its SHA-256: 80 bits can't be
// guessed in ten minutes through handshakes, however many sockets try, so a plain hash keyed by
// itself is enough, and nothing written to disk ever held one.
import { createHash, randomBytes, randomInt } from "node:crypto"

import { readSignInCode, signInFragment, type DeviceInvite } from "@novadeck/protocol"

/** How long a sign-in code is good for. */
export const signInMs = 10 * 60_000
// How many codes are good at once; a new one past them drops the oldest.
const maxCodes = 16
// Crockford's base32, as the contract reads a code (`readSignInCode`).
const letters = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

/**
 * The runner's own page as its public address (NOVADECK_PUBLIC_URL) names it: that origin's
 * `/`, over https or http as the address says (`wss:` is `https:`), and the origin a browser
 * that loaded it names; `undefined` for an address that isn't one.
 */
export const pageOf = (
  address: string,
): { readonly url: string; readonly origin: string } | undefined => {
  let url: URL
  try {
    url = new URL(address)
  } catch {
    return undefined
  }
  const protocol = { "https:": "https:", "wss:": "https:", "http:": "http:", "ws:": "http:" }[
    url.protocol
  ]
  if (protocol === undefined) return undefined
  const page = new URL(`${protocol}//${url.host}/`)
  return { url: page.toString(), origin: page.origin }
}

type Code = {
  // What names it in logs and its session: never the code itself.
  readonly id: string
  readonly expiresAt: number
}

const hashOf = (code: string): string => createHash("sha256").update(code).digest("base64url")

/** The runner's sign-in codes not yet spent, in memory. */
export class SignIns {
  // By the code's hash.
  private readonly codes = new Map<string, Code>()
  // The code's hash, by its id, to spend it by the id its session proved.
  private readonly ids = new Map<string, string>()

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * A new code, and its link: `page`, the runner's own page (its public address), with the code
   * in the fragment, so it never reaches a log.
   */
  make(page: string): DeviceInvite & { readonly id: string } {
    const now = this.now()
    this.drop(now)
    while (this.codes.size >= maxCodes) this.forget(this.codes.keys().next().value!)
    const code = Array.from({ length: 16 }, () => letters[randomInt(letters.length)])
      .join("")
      .match(/.{4}/g)!
      .join("-")
    const id = randomBytes(9).toString("base64url")
    const expiresAt = now + signInMs
    const hash = hashOf(code)
    this.codes.set(hash, { id, expiresAt })
    this.ids.set(id, hash)
    const url = new URL(page)
    url.search = ""
    url.hash = `${signInFragment}${code}`
    return { id, url: url.toString(), code, expiresAt }
  }

  /**
   * What a handshake's token proves of a code: its id while it is good, `false` for a code
   * spent, expired or never made, `undefined` for a token that isn't shaped as one.
   */
  verify(
    token: string | undefined,
  ): { readonly signIn: { readonly id: string } } | false | undefined {
    // Only a code as the runner wrote it: the page reads what the person typed first.
    if (token === undefined || token.length > 64 || readSignInCode(token) !== token)
      return undefined
    const code = token
    const kept = this.codes.get(hashOf(code))
    return kept !== undefined && kept.expiresAt > this.now() ? { signIn: { id: kept.id } } : false
  }

  /** Whether the code with `id` is still good: made, not spent, not expired. */
  good(id: string): boolean {
    const hash = this.ids.get(id)
    const kept = hash === undefined ? undefined : this.codes.get(hash)
    return kept !== undefined && kept.expiresAt > this.now()
  }

  /** Spends the code with `id`: whether it was still good, as only once it is. */
  spend(id: string): boolean {
    const hash = this.ids.get(id)
    const kept = hash === undefined ? undefined : this.codes.get(hash)
    if (hash !== undefined) this.forget(hash)
    return kept !== undefined && kept.expiresAt > this.now()
  }

  private drop(now: number): void {
    for (const [hash, code] of this.codes) if (code.expiresAt <= now) this.forget(hash)
  }

  private forget(hash: string): void {
    const code = this.codes.get(hash)
    this.codes.delete(hash)
    if (code !== undefined) this.ids.delete(code.id)
  }
}

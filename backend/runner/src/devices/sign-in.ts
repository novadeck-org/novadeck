// Sign-in codes: how a phone or browser becomes one of the runner's devices
// (architecture/multi-runner-frontend.md, "Step 3b"). A device asks for a link
// (`devices.invite`), the person opens it on the phone, and the page the runner serves trades
// its code at `POST /sign-in` for a device of its own, which an HttpOnly cookie then proves.
// And tickets: what a page is given for a machine it follows, in place of a credential.
//
// A code is 16 of Crockford's base32 letters, 80 random bits, short enough to type by hand.
// It is good once, for ten minutes, and kept in memory only, as its SHA-256: 80 bits can't be
// guessed in ten minutes, however many requests try, so a plain hash keyed by itself is enough,
// and nothing written to disk ever held one.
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
  // The code's hash, by its id, to spend it by.
  private readonly ids = new Map<string, string>()

  /**
   * `live`: how many codes are good at once; a new one past them drops the oldest. The tunnel's
   * are one: a new pairing code ends the one before it, so a link someone else saw stops working
   * once the person makes another.
   */
  constructor(
    private readonly now: () => number = Date.now,
    private readonly live: number = maxCodes,
  ) {}

  /**
   * A new code, and its link: `page`, the runner's own page (its public address), with the code
   * in the fragment, so it never reaches a log.
   */
  make(page: string): DeviceInvite & { readonly id: string } {
    const now = this.now()
    this.drop(now)
    while (this.codes.size >= this.live) this.forget(this.codes.keys().next().value!)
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

  /** The id of the code `text` names (as the person typed it) while it is good. */
  find(text: string): string | undefined {
    if (text.length > 2048) return undefined
    const code = readSignInCode(text)
    const kept = code === undefined ? undefined : this.codes.get(hashOf(code))
    return kept !== undefined && kept.expiresAt > this.now() ? kept.id : undefined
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

/** How long a ticket is good for: one handshake within it. */
export const ticketMs = 2 * 60_000
// How many tickets are good at once; a new one past them drops the oldest.
const maxTickets = 256
// The most one device holds at once.
const ticketsPerDevice = 4
// What a ticket starts with, as a device's credential starts with `ndd_`.
const ticketPrefix = "ndt_"

type Ticket = { readonly device: string; readonly origin: string; readonly expiresAt: number }

/**
 * Tickets: what a web page following this machine is given in place of a credential
 * (`link.device` with an origin). Each is good for one handshake within `ticketMs`, from its
 * page's origin, as the device row it was made for; kept in memory only, as its SHA-256.
 */
export class Tickets {
  private readonly tickets = new Map<string, Ticket>()

  constructor(private readonly now: () => number = Date.now) {}

  /** A new ticket for the device `device`, good from `origin`. */
  make(device: string, origin: string): { readonly ticket: string; readonly expiresAt: number } {
    const now = this.now()
    for (const [hash, ticket] of this.tickets)
      if (ticket.expiresAt <= now) this.tickets.delete(hash)
    // A few per device, its oldest dropped first, so one device asking in a loop can't push
    // other pages' tickets out.
    const own = [...this.tickets].filter(([, ticket]) => ticket.device === device)
    for (const [hash] of own.slice(0, Math.max(0, own.length - (ticketsPerDevice - 1))))
      this.tickets.delete(hash)
    while (this.tickets.size >= maxTickets) this.tickets.delete(this.tickets.keys().next().value!)
    const ticket = `${ticketPrefix}${randomBytes(32).toString("base64url")}`
    const expiresAt = now + ticketMs
    this.tickets.set(hashOf(ticket), { device, origin, expiresAt })
    return { ticket, expiresAt }
  }

  /**
   * Spends the ticket `token` from `origin`: the device it is good for; `stale` for one spent,
   * expired or never made, which the page asks its own runner for again; `false` for one from
   * another page; `undefined` for a token that isn't a ticket.
   */
  spend(
    token: string | undefined,
    origin: string | undefined,
  ): { readonly device: string } | "stale" | false | undefined {
    if (token === undefined || !token.startsWith(ticketPrefix) || token.length > 128)
      return undefined
    const hash = hashOf(token)
    const ticket = this.tickets.get(hash)
    // Once: tried from another page, it is spent all the same.
    this.tickets.delete(hash)
    if (ticket === undefined || ticket.expiresAt <= this.now()) return "stale"
    if (ticket.origin !== origin) return false
    return { device: ticket.device }
  }

  /** Forgets the tickets made for `device`, as it is signed out. */
  drop(device: string): void {
    for (const [hash, ticket] of this.tickets)
      if (ticket.device === device) this.tickets.delete(hash)
  }
}

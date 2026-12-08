import type { RunnerErrorCode } from "@novadeck/runner-client"
import { WireError, type Channel } from "@novadeck/wire"
import type { Transport } from "@novadeck/wire/client"

import { CodeRefused, SignInClosed } from "./http"

// The page over the tunnel (architecture/tunnel-design.md, §6): the app a phone loaded from the
// relay's service worker, under `/app/` on its slot's origin, reaching its one computer through
// the relay-served `/client.js` (novadeck-link's guest role, client/API.md). The loader at `/`
// pairs the phone; the app only connects, signs in again with a fresh code where it must, and
// signs out. One computer per page: no other machines are followed, and no device is invited.

/** The meta tag the tunnel form of the page carries (the runner's tunnel/page.ts). */
export const tunnelMode = (page: Document = document): boolean =>
  page.querySelector('meta[name="novadeck-transport"][content="tunnel"]') !== null

/** What the app uses of `/client.js`'s guest (client/API.md, `Guest`). */
export type TunnelGuest = {
  prepare(options?: { readonly signal?: AbortSignal }): Promise<unknown>
  connect(options?: {
    readonly prepared?: unknown
    readonly signal?: AbortSignal
  }): Promise<{ readonly channel: Channel; readonly token: string; readonly deviceId: string }>
  signIn(options: {
    readonly code: string
    readonly name: string
    readonly signal?: AbortSignal
  }): Promise<
    | { readonly ok: true; readonly device: { readonly id: string } }
    | { readonly ok: false; readonly reason: "code" | "known-key" | "bad-proof" }
    | { readonly ok: false; readonly reason: "refused"; readonly words: string }
  >
  signOut(options?: { readonly signal?: AbortSignal }): Promise<{ readonly told: boolean }>
  device(): Promise<{ readonly id: string; readonly state: "active" | "pending" } | null>
}

/** What `/client.js` exports, as far as the app uses it. */
export type ClientModule = {
  readonly apiVersion: number
  openGuest(options: { readonly slot: string }): Promise<TunnelGuest>
}

/** Where the relay serves the guest's client, on the slot's origin. */
const clientUrl: string = "/client.js"

/** The client API versions this app speaks. */
const apiVersions: ReadonlySet<number> = new Set([1])

/** Raised where the relay's `/client.js` can't be used: "this relay needs an update". */
export class RelayOutdated extends Error {
  override readonly name = "RelayOutdated"
}

/**
 * Whether `error` says the relay needs an update, as raised or as the wire wraps it (its `cause`):
 * nothing this page does mends it.
 */
export const relayOutdated = (error: unknown): boolean => {
  for (let each = error; each instanceof Error; each = each.cause)
    if (each instanceof RelayOutdated) return true
  return false
}

/** A `/client.js` error of a `kind` (client/API.md's `LinkError`). */
const kindOf = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "kind" in error && typeof error.kind === "string"
    ? error.kind
    : undefined

/** Whether the guest couldn't open for want of any computer pinned here (`openGuest`'s `unpaired`). */
export const guestUnpaired = (error: unknown): boolean => kindOf(error) === "unpaired"

/** The slot this page's origin names: its first label, 26 of `[a-z2-7]`; none in single layout. */
export const slotOfHost = (hostname: string): string | undefined => {
  const first = hostname.split(".")[0] ?? ""
  return /^[a-z2-7]{26}$/.test(first) ? first : undefined
}

/**
 * The guest for this page's slot: `/client.js` imported from the relay, checked for an API
 * version this app speaks, and opened for the slot its hostname names, or, on a single-origin
 * relay, the one its `/version` says it's bound to.
 */
export const openTunnelGuest = async (
  page: Pick<Window, "location"> = window,
  // The relay's own `/client.js`, by an address the build can't resolve, so it's fetched as is.
  load: () => Promise<unknown> = () => import(/* @vite-ignore */ clientUrl),
  fetcher: typeof fetch = fetch,
): Promise<TunnelGuest> => {
  let client: ClientModule
  try {
    client = (await load()) as ClientModule
  } catch {
    throw new RelayOutdated("The relay's client couldn't be loaded.")
  }
  if (!apiVersions.has(client.apiVersion) || typeof client.openGuest !== "function")
    throw new RelayOutdated(`The relay's client speaks API ${String(client.apiVersion)}.`)
  let slot = slotOfHost(page.location.hostname)
  if (slot === undefined) {
    const version = (await (
      await fetcher(new URL("/version", page.location.href), { cache: "no-store" })
    ).json()) as { readonly slot?: unknown }
    if (typeof version.slot === "string") slot = version.slot
  }
  if (slot === undefined) throw new RelayOutdated("The relay names no computer for this page.")
  return client.openGuest({ slot })
}

/**
 * The tunnel's channel as the wire's transport: each connection waits for the computer
 * (`prepare`, which has no timeout of its own: the relay holds it while the computer is away),
 * then connects in wire mode, whose token proves this phone's key over that connection. A phone
 * with no device here is refused as the wire refuses one, so the page asks to pair again.
 */
export const tunnelSocket = (guest: Promise<TunnelGuest>): Transport => {
  let token: string | undefined
  let prepared: unknown
  return {
    get token() {
      return token
    },
    async prepare(signal) {
      token = undefined
      prepared = undefined
      try {
        prepared = await (await guest).prepare({ signal })
      } catch (error) {
        throw failure(error)
      }
    },
    async connect(signal) {
      try {
        const connection = await (await guest).connect({ prepared, signal })
        token = connection.token
        return connection.channel
      } catch (error) {
        throw failure(error)
      } finally {
        prepared = undefined
      }
    },
  }
}

// What the wire is told of a guest's failure, the guest's own opening (`openGuest`) included.
const failure = (error: unknown): WireError<RunnerErrorCode> => {
  // The relay's client can't be used: no connection ever will be, until the page loads again.
  if (relayOutdated(error))
    return new WireError("CLOSED", "This relay needs an update.", { cause: error })
  if (kindOf(error) === "unpaired")
    return new WireError("UNAUTHORIZED", "This phone isn't paired.", { cause: error })
  if (kindOf(error) === "pin-mismatch")
    return new WireError(
      "UNAUTHORIZED",
      "This link is for another computer than the one this phone paired with.",
      { cause: error },
    )
  return new WireError("DISCONNECTED", "Novadeck can't reach the computer.", { cause: error })
}

/**
 * Pairs this phone again with a fresh code from the computer, as the page's sign-in does over
 * HTTP: resolves the device it made; `CodeRefused` for a code spent, expired or unknown, or one
 * this key already used; `SignInClosed` where the computer takes no sign-in now (full).
 */
export const tunnelSignIn =
  (guest: Promise<TunnelGuest>) =>
  async (code: string, name: string): Promise<string | undefined> => {
    let answer: Awaited<ReturnType<TunnelGuest["signIn"]>>
    try {
      answer = await (await guest).signIn({ code, name })
    } catch (error) {
      if (relayOutdated(error)) throw error
      throw new WireError("DISCONNECTED", "Novadeck can't reach the computer.")
    }
    if (answer.ok) return answer.device.id
    if (answer.reason === "refused") throw new SignInClosed("full")
    throw new CodeRefused(`The computer refused the code (${answer.reason}).`)
  }

/** Signs this phone out of its computer, and forgets its key here even where it can't tell it. */
export const tunnelSignOut = (guest: Promise<TunnelGuest>) => async (): Promise<void> => {
  await (await guest).signOut()
}

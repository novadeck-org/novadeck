import type { RunnerErrorCode } from "@novadeck/runner-client"
import { hasCode, WireError, type Channel } from "@novadeck/wire"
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
  prepare(options?: { readonly signal?: AbortSignal }): Promise<Prepared>
  connect(options?: { readonly prepared?: Prepared; readonly signal?: AbortSignal }): Promise<{
    readonly channel: Channel
    readonly token: string
    readonly deviceId: string
    // Settles once the connection ends, with what to do next.
    readonly ended?: Promise<Ending>
  }>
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

/** A socket the relay readied (`prepare`), which one `connect` uses, else is let go of. */
export type Prepared = { readonly abort: () => void }

/** How a connection ended, as client/API.md's `Ending` says it, as far as the app uses it. */
export type Ending = {
  readonly reason: string
  readonly advice: string
  readonly retryAfterMs?: number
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
export const relayOutdated = (error: unknown): boolean => outdated(error) === "relay"

/** The cause where a channel handshake with the key this phone pinned didn't check out. */
export class ConnectionUnchecked extends Error {
  override readonly name = "ConnectionUnchecked"
}

/** Whether `error`, or an error it was caused by, is a handshake that didn't check out. */
export const unchecked = (error: unknown): boolean => {
  for (let each = error; each instanceof Error; each = each.cause)
    if (each instanceof ConnectionUnchecked) return true
  return false
}

/** Raised where the computer says its Novadeck is too old for this page (4005 `update-host`). */
export class ComputerOutdated extends Error {
  override readonly name = "ComputerOutdated"
}

/**
 * Which part needs an update, where `error` says one does, as raised or as the wire wraps it
 * (its `cause`): the relay, or Novadeck on the computer. Nothing this page does mends either.
 */
export const outdated = (error: unknown): "relay" | "computer" | undefined => {
  for (let each = error; each instanceof Error; each = each.cause) {
    if (each instanceof RelayOutdated) return "relay"
    if (each instanceof ComputerOutdated) return "computer"
  }
  return undefined
}

/** A `/client.js` error of a `kind` (client/API.md's `LinkError`). */
const kindOf = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "kind" in error && typeof error.kind === "string"
    ? error.kind
    : undefined

/** How a connection ended, where a `LinkError` of kind `ended` says (client/API.md's `Ending`). */
const endingOf = (
  error: unknown,
): { readonly advice: string; readonly reason: string } | undefined => {
  if (kindOf(error) !== "ended") return undefined
  const ending = (error as { readonly ending?: unknown }).ending
  return typeof ending === "object" &&
    ending !== null &&
    "advice" in ending &&
    typeof ending.advice === "string"
    ? {
        advice: ending.advice,
        reason: "reason" in ending && typeof ending.reason === "string" ? ending.reason : "",
      }
    : undefined
}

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
 * relay, the one its `/version` says it's bound to. `RelayOutdated` where the relay answers but
 * its client can't be used; any other failure (the relay or the phone offline, no computer bound
 * yet) may pass.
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
  } catch (error) {
    // Only a relay that answers, yet serves no client, is too old: one that doesn't answer is
    // away, or this phone is offline, which passes.
    const answers = await fetcher(new URL("/version", page.location.href), { cache: "no-store" })
      .then((response) => response.ok)
      .catch(() => false)
    if (answers) throw new RelayOutdated("The relay's client couldn't be loaded.", { cause: error })
    throw new Error("The relay can't be reached.", { cause: error })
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
  if (slot === undefined) throw new Error("No computer uses this relay yet.")
  return client.openGuest({ slot })
}

/**
 * The page's one guest (client/API.md: keep one per page), opened at first use. A failure that
 * may pass (the relay away, storage blocked for now) is opened again at the next use; a relay too
 * old stays so until the page loads again, and a phone with no computer pinned here is
 * `unpaired` (an installed app's start), for the page to pair at the loader.
 */
export const tunnelGuest = (
  open: () => Promise<TunnelGuest>,
  unpaired: () => void = () => {},
): (() => Promise<TunnelGuest>) => {
  let current: Promise<TunnelGuest> | undefined
  return () => {
    if (current) return current
    const opening = open()
    current = opening
    opening.catch((error: unknown) => {
      if (guestUnpaired(error)) unpaired()
      else if (!relayOutdated(error) && current === opening) current = undefined
    })
    return opening
  }
}

/**
 * The tunnel's channel as the wire's transport: each connection waits for the computer
 * (`prepare`, which has no timeout of its own: the relay holds it while the computer is away),
 * then connects in wire mode, whose token proves this phone's key over that connection. A phone
 * with no device here is refused as the wire refuses one, so the page asks to pair again.
 */
export const tunnelSocket = (guest: () => Promise<TunnelGuest>): Transport => {
  let token: string | undefined
  let prepared: Prepared | undefined
  // Stops listening for the readied socket's signal.
  let letGo: (() => void) | undefined
  // How the last connection ended, which the next one heeds.
  let last: Ending | undefined
  return {
    get token() {
      return token
    },
    async prepare(signal) {
      token = undefined
      // A socket readied for a connection that never came is let go of, never left open.
      prepared?.abort()
      prepared = undefined
      letGo?.()
      letGo = undefined
      const ended = last
      last = undefined
      try {
        if (ended) await heed(ended, signal)
        const mine = await (await guest()).prepare({ signal })
        prepared = mine
        // The wire may hand every prepare its one long-lived signal: the listener goes with the
        // socket, once a connection takes it or the next prepare replaces it.
        const drop = (): void => {
          if (prepared !== mine) return
          prepared = undefined
          mine.abort()
        }
        signal.addEventListener("abort", drop, { once: true })
        letGo = () => signal.removeEventListener("abort", drop)
      } catch (error) {
        throw failure(error)
      }
    },
    async connect(signal) {
      try {
        const connection = await (
          await guest()
        ).connect({
          ...(prepared && { prepared }),
          signal,
        })
        token = connection.token
        // Registered before the wire reads `channel.closed`, which the library settles from this
        // same `ended`, registered before it: so `last` is set by the time the wire prepares
        // again. Keep this here, at once after connect, not later.
        connection.ended?.then(
          (ending) => {
            last = ending
          },
          () => {},
        )
        return connection.channel
      } catch (error) {
        throw failure(error)
      } finally {
        // Single use: the connection took it, or let it go.
        prepared = undefined
        letGo?.()
        letGo = undefined
      }
    },
  }
}

// What the next connection does after `ending`: none for a phone the computer no longer knows,
// or a page it calls too old (`failure` says which); a wait where the relay asks for one, or
// where every connection this phone may hold is in use (4001, another tab's); else at once.
const heed = async (ending: Ending, signal: AbortSignal): Promise<void> => {
  if (["unpaired", "update-page", "update-host"].includes(ending.advice))
    throw Object.assign(new Error(ending.reason), { kind: "ended", ending })
  const wait =
    ending.advice === "too-many-tabs"
      ? tabsWaitMs
      : ending.advice === "retry-after"
        ? (ending.retryAfterMs ?? 0)
        : ending.advice === "reconnect"
          ? // A relay's blip ends every tab's connection at once: they come back spread out.
            500 + Math.random() * 2_500
          : 0
  if (wait > 0) await pause(wait, signal)
}

// How long a tab waits for another tab's connection to go before it tries again.
const tabsWaitMs = 60_000

const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason)
    const timer = setTimeout(resolve, ms)
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer)
        reject(signal.reason)
      },
      { once: true },
    )
  })

// What the wire is told of a guest's failure, the guest's own opening (`openGuest`) included.
const failure = (error: unknown): WireError<RunnerErrorCode> => {
  const ending = endingOf(error)
  // The relay's client can't be used: no connection ever will be, until the page loads again.
  // A computer that says this page is too old (4005 `update-page`) says the same of the relay's
  // client, which the page is only a reload of.
  // The computer's Novadeck is too old for this page (4005 `update-host`): an update there mends it.
  if (ending?.advice === "update-host")
    return new WireError("CLOSED", "Novadeck on the computer needs an update.", {
      cause: new ComputerOutdated(ending.reason, { cause: error }),
    })
  if (relayOutdated(error) || ending?.advice === "update-page")
    return new WireError("CLOSED", "This relay needs an update.", {
      cause: relayOutdated(error) ? error : new RelayOutdated(ending?.reason, { cause: error }),
    })
  // No device here, or the computer revoked or doesn't know this one (4002): pair again, and say
  // so where it was signed out.
  if (kindOf(error) === "unpaired" || ending?.advice === "unpaired")
    return new WireError("UNAUTHORIZED", "This phone isn't paired.", {
      cause: error,
      ...(ending?.reason.split(" ")[0] === "revoked" && { data: { reason: "revoked" } }),
    })
  if (kindOf(error) === "pin-mismatch")
    return new WireError(
      "UNAUTHORIZED",
      "This link is for another computer than the one this phone paired with.",
      { cause: error },
    )
  // The handshake with the key this phone pinned didn't check out: a relay changed a byte, or the
  // computer couldn't read it. Never a reason to pair again: a computer with a new key has a new
  // slot, so this one's key never changes, and a new QR code for it carries the same key. The
  // page tries again as for any lost connection, and its screen says what failed (`unchecked`).
  if (kindOf(error) === "handshake")
    return new WireError(
      "DISCONNECTED",
      "Novadeck couldn't check the connection to the computer.",
      { cause: new ConnectionUnchecked("handshake", { cause: error }) },
    )
  return new WireError("DISCONNECTED", "Novadeck can't reach the computer.", { cause: error })
}

/**
 * Pairs this phone again with a fresh code from the computer, as the page's sign-in does over
 * HTTP: resolves the device it made; `CodeRefused` for a code spent, expired or unknown, or one
 * this key already used; `SignInClosed` where the computer takes no sign-in now (full).
 */
export const tunnelSignIn =
  (guest: () => Promise<TunnelGuest>) =>
  async (code: string, name: string): Promise<string | undefined> => {
    let answer: Awaited<ReturnType<TunnelGuest["signIn"]>>
    try {
      answer = await (await guest()).signIn({ code, name })
    } catch (error) {
      // The page says what the transport would: an outdated relay, or a computer that no longer
      // takes this phone's pin, which a fresh code from it can't mend (a new QR code can).
      const said = failure(error)
      if (outdated(said)) throw said.cause
      if (hasCode(said, "UNAUTHORIZED"))
        throw new CodeRefused("This phone needs a new QR code from the computer.", { cause: error })
      throw said
    }
    if (answer.ok) return answer.device.id
    if (answer.reason === "refused") throw new SignInClosed("full")
    throw new CodeRefused(`The computer refused the code (${answer.reason}).`)
  }

/** Signs this phone out of its computer, and forgets its key here even where it can't tell it. */
/**
 * Signs this phone out: the computer is told where it can be, and the phone's key goes either way
 * (client/API.md's `signOut`). `told` says whether the computer heard it.
 *
 * The computer is waited for `waitMs` (15 s): away, the relay would hold the sign-out until its
 * own 10-minute deadline, and signOut takes the abort as not told, the key going all the same.
 * signOut can reject after the key went (its pending device's delete failing, or after the
 * computer heard it): with no active device left here this phone is signed out, and its computer,
 * maybe not told, may still list it. A pending one left over goes with the next sign-in.
 */
export const tunnelSignOut =
  (guest: () => Promise<TunnelGuest>, waitMs = 15_000) =>
  async (): Promise<{ readonly told: boolean }> => {
    const link = await guest()
    try {
      const { told } = await link.signOut({ signal: AbortSignal.timeout(waitMs) })
      return { told }
    } catch (error) {
      const left = await link.device().catch(() => undefined)
      if (left === null || left?.state === "pending") return { told: false }
      throw error
    }
  }

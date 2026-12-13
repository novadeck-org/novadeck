import { createStore } from "@novadeck/core/store"
import type { RunnerErrorCode } from "@novadeck/runner-client"
import { WireError, type Channel } from "@novadeck/wire"
import type { Transport } from "@novadeck/wire/client"

// The loader at / owns pairing and the link's host key. The app at /app/ opens
// an existing identity and can ask the loader or the native shell to pair it.
export const tunnelMode = (page: Document = document): boolean =>
  page.querySelector('meta[name="novadeck-transport"][content="tunnel"]') !== null

type Target = { readonly hostId?: string; readonly signal?: AbortSignal }
type Host = { readonly hostId: string; readonly runnerId: string | null; readonly name?: string }
type Selected = { readonly hostId: string; readonly relay: "r1" | "r2" }
export type Prepared = Selected & { readonly abort: () => void }
export type Ending = {
  readonly reason: string
  readonly advice: string
  readonly retryAfterMs?: number
}
export type TunnelConnection = Selected & {
  readonly channel: Channel
  readonly token: string
  readonly deviceId: string
  readonly version: number
  readonly ended: Promise<Ending>
  acceptWire(answer: {
    channel: Channel
    deviceId: string
    runnerId: string
    name?: string
  }): Promise<void>
}

/** The API 2 surface consumed by the application, loaded at runtime from this relay. */
export type TunnelGuest = {
  hosts(): Promise<readonly Host[]>
  onHostsChanged(listener: () => void): () => void
  pendingAttempt(): Promise<object | null>
  settle(options?: {
    signal: AbortSignal
  }): Promise<
    | { outcome: "paired" | "rejected" }
    | { outcome: "pending"; ending: Ending }
    | { outcome: "error"; kind: string; ending?: Ending }
  >
  bootstrap(options?: Target): Promise<{ close(): void }>
  prepare(options?: Target): Promise<Prepared>
  connect(options?: Target & { readonly prepared?: Prepared }): Promise<TunnelConnection>
  signOut(options?: { readonly signal?: AbortSignal }): Promise<{ readonly told: boolean }>
  device(): Promise<{ readonly id: string; readonly state: "active" | "pending" } | null>
}

export type ClientModule = {
  readonly apiVersion: 2
  readonly channelVersions: readonly [2]
  openGuest(options: { readonly slot: string }): Promise<TunnelGuest>
  stored(options: { readonly slot: string }): Promise<unknown>
  deleteStorage(): Promise<unknown>
  requestPair(): boolean
  requestUnpair(): boolean
}

const clientUrl: string = "/client.js"
export const loadTunnelClient = (): Promise<unknown> => import(/* @vite-ignore */ clientUrl)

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

export const moved = (error: unknown): boolean => {
  for (let each = error; each instanceof Error; each = each.cause)
    if (endingOf(each)?.advice === "moved") return true
  return false
}

export const hostRefused = (error: unknown): boolean => {
  for (let each = error; each instanceof Error; each = each.cause)
    if (kindOf(each) === "host-refused") return true
  return false
}

/** Whether the guest couldn't open for want of any computer pinned here (`openGuest`'s `unpaired`). */
export const guestUnpaired = (error: unknown): boolean => kindOf(error) === "unpaired"

/** The slot this page's origin names: its first label, 26 of `[a-z2-7]`; none in single layout. */
export const slotOfHost = (hostname: string): string | undefined => {
  const first = hostname.split(".")[0] ?? ""
  return /^[a-z2-7]{26}$/.test(first) ? first : undefined
}

type PhonePage = Pick<Window, "location">
const methods = (value: unknown, keys: readonly string[]) =>
  typeof value === "object" &&
  value !== null &&
  keys.every((key) => typeof Reflect.get(value, key) === "function")

const readClient = async (
  page: PhonePage,
  load: () => Promise<unknown>,
  fetcher: typeof fetch,
): Promise<ClientModule> => {
  let loaded: unknown
  try {
    loaded = await load()
  } catch (error) {
    const answers = await fetcher(new URL("/version", page.location.href), { cache: "no-store" })
      .then((response) => response.ok)
      .catch(() => false)
    if (answers) throw new RelayOutdated("The relay's client couldn't be loaded.", { cause: error })
    throw new Error("The relay can't be reached.", { cause: error })
  }
  const client = loaded as Partial<ClientModule> | null
  if (
    client?.apiVersion !== 2 ||
    !Array.isArray(client.channelVersions) ||
    client.channelVersions.length !== 1 ||
    client.channelVersions[0] !== 2 ||
    !methods(client, ["openGuest", "stored", "deleteStorage", "requestPair", "requestUnpair"])
  )
    throw new RelayOutdated("This relay needs an API 2 client.")
  return client as ClientModule
}

const openGuest = async (
  page: PhonePage,
  client: ClientModule,
  fetcher: typeof fetch,
): Promise<TunnelGuest> => {
  let slot = slotOfHost(page.location.hostname)
  if (slot === undefined) {
    const response = await fetcher(new URL("/version", page.location.href), { cache: "no-store" })
    if (!response.ok) throw new Error("The relay can't be reached.")
    const version = (await response.json()) as { slot?: unknown } | null
    if (typeof version?.slot === "string" && /^[a-z2-7]{26}$/.test(version.slot))
      slot = version.slot
  }
  if (slot === undefined) throw new Error("No computer uses this relay yet.")
  const guest = await client.openGuest({ slot })
  if (
    !methods(guest, [
      "hosts",
      "onHostsChanged",
      "pendingAttempt",
      "settle",
      "bootstrap",
      "prepare",
      "connect",
      "device",
      "signOut",
    ])
  )
    throw new RelayOutdated("This relay's guest is incomplete.")
  return guest
}

export const openTunnelGuest = async (
  page: PhonePage = window,
  load = loadTunnelClient,
  fetcher = fetch,
): Promise<TunnelGuest> => openGuest(page, await readClient(page, load, fetcher), fetcher)

/** Pair and Unpair are module operations, available even when no guest can open. */
export const tunnelClient = (page: PhonePage, load = loadTunnelClient, fetcher = fetch) => {
  let client: ClientModule | undefined
  let opening: Promise<ClientModule> | undefined
  const get = () => {
    opening ??= readClient(page, load, fetcher).then(
      (value) => {
        client = value
        return value
      },
      (error: unknown) => {
        if (!relayOutdated(error)) opening = undefined
        throw error
      },
    )
    return opening
  }
  return {
    open: async () => openGuest(page, await get(), fetcher),
    pair: async () => {
      const module = client ?? (await get())
      const routed = module.requestPair()
      if (typeof routed !== "boolean") throw new RelayOutdated("This relay can't pair the phone.")
      if (!routed) page.location.assign(new URL("/", page.location.href).href)
    },
    requestUnpair: () => {
      if (!client) throw new Error("The relay's client isn't ready.")
      const routed = client.requestUnpair()
      if (typeof routed !== "boolean")
        throw new RelayOutdated("This relay can't sign out the phone.")
      return routed
    },
  }
}

export const tunnelGuest = (
  open: () => Promise<TunnelGuest>,
  unpaired: () => void | Promise<void> = () => {},
  hostId?: string,
) => {
  const targetName = createStore<string | undefined>(undefined)
  let current: Promise<TunnelGuest> | undefined
  let stop: (() => void) | undefined
  let read = 0
  const reset = () => {
    current = undefined
    read++
    stop?.()
    stop = undefined
    targetName.update(() => undefined)
  }
  const get = () => {
    if (current) return current
    let pairing = false
    const onFailure = async (error: unknown): Promise<never> => {
      if (current === opening && guestUnpaired(error)) {
        // A failed native request must be visible, but a connection retry
        // must never launch another confirmation on the person's behalf.
        pairing = true
        await unpaired()
      }
      throw error
    }
    const result = open().catch(onFailure)
    const opening = result.then((guest) => {
      if (current !== opening) throw new DOMException("The page closed.", "AbortError")
      const changed = () => {
        if (current !== opening) return
        const stamp = ++read
        targetName.update(() => undefined)
        void guest
          .hosts()
          .then((hosts) => {
            if (stamp !== read) return
            const matches =
              hostId === undefined ? hosts : hosts.filter((host) => host.hostId === hostId)
            const target = matches.length === 1 ? matches[0] : undefined
            const name = target?.runnerId ? target.name : undefined
            if (
              name?.trim() &&
              name.length <= 64 &&
              !/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(name)
            )
              targetName.update(() => name)
          })
          .catch((error: unknown) => {
            // hosts() has no target. A pin mismatch here means the whole
            // guest belongs to an earlier generation (e.g. a loader reset).
            if (stamp === read && kindOf(error) === "pin-mismatch") reset()
          })
      }
      stop = guest.onHostsChanged(changed)
      changed()
      return guest
    })
    current = opening
    void opening.catch((error: unknown) => {
      if (current === opening && !pairing && !relayOutdated(error)) reset()
    })
    return opening
  }
  // A background tab may miss the change notification. pendingAttempt()
  // also reads that generation, before the guest selects any target.
  const invalidate = (link: TunnelGuest) => {
    const held = current
    void held?.then(
      (value) => {
        if (current === held && value === link) reset()
      },
      () => {},
    )
  }
  return Object.assign(get, { reset, targetName, invalidate })
}

type GuestSource = (() => Promise<TunnelGuest>) & { invalidate?(link: TunnelGuest): void }
const settle = async (link: TunnelGuest, signal: AbortSignal, source: GuestSource) => {
  signal.throwIfAborted()
  try {
    if (!(await link.pendingAttempt())) return
    // The guest's wire path can use the active key on another host without
    // reaching the pending issuer. It settles the replacement on that issuer.
    if ((await link.device())?.state === "active") return
  } catch (error) {
    if (kindOf(error) === "pin-mismatch") source.invalidate?.(link)
    throw error
  }
  signal.throwIfAborted()
  const result = await link.settle({ signal })
  if (result.outcome === "paired") return
  // Another tab may have restored an active device during settlement.
  if (
    (result.outcome === "rejected" || result.outcome === "pending") &&
    (await link.device())?.state === "active"
  )
    return
  if (result.outcome === "pending") return result.ending
  if (result.outcome === "error" && result.ending)
    throw Object.assign(new Error("Pairing interrupted."), { kind: "ended", ending: result.ending })
  if (result.outcome === "error")
    throw Object.assign(new Error("Pairing unresolved."), { kind: result.kind })
  throw Object.assign(new Error("Pair again."), { kind: "unpaired" })
}

/** The prepared socket, proof and acceptance belong to one connection. Only
 * the wire's successful handshake can release that connection's staged pins. */
export const tunnelSocket = (guest: GuestSource, hostId?: string): Transport => {
  const target = hostId === undefined ? {} : { hostId }
  let round = 0
  let ready: { link: TunnelGuest; prepared: Prepared; detach: () => void } | undefined
  let current: TunnelConnection | undefined
  let accepting = false
  let last: Ending | undefined
  let rejected: { hostId: string; revoked: boolean } | undefined
  const beforeDial = async (signal: AbortSignal, mine: number) => {
    const previous = last
    last = undefined
    if (previous) await heed(previous, signal)
    const link = await guest()
    const ending = await settle(link, signal, guest)
    signal.throwIfAborted()
    if (round !== mine) throw new Error("Superseded connection.")
    if (ending) {
      last = ending
      throw Object.assign(new Error("Pairing interrupted."), { kind: "ended", ending })
    }
    return link
  }
  const clear = () => {
    round++
    const waiting = ready
    ready = undefined
    waiting?.detach()
    waiting?.prepared.abort()
    const old = current
    current = undefined
    old?.channel.close()
    accepting = false
    return round
  }
  return {
    get token() {
      return current?.token
    },
    async prepare(signal) {
      const mine = clear()
      let confirmingRevoked = false
      try {
        const link = await beforeDial(signal, mine)
        if (rejected !== undefined) {
          // A local wire refusal proves nothing about other hosts. Confirm
          // this particular host's answer on a fresh encrypted bootstrap.
          const check = rejected
          rejected = undefined
          confirmingRevoked = check.revoked
          const session = await link.bootstrap({
            hostId: check.hostId,
            signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
          })
          confirmingRevoked = false
          session.close()
        }
        signal.throwIfAborted()
        if (mine !== round) throw new Error("Superseded connection.")
        const prepared = await link.prepare({ ...target, signal })
        if (
          signal.aborted ||
          mine !== round ||
          (hostId !== undefined && prepared.hostId !== hostId)
        ) {
          prepared.abort()
          throw new Error("The prepared connection changed.")
        }
        const drop = () => {
          if (ready?.prepared === prepared) clear()
        }
        ready = { link, prepared, detach: () => signal.removeEventListener("abort", drop) }
        signal.addEventListener("abort", drop, { once: true })
      } catch (error) {
        throw failure(error, confirmingRevoked && guestUnpaired(error))
      }
    },
    async connect(signal) {
      const waiting = ready
      ready = undefined
      waiting?.detach()
      const mine = clear()
      try {
        if (signal.aborted) {
          waiting?.prepared.abort()
          signal.throwIfAborted()
        }
        const link = waiting?.link ?? (await beforeDial(signal, mine))
        signal.throwIfAborted()
        if (mine !== round) throw new Error("Superseded connection.")
        const connection = await link.connect({
          ...target,
          ...(waiting && { prepared: waiting.prepared }),
          signal,
        })
        const { channel } = connection
        const selected = waiting?.prepared.hostId ?? hostId
        if (
          mine !== round ||
          signal.aborted ||
          !channel.open ||
          (selected !== undefined && connection.hostId !== selected)
        ) {
          channel.close()
          throw new Error("The connection changed.")
        }
        if (
          connection.version !== 2 ||
          typeof connection.acceptWire !== "function" ||
          !connection.hostId ||
          !connection.deviceId ||
          !connection.token ||
          typeof connection.ended?.then !== "function"
        ) {
          channel.close()
          if (connection.version === 1) throw new ComputerOutdated("Channel 2 is required.")
          throw new RelayOutdated("Incomplete channel 2 connection.")
        }
        current = connection
        connection.ended.then(
          (ending) => {
            if (round === mine) last = ending
          },
          () => {},
        )
        void channel.closed.then(() => {
          if (current === connection) current = undefined
        })
        return channel
      } catch (error) {
        throw failure(error)
      }
    },
    unauthorized(channel, reason) {
      if (current?.channel === channel && !accepting)
        rejected = { hostId: current.hostId, revoked: reason === "revoked" }
    },
    async opened(channel, answer) {
      const connection = current
      if (
        !connection ||
        connection.channel !== channel ||
        accepting ||
        !channel.open ||
        !answer.deviceId ||
        answer.deviceId !== connection.deviceId ||
        !answer.server?.id
      ) {
        channel.close()
        throw failure(new Error("The handshake didn't match this connection."))
      }
      accepting = true
      try {
        const { id, name } = answer.server
        await connection.acceptWire({
          channel,
          deviceId: answer.deviceId,
          runnerId: id,
          ...(name !== undefined && { name }),
        })
        if (connection !== current || !channel.open) throw new Error("The connection changed.")
      } catch (error) {
        channel.close()
        throw failure(error)
      }
    },
  }
}

// What the next connection does after `ending`: none for a phone the computer no longer knows,
// or a page it calls too old (`failure` says which); a wait where the relay asks for one, or
// where every connection this phone may hold is in use (4001, another tab's); else at once.
const heed = async (ending: Ending, signal: AbortSignal): Promise<void> => {
  if (["unpaired", "moved", "update-page", "update-host"].includes(ending.advice))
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
const failure = (error: unknown, revoked = false): WireError<RunnerErrorCode> => {
  const ending = endingOf(error)
  // The relay's client can't be used: no connection ever will be, until the page loads again.
  // A computer that says this page is too old (4005 `update-page`) says the same of the relay's
  // client, which the page is only a reload of.
  // The computer's Novadeck is too old for this page (4005 `update-host`): an update there mends it.
  if (error instanceof ComputerOutdated || ending?.advice === "update-host")
    return new WireError("CLOSED", "Novadeck on the computer needs an update.", {
      cause:
        error instanceof ComputerOutdated
          ? error
          : new ComputerOutdated(ending?.reason, { cause: error }),
    })
  if (relayOutdated(error) || kindOf(error) === "update-relay" || ending?.advice === "update-page")
    return new WireError("CLOSED", "This relay needs an update.", {
      cause: relayOutdated(error) ? error : new RelayOutdated(ending?.reason, { cause: error }),
    })
  // The guest verifies terminal advice and retires the matching key itself.
  if (kindOf(error) === "unpaired" || ending?.advice === "unpaired" || ending?.advice === "moved")
    return new WireError("UNAUTHORIZED", "This phone isn't paired.", {
      cause: error,
      ...((revoked || ending?.reason.split(" ")[0] === "revoked") && {
        data: { reason: "revoked" },
      }),
    })
  if (kindOf(error) === "pin-mismatch" || kindOf(error) === "host-refused")
    return new WireError("DISCONNECTED", "This computer isn't accepting the phone's key.", {
      cause: error,
    })
  // A failed check is a connection fault. Keep the existing identity.
  if (kindOf(error) === "handshake")
    return new WireError(
      "DISCONNECTED",
      "Novadeck couldn't check the connection to the computer.",
      { cause: new ConnectionUnchecked("handshake", { cause: error }) },
    )
  return new WireError("DISCONNECTED", "Novadeck can't reach the computer.", { cause: error })
}

/**
 * Signs this phone out: the computer is told where it can be, and the phone's key goes either way
 * (client/API.md's `signOut`). `told` says whether the computer heard it.
 *
 * Bound the attempt across both active and pending credentials. A storage
 * failure is safe to report as signed out only when no device remains.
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
      if (left === null) return { told: false }
      throw error
    }
  }

import type { Log } from "@novadeck/log"
import type { Listener, ListenerSettings } from "@novadeck/protocol"

import { isLoopback } from "../config.js"
import { DomainError } from "../errors.js"
import type { HttpServer } from "../http.js"
import { logs } from "../log.js"

// A desktop app's listener for other devices (architecture/runner-service.md, "Step 2"): off
// until the person turns it on in Preferences > Machines, with the address others reach this
// computer at. It takes a port on 127.0.0.1 alone; Tailscale or a proxy in front of it gives
// that address, over https. It listens only while the person's Machines switch is on, and stops
// when they turn it off. The app's own window keeps its port to the runner: the listener is for
// phones, browsers and other machines.

/**
 * Where the listener is kept, as the person set it: the runner's settings. The address stays
 * when it's turned off (`on: false`), so turning it on again needs no retyping.
 */
export type ListenerStore = {
  readonly listener: () => KeptListener | null
  readonly saveListener: (kept: KeptListener) => void
}

/** The listener as kept: where, and whether the person has it on. */
export type KeptListener = ListenerSettings & { readonly on: boolean }

export type ListeningOptions = {
  readonly store: ListenerStore
  /** Whether the person's Experimental Machines switch is on here, read at each change. */
  readonly machines: () => boolean
  /** Starts the listener on 127.0.0.1 at `port`; it fails as the port is taken. */
  readonly open: (port: number) => Promise<HttpServer>
  readonly log?: Log
}

/** The host the listener takes: this computer only. */
export const listenerHost = "127.0.0.1"

// The hosts an http address may name: this computer, as the listener takes it.
const plainHosts = new Set([listenerHost, "localhost"])

/**
 * The address the person gave, made one the runner keeps (its origin, with a slash), or a
 * CONFLICT saying what's wrong with it: https or wss (a proxy in front), or http or ws on this
 * computer at the listener's own port, as an ssh tunnel or a second app here reaches it. An
 * address is a machine's alone: no path, query, fragment or sign-in in it.
 */
export const listenerAddress = (settings: ListenerSettings): ListenerSettings => {
  const text = settings.url.trim()
  const url = URL.parse(text)
  if (url === null)
    throw new DomainError(
      "CONFLICT",
      `${text} isn't an address. Give the one others open, such as https://laptop.tailnet.ts.net.`,
    )
  const secure = url.protocol === "https:" || url.protocol === "wss:"
  if (!secure && url.protocol !== "http:" && url.protocol !== "ws:")
    throw new DomainError(
      "CONFLICT",
      "The address starts with https://. Tailscale or a proxy gives you one.",
    )
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash)
    throw new DomainError(
      "CONFLICT",
      "Give the address alone, such as https://laptop.tailnet.ts.net, with nothing after it.",
    )
  const port = Number(url.port || (secure ? 443 : 80))
  const address = { url: `${url.protocol}//${url.host}/`, port: settings.port }
  if (secure) {
    // The port itself speaks plain http: https here is what's in front of it, on another port.
    if (isLoopback(url.hostname) && port === settings.port)
      throw new DomainError(
        "CONFLICT",
        `Port ${settings.port} speaks plain http. https comes from Tailscale or a proxy in front of it, at its own address.`,
      )
    return address
  }
  if (!isLoopback(url.hostname))
    throw new DomainError(
      "CONFLICT",
      "Plain http reaches this computer only. For other devices, put https in front: Tailscale or a proxy.",
    )
  if (!plainHosts.has(url.hostname))
    throw new DomainError(
      "CONFLICT",
      `Novadeck listens on ${listenerHost}. Give http://${listenerHost}:${settings.port}.`,
    )
  if (port !== settings.port)
    throw new DomainError(
      "CONFLICT",
      `That address points at port ${port}, but Novadeck listens on ${settings.port}. Make them the same.`,
    )
  return address
}

// Why listening failed, as the person is told: a port taken says so.
const failureOf = (error: unknown, port: number): string => {
  const code =
    typeof error === "object" && error !== null && "code" in error ? error.code : undefined
  if (code === "EADDRINUSE")
    return `Port ${port} is taken by something else here. Pick another port.`
  if (code === "EACCES")
    return `This computer doesn't let Novadeck take port ${port}. Pick another.`
  const message = error instanceof Error ? error.message : String(error)
  return `Couldn't listen on port ${port}. ${message}`.slice(0, 512)
}

export class Listening {
  private readonly log: Log
  private server: HttpServer | undefined
  // The address the listener serves now; none while it doesn't.
  private serving: ListenerSettings | undefined
  private failure: string | undefined
  // Changes run one at a time, each after the one before.
  private queue: Promise<unknown> = Promise.resolve()
  private closed = false

  constructor(private readonly options: ListeningOptions) {
    this.log = options.log ?? logs.for("listener")
  }

  /** The address others reach this runner at while it listens; none otherwise. */
  address(): string | undefined {
    return this.serving?.url
  }

  /** Whether it listens now. */
  on(): boolean {
    return this.serving !== undefined
  }

  /** How it stands, for one that may set it (`settable`) or not, with the address kept. */
  state(settable: boolean): Listener {
    const kept = this.options.store.listener()
    const settings = kept && { url: kept.url, port: kept.port }
    if (this.serving !== undefined) return { settable, settings, state: "on" }
    if (this.failure !== undefined)
      return { settable, settings, state: "failed", failure: this.failure }
    return { settable, settings, state: "off" }
  }

  /**
   * Turns it on at `settings`, or off (null, keeping the address for next time), once the change
   * before it is done; resolves once it listens, failed to, or stopped. A CONFLICT for an address
   * it won't take, which changes nothing.
   */
  set(settings: ListenerSettings | null): Promise<void> {
    const address = settings === null ? null : listenerAddress(settings)
    return this.queued(async () => {
      const before = this.options.store.listener()
      const kept = address === null ? before && { ...before, on: false } : { ...address, on: true }
      if (kept !== null) this.options.store.saveListener(kept)
      this.log.info("listener.set", "The person changed where other devices reach this computer.", {
        data: { on: kept?.on ?? false, port: kept?.port ?? null },
      })
      await this.apply()
    })
  }

  /** Listens as kept, as at start and once the Machines switch changes. */
  sync(): Promise<void> {
    return this.queued(() => this.apply())
  }

  /** Stops listening for good, as the runner closes. */
  close(): Promise<void> {
    this.closed = true
    return this.queued(() => this.stop())
  }

  private queued(change: () => Promise<void>): Promise<void> {
    const next = this.queue.then(change)
    this.queue = next.catch(() => {})
    return next
  }

  // Listens where the kept settings say while Machines is on, else not at all; a listener at
  // another address is stopped first.
  private async apply(): Promise<void> {
    const kept = this.options.store.listener()
    const wanted = this.closed || !this.options.machines() || !kept?.on ? null : kept
    if (wanted !== null && this.serving?.url === wanted.url && this.serving.port === wanted.port)
      return
    await this.stop()
    this.failure = undefined
    if (wanted === null) return
    try {
      this.server = await this.options.open(wanted.port)
      this.serving = { url: wanted.url, port: wanted.port }
      this.log.info("listener.on", "Other devices can reach this computer.", {
        data: { port: wanted.port, origin: this.server.origin },
      })
    } catch (error) {
      this.failure = failureOf(error, wanted.port)
      this.log.warn("listener.failed", "Novadeck couldn't listen for other devices.", {
        data: { port: wanted.port },
        err: error,
      })
    }
  }

  private async stop(): Promise<void> {
    const server = this.server
    this.server = undefined
    this.serving = undefined
    if (server === undefined) return
    try {
      await server.close()
      this.log.info("listener.off", "Other devices can no longer reach this computer.")
    } catch (error) {
      this.log.warn(
        "listener.close-failed",
        "The listener for other devices didn't close cleanly.",
        {
          err: error,
        },
      )
    }
  }
}

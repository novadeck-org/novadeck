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

/** Where the listener is kept, as the person set it: the runner's settings. */
export type ListenerStore = {
  readonly listener: () => ListenerSettings | null
  readonly saveListener: (settings: ListenerSettings | null) => void
}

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

/**
 * The address the person gave, made one the runner keeps, or a CONFLICT saying what's wrong
 * with it: https or wss (a proxy in front), or http or ws on this computer at the listener's
 * own port, as an ssh tunnel or a second app here reaches it.
 */
export const listenerAddress = (settings: ListenerSettings): ListenerSettings => {
  const text = settings.url.trim()
  const url = URL.parse(text)
  if (url === null)
    throw new DomainError(
      "CONFLICT",
      `${text} isn't an address. Give the one others open, such as https://laptop.tailnet.ts.net.`,
    )
  if (url.protocol === "https:" || url.protocol === "wss:")
    return { url: url.toString(), port: settings.port }
  if (url.protocol !== "http:" && url.protocol !== "ws:")
    throw new DomainError(
      "CONFLICT",
      "The address starts with https://. Tailscale or a proxy gives you one.",
    )
  if (!isLoopback(url.hostname))
    throw new DomainError(
      "CONFLICT",
      "Plain http reaches this computer only. For other devices, put https in front: Tailscale or a proxy.",
    )
  const port = Number(url.port || 80)
  if (port !== settings.port)
    throw new DomainError(
      "CONFLICT",
      `That address points at port ${port}, but Novadeck listens on ${settings.port}. Make them the same.`,
    )
  return { url: url.toString(), port: settings.port }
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

  /** How it stands, for one that may set it (`settable`) or not. */
  state(settable: boolean): Listener {
    const settings = this.options.store.listener()
    if (this.serving !== undefined) return { settable, settings, state: "on" }
    if (this.failure !== undefined)
      return { settable, settings, state: "failed", failure: this.failure }
    return { settable, settings, state: "off" }
  }

  /**
   * Keeps `settings` (null for off) and listens as they say, once the change before it is done;
   * resolves once it listens, failed to, or stopped. A CONFLICT for an address it won't take,
   * which changes nothing.
   */
  set(settings: ListenerSettings | null): Promise<void> {
    const kept = settings === null ? null : listenerAddress(settings)
    return this.queued(async () => {
      this.options.store.saveListener(kept)
      this.log.info("listener.set", "The person changed where other devices reach this computer.", {
        data: { on: kept !== null, port: kept?.port ?? null },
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
    const wanted = this.closed || !this.options.machines() ? null : this.options.store.listener()
    if (wanted !== null && this.serving?.url === wanted.url && this.serving.port === wanted.port)
      return
    await this.stop()
    this.failure = undefined
    if (wanted === null) return
    try {
      this.server = await this.options.open(wanted.port)
      this.serving = wanted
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
    await server.close()
    this.log.info("listener.off", "Other devices can no longer reach this computer.")
  }
}

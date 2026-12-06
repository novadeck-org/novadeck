import type { AnyContractRouter, ContractRouterClient } from "@orpc/contract"

import type { Channel } from "./channel.js"
import { hasCode, normalize, serverWindow, WireError, type Incompatibility } from "./errors.js"
import type { ServerIdentity, WireContract } from "./handshake.js"
import { gated, type Outputs } from "./since.js"
import { sleep } from "./sleep.js"
import type { Transport } from "./transport.js"
import { Watched, type Watching } from "./watched.js"
import { createWireClient } from "./wire-client.js"

/**
 * Where a connection stands. `epoch` names the server's lifetime: it changes when the server
 * restarts, and whatever a client resumes (a stream's cursor) belongs to one epoch.
 */
export type WireStatus =
  | { readonly state: "connected"; readonly epoch: string }
  | { readonly state: "reconnecting"; readonly error: WireError }
  | { readonly state: "closed"; readonly error?: WireError }

/**
 * One live session: a client of contract `C` on one channel, in one epoch, and whether the
 * channel is still open. Only the client speaks on the channel.
 */
export type Session<C extends AnyContractRouter> = {
  /** Calls the server; one it is too old to have rejects with `UNSUPPORTED` at once. */
  readonly client: ContractRouterClient<C>
  readonly epoch: string
  /** The server's revision of the contract, as its handshake said. */
  readonly revision: number
  /** Who the server is, as its handshake said; none from one that doesn't say. */
  readonly server?: ServerIdentity
  readonly channel: Pick<Channel, "open" | "closed">
}

// The session as the connection holds it, which may close its channel.
type HeldSession<C extends AnyContractRouter> = Session<C> & { readonly channel: Channel }

export type ConnectOptions<C extends AnyContractRouter & WireContract> = {
  /** The contract the server serves, for the client's types: the app's, with the wire's. */
  readonly contract: C
  readonly transport: Transport
  /** The revision of the contract the client speaks, which it tells the server. */
  readonly revision: number
  /**
   * The oldest server revision the client works with: an older server is refused as
   * `INCOMPATIBLE_PROTOCOL`, as is a server that finds the client too old, each saying which
   * side is behind (`incompatibility`).
   */
  readonly oldestServer: number
  /** What the client reads a newer server's answers through, as an app's open schemas say. */
  readonly outputs?: Outputs
  /**
   * Codes that end the connection for good, beside the wire's own (`UNAUTHORIZED`,
   * `INCOMPATIBLE_PROTOCOL`, `CLOSED`): no reconnection would succeed.
   */
  readonly fatal?: (code: string) => boolean
  /**
   * Milliseconds to wait before reconnection attempt `attempt`, counting from zero, after
   * `error` ended the last session or attempt.
   */
  readonly retryDelay?: (attempt: number, error: WireError) => number
  /**
   * Milliseconds a connection may take to open and complete its handshake, counted once the
   * transport is ready (`Transport.prepare`). The transport is told through its signal, and
   * must give up when it aborts.
   */
  readonly timeoutMs?: number
  /** Cancels the first connection. Afterwards, use `close()`. */
  readonly signal?: AbortSignal
}

/** A supervised connection: it replaces its channel after every disconnection. */
export type Wire<C extends AnyContractRouter> = {
  readonly status: Watching<WireStatus>
  /**
   * The live session, for calls that must not wait for a reconnection. Throws
   * `DISCONNECTED` while reconnecting, and the closing error once closed.
   */
  session(): Session<C>
  /** Waits for a live session. Resolves `undefined` once closed, or throws why it closed. */
  ready(): Promise<Session<C> | undefined>
  /** Disconnects for good. */
  close(): void
}

const wireFatal = ["UNAUTHORIZED", "INCOMPATIBLE_PROTOCOL", "CLOSED"] as const
const backoff = (attempt: number) => Math.min(250 * 2 ** attempt, 5_000)
// How long a session must last for the next reconnection to start backing off afresh.
const steadyMs = 10_000

/**
 * A refused handshake, saying which side is behind: a server that refuses a client as too old
 * tells its window; one from before windows refuses every revision but its own, and says
 * nothing, which only a server older than every window does.
 */
const refused = (error: WireError, client: number): WireError => {
  const window = serverWindow.safeParse(error.data)
  const data: Incompatibility = window.success
    ? { behind: "client", server: window.data.revision, client }
    : { behind: "server", client }
  const message = window.success
    ? `The server serves clients from revision ${window.data.oldestClient}; this one is ${client}.`
    : `The server is from before revision ${client}, which this client speaks.`
  return new WireError("INCOMPATIBLE_PROTOCOL", message, { cause: error, data })
}

/** A connection's failure as a wire error; anything that isn't one is a failure to connect. */
const asWireError = (error: unknown): WireError => {
  const failure = normalize(error)
  return failure instanceof WireError
    ? failure
    : new WireError("DISCONNECTED", "Could not connect.", { cause: failure })
}

class Connection<C extends AnyContractRouter & WireContract> implements Wire<C> {
  readonly status = new Watched<WireStatus>(
    { state: "reconnecting", error: new WireError("DISCONNECTED", "Not connected yet.") },
    (status) => status.state === "closed",
  )

  private readonly stopping = new AbortController()
  // Lets the server hand this client's state over from a connection only it knows is dead.
  private readonly clientId = crypto.randomUUID()
  private current: HeldSession<C> | undefined

  constructor(
    private readonly options: ConnectOptions<C>,
    // Kept: it tries from the first attempt, and backs off on the wire's own fatal codes.
    private readonly kept = false,
  ) {}

  /** Makes the first connection; the supervisor then keeps it alive. */
  async open(signal?: AbortSignal): Promise<void> {
    const cancel = () => this.close()
    signal?.addEventListener("abort", cancel, { once: true })
    try {
      signal?.throwIfAborted()
      this.current = await this.handshake()
      // A handshake that ignored the abort may finish after the connection was given up.
      this.stopping.signal.throwIfAborted()
    } catch (error) {
      this.current?.channel.close()
      this.close()
      throw signal?.aborted ? signal.reason : error
    } finally {
      signal?.removeEventListener("abort", cancel)
    }
    this.status.set({ state: "connected", epoch: this.current.epoch })
    this.watch()
  }

  /** Connects in the background from the first attempt, as `keep` does. */
  keep(): void {
    this.watch()
  }

  private watch(): void {
    void this.supervise().catch((error: unknown) => {
      this.current?.channel.close()
      this.status.set({ state: "closed", error: asWireError(error) })
    })
  }

  private async handshake(): Promise<HeldSession<C>> {
    const { transport, timeoutMs = 10_000 } = this.options
    let signal = this.stopping.signal
    let channel: Channel | undefined
    try {
      // What the transport readies first (a ticket asked for) is on its own time, not the
      // handshake's.
      await transport.prepare?.(signal)
      signal = AbortSignal.any([this.stopping.signal, AbortSignal.timeout(timeoutMs)])
      channel = await transport.connect(signal)
      const client = createWireClient<C>(channel)
      const { contract, revision, oldestServer } = this.options
      // Every contract a connection serves has the wire's handshake.
      const wire = (client as unknown as ContractRouterClient<WireContract>).wire
      const opened = await wire
        .handshake(
          {
            protocolVersion: revision,
            clientId: this.clientId,
            ...(transport.token !== undefined && { token: transport.token }),
          },
          { signal },
        )
        .catch((error: unknown) => {
          const failure = asWireError(error)
          throw hasCode(failure, "INCOMPATIBLE_PROTOCOL") ? refused(failure, revision) : failure
        })
      const server = opened.protocolVersion
      if (server < oldestServer) {
        const data: Incompatibility = { behind: "server", server, client: revision }
        throw new WireError(
          "INCOMPATIBLE_PROTOCOL",
          `The server is at revision ${server}; this client works with ${oldestServer} and later.`,
          { data },
        )
      }
      const answer = {
        epoch: opened.epoch,
        revision: server,
        ...(opened.server !== undefined && { server: opened.server }),
      }
      transport.opened?.(channel, answer)
      return { client: gated(client, contract, server, this.options.outputs), ...answer, channel }
    } catch (error) {
      channel?.close()
      throw asWireError(error)
    }
  }

  private fatal(error: WireError): boolean {
    return (
      (!this.kept && hasCode(error, ...wireFatal)) || (this.options.fatal?.(error.code) ?? false)
    )
  }

  session(): Session<C> {
    const status = this.status.value
    if (status.state === "closed") throw status.error ?? new WireError("CLOSED")
    if (status.state !== "connected" || !this.current?.channel.open) {
      throw new WireError("DISCONNECTED", "Reconnecting.")
    }
    return this.current
  }

  async ready(): Promise<Session<C> | undefined> {
    while (true) {
      const status = this.status.value
      if (status.state === "closed") {
        if (status.error) throw status.error
        return undefined
      }
      if (status.state === "connected" && this.current?.channel.open) return this.current
      // eslint-disable-next-line no-await-in-loop -- The supervisor replaces the session.
      await this.status.next()
    }
  }

  close(): void {
    if (this.status.value.state === "closed") return
    this.stopping.abort()
    this.current?.channel.close()
    this.status.set({ state: "closed" })
  }

  private async supervise(): Promise<void> {
    const signal = this.stopping.signal
    const retryDelay = this.options.retryDelay ?? backoff
    // A kept connection's first attempt is no retry: the backoff after it is attempt 0.
    let attempt = this.current ? 0 : -1
    // Why the last session or attempt ended; none before a kept connection's first attempt.
    let error: WireError | undefined
    for (;;) {
      if (this.current) {
        const since = Date.now()
        // eslint-disable-next-line no-await-in-loop -- One channel is live at a time.
        await this.current.channel.closed
        if (signal.aborted) return
        // A session that lasted starts the backoff afresh. One lost soon after its handshake, as
        // to a message the client fails to read each time it resumes, goes on backing off.
        if (Date.now() - since >= steadyMs) attempt = 0
        error = new WireError("DISCONNECTED", "The connection was lost.")
      }
      for (; ; attempt += 1) {
        if (error !== undefined) {
          this.status.set({ state: "reconnecting", error })
          // eslint-disable-next-line no-await-in-loop -- Back off between attempts.
          await sleep(retryDelay(attempt, error), signal)
          if (signal.aborted) return
        }
        try {
          // eslint-disable-next-line no-await-in-loop -- Attempts are sequential.
          this.current = await this.handshake()
          attempt += 1
          break
        } catch (reason) {
          if (signal.aborted) return
          error = asWireError(reason)
          if (this.fatal(error)) {
            this.status.set({ state: "closed", error })
            return
          }
        }
      }
      if (signal.aborted) {
        this.current.channel.close()
        return
      }
      this.status.set({ state: "connected", epoch: this.current.epoch })
    }
  }
}

/**
 * Connects, resolving after the first handshake. Later disconnections reconnect on their
 * own, backing off, until a fatal code or `close()`; `status` reports each step.
 */
export const connect = async <C extends AnyContractRouter & WireContract>(
  options: ConnectOptions<C>,
): Promise<Wire<C>> => {
  const connection = new Connection(options)
  await connection.open(options.signal)
  return connection
}

/**
 * A connection kept for good, as one runner keeps its link to another: it returns at once and
 * connects in the background, trying from the first attempt, and backs off on every failure,
 * the wire's own fatal codes included (a server that refuses the token, or is too old or too
 * new, may be changed or updated), until `close()` or a code the app's `fatal` names. `status`
 * reports each step, with the error that ended the last attempt while it reconnects.
 */
export const keep = <C extends AnyContractRouter & WireContract>(
  options: Omit<ConnectOptions<C>, "signal">,
): Wire<C> => {
  const connection = new Connection(options, true)
  connection.keep()
  return connection
}

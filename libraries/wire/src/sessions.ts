import { randomUUID } from "node:crypto"

import { implement, isLazy, ORPCError, os, type AnyRouter } from "@orpc/server"

import { wireErrors } from "./errors.js"
import { wireContract, type ServerIdentity } from "./handshake.js"
import { until } from "./until.js"

/** A device that proved itself with its own credential, by its id and the name it was given. */
export type DeviceIdentity = { readonly id: string; readonly name: string }

/** Another server linked to this one, by its id and the name it gave. */
export type LinkIdentity = { readonly runnerId: string; readonly name: string }

/** An invite to link, by its id: good for pairing and nothing else. */
export type InviteIdentity = { readonly id: string }

/** A sign-in code, by its id: good for becoming one of the owner's devices and nothing else. */
export type SignInIdentity = { readonly id: string }

/**
 * Whom a session proved itself as: the owner (by the owner's token, or any token on a trusted
 * transport), one of the owner's devices, by its own credential, another server linked to this
 * one, by its link's credential (or on a link this server dialled itself), a server holding
 * an invite to link, or a page holding a sign-in code. Each is keyed by its kind, so another kind joins as one more member, with
 * what names it beside the key.
 */
export type Principal =
  | { readonly owner: true }
  | { readonly device: DeviceIdentity }
  | { readonly link: LinkIdentity }
  | { readonly invite: InviteIdentity }
  | { readonly signIn: SignInIdentity }

// Every kind of principal at once, to read one by its key without narrowing first.
type Keyed = {
  readonly owner: true
  readonly device: DeviceIdentity
  readonly link: LinkIdentity
  readonly invite: InviteIdentity
  readonly signIn: SignInIdentity
}

// The owner, as a principal.
const owner: Principal = Object.freeze({ owner: true })

/**
 * What a transport makes of a handshake's token: the principal it proves (`true` for the
 * owner), or a refusal: `false`, or with a reason the client is told (`refusal`), as `revoked`.
 */
export type Verdict = boolean | Principal | { readonly refused: string }

/** One client's connection, as the app's handlers see it in their context. */
export type Session = {
  /** This connection's id: what the app keys whatever the session holds by. */
  readonly id: string
  /** The client's id, the same on each of its connections, once its handshake gave it. */
  readonly clientId: string | undefined
  readonly authenticated: boolean
  /** Whom its latest handshake proved it to be; none until one has. */
  readonly principal: Principal | undefined
  /** The device it proved itself as, when its principal is one; none for the owner. */
  readonly device: DeviceIdentity | undefined
  /**
   * The browser origin its connection came from, as its WebSocket upgrade's `Origin` said;
   * none for a client that sent none, as Node's, or a transport that has none, as a port.
   */
  readonly origin: string | undefined
  /** Set once the connection ended or a newer one of its client took over. */
  readonly closed: boolean
}

/** A session once its handshake proved whom it is, as `permits` is asked of it. */
export type ProvenSession = Session & { readonly principal: Principal }

/**
 * What the app answers of a call a session makes: `true` to serve it, or `false`, or a
 * message the client is told, to refuse it with `FORBIDDEN`. The connection goes on.
 */
export type Permission = boolean | { readonly forbidden: string }

/** The context every procedure of a sessions' router is called in. */
export type SessionContext = { readonly session: Session }

/** What a transport tells the sessions about one of its connections. */
export type SessionTransport = {
  /** What the handshake's token proves (`Verdict`). A trusted transport accepts any, even none. */
  readonly verify: (token: string | undefined) => Verdict
  /** Ends the transport, as when a newer connection of the same client takes over. */
  readonly terminate: () => void
  /** Tells the transport the session authenticated, as to stop its deadline. */
  readonly authenticated: () => void
  /** Calls the session may have in flight; beyond it, calls fail with `RESOURCE_LIMIT`. */
  readonly maxCalls: number
  /** The browser origin the connection came from (`Session.origin`), where it says one. */
  readonly origin?: string | undefined
}

class SessionRecord implements Session {
  readonly id = randomUUID()
  clientId: string | undefined
  authenticated = false
  principal: Principal | undefined
  closed = false
  calls = 0
  // Times it was refused as unproven, which only a peer that isn't the app's client repeats.
  refusals = 0
  // Aborted once it closes, so its streams end even while they wait.
  readonly ending = new AbortController()

  constructor(readonly transport: SessionTransport) {}

  get origin(): string | undefined {
    return this.transport.origin
  }

  get device(): DeviceIdentity | undefined {
    return this.principal !== undefined && "device" in this.principal
      ? this.principal.device
      : undefined
  }
}

// The principal a verdict proves, or none for a refusal.
const proven = (verdict: Verdict): Principal | undefined => {
  if (verdict === true) return owner
  if (verdict === false || "refused" in verdict) return undefined
  return verdict
}

export type SessionsOptions = {
  /** The revision of the app's contract the server speaks, which it tells each client. */
  readonly revision: number
  /**
   * The oldest client revision it serves: an older client is refused with its window, so the
   * client can say it's the one to update. A newer one is served, and judges for itself.
   */
  readonly oldestClient: number
  /** Names this server's lifetime; a fresh id by default. */
  readonly epoch?: string
  /**
   * Who this server is, which its handshake tells each client: an id it keeps across its
   * lifetimes, unlike the epoch, and a name of one line, 1 to 64 characters. None by default.
   */
  readonly server?: ServerIdentity
  /**
   * Called in the handshake once a session proves itself, before it's admitted: throw to
   * refuse it, with an `ORPCError` whose code tells the client why.
   */
  readonly admit?: (session: Session) => void
  /**
   * Called once a session ends, on disconnection or when a newer connection of its client
   * takes over: the app releases what it held.
   */
  readonly closed?: (session: Session) => void
  /**
   * Whether a session may call the procedure at `path`, asked before each call of the app's
   * router once the session proved itself (`Permission`). A refused call is `FORBIDDEN` and
   * runs nothing; the connection goes on. Every call is served by default. The handshake is
   * the wire's, never asked of.
   */
  readonly permits?: (session: ProvenSession, path: readonly string[]) => Permission
  /** Maps an app's failure to the oRPC error its client sees; others pass through as they are. */
  readonly error?: (error: unknown) => unknown
  /**
   * Told of each failure a client is answered with, by the procedure's path, before it is
   * mapped: a call's, a stream's, and a handshake refused. For a log; what it throws is
   * ignored.
   */
  readonly failed?: (path: readonly string[], error: unknown) => void
}

/** A server's sessions: who's connected, authenticated, and how many calls each has running. */
export type Sessions = {
  readonly epoch: string
  /**
   * The router the transports serve: the wire's handshake, then the app's `router`, each of
   * whose procedures is refused to a session that hasn't authenticated or has closed, and
   * beyond its `maxCalls`. A stream a procedure returns ends when its session closes, and
   * its failures are mapped as a call's are.
   */
  readonly router: AnyRouter
  /** Opens a session for a transport's new connection. */
  open(transport: SessionTransport): Session
  /** Ends a session, once: the app is told it closed. */
  close(session: Session): void
  /**
   * Ends every session of the device, as when its credential is revoked: each is closed at
   * once, so whatever it calls is refused, and its transport ended `revokeGraceMs` later, once
   * the answer to the call that revoked it is out, so its client finds out at the handshake
   * that follows.
   */
  revoke(deviceId: string): void
  /** Ends every session of the linked server, as `revoke` does a device's, when its link ends. */
  revokeLink(runnerId: string): void
  /** Whether a session of the device is open now. */
  connected(deviceId: string): boolean
  /** Tells the app's `failed` of a failure, such as one a transport met outside any call. */
  failed(path: readonly string[], error: unknown): void
}

// How long a revoked session's transport stays after the session closes, for the answer to
// the call that revoked it, when that was its own, to go out first.
export const revokeGraceMs = 250

// Refusals a session may have before it proves itself: the app's client sends one handshake,
// and a peer that goes on is cut off rather than heard out until its deadline.
const refusalsAllowed = 3

const isStream = (value: unknown): value is AsyncIterable<unknown> =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as Partial<AsyncIterable<unknown>>)[Symbol.asyncIterator] === "function"

// Asks a stream it no longer reads to finish, without waiting: a generator answers only once
// the read it's in settles.
const leave = (items: AsyncIterator<unknown>): void => {
  try {
    void Promise.resolve(items.return?.()).catch(() => {})
  } catch {
    // A stream that fails to finish is left all the same.
  }
}

/** Creates the sessions of one server, which serves the app's `router` to them. */
export const createSessions = (
  options: SessionsOptions & { readonly router: AnyRouter },
): Sessions => {
  const {
    revision,
    oldestClient,
    admit,
    server,
    permits = () => true,
    error: mapError = (error) => error,
  } = options
  const failed = (path: readonly string[], error: unknown): void => {
    try {
      options.failed?.(path, error)
    } catch {
      // A log that fails changes no answer.
    }
  }
  // The handshake sits beside the app's procedures, which a lazy router would hide it behind.
  if (isLazy(options.router)) throw new Error("The sessions' router can't be lazy")
  if ("wire" in options.router)
    throw new Error("The app's router can't serve the wire's procedures")
  const epoch = options.epoch ?? randomUUID()
  const clients = new Map<string, SessionRecord>()
  // The sessions that proved themselves and are still open.
  const live = new Set<SessionRecord>()

  const record = (session: Session): SessionRecord => {
    if (!(session instanceof SessionRecord)) throw new Error("Not a session of these sessions.")
    return session
  }

  const close = (session: Session): void => {
    const own = record(session)
    if (own.closed) return
    own.closed = true
    own.ending.abort()
    live.delete(own)
    release(own)
    options.closed?.(own)
  }

  // Forgets the client a session was, if it's still that client's.
  const release = (session: SessionRecord) => {
    if (session.clientId !== undefined && clients.get(session.clientId) === session)
      clients.delete(session.clientId)
  }

  // A client notices a dead connection first; end its stale session now instead of after
  // missed heartbeats, so its new one can reclaim what the old held.
  const claim = (session: SessionRecord, clientId: string) => {
    const previous = clients.get(clientId)
    if (previous !== undefined && previous !== session) {
      close(previous)
      previous.transport.terminate()
    }
    // A session handshaking again as another client is that one now, not both.
    if (session.clientId !== clientId) release(session)
    session.clientId = clientId
    clients.set(clientId, session)
  }

  // A call refused before it ran: told as a failure, then thrown.
  const refused = (path: readonly string[], error: Error): never => {
    failed(path, error)
    throw error
  }

  // Counts a refusal of a session that hasn't proved itself, ending it past the allowance.
  const unproven = (session: SessionRecord): void => {
    session.refusals += 1
    if (session.refusals <= refusalsAllowed) return
    close(session)
    session.transport.terminate()
  }

  // Ends a stream once its session closes, even while it waits for its next item or one that
  // began after, and maps its failures. One left before its end is told it's done.
  const guard = async function* <T>(
    session: SessionRecord,
    stream: AsyncIterable<T>,
    path: readonly string[],
  ): AsyncGenerator<T> {
    const items = stream[Symbol.asyncIterator]()
    let over = false
    try {
      while (!session.closed) {
        // eslint-disable-next-line no-await-in-loop -- Items are read in order.
        const result = await until(items.next(), session.ending.signal)
        if (result === undefined || session.closed) return
        if (result.done) {
          over = true
          return
        }
        yield result.value
      }
    } catch (error) {
      over = true
      failed(path, error)
      throw mapError(error)
    } finally {
      if (!over) leave(items)
    }
  }

  // What the app's `permits` answers of a proven session's call; a failure of its own is told
  // and mapped as a call's.
  const permitted = (session: SessionRecord, path: readonly string[]): Permission => {
    try {
      return permits(session as ProvenSession, path)
    } catch (error) {
      failed(path, error)
      throw mapError(error)
    }
  }

  const gate = os.$context<SessionContext>().middleware(async ({ context, next, path }) => {
    const session = record(context.session)
    if (!session.authenticated && !session.closed) unproven(session)
    if (!session.authenticated || session.closed)
      return refused(
        path,
        new ORPCError("UNAUTHORIZED", { status: wireErrors.UNAUTHORIZED.status }),
      )
    const permission = permitted(session, path)
    if (permission !== true)
      return refused(
        path,
        new ORPCError("FORBIDDEN", {
          status: wireErrors.FORBIDDEN.status,
          ...(typeof permission === "object" && { message: permission.forbidden }),
        }),
      )
    if (session.calls >= session.transport.maxCalls)
      return refused(
        path,
        new ORPCError("RESOURCE_LIMIT", { status: wireErrors.RESOURCE_LIMIT.status }),
      )
    // A stream holds its call only until the procedure hands it back, not while it runs.
    session.calls += 1
    try {
      const result = await next()
      return isStream(result.output)
        ? { ...result, output: guard(session, result.output, path) }
        : result
    } catch (error) {
      failed(path, error)
      throw mapError(error)
    } finally {
      session.calls -= 1
    }
  })

  // Tells of every handshake refused, whoever refused it: its input's validation, which runs
  // after this, the wire, or `admit`.
  const told = os.$context<SessionContext>().middleware(async ({ next, path }) => {
    try {
      return await next()
    } catch (error) {
      failed(path, error)
      throw error
    }
  })

  const api = implement(wireContract).$context<SessionContext>().use(told)
  const wire = api.router({
    wire: {
      handshake: api.wire.handshake.handler(({ input, context, errors }) => {
        const session = record(context.session)
        if (session.closed) throw errors.UNAUTHORIZED()
        const verdict = session.transport.verify(input.token)
        const principal = proven(verdict)
        if (principal === undefined) {
          if (!session.authenticated) unproven(session)
          throw typeof verdict === "object" && "refused" in verdict
            ? errors.UNAUTHORIZED({ data: { reason: verdict.refused } })
            : errors.UNAUTHORIZED()
        }
        if (input.protocolVersion < oldestClient)
          throw errors.INCOMPATIBLE_PROTOCOL({ data: { revision, oldestClient } })
        // A session handshaking again is whoever its latest token proves.
        const previous = session.principal
        session.principal = principal
        try {
          admit?.(session)
        } catch (error) {
          session.principal = previous
          throw error
        }
        session.authenticated = true
        live.add(session)
        if (input.clientId !== undefined) claim(session, input.clientId)
        session.transport.authenticated()
        return {
          epoch,
          protocolVersion: revision,
          ...(session.device !== undefined && { device: session.device }),
          ...(server !== undefined && { server }),
        }
      }),
    },
  })

  // Ends every proven session whose principal matches: each is closed at once, so none of its
  // calls is served from here, and its transport ended a moment later, so a session that
  // revoked itself is answered first.
  const revokeWhere = (matches: (principal: Partial<Keyed>) => boolean): void => {
    // Closing one takes it out of `live`: the matching are found first.
    const revoked = [...live].filter(
      (session) => session.principal !== undefined && matches(session.principal as Partial<Keyed>),
    )
    for (const session of revoked) close(session)
    if (revoked.length === 0) return
    const ending = setTimeout(() => {
      for (const session of revoked) session.transport.terminate()
    }, revokeGraceMs)
    ending.unref()
  }

  return {
    epoch,
    router: { ...os.$context<SessionContext>().use(gate).router(options.router), ...wire },
    open: (transport) => new SessionRecord(transport),
    close,
    revoke: (deviceId) => revokeWhere((principal) => principal.device?.id === deviceId),
    revokeLink: (runnerId) => revokeWhere((principal) => principal.link?.runnerId === runnerId),
    connected(deviceId) {
      for (const session of live) if (session.device?.id === deviceId) return true
      return false
    },
    failed,
  }
}

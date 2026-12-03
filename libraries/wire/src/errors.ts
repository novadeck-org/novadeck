import { ORPCError } from "@orpc/client"
import { z } from "zod"

/**
 * What a server that refuses a client's handshake as too old says of itself: its revision and
 * the oldest it serves. A server from before revisions were compared by window says nothing.
 */
export const serverWindow = z.object({
  revision: z.number().int(),
  oldestClient: z.number().int(),
})

/**
 * Why a server refused a handshake's token, when it may say: `revoked` for a credential its
 * owner revoked, which a client tells apart from one the server never knew. Open: a newer
 * server may give a reason an older client reads as none.
 */
export const refusal = z.object({ reason: z.string().min(1).max(64) })

/**
 * The codes the wire defines for both ends, with their HTTP statuses, as an oRPC error map:
 * an app spreads it into its own contract's errors, beside its codes. The wire's server side
 * refuses with the first four; the app throws the others, and `follow` acts on them.
 */
export const wireErrors = {
  /**
   * The handshake's token was missing or wrong, or the session never authenticated. Its data,
   * when the server says, is why (`refusal`).
   */
  UNAUTHORIZED: { status: 401, data: refusal.optional() },
  /** Client and server are outside each other's window of revisions (`incompatibility`). */
  INCOMPATIBLE_PROTOCOL: { status: 409, data: serverWindow.optional() },
  /**
   * The session proved itself, but whom it proved itself as may not make this call, as a device
   * minting another: only the owner may. Unlike UNAUTHORIZED, the connection goes on.
   */
  FORBIDDEN: { status: 403 },
  /** Too many connections, or too many calls at once on one. */
  RESOURCE_LIMIT: { status: 429 },
  /** The server is shutting down: the call may succeed once it's back. */
  CLOSING: { status: 503 },
  /** A stream's reader fell too far behind; it starts again from scratch. */
  SLOW_CONSUMER: { status: 429 },
  /** A stream can't resume from the cursor given; it starts again from scratch. */
  INVALID_CURSOR: { status: 400 },
} as const

export type WireErrorCode =
  | keyof typeof wireErrors
  /** The request failed validation. */
  | "BAD_REQUEST"
  /** The connection dropped; nothing was retried. */
  | "DISCONNECTED"
  /** The client was closed, or its transport can't connect again. */
  | "CLOSED"
  /** The server failed in a way it doesn't name. */
  | "INTERNAL_SERVER_ERROR"
  /**
   * The server's revision is older than the procedure called, which the client says without
   * asking it (`since` in the procedure's meta).
   */
  | "UNSUPPORTED"

/** A failure a wire client reports, identified by a stable `code`: the wire's or the app's. */
export class WireError<Code extends string = string> extends Error {
  /** What the contract says about this code; unchecked. */
  readonly data: unknown

  constructor(
    readonly code: Code,
    message: string = code,
    options?: ErrorOptions & { readonly data?: unknown },
  ) {
    super(message, options)
    this.name = "WireError"
    this.data = options?.data
  }
}

/** Converts oRPC failures into wire errors; anything else is a local fault and passes through. */
export const normalize = (error: unknown): unknown =>
  error instanceof ORPCError
    ? new WireError(error.code, error.message, { cause: error, data: error.data })
    : error

export const hasCode = <Code extends string>(
  error: unknown,
  ...codes: readonly Code[]
): error is WireError<Code> => error instanceof WireError && codes.includes(error.code as Code)

/**
 * Which side a refused handshake leaves behind: the client, too old for the server, or the
 * server, too old for the client. Revisions are the server's and the client's own, when known.
 */
export type Incompatibility = {
  readonly behind: "client" | "server"
  readonly server?: number
  readonly client?: number
}

/** The incompatibility an `INCOMPATIBLE_PROTOCOL` from a wire client carries, if it is one. */
export const incompatibility = (error: unknown): Incompatibility | undefined => {
  if (!hasCode(error, "INCOMPATIBLE_PROTOCOL")) return undefined
  const data = error.data as Partial<Incompatibility> | undefined
  return data?.behind === "client" || data?.behind === "server"
    ? (data as Incompatibility)
    : undefined
}

/** Why an `UNAUTHORIZED` from a wire client was refused, when the server said (`refusal`). */
export const refusalOf = (error: unknown): string | undefined => {
  if (!hasCode(error, "UNAUTHORIZED")) return undefined
  const reason = (error.data as { reason?: unknown } | undefined)?.reason
  return typeof reason === "string" ? reason : undefined
}

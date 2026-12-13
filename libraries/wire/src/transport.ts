import { portChannel, socketChannel, type Channel, type MessagePortLike } from "./channel.js"
import { WireError } from "./errors.js"
import type { ServerIdentity } from "./handshake.js"

/** What a server's handshake answered of itself, on one channel. */
export type Answer = {
  readonly epoch: string
  /** The server's revision of the contract. */
  readonly revision: number
  /** Who the server is; none from one that doesn't say. */
  readonly server?: ServerIdentity
  /** The device admitted by this handshake; absent for owners and trusted transports. */
  readonly deviceId?: string
}

/** How a client reaches a server. See `websocket`, `messagePort` and `brokeredPort`. */
export type Transport = {
  /**
   * Sent in the handshake. Trusted transports omit it. Read once `connect` resolves, so a
   * transport may settle it as each channel opens.
   */
  readonly token?: string | undefined
  /**
   * Readies what the next channel needs before it is opened, such as a one-use token asked for
   * elsewhere: the connection's time to open and complete its handshake starts only once this
   * settles, so it bounds its own wait, and gives up when `signal` aborts (the connection
   * closing). A rejection fails that attempt, as `connect`'s does.
   */
  prepare?(signal: AbortSignal): Promise<void>
  /** Opens one channel. Rejects with `CLOSED` when the transport can never connect again. */
  connect(signal: AbortSignal): Promise<Channel>
  /**
   * Told of each channel's handshake once the server answered it, before the session is used:
   * may finish synchronously or await transport acceptance within the handshake deadline.
   * Throw or reject to refuse the session (a `WireError` retains its code), as when another
   * server answered than expected. Cancellation or channel closure stops the attempt without
   * waiting for this hook, so a late completion must not activate a replacement channel.
   */
  opened?(channel: Channel, answer: Answer): void | Promise<void>
  /**
   * A wire handshake rejected this channel's credential. Receives the server's refusal reason
   * when provided, before the channel closes. Opting in reports DISCONNECTED with the
   * refusal as its cause, so prepare may obtain fresh proof on a retry. Acceptance-hook
   * failures never invoke this notification.
   */
  unauthorized?(channel: Channel, reason?: string): void
}

/**
 * Reaches a separately deployed server. The token, if any, travels in the handshake, never
 * in the URL.
 */
export const websocket = (
  url: string | URL,
  options: { readonly token?: string } = {},
): Transport => ({
  ...(options.token !== undefined && { token: options.token }),
  async connect(signal) {
    const socket = new WebSocket(url)
    await new Promise<void>((resolve, reject) => {
      const settle = (error?: unknown) => {
        signal.removeEventListener("abort", abort)
        if (error === undefined) resolve()
        else reject(error)
      }
      const abort = () => {
        socket.close()
        settle(signal.reason)
      }
      signal.addEventListener("abort", abort, { once: true })
      socket.addEventListener("open", () => settle())
      socket.addEventListener("close", () =>
        settle(new WireError("DISCONNECTED", "Could not reach the server.")),
      )
    })
    return socketChannel(socket)
  },
})

/**
 * Reaches a server bundled with the app, such as an Electron utility process. Holding
 * the port is the credential. Pass a function to obtain a fresh port on reconnection;
 * it should give up when `signal` aborts. A single port can't reconnect once it closes.
 */
export const messagePort = (
  port: MessagePortLike | ((signal: AbortSignal) => Promise<MessagePortLike>),
): Transport => {
  let used = false
  return {
    async connect(signal) {
      if (typeof port === "function") return portChannel(await port(signal))
      if (used) throw new WireError("CLOSED", "The MessagePort has closed.")
      used = true
      return portChannel(port)
    },
  }
}

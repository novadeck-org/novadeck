import { compatibility, contract } from "@novadeck/protocol"
import type { MessagePortLike } from "@novadeck/wire"
import { messagePort } from "@novadeck/wire/client"
import { memoryPorts } from "@novadeck/wire/testing"
import { implement } from "@orpc/server"
import { RPCHandler } from "@orpc/server/message-port"
import { onTestFinished } from "vitest"

import { connectRunner, type Runner } from "./runner.js"

/** Builds handlers for the contract's procedures, as a runner's router has them. */
export const api = implement(contract)

type Router = Record<string, unknown>

/**
 * A runner that serves `router` (beside the handshake) to a client over ports held in memory,
 * one pair per connection. A test cuts the link with `drop()`, and the client reconnects.
 */
export const fakeRunner = async (
  router: Router,
  options: {
    /** Who each handshake says the runner is, as asked at each; none where it says undefined. */
    readonly server?: () => { readonly id: string; readonly name: string } | undefined
    /** The revision its handshake says, this build's where left out. */
    readonly revision?: number
  } = {},
) => {
  const epoch = crypto.randomUUID()
  const links: MessagePortLike[] = []
  const handshake = {
    wire: {
      handshake: api.wire.handshake.handler(() => {
        const server = options.server?.()
        return {
          epoch,
          protocolVersion: options.revision ?? compatibility.revision,
          ...(server !== undefined && { server }),
        }
      }),
    },
  }
  const handler = new RPCHandler({ ...router, ...handshake } as never)
  const transport = messagePort(async () => {
    const [served, own] = memoryPorts()
    handler.upgrade(served as never, { context: {} })
    links.push(served)
    return own
  })
  const runner: Runner = await connectRunner(transport, { retryDelay: () => 10 })
  onTestFinished(() => runner.close())
  return {
    runner,
    /** Sends the client `data` on the live link, as if the runner had. */
    // eslint-disable-next-line unicorn/require-post-message-target-origin -- A port, not a window.
    send: (data: unknown) => links.at(-1)?.postMessage(data),
    /** Cuts the live link; the client reconnects to the same runner. */
    drop: () => links.at(-1)?.close(),
  }
}

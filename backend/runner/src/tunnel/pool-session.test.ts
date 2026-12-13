import { MessageChannel } from "node:worker_threads"

import { compatibility, type contract } from "@novadeck/protocol"
import { portChannel } from "@novadeck/wire"
import { createWireClient } from "@novadeck/wire/client"
import { serveChannel } from "@novadeck/wire/server"
import { vi } from "vitest"

import { serveWired, wire } from "../runner.js"
import { describe, expect, it } from "../test.js"
import type { Resources } from "../testing/resources.js"
import { PoolViews } from "./views.js"

const setup = (resources: Resources) => {
  const options = { name: "Pool watch regression" }
  const parts = wire(options)
  const runner = serveWired(options, parts)
  resources.defer(() => runner.close())
  const { port1, port2 } = new MessageChannel()
  const server = portChannel(port1)
  const clientChannel = portChannel(port2)
  resources.defer(() => {
    server.close()
    clientChannel.close()
  })
  const session = serveChannel(runner.sessions, server, {
    verify: (token) => (token === "owner" ? true : (runner.device(token) ?? false)),
    maxCalls: 64,
  })
  const client = createWireClient<typeof contract>(clientChannel)
  const abort = new AbortController()
  resources.defer(() => abort.abort())
  const handshake = (token = "owner") =>
    client.wire.handshake({ protocolVersion: compatibility.revision, token })
  return { client, session, handshake, abort, store: parts.store }
}

const deadline = <T>(work: Promise<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("The pool watch did not end after reauthentication.")),
      1_000,
    )
    void work.then(resolve, reject).finally(() => clearTimeout(timer))
  })

describe("pool watch authority through serveWired", () => {
  it("delivers UNAUTHORIZED to the client after owner-to-owner handshake on the same socket", async ({
    resources,
  }) => {
    const test = setup(resources)
    await test.handshake()
    const principal = test.session.principal
    const stream = await test.client.machines.watchPool(undefined, { signal: test.abort.signal })
    expect((await stream.next()).value).toMatchObject({ self: { name: "Pool watch regression" } })
    const next = stream.next()
    const rejected = expect(deadline(next)).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    await test.handshake()
    expect(test.session.principal).toBe(principal)
    expect(test.session.closed).toBe(false)
    await rejected
    // Replacement invalidates this watch, while fresh watches on this session still work.
    const fresh = await test.client.machines.watchPool(undefined, { signal: test.abort.signal })
    expect((await fresh.next()).done).toBe(false)
    await fresh.return?.()
  })

  it("delivers actual authority loss as UNAUTHORIZED while the transport remains open", async ({
    resources,
  }) => {
    const spy = vi.spyOn(PoolViews.prototype, "watch")
    resources.defer(() => spy.mockRestore())
    const test = setup(resources)
    await test.handshake()
    const device = await test.client.devices.mint({ name: "Direct phone" })
    await test.handshake(device.credential)
    const stream = await test.client.machines.watchPool(undefined, { signal: test.abort.signal })
    await stream.next()
    const next = stream.next()
    const rejected = expect(deadline(next)).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    // Change the real device row without the usual transport revoke: the watch itself
    // must detect lost authority, independently of disconnect/reconnect behavior.
    test.store.devices.revoke(device.device.id, Date.now())
    const views = spy.mock.contexts.at(-1) as PoolViews
    views.changed()
    await rejected
    expect(test.session.closed).toBe(false)
  })
})

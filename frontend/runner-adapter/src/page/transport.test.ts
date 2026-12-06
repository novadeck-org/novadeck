import { WireError } from "@novadeck/wire"
import { vi } from "vitest"

import { describe, expect, it } from "../test"
import { pageRunnerUrl, ticketSocket } from "./transport"

// How the page dials: its own runner by the cookie, another machine by a ticket per connection.

describe("dialling another machine", () => {
  const signal = () => new AbortController().signal

  it("asks for no ticket where it has no address to dial", async () => {
    const ticket = vi.fn<() => Promise<string | undefined>>(async () => "ndt_x")
    const socket = ticketSocket(undefined, ticket)
    await socket.prepare!(signal())
    await expect(socket.connect(signal())).rejects.toBeInstanceOf(WireError)
    expect(ticket).not.toHaveBeenCalled()
  })

  it("dials nothing where no ticket can be had", async () => {
    const socket = ticketSocket("wss://gpu.example.com/api/rpc", async () => undefined)
    await socket.prepare!(signal())
    await expect(socket.connect(signal())).rejects.toBeInstanceOf(WireError)
    expect(socket.token).toBeUndefined()
  })

  it("asks for a fresh ticket before each channel, and holds it for that handshake", async () => {
    const given = ["ndt_one", "ndt_two"]
    const ticket = vi.fn<() => Promise<string | undefined>>(async () => given.shift())
    const socket = ticketSocket("wss://gpu.example.com/api/rpc", ticket)
    await socket.prepare!(signal())
    expect(socket.token).toBe("ndt_one")
    await socket.prepare!(signal())
    expect(socket.token).toBe("ndt_two")
    expect(ticket).toHaveBeenCalledTimes(2)
  })

  it("waits for a ticket only so long, and not past the connection closing", async () => {
    const never = () => new Promise<string | undefined>(() => {})
    const late = ticketSocket("wss://gpu.example.com/api/rpc", never, 20)
    await expect(late.prepare!(signal())).rejects.toMatchObject({ code: "DISCONNECTED" })
    expect(late.token).toBeUndefined()
    const closing = new AbortController()
    const waiting = ticketSocket("wss://gpu.example.com/api/rpc", never).prepare!(closing.signal)
    closing.abort(new WireError("CLOSED"))
    await expect(waiting).rejects.toMatchObject({ code: "CLOSED" })
  })
})

describe("the own runner's address", () => {
  it("is beside the page, over wss: where the page came over https:", () => {
    expect(pageRunnerUrl({ href: "https://vps.example.com/#sign-in=K7QM" })).toBe(
      "wss://vps.example.com/api/rpc",
    )
    expect(pageRunnerUrl({ href: "http://127.0.0.1:5173/?x=1" })).toBe(
      "ws://127.0.0.1:5173/api/rpc",
    )
  })
})

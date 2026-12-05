import { WireError } from "@novadeck/wire"
import { vi } from "vitest"

import { describe, expect, it } from "../test"
import { pageRunnerUrl, ticketSocket } from "./transport"

// How the page dials: its own runner by the cookie, another machine by a ticket per connection.

describe("dialling another machine", () => {
  it("asks for no ticket where it has no address to dial", async () => {
    const ticket = vi.fn<() => Promise<string | undefined>>(async () => "ndt_x")
    await expect(
      ticketSocket(undefined, ticket).connect(new AbortController().signal),
    ).rejects.toBeInstanceOf(WireError)
    expect(ticket).not.toHaveBeenCalled()
  })

  it("dials nothing where no ticket can be had", async () => {
    const socket = ticketSocket("wss://gpu.example.com/api/rpc", async () => undefined)
    await expect(socket.connect(new AbortController().signal)).rejects.toBeInstanceOf(WireError)
    expect(socket.token).toBeUndefined()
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

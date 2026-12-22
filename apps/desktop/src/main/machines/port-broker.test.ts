import { EventEmitter } from "node:events"

import { relayLinkUrl } from "@novadeck/protocol"
import { vi } from "vitest"

import { machinePortChannel } from "../../bridge.js"
import { describe, expect, it } from "../../test"
import { machineLinks } from "./links.js"
import { machinePorts, parseMachineRequest } from "./port-broker.js"

const machine = "6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f"

// A MessagePortMain as far as the wire's port channel uses it.
const fakePort = () =>
  Object.assign(new EventEmitter(), {
    start: vi.fn<() => void>(),
    postMessage: vi.fn<(message: unknown) => void>(),
    close: vi.fn<() => void>(function (this: EventEmitter) {
      this.emit("close")
    }),
  })

type Relay = Parameters<NonNullable<Parameters<typeof machinePorts>[0]["relay"]>>[0]
type Tunnelled = Parameters<NonNullable<Parameters<typeof machinePorts>[0]["relayOver"]>>[0]

const setup = (
  options: {
    address?: string | null | undefined
    credential?: string | undefined
    allowed?: boolean
  } = {},
) => {
  const ipc = new EventEmitter()
  const channels: { port1: ReturnType<typeof fakePort>; port2: ReturnType<typeof fakePort> }[] = []
  const relayed: Relay[] = []
  const tunnelled: Tunnelled[] = []
  const dial = vi.fn<Parameters<typeof machinePorts>[0]["dial"]>(() => new Promise(() => {}))
  const closes = vi.fn<() => void>()
  const refused = vi.fn<
    (machine: string, reason: string | undefined, credential: string) => Promise<void>
  >(async () => {})
  const credential = "credential" in options ? options.credential : "minted"
  const links = {
    ...machineLinks({
      store: { get: async () => undefined, set: async () => {}, drop: async () => {} },
      mint: async () => ({ credential: null }),
    }),
    credential: async () => credential,
    refused,
  }
  const ports = machinePorts({
    ipc: ipc as never,
    allow: () => options.allowed ?? true,
    channel: () => {
      const made = { port1: fakePort(), port2: fakePort() }
      channels.push(made)
      return made as never
    },
    links,
    address: async () =>
      "address" in options ? options.address : "wss://vps.example.com/api/link",
    relay: ((relay: Relay) => {
      relayed.push(relay)
      return { close: closes }
    }) as never,
    relayOver: ((relay: Tunnelled) => {
      tunnelled.push(relay)
      return { close: closes }
    }) as never,
    dial,
  })
  const sender = { postMessage: vi.fn<(channel: string, id: string, ports: unknown[]) => void>() }
  const ask = (value: unknown = { id: "r1", machine }) =>
    ipc.emit(machinePortChannel, { sender }, value)
  return { ask, channels, relayed, tunnelled, dial, sender, ports, closes, refused }
}

describe("a request for a port to a machine", () => {
  it("is answered at once with a port, and relayed to the device address with the credential", async () => {
    const { ask, channels, relayed, sender } = setup()
    ask()
    expect(sender.postMessage).toHaveBeenCalledWith(machinePortChannel, "r1", [channels[0]!.port2])
    await vi.waitFor(() => expect(relayed).toHaveLength(1))
    expect(relayed[0]).toMatchObject({
      url: "wss://vps.example.com/api/rpc",
      token: "minted",
      server: machine,
    })
  })

  it("goes through the relay a machine is linked through, by its address and credential", async () => {
    const slot = "abcdefghijklmnopqrstuvwxyz"
    const at = { origin: `https://${slot}.novadeck.link`, slot, hostKey: "k".repeat(43) }
    const { ask, relayed, tunnelled, dial, refused } = setup({ address: relayLinkUrl(at) })
    ask()
    await vi.waitFor(() => expect(tunnelled).toHaveLength(1))
    expect(relayed).toEqual([])
    expect(tunnelled[0]!.server).toBe(machine)
    const { signal } = new AbortController()
    void tunnelled[0]!.open(signal)
    expect(dial).toHaveBeenCalledWith(at, "minted", signal)
    tunnelled[0]!.outcome({ type: "refused", reason: "revoked" })
    expect(refused).toHaveBeenCalledWith(machine, "revoked", "minted")
  })

  it.each([null, undefined])(
    "closes the port for a machine whose address is %s",
    async (address) => {
      const { ask, channels, relayed } = setup({ address })
      ask()
      await vi.waitFor(() => expect(channels[0]!.port1.close).toHaveBeenCalled())
      expect(relayed).toEqual([])
    },
  )

  it("closes the port when there is no credential to be had", async () => {
    const { ask, channels, relayed } = setup({ credential: undefined })
    ask()
    await vi.waitFor(() => expect(channels[0]!.port1.close).toHaveBeenCalled())
    expect(relayed).toEqual([])
  })

  it("gives each window's request its own port", async () => {
    const { ask, channels, relayed } = setup()
    ask({ id: "r1", machine })
    ask({ id: "r2", machine })
    await vi.waitFor(() => expect(relayed).toHaveLength(2))
    expect(channels).toHaveLength(2)
    expect(relayed[0]!.page).not.toBe(relayed[1]!.page)
  })

  it("tells the links a refused credential and its reason", async () => {
    const { ask, relayed, refused } = setup()
    ask()
    await vi.waitFor(() => expect(relayed).toHaveLength(1))
    relayed[0]!.outcome({ type: "refused", reason: "revoked" })
    relayed[0]!.outcome({ type: "proven" })
    expect(refused).toHaveBeenCalledOnce()
    expect(refused).toHaveBeenCalledWith(machine, "revoked", "minted")
  })

  it("is ignored from a page that isn't the app's, or when it isn't well formed", () => {
    const denied = setup({ allowed: false })
    denied.ask()
    expect(denied.channels).toEqual([])
    const bad = setup()
    for (const value of [
      null,
      "r1",
      { id: "r1" },
      { id: "r1", machine: "nope" },
      { id: 4, machine },
    ])
      bad.ask(value)
    expect(bad.channels).toEqual([])
  })

  it("closes every relay when the app quits, and takes no more requests", async () => {
    const { ask, relayed, ports, closes, channels } = setup()
    ask()
    await vi.waitFor(() => expect(relayed).toHaveLength(1))
    ports.close()
    expect(closes).toHaveBeenCalledOnce()
    ask()
    expect(channels).toHaveLength(1)
  })
})

describe("parseMachineRequest", () => {
  it("takes an id and a machine's runner id", () => {
    expect(parseMachineRequest({ id: "r1", machine })).toEqual({ id: "r1", machine })
    expect(parseMachineRequest({ id: "", machine })).toBeUndefined()
    expect(parseMachineRequest(null)).toBeUndefined()
  })
})

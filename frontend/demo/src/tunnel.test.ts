import type { TunnelView } from "@novadeck/core/machine-links"

import { describe, expect, it } from "./test"
import { createDemoTunnel, demoTunnelOn } from "./tunnel"

const view = (tunnel: ReturnType<typeof createDemoTunnel>): TunnelView =>
  tunnel.view.getSnapshot() as TunnelView

describe("the demo's tunnel", () => {
  it("starts off, connects to Novadeck's relay once on, and makes a code there", async () => {
    const tunnel = createDemoTunnel()
    expect(view(tunnel)).toMatchObject({ enabled: false, origin: null })
    await expect(tunnel.invite()).rejects.toThrow(/doesn't admit this computer/)
    await tunnel.set({ enabled: true })
    expect(view(tunnel)).toMatchObject({ enabled: true, connected: true, relayState: "ok" })
    const invite = await tunnel.invite()
    expect(invite.url.startsWith(`${view(tunnel).origin}/#t1.`)).toBe(true)
    expect(invite.expiresAt).toBeGreaterThan(Date.now())
  })

  it("waits for its secret on the person's own relay, and signs the old relay's phones out", async () => {
    const tunnel = createDemoTunnel()
    tunnel.setTunnel(demoTunnelOn)
    await expect(tunnel.set({ relay: "http://relay.example.com" })).rejects.toThrow(/https/)
    await tunnel.set({ relay: "https://relay.example.com" })
    expect(view(tunnel)).toMatchObject({
      phones: 0,
      connected: false,
      reason: "unconfigured",
      mode: "owner",
    })
    await tunnel.set({ secret: "s".repeat(40) })
    expect(view(tunnel)).toMatchObject({ connected: true, secret: true })
    expect(view(tunnel).reason).toBeUndefined()
  })

  it("forgets every phone for a new address, answering how many went", async () => {
    const tunnel = createDemoTunnel()
    tunnel.setTunnel(demoTunnelOn)
    const before = view(tunnel).origin
    expect(await tunnel.forget()).toEqual({ phones: 2 })
    expect(view(tunnel).phones).toBe(0)
    expect(view(tunnel).origin).not.toBe(before)
  })

  it("pairs a phone, and fails the next call once as the panel asks", async () => {
    const tunnel = createDemoTunnel()
    tunnel.setTunnel(demoTunnelOn)
    tunnel.pairPhone()
    expect(view(tunnel).phones).toBe(3)
    tunnel.setTunnelFailure("Novadeck can't reach the relay.")
    await expect(tunnel.invite()).rejects.toThrow("Novadeck can't reach the relay.")
    await expect(tunnel.invite()).resolves.toMatchObject({ url: expect.any(String) })
  })

  it.each(["full", "slot-full", "update-relay"] as const)(
    "withholds a code while the relay reports %s",
    async (reason) => {
      const tunnel = createDemoTunnel()
      tunnel.setTunnel({ ...demoTunnelOn, reason })
      await expect(tunnel.invite()).rejects.toThrow("The relay takes no new phones now.")
    },
  )

  it("withholds a code through an unknown relay protocol", async () => {
    const tunnel = createDemoTunnel()
    tunnel.setTunnel({ ...demoTunnelOn, relayProtocol: "unknown" })
    await expect(tunnel.invite()).rejects.toThrow("The relay takes no new phones now.")
  })
})

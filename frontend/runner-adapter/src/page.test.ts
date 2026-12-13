import { vi } from "vitest"

import { startTunnelPage } from "./page"
import type { ClientModule } from "./page/tunnel"
import { describe, expect, it } from "./test"

// The page's start over the tunnel: a phone's page, by the address the relay serves it at.

const slot = "cc5gqlek2e2rhfy6rnliqgvlrp"

const client = (openGuest: ClientModule["openGuest"], requestPair = () => false): ClientModule => ({
  apiVersion: 2,
  channelVersions: [2],
  openGuest,
  requestPair,
  requestUnpair: () => false,
  stored: async () => ({}),
  deleteStorage: async () => {},
})
const phone = () => {
  const assign = vi.fn<(url: string) => void>()
  const reload = vi.fn<() => void>()
  const page = {
    location: {
      hostname: `${slot}.novadeck.link`,
      origin: `https://${slot}.novadeck.link`,
      href: `https://${slot}.novadeck.link/app/`,
      assign,
      reload,
    },
    navigator: { userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8)" },
  } as unknown as Window
  return { page, assign, reload }
}

describe("the page over the tunnel", () => {
  it("pairs at the relay's loader where no computer is pinned here, as an installed app starts", async () => {
    const { page, assign } = phone()
    const unpaired = () =>
      Promise.reject(Object.assign(new Error("unpaired"), { kind: "unpaired" }))
    const started = startTunnelPage(page, async () => client(unpaired))
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(`https://${slot}.novadeck.link/`))
    started.close()
  })

  for (const native of [true, false]) {
    it(`routes startup and explicit Pair via the same cached module (native=${native})`, async () => {
      const { page, assign } = phone()
      const request = vi.fn<() => boolean>(() => native)
      const open = vi.fn<ClientModule["openGuest"]>(async () => {
        throw Object.assign(new Error("unpaired"), { kind: "unpaired" })
      })
      const load = vi.fn<() => Promise<ClientModule>>(async () => client(open, request))
      const started = startTunnelPage(page, load)
      await vi.waitFor(() => expect(request).toHaveBeenCalledOnce())
      expect(assign).toHaveBeenCalledTimes(native ? 0 : 1)
      started.page.tunnel!.pair()
      expect(request).toHaveBeenCalledTimes(2)
      expect(assign).toHaveBeenCalledTimes(native ? 0 : 2)
      expect(load).toHaveBeenCalledOnce()
      expect(open).toHaveBeenCalledOnce()
      started.close()
    })
  }
  it("preserves an unpaired start when native Pair fails and lets the person retry", async () => {
    const { page, assign } = phone()
    const request = vi
      .fn<() => boolean>()
      .mockImplementationOnce(() => {
        throw new Error("Cannot open Pair")
      })
      .mockReturnValue(true)
    const open = vi.fn<ClientModule["openGuest"]>(async () => {
      throw Object.assign(new Error("unpaired"), { kind: "unpaired" })
    })
    const started = startTunnelPage(page, async () => client(open, request))
    try {
      await vi.waitFor(() => expect(started.page.state.getSnapshot()).toBe("needs-sign-in"))
      expect(started.page.tunnel!.pairFailed!.getSnapshot()).toBe(true)
      started.page.retry()
      expect(request).toHaveBeenCalledOnce()
      started.page.tunnel!.pair()
      expect(started.page.tunnel!.pairFailed!.getSnapshot()).toBe(false)
      expect(request).toHaveBeenCalledTimes(2)
      expect(open).toHaveBeenCalledOnce()
      expect(assign).not.toHaveBeenCalled()
    } finally {
      started.close()
    }
  })

  it("shows a relay update when native Pair gives a malformed response", async () => {
    const { page, assign } = phone()
    const request = vi.fn<() => boolean>(() => undefined as never)
    const started = startTunnelPage(page, async () =>
      client(async () => {
        throw Object.assign(new Error(), { kind: "unpaired" })
      }, request),
    )
    try {
      await vi.waitFor(() => expect(started.page.state.getSnapshot()).toBe("relay-outdated"))
      expect(request).toHaveBeenCalledOnce()
      started.page.tunnel!.pair()
      expect(request).toHaveBeenCalledTimes(2)
      expect(assign).not.toHaveBeenCalled()
    } finally {
      started.close()
    }
  })

  it("stays where its guest fails otherwise, for the page to say why", async () => {
    const { page, assign } = phone()
    const failing = () => Promise.reject(Object.assign(new Error("storage"), { kind: "storage" }))
    const started = startTunnelPage(page, async () => client(failing))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(assign).not.toHaveBeenCalled()
    expect(started.page.tunnel).toBeDefined()
    started.close()
  })

  it("loads again from Reload once its relay's client can't be used", async () => {
    const { page, reload } = phone()
    const started = startTunnelPage(page, async () => ({ apiVersion: 1 }))
    await vi.waitFor(() => expect(started.page.state.getSnapshot()).toBe("relay-outdated"))
    started.page.retry()
    expect(reload).toHaveBeenCalledOnce()
    started.close()
  })
})

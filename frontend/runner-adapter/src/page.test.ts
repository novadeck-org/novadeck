import { vi } from "vitest"

import { startTunnelPage } from "./page"
import type { TunnelGuest } from "./page/tunnel"
import { describe, expect, it } from "./test"

// The page's start over the tunnel: a phone's page, by the address the relay serves it at.

const slot = "cc5gqlek2e2rhfy6rnliqgvlrp"

const phone = () => {
  const assign = vi.fn<(url: string) => void>()
  const reload = vi.fn<() => void>()
  const page = {
    location: {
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
    const started = startTunnelPage(page, () => unpaired() as Promise<TunnelGuest>)
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(`https://${slot}.novadeck.link/`))
    started.close()
  })

  it("stays where its guest fails otherwise, for the page to say why", async () => {
    const { page, assign } = phone()
    const failing = () => Promise.reject(Object.assign(new Error("storage"), { kind: "storage" }))
    const started = startTunnelPage(page, () => failing() as Promise<TunnelGuest>)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(assign).not.toHaveBeenCalled()
    expect(started.page.tunnel).toBeDefined()
    started.close()
  })

  it("loads again from Reload once its relay's client can't be used", async () => {
    const { page, reload } = phone()
    const { RelayOutdated } = await import("./page/tunnel")
    const outdated = () => Promise.reject(new RelayOutdated("API 2"))
    const started = startTunnelPage(page, () => outdated() as Promise<TunnelGuest>)
    await vi.waitFor(() => expect(started.page.state.getSnapshot()).toBe("relay-outdated"))
    started.page.retry()
    expect(reload).toHaveBeenCalledOnce()
    started.close()
  })
})

import type { HttpServer } from "../http.js"
import { describe, expect, it } from "../test.js"
import { type KeptListener, listenerAddress, Listening } from "./listening.js"

// The listener's own rules over a stand-in for the HTTP server: what it keeps, when it listens,
// and in what order changes land.

const setUp = (options: { machines?: boolean; failing?: NodeJS.ErrnoException } = {}) => {
  let kept: KeptListener | null = null
  let machines = options.machines ?? true
  const events: string[] = []
  let failing = options.failing
  const listening = new Listening({
    store: {
      listener: () => kept,
      saveListener: (settings) => {
        kept = settings
      },
    },
    machines: () => machines,
    open: async (port) => {
      events.push(`open ${port}`)
      if (failing) throw failing
      return {
        origin: `http://127.0.0.1:${port}`,
        close: async () => {
          events.push(`close ${port}`)
        },
      } satisfies HttpServer
    },
  })
  return {
    listening,
    events,
    kept: () => kept,
    switchMachines: (on: boolean) => {
      machines = on
    },
    fail: (error: NodeJS.ErrnoException | undefined) => {
      failing = error
    },
  }
}

const tailnet = (port: number) => ({ url: "https://laptop.tailnet.ts.net", port })

describe("the listener's rules", () => {
  it("moves to a new port by stopping the old one first, and changes nothing for the same", async () => {
    const { listening, events } = setUp()
    await listening.set(tailnet(8787))
    await listening.set(tailnet(8787))
    await listening.set(tailnet(8788))
    expect(events).toEqual(["open 8787", "close 8787", "open 8788"])
    expect(listening.address()).toBe("https://laptop.tailnet.ts.net/")
  })

  it("lands changes in the order they were made", async () => {
    const { listening, events } = setUp()
    await Promise.all([
      listening.set(tailnet(8787)),
      listening.set(null),
      listening.set(tailnet(8789)),
    ])
    expect(events).toEqual(["open 8787", "close 8787", "open 8789"])
    expect(listening.state(true)).toMatchObject({
      state: "on",
      settings: { url: "https://laptop.tailnet.ts.net/", port: 8789 },
    })
  })

  it("keeps the setting while Machines is off, and listens once it's on", async () => {
    const { listening, events, switchMachines, kept } = setUp({ machines: false })
    await listening.set(tailnet(8787))
    expect(kept()).toEqual({ url: "https://laptop.tailnet.ts.net/", port: 8787, on: true })
    expect(listening.state(true).state).toBe("off")
    switchMachines(true)
    await listening.sync()
    switchMachines(false)
    await listening.sync()
    expect(events).toEqual(["open 8787", "close 8787"])
  })

  it("keeps the address once turned off, for next time", async () => {
    const { listening, events, kept } = setUp()
    await listening.set(null)
    expect(kept()).toBeNull()
    await listening.set(tailnet(8787))
    await listening.set(null)
    expect(kept()).toEqual({ url: "https://laptop.tailnet.ts.net/", port: 8787, on: false })
    expect(listening.state(true)).toEqual({
      settable: true,
      settings: { url: "https://laptop.tailnet.ts.net/", port: 8787 },
      state: "off",
    })
    expect(events).toEqual(["open 8787", "close 8787"])
  })

  it("says why it failed, and forgets the failure once turned off", async () => {
    const taken = Object.assign(new Error("listen EADDRINUSE"), { code: "EADDRINUSE" })
    const { listening, fail } = setUp({ failing: taken })
    await listening.set(tailnet(8787))
    expect(listening.state(true)).toEqual({
      settable: true,
      settings: { url: "https://laptop.tailnet.ts.net/", port: 8787 },
      state: "failed",
      failure: "Port 8787 is taken by something else here. Pick another port.",
    })
    expect(listening.address()).toBeUndefined()
    fail(undefined)
    await listening.set(null)
    expect(listening.state(true)).toMatchObject({ state: "off" })
    expect(listening.state(true).failure).toBeUndefined()
  })

  it("stops for good once closed, whatever is kept", async () => {
    const { listening, events } = setUp()
    await listening.set(tailnet(8787))
    await listening.close()
    await listening.sync()
    expect(events).toEqual(["open 8787", "close 8787"])
    expect(listening.on()).toBe(false)
  })
})

describe("the addresses it takes", () => {
  const refused = (url: string, port = 8787) => {
    try {
      listenerAddress({ url, port })
    } catch (error) {
      return (error as Error).message
    }
    return "taken"
  }

  it("keeps an address as its origin alone", () => {
    expect(listenerAddress({ url: " https://Laptop.tailnet.ts.net ", port: 8787 })).toEqual({
      url: "https://laptop.tailnet.ts.net/",
      port: 8787,
    })
    expect(listenerAddress({ url: "http://localhost:8787", port: 8787 }).url).toBe(
      "http://localhost:8787/",
    )
    expect(listenerAddress({ url: "https://127.0.0.1:8443", port: 8787 }).url).toBe(
      "https://127.0.0.1:8443/",
    )
  })

  it("refuses one with more than the address in it", () => {
    for (const url of [
      "https://laptop.tailnet.ts.net/novadeck",
      "https://laptop.tailnet.ts.net/?a=1",
      "https://laptop.tailnet.ts.net/#x",
      "https://me:secret@laptop.tailnet.ts.net",
    ])
      expect(refused(url)).toBe(
        "Give the address alone, such as https://laptop.tailnet.ts.net, with nothing after it.",
      )
  })

  it("refuses one this computer's listener can't answer at", () => {
    expect(refused("http://[::1]:8787")).toBe(
      "Novadeck listens on 127.0.0.1. Give http://127.0.0.1:8787.",
    )
    expect(refused("https://127.0.0.1:8787")).toBe(
      "Port 8787 speaks plain http. https comes from Tailscale or a proxy in front of it, at its own address.",
    )
    expect(refused("http://laptop.local:8787")).toContain("Plain http reaches this computer only.")
  })
})

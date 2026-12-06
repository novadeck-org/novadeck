import type { ListenerSettings } from "@novadeck/protocol"

import type { HttpServer } from "../http.js"
import { describe, expect, it } from "../test.js"
import { Listening } from "./listening.js"

// The listener's own rules over a stand-in for the HTTP server: what it keeps, when it listens,
// and in what order changes land.

const setUp = (options: { machines?: boolean; failing?: NodeJS.ErrnoException } = {}) => {
  let kept: ListenerSettings | null = null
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
    expect(kept()).toEqual({ url: "https://laptop.tailnet.ts.net/", port: 8787 })
    expect(listening.state(true).state).toBe("off")
    switchMachines(true)
    await listening.sync()
    switchMachines(false)
    await listening.sync()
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
    expect(listening.state(true)).toEqual({ settable: true, settings: null, state: "off" })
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

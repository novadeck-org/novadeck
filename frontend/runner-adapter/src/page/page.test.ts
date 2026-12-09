import type { Runner } from "@novadeck/runner-client"
import { WireError } from "@novadeck/wire"
import type { Transport, WireStatus } from "@novadeck/wire/client"
import { vi } from "vitest"

import { context, describe, expect, it } from "../test"
import { CodeRefused, SignInClosed } from "./http"
import { pageSession, type PageOptions } from "./page"
import type { PageTabs, TabNews } from "./tabs"
import { ComputerOutdated, ConnectionUnchecked, RelayOutdated } from "./tunnel"

// The page a runner serves to a browser: how it stands before the app shows, signing in by a
// code or a link for the cookie its runner answers, and being signed out.

const own = "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a"

const revoked = () => new WireError("UNAUTHORIZED", "Refused.", { data: { reason: "revoked" } })

// The own runner as the page reaches it: its statuses fed by hand.
const ownRunner = () => {
  const statuses: ((status: IteratorResult<WireStatus>) => void)[] = []
  const queued: WireStatus[] = []
  const iterator: AsyncIterableIterator<WireStatus> = {
    [Symbol.asyncIterator]: () => iterator,
    next: () =>
      queued.length
        ? Promise.resolve({ value: queued.shift()!, done: false })
        : new Promise((resolve) => statuses.push(resolve)),
    // A watch stopped hears nothing more: what it waited on ends.
    return: () => {
      for (const waiting of statuses.splice(0)) waiting({ value: undefined, done: true })
      return Promise.resolve({ value: undefined, done: true })
    },
  }
  const revoke = vi.fn<(id: string) => Promise<void>>(async () => {})
  const me = vi.fn<() => Promise<{ id: string }>>(async () => ({ id: "m".repeat(22) }))
  const runner = {
    identity: { id: own, name: "vps" },
    status: { state: "connected", epoch: "1" } as WireStatus,
    watch: () => iterator,
    close: vi.fn<() => Promise<void>>(async () => {}),
    supports: () => true,
    devices: { revoke, me },
  } as unknown as Runner
  return {
    runner,
    revoke,
    me,
    end: (error: WireError) => {
      const status = { state: "closed", error } as WireStatus
      const waiting = statuses.shift()
      if (waiting) waiting({ value: status, done: false })
      else queued.push(status)
    },
    // A status the connection moves to, as a reconnection.
    move: (status: WireStatus) => {
      const waiting = statuses.shift()
      if (waiting) waiting({ value: status, done: false })
      else queued.push(status)
    },
  }
}

// The page's other tabs: what this one told them, and news from them.
const tabs = () => {
  const told: TabNews[] = []
  const listeners = new Set<(news: TabNews) => void>()
  const channel: PageTabs = {
    tell: (news) => told.push(news),
    watch: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    close: () => listeners.clear(),
  }
  return {
    channel,
    told,
    hear: (news: TabNews) => {
      for (const listener of listeners) listener(news)
    },
  }
}

const noCookie = () => new WireError("UNAUTHORIZED", "Not signed in.")

// A page whose runner holds `cookie` for it, or none: the handshake is let in only with one.
// `first` fails the first connection, made as the page opens.
const page = (options: Partial<PageOptions> & { cookie?: boolean; first?: WireError } = {}) => {
  const reached = ownRunner()
  // Whether the browser holds a cookie, and whether its device was signed out.
  let cookie: boolean | "revoked" = options.cookie ?? false
  let first = options.first
  const connect = vi.fn<(transport: Transport) => Promise<Runner>>(async () => {
    const failing = first
    first = undefined
    if (failing) throw failing
    if (cookie === "revoked") throw revoked()
    if (!cookie) throw noCookie()
    return reached.runner
  })
  const signIn = vi.fn<(code: string, name: string) => Promise<string | undefined>>(async () => {
    cookie = true
    return "d".repeat(22)
  })
  const signOut = vi.fn<() => Promise<void>>(async () => {
    cookie = false
  })
  const other = tabs()
  const session = pageSession({
    url: "wss://vps.example.com/api/rpc",
    name: "Firefox on Linux",
    connect,
    signIn,
    signOut,
    tabs: other.channel,
    retryMs: () => 5,
    ...options,
  })
  return {
    session,
    connect,
    signIn,
    signOut,
    reached,
    tabs: other,
    setCookie: (held: boolean | "revoked") => {
      cookie = held
    },
  }
}

describe("the page", () => {
  it("signs in by its cookie as it opens, and hands the app the runner it reached", async () => {
    const { session, connect, reached } = page({ cookie: true })
    expect(session.state.getSnapshot()).toBe("checking")
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
    expect(session.session.getSnapshot()).toBe(1)
    expect(connect.mock.calls[0]![0].token).toBeUndefined()
    expect(await session.connect(new AbortController().signal)).toBe(reached.runner)
    expect(connect).toHaveBeenCalledTimes(1)
    expect(session.current()).toBe(reached.runner)
  })

  it("names the command its runner says it is run by, once it says it, and none before", async () => {
    const { session } = page({ command: async () => "novadeck-server" })
    expect(session.command.getSnapshot()).toBeNull()
    await vi.waitFor(() => expect(session.command.getSnapshot()).toBe("novadeck-server"))
    // Told none, it names none.
    expect(page().session.command.getSnapshot()).toBeNull()
  })

  it("learns which device it is from its runner, as after a reload", async () => {
    const { session, reached } = page({ cookie: true })
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
    await vi.waitFor(() => expect(session.device()).toBe("m".repeat(22)))
    expect(reached.me).toHaveBeenCalled()
  })

  it("knows which device it is from its sign-in, where its runner can't say", async () => {
    const strip = vi.fn<() => void>()
    const { session, reached } = page({
      fragment: { read: () => "#sign-in=K7QM-2D9X-PR4T-HV8N", strip },
    })
    ;(reached.runner as { supports: (path: string) => boolean }).supports = () => false
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
    expect(session.device()).toBe("d".repeat(22))
    expect(reached.me).not.toHaveBeenCalled()
  })

  it("needs a sign-in with no cookie", async () => {
    const { session } = page()
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("needs-sign-in"))
  })

  context("opened by a sign-in link", () => {
    it("takes the code out of its address, signs in with it, and tells the other tabs", async () => {
      const strip = vi.fn<() => void>()
      const {
        session,
        signIn,
        tabs: other,
      } = page({
        fragment: { read: () => "#sign-in=K7QM-2D9X-PR4T-HV8N", strip },
      })
      expect(strip).toHaveBeenCalled()
      expect(session.state.getSnapshot()).toBe("signing-in")
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
      expect(signIn).toHaveBeenCalledWith("K7QM-2D9X-PR4T-HV8N", "Firefox on Linux")
      expect(other.told).toEqual(["signed-in"])
    })
  })

  context("opened by a link it was signed in by already", () => {
    it("shows the app by the cookie it still holds, not that the link was used", async () => {
      const { session } = page({
        cookie: true,
        signIn: async () => {
          throw new CodeRefused("Used.")
        },
        fragment: { read: () => "#sign-in=K7QM-2D9X-PR4T-HV8N", strip: () => {} },
      })
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
    })

    it("checks a link without a code by its cookie, never showing the code form", async () => {
      const { session, signIn } = page({
        cookie: true,
        fragment: { read: () => "#sign-in=", strip: () => {} },
      })
      expect(session.state.getSnapshot()).toBe("checking")
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
      expect(signIn).not.toHaveBeenCalled()
    })

    it("says the link was refused where no cookie signs it in", async () => {
      const { session } = page({
        signIn: async () => {
          throw new CodeRefused("Used.")
        },
        fragment: { read: () => "#sign-in=K7QM-2D9X-PR4T-HV8N", strip: () => {} },
      })
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("code-refused"))
    })
  })

  context("with a sign-in link opened in its tab later", () => {
    it("signs in with it, as the browser doesn't load the page again", async () => {
      let address = ""
      const changes = new Set<() => void>()
      const { session, signIn } = page({
        fragment: {
          read: () => address,
          strip: () => {
            address = ""
          },
          watch: (listener) => {
            changes.add(listener)
            return () => changes.delete(listener)
          },
        },
      })
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("needs-sign-in"))
      address = "#sign-in=K7QM-2D9X-PR4T-HV8N"
      for (const listener of changes) listener()
      expect(address).toBe("")
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
      expect(signIn).toHaveBeenCalledWith("K7QM-2D9X-PR4T-HV8N", "Firefox on Linux")
      session.close()
      expect(changes.size).toBe(0)
    })

    it("leaves the app running where it is signed in already", async () => {
      let address = ""
      const changes = new Set<() => void>()
      const { session, signIn } = page({
        cookie: true,
        fragment: {
          read: () => address,
          strip: () => {
            address = ""
          },
          watch: (listener) => {
            changes.add(listener)
            return () => changes.delete(listener)
          },
        },
      })
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
      address = "#sign-in=K7QM-2D9X-PR4T-HV8N"
      for (const listener of changes) listener()
      expect(address).toBe("")
      expect(session.state.getSnapshot()).toBe("signed-in")
      expect(session.session.getSnapshot()).toBe(1)
      expect(signIn).not.toHaveBeenCalled()
    })

    it("starts the app again on its new sign-in, where a probe answered while it signed in", async () => {
      let address = ""
      const changes = new Set<() => void>()
      const {
        session,
        signIn,
        connect,
        reached,
        tabs: other,
        setCookie,
      } = page({
        fragment: {
          read: () => address,
          strip: () => {
            address = ""
          },
          watch: (listener) => {
            changes.add(listener)
            return () => changes.delete(listener)
          },
        },
      })
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("needs-sign-in"))
      // Another tab signed in: this one probes, and its answer is slow.
      let answer: (runner: Runner) => void = () => {}
      connect.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
      setCookie(true)
      other.hear("signed-in")
      // Meanwhile a link opened here trades, and its answer is slow too.
      let traded: (device: string) => void = () => {}
      signIn.mockImplementationOnce(() => new Promise((resolve) => (traded = resolve)))
      address = "#sign-in=K7QM-2D9X-PR4T-HV8N"
      for (const listener of changes) listener()
      answer(reached.runner)
      await vi.waitFor(() => expect(session.session.getSnapshot()).toBe(1))
      traded("d".repeat(22))
      await vi.waitFor(() => expect(session.session.getSnapshot()).toBe(2))
      expect(session.state.getSnapshot()).toBe("signed-in")
      expect(signIn).toHaveBeenCalledTimes(1)
    })
  })

  context("given a code", () => {
    it("says a refused one was refused", async () => {
      const { session, signIn } = page()
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("needs-sign-in"))
      signIn.mockRejectedValueOnce(new CodeRefused("Spent."))
      session.signIn("  k7qm 2d9x pr4t hv8n  ")
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("code-refused"))
      expect(signIn).toHaveBeenCalledWith("K7QM-2D9X-PR4T-HV8N", "Firefox on Linux")
    })

    it("says one that can't be a code was refused, asking nothing", async () => {
      const { session, signIn } = page()
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("needs-sign-in"))
      session.signIn("hello")
      expect(session.state.getSnapshot()).toBe("code-refused")
      expect(signIn).not.toHaveBeenCalled()
    })

    it("says why the runner takes no sign-in, waits, and trades the same code on Retry", async () => {
      const { session, signIn, connect } = page({ retryMs: () => 5 })
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("needs-sign-in"))
      signIn.mockRejectedValueOnce(new SignInClosed("full"))
      session.signIn("K7QM-2D9X-PR4T-HV8N")
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("sign-in-closed"))
      expect(session.closed.getSnapshot()).toBe("full")
      const asked = connect.mock.calls.length
      await new Promise((resolve) => setTimeout(resolve, 40))
      // It doesn't try by itself.
      expect(signIn).toHaveBeenCalledTimes(1)
      expect(connect).toHaveBeenCalledTimes(asked)
      session.retry()
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
      expect(signIn).toHaveBeenLastCalledWith("K7QM-2D9X-PR4T-HV8N", "Firefox on Linux")
      expect(session.closed.getSnapshot()).toBeNull()
    })

    it("tries again by itself where the runner didn't answer", async () => {
      const { session, signIn } = page({ retryMs: () => 300 })
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("needs-sign-in"))
      signIn.mockRejectedValueOnce(new WireError("DISCONNECTED", "Gone."))
      session.signIn("https://vps.example.com/#sign-in=K7QM-2D9X-PR4T-HV8N")
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("unreachable"))
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
      expect(signIn).toHaveBeenCalledTimes(2)
    })
  })

  context("signed in", () => {
    it("says this browser was signed out when its device is revoked", async () => {
      const { session, reached, setCookie } = page({ cookie: true })
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
      await session.connect(new AbortController().signal)
      setCookie("revoked")
      reached.end(revoked())
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-out-here"))
      session.signInAgain()
      expect(session.state.getSnapshot()).toBe("needs-sign-in")
    })

    it("asks again which device it is once it reconnected, as another tab's sign-in may change it", async () => {
      const { session, reached } = page({ cookie: true })
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
      await session.connect(new AbortController().signal)
      await vi.waitFor(() => expect(session.device()).toBe("m".repeat(22)))
      reached.me.mockResolvedValue({ id: "n".repeat(22) })
      reached.move({ state: "connected", epoch: "1" } as WireStatus)
      reached.move({ state: "reconnecting" } as WireStatus)
      reached.move({ state: "connected", epoch: "2" } as WireStatus)
      await vi.waitFor(() => expect(session.device()).toBe("n".repeat(22)))
      expect(session.state.getSnapshot()).toBe("signed-in")
      // Another device than it knew: what was kept for the earlier one goes.
      expect(session.reassigned.getSnapshot()).toBe(1)
      // The same device again is no news.
      const asked = reached.me.mock.calls.length
      reached.move({ state: "reconnecting" } as WireStatus)
      reached.move({ state: "connected", epoch: "3" } as WireStatus)
      await vi.waitFor(() => expect(reached.me).toHaveBeenCalledTimes(asked + 1))
      await Promise.resolve()
      expect(session.reassigned.getSnapshot()).toBe(1)
    })

    it("never shows the code form while it can't reach its runner with a sign-in held", async () => {
      const { session, reached, connect } = page({ cookie: true, awayMs: 20, retryMs: () => 10 })
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
      await session.connect(new AbortController().signal)
      const seen: string[] = []
      session.state.subscribe(() => seen.push(session.state.getSnapshot()))
      for (let i = 0; i < 3; i += 1)
        connect.mockRejectedValueOnce(new WireError("DISCONNECTED", "Gone."))
      reached.move({ state: "reconnecting" } as WireStatus)
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("unreachable"))
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
      expect(connect).toHaveBeenCalledTimes(5)
      // Away, checked again three times, back: no state that asks for a code.
      expect(new Set(seen)).toEqual(new Set(["unreachable", "checking", "signed-in"]))
    })

    it("asks for a code where a reconnect's key or cookie is refused", async () => {
      const { session, reached, setCookie } = page({ cookie: true, awayMs: 20, retryMs: () => 10 })
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
      await session.connect(new AbortController().signal)
      setCookie(false)
      reached.move({ state: "reconnecting" } as WireStatus)
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("needs-sign-in"))
    })

    it("says it can't reach its runner once away a while, and starts again once it answers", async () => {
      const { session, reached, connect } = page({ cookie: true, awayMs: 30, retryMs: () => 30 })
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
      await session.connect(new AbortController().signal)
      const started = session.session.getSnapshot()
      connect.mockRejectedValueOnce(new WireError("DISCONNECTED", "Gone."))
      reached.move({ state: "reconnecting" } as WireStatus)
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("unreachable"))
      // The connection it held goes: the page reaches its runner afresh, by itself.
      expect(reached.runner.close).toHaveBeenCalled()
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
      expect(session.session.getSnapshot()).toBe(started + 1)
      expect(connect).toHaveBeenCalledTimes(3)
    })

    it("isn't told unreachable where its connection closed for good, as a page too old", async () => {
      const { session, reached, connect } = page({ cookie: true, awayMs: 30 })
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
      await session.connect(new AbortController().signal)
      reached.move({ state: "reconnecting" } as WireStatus)
      reached.end(new WireError("INCOMPATIBLE_PROTOCOL", "Too old."))
      await new Promise((resolve) => setTimeout(resolve, 90))
      expect(session.state.getSnapshot()).toBe("signed-in")
      expect(reached.runner.close).not.toHaveBeenCalled()
      expect(connect).toHaveBeenCalledTimes(1)
    })

    it("changes nothing where its connection comes back soon", async () => {
      const { session, reached, connect } = page({ cookie: true, awayMs: 60 })
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
      await session.connect(new AbortController().signal)
      const started = session.session.getSnapshot()
      reached.move({ state: "reconnecting" } as WireStatus)
      reached.move({ state: "reconnecting" } as WireStatus)
      reached.move({ state: "connected", epoch: "2" } as WireStatus)
      await new Promise((resolve) => setTimeout(resolve, 120))
      expect(session.state.getSnapshot()).toBe("signed-in")
      expect(session.session.getSnapshot()).toBe(started)
      expect(reached.runner.close).not.toHaveBeenCalled()
      expect(connect).toHaveBeenCalledTimes(1)
    })

    it("runs on as the new device where another tab signed this browser in again", async () => {
      const { session, reached, connect } = page({ cookie: true })
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
      await session.connect(new AbortController().signal)
      const started = session.session.getSnapshot()
      // The old device is signed out, and the cookie the tabs share is the new one's.
      reached.end(revoked())
      await vi.waitFor(() => expect(session.session.getSnapshot()).toBe(started + 1))
      expect(session.state.getSnapshot()).toBe("signed-in")
      expect(connect).toHaveBeenCalledTimes(2)
    })

    it("signs out at its runner, and tells the other tabs", async () => {
      const { session, signOut, reached, tabs: other } = page({ cookie: true })
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
      await session.connect(new AbortController().signal)
      await session.signOut()
      expect(signOut).toHaveBeenCalled()
      expect(reached.runner.close).toHaveBeenCalled()
      expect(session.state.getSnapshot()).toBe("needs-sign-in")
      expect(other.told).toEqual(["signed-out"])
    })

    it("says it couldn't sign out where its runner didn't answer, and runs on", async () => {
      const { session, signOut, reached, tabs: other, setCookie } = page({ cookie: true })
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
      await session.connect(new AbortController().signal)
      signOut.mockRejectedValueOnce(new WireError("DISCONNECTED", "Gone."))
      await expect(session.signOut()).rejects.toBeInstanceOf(WireError)
      expect(session.state.getSnapshot()).toBe("signed-in")
      expect(reached.runner.close).not.toHaveBeenCalled()
      expect(other.told).toEqual([])
      // It still hears of being signed out from elsewhere.
      setCookie("revoked")
      reached.end(revoked())
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-out-here"))
    })
  })

  it("says it was signed out where its cookie's device was revoked at the start", async () => {
    const { session } = page({ cookie: true, first: revoked() })
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-out-here"))
  })

  context("where its runner can't be reached", () => {
    it("tries again when asked, and hands the app the runner it reached", async () => {
      const { session, connect, reached } = page({
        cookie: true,
        retryMs: () => 60_000,
        first: new WireError("DISCONNECTED", "Gone."),
      })
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("unreachable"))
      session.retry()
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
      expect(await session.connect(new AbortController().signal)).toBe(reached.runner)
      expect(connect).toHaveBeenCalledTimes(2)
    })
  })

  context("with another tab", () => {
    it("signs in by the cookie that tab signed in for", async () => {
      const { session, setCookie, tabs: other } = page()
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("needs-sign-in"))
      setCookie(true)
      other.hear("signed-in")
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
    })

    it("needs a sign-in once that tab signed out", async () => {
      const { session, setCookie, reached, tabs: other } = page({ cookie: true })
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
      await session.connect(new AbortController().signal)
      setCookie(false)
      other.hear("signed-out")
      expect(session.state.getSnapshot()).toBe("needs-sign-in")
      expect(reached.runner.close).toHaveBeenCalled()
    })
  })
})

describe("the page over the tunnel", () => {
  const outdated = () =>
    new WireError("CLOSED", "This relay needs an update.", {
      cause: new RelayOutdated("The relay's client speaks API 2."),
    })
  const over = () => ({ pair: vi.fn<() => void>(), reload: vi.fn<() => void>() })

  it("reaches its runner by the transport it's given, and offers to pair at the loader", async () => {
    const transport: Transport = { connect: async () => ({}) as never }
    const tunnel = over()
    const { session, connect } = page({ cookie: true, transport: () => transport, tunnel })
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
    expect(connect.mock.calls[0]![0]).toBe(transport)
    session.tunnel?.pair()
    expect(tunnel.pair).toHaveBeenCalledOnce()
  })

  it("offers no pairing where it isn't over the tunnel", () => {
    expect(page().session.tunnel).toBeUndefined()
  })

  it("says the relay needs an update where its client can't be used, and tries no more", async () => {
    const tunnel = over()
    const { session, connect } = page({ cookie: true, first: outdated(), tunnel })
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("relay-outdated"))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(connect).toHaveBeenCalledOnce()
    // Only an update of the relay mends it: Retry loads the page again, for the client it serves.
    session.retry()
    expect(tunnel.reload).toHaveBeenCalledOnce()
    expect(connect).toHaveBeenCalledOnce()
  })

  it("says the relay needs an update where a code can't be traded through it", async () => {
    const { session, signIn } = page({ tunnel: over() })
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("needs-sign-in"))
    signIn.mockRejectedValueOnce(new RelayOutdated("The relay's client couldn't be loaded."))
    session.signIn("K7QM-2D9X-PR4T-HV8N")
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("relay-outdated"))
  })

  it("stays on the outdated relay when another tab signs out", async () => {
    const { session, tabs: other } = page({ cookie: true, first: outdated(), tunnel: over() })
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("relay-outdated"))
    other.hear("signed-out")
    expect(session.state.getSnapshot()).toBe("relay-outdated")
  })

  // A channel handshake that didn't check out, as `tunnelSocket` and `tunnelSignIn` report it.
  const failedCheck = () =>
    new WireError("DISCONNECTED", "Novadeck couldn't check the connection to the computer.", {
      cause: new ConnectionUnchecked("handshake"),
    })

  it("says a connection didn't check out, keeps trying, and forgets that once it's reached", async () => {
    const { session, connect } = page({ cookie: true, first: failedCheck(), tunnel: over() })
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
    expect(connect).toHaveBeenCalledTimes(2)
    expect(session.tunnel?.unchecked.getSnapshot()).toBe(false)
  })

  it("shows a failed check while it tries again, never asking to pair for it", async () => {
    const { session, connect } = page({
      cookie: true,
      first: failedCheck(),
      tunnel: over(),
      retryMs: () => 60_000,
    })
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("unreachable"))
    expect(session.tunnel?.unchecked.getSnapshot()).toBe(true)
    expect(connect).toHaveBeenCalledOnce()
    session.retry()
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
    expect(session.tunnel?.unchecked.getSnapshot()).toBe(false)
  })

  it("doesn't trade again a code whose connection didn't check out: it runs out meanwhile", async () => {
    const { session, signIn } = page({ tunnel: over(), retryMs: () => 60_000 })
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("needs-sign-in"))
    signIn.mockRejectedValueOnce(failedCheck())
    session.signIn("K7QM-2D9X-PR4T-HV8N")
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("unreachable"))
    expect(session.tunnel?.unchecked.getSnapshot()).toBe(true)
    session.retry()
    // Reached, the computer asks for a sign-in: a fresh code, not the old one again.
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("needs-sign-in"))
    expect(signIn).toHaveBeenCalledOnce()
  })

  it("says the computer needs an update where its Novadeck is too old, and tries no more", async () => {
    const tunnel = over()
    const old = new WireError("CLOSED", "Novadeck on the computer needs an update.", {
      cause: new ComputerOutdated("update-host"),
    })
    const { session, connect } = page({ cookie: true, first: old, tunnel })
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("computer-outdated"))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(connect).toHaveBeenCalledOnce()
    session.retry()
    expect(tunnel.reload).toHaveBeenCalledOnce()
  })

  it("signs the phone out, and says so where its computer couldn't be told, until it pairs again", async () => {
    const told = vi.fn<() => Promise<{ told: boolean }>>(async () => ({ told: false }))
    const { session } = page({ cookie: true, signOut: told, tunnel: over() })
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
    await session.signOut()
    expect(session.state.getSnapshot()).toBe("needs-sign-in")
    expect(session.tunnel?.unheard.getSnapshot()).toBe(true)
    // Paired again with a fresh code: nothing left unheard.
    session.signIn("K7QM-2D9X-PR4T-HV8N")
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
    expect(session.tunnel?.unheard.getSnapshot()).toBe(false)
    told.mockResolvedValueOnce({ told: true })
    await session.signOut()
    expect(session.tunnel?.unheard.getSnapshot()).toBe(false)
  })

  it("signs out from Can't reach, and stops reaching its computer meanwhile", async () => {
    let answer: (told: { told: boolean }) => void = () => {}
    const signOut = vi.fn<() => Promise<{ told: boolean }>>(
      () => new Promise((resolve) => (answer = resolve)),
    )
    const { session, connect } = page({
      cookie: true,
      first: new WireError("DISCONNECTED", "Gone."),
      // Not again before the sign-out: what reaches the computer meanwhile is the sign-out's.
      retryMs: () => 10_000,
      signOut,
      tunnel: over(),
    })
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("unreachable"))
    const tries = connect.mock.calls.length
    const out = session.signOut()
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(connect).toHaveBeenCalledTimes(tries)
    answer({ told: false })
    await out
    expect(session.state.getSnapshot()).toBe("needs-sign-in")
    expect(session.tunnel?.unheard.getSnapshot()).toBe(true)
  })

  it("goes on reaching its computer where Can't reach's sign-out failed", async () => {
    const failed = new Error("Storage is blocked.")
    let wait = 10_000
    const { session } = page({
      cookie: true,
      first: new WireError("DISCONNECTED", "Gone."),
      retryMs: () => wait,
      signOut: async () => Promise.reject(failed),
      tunnel: over(),
    })
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("unreachable"))
    wait = 10
    await expect(session.signOut()).rejects.toBe(failed)
    expect(session.state.getSnapshot()).toBe("unreachable")
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
  })

  it("stays signed in where the phone couldn't sign out", async () => {
    const failed = new Error("Storage is blocked.")
    const { session } = page({
      cookie: true,
      signOut: async () => Promise.reject(failed),
      tunnel: over(),
    })
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
    await expect(session.signOut()).rejects.toBe(failed)
    expect(session.state.getSnapshot()).toBe("signed-in")
    expect(session.tunnel?.unheard.getSnapshot()).toBe(false)
  })

  it("forgets an unheard sign-out once another tab pairs the phone again", async () => {
    const { session, tabs: other } = page({
      cookie: true,
      signOut: async () => ({ told: false }),
      tunnel: over(),
    })
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
    await session.signOut()
    expect(session.tunnel?.unheard.getSnapshot()).toBe(true)
    other.hear("signed-in")
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
    expect(session.tunnel?.unheard.getSnapshot()).toBe(false)
  })
})

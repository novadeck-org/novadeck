import type { Runner } from "@novadeck/runner-client"
import { WireError } from "@novadeck/wire"
import type { Transport, WireStatus } from "@novadeck/wire/client"
import { vi } from "vitest"

import { context, describe, expect, it } from "../test"
import { CodeRefused } from "./http"
import { pageSession, type PageOptions } from "./page"
import type { PageTabs, TabNews } from "./tabs"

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
    return: () => Promise.resolve({ value: undefined, done: true }),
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
  let cookie = options.cookie ?? false
  let first = options.first
  const connect = vi.fn<(transport: Transport) => Promise<Runner>>(async () => {
    const failing = first
    first = undefined
    if (failing) throw failing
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
    setCookie: (held: boolean) => {
      cookie = held
    },
  }
}

describe("the page", () => {
  it("signs in by its cookie as it opens, and hands the app the runner it reached", async () => {
    const { session, connect, reached } = page({ cookie: true })
    expect(session.state.getSnapshot()).toBe("signing-in")
    await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
    expect(session.session.getSnapshot()).toBe(1)
    expect(connect.mock.calls[0]![0].token).toBeUndefined()
    expect(await session.connect(new AbortController().signal)).toBe(reached.runner)
    expect(connect).toHaveBeenCalledTimes(1)
    expect(session.current()).toBe(reached.runner)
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
      const { session, reached } = page({ cookie: true })
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-in"))
      await session.connect(new AbortController().signal)
      reached.end(revoked())
      await vi.waitFor(() => expect(session.state.getSnapshot()).toBe("signed-out-here"))
      session.signInAgain()
      expect(session.state.getSnapshot()).toBe("needs-sign-in")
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

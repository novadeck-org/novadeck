import { refusalOf, WireError, type Channel } from "@novadeck/wire"
import { vi } from "vitest"

import { describe, expect, it } from "../test"
import { CodeRefused, SignInClosed } from "./http"
import {
  RelayOutdated,
  guestUnpaired,
  openTunnelGuest,
  outdated,
  relayOutdated,
  tunnelGuest,
  slotOfHost,
  tunnelSignIn,
  tunnelSignOut,
  tunnelSocket,
  type TunnelGuest,
} from "./tunnel"

const slot = "cc5gqlek2e2rhfy6rnliqgvlrp"
const channel = { open: true } as unknown as Channel

// A guest shaped as client/API.md's `Guest` (the part the app uses): CI can't load the private
// channel library, so its errors are `LinkError`-shaped, an `Error` with a `kind`.
const linkError = (kind: string) => Object.assign(new Error(kind), { kind })

// What `prepare` readies: an opaque socket, here one that notes whether it was let go of.
const preparedOf = (name = "prepared") => {
  const socket = { name, aborted: 0, abort: () => (socket.aborted += 1) }
  return socket
}

const guestOf = (overrides: Partial<TunnelGuest> = {}): TunnelGuest => ({
  prepare: async () => preparedOf(),
  connect: async () => ({ channel, token: "k1.proof", deviceId: "d".repeat(22) }),
  signIn: async () => ({ ok: true, device: { id: "d".repeat(22) } }),
  signOut: async () => ({ told: true }),
  device: async () => null,
  ...overrides,
})

describe("the page over the tunnel", () => {
  it("names its slot by its hostname's first label", () => {
    expect(slotOfHost(`${slot}.novadeck.link`)).toBe(slot)
    expect(slotOfHost(`${slot}.localhost`)).toBe(slot)
    expect(slotOfHost("relay.example.workers.dev")).toBeUndefined()
  })

  it("loads the relay's client, and says the relay needs an update when it can't", async () => {
    const page = { location: new URL(`https://${slot}.novadeck.link/app/`) } as unknown as Window
    const opened: string[] = []
    const guest = await openTunnelGuest(page, async () => ({
      apiVersion: 1,
      openGuest: async ({ slot: named }: { slot: string }) => {
        opened.push(named)
        return guestOf()
      },
    }))
    expect(opened).toEqual([slot])
    expect(guest).toBeDefined()
    await expect(openTunnelGuest(page, () => Promise.reject(new Error("404")))).rejects.toThrow(
      RelayOutdated,
    )
    await expect(
      openTunnelGuest(page, async () => ({ apiVersion: 2, openGuest: async () => guestOf() })),
    ).rejects.toThrow(RelayOutdated)
  })

  it("asks a single-origin relay which slot it's bound to", async () => {
    const page = {
      location: new URL("https://relay.example.workers.dev/app/"),
    } as unknown as Window
    const opened: string[] = []
    await openTunnelGuest(
      page,
      async () => ({
        apiVersion: 1,
        openGuest: async ({ slot: named }: { slot: string }) => {
          opened.push(named)
          return guestOf()
        },
      }),
      async () => Response.json({ slot }),
    )
    expect(opened).toEqual([slot])
  })

  it("connects each time after the computer is there, with the key's proof as the token", async () => {
    const seen: unknown[] = []
    const transport = tunnelSocket(() =>
      Promise.resolve(
        guestOf({
          connect: async ({ prepared } = {}) => {
            seen.push(prepared)
            return { channel, token: `k1.${seen.length}`, deviceId: "d".repeat(22) }
          },
        }),
      ),
    )
    const signal = new AbortController().signal
    await transport.prepare!(signal)
    expect(transport.token).toBeUndefined()
    expect(await transport.connect(signal)).toBe(channel)
    expect(transport.token).toBe("k1.1")
    await transport.prepare!(signal)
    await transport.connect(signal)
    expect(transport.token).toBe("k1.2")
    expect(seen.map((each) => (each as { name: string }).name)).toEqual(["prepared", "prepared"])
  })

  it("is refused as unauthorized when the phone isn't paired, so the page asks to pair", async () => {
    const transport = tunnelSocket(() =>
      Promise.resolve(
        guestOf({
          connect: () => Promise.reject(linkError("unpaired")),
        }),
      ),
    )
    const error = await transport.connect(new AbortController().signal).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(WireError)
    expect((error as WireError).code).toBe("UNAUTHORIZED")
  })

  it("signs in with a fresh code as the HTTP page does, its refusals the same", async () => {
    const answer = (value: Awaited<ReturnType<TunnelGuest["signIn"]>>) =>
      tunnelSignIn(() => Promise.resolve(guestOf({ signIn: async () => value })))("CODE", "Pixel")
    await expect(answer({ ok: true, device: { id: "x".repeat(22) } })).resolves.toBe("x".repeat(22))
    await expect(answer({ ok: false, reason: "code" })).rejects.toThrow(CodeRefused)
    await expect(answer({ ok: false, reason: "known-key" })).rejects.toThrow(CodeRefused)
    await expect(answer({ ok: false, reason: "refused", words: "Full." })).rejects.toThrow(
      SignInClosed,
    )
  })

  it("tells the wire a guest that never opened as it tells a failed connection", async () => {
    const failed = async (error: unknown) => {
      const transport = tunnelSocket(() => Promise.reject(error))
      return transport.prepare!(new AbortController().signal).catch((e: unknown) => e)
    }
    const unpaired = (await failed(linkError("unpaired"))) as WireError
    expect(unpaired.code).toBe("UNAUTHORIZED")
    const old = (await failed(new RelayOutdated("API 2"))) as WireError
    // No connection ever will be: the wire stops trying, and the page says why.
    expect(old.code).toBe("CLOSED")
    expect(relayOutdated(old)).toBe(true)
    const storage = (await failed(linkError("storage"))) as WireError
    expect(storage.code).toBe("DISCONNECTED")
    expect(relayOutdated(storage)).toBe(false)
  })

  it("is refused as unauthorized where the link is for another computer than the one pinned", async () => {
    const transport = tunnelSocket(() =>
      Promise.resolve(guestOf({ connect: () => Promise.reject(linkError("pin-mismatch")) })),
    )
    const error = await transport.connect(new AbortController().signal).catch((e: unknown) => e)
    expect((error as WireError).code).toBe("UNAUTHORIZED")
  })

  it("names a guest that opened with no computer pinned here", () => {
    expect(guestUnpaired(linkError("unpaired"))).toBe(true)
    expect(guestUnpaired(linkError("storage"))).toBe(false)
    expect(guestUnpaired(new RelayOutdated("404"))).toBe(false)
  })

  it("says the relay needs an update where a code can't be traded through its client", async () => {
    const signIn = tunnelSignIn(() =>
      Promise.resolve(guestOf({ signIn: () => Promise.reject(new RelayOutdated("API 2")) })),
    )
    await expect(signIn("CODE", "Pixel")).rejects.toThrow(RelayOutdated)
  })

  it("opens its guest again after a failure that may pass, but not for an outdated relay", async () => {
    const outcomes: (() => Promise<TunnelGuest>)[] = [
      () => Promise.reject(linkError("storage")),
      () => Promise.resolve(guestOf()),
    ]
    let opened = 0
    const guest = tunnelGuest(() => outcomes[opened++]!())
    await expect(guest()).rejects.toMatchObject({ kind: "storage" })
    await expect(guest()).resolves.toBeDefined()
    await guest()
    expect(opened).toBe(2)

    let tries = 0
    const stale = tunnelGuest(() => (tries++, Promise.reject(new RelayOutdated("API 2"))))
    await expect(stale()).rejects.toThrow(RelayOutdated)
    await expect(stale()).rejects.toThrow(RelayOutdated)
    expect(tries).toBe(1)
  })

  it("sends a phone with no computer pinned to pair, once", async () => {
    const unpaired: string[] = []
    const guest = tunnelGuest(
      () => Promise.reject(linkError("unpaired")),
      () => unpaired.push("pair"),
    )
    await guest().catch(() => {})
    await guest().catch(() => {})
    expect(unpaired).toEqual(["pair"])
  })

  it("says the relay needs an update only where it answers but serves no client", async () => {
    const page = { location: new URL(`https://${slot}.novadeck.link/app/`) } as unknown as Window
    const missing = () =>
      Promise.reject(new TypeError("Failed to fetch dynamically imported module"))
    await expect(
      openTunnelGuest(page, missing, async () => Response.json({ loader: "x" })),
    ).rejects.toThrow(RelayOutdated)
    // Offline, or the relay away: that passes, and isn't the relay's age.
    const offline = await openTunnelGuest(page, missing, () =>
      Promise.reject(new TypeError("offline")),
    ).catch((error: unknown) => error)
    expect(relayOutdated(offline)).toBe(false)
  })

  it("doesn't call a single-origin relay with no computer bound outdated", async () => {
    const page = {
      location: new URL("https://relay.example.workers.dev/app/"),
    } as unknown as Window
    const error = await openTunnelGuest(
      page,
      async () => ({ apiVersion: 1, openGuest: async () => guestOf() }),
      async () => Response.json({ slot: null }),
    ).catch((e: unknown) => e)
    expect(relayOutdated(error)).toBe(false)
  })

  it("reads how a connection ended: revoked is signed out, a page too old is an outdated relay", async () => {
    const ended = (advice: string, reason: string) =>
      Object.assign(linkError("ended"), { ending: { code: 4002, reason, advice } })
    const failed = (error: unknown) =>
      tunnelSocket(() => Promise.resolve(guestOf({ connect: () => Promise.reject(error) })))
        .connect(new AbortController().signal)
        .then(
          (): WireError => expect.unreachable("connected"),
          (e: unknown) => e as WireError,
        )
    const revoked = await failed(ended("unpaired", "revoked"))
    expect(revoked.code).toBe("UNAUTHORIZED")
    expect(refusalOf(revoked)).toBe("revoked")
    const unknown = await failed(ended("unpaired", "unknown-device"))
    expect(refusalOf(unknown)).toBeUndefined()
    const old = await failed(ended("update-page", "update-page"))
    expect(old.code).toBe("CLOSED")
    expect(relayOutdated(old)).toBe(true)
    expect((await failed(ended("offline", ""))).code).toBe("DISCONNECTED")
  })

  it("lets go of a socket it readied for a connection that never came", async () => {
    const readied: ReturnType<typeof preparedOf>[] = []
    const transport = tunnelSocket(() =>
      Promise.resolve(
        guestOf({
          prepare: async () => {
            const each = preparedOf(`p${readied.length + 1}`)
            readied.push(each)
            return each
          },
        }),
      ),
    )
    const closing = new AbortController()
    await transport.prepare!(closing.signal)
    await transport.prepare!(closing.signal)
    expect(readied.map((each) => each.aborted)).toEqual([1, 0])
    // The connection closes before it connects: the second goes too, once.
    closing.abort()
    expect(readied.map((each) => each.aborted)).toEqual([1, 1])
  })

  it("leaves a socket the connection took to it", async () => {
    const readied = preparedOf()
    const transport = tunnelSocket(() => Promise.resolve(guestOf({ prepare: async () => readied })))
    const closing = new AbortController()
    await transport.prepare!(closing.signal)
    await transport.connect(closing.signal)
    closing.abort()
    expect(readied.aborted).toBe(0)
  })

  it("heeds how its last connection ended before the next", async () => {
    let end: (ending: { reason: string; advice: string; retryAfterMs?: number }) => void = () => {}
    const transport = tunnelSocket(() =>
      Promise.resolve(
        guestOf({
          connect: async () => ({
            channel,
            token: "k1.proof",
            deviceId: "d".repeat(22),
            ended: new Promise((resolve) => (end = resolve)),
          }),
        }),
      ),
    )
    const signal = new AbortController().signal
    const connected = async () => {
      await transport.prepare!(signal)
      await transport.connect(signal)
    }
    // Signed out on the computer (4002): no retry, and the page says so.
    await connected()
    end({ reason: "revoked", advice: "unpaired" })
    await Promise.resolve()
    const revoked = (await transport.prepare!(signal).catch((e: unknown) => e)) as WireError
    expect(revoked.code).toBe("UNAUTHORIZED")
    expect(refusalOf(revoked)).toBe("revoked")
    // Every connection this phone may hold in use (4001, another tab's): a minute's wait first.
    vi.useFakeTimers()
    try {
      await connected()
      end({ reason: "device-limit", advice: "too-many-tabs" })
      await Promise.resolve()
      let ready = false
      const next = transport.prepare!(signal).then(() => (ready = true))
      await vi.advanceTimersByTimeAsync(59_000)
      expect(ready).toBe(false)
      await vi.advanceTimersByTimeAsync(1_000)
      await next
      expect(ready).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it("never asks to pair again for a handshake that didn't check out: it's a fault to retry", async () => {
    const transport = tunnelSocket(() =>
      Promise.resolve(guestOf({ connect: () => Promise.reject(linkError("handshake")) })),
    )
    const error = await transport.connect(new AbortController().signal).catch((e: unknown) => e)
    expect((error as WireError).code).toBe("DISCONNECTED")
    expect((error as WireError).message).toBe(
      "Novadeck couldn't check the connection to the computer.",
    )
    // Nor does a sign-in with a fresh code call the code refused for it.
    const signIn = tunnelSignIn(() =>
      Promise.resolve(guestOf({ signIn: () => Promise.reject(linkError("handshake")) })),
    )
    const refused = await signIn("K7QM-2D9X-PR4T-HV8N", "Pixel").catch((e: unknown) => e)
    expect(refused).not.toBeInstanceOf(CodeRefused)
    expect((refused as WireError).code).toBe("DISCONNECTED")
  })

  it("asks for a new QR code where the computer no longer takes this phone's pin", async () => {
    const ended = Object.assign(linkError("ended"), {
      ending: { code: 4002, reason: "unknown-host", advice: "unpaired" },
    })
    const signIn = tunnelSignIn(() =>
      Promise.resolve(guestOf({ signIn: () => Promise.reject(ended) })),
    )
    await expect(signIn("K7QM-2D9X-PR4T-HV8N", "Pixel")).rejects.toThrow(CodeRefused)
  })

  it("says the computer needs an update where it calls its own Novadeck too old, and retries no more", async () => {
    let end: (ending: { reason: string; advice: string }) => void = () => {}
    const transport = tunnelSocket(() =>
      Promise.resolve(
        guestOf({
          connect: async () => ({
            channel,
            token: "k1.proof",
            deviceId: "d".repeat(22),
            ended: new Promise((resolve) => (end = resolve)),
          }),
        }),
      ),
    )
    const signal = new AbortController().signal
    await transport.prepare!(signal)
    await transport.connect(signal)
    end({ reason: "update-host", advice: "update-host" })
    await Promise.resolve()
    const error = (await transport.prepare!(signal).catch((e: unknown) => e)) as WireError
    expect(error.code).toBe("CLOSED")
    expect(outdated(error)).toBe("computer")
    expect(relayOutdated(error)).toBe(false)
  })

  it("comes back after a relay's blip a moment later, spread out, not at once", async () => {
    let end: (ending: { reason: string; advice: string }) => void = () => {}
    const transport = tunnelSocket(() =>
      Promise.resolve(
        guestOf({
          connect: async () => ({
            channel,
            token: "k1.proof",
            deviceId: "d".repeat(22),
            ended: new Promise((resolve) => (end = resolve)),
          }),
        }),
      ),
    )
    const signal = new AbortController().signal
    await transport.prepare!(signal)
    await transport.connect(signal)
    end({ reason: "", advice: "reconnect" })
    await Promise.resolve()
    vi.useFakeTimers()
    try {
      let ready = false
      const next = transport.prepare!(signal).then(() => (ready = true))
      await vi.advanceTimersByTimeAsync(499)
      expect(ready).toBe(false)
      await vi.advanceTimersByTimeAsync(2_501)
      await next
      expect(ready).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it("listens to a long-lived signal no longer than its socket waits there", async () => {
    const transport = tunnelSocket(() => Promise.resolve(guestOf()))
    const signal = new AbortController().signal
    let listening = 0
    const add = signal.addEventListener.bind(signal)
    const remove = signal.removeEventListener.bind(signal)
    signal.addEventListener = ((...args: Parameters<typeof add>) => {
      listening += 1
      add(...args)
    }) as typeof add
    signal.removeEventListener = ((...args: Parameters<typeof remove>) => {
      listening -= 1
      remove(...args)
    }) as typeof remove
    // Three connections, one after another.
    await transport.prepare!(signal)
    await transport.connect(signal)
    await transport.prepare!(signal)
    await transport.connect(signal)
    await transport.prepare!(signal)
    await transport.connect(signal)
    await transport.prepare!(signal)
    await transport.prepare!(signal)
    expect(listening).toBe(1)
  })

  it("signs out through the guest, saying whether the computer heard it", async () => {
    const signOut = tunnelSignOut(() =>
      Promise.resolve(guestOf({ signOut: async () => ({ told: false }) })),
    )
    expect(await signOut()).toEqual({ told: false })
  })

  it("waits for the computer only so long: the sign-out's signal times out", async () => {
    let given: AbortSignal | undefined
    const signOut = tunnelSignOut(
      () =>
        Promise.resolve(
          guestOf({
            // As the library does: an abort while the relay holds it is not told, key gone.
            signOut: (options) =>
              new Promise((resolve) => {
                given = options?.signal
                options?.signal?.addEventListener("abort", () => resolve({ told: false }))
              }),
          }),
        ),
      20,
    )
    expect(await signOut()).toEqual({ told: false })
    expect(given?.aborted).toBe(true)
  })

  it("takes a rejection after the key went as signed out, not told", async () => {
    const signOut = tunnelSignOut(() =>
      Promise.resolve(
        guestOf({
          signOut: async () => Promise.reject(linkError("storage")),
          device: async () => null,
        }),
      ),
    )
    expect(await signOut()).toEqual({ told: false })
  })

  it("takes a rejection with only a pending device left as signed out too", async () => {
    const signOut = tunnelSignOut(() =>
      Promise.resolve(
        guestOf({
          signOut: async () => Promise.reject(linkError("storage")),
          device: async () => ({ id: "p".repeat(22), state: "pending" }),
        }),
      ),
    )
    expect(await signOut()).toEqual({ told: false })
  })

  it("rejects when the key is still here, so the person can try again", async () => {
    const failed = linkError("storage")
    for (const device of [
      async () => ({ id: "d".repeat(22), state: "active" as const }),
      async () => Promise.reject(linkError("storage")),
    ]) {
      const signOut = tunnelSignOut(() =>
        Promise.resolve(guestOf({ signOut: async () => Promise.reject(failed), device })),
      )
      // oxlint-disable-next-line no-await-in-loop -- two cases, one after the other
      await expect(signOut()).rejects.toBe(failed)
    }
  })
})

import { refusalOf, WireError, type Channel } from "@novadeck/wire"

import { describe, expect, it } from "../test"
import { CodeRefused, SignInClosed } from "./http"
import {
  RelayOutdated,
  guestUnpaired,
  openTunnelGuest,
  relayOutdated,
  tunnelGuest,
  slotOfHost,
  tunnelSignIn,
  tunnelSocket,
  type TunnelGuest,
} from "./tunnel"

const slot = "cc5gqlek2e2rhfy6rnliqgvlrp"
const channel = { open: true } as unknown as Channel

// A guest shaped as client/API.md's `Guest` (the part the app uses): CI can't load the private
// channel library, so its errors are `LinkError`-shaped, an `Error` with a `kind`.
const linkError = (kind: string) => Object.assign(new Error(kind), { kind })

const guestOf = (overrides: Partial<TunnelGuest> = {}): TunnelGuest => ({
  prepare: async () => "prepared",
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
    expect(seen).toEqual(["prepared", "prepared"])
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
    const outdated = (await failed(new RelayOutdated("API 2"))) as WireError
    // No connection ever will be: the wire stops trying, and the page says why.
    expect(outdated.code).toBe("CLOSED")
    expect(relayOutdated(outdated)).toBe(true)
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
    const outdated = tunnelGuest(() => (tries++, Promise.reject(new RelayOutdated("API 2"))))
    await expect(outdated()).rejects.toThrow(RelayOutdated)
    await expect(outdated()).rejects.toThrow(RelayOutdated)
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
})

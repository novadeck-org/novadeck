import { portChannel, wireContract, refusalOf, WireError, type Channel } from "@novadeck/wire"
import { connect } from "@novadeck/wire/client"
import { memoryPorts } from "@novadeck/wire/testing"
import { implement, ORPCError } from "@orpc/server"
import { RPCHandler } from "@orpc/server/message-port"
import { vi } from "vitest"

import { describe, expect, it } from "../test"
import {
  RelayOutdated,
  guestUnpaired,
  openTunnelGuest,
  outdated,
  relayOutdated,
  tunnelGuest,
  slotOfHost,
  moved,
  hostRefused,
  tunnelClient,
  type TunnelConnection,
  type ClientModule,
  tunnelSignOut,
  tunnelSocket,
  type TunnelGuest,
} from "./tunnel"

const slot = "cc5gqlek2e2rhfy6rnliqgvlrp"
const newChannel = (): Channel => ({
  open: true,
  send: () => {},
  listen: () => {},
  closed: new Promise(() => {}),
  close: vi.fn<() => void>(),
})
const defaultChannel = newChannel()
const hostId = "A".repeat(43)
const deviceId = "d".repeat(22)
const runnerId = "00000000-0000-4000-8000-000000000001"
const connectionOf = (overrides: Partial<TunnelConnection> = {}): TunnelConnection => ({
  channel: defaultChannel,
  token: "k1.proof",
  deviceId,
  version: 2,
  hostId,
  relay: "r2",
  ended: new Promise(() => {}),
  acceptWire: async () => {},
  ...overrides,
})
const clientOf = (overrides: Partial<ClientModule> = {}): ClientModule => ({
  apiVersion: 2,
  channelVersions: [2],
  openGuest: async () => guestOf(),
  stored: async () => ({}),
  deleteStorage: async () => {},
  requestPair: () => false,
  requestUnpair: () => false,
  ...overrides,
})

// A guest shaped as client/API.md's Guest. Keep LinkError's kind on the original cause.
const linkError = (kind: string) => Object.assign(new Error(kind), { kind })

// What `prepare` readies: an opaque socket, here one that notes whether it was let go of.
const preparedOf = (name = "prepared") => {
  const socket = {
    name,
    hostId,
    relay: "r2" as const,
    aborted: 0,
    abort: () => (socket.aborted += 1),
  }
  return socket
}

const guestOf = (overrides: Partial<TunnelGuest> = {}): TunnelGuest => ({
  prepare: async () => preparedOf(),
  connect: async () => connectionOf(),
  pendingAttempt: async () => null,
  settle: async () => ({ outcome: "paired" }),
  hosts: async () => [],
  onHostsChanged: () => () => {},
  bootstrap: async () => ({ close: () => {} }),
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
      ...clientOf(),
      openGuest: async ({ slot: named }: { slot: string }) => {
        opened.push(named)
        return guestOf()
      },
    }))
    expect(opened).toEqual([slot])
    expect(guest).toBeDefined()
    await expect(
      openTunnelGuest(
        page,
        () => Promise.reject(new Error("404")),
        async () => Response.json({}),
      ),
    ).rejects.toThrow(RelayOutdated)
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
        ...clientOf(),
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
            return connectionOf({ token: `k1.${seen.length}` })
          },
        }),
      ),
    )
    const signal = new AbortController().signal
    await transport.prepare!(signal)
    expect(transport.token).toBeUndefined()
    expect(await transport.connect(signal)).toBe(defaultChannel)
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

  it("keeps the existing identity when the target is no longer pinned", async () => {
    const transport = tunnelSocket(() =>
      Promise.resolve(guestOf({ connect: () => Promise.reject(linkError("pin-mismatch")) })),
    )
    const error = await transport.connect(new AbortController().signal).catch((e: unknown) => e)
    expect((error as WireError).code).toBe("DISCONNECTED")
  })

  it("names a guest that opened with no computer pinned here", () => {
    expect(guestUnpaired(linkError("unpaired"))).toBe(true)
    expect(guestUnpaired(linkError("storage"))).toBe(false)
    expect(guestUnpaired(new RelayOutdated("404"))).toBe(false)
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
      () => {
        unpaired.push("pair")
      },
    )
    await guest().catch(() => {})
    await guest().catch(() => {})
    expect(unpaired).toEqual(["pair"])
  })

  it("reports failed automatic Pair once across retries", async () => {
    const pair = vi.fn<() => Promise<void>>().mockRejectedValue(new Error("Native unavailable"))
    const guest = tunnelGuest(async () => {
      throw linkError("unpaired")
    }, pair)
    await expect(guest()).rejects.toMatchObject({ kind: "unpaired" })
    await expect(guest()).rejects.toMatchObject({ kind: "unpaired" })
    expect(pair).toHaveBeenCalledOnce()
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
      async () => clientOf(),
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
            ...connectionOf(),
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
  })

  it("says the computer needs an update where it calls its own Novadeck too old, and retries no more", async () => {
    let end: (ending: { reason: string; advice: string }) => void = () => {}
    const transport = tunnelSocket(() =>
      Promise.resolve(
        guestOf({
          connect: async () => ({
            ...connectionOf(),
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
            ...connectionOf(),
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

  it("rejects when the key is still here, so the person can try again", async () => {
    const failed = linkError("storage")
    for (const device of [
      async () => ({ id: "p".repeat(22), state: "pending" as const }),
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

const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

// The real wire client and server codec, with a guest that can delay the
// durable pin write. Only that write may release a successful handshake.
const server = { id: runnerId, name: "Desk" }
const device = { id: deviceId, name: "Phone" }
const handshake = (
  answer: { device?: typeof device; server?: typeof server } | "refused" | "revoked" = {
    device,
    server,
  },
) => {
  const [end, client] = memoryPorts()
  const api = implement(wireContract)
  const router = api.router({
    wire: {
      handshake: api.wire.handshake.handler(({ input }) => {
        if (answer === "revoked")
          throw new ORPCError("UNAUTHORIZED", { data: { reason: "revoked" } })
        if (answer === "refused" || input.token !== "k1.proof") throw new ORPCError("UNAUTHORIZED")
        return { epoch: "e1", protocolVersion: 1, ...answer }
      }),
    },
  })
  new RPCHandler(router).upgrade(end, { context: {} })
  return portChannel(client)
}
const dial = (transport: ReturnType<typeof tunnelSocket>) =>
  connect({ contract: wireContract, revision: 1, oldestServer: 1, transport })
const signal = new AbortController().signal

describe("API 2 wire admission", () => {
  it("waits for the initial durable pins and admits the exact answer once", async () => {
    const channel = handshake()
    const started = deferred<void>()
    const pins = deferred<void>()
    const acceptWire = vi.fn<TunnelConnection["acceptWire"]>(async () => {
      started.resolve()
      await pins.promise
    })
    const link = guestOf({ connect: async () => connectionOf({ channel, acceptWire }) })
    const socket = tunnelSocket(async () => link)
    let published = false
    const connected = dial(socket).then((wire) => {
      published = true
      return wire
    })
    await started.promise
    expect(published).toBe(false)
    expect(acceptWire).toHaveBeenCalledWith({ channel, deviceId, runnerId, name: server.name })
    pins.resolve()
    const wire = await connected
    try {
      expect(wire.session().server).toEqual(server)
      await expect(
        socket.opened!(channel, { epoch: "e1", revision: 1, deviceId, server }),
      ).rejects.toMatchObject({ code: "DISCONNECTED" })
      expect(acceptWire).toHaveBeenCalledTimes(1)
    } finally {
      wire.close()
    }
  })
  it.each(["device", "server", "other device", "runner", "storage"] as const)(
    "closes without publication on missing or incorrect %s",
    async (problem) => {
      const channel = handshake({
        ...(problem !== "device" && {
          device: problem === "other device" ? { ...device, id: "wrong" } : device,
        }),
        ...(problem !== "server" && {
          server: problem === "runner" ? { ...server, id: crypto.randomUUID() } : server,
        }),
      })
      let committed = false
      const acceptWire = vi.fn<TunnelConnection["acceptWire"]>(async (answer) => {
        if (answer.runnerId !== runnerId) throw linkError("protocol")
        if (problem === "storage") throw linkError("storage")
        committed = true
      })
      const socket = tunnelSocket(async () =>
        guestOf({ connect: async () => connectionOf({ channel, acceptWire }) }),
      )
      await expect(dial(socket)).rejects.toMatchObject({ code: "DISCONNECTED" })
      expect(acceptWire).toHaveBeenCalledTimes(
        problem === "runner" || problem === "storage" ? 1 : 0,
      )
      expect(committed).toBe(false)
      expect(channel.open).toBe(false)
    },
  )
  it.each(["revoked", "refused"] as const)(
    "preserves only a confirmed revoked reason after a %s handshake",
    async (reason) => {
      const channel = handshake(reason)
      const bootstrap = vi.fn<TunnelGuest["bootstrap"]>(async () => {
        throw linkError("unpaired")
      })
      const link = guestOf({ connect: async () => connectionOf({ channel }), bootstrap })
      const socket = tunnelSocket(async () => link)
      await expect(dial(socket)).rejects.toMatchObject({ code: "DISCONNECTED" })
      const error = await dial(socket).catch((cause: unknown) => cause)
      expect(bootstrap).toHaveBeenCalledWith(expect.objectContaining({ hostId }))
      expect(error).toMatchObject({ code: "UNAUTHORIZED" })
      expect(refusalOf(error)).toBe(reason === "revoked" ? "revoked" : undefined)
    },
  )
  it.each(["refused", "revoked"] as const)(
    "rechecks a %s credential on that host without accepting or signing out",
    async (reason) => {
      const channel = handshake(reason)
      const acceptWire = vi.fn<TunnelConnection["acceptWire"]>(async () => {})
      const signOut = vi.fn<TunnelGuest["signOut"]>(async () => ({ told: true }))
      const bootstrap = vi.fn<TunnelGuest["bootstrap"]>(async () => {
        throw linkError("host-refused")
      })
      const link = guestOf({
        connect: async () => connectionOf({ channel, acceptWire }),
        bootstrap,
        signOut,
      })
      const socket = tunnelSocket(async () => link)
      await expect(dial(socket)).rejects.toMatchObject({ code: "DISCONNECTED" })
      expect(channel.open).toBe(false)
      expect(acceptWire).not.toHaveBeenCalled()
      const failure = await dial(socket).catch((error: unknown) => error)
      expect(hostRefused(failure)).toBe(true)
      expect(bootstrap).toHaveBeenCalledWith(expect.objectContaining({ hostId }))
      expect(signOut).not.toHaveBeenCalled()
    },
  )
  it("ignores an old channel's ending and never accepts a swapped channel", async () => {
    const ended = deferred<{ reason: string; advice: string }>()
    const first = newChannel()
    const next = newChannel()
    const acceptWire = vi.fn<TunnelConnection["acceptWire"]>(async () => {})
    const second = connectionOf({ channel: next, hostId: "B".repeat(43), acceptWire })
    const queue = [connectionOf({ channel: first, ended: ended.promise, acceptWire }), second]
    const link = guestOf({ connect: async () => queue.shift()! })
    const socket = tunnelSocket(async () => link)
    await socket.connect(signal)
    await socket.connect(signal)
    expect(first.close).toHaveBeenCalledOnce()
    const answer = {
      epoch: "e2",
      revision: 2,
      deviceId,
      server: { id: crypto.randomUUID(), name: "Other" },
    }
    await expect(socket.opened!(first, answer)).rejects.toMatchObject({ code: "DISCONNECTED" })
    await socket.opened!(next, answer)
    expect(acceptWire).toHaveBeenCalledExactlyOnceWith({
      channel: next,
      deviceId,
      runnerId: answer.server.id,
      name: "Other",
    })
    ended.resolve({ reason: "moved", advice: "moved" })
    await ended.promise
    await socket.prepare!(signal)
  })
  it("keeps an explicit target through preparation and rejects substitution", async () => {
    const prepare = vi.fn<TunnelGuest["prepare"]>(async () => preparedOf())
    const channel = newChannel()
    const open = vi.fn<TunnelGuest["connect"]>(async () =>
      connectionOf({ channel, hostId: "B".repeat(43) }),
    )
    const link = guestOf({ prepare, connect: open })
    const socket = tunnelSocket(async () => link, hostId)
    await socket.prepare!(signal)
    await expect(socket.connect(signal)).rejects.toMatchObject({ code: "DISCONNECTED" })
    expect(prepare).toHaveBeenCalledWith({ hostId, signal })
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ hostId, signal }))
    expect(channel.close).toHaveBeenCalledOnce()
  })
  it("won't use a prepared socket after cancellation", async () => {
    const prepared = preparedOf()
    const socket = tunnelSocket(async () => guestOf({ prepare: async () => prepared }))
    await socket.prepare!(signal)
    await expect(socket.connect(AbortSignal.abort())).rejects.toMatchObject({
      code: "DISCONNECTED",
    })
    expect(prepared.aborted).toBe(1)
  })
  it("honors authenticated moved advice without issuing another sign-out", async () => {
    const signOut = vi.fn<TunnelGuest["signOut"]>(async () => ({ told: true }))
    const link = guestOf({
      signOut,
      prepare: async () => {
        throw Object.assign(linkError("ended"), { ending: { advice: "moved", reason: "moved" } })
      },
    })
    const error = await dial(tunnelSocket(async () => link)).catch((cause: unknown) => cause)
    expect(moved(error)).toBe(true)
    expect(error).toMatchObject({ code: "UNAUTHORIZED" })
    expect(signOut).not.toHaveBeenCalled()
  })
})

describe("the relay's API 2 module", () => {
  const page = { location: new URL("https://" + slot + ".novadeck.link/app/") } as unknown as Window
  it.each([
    { apiVersion: 1 },
    { channelVersions: [1, 2] },
    { channelVersions: [1] },
    { channelVersions: [] },
    { stored: null },
    { deleteStorage: null },
    { requestPair: null },
    { requestUnpair: null },
    { openGuest: null },
    { openGuest: async () => ({ ...guestOf(), pendingAttempt: null }) },
    { openGuest: async () => ({ ...guestOf(), onHostsChanged: null }) },
  ])("rejects an incompatible client %o", async (change) => {
    await expect(openTunnelGuest(page, async () => ({ ...clientOf(), ...change }))).rejects.toThrow(
      RelayOutdated,
    )
  })
  it("retries an unreachable client, keeping the loaded actions through a guest failure", async () => {
    const requestUnpair = vi.fn<ClientModule["requestUnpair"]>(() => true)
    const openGuest = vi.fn<ClientModule["openGuest"]>(async () => {
      throw linkError("unpaired")
    })
    const load = vi
      .fn<() => Promise<ClientModule>>(async () => clientOf({ openGuest, requestUnpair }))
      .mockRejectedValueOnce(new Error("offline"))
    const client = tunnelClient(page, load, async () => {
      throw new Error("offline")
    })
    await expect(client.open()).rejects.toThrow("can't be reached")
    await expect(client.open()).rejects.toMatchObject({ kind: "unpaired" })
    expect(client.requestUnpair()).toBe(true)
    expect(requestUnpair).toHaveBeenCalledOnce()
    expect(load).toHaveBeenCalledTimes(2)
  })
  it.each([1, 2])("rejects a channel %i connection with no acceptance hook", async (version) => {
    const channel = newChannel()
    const connection = Object.assign(connectionOf({ version, channel }), { acceptWire: null })
    const failure = await dial(
      tunnelSocket(async () => guestOf({ connect: async () => connection })),
    ).catch((error: unknown) => error)
    expect(channel.close).toHaveBeenCalledOnce()
    expect(outdated(failure)).toBe(version === 1 ? "computer" : "relay")
  })
  it("connects with the active key without waiting for a replacement issuer", async () => {
    const abandon = vi.fn<() => void>()
    const settle = vi.fn<TunnelGuest["settle"]>(async () => ({
      outcome: "error",
      kind: "unresolved",
    }))
    const openWire = vi.fn<TunnelGuest["connect"]>(async () => connectionOf())
    const link = guestOf({
      pendingAttempt: async () => ({ abandon }),
      device: async () => ({ id: deviceId, state: "active" }),
      settle,
      connect: openWire,
    })
    const socket = tunnelSocket(async () => link)
    await socket.prepare!(signal)
    await socket.connect(signal)
    await socket.connect(signal)
    expect(openWire).toHaveBeenCalledTimes(2)
    expect(settle).not.toHaveBeenCalled()
    expect(abandon).not.toHaveBeenCalled()
  })

  it.each([true, false])(
    "rechecks the device after a rejected attempt (active=%s)",
    async (active) => {
      const readDevice = vi
        .fn<TunnelGuest["device"]>()
        .mockResolvedValueOnce({ id: deviceId, state: "pending" })
        .mockResolvedValue(active ? { id: deviceId, state: "active" } : null)
      const link = guestOf({
        device: readDevice,
        pendingAttempt: async () => ({}),
        settle: async () => ({ outcome: "rejected" }),
      })
      const socket = tunnelSocket(async () => link)
      if (active) await expect(socket.prepare!(signal)).resolves.toBeUndefined()
      else await expect(socket.prepare!(signal)).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    },
  )

  it.each([
    ["retry-after", 4200],
    ["too-many-tabs", 60_000],
  ] as const)("observes %s before settling a pending device again", async (advice, wait) => {
    vi.useFakeTimers()
    try {
      const settle = vi
        .fn<TunnelGuest["settle"]>()
        .mockResolvedValueOnce({
          outcome: "pending",
          ending: { advice, reason: "busy", retryAfterMs: 4200 },
        })
        .mockResolvedValueOnce({ outcome: "paired" })
      const link = guestOf({
        settle,
        pendingAttempt: async () => ({}),
        device: async () => ({ id: deviceId, state: "pending" }),
      })
      const socket = tunnelSocket(async () => link)
      await expect(socket.prepare!(signal)).rejects.toMatchObject({ code: "DISCONNECTED" })
      const next = socket.prepare!(signal)
      await vi.advanceTimersByTimeAsync(wait - 1)
      expect(settle).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(1)
      await next
      expect(settle).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
describe("the authenticated target name", () => {
  const desk = { hostId, runnerId, name: "Desk" }
  const other = { hostId: "B".repeat(43), runnerId: crypto.randomUUID(), name: "Other" }
  it.each([true, false])(
    "reopens after a loader reset, retaining the target (notification=%s)",
    async (notified) => {
      let changed!: () => void
      let invalid = false
      const stop = vi.fn<() => void>()
      const first = guestOf({
        onHostsChanged: (listener) => {
          changed = listener
          return stop
        },
        hosts: async () => {
          if (invalid) throw linkError("pin-mismatch")
          return [desk]
        },
        pendingAttempt: async () => {
          throw linkError("pin-mismatch")
        },
      })
      const prepare = vi.fn<TunnelGuest["prepare"]>(async () => preparedOf())
      const open = vi
        .fn<() => Promise<TunnelGuest>>()
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce(guestOf({ prepare }))
      const guest = tunnelGuest(open, undefined, hostId)
      const socket = tunnelSocket(guest, hostId)
      await guest()
      invalid = true
      if (notified) {
        changed()
        await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce())
      } else await expect(socket.prepare!(signal)).rejects.toMatchObject({ code: "DISCONNECTED" })
      await socket.prepare!(signal)
      expect(prepare).toHaveBeenCalledWith({ hostId, signal })
      expect(stop).toHaveBeenCalledOnce()
      expect(guest.targetName.getSnapshot()).toBeUndefined()
      guest.reset()
    },
  )
  it("subscribes before reading and ignores stale reads after invalidation and reset", async () => {
    const reads = Array.from({ length: 4 }, () => deferred<readonly (typeof desk)[]>())
    const stop = vi.fn<() => void>()
    let changed!: () => void
    let at = 0
    const link = guestOf({
      onHostsChanged: (listener) => {
        changed = listener
        return stop
      },
      hosts: () => {
        expect(changed).toBeDefined()
        return reads[at++]!.promise
      },
    })
    const guest = tunnelGuest(async () => link, undefined, hostId)
    await guest()
    changed()
    reads[1]!.resolve([other, desk])
    await reads[1]!.promise
    expect(guest.targetName.getSnapshot()).toBe("Desk")
    reads[0]!.resolve([{ ...desk, name: "Stale" }])
    await reads[0]!.promise
    expect(guest.targetName.getSnapshot()).toBe("Desk")
    changed()
    expect(guest.targetName.getSnapshot()).toBeUndefined()
    reads[2]!.resolve([other])
    await reads[2]!.promise
    expect(guest.targetName.getSnapshot()).toBeUndefined()
    changed()
    guest.reset()
    reads[3]!.resolve([desk])
    await reads[3]!.promise
    expect(guest.targetName.getSnapshot()).toBeUndefined()
    expect(stop).toHaveBeenCalledOnce()
  })
  it.each([
    { hosts: [desk], name: "Desk" },
    { hosts: [desk, other], name: undefined },
    { hosts: [{ ...desk, runnerId: null }], name: undefined },
    { hosts: [{ ...desk, name: "bad\nname" }], name: undefined },
    { hosts: [], name: undefined },
  ])("uses a single identified, named live pin only (%o)", async ({ hosts, name }) => {
    const guest = tunnelGuest(async () => guestOf({ hosts: async () => hosts }))
    await guest()
    expect(guest.targetName.getSnapshot()).toBe(name)
    guest.reset()
  })
})

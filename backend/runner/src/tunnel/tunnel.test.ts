import { EventEmitter } from "node:events"

import { afterEach, beforeEach, vi } from "vitest"

import { describe, expect, it } from "../test.js"
import type { Link, LinkHost, LinkHostOptions } from "./link.js"
import type { TunnelRecord, TunnelRecords } from "./records.js"
import { Tunnel, type TunnelOptions, type TunnelSocket } from "./tunnel.js"

// The tunnel against a scripted relay (architecture/tunnel-design.md, §8 "Host tests"): its
// control sockets, `/version` and `/r1/state` answers, and the library's host role, all fakes.

const relayUrl = "http://localhost:8787"

/** A control socket as `ws` gives one, driven by the test. */
class FakeSocket extends EventEmitter {
  readyState = 0
  readonly sent: string[] = []
  closedWith: [number | undefined, string | undefined] | undefined
  terminated = false
  constructor(
    readonly url: string,
    readonly headers: Record<string, string>,
  ) {
    super()
  }
  send(text: string): void {
    this.sent.push(text)
  }
  close(code?: number, reason?: string): void {
    this.closedWith = [code, reason]
    this.readyState = 3
  }
  terminate(): void {
    this.terminated = true
    this.readyState = 3
  }
  // The relay's sides of it.
  admit(): void {
    this.readyState = 1
    this.emit("open")
  }
  refuse(status: number, reason: string, time?: number): void {
    this.emit(
      "unexpected-response",
      {},
      {
        statusCode: status,
        headers: {
          "novadeck-tunnel-reason": reason,
          ...(time !== undefined && { "novadeck-tunnel-time": String(time) }),
        },
        resume: () => {},
      },
    )
  }
  lose(code: number, reason = ""): void {
    this.readyState = 3
    this.emit("close", code, Buffer.from(reason))
  }
  /** The secret its admission header carried (the fake library writes it in the clear). */
  get secret(): string | undefined {
    return (JSON.parse(this.headers["Novadeck-Tunnel-Admit"]!) as { secret?: string }).secret
  }
}

type RelayAnswer = { configured?: boolean; drained?: boolean; time?: number } | "down"

const scripted = () => {
  let record: TunnelRecord | undefined
  const records = {
    get: () => record,
    keys: (keys: { slotKey: Uint8Array; hostKey: Uint8Array }, at: number) => {
      record = {
        relay: null,
        secret: null,
        enabled: false,
        rebind: null,
        ...record,
        ...keys,
        createdAt: at,
      }
    },
    set: (change: Partial<TunnelRecord>) => {
      record = { ...record!, ...change }
    },
  } as unknown as TunnelRecords
  const sockets: FakeSocket[] = []
  const controls = () => sockets.filter((socket) => socket.url.endsWith("/r1/host"))
  const socket: TunnelSocket = (url, headers) => {
    const made = new FakeSocket(url, headers)
    sockets.push(made)
    return made as never
  }
  // What `/version` and `/r1/state` answer, and what was read.
  const relay = { version: {} as RelayAnswer, state: {} as RelayAnswer, reads: [] as string[] }
  const fetcher = (async (url: string) => {
    relay.reads.push(new URL(url).pathname)
    const answer = new URL(url).pathname === "/version" ? relay.version : relay.state
    if (answer === "down") throw new Error("unreachable")
    return Response.json({ mode: "open", channels: [1], time: Date.now(), ...answer })
  }) as typeof fetch
  const opened: string[] = []
  const hosts: LinkHostOptions[] = []
  // What the library's host did: the devices it closed, and each closeAll.
  const closed = { devices: [] as string[], all: 0 }
  let answer: "dialing" | "busy" = "dialing"
  const host: LinkHost = {
    open: (token) => (opened.push(token), answer),
    count: { wire: 0, bootstrap: 0, pending: 0 },
    closeDevice: (device) => void closed.devices.push(device),
    closeAll: () => void (closed.all += 1),
  }
  const link: Link = {
    channelVersions: [1],
    admissionHeader: (options) =>
      JSON.stringify({
        minute: options.minute,
        ...(options.secret !== undefined && { secret: String(options.secret) }),
      }),
    createHost: (options) => (hosts.push(options), host),
  }
  // The devices: what a sign-in answers, the devices signed out, and the revocation listener.
  const people = {
    signIn: { refused: "code" } as unknown,
    signedOut: [] as string[],
    ended: undefined as ((device: string) => void) | undefined,
  }
  const devices = {
    keyOf: () => undefined,
    admitKey: () => false,
    signInKey: () => people.signIn,
    signOutKey: (device: string) => (people.signedOut.push(device), true),
    onEnded: (listener: (device: string) => void) => {
      people.ended = listener
      return () => (people.ended = undefined)
    },
    list: () => [],
  } as unknown as TunnelOptions["devices"]
  // Whether the tunnel may run now (the Machines switch).
  const machines = { on: true }
  const tunnel = new Tunnel({
    records,
    devices,
    sessions: () => undefined,
    link: async () => link,
    allowed: () => machines.on,
    defaultRelay: relayUrl,
    snapshotBytes: 1024,
    socket,
    fetch: fetcher,
    log: { info: () => {}, warn: () => {}, error: () => {} } as never,
  })
  return {
    tunnel,
    relay,
    sockets,
    controls,
    opened,
    hosts,
    records,
    closed,
    people,
    machines,
    busy: () => void (answer = "busy"),
  }
}

// Lets the tunnel's awaited reads settle.
const settle = async (): Promise<void> => {
  // eslint-disable-next-line no-await-in-loop -- Each turn lets the next await go on.
  for (let i = 0; i < 10; i += 1) await vi.advanceTimersByTimeAsync(0)
}

describe("the tunnel against its relay", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("is admitted, says so, and dials on `open` or answers busy", async () => {
    const { tunnel, controls, opened, hosts } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    expect(controls()).toHaveLength(1)
    const control = controls()[0]!
    expect(control.url).toMatch(/^ws:\/\/[a-z2-7]{26}\.localhost:8787\/r1\/host$/)
    control.admit()
    expect(tunnel.status()).toMatchObject({ connected: true, relayState: "ok", mode: "open" })
    expect(hosts[0]!.dataUrl).toBe(control.url.replace("/r1/host", "/r1/data"))
    control.emit("message", Buffer.from("open abc"), false)
    expect(opened).toEqual(["abc"])
    // Pings every 30 s.
    await vi.advanceTimersByTimeAsync(30_000)
    expect(control.sent).toContain("ping")
    tunnel.close()
  })

  it("follows /r1/state through ok, paused, unconfigured and unknown", async () => {
    const { tunnel, relay, controls } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    expect(tunnel.status().relayState).toBe("ok")
    relay.state = { drained: true }
    await tunnel.checkRelay()
    expect(tunnel.status()).toMatchObject({ relayState: "paused", problem: "The relay is paused." })
    relay.state = { configured: false }
    await tunnel.checkRelay()
    expect(tunnel.status().relayState).toBe("unconfigured")
    relay.state = "down"
    await tunnel.checkRelay()
    expect(tunnel.status().relayState).toBe("unknown")
    relay.state = {}
    await tunnel.checkRelay()
    expect(tunnel.status()).toMatchObject({ relayState: "ok", connected: true })
    expect(tunnel.status().problem).toBeUndefined()
    tunnel.close()
  })

  it("checks the relay every 10 minutes, and every minute while paused", async () => {
    const { tunnel, relay, controls } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    const states = () => relay.reads.filter((path) => path === "/r1/state").length
    await vi.advanceTimersByTimeAsync(9 * 60_000)
    expect(states()).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(states()).toBe(1)
    relay.state = { drained: true }
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(states()).toBe(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(states()).toBe(3)
    tunnel.close()
  })

  it("only checks on a pair closing 4007 while healthy, and pauses on a real drain", async () => {
    const { tunnel, relay, controls, hosts } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    const control = controls()[0]!
    control.admit()
    // The far side closed its pair with 4007: the relay is fine, so nothing changes.
    hosts[0]!.onEvent!({ type: "closed", id: 1, code: 4007, reason: "", by: "guest" })
    await settle()
    expect(relay.reads.filter((path) => path === "/r1/state")).toHaveLength(1)
    expect(tunnel.status()).toMatchObject({ relayState: "ok", connected: true })
    expect(controls()).toHaveLength(1)
    // A real drain: the relay closes the control socket 4007.
    relay.state = { drained: true }
    relay.version = { drained: true }
    control.lose(4007, "drained")
    expect(tunnel.status()).toMatchObject({ relayState: "paused", connected: false })
    tunnel.close()
  })

  it("is admitted again once the relay is undrained", async () => {
    const { tunnel, relay, controls } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    controls()[0]!.lose(4007, "drained")
    relay.state = { drained: true }
    await vi.advanceTimersByTimeAsync(60_000)
    expect(controls()).toHaveLength(1)
    relay.state = {}
    // The next minute's check finds it back, and readmits at once, not after the 5-minute retry.
    await vi.advanceTimersByTimeAsync(60_000)
    await settle()
    expect(controls()).toHaveLength(2)
    controls()[1]!.admit()
    expect(tunnel.status()).toMatchObject({ relayState: "ok", connected: true })
    tunnel.close()
  })

  it("readmits at once on 4003 secret, and on its newest socket superseded", async () => {
    const { tunnel, controls } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    controls()[0]!.lose(4003, "secret")
    await settle()
    expect(controls()).toHaveLength(2)
    controls()[1]!.admit()
    controls()[1]!.lose(1000, "superseded")
    await settle()
    expect(controls()).toHaveLength(3)
    tunnel.close()
  })

  it("waits as the relay's 4006 says, 5 s where it names none", async () => {
    const { tunnel, controls } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    controls()[0]!.lose(4006, "size retry=12")
    await vi.advanceTimersByTimeAsync(11_000)
    expect(controls()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_000)
    await settle()
    expect(controls()).toHaveLength(2)
    controls()[1]!.admit()
    controls()[1]!.lose(4006, "binary")
    await vi.advanceTimersByTimeAsync(5_000)
    await settle()
    expect(controls()).toHaveLength(3)
    tunnel.close()
  })

  it("tries a replayed admission again in the next minute", async () => {
    const { tunnel, controls } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.refuse(409, "replay")
    await settle()
    expect(controls()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(63_000)
    await settle()
    expect(controls()).toHaveLength(2)
    tunnel.close()
  })

  it("backs off an hour when another copy replaced it", async () => {
    const { tunnel, controls } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    controls()[0]!.lose(4004, "replaced")
    expect(tunnel.status().problem).toMatch(/Another copy/)
    await vi.advanceTimersByTimeAsync(59 * 60_000)
    expect(controls()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(60_000)
    await settle()
    expect(controls()).toHaveLength(2)
    tunnel.close()
  })

  it("backs off an hour while the relay takes no new computers, and says so", async () => {
    const { tunnel, controls } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.refuse(503, "new-slots")
    await settle()
    expect(tunnel.status().problem).toMatch(/no new computers/)
    await vi.advanceTimersByTimeAsync(59 * 60_000)
    expect(controls()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(60_000)
    await settle()
    expect(controls()).toHaveLength(2)
    tunnel.close()
  })

  it("says a relay's own refusal within what status can carry", async () => {
    const { tunnel, controls } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.refuse(403, "x".repeat(2_000))
    await settle()
    expect(tunnel.status().problem).toHaveLength(512)
    tunnel.close()
  })

  it("takes no relay over yet", () => {
    const { tunnel } = scripted()
    expect(() => tunnel.set({ rebind: true })).toThrow(/can't take a relay over/)
  })

  it("corrects its clock and retries once on a clock refusal", async () => {
    const { tunnel, controls } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    const ahead = Date.now() + 10 * 60_000
    controls()[0]!.refuse(401, "clock", ahead)
    await settle()
    expect(controls()).toHaveLength(2)
    const minute = (socket: FakeSocket) =>
      (JSON.parse(socket.headers["Novadeck-Tunnel-Admit"]!) as { minute: number }).minute
    expect(minute(controls()[1]!)).toBe(Math.floor(ahead / 60_000))
    // Refused again: no third try at once.
    controls()[1]!.refuse(401, "clock", ahead)
    await settle()
    expect(controls()).toHaveLength(2)
    expect(tunnel.status().problem).toMatch(/clock/)
    tunnel.close()
  })

  it("retries a refused secret from 30 s, and at once after the person edits it", async () => {
    const { tunnel, controls } = scripted()
    tunnel.set({ enabled: true, secret: "a".repeat(32) })
    await settle()
    controls()[0]!.refuse(401, "secret")
    await settle()
    expect(tunnel.status().problem).toMatch(/secret/)
    await vi.advanceTimersByTimeAsync(29_000)
    expect(controls()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_000)
    await settle()
    expect(controls()).toHaveLength(2)
    controls()[1]!.refuse(401, "secret")
    await settle()
    // The person fixes it: tried at once, the new secret first.
    tunnel.set({ secret: "b".repeat(32) })
    await settle()
    expect(controls()).toHaveLength(3)
    expect(controls()[2]!.secret).toBe("b".repeat(32))
    controls()[2]!.admit()
    expect(tunnel.status()).toMatchObject({ connected: true })
    tunnel.close()
  })

  it("keeps its connection while a new secret is tried beside it, and the old one as fallback", async () => {
    const { tunnel, controls } = scripted()
    tunnel.set({ enabled: true, secret: "a".repeat(32) })
    await settle()
    controls()[0]!.admit()
    tunnel.set({ secret: "b".repeat(32) })
    await settle()
    expect(controls()).toHaveLength(2)
    expect(controls()[1]!.secret).toBe("b".repeat(32))
    // The relay doesn't take it yet: the old one is tried, and the current socket stays.
    controls()[1]!.refuse(401, "secret")
    await settle()
    expect(controls()[2]!.secret).toBe("a".repeat(32))
    expect(controls()[0]!.closedWith).toBeUndefined()
    expect(tunnel.status().connected).toBe(true)
    controls()[2]!.refuse(401, "secret")
    await settle()
    expect(tunnel.status()).toMatchObject({
      connected: true,
      problem: "The relay doesn't accept the new secret yet.",
    })
    // Once the relay takes it, the new socket replaces the old one.
    await vi.advanceTimersByTimeAsync(30_000)
    await settle()
    controls()[3]!.admit()
    expect(controls()[0]!.closedWith).toEqual([1000, "superseded"])
    // An old socket closing after it's replaced changes nothing.
    controls()[0]!.lose(1000, "superseded")
    await settle()
    expect(controls()).toHaveLength(4)
    expect(tunnel.status().connected).toBe(true)
    tunnel.close()
  })

  it("makes no pairing link while the relay is paused", async () => {
    const { tunnel, relay, controls } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    const link = await tunnel.invite()
    expect(link.url).toMatch(/^http:\/\/[a-z2-7]{26}\.localhost:8787\/#t1\.[\w-]{43}\.\S+$/)
    relay.version = { drained: true }
    await expect(tunnel.invite()).rejects.toThrow(/paused/)
    tunnel.close()
  })
  it("answers busy on the control socket when the library can't take an open", async () => {
    const { tunnel, controls, busy } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    const control = controls()[0]!
    control.admit()
    busy()
    control.emit("message", Buffer.from("open abc"), false)
    expect(control.sent).toContain("busy abc")
    // Not an open, or a token too long to be one: nothing.
    control.emit("message", Buffer.from(`open ${"x".repeat(65)}`), false)
    control.emit("message", Buffer.from("hello abc"), false)
    expect(control.sent.filter((text) => text.startsWith("busy"))).toHaveLength(1)
    tunnel.close()
  })

  it("turned off, closes its control socket and every connection, and stays off", async () => {
    const { tunnel, controls, closed } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    tunnel.set({ enabled: false })
    expect(controls()[0]!.closedWith).toEqual([1000, "off"])
    expect(closed.all).toBe(1)
    expect(tunnel.status()).toMatchObject({ enabled: false, connected: false })
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(controls()).toHaveLength(1)
    tunnel.close()
  })

  it("stops while Machines is off, and comes back when it's on", async () => {
    const { tunnel, controls, closed, machines } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    machines.on = false
    tunnel.suspend()
    expect(controls()[0]!.closedWith?.[0]).toBe(1000)
    expect(closed.all).toBe(1)
    expect(tunnel.status()).toMatchObject({
      connected: false,
      problem: "Turn on Machines in Preferences > Experimental.",
    })
    // Started while it's still off: nothing dials.
    tunnel.start()
    await settle()
    expect(controls()).toHaveLength(1)
    machines.on = true
    tunnel.start()
    await settle()
    expect(controls()).toHaveLength(2)
    tunnel.close()
  })

  it("ends a device's connections when it's revoked, by any path", async () => {
    const { tunnel, controls, closed, people } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    people.ended!("d".repeat(22))
    expect(closed.devices).toEqual(["d".repeat(22)])
    tunnel.close()
    expect(people.ended).toBeUndefined()
  })

  it("signs a phone in by the one core, and says in words why a full computer refuses", async () => {
    const { tunnel, controls, hosts, people } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    const { bootstrap } = hosts[0]!
    const request = {
      code: "c",
      name: "Pixel",
      deviceId: "k".repeat(22),
      publicKey: new Uint8Array(65),
    }
    people.signIn = { device: { id: "k".repeat(22) } }
    expect(await bootstrap.signIn(request)).toEqual({ ok: true })
    people.signIn = { refused: "known-key" }
    expect(await bootstrap.signIn(request)).toEqual({ refused: "known-key" })
    people.signIn = { refused: "full" }
    expect(await bootstrap.signIn(request)).toMatchObject({
      refused: "refused",
      words: expect.stringMatching(/devices; sign one out first/),
    })
    // A device unknown to this computer, and one signing itself out.
    expect(await bootstrap.device("u".repeat(22))).toEqual({ refused: "unknown" })
    await bootstrap.signOut("k".repeat(22))
    expect(people.signedOut).toEqual(["k".repeat(22)])
    tunnel.close()
  })

  it("closes a wire connection that comes before the runner has sessions", async () => {
    const { tunnel, controls, hosts } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    const close = vi.fn<(code?: number, reason?: string) => void>()
    hosts[0]!.wire({ close } as never)
    expect(close).toHaveBeenCalledWith(1001, "starting")
    tunnel.close()
  })

  it("can't forget phones yet", () => {
    const { tunnel } = scripted()
    expect(() => tunnel.forget()).toThrow(/can't forget/)
  })
})

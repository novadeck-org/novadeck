import { EventEmitter } from "node:events"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { Session } from "@novadeck/wire/server"
import { afterEach, beforeEach, vi } from "vitest"

import type { DeviceEnd } from "../devices/devices.js"
import type { KeyBinding } from "../devices/records.js"
import type { SignIns } from "../devices/sign-in.js"
import { describe, expect, it } from "../test.js"
import { WorkspaceStore } from "../workspaces/store.js"
import { buildFiles, readBuild, writeBuild } from "./build.js"
import { newKeys } from "./keys.js"
import type { Link, LinkHost, LinkHostOptions } from "./link.js"
import type { TunnelRecord, TunnelRecords } from "./records.js"
import {
  keyVerdict,
  Tunnel,
  type PoolHost,
  type TunnelOptions,
  type TunnelSocket,
} from "./tunnel.js"

// The tunnel against a scripted relay (architecture/tunnel-design.md, §8 "Host tests"): its
// control sockets, `/version` and `/v1/state` answers, and the library's host role, all fakes.

const relayUrl = "http://localhost:8787"

/** A control socket as `ws` gives one, driven by the test. */
class FakeSocket extends EventEmitter {
  readyState = 0
  readonly sent: string[] = []
  closedWith: [number | undefined, string | undefined] | undefined
  terminated = false
  // Whether the relay answers its pings.
  answers = true
  constructor(
    readonly url: string,
    readonly headers: Record<string, string>,
  ) {
    super()
  }
  send(text: string): void {
    this.sent.push(text)
    if (text === "ping" && this.answers) this.emit("message", Buffer.from("pong"), false)
  }
  close(code?: number, reason?: string): void {
    this.closedWith = [code, reason]
    this.readyState = 3
  }
  terminate(): void {
    this.terminated = true
    // As `ws` does: one terminated before it opened (a refused upgrade included) says so as an
    // error, on the next tick.
    if (this.readyState === 0)
      process.nextTick(() =>
        this.emit("error", new Error("WebSocket was closed before the connection was established")),
      )
    this.readyState = 3
  }
  // The relay's sides of it.
  upgrade(): void {
    this.readyState = 1
    this.emit("open")
  }
  admit(): void {
    this.upgrade()
    this.emit("message", Buffer.from("admitted"), false)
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
  /** The rebind its admission header asked for, if any. */
  get rebind(): { expected: string | null } | undefined {
    return (
      JSON.parse(this.headers["Novadeck-Tunnel-Admit"]!) as {
        rebind?: { expected: string | null }
      }
    ).rebind
  }
}

type RelayAnswer =
  | {
      configured?: boolean
      drained?: boolean
      time?: number
      channels?: number[]
      mode?: "open" | "owner"
      layout?: "single" | "wildcard"
      protocols?: string[]
      maxHosts?: number | undefined
      relay?: string
    }
  | "down"

const scripted = (
  web?: string,
  build: {
    readonly library?: boolean
    readonly defaultRelay?: string
    readonly records?: TunnelRecords
    /** A library that asks for the signed build (`page.signed`, from 0.2.0). */
    readonly signed?: boolean
  } = {},
) => {
  let automatic = false
  let record: TunnelRecord | undefined
  const records = {
    automatic: () => automatic,
    manual: () => false,
    control: () => {
      automatic = false
    },
    manage: (value: boolean) => {
      automatic = value
    },
    get: () => record,
    started: () => {},
    admitted: () => "A".repeat(22),
    keys: (keys: { slotKey: Uint8Array; hostKey: Uint8Array }, at: number) => {
      record = {
        founder: "5fb9425c-19a7-42d2-b8b5-4588d3a893a8",
        origin: null,
        epoch: null,
        relay: null,
        secret: null,
        secretRelay: null,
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
  const controls = () => sockets.filter((socket) => socket.url.endsWith("/host"))
  const socket: TunnelSocket = (url, headers) => {
    const made = new FakeSocket(url, headers)
    sockets.push(made)
    return made as never
  }
  // What `/version` and `/v1/state` answer, and what was read. A wildcard relay answers on
  // slots' hostnames only; a single one on its own, bound to `bound` (contract 1, §1.2, §1.9).
  const relay = {
    version: {} as RelayAnswer,
    state: {} as RelayAnswer | "not-found",
    reads: [] as string[],
    layout: "wildcard" as "wildcard" | "single",
    bound: null as string | null,
    // A 404 from something that isn't the relay (a Worker not deployed yet): no reason word.
    plain404: false,
    // An answer of the relay's own making, in place of its JSON (a broken or hostile relay).
    raw: undefined as (() => Response) | undefined,
    // The slot is one the operator turned away (DENY_SLOTS): 403 denied on its every path.
    denied: false,
  }
  const fetcher = (async (url: string) => {
    const { hostname, pathname } = new URL(url)
    relay.reads.push(pathname)
    const slotted = /^[a-z2-7]{26}\./.test(hostname)
    if (slotted !== (relay.layout === "wildcard"))
      return relay.plain404
        ? new Response("Not found", { status: 404 })
        : new Response("not-a-slot", {
            status: 404,
            headers: { "Novadeck-Tunnel-Reason": "not-a-slot" },
          })
    if (relay.denied)
      return new Response("denied", {
        status: 403,
        headers: { "Novadeck-Tunnel-Reason": "denied" },
      })
    const answer = pathname === "/version" ? relay.version : relay.state
    if (answer === "not-found")
      return new Response("not-found", {
        status: 404,
        headers: { "Novadeck-Tunnel-Reason": "not-found" },
      })
    if (answer === "down") throw new Error("unreachable")
    if (relay.raw !== undefined) return relay.raw()
    return Response.json({
      relay: "novadeck-link",
      protocols: ["v1"],
      maxHosts: 16,
      mode: relay.layout === "single" ? "owner" : "open",
      layout: relay.layout,
      slot: relay.layout === "single" ? relay.bound : null,
      channels: [2],
      time: Date.now(),
      ...answer,
    })
  }) as typeof fetch
  const opened: string[] = []
  const hosts: LinkHostOptions[] = []
  // What the library's host did: the devices it closed, and each closeAll.
  const closed = {
    devices: [] as [string, number | undefined, string | undefined][],
    all: [] as [number | undefined, string | undefined][],
  }
  let answer: "dialing" | "busy" | "throws" = "dialing"
  const host: LinkHost = {
    fencePins: vi.fn<LinkHost["fencePins"]>(),
    resumePins: vi.fn<LinkHost["resumePins"]>(),
    refreshPins: vi.fn<LinkHost["refreshPins"]>(),
    open: (token) => {
      if (answer === "throws") throw new TypeError("Invalid character in header content")
      opened.push(token)
      return answer
    },
    count: { wire: 0, bootstrap: 0, pending: 0 },
    closeDevice: (device, code, reason) => void closed.devices.push([device, code, reason]),
    closeAll: (code, reason) => void closed.all.push([code, reason]),
  }
  // Admission headers the library refuses to make, as it does a minute that isn't a u32.
  const refusals = { admission: 0, host: 0 }
  const link: Link = {
    channelVersions: [1],
    oldestSafeVersion: 1,
    ...(build.signed === true && {
      bootstrapOps: ["sign-in", "hello", "page.manifest", "page.signed", "page.file", "sign-out"],
    }),
    admissionHeader: (options) => {
      if (refusals.admission > 0) {
        refusals.admission -= 1
        throw new TypeError("minute must be a u32")
      }
      return JSON.stringify({
        minute: options.minute,
        instance: Buffer.from(options.instance).toString("base64url"),
        ...(options.secret !== undefined && { secret: String(options.secret) }),
        ...(options.rebind !== undefined && { rebind: options.rebind }),
      })
    },
    createHost: (options) => {
      if (refusals.host > 0) {
        refusals.host -= 1
        throw new Error("no host")
      }
      hosts.push(options)
      return { ...host }
    },
  }
  // The devices: what a sign-in answers, the devices signed out, and the revocation listener.
  const people = {
    signIn: { refused: "code" } as unknown,
    signedOut: [] as string[],
    // The unspent links the last sign-in was checked against.
    codes: undefined as SignIns | undefined,
    binding: undefined as KeyBinding | undefined,
    // Each revokeKeys: the origin it kept, or null for every key.
    revoked: [] as (string | null)[],
    ended: undefined as ((device: string, why: DeviceEnd) => void) | undefined,
    // What `devices.list` answers.
    list: [] as { id: string; origin: string | null }[],
    seen: [] as string[],
    // The key `keyOf` answers for every device: none, by default.
    key: undefined as Uint8Array | undefined,
  }
  const devices = {
    keyOf: () => people.key,
    admitKey: vi.fn<(device: string, origin: string, options?: { seen?: boolean }) => false>(
      () => false,
    ),
    // The devices noted seen, once their proof checked out.
    seenKey: (device: string) => void people.seen.push(device),
    signInKey: (_request: unknown, _origin: string, codes: SignIns, binding: KeyBinding) => (
      (people.codes = codes),
      (people.binding = binding),
      people.signIn
    ),
    signOutKey: (device: string) => (people.signedOut.push(device), true),
    revokeKeys: (keep?: string) => (people.revoked.push(keep ?? null), 2),
    onEnded: (listener: (device: string, why: DeviceEnd) => void) => {
      people.ended = listener
      return () => (people.ended = undefined)
    },
    list: () => people.list,
  } as unknown as TunnelOptions["devices"]
  // Whether the tunnel may run now (the Machines switch).
  const machines = { on: true }
  const tunnel = new Tunnel({
    runnerId: "5fb9425c-19a7-42d2-b8b5-4588d3a893a8",
    records: build.records ?? records,
    devices,
    sessions: () => undefined,
    link: async () => (build.library === false ? undefined : link),
    allowed: () => machines.on,
    ...(web !== undefined && { web }),
    defaultRelay: build.defaultRelay ?? relayUrl,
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
    host,
    records,
    closed,
    people,
    machines,
    link,
    refusals,
    busy: () => void (answer = "busy"),
    throws: () => void (answer = "throws"),
  }
}

/** A pair token as the relay makes one: 43 characters of base64url. */
const token = (n: number): string => `${n}`.padStart(43, "A")

// Lets the tunnel's awaited reads settle.
// The folder check's read of the page's files, as it is, so a test can change the folder
// under it.
vi.mock("./build.js", async (original) => {
  const real = await original<typeof import("./build.js")>()
  return { ...real, buildFiles: vi.fn<typeof real.buildFiles>(real.buildFiles) }
})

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

  it("holds automatic access for each pairing session and stops when the last closes", async ({
    resources,
  }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    const { tunnel, controls } = scripted(undefined, { records: store.tunnel })
    resources.defer(() => tunnel.close())
    const first = { closed: false } as Session
    const second = { closed: false } as Session
    tunnel.pairing(first, true)
    tunnel.pairing(first, true)
    tunnel.pairing(second, true)
    await settle()
    expect(store.tunnel.automatic()).toBe(true)
    expect(() => tunnel.set({ enabled: true, relay: "ftp://relay.example.com" })).toThrow()
    expect(store.tunnel.automatic()).toBe(true)
    expect(tunnel.settings().enabled).toBe(true)
    expect(controls()).toHaveLength(1)
    controls()[0]!.admit()
    tunnel.pairing(first, false)
    await settle()
    expect(tunnel.status().connected).toBe(true)
    tunnel.release(second)
    await settle()
    expect(tunnel.settings().enabled).toBe(false)
    expect(tunnel.status().connected).toBe(false)
    await expect(tunnel.invite()).rejects.toThrow()
    tunnel.pairing(first, true)
    await settle()
    expect(tunnel.settings().enabled).toBe(true)
    expect(controls()).toHaveLength(2)
  })

  it("does not keep a hold or automatic setting after activation is refused", async ({
    resources,
  }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    const { tunnel } = scripted(undefined, { records: store.tunnel })
    resources.defer(() => tunnel.close())
    tunnel.attachPool({ canHost: () => false } as PoolHost)
    const session = { closed: false } as Session
    expect(() => tunnel.pairing(session, true)).toThrow("changed meanwhile")
    expect(store.tunnel.automatic()).toBe(false)
    tunnel.attachPool({
      canHost: () => true,
      hostingChanged: () => {},
      edited: () => {},
    } as unknown as PoolHost)
    const next = { closed: false } as Session
    tunnel.pairing(next, true)
    tunnel.release(next)
    await settle()
    expect(tunnel.settings().enabled).toBe(false)
    expect(() => tunnel.pairing({ closed: true } as Session, true)).toThrow("session ended")
  })

  it("keeps paired access after closing and stops when the last key device signs out", async ({
    resources,
  }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    const { tunnel, controls, people } = scripted(undefined, { records: store.tunnel })
    resources.defer(() => tunnel.close())
    const session = { closed: false } as Session
    tunnel.pairing(session, true)
    await settle()
    controls()[0]!.admit()
    people.key = new Uint8Array(65)
    people.list = [{ id: "phone", origin: "https://another-member.example" }]
    tunnel.pairing(session, false)
    await settle()
    expect(tunnel.status().connected).toBe(true)
    people.list = []
    people.ended!("phone", "signed-out")
    await settle()
    expect(tunnel.settings().enabled).toBe(false)
    expect(tunnel.status().connected).toBe(false)
  })

  it("keeps an explicit CLI on setting after pairing and a restart", async ({ resources }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    const { tunnel, controls } = scripted(undefined, { records: store.tunnel })
    resources.defer(() => tunnel.close())
    const session = { closed: false } as Session
    tunnel.pairing(session, true)
    await settle()
    controls()[0]!.admit()
    tunnel.set({ enabled: true })
    tunnel.release(session)
    await settle()
    expect(store.tunnel.automatic()).toBe(false)
    expect(tunnel.status().connected).toBe(true)
  })

  it("does not reconnect after an abandoned automatic pairing survives a crash", async ({
    resources,
  }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    store.tunnel.keys(newKeys(), Date.now(), "5fb9425c-19a7-42d2-b8b5-4588d3a893a8")
    store.tunnel.set({ enabled: true })
    store.tunnel.manage(true)
    const { tunnel, controls } = scripted(undefined, { records: store.tunnel })
    resources.defer(() => tunnel.close())
    tunnel.start()
    await settle()
    expect(controls()).toHaveLength(0)
    expect(tunnel.settings().enabled).toBe(false)
  })

  it("stops an unused shared member without broadcasting off to other pairing members", async ({
    resources,
  }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    const { tunnel, controls } = scripted(undefined, { records: store.tunnel })
    resources.defer(() => tunnel.close())
    const pool = {
      multiple: () => true,
      canHost: () => true,
      hostingChanged: () => {},
      edited: () => {},
      updateRequired: () => undefined,
      removal: () => undefined,
      admitted: () => {},
    } as unknown as PoolHost
    tunnel.attachPool(pool)
    const session = { closed: false } as Session
    tunnel.pairing(session, true)
    await settle()
    controls()[0]!.admit()
    tunnel.release(session)
    await settle()
    expect(tunnel.settings().enabled).toBe(true)
    expect(tunnel.status().connected).toBe(false)
    const before = controls().length
    tunnel.pairing(session, true)
    await settle()
    expect(controls()).toHaveLength(before + 1)
    tunnel.release(session)
    await settle()
    tunnel.set({ enabled: true })
    await settle()
    expect(store.tunnel.automatic()).toBe(false)
    expect(controls()).toHaveLength(before + 2)
    controls().at(-1)!.admit()
    expect(tunnel.status().connected).toBe(true)
  })

  it("shares fresh discovery with the active host without closing phone channels", async ({
    resources,
  }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    store.tunnel.keys(newKeys(), Date.now(), "5fb9425c-19a7-42d2-b8b5-4588d3a893a8")
    const { tunnel, controls, closed, relay } = scripted(undefined, { records: store.tunnel })
    resources.defer(() => tunnel.close())
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    expect(tunnel.hosting()).toBe("ready")
    expect(tunnel.sharing()).toBe("ready")
    const before = closed.all.length
    const reads = relay.reads.length
    await Promise.all([tunnel.checkSharing(), tunnel.checkSharing()])
    expect(relay.reads).toHaveLength(reads)
    await vi.advanceTimersByTimeAsync(60_000)
    await tunnel.checkSharing()
    expect(relay.reads).toHaveLength(reads + 1)
    expect(tunnel.sharing()).toBe("ready")
    expect(tunnel.hosting()).toBe("ready")
    expect(closed.all).toHaveLength(before)
    expect(controls()).toHaveLength(1)
  })

  it("discovers sharing on demand with its host off and bounds failed reads", async ({
    resources,
  }) => {
    const { tunnel, relay, controls } = scripted()
    resources.defer(() => tunnel.close())
    tunnel.set({ enabled: false })
    expect(relay.reads).toEqual([])
    expect(tunnel.sharing()).toBe("pending")
    relay.version = "down"
    await tunnel.checkSharing()
    const reads = relay.reads.length
    expect(tunnel.sharing()).toBe("pending")
    relay.version = {}
    await tunnel.checkSharing()
    expect(relay.reads).toHaveLength(reads)
    expect(tunnel.sharing()).toBe("pending")
    await vi.advanceTimersByTimeAsync(60_000)
    await tunnel.checkSharing()
    expect(tunnel.sharing()).toBe("ready")
    expect(controls()).toHaveLength(0)
    expect(tunnel.settings().enabled).toBe(false)
  })

  it("does not reuse sharing evidence after changing the relay", async ({ resources }) => {
    const { tunnel, relay } = scripted()
    resources.defer(() => tunnel.close())
    tunnel.set({ enabled: false })
    await tunnel.checkSharing()
    expect(tunnel.sharing()).toBe("ready")
    tunnel.set({ relay: "http://localhost:9797" })
    expect(tunnel.sharing()).toBe("pending")
    relay.version = { protocols: ["v2"] }
    await tunnel.checkSharing()
    expect(tunnel.sharing()).toBe("update-relay")
  })

  for (const rotation of ["pending", "change-secret", "retry"] as const) {
    it(`admits and finishes ${rotation} recovery on an open relay with a leftover owner secret`, async ({
      resources,
    }) => {
      const store = new WorkspaceStore()
      resources.defer(() => store.close())
      store.tunnel.keys(newKeys(), Date.now(), "5fb9425c-19a7-42d2-b8b5-4588d3a893a8")
      store.tunnel.set({ enabled: true, secret: "s".repeat(32), secretRelay: relayUrl })
      store.tunnel.rotate(rotation !== "pending", "A".repeat(22))
      if (rotation === "retry") store.tunnel.set({ secret: "r".repeat(32), secretRelay: relayUrl })
      expect(store.tunnel.rotation()).toBe(rotation)
      const { tunnel, controls, relay } = scripted(undefined, { records: store.tunnel })
      resources.defer(() => tunnel.close())
      relay.version = { mode: "open" }
      const admitted = vi.fn<PoolHost["admitted"]>((_record, origin) => {
        expect(store.tunnel.get()).toMatchObject({ origin, epoch: "A".repeat(22) })
        store.tunnel.finishRotation()
      })
      tunnel.attachPool({
        hostingChanged: () => {},
        updateRequired: () => undefined,
        multiple: () => false,
        pins: () => undefined,
        admitted,
        edited: () => {},
        issuer: async () => null,
        canForget: () => true,
        canHost: () => true,
        removal: () => undefined,
      })
      tunnel.start()
      await settle()
      expect(tunnel.status().mode).toBe("open")
      expect(controls()).toHaveLength(1)
      expect(store.tunnel.rotation()).toBe(rotation)
      expect(admitted).not.toHaveBeenCalled()
      controls()[0]!.admit()
      expect(admitted).toHaveBeenCalledOnce()
      expect(store.tunnel.rotation()).toBeUndefined()
      expect(tunnel.status()).toMatchObject({ connected: true, mode: "open" })
      expect(tunnel.status().recovery).toBeUndefined()
    })
  }

  for (const multiple of [false, true]) {
    it(`names only the affected computers in owner recovery (shared=${multiple})`, async ({
      resources,
    }) => {
      const store = new WorkspaceStore()
      resources.defer(() => store.close())
      store.tunnel.keys(newKeys(), Date.now(), "5fb9425c-19a7-42d2-b8b5-4588d3a893a8")
      store.tunnel.set({ enabled: true, secret: "s".repeat(32), secretRelay: relayUrl })
      store.tunnel.rotate(true, "A".repeat(22))
      const { tunnel, controls, relay } = scripted(undefined, { records: store.tunnel })
      resources.defer(() => tunnel.close())
      relay.version = { mode: "owner" }
      let update: string | undefined
      tunnel.attachPool({
        hostingChanged: () => {},
        updateRequired: () => update,
        multiple: () => multiple,
        pins: () => undefined,
        admitted: () => {},
        edited: () => {},
        issuer: async () => null,
        canForget: () => true,
        canHost: () => true,
        removal: () => undefined,
      })
      tunnel.start()
      await settle()
      expect(controls()).toHaveLength(0)
      expect(tunnel.status()).toMatchObject({
        recovery: "change-secret",
        problem: multiple
          ? "Change the relay's secret before reconnecting the other machines."
          : "Change the relay's secret before reconnecting this computer.",
      })
      update = "Run Forget paired devices again to finish leaving the old pool."
      expect(tunnel.status().problem).toBe(update)
      expect(() => tunnel.forget()).not.toThrow()
    })
  }

  for (const layout of ["wildcard", "single"] as const) {
    for (const length of [256, 257]) {
      it(`checks the resolved ${layout} origin of length ${length} before admission`, async ({
        resources,
      }) => {
        const store = new WorkspaceStore()
        resources.defer(() => store.close())
        const previous = "https://previous.example"
        store.tunnel.keys(newKeys(), 1)
        const epoch = store.tunnel.admitted(previous)
        const prefix =
          "https://" + "a".repeat(60) + "." + "b".repeat(60) + "." + "c".repeat(60) + "."
        const base =
          prefix +
          "d".repeat(length - prefix.length - 8 - (layout === "wildcard" ? 27 : 0)) +
          ".example"
        const { tunnel, controls, people, relay } = scripted(undefined, {
          records: store.tunnel,
          defaultRelay: base,
        })
        resources.defer(() => tunnel.close())
        relay.layout = layout
        store.tunnel.set({
          enabled: true,
          relay: layout === "single" ? base : null,
          rebind: { from: "b".repeat(26) },
        })
        tunnel.start()
        await settle()
        const saved = () => store["database"].prepare("SELECT origin, epoch FROM tunnel").get()
        expect(tunnel.status().origin).toHaveLength(length)
        if (length === 256) {
          expect(controls()).toHaveLength(1)
          controls()[0]!.admit()
          expect(saved()?.origin).toBe(tunnel.status().origin)
          expect(tunnel.status().connected).toBe(true)
        } else {
          expect(tunnel.status().reason).toBe("bad-address")
          tunnel.set({ secret: "a".repeat(32) })
          await settle()
          expect(controls()).toHaveLength(0)
          expect(saved()).toEqual({ origin: previous, epoch })
          expect(store.tunnel.get()?.rebind).toEqual({ from: "b".repeat(26) })
          expect(people.revoked).toEqual([])
        }
      })
    }
  }

  it.each([
    { protocols: [] },
    { protocols: ["v1", "v1"] },
    { protocols: ["v0"] },
    { maxHosts: undefined },
    { maxHosts: 0 },
    { maxHosts: 66 },
    { maxHosts: 1.5 },
    { channels: [1, 1] },
    { channels: [0] },
    { channels: [65536] },
    { relay: "not-novadeck" },
  ])("never dials on invalid discovery %j", async (version) => {
    const { tunnel, controls, relay } = scripted()
    relay.version = version
    tunnel.set({ enabled: true })
    await settle()
    expect(controls()).toHaveLength(0)
    await expect(tunnel.invite()).rejects.toMatchObject({ code: "CONFLICT" })
    tunnel.close()
  })

  it.each([
    { protocols: ["r1", "r2"], maxHosts: 16 },
    { protocols: ["r1"], maxHosts: undefined },
    { protocols: ["x1"], maxHosts: undefined },
  ])(
    "requires v1 before hosting or sharing with %j and retries after an update",
    async (version) => {
      const { tunnel, relay, controls } = scripted()
      relay.version = version
      tunnel.set({ enabled: true })
      await settle()
      expect(tunnel.status()).toMatchObject({ connected: false, reason: "update-relay" })
      expect(tunnel.sharing()).toBe("update-relay")
      expect(controls()).toHaveLength(0)
      relay.version = {}
      await vi.advanceTimersByTimeAsync(1000)
      expect(tunnel.status().reason).toBe("update-relay")
      controls()[0]!.admit()
      expect(tunnel.status().reason).toBeUndefined()
      expect(tunnel.status()).toMatchObject({ connected: true, relayVersion: "v1" })
      expect(tunnel.sharing()).toBe("ready")
      tunnel.close()
    },
  )

  it.each([
    { protocols: ["r1", "r2"], reason: "update-relay" },
    { protocols: ["v1"], reason: "refused" },
  ])(
    "checks discovery again after a host 404 on a relay advertising $protocols",
    async ({ protocols, reason }) => {
      const { tunnel, relay, controls } = scripted()
      tunnel.set({ enabled: true })
      await settle()
      relay.version = { protocols }
      const reads = relay.reads.length
      controls()[0]!.refuse(404, "not-found")
      await settle()
      expect(relay.reads.slice(reads)).toEqual(["/version"])
      expect(tunnel.status()).toMatchObject({ connected: false, reason })
      expect(tunnel.sharing()).toBe(reason === "update-relay" ? "update-relay" : "ready")
      relay.version = {}
      await vi.advanceTimersByTimeAsync(1000)
      controls()[1]!.admit()
      expect(tunnel.status().reason).toBeUndefined()
      tunnel.close()
    },
  )

  it("ignores a host 404 recheck overtaken by switching the tunnel off", async () => {
    const { tunnel, relay, controls } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    relay.version = { protocols: ["r1"] }
    controls()[0]!.refuse(404, "not-found")
    tunnel.set({ enabled: false })
    await settle()
    expect(tunnel.sharing()).toBe("ready")
    await vi.advanceTimersByTimeAsync(1000)
    expect(controls()).toHaveLength(1)
    tunnel.close()
  })

  it.each(["state", "data"])(
    "checks discovery after a /v1/%s 404 beside a live control",
    async (path) => {
      const { tunnel, relay, controls, hosts, sockets } = scripted()
      tunnel.set({ enabled: true })
      await settle()
      controls()[0]!.admit()
      relay.version = { protocols: ["r1", "r2"] }
      if (path === "state") {
        relay.state = "not-found"
        await tunnel.checkRelay()
      } else {
        const host = hosts[0]!
        host.dial!(host.dataUrl, {})
        const socket = sockets.at(-1)!
        socket.on("error", () => {})
        socket.refuse(404, "not-found")
        await settle()
        expect(socket.terminated).toBe(true)
      }
      expect(tunnel.status()).toMatchObject({ connected: true, reason: "update-relay" })
      expect(tunnel.sharing()).toBe("update-relay")
      tunnel.close()
    },
  )

  it.each(["pong", `open ${token(1)}`])(
    "rejects %s before admission even if admitted is queued",
    async (frame) => {
      const { tunnel, controls, hosts } = scripted()
      tunnel.set({ enabled: true })
      await settle()
      const control = controls()[0]!
      control.upgrade()
      control.emit("message", Buffer.from(frame), false)
      control.emit("message", Buffer.from("admitted"), false)
      expect(control.terminated).toBe(true)
      expect(hosts).toHaveLength(0)
      expect(tunnel.status().connected).toBe(false)
      tunnel.close()
    },
  )

  it("leaves a working control alone if the next discovery fails", async () => {
    const { tunnel, controls, relay, opened } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    relay.version = { maxHosts: 0 }
    tunnel.set({ secret: "changed" })
    await settle()
    expect(controls()).toHaveLength(1)
    expect(tunnel.status().connected).toBe(true)
    controls()[0]!.emit("message", Buffer.from(`open ${token(2)}`), false)
    expect(opened).toEqual([token(2)])
    await expect(tunnel.invite()).rejects.toMatchObject({ code: "CONFLICT" })
    tunnel.close()
  })

  it("will not install a superseded attempt or redeem a code after admission is lost", async () => {
    const { tunnel, controls, hosts, people } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    const old = controls()[0]!
    old.upgrade()
    tunnel.set({ secret: "changed" })
    await settle()
    old.emit("message", Buffer.from("admitted"), false)
    expect(hosts).toHaveLength(0)
    const current = controls()[1]!
    current.admit()
    const code = (await tunnel.invite()).url.split(".").at(-1)!
    current.lose(1006)
    people.signIn = { device: "id" }
    const request = { code, name: "Phone", deviceId: "p".repeat(22), publicKey: new Uint8Array(65) }
    expect(await hosts[0]!.bootstrap.signIn(request)).toEqual({ refused: "code" })
    tunnel.close()
  })

  it("restores the pin fence before any open and only resumes on a decision", async () => {
    const { tunnel, controls, host, hosts } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    tunnel.fence()
    controls()[0]!.admit()
    expect(hosts[0]!.versions).toEqual([2])
    expect(host.fencePins).toHaveBeenCalledOnce()
    tunnel.refreshPins()
    expect(host.refreshPins).not.toHaveBeenCalled()
    await expect(tunnel.invite()).rejects.toMatchObject({ code: "CONFLICT" })
    tunnel.resume()
    expect(host.resumePins).toHaveBeenCalledOnce()
    tunnel.refreshPins("phone")
    expect(host.refreshPins).toHaveBeenCalledWith("phone")
    tunnel.close()
  })

  it("uses v1 for both sockets, and waits for the installed control", async () => {
    const { tunnel, controls, hosts, relay, people } = scripted()
    relay.version = { protocols: ["v2", "v1"], maxHosts: 16 }
    tunnel.set({ enabled: true })
    await settle()
    const first = controls()[0]!
    expect(first.url).toMatch(/\/v1\/host$/)
    const header = (socket: FakeSocket) =>
      JSON.parse(socket.headers["Novadeck-Tunnel-Admit"]!) as { instance: string }
    first.upgrade()
    expect(first.sent).toEqual([])
    expect(tunnel.status().connected).toBe(false)
    expect(people.revoked).toHaveLength(0)
    expect(hosts).toHaveLength(0)
    first.emit("message", Buffer.from("admitted"), false)
    expect(tunnel.status()).toMatchObject({ connected: true, relayVersion: "v1" })
    expect(tunnel.status()).not.toHaveProperty("relayProtocol")
    expect(hosts[0]!.dataUrl).toMatch(/\/v1\/data$/)
    expect(hosts[0]!.pool!.pins("p")).toEqual({
      add: [{ runnerId: hosts[0]!.pool!.runnerId, hostKey: hosts[0]!.hostKey.publicKey }],
      drop: [],
    })
    tunnel.set({ secret: "other" })
    await settle()
    expect(header(controls()[1]!).instance).toBe(header(first).instance)
    controls()[1]!.admit()
    tunnel.forget()
    await settle()
    expect(header(controls()[2]!).instance).not.toBe(header(first).instance)
    tunnel.close()
  })

  it("keeps a rebind pending after a 101 followed by drain", async () => {
    const { tunnel, relay, records, controls, hosts } = scripted()
    relay.layout = "single"
    relay.bound = "b".repeat(26)
    tunnel.set({ enabled: true, rebind: true })
    await settle()
    const socket = controls()[0]!
    socket.upgrade()
    socket.lose(4007, "drained")
    socket.emit("message", Buffer.from("admitted"), false)
    expect(records.get()!.rebind).not.toBeNull()
    expect(hosts).toHaveLength(0)
    expect(tunnel.status().connected).toBe(false)
    tunnel.close()
  })

  it("backs off if an upgraded control never confirms admission", async () => {
    const { tunnel, controls, hosts } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    const socket = controls()[0]!
    socket.upgrade()
    await vi.advanceTimersByTimeAsync(10_001)
    expect(socket.terminated).toBe(true)
    expect(hosts).toHaveLength(0)
    expect(tunnel.status()).toMatchObject({ connected: false, reason: "unreachable" })
    await vi.advanceTimersByTimeAsync(1000)
    expect(controls()).toHaveLength(2)
    tunnel.close()
  })

  it("rejects discovery that contradicts the resolved layout", async () => {
    const { tunnel, controls, relay } = scripted()
    relay.version = { layout: "single" }
    tunnel.set({ enabled: true })
    await settle()
    expect(controls()).toHaveLength(0)
    expect(tunnel.status().connected).toBe(false)
    tunnel.close()
  })

  it("recovers from a legacy discovery beside a working control on readmission", async ({
    resources,
  }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    store.tunnel.keys(newKeys(), Date.now(), "5fb9425c-19a7-42d2-b8b5-4588d3a893a8")
    const { tunnel, controls, relay } = scripted(undefined, { records: store.tunnel })
    resources.defer(() => tunnel.close())
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    await tunnel.invite()
    relay.version = { protocols: ["v2"], maxHosts: 16 }
    const caller = {
      authenticated: true,
      callerRevision: 51,
      principal: { owner: true },
    } as unknown as Session
    await expect(tunnel.invite(caller)).rejects.toMatchObject({
      code: "TUNNEL_UNAVAILABLE",
      data: { reason: "update-relay", issuer: null },
    })
    expect(controls()).toHaveLength(1)
    expect(controls()[0]!.closedWith).toBeUndefined()
    expect(tunnel.hosting()).toBe("update-relay")
    relay.version = {}
    await tunnel.checkRelay()
    expect(tunnel.hosting()).toBe("update-relay")
    await vi.advanceTimersByTimeAsync(1000)
    expect(controls()).toHaveLength(2)
    expect(tunnel.hosting()).toBe("update-relay")
    // Another old front answers discovery while the new control is opening.
    relay.version = { protocols: ["r1", "r2"] }
    await expect(tunnel.invite(caller)).rejects.toMatchObject({ data: { reason: "update-relay" } })
    expect(tunnel.sharing()).toBe("update-relay")
    controls()[1]!.admit()
    expect(tunnel.sharing()).toBe("ready")
    expect(tunnel.hosting()).toBe("ready")
    relay.version = {}
    await expect(tunnel.invite(caller)).resolves.toHaveProperty("url")
    expect(tunnel.status().reason).toBeUndefined()
  })

  it("checks the slot after discovery even when a single origin has not changed", async () => {
    const { tunnel, controls, records, relay } = scripted()
    relay.layout = "single"
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    relay.raw = () => {
      records.keys(newKeys(), Date.now())
      return Response.json({
        relay: "novadeck-link",
        layout: "single",
        mode: "owner",
        protocols: ["v1"],
        maxHosts: 16,
        channels: [2],
        slot: tunnel.status().slot,
        time: Date.now(),
      })
    }
    await expect(tunnel.invite()).rejects.toThrow(/changed/i)
    tunnel.close()
  })

  it("keeps an unspent code across a seamless secret replacement", async () => {
    const { tunnel, controls, hosts, people } = scripted()
    tunnel.set({ enabled: true, secret: "a".repeat(32) })
    await settle()
    controls()[0]!.admit()
    const code = (await tunnel.invite()).url.split(".").at(-1)!
    tunnel.set({ secret: "b".repeat(32) })
    await settle()
    controls()[1]!.admit()
    expect(controls()[0]!.closedWith?.[1]).toBe("superseded")
    await hosts[0]!.bootstrap.signIn({
      code,
      name: "Phone",
      deviceId: "k".repeat(22),
      publicKey: new Uint8Array(65),
    })
    expect(people.codes!.find(code)).toBeDefined()
    tunnel.close()
  })

  it("distinguishes slot capacity on new clients and keeps older errors readable", async () => {
    const { tunnel, controls } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.refuse(503, "slot-full")
    expect(tunnel.status()).toMatchObject({ reason: "full", capacity: "slot-full" })
    const session = (callerRevision: number) =>
      ({ authenticated: true, callerRevision, principal: { owner: true } }) as unknown as Session
    await expect(tunnel.invite(session(50))).rejects.toMatchObject({ code: "CONFLICT" })
    await expect(tunnel.invite(session(51))).rejects.toMatchObject({
      code: "TUNNEL_UNAVAILABLE",
      data: { reason: "slot-full", issuer: null },
    })
    await vi.advanceTimersByTimeAsync(59 * 60_000)
    expect(controls()).toHaveLength(1)
    tunnel.close()
  })

  it("rechecks the admitted caller and control after discovery", async () => {
    const { tunnel, controls } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    const caller = { authenticated: true, callerRevision: 51, principal: { owner: true } }
    const invite = tunnel.invite(caller as unknown as Session)
    caller.callerRevision = 50
    await expect(invite).rejects.toMatchObject({ code: "FORBIDDEN" })
    const lost = tunnel.invite()
    controls()[0]!.lose(1006)
    await expect(lost).rejects.toMatchObject({ code: "CONFLICT" })
    tunnel.close()
  })

  it("is admitted, says so, and dials on `open` or answers busy", async () => {
    const { tunnel, controls, opened, hosts } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    expect(controls()).toHaveLength(1)
    const control = controls()[0]!
    expect(control.url).toMatch(/^ws:\/\/[a-z2-7]{26}\.localhost:8787\/v1\/host$/)
    control.admit()
    expect(tunnel.status()).toMatchObject({ connected: true, relayState: "ok", mode: "open" })
    expect(hosts[0]!.dataUrl).toBe(control.url.replace("/v1/host", "/v1/data"))
    control.emit("message", Buffer.from(`open ${token(1)}`), false)
    expect(opened).toEqual([token(1)])
    // Pings every 30 s.
    await vi.advanceTimersByTimeAsync(30_000)
    expect(control.sent).toContain("ping")
    tunnel.close()
  })

  it("follows /v1/state through ok, paused, unconfigured and unknown", async () => {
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
    const states = () => relay.reads.filter((path) => path === "/v1/state").length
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
    expect(relay.reads.filter((path) => path === "/v1/state")).toHaveLength(1)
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
    await vi.advanceTimersByTimeAsync(60_000)
    controls()[0]!.lose(4003, "secret")
    await settle()
    expect(controls()).toHaveLength(2)
    controls()[1]!.admit()
    await vi.advanceTimersByTimeAsync(60_000)
    controls()[1]!.lose(1000, "superseded")
    await settle()
    expect(controls()).toHaveLength(3)
    tunnel.close()
  })

  it("never readmits at a relay's pace: one closed soon after its admission waits", async () => {
    const { tunnel, controls } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    // A relay that admits and closes at once, again and again.
    for (const [code, word] of [
      [1000, "superseded"],
      [4003, "secret"],
      [1006, ""],
      [1000, "superseded"],
    ] as const) {
      const control = controls().at(-1)!
      control.admit()
      control.lose(code, word)
      // eslint-disable-next-line no-await-in-loop -- Each close in turn.
      await settle()
      expect(controls().at(-1)).toBe(control)
      // eslint-disable-next-line no-await-in-loop -- Each close in turn.
      await vi.advanceTimersByTimeAsync(30_000)
      // eslint-disable-next-line no-await-in-loop -- Each close in turn.
      await settle()
      expect(controls().at(-1)).not.toBe(control)
    }
    tunnel.close()
  })

  it("waits at least 1 s and at most 5 minutes, whatever a 4006 names", async () => {
    const { tunnel, controls } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    await vi.advanceTimersByTimeAsync(60_000)
    controls()[0]!.lose(4006, "size retry=0")
    await settle()
    expect(controls()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_000)
    await settle()
    expect(controls()).toHaveLength(2)
    controls()[1]!.admit()
    await vi.advanceTimersByTimeAsync(60_000)
    controls()[1]!.lose(4006, "size retry=99999")
    await vi.advanceTimersByTimeAsync(300_000)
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

  describe("a slot the relay's operator turned away", () => {
    const deniedWords = /operator turned this computer away/

    it("backs off an hour when /version says so, and admits once it's let in again", async () => {
      const { tunnel, controls, relay } = scripted()
      relay.denied = true
      tunnel.set({ enabled: true })
      await settle()
      expect(controls()).toHaveLength(0)
      expect(tunnel.status().problem).toMatch(deniedWords)
      const reads = relay.reads.length
      await vi.advanceTimersByTimeAsync(59 * 60_000)
      expect(relay.reads).toHaveLength(reads)
      relay.denied = false
      await vi.advanceTimersByTimeAsync(60_000)
      await settle()
      expect(controls()).toHaveLength(1)
      tunnel.close()
    })

    it("backs off an hour when admission is refused 403 denied, and clears it once admitted", async () => {
      const { tunnel, controls, relay } = scripted()
      tunnel.set({ enabled: true })
      await settle()
      controls()[0]!.refuse(403, "denied")
      await settle()
      expect(tunnel.status().problem).toMatch(deniedWords)
      const reads = relay.reads.length
      await vi.advanceTimersByTimeAsync(59 * 60_000)
      expect(controls()).toHaveLength(1)
      expect(relay.reads).toHaveLength(reads)
      await vi.advanceTimersByTimeAsync(60_000)
      await settle()
      expect(controls()).toHaveLength(2)
      controls()[1]!.admit()
      expect(tunnel.status().problem).toBeUndefined()
      tunnel.close()
    })

    it("backs off an hour when its control socket closes 4003 denied, reading nothing meanwhile", async () => {
      const { tunnel, controls, relay } = scripted()
      tunnel.set({ enabled: true })
      await settle()
      controls()[0]!.admit()
      relay.denied = true
      controls()[0]!.lose(4003, "denied")
      await settle()
      expect(tunnel.status().problem).toMatch(deniedWords)
      const reads = relay.reads.length
      await vi.advanceTimersByTimeAsync(59 * 60_000)
      expect(controls()).toHaveLength(1)
      expect(relay.reads).toHaveLength(reads)
      // Still denied an hour on: read once, and an hour more.
      await vi.advanceTimersByTimeAsync(60_000)
      await settle()
      expect(relay.reads).toHaveLength(reads + 1)
      expect(controls()).toHaveLength(1)
      relay.denied = false
      await vi.advanceTimersByTimeAsync(59 * 60_000)
      expect(relay.reads).toHaveLength(reads + 1)
      await vi.advanceTimersByTimeAsync(60_000)
      await settle()
      expect(controls()).toHaveLength(2)
      tunnel.close()
    })

    it("says so when /v1/state answers it, and makes no pairing link", async () => {
      const { tunnel, controls, relay } = scripted()
      tunnel.set({ enabled: true })
      await settle()
      controls()[0]!.admit()
      relay.denied = true
      await tunnel.checkRelay()
      expect(tunnel.status().problem).toMatch(deniedWords)
      await expect(tunnel.invite()).rejects.toThrow(deniedWords)
      // The relay then closes the slot's socket: nothing more for an hour.
      controls()[0]!.lose(4003, "denied")
      await settle()
      const reads = relay.reads.length
      await vi.advanceTimersByTimeAsync(59 * 60_000)
      expect(relay.reads).toHaveLength(reads)
      expect(controls()).toHaveLength(1)
      tunnel.close()
    })

    it("reads a paused relay that turns the slot away only hourly, and comes back at once after", async () => {
      const { tunnel, controls, relay } = scripted()
      relay.version = { drained: true }
      relay.state = { drained: true }
      tunnel.set({ enabled: true })
      await settle()
      expect(controls()).toHaveLength(0)
      relay.denied = true
      await vi.advanceTimersByTimeAsync(60_000)
      await settle()
      expect(tunnel.status().problem).toMatch(deniedWords)
      const reads = relay.reads.length
      await vi.advanceTimersByTimeAsync(59 * 60_000)
      expect(relay.reads).toHaveLength(reads)
      relay.denied = false
      relay.state = {}
      relay.version = {}
      await vi.advanceTimersByTimeAsync(60_000)
      await settle()
      expect(controls()).toHaveLength(1)
      tunnel.close()
    })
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

  it("corrects its clock and retries once on a clock refusal", async () => {
    const { tunnel, controls } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    const ahead = Date.now() + 3 * 60_000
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

  it("keeps its connection while a new secret is tried beside it, until the relay takes it", async () => {
    const { tunnel, controls } = scripted()
    tunnel.set({ enabled: true, secret: "a".repeat(32) })
    await settle()
    controls()[0]!.admit()
    tunnel.set({ secret: "b".repeat(32) })
    await settle()
    expect(controls()).toHaveLength(2)
    expect(controls()[1]!.secret).toBe("b".repeat(32))
    // The relay doesn't take it yet: the current socket stays, and the old secret isn't redialled.
    controls()[1]!.refuse(401, "secret")
    await settle()
    expect(controls()).toHaveLength(2)
    expect(controls()[0]!.closedWith).toBeUndefined()
    expect(tunnel.status()).toMatchObject({
      connected: true,
      problem: "The relay doesn't accept the new secret yet.",
    })
    // Tried again on the secret's schedule; once the relay takes it, it replaces the old socket.
    await vi.advanceTimersByTimeAsync(30_000)
    await settle()
    expect(controls()[2]!.secret).toBe("b".repeat(32))
    controls()[2]!.admit()
    expect(controls()[0]!.closedWith).toEqual([1000, "superseded"])
    expect(tunnel.status().problem).toBeUndefined()
    // An old socket closing after it's replaced changes nothing.
    controls()[0]!.lose(1000, "superseded")
    await settle()
    expect(controls()).toHaveLength(3)
    expect(tunnel.status().connected).toBe(true)
    tunnel.close()
  })

  it("comes back on the secret that works after a typo, and says the new one isn't taken", async () => {
    const { tunnel, controls } = scripted()
    tunnel.set({ enabled: true, secret: "a".repeat(32) })
    await settle()
    controls()[0]!.admit()
    tunnel.set({ secret: "b".repeat(32) })
    await settle()
    controls()[1]!.refuse(401, "secret")
    // A second edit keeps the secret the relay last admitted, not the one before it.
    tunnel.set({ secret: "c".repeat(32) })
    await settle()
    controls()[2]!.refuse(401, "secret")
    await settle()
    // The connection drops: the newest secret first, then the one the relay admitted.
    controls()[0]!.lose(1006)
    await vi.advanceTimersByTimeAsync(3_000)
    await settle()
    expect(controls()[3]!.secret).toBe("c".repeat(32))
    controls()[3]!.refuse(401, "secret")
    await settle()
    expect(controls()[4]!.secret).toBe("a".repeat(32))
    controls()[4]!.admit()
    expect(tunnel.status()).toMatchObject({
      connected: true,
      problem: "The relay doesn't accept the new secret yet.",
    })
    // Tried again on the secret's schedule, which grew with each refusal (5 minutes at most).
    await vi.advanceTimersByTimeAsync(300_000)
    await settle()
    expect(controls()[5]!.secret).toBe("c".repeat(32))
    tunnel.close()
  })

  it("never sends one relay's secret to another", async () => {
    const { tunnel, controls } = scripted()
    tunnel.set({ enabled: true, secret: "a".repeat(32) })
    await settle()
    controls()[0]!.admit()
    // A change of relay alone forgets the kept secret, as well as the one admitted.
    expect(tunnel.set({ relay: "http://localhost:9797" })).toMatchObject({ secret: false })
    await settle()
    expect(controls()[1]!.secret).toBeUndefined()
    // Nor is it back on returning to the first relay.
    expect(tunnel.set({ relay: null })).toMatchObject({ secret: false })
    await settle()
    expect(controls()[2]!.secret).toBeUndefined()
    // A change that names the new relay's secret keeps that one.
    expect(tunnel.set({ relay: "http://localhost:9797", secret: "b".repeat(32) })).toMatchObject({
      secret: true,
    })
    await settle()
    expect(controls()[3]!.secret).toBe("b".repeat(32))
    // A change that leaves the relay as it is keeps the secret.
    expect(tunnel.set({ relay: "http://localhost:9797" })).toMatchObject({ secret: true })
    tunnel.close()
  })

  it("keeps a server's secret for the relay it was set for, across restarts", async () => {
    // A server on its own relay (NOVADECK_TUNNEL_URL), its secret set from the CLI.
    const first = scripted()
    first.tunnel.set({ enabled: true, secret: "a".repeat(32) })
    await settle()
    expect(first.controls()[0]!.secret).toBe("a".repeat(32))
    expect(first.records.get()).toMatchObject({ relay: null, secretRelay: relayUrl })
    first.tunnel.close()
    const restarted = (defaultRelay: string, record = first.records.get()!) => {
      const next = scripted(undefined, { defaultRelay })
      next.records.keys(record, record.createdAt)
      next.records.set(record)
      next.tunnel.start()
      return next
    }
    // Started again on the same relay: sent as before.
    const same = restarted(relayUrl)
    await settle()
    expect(same.controls()[0]!.secret).toBe("a".repeat(32))
    same.tunnel.close()
    // Started on another (the variable changed, or was removed): forgotten, never sent.
    const moved = restarted("http://localhost:9797")
    await settle()
    expect(moved.controls()[0]!.secret).toBeUndefined()
    expect(moved.tunnel.settings()).toMatchObject({ secret: false })
    expect(moved.records.get()).toMatchObject({ secret: null, secretRelay: null })
    moved.tunnel.close()
    // A secret with no relay on record is never sent either.
    const unbound = restarted(relayUrl, { ...first.records.get()!, secretRelay: null })
    await settle()
    expect(unbound.controls()[0]!.secret).toBeUndefined()
    expect(unbound.records.get()).toMatchObject({ secret: null, secretRelay: null })
    unbound.tunnel.close()
  })

  it("forgets a secret for another relay with the tunnel off too", () => {
    const off = scripted(undefined, { defaultRelay: "http://localhost:9797" })
    const keys = { slotKey: new Uint8Array(32).fill(1), hostKey: new Uint8Array(32).fill(2) }
    off.records.keys(keys, 1)
    off.records.set({ secret: "a".repeat(32), secretRelay: relayUrl })
    off.tunnel.start()
    expect(off.tunnel.settings()).toMatchObject({ enabled: false, secret: false })
    expect(off.records.get()).toMatchObject({ secret: null, secretRelay: null })
    off.tunnel.close()
  })

  it("never sends a secret the person forgot, the one admitted included", async () => {
    const { tunnel, controls } = scripted()
    tunnel.set({ enabled: true, secret: "a".repeat(32) })
    await settle()
    controls()[0]!.admit()
    expect(tunnel.set({ secret: null })).toMatchObject({ secret: false })
    await settle()
    expect(controls()[1]!.secret).toBeUndefined()
    // Nor on a reconnection.
    controls()[0]!.lose(1006, "")
    await vi.advanceTimersByTimeAsync(60_000)
    expect(
      controls()
        .slice(1)
        .map((control) => control.secret),
    ).not.toContain("a".repeat(32))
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
    control.emit("message", Buffer.from(`open ${token(1)}`), false)
    expect(control.sent).toContain(`busy ${token(1)}`)
    // Not an open, or not a pair token (too long, too short, not base64url): nothing.
    control.emit("message", Buffer.from(`open ${"x".repeat(65)}`), false)
    control.emit("message", Buffer.from("open abc"), false)
    control.emit("message", Buffer.from(`open ${"x".repeat(41)}\r\n`), false)
    control.emit("message", Buffer.from(`hello ${token(2)}`), false)
    expect(control.sent.filter((text) => text.startsWith("busy"))).toHaveLength(1)
    tunnel.close()
  })

  it("dials at most its own rate of opens, and answers busy past it", async () => {
    const { tunnel, controls, opened } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    const control = controls()[0]!
    control.admit()
    for (let n = 0; n < 30; n += 1) control.emit("message", Buffer.from(`open ${token(n)}`), false)
    // A burst of 16; the rest are the relay's to free.
    expect(opened).toHaveLength(16)
    expect(control.sent.filter((text) => text.startsWith("busy"))).toHaveLength(14)
    // 8 a second after it.
    await vi.advanceTimersByTimeAsync(1_000)
    for (let n = 30; n < 50; n += 1) control.emit("message", Buffer.from(`open ${token(n)}`), false)
    expect(opened).toHaveLength(24)
    // A clock set back an hour owes no opens: the next second still brings 8.
    vi.setSystemTime(Date.now() - 60 * 60_000)
    control.emit("message", Buffer.from(`open ${token(50)}`), false)
    vi.setSystemTime(Date.now() + 1_000)
    for (let n = 51; n < 70; n += 1) control.emit("message", Buffer.from(`open ${token(n)}`), false)
    expect(opened).toHaveLength(32)
    tunnel.close()
  })

  it("answers busy where the library throws on an open, and stays up", async () => {
    const { tunnel, controls, throws } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    const control = controls()[0]!
    control.admit()
    throws()
    control.emit("message", Buffer.from(`open ${token(1)}`), false)
    expect(control.sent).toContain(`busy ${token(1)}`)
    expect(tunnel.status()).toMatchObject({ connected: true })
    tunnel.close()
  })

  it.each([
    ["null", () => Response.json(null)],
    ["a list", () => Response.json([])],
    ["fields of the wrong type", () => Response.json({ channels: "1", time: "now", slot: 7 })],
    ["not JSON", () => new Response("<html>")],
    ["longer than 16 KiB", () => Response.json({ mode: "open", pad: "x".repeat(17 * 1024) })],
    [
      "longer than 16 KiB, its length unsaid",
      () =>
        new Response(
          new ReadableStream({
            start(stream) {
              const text = new TextEncoder()
              stream.enqueue(text.encode('{"mode":"open","pad":"'))
              for (let n = 0; n < 32; n += 1) stream.enqueue(text.encode("x".repeat(1024)))
              stream.enqueue(text.encode('"}'))
              stream.close()
            },
          }),
        ),
    ],
  ])("reads a relay answering %s as unreachable, and tries again", async (_, answer) => {
    const { tunnel, relay, controls } = scripted()
    relay.raw = answer
    tunnel.set({ enabled: true })
    await settle()
    expect(controls()).toHaveLength(0)
    expect(tunnel.status()).toMatchObject({ connected: false, reason: "unreachable" })
    // The relay mended: the loop admits on its next try.
    relay.raw = undefined
    await vi.advanceTimersByTimeAsync(1_000)
    await settle()
    expect(controls()).toHaveLength(1)
    tunnel.close()
  })

  it("never takes a relay clock more than five minutes off its own", async () => {
    const { tunnel, relay, controls } = scripted()
    const minute = (socket: FakeSocket) =>
      (JSON.parse(socket.headers["Novadeck-Tunnel-Admit"]!) as { minute: number }).minute
    // A relay an hour ahead, or one whose time no admission can carry.
    relay.version = { time: Date.now() + 60 * 60_000 }
    tunnel.set({ enabled: true })
    await settle()
    expect(minute(controls()[0]!)).toBe(Math.floor(Date.now() / 60_000))
    // Refused for the clock, by a header as far off: tried once more on this computer's own clock,
    // then said.
    controls()[0]!.refuse(401, "clock", 1e20)
    await settle()
    expect(controls()).toHaveLength(2)
    expect(minute(controls()[1]!)).toBe(Math.floor(Date.now() / 60_000))
    controls()[1]!.refuse(401, "clock", 1e20)
    await settle()
    expect(tunnel.status()).toMatchObject({ connected: false, reason: "clock" })
    tunnel.close()
  })

  it("lets go of an admission whose host the library couldn't make, and tries again", async () => {
    const { tunnel, controls, refusals, hosts } = scripted()
    refusals.host = 1
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    expect(controls()[0]!.terminated).toBe(true)
    expect(tunnel.status()).toMatchObject({ connected: false, reason: "reconnecting" })
    await vi.advanceTimersByTimeAsync(1_000)
    await settle()
    controls()[1]!.admit()
    expect(hosts).toHaveLength(1)
    expect(tunnel.status()).toMatchObject({ connected: true })
    tunnel.close()
  })

  it("survives a library that throws making its admission, and tries again", async () => {
    const { tunnel, controls, refusals } = scripted()
    refusals.admission = 1
    tunnel.set({ enabled: true })
    await settle()
    expect(controls()).toHaveLength(0)
    expect(tunnel.status()).toMatchObject({ connected: false, reason: "reconnecting" })
    await vi.advanceTimersByTimeAsync(1_000)
    await settle()
    expect(controls()).toHaveLength(1)
    controls()[0]!.admit()
    expect(tunnel.status()).toMatchObject({ connected: true })
    tunnel.close()
  })

  it("turned off, closes its control socket and every connection, and stays off", async () => {
    const { tunnel, controls, closed } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    tunnel.set({ enabled: false })
    expect(controls()[0]!.closedWith).toEqual([1000, "off"])
    expect(closed.all).toHaveLength(1)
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
    expect(closed.all).toHaveLength(1)
    expect(tunnel.status()).toMatchObject({
      connected: false,
      problem: "Machines is off. Turn it on in Preferences > Machines.",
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
    people.ended!("d".repeat(22), "revoked")
    people.ended!("s".repeat(22), "signed-out")
    // A re-pair's earlier device: its other tabs read replaced, not revoked.
    people.ended!("r".repeat(22), "replaced")
    expect(closed.devices).toEqual([
      ["d".repeat(22), 4002, "revoked"],
      ["s".repeat(22), 4002, "signed-out"],
      ["r".repeat(22), 4008, "replaced"],
    ])
    tunnel.close()
    expect(people.ended).toBeUndefined()
  })

  it("authenticates moved before host teardown and invalidates the old host's pairing code", async () => {
    const { tunnel, controls, hosts, people, host, closed } = scripted()
    const order: string[] = []
    host.closeDevice = (device, code, reason) => {
      expect(controls()[0]!.readyState).toBe(1)
      expect(closed.all).toEqual([])
      expect(host.fencePins).toHaveBeenCalled()
      expect([device, code, reason]).toEqual(["d".repeat(22), 4002, "moved"])
      order.push("moved")
    }
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    const old = hosts[0]!
    const pairing = (await tunnel.invite()).url.split(".").at(-1)!
    const request = {
      code: pairing,
      name: "Phone",
      deviceId: "n".repeat(22),
      publicKey: new Uint8Array(65),
    }
    await old.bootstrap.signIn(request)
    expect(people.codes!.find(pairing)).toBeDefined()
    const control = controls()[0]!
    people.ended!("d".repeat(22), "moved")
    expect(order).toEqual(["moved"])
    expect(await old.bootstrap.signIn(request)).toEqual({ refused: "code" })
    tunnel.reload()
    expect(closed.all).toHaveLength(1)
    expect(control.readyState).toBe(3)
    expect(tunnel.hosting()).toBe("pending")
    expect(await old.bootstrap.signIn(request)).toEqual({ refused: "code" })
    tunnel.close()
  })

  it("notes a phone seen once its bootstrap proof checked out, never on the lookup before", async () => {
    const { tunnel, controls, hosts, people } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    const { bootstrap, onEvent } = hosts[0]!
    const id = "k".repeat(22)
    const devices = (tunnel as unknown as { options: TunnelOptions }).options.devices
    people.key = new Uint8Array(65)
    await bootstrap.device(id)
    expect(devices.admitKey).toHaveBeenCalledWith(id, expect.any(String), { seen: false })
    expect(people.seen).toEqual([])
    onEvent!({ type: "opened", id: 1, mode: "bootstrap", version: 1 })
    onEvent!({ type: "bound", id: 1, deviceId: id })
    expect(people.seen).toEqual([id])
    // A wire connection's device is seen in its key check, not here.
    onEvent!({ type: "opened", id: 2, mode: "wire", version: 1 })
    onEvent!({ type: "bound", id: 2, deviceId: id })
    expect(people.seen).toEqual([id])
    // A bootstrap connection's id, once closed, is no longer one.
    onEvent!({ type: "closed", id: 1, code: 4002, reason: "signed-out", by: "host" })
    onEvent!({ type: "opened", id: 1, mode: "wire", version: 1 })
    onEvent!({ type: "bound", id: 1, deviceId: id })
    expect(people.seen).toEqual([id])
    tunnel.close()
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
    expect(people.binding).toEqual({
      slot: hosts[0]!.slot,
      epoch: "A".repeat(22),
      pairedBy: "5fb9425c-19a7-42d2-b8b5-4588d3a893a8",
    })
    people.signIn = { refused: "known-key" }
    expect(await bootstrap.signIn(request)).toEqual({ refused: "known-key" })
    people.signIn = { refused: "full" }
    expect(await bootstrap.signIn(request)).toMatchObject({
      refused: "refused",
      words: expect.stringMatching(/devices; sign one out first/),
    })
    // A device unknown to this computer, and one signing itself out.
    expect(await bootstrap.device("u".repeat(22))).toEqual({ refused: "unknown" })
    expect(people.seen).toEqual([])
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
    // 4001, never 1001: the phone backs off and comes back once the runner is up.
    expect(close).toHaveBeenCalledWith(4001, "starting")
    tunnel.close()
  })

  it("forgets every phone: new keys and slot, every key signed out, links spent", async () => {
    const { tunnel, controls, people, hosts } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    const before = tunnel.status()
    const code = (await tunnel.invite()).url.split(".").at(-1)!
    const request = { code, name: "Pixel", deviceId: "k".repeat(22), publicKey: new Uint8Array(65) }
    await hosts[0]!.bootstrap.signIn(request)
    expect(people.codes!.find(code)).toBeDefined()
    expect(tunnel.forget()).toBe(2)
    expect(people.revoked.at(-1)).toBeNull()
    const after = tunnel.status()
    expect(after.slot).not.toBe(before.slot)
    expect(after.origin).not.toBe(before.origin)
    // The old control socket ends and the new slot is admitted.
    expect(controls()[0]!.closedWith?.[0]).toBe(1000)
    await settle()
    expect(controls()).toHaveLength(2)
    expect(controls()[1]!.url).toContain(after.slot)
    // The link made before is spent.
    controls()[1]!.admit()
    await hosts.at(-1)!.bootstrap.signIn(request)
    expect(people.codes!.find(code)).toBeUndefined()
    // A delayed callback from the previous host can't spend a fresh code on its old binding.
    const fresh = (await tunnel.invite()).url.split(".").at(-1)!
    people.signIn = { device: request.deviceId }
    expect(await hosts[0]!.bootstrap.signIn({ ...request, code: fresh })).toEqual({
      refused: "code",
    })
    expect(await hosts.at(-1)!.bootstrap.signIn({ ...request, code: fresh })).toEqual({ ok: true })
    expect(people.binding?.slot).toBe(after.slot)
    tunnel.close()
  })

  it("keeps one pairing code good at a time: a new one ends the one before it", async () => {
    const { tunnel, controls, people, hosts } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    const codeOf = async () => (await tunnel.invite()).url.split(".").at(-1)!
    const first = await codeOf()
    const second = await codeOf()
    const request = { name: "Pixel", deviceId: "k".repeat(22), publicKey: new Uint8Array(65) }
    // The sign-in core is handed the tunnel's codes: only the newest is good.
    await hosts[0]!.bootstrap.signIn({ ...request, code: first })
    expect(people.codes!.find(first)).toBeUndefined()
    expect(people.codes!.find(second)).toBeDefined()
    tunnel.close()
  })

  it("forgets while off, and stays off", async () => {
    const { tunnel, controls, people } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    tunnel.set({ enabled: false })
    expect(tunnel.forget()).toBe(2)
    expect(people.revoked).toEqual([null])
    await settle()
    expect(controls()).toHaveLength(1)
    // Never turned on: nothing to forget.
    expect(scripted().tunnel.forget()).toBe(0)
  })

  it("signs out the old relay's phones only once a new relay admits it", async () => {
    const { tunnel, controls, people } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    // Admitted on its own relay: phones of any other origin go, as a relay change left them.
    expect(people.revoked).toEqual([tunnel.status().origin])
    tunnel.set({ relay: "http://localhost:9797" })
    await settle()
    expect(people.revoked).toHaveLength(1)
    expect(controls()[0]!.closedWith?.[0]).toBe(1000)
    controls()[1]!.admit()
    expect(people.revoked).toEqual([expect.any(String), tunnel.status().origin])
    expect(tunnel.status().origin).toMatch(/^http:\/\/[a-z2-7]{26}\.localhost:9797$/)
    tunnel.close()
  })

  describe("on a relay that serves one computer at a time", () => {
    it("binds a relay that serves none, at the relay's own origin", async () => {
      const { tunnel, controls, relay } = scripted()
      relay.layout = "single"
      tunnel.set({ enabled: true })
      await settle()
      expect(tunnel.status()).toMatchObject({ origin: relayUrl, binding: "none" })
      expect(controls()[0]!.url).toBe("ws://localhost:8787/v1/host")
      expect(controls()[0]!.rebind).toBeUndefined()
      controls()[0]!.admit()
      expect(tunnel.status()).toMatchObject({ connected: true, binding: "this" })
      relay.bound = tunnel.status().slot
      const link = await tunnel.invite()
      expect(link.url).toMatch(/^http:\/\/localhost:8787\/#t1\./)
      tunnel.close()
    })

    it("says it serves another computer, and takes it over when the person asks", async () => {
      const { tunnel, controls, relay, records } = scripted()
      relay.layout = "single"
      relay.bound = "b".repeat(26)
      tunnel.set({ enabled: true })
      await settle()
      expect(tunnel.status().binding).toBe("other")
      controls()[0]!.refuse(403, "not-this-relay")
      await settle()
      expect(tunnel.status()).toMatchObject({
        binding: "other",
        problem: "This relay serves another computer.",
      })
      await expect(tunnel.invite()).rejects.toThrow(/another computer/)
      // No quick retries: the next try is on the state's schedule.
      await vi.advanceTimersByTimeAsync(60_000)
      expect(controls()).toHaveLength(1)
      tunnel.set({ rebind: true })
      await settle()
      expect(controls()[1]!.rebind).toEqual({ expected: "b".repeat(26) })
      expect(records.get()!.rebind).toEqual({ from: null })
      controls()[1]!.admit()
      expect(records.get()!.rebind).toBeNull()
      expect(tunnel.status()).toMatchObject({ binding: "this", connected: true })
      tunnel.close()
    })

    it("drops a rebind another computer beat, and says so", async () => {
      const { tunnel, controls, relay, records } = scripted()
      relay.layout = "single"
      relay.bound = "b".repeat(26)
      tunnel.set({ enabled: true, rebind: true })
      await settle()
      controls()[0]!.refuse(409, "conflict")
      expect(records.get()!.rebind).toBeNull()
      expect(tunnel.status()).toMatchObject({
        binding: "other",
        problem: "Another computer took this relay first.",
      })
      tunnel.close()
    })

    it("hears that another computer took it over", async () => {
      const { tunnel, controls, relay } = scripted()
      relay.layout = "single"
      tunnel.set({ enabled: true })
      await settle()
      controls()[0]!.admit()
      controls()[0]!.lose(4003, "rebound")
      expect(tunnel.status()).toMatchObject({ binding: "other", connected: false })
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(controls()).toHaveLength(1)
      tunnel.close()
    })

    it("moves the relay to the new slot after Forget, from the old one", async () => {
      const { tunnel, controls, relay, records } = scripted()
      relay.layout = "single"
      tunnel.set({ enabled: true })
      await settle()
      controls()[0]!.admit()
      const old = tunnel.status().slot
      relay.bound = old
      tunnel.forget()
      expect(records.get()!.rebind).toEqual({ from: old })
      await settle()
      // The relay serves the old slot still: this computer's, under its old key.
      expect(tunnel.status().binding).toBe("this")
      expect(controls()[1]!.rebind).toEqual({ expected: old })
      controls()[1]!.admit()
      expect(records.get()!.rebind).toBeNull()
      tunnel.close()
    })

    it("keeps the first slot to move from across two Forgets before the relay admits", async () => {
      const { tunnel, controls, relay, records } = scripted()
      relay.layout = "single"
      tunnel.set({ enabled: true })
      await settle()
      controls()[0]!.admit()
      const old = tunnel.status().slot
      relay.bound = old
      tunnel.set({ enabled: false })
      tunnel.forget()
      tunnel.forget()
      expect(records.get()!.rebind).toEqual({ from: old })
      tunnel.set({ enabled: true })
      await settle()
      expect(controls()[1]!.rebind).toEqual({ expected: old })
      tunnel.close()
    })

    it("binds a relay that serves none after Forget plainly, with nothing to take over", async () => {
      const { tunnel, controls, relay, records } = scripted()
      relay.layout = "single"
      relay.version = "down"
      tunnel.set({ enabled: true })
      await settle()
      tunnel.forget()
      expect(records.get()!.rebind).not.toBeNull()
      relay.version = {}
      await vi.advanceTimersByTimeAsync(60_000)
      await settle()
      expect(records.get()!.rebind).not.toBeNull()
      expect(controls().at(-1)!.rebind).toBeUndefined()
      controls().at(-1)!.admit()
      expect(records.get()!.rebind).toBeNull()
      tunnel.close()
    })

    it("never carries a takeover asked of one relay to another", async () => {
      const { tunnel, controls, relay, records } = scripted()
      relay.layout = "single"
      relay.bound = "b".repeat(26)
      tunnel.set({ enabled: true, rebind: true })
      await settle()
      controls()[0]!.refuse(403, "secret")
      // Another relay, serving another computer: asked nothing of.
      relay.bound = "c".repeat(26)
      tunnel.set({ relay: "http://localhost:9797" })
      expect(records.get()!.rebind).toBeNull()
      await settle()
      expect(controls().at(-1)!.url).toBe("ws://localhost:9797/v1/host")
      expect(controls().at(-1)!.rebind).toBeUndefined()
      expect(tunnel.status().binding).toBe("other")
      tunnel.close()
    })

    it("tries no new secret before it has read the relay's layout", async () => {
      const { tunnel, controls, relay } = scripted()
      relay.layout = "single"
      relay.version = "down"
      tunnel.set({ enabled: true })
      await settle()
      tunnel.set({ secret: "s".repeat(32) })
      await settle()
      expect(controls()).toHaveLength(0)
      tunnel.close()
    })
  })

  it("reads a relay as one with an address per computer only by its own word", async () => {
    const { tunnel, controls, relay } = scripted()
    relay.plain404 = true
    tunnel.set({ enabled: true })
    await settle()
    expect(controls()).toHaveLength(0)
    expect(tunnel.status()).toMatchObject({ relayState: "unknown", origin: null })
    relay.plain404 = false
    await vi.advanceTimersByTimeAsync(60_000)
    await settle()
    expect(controls()).toHaveLength(1)
    expect(controls()[0]!.url).toMatch(/^ws:\/\/[a-z2-7]{26}\.localhost:8787\/v1\/host$/)
    tunnel.close()
  })

  it("takes nothing over on a relay that gives each computer its own address, nor while off", async () => {
    const { tunnel, controls } = scripted()
    expect(() => tunnel.set({ rebind: true })).toThrow(/Start pairing/)
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    expect(() => tunnel.set({ rebind: true })).toThrow(/its own address/)
    tunnel.close()
  })
  describe("stopped while an admission is under way", () => {
    it("lets go of a socket admitted after it was turned off", async () => {
      const { tunnel, controls, hosts } = scripted()
      tunnel.set({ enabled: true })
      await settle()
      tunnel.set({ enabled: false })
      expect(controls()[0]!.terminated).toBe(true)
      controls()[0]!.admit()
      expect(controls()[0]!.closedWith).toEqual([1000, "off"])
      expect(tunnel.status()).toMatchObject({ enabled: false, connected: false })
      expect(hosts).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(controls()[0]!.sent).toEqual([])
    })

    it("lets go of it when Machines goes off, or the runner closes", async () => {
      for (const end of ["suspend", "close"] as const) {
        const { tunnel, controls, hosts, machines } = scripted()
        tunnel.set({ enabled: true })
        // eslint-disable-next-line no-await-in-loop -- One case at a time.
        await settle()
        machines.on = false
        tunnel[end]()
        controls()[0]!.admit()
        expect(tunnel.status().connected).toBe(false)
        expect(hosts).toHaveLength(0)
        tunnel.close()
      }
    })

    it("dials nothing when Machines goes off while it reads the relay", async () => {
      const { tunnel, controls, machines } = scripted()
      tunnel.set({ enabled: true })
      machines.on = false
      tunnel.suspend()
      await settle()
      expect(controls()).toHaveLength(0)
      tunnel.close()
    })

    it("keeps one control socket when the relay changes under a pending admission", async () => {
      const { tunnel, controls } = scripted()
      tunnel.set({ enabled: true })
      await settle()
      tunnel.set({ relay: "http://localhost:9797" })
      await settle()
      controls()[1]!.admit()
      // The first relay's late answer is let go, not made the control socket.
      controls()[0]!.admit()
      expect(controls()[0]!.closedWith).toEqual([1000, "off"])
      expect(controls()[1]!.closedWith).toBeUndefined()
      expect(tunnel.status().origin).toMatch(/:9797$/)
      tunnel.close()
    })
  })

  it("is admitted again once an unconfigured relay is set up, though a check failed between", async () => {
    const { tunnel, relay, controls } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.refuse(503, "unconfigured")
    await settle()
    relay.state = "down"
    await tunnel.checkRelay()
    expect(tunnel.status().relayState).toBe("unknown")
    relay.state = {}
    await tunnel.checkRelay()
    await settle()
    expect(controls()).toHaveLength(2)
    tunnel.close()
  })

  it("reconnects when the relay stops answering its pings", async () => {
    const { tunnel, controls } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    controls()[0]!.answers = false
    await vi.advanceTimersByTimeAsync(60_000)
    expect(controls()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(controls()[0]!.terminated).toBe(true)
    await vi.advanceTimersByTimeAsync(3_000)
    await settle()
    expect(controls()).toHaveLength(2)
    tunnel.close()
  })

  it("backs off further each time a relay closes it soon after admitting it", async () => {
    const { tunnel, controls } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    for (let i = 0; i < 6; i += 1) {
      controls()[i]!.admit()
      controls()[i]!.lose(1011)
      // eslint-disable-next-line no-await-in-loop -- Each failure waits its own backoff.
      await vi.advanceTimersByTimeAsync(50_000)
      // eslint-disable-next-line no-await-in-loop -- As above.
      await settle()
    }
    controls()[6]!.admit()
    controls()[6]!.lose(1011)
    // The seventh waits 8 s at least (250 ms doubled six times, less half).
    await vi.advanceTimersByTimeAsync(7_500)
    await settle()
    expect(controls()).toHaveLength(7)
    tunnel.close()
  })

  it("takes plain http only for a relay on this computer", () => {
    const { tunnel } = scripted()
    expect(() => tunnel.set({ relay: "http://relay.example.com" })).toThrow(/https/)
    expect(() => tunnel.set({ relay: "http://127.0.0.1:8787" })).not.toThrow()
  })

  it("makes no pairing link before the relay admits it, nor while Machines is off", async () => {
    const { tunnel, controls, machines } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    await expect(tunnel.invite()).rejects.toThrow(/isn't connected/)
    controls()[0]!.admit()
    machines.on = false
    await expect(tunnel.invite()).rejects.toThrow(/Machines/)
    tunnel.close()
  })

  it("gives a phone this runner's web build for its slot, and says so where there's none", async () => {
    const folder = mkdtempSync(join(tmpdir(), "novadeck-tunnel-web-"))
    try {
      writeFileSync(
        join(folder, "index.html"),
        `<html><head><meta http-equiv="Content-Security-Policy" content="default-src 'self'" /></head></html>`,
      )
      const { tunnel, controls, hosts } = scripted(folder)
      tunnel.set({ enabled: true })
      await settle()
      controls()[0]!.admit()
      const { bootstrap, origin } = hosts[0]!
      // A library from before signed builds is given no handler for them.
      expect(bootstrap.signed).toBeUndefined()
      const manifest = await bootstrap.manifest("k".repeat(22))
      expect(manifest.files.map((file) => file.path)).toEqual(["index.html"])
      const index = Buffer.from((await bootstrap.file("k".repeat(22), "index.html"))!).toString()
      expect(index).toContain(`connect-src ${origin} `)
      expect(await bootstrap.file("k".repeat(22), "missing.js")).toBeUndefined()
      tunnel.close()
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
    const { tunnel, controls, hosts } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    await expect(
      Promise.resolve().then(() => hosts[0]!.bootstrap.manifest("k".repeat(22))),
    ).rejects.toThrow(/no app/)
    tunnel.close()
  })

  // A folder that comes with its build's statement, as every built page does.
  const stated = async () => {
    const root = mkdtempSync(join(tmpdir(), "novadeck-tunnel-build-"))
    const folder = join(root, "web")
    mkdirSync(join(folder, "assets"), { recursive: true })
    writeFileSync(
      join(folder, "index.html"),
      `<html><head><meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src 'self' ws:" /></head></html>`,
    )
    writeFileSync(join(folder, "assets", "app.js"), "console.log(1)")
    const build = await writeBuild(folder, { version: "1.2.3", commit: "a".repeat(40) })
    return { root, folder, build }
  }

  it("gives a phone the build its files state, byte for byte, and each file by that build", async () => {
    const { root, folder, build } = await stated()
    try {
      writeFileSync(join(root, "build.sig"), Buffer.alloc(64, 7))
      const { tunnel, controls, hosts } = scripted(folder, { signed: true })
      tunnel.set({ enabled: true })
      await settle()
      controls()[0]!.admit()
      const { bootstrap, origin } = hosts[0]!
      const device = "k".repeat(22)
      const signed = await bootstrap.signed!(device)
      expect(Buffer.from(signed.statement)).toEqual(readFileSync(join(root, "build.statement")))
      expect(Buffer.from(signed.manifest)).toEqual(readFileSync(join(root, "build.manifest")))
      expect(Buffer.from(signed.signature!)).toEqual(Buffer.alloc(64, 7))
      // Each file by the build that answer named: the index in the form made when it was built,
      // the same for every slot.
      const index = Buffer.from((await bootstrap.file(device, "index.html", build.id))!)
      expect(index).toEqual(readFileSync(join(folder, "index.tunnel.html")))
      expect(index.toString()).toContain("connect-src 'self' wss:")
      expect(index.toString()).not.toContain(origin)
      expect(
        Buffer.from((await bootstrap.file(device, "assets/app.js", build.id))!).toString(),
      ).toBe("console.log(1)")
      expect(await bootstrap.file(device, "missing.js", build.id)).toBeUndefined()
      expect(await bootstrap.file(device, "index.tunnel.html", build.id)).toBeUndefined()
      expect(await bootstrap.file(device, "index.html", "0".repeat(64))).toBeUndefined()
      // The old form is still answered, made for this slot, to a phone that asks for it.
      const manifest = await bootstrap.manifest(device)
      expect(manifest.files.map((file) => file.path)).toEqual(["assets/app.js", "index.html"])
      expect(Buffer.from((await bootstrap.file(device, "index.html"))!).toString()).toContain(
        `connect-src ${origin} `,
      )
      expect(tunnel.status().problem).toBeUndefined()
      tunnel.close()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  const changed =
    "Phones can't load Novadeck from this computer until it is installed again, or its page built again: the page isn't the build it came with."

  it("says on the computer that its files have changed, once it's turned on and when a phone asks", async () => {
    const { root, folder } = await stated()
    try {
      writeFileSync(join(folder, "assets", "app.js"), "console.log(2) // not the build's")
      const { tunnel, controls, hosts } = scripted(folder, { signed: true })
      expect(tunnel.status().problem).toBeUndefined()
      tunnel.set({ enabled: true })
      await settle()
      controls()[0]!.admit()
      const wrong = {
        connected: true,
        reason: "refused",
        problem: `${changed} assets/app.js isn't the file this build was made with.`,
      }
      // Checked as it was turned on, before any phone asked.
      await vi.waitFor(() => expect(tunnel.status()).toMatchObject(wrong))
      const { bootstrap } = hosts[0]!
      const device = "k".repeat(22)
      // The phone reads only that its call failed, and is offered no older form in its place.
      await expect(bootstrap.signed!(device)).rejects.toThrow("isn't the build it states")
      // Put right where it lies: seen when the next phone asks.
      writeFileSync(join(folder, "assets", "app.js"), "console.log(1)")
      expect((await bootstrap.signed!(device)).statement).toEqual(
        new Uint8Array(readFileSync(join(root, "build.statement"))),
      )
      expect(tunnel.status().problem).toBeUndefined()
      writeFileSync(join(folder, "assets", "app.js"), "console.log(3) // changed again")
      await expect(bootstrap.signed!(device)).rejects.toThrow()
      expect(tunnel.status()).toMatchObject(wrong)
      // Off, it says nothing; on again, it reads the folder afresh, and says what it finds.
      tunnel.set({ enabled: false })
      expect(tunnel.status().problem).toBeUndefined()
      writeFileSync(join(folder, "assets", "app.js"), "console.log(1)")
      tunnel.set({ enabled: true })
      await settle()
      controls().at(-1)!.admit()
      await expect(hosts.at(-1)!.bootstrap.signed!(device)).resolves.toBeDefined()
      expect(tunnel.status().problem).toBeUndefined()
      tunnel.set({ enabled: false })
      unlinkSync(join(root, "build.statement"))
      tunnel.set({ enabled: true })
      await settle()
      controls().at(-1)!.admit()
      // A folder with no statement of its build is no older kind of page: it is said too.
      await vi.waitFor(() =>
        expect(tunnel.status()).toMatchObject({
          reason: "refused",
          problem: `${changed} There's no build.statement beside ${folder}.`,
        }),
      )
      await expect(hosts.at(-1)!.bootstrap.signed!(device)).rejects.toThrow()
      tunnel.close()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("looks at the folder, without reading it, when it starts with the tunnel on", async () => {
    const { root, folder } = await stated()
    try {
      const { tunnel, controls, hosts, records } = scripted(folder, { signed: true })
      tunnel.set({ enabled: true })
      await settle()
      controls()[0]!.admit()
      // The check made at turning on is over, and found the folder right.
      await hosts[0]!.bootstrap.signed!("k".repeat(22))
      expect(tunnel.status().problem).toBeUndefined()
      // As an update that broke off leaves it, found at the next start.
      unlinkSync(join(folder, "assets", "app.js"))
      expect(records.get()!.enabled).toBe(true)
      tunnel.start()
      await vi.waitFor(() =>
        expect(tunnel.status().problem).toBe(`${changed} The web build has no assets/app.js.`),
      )
      tunnel.close()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  // A check reads every file, and takes its time; what is found while it reads is newer than
  // what it read. One that began before a file went, and ends after that was said, leaves it said.
  it("keeps what it found of the folder, though a check that began earlier ends well", async () => {
    const { root, folder } = await stated()
    try {
      const { tunnel, controls } = scripted(folder, { signed: true })
      const real = vi.mocked(buildFiles).getMockImplementation()!
      let ended = false
      // The check made at turning on: its files read, then the folder changes and the runner
      // starts again, all before the check is over.
      vi.mocked(buildFiles).mockImplementationOnce(async (web, build) => {
        const files = await real(web, build)
        unlinkSync(join(folder, "assets", "app.js"))
        tunnel.start()
        await vi.waitFor(() =>
          expect(tunnel.status().problem).toBe(`${changed} The web build has no assets/app.js.`),
        )
        ended = true
        return files
      })
      tunnel.set({ enabled: true })
      await settle()
      controls()[0]!.admit()
      await vi.waitFor(() => expect(ended).toBe(true))
      await settle()
      await readBuild(folder)
      await settle()
      expect(tunnel.status().problem).toBe(`${changed} The web build has no assets/app.js.`)
      tunnel.close()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  // A library from before signed builds (0.1.0) never asks for the signed build:
  // phones load the older form, made from the folder as it is, so nothing is checked or said.
  it("checks nothing, and says nothing, with a library that never asks for the signed build", async () => {
    const { root, folder } = await stated()
    try {
      writeFileSync(join(folder, "assets", "app.js"), "console.log(2) // not the build's")
      const { tunnel, controls, hosts } = scripted(folder)
      tunnel.set({ enabled: true })
      await settle()
      controls()[0]!.admit()
      const { bootstrap } = hosts[0]!
      expect(bootstrap.signed).toBeUndefined()
      const manifest = await bootstrap.manifest("k".repeat(22))
      expect(manifest.files.map((file) => file.path)).toEqual(["assets/app.js", "index.html"])
      tunnel.start()
      await settle()
      controls().at(-1)!.admit()
      // Time enough for a check to have read the folder, had one been made.
      await readBuild(folder)
      await settle()
      expect(tunnel.status()).toMatchObject({ connected: true })
      expect(tunnel.status().problem).toBeUndefined()
      tunnel.close()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("closes phones as offline, never 1001, when it stops, restarts or the runner closes", async () => {
    const { tunnel, controls, closed } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    // A restart (a new secret's relay, Machines back on) and the runner's close.
    tunnel.start()
    await settle()
    controls()[1]!.admit()
    tunnel.close()
    expect(closed.all).toEqual([
      [4000, "restart"],
      [4000, "closing"],
    ])
  })

  it("closes phones on purpose (1001) only when the person turns it off", async () => {
    const { tunnel, controls, closed, machines } = scripted()
    tunnel.set({ enabled: true })
    await settle()
    controls()[0]!.admit()
    machines.on = false
    tunnel.suspend()
    machines.on = true
    tunnel.start()
    await settle()
    controls()[1]!.admit()
    tunnel.set({ enabled: false })
    expect(closed.all).toEqual([
      [1001, "off"],
      [1001, "off"],
    ])
    tunnel.close()
  })
})

describe("what the UI follows (revision 47)", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("says whether this build can open the tunnel, with it off too", async () => {
    const without = scripted(undefined, { library: false })
    await settle()
    expect(without.tunnel.status()).toMatchObject({
      enabled: false,
      library: "missing",
      reason: "no-library",
      problem: "This build of Novadeck can't reach a relay.",
    })
    // On, it still says the library, before anything the relay answers.
    without.tunnel.set({ enabled: true })
    await settle()
    expect(without.tunnel.status()).toMatchObject({ library: "missing", reason: "no-library" })
    without.tunnel.close()
    const { tunnel } = scripted()
    await settle()
    const status = tunnel.status()
    expect(status.library).toBe("present")
    expect(status.reason).toBeUndefined()
    expect(status.problem).toBeUndefined()
    tunnel.close()
  })

  it("says Machines off as its reason, whether the tunnel is on or off", async () => {
    const { tunnel, machines } = scripted()
    await settle()
    machines.on = false
    tunnel.suspend()
    expect(tunnel.status()).toMatchObject({ enabled: false, reason: "machines-off" })
    tunnel.set({ enabled: true })
    expect(tunnel.status()).toMatchObject({
      enabled: true,
      connected: false,
      reason: "machines-off",
      problem: "Machines is off. Turn it on in Preferences > Machines.",
    })
    tunnel.close()
  })

  it("gives each problem its kind beside its words", async () => {
    const { tunnel, relay, controls } = scripted()
    relay.version = "down"
    tunnel.set({ enabled: true })
    await settle()
    expect(tunnel.status()).toMatchObject({
      reason: "unreachable",
      problem: "Novadeck can't reach the relay.",
    })
    relay.version = {}
    await vi.advanceTimersByTimeAsync(60_000)
    await settle()
    controls().at(-1)!.refuse(403, "strange")
    expect(tunnel.status()).toMatchObject({
      reason: "refused",
      problem: "The relay refused this computer (strange).",
    })
    tunnel.set({ enabled: false })
    tunnel.set({ enabled: true })
    await settle()
    controls().at(-1)!.admit()
    expect(tunnel.status().reason).toBeUndefined()
    controls().at(-1)!.lose(4004, "replaced")
    expect(tunnel.status()).toMatchObject({ connected: false, reason: "replaced" })
    tunnel.set({ enabled: false })
    relay.version = { drained: true }
    tunnel.set({ enabled: true })
    await settle()
    expect(tunnel.status()).toMatchObject({ reason: "paused", problem: "The relay is paused." })
    tunnel.close()
  })

  it("says which side needs an update where the relay shares no channel version", async () => {
    const newer = scripted()
    newer.relay.version = { channels: [3] }
    newer.tunnel.set({ enabled: true })
    await settle()
    newer.controls()[0]!.admit()
    expect(newer.tunnel.status()).toMatchObject({ connected: true, reason: "update-novadeck" })
    // A pairing link is refused in the same words.
    await expect(newer.tunnel.invite()).rejects.toThrow(
      "Update Novadeck on this computer to pair phones through this relay.",
    )
    newer.tunnel.close()
    // Empty channel lists fail discovery before any control upgrade.
    const none = scripted()
    none.relay.version = { channels: [] }
    none.tunnel.set({ enabled: true })
    await settle()
    expect(none.controls()).toHaveLength(0)
    expect(none.tunnel.status()).toMatchObject({ connected: false, reason: "unreachable" })
    none.tunnel.close()
    // Versions that interleave: the library calls it this build's to update (`update-host`), and
    // so does the status.
    const mixed = scripted()
    mixed.relay.version = { channels: [1, 3] }
    Object.assign(mixed.link, { channelVersions: [1, 3] })
    mixed.tunnel.set({ enabled: true })
    await settle()
    mixed.controls()[0]!.admit()
    expect(mixed.tunnel.status()).toMatchObject({ reason: "update-novadeck" })
    mixed.tunnel.close()
    const older = scripted()
    // This build speaks 2 and 3 and accepts nothing older; the relay's loader speaks 1.
    older.relay.version = { channels: [1] }
    older.tunnel.set({ enabled: true })
    await settle()
    older.controls()[0]!.admit()
    expect(older.tunnel.status()).toMatchObject({ connected: true, reason: "update-relay" })
    await expect(older.tunnel.invite()).rejects.toThrow(
      "This relay needs an update before phones can pair through it.",
    )
    older.tunnel.close()
  })

  it("tells its status, then each change once, and ends when the call does", async () => {
    const { tunnel, controls, people, hosts } = scripted()
    await settle()
    const ending = new AbortController()
    const watching = tunnel.watch(ending.signal)
    expect((await watching.next()).value).toMatchObject({ enabled: false, connected: false })
    let next = watching.next()
    tunnel.set({ enabled: true })
    await settle()
    await vi.advanceTimersByTimeAsync(100)
    expect((await next).value).toMatchObject({ enabled: true })
    // Admitted: one status for the changes made together.
    next = watching.next()
    controls()[0]!.admit()
    await vi.advanceTimersByTimeAsync(100)
    expect((await next).value).toMatchObject({ enabled: true, connected: true, relayState: "ok" })
    // ...and only that one, nor any for a change that leaves the status as it was.
    let told = false
    next = watching.next()
    void next.then(() => (told = true))
    tunnel.set({})
    await vi.advanceTimersByTimeAsync(1_000)
    expect(told).toBe(false)
    // A phone pairs, then is signed out.
    people.list = [{ id: "d1", origin: tunnel.status().origin }]
    people.signIn = { device: { id: "d1" } }
    await hosts[0]!.bootstrap.signIn({
      code: "c",
      name: "Pixel",
      deviceId: "d1",
      publicKey: new Uint8Array(65),
    })
    await vi.advanceTimersByTimeAsync(100)
    expect((await next).value).toMatchObject({ phones: 1 })
    next = watching.next()
    people.list = []
    people.ended?.("d1", "revoked")
    await vi.advanceTimersByTimeAsync(100)
    expect((await next).value).toMatchObject({ phones: 0 })
    // The runner closes: told at once how it stands then.
    next = watching.next()
    tunnel.close()
    expect((await next).value).toMatchObject({ connected: false })
    next = watching.next()
    ending.abort()
    expect(await next).toEqual({ done: true, value: undefined })
  })
})

describe("a wire connection's key proof", () => {
  const device = { id: "k".repeat(22), name: "Pixel" }
  const proof = { deviceId: device.id, publicKey: new Uint8Array(65) }
  const devicesAnswering = (verdict: unknown) => ({
    keyOf: () => new Uint8Array(65),
    admitKey: vi.fn<() => never>(() => verdict as never),
  })
  const connection = (checked: typeof proof | null, bound = true) => ({
    checkToken: () => checked,
    bind: vi.fn<() => boolean>(() => bound),
  })
  const origin = "https://slot.novadeck.link"

  it("admits a key device proved on the channel, bound to the connection", () => {
    const devices = devicesAnswering({ device })
    const wire = connection(proof)
    expect(keyVerdict(devices, wire, origin, "k1.token")).toEqual({ device })
    expect(devices.admitKey).toHaveBeenCalledWith(device.id, origin)
    expect(wire.bind).toHaveBeenCalledWith(proof)
  })

  it("refuses no token, a proof that fails, and never answers the owner", () => {
    expect(keyVerdict(devicesAnswering({ device }), connection(proof), origin, undefined)).toBe(
      false,
    )
    expect(keyVerdict(devicesAnswering({ device }), connection(null), origin, "k1.bad")).toBe(false)
    expect(keyVerdict(devicesAnswering(true), connection(proof), origin, "k1.token")).not.toBe(true)
  })

  it("passes on the device's refusal, and refuses one the library won't bind", () => {
    const refused = { refused: "revoked" }
    const wire = connection(proof)
    expect(keyVerdict(devicesAnswering(refused), wire, origin, "k1.token")).toEqual(refused)
    expect(wire.bind).not.toHaveBeenCalled()
    expect(keyVerdict(devicesAnswering(false), connection(proof), origin, "k1.token")).toBe(false)
    expect(
      keyVerdict(devicesAnswering({ device }), connection(proof, false), origin, "k1.token"),
    ).toEqual({ refused: "device-limit" })
  })
})

import { createHash, createPublicKey, randomBytes, randomUUID, verify } from "node:crypto"

import { WebSocket, WebSocketServer } from "ws"

import { describe, expect, it } from "../test.js"
import type { Resources } from "../testing/resources.js"
import { hostKeyOf, knockOf, newKeys, slotKeyOf, slotOf } from "./keys.js"
import {
  loadLink,
  type Link,
  type LinkHost,
  type LinkHostOptions,
  type LinkPinSet,
  type LinkWebSocket,
} from "./link.js"

// The released guest still offers channel 1. This test negotiates channel 2 directly
// with the handshake implementation in the same pinned package as the host.
type GuestSocket = {
  onOpen(listener: () => void): void
  onText(listener: (text: string) => void): void
  onBinary(listener: (bytes: Uint8Array) => void): void
  onClose(listener: (closed: { code: number; reason: string }) => void): void
  markReady(): void
  sendText(text: string): void
  sendBinary(bytes: Uint8Array): void
}

type Established = {
  readonly version: number
  readonly handshakeHash: Uint8Array
  readonly transport: {
    readonly send: { seal(bytes: Uint8Array): Uint8Array }
    readonly receive: { open(bytes: Uint8Array): Uint8Array }
  }
}

const runtime = async () => {
  const host = import.meta.resolve("@novadeck/link-client/host")
  const module = (name: string) => import(new URL(`../${name}`, host).href)
  const [relay, handshake] = await Promise.all([module("relay.js"), module("handshake.js")])
  return {
    socket: (socket: WebSocket): GuestSocket => new relay.RelaySocket(socket) as GuestSocket,
    initiate: (
      socket: GuestSocket,
      options: {
        hostKey: Uint8Array
        slot: string
        origin: string
        versions: readonly number[]
      },
    ): Promise<Established> =>
      handshake.initiate(socket, {
        ...options,
        oldestSafe: 1,
        clock: relay.realClock,
        timeoutMs: 5_000,
      }) as Promise<Established>,
  }
}

/** A local splice with actual WebSockets; no discovery or admission policy is simulated. */
const splice = async (
  link: Link,
  options: Omit<LinkHostOptions, "dataUrl" | "dial">,
  resources: Resources,
) => {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" })
  await new Promise<void>((done) => server.once("listening", done))
  resources.defer(
    () =>
      new Promise<void>((done) => {
        for (const socket of server.clients) socket.terminate()
        server.close(() => done())
      }),
  )
  const { port } = server.address() as { port: number }
  const url = `ws://127.0.0.1:${port}`
  const waiting = new Map<string, WebSocket>()
  const dials: string[] = []
  let host: LinkHost
  server.on("connection", (socket, request) => {
    if (request.url === "/r2/data") {
      dials.push(request.url)
      const token = request.headers["novadeck-tunnel-pair"]
      const guest = typeof token === "string" ? waiting.get(token) : undefined
      if (guest === undefined) {
        socket.close(4006, "unknown-pair")
        return
      }
      waiting.delete(token as string)
      socket.on("message", (data, binary) => {
        if (binary && guest.readyState === WebSocket.OPEN) guest.send(data, { binary: true })
      })
      guest.on("message", (data, binary) => {
        if (binary && socket.readyState === WebSocket.OPEN) socket.send(data, { binary: true })
      })
      for (const [one, other] of [
        [socket, guest],
        [guest, socket],
      ] as const)
        one.once("close", (code, reason) => {
          if (other.readyState === WebSocket.OPEN)
            other.close(code === 1005 ? 1000 : code, reason.toString())
        })
      socket.send("ready rate=10485760 burst=10485760 cap=10485760")
      guest.send(
        `ready host=${Buffer.from(knockOf(options.hostKey.publicKey)).toString("base64url")} rate=10485760 burst=10485760 cap=10485760`,
      )
      return
    }
    socket.on("message", (data, binary) => {
      if (binary || !data.toString().startsWith("open ")) return
      const token = randomBytes(16).toString("base64url")
      waiting.set(token, socket)
      host.open(token)
    })
  })
  host = link.createHost({
    ...options,
    dataUrl: `${url}/r2/data`,
    dial: (address, headers) =>
      new WebSocket(address, { headers, perMessageDeflate: false }) as unknown as LinkWebSocket,
  })
  resources.defer(() => host.closeAll())
  return { host, url: `${url}/r2/guest`, dials }
}

const guest = async (
  code: Awaited<ReturnType<typeof runtime>>,
  url: string,
  options: { hostKey: Uint8Array; slot: string; origin: string; versions: readonly number[] },
  resources: Resources,
) => {
  const websocket = new WebSocket(url)
  resources.defer(() => websocket.terminate())
  const socket = code.socket(websocket)
  const ready = new Promise<void>((done) =>
    socket.onText((text) => {
      if (text.startsWith("ready ")) {
        socket.markReady()
        done()
      }
    }),
  )
  socket.onOpen(() =>
    socket.sendText(`open ${Buffer.from(knockOf(options.hostKey)).toString("base64url")}`),
  )
  await ready
  const established = await code.initiate(socket, options)
  const frames: Buffer[] = []
  const listeners = new Set<(frame: Buffer) => void>()
  socket.onBinary((bytes) => {
    const frame = Buffer.from(established.transport.receive.open(bytes))
    frames.push(frame)
    for (const listener of listeners) listener(frame)
  })
  const closed = new Promise<{ code: number; reason: string }>((done) => socket.onClose(done))
  return {
    ...established,
    frames,
    closed,
    write: (plain: Uint8Array) => socket.sendBinary(established.transport.send.seal(plain)),
    next: (type: number) =>
      new Promise<Buffer>((done) => {
        const listener = (frame: Buffer) => {
          if (frame[0] !== type) return
          listeners.delete(listener)
          done(frame)
        }
        listeners.add(listener)
      }),
  }
}

// Contract 2: one complete, text data frame (FIRST = 4), with its u32 length.
const textFrame = (text: string) => {
  const body = Buffer.from(text)
  const frame = Buffer.alloc(6 + body.length)
  frame.set([2, 4])
  frame.writeUInt32BE(body.length, 2)
  frame.set(body, 6)
  return frame
}

const pinFrame = (
  frame: Buffer,
  self: { runnerId: string; hostKey: Uint8Array },
  drops: readonly Uint8Array[] = [],
) => {
  expect(frame.length).toBe(72 + 32 * drops.length)
  expect([...frame.subarray(0, 2)]).toEqual([7, 1])
  expect(frame.readUInt16BE(2)).toBe(drops.length)
  expect(frame.subarray(4, 36)).toEqual(Buffer.from(self.hostKey))
  expect(frame.subarray(36, 72).toString("ascii")).toBe(self.runnerId)
  expect(frame.subarray(72)).toEqual(Buffer.concat(drops.map((key) => Buffer.from(key))))
}

describe("the pinned channel 2 host", () => {
  it("provides mandatory refresh, fence and resume methods even on a channel 1 host", async ({
    resources,
  }) => {
    const link = (await loadLink())!
    const keys = newKeys()
    const host = link.createHost({
      hostKey: hostKeyOf(keys.hostKey),
      slot: slotOf(slotKeyOf(keys.slotKey).publicKey),
      origin: "https://slot.relay.example.com",
      dataUrl: "wss://relay.example.com/r2/data",
      maxSend: 1024 * 1024,
      wire: () => {},
      bootstrap: {
        device: () => ({ refused: "unknown" }),
        signIn: () => ({ refused: "code" }),
        manifest: () => ({ build: "test", files: [] }),
        file: () => undefined,
        signOut: () => {},
      },
    })
    resources.defer(() => host.closeAll())
    expect(host.refreshPins).toBeTypeOf("function")
    expect(host.fencePins).toBeTypeOf("function")
    expect(host.resumePins).toBeTypeOf("function")
    host.fencePins()
    host.refreshPins()
    host.resumePins()
  })

  it("signs r2 format and the exact slot, origin, knock and run", async () => {
    const link = (await loadLink())!
    expect(link).toBeDefined()
    const keys = newKeys()
    const publicKey = slotKeyOf(keys.slotKey).publicKey
    const options = {
      slotKey: keys.slotKey,
      hostPublicKey: hostKeyOf(keys.hostKey).publicKey,
      origin: "https://slot.relay.example.com",
      instance: randomBytes(16),
      minute: 7,
      nonce: randomBytes(16),
      secret: "test-owner-secret",
    }
    const old = Buffer.from(link.admissionHeader(options), "base64url")
    const bytes = Buffer.from(link.admissionHeader({ ...options, protocol: "r2" }), "base64url")
    expect(old[0]).toBe(1)
    expect(bytes[0]).toBe(2)
    expect(bytes.subarray(1, 102)).toEqual(old.subarray(1, 102))
    expect(bytes.subarray(2, 34)).toEqual(Buffer.from(publicKey))
    expect(bytes.readUInt32BE(34)).toBe(options.minute)
    expect(bytes.subarray(38, 54)).toEqual(options.nonce)
    expect(bytes.subarray(54, 70)).toEqual(options.instance)
    expect(bytes.subarray(70, 102)).toEqual(Buffer.from(knockOf(options.hostPublicKey)))
    const origin = Buffer.from(options.origin)
    const length = Buffer.alloc(2)
    length.writeUInt16BE(origin.length)
    const message = Buffer.concat([
      Buffer.from("novadeck-tunnel admit"),
      length,
      origin,
      bytes.subarray(0, 102),
    ])
    const verifier = createPublicKey({
      format: "jwk",
      key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(publicKey).toString("base64url") },
    })
    expect(verify(null, message, verifier, bytes.subarray(102, 166))).toBe(true)
    message[message.length - 102] = 1
    expect(verify(null, message, verifier, bytes.subarray(102, 166))).toBe(false)
    expect(bytes.readUInt16BE(166)).toBe(options.secret.length)
    expect(bytes.subarray(168).toString()).toBe(options.secret)
  })

  it("authenticates channel 2 with initial pins before wire success and fences refreshes", async ({
    resources,
  }) => {
    const link = (await loadLink())!
    const code = await runtime()
    const keys = newKeys()
    const hostKey = hostKeyOf(keys.hostKey)
    const slot = slotOf(slotKeyOf(keys.slotKey).publicKey)
    const origin = "https://slot.relay.example.com"
    const self = { runnerId: randomUUID(), hostKey: hostKey.publicKey }
    let view: LinkPinSet = { add: [self], drop: [] }
    const reads: string[] = []
    const device = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
      "sign",
      "verify",
    ])
    const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", device.publicKey))
    const deviceId = createHash("sha256")
      .update(publicKey)
      .digest()
      .subarray(0, 16)
      .toString("base64url")
    const relay = await splice(
      link,
      {
        hostKey,
        slot,
        origin,
        maxSend: 1024 * 1024,
        pool: {
          runnerId: self.runnerId,
          pins: (id) => {
            reads.push(id)
            return view
          },
        },
        bootstrap: {
          device: () => ({ refused: "unknown" }),
          signIn: () => ({ refused: "code" }),
          manifest: () => ({ build: "test", files: [] }),
          file: () => undefined,
          signOut: () => {},
        },
        wire: (connection) =>
          connection.channel.listen((message) => {
            const proof = connection.checkToken(String(message), (id) =>
              id === deviceId ? publicKey : undefined,
            )
            if (proof !== null && connection.bind(proof)) connection.channel.send("accepted")
          }),
      },
      resources,
    )
    const connect = async (versions: readonly number[]) => {
      const connection = await guest(
        code,
        relay.url,
        { hostKey: hostKey.publicKey, slot, origin, versions },
        resources,
      )
      connection.write(new Uint8Array([1, 1]))
      const signed = Buffer.concat([Buffer.from("wire"), connection.handshakeHash])
      const signature = Buffer.from(
        await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, device.privateKey, signed),
      )
      const reply = connection.next(2)
      const close = connection.next(6)
      connection.write(textFrame(`k1.${deviceId}.${signature.toString("base64url")}`))
      return { connection, reply, close }
    }
    // The exported default remains [1]; pool support is demonstrated by actual negotiation.
    expect(link.channelVersions).toContain(1)
    const first = await connect([1, 2])
    expect(first.connection.version).toBe(2)
    expect((await first.reply).subarray(6).toString()).toBe("accepted")
    expect(first.connection.frames.map((frame) => frame[0])).toEqual([7, 2])
    pinFrame(first.connection.frames[0]!, self)
    expect(reads).toEqual([deviceId])
    expect(relay.dials).toEqual(["/r2/data"])
    expect(relay.host.fencePins).toBeTypeOf("function")
    expect(relay.host.resumePins).toBeTypeOf("function")
    expect(relay.host.refreshPins).toBeTypeOf("function")
    relay.host.fencePins()
    const drop = hostKeyOf(newKeys().hostKey).publicKey
    view = { add: [self], drop: [drop] }
    relay.host.refreshPins(deviceId)
    const fenced = await connect([1, 2])
    const refused = await fenced.close
    expect(refused.readUInt16BE(1)).toBe(1001)
    expect(refused.subarray(3).toString()).toBe("off")
    expect(fenced.connection.frames.map((frame) => frame[0])).toEqual([6])
    expect(reads).toEqual([deviceId])
    expect(first.connection.frames.map((frame) => frame[0])).toEqual([7, 2])
    const refreshed = first.connection.next(7)
    relay.host.resumePins()
    pinFrame(await refreshed, self, [drop])
    expect(reads).toEqual([deviceId, deviceId])
    const legacy = await connect([1])
    expect(legacy.connection.version).toBe(1)
    expect((await legacy.reply).subarray(6).toString()).toBe("accepted")
    expect(legacy.connection.frames.map((frame) => frame[0])).toEqual([2])
    expect(reads).toEqual([deviceId, deviceId])
    // A surrender uses the authenticated close frame on every bound channel,
    // before control/host teardown can become an unauthenticated relay close.
    relay.host.closeDevice(deviceId, 4002, "moved")
    relay.host.closeAll(4000, "off")
    for (const frame of await Promise.all([first.close, legacy.close])) {
      expect(frame.readUInt16BE(1)).toBe(4002)
      expect(frame.subarray(3).toString()).toBe("moved")
    }
  })
})

import type { Log } from "@novadeck/log"
import { maxDevices } from "@novadeck/protocol"
import type { Session } from "@novadeck/wire/server"

import { describe, expect, it } from "../test.js"
import { WorkspaceStore } from "../workspaces/store.js"
import { linkCredential, mintCredential, proves, readCredential, secretHash } from "./credential.js"
import { Devices, mintForbidden } from "./devices.js"

// A log that keeps every line it is given, whole, to check no secret is in one.
const keptLog = () => {
  const lines: string[] = []
  const write =
    (level: string): Log[keyof Log] =>
    (...line) =>
      void lines.push(`${level} ${JSON.stringify(line)}`)
  const log: Log = {
    debug: write("debug"),
    info: write("info"),
    warn: write("warn"),
    error: write("error"),
    fatal: write("fatal"),
  }
  return { lines, log }
}

const ownerSession = { principal: { owner: true }, device: undefined } as Session
const sessionOf = (id: string) =>
  ({ principal: { device: { id, name: "Device" } }, device: { id, name: "Device" } }) as Session
const linkSession = {
  principal: { link: { runnerId: "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a", name: "vps" } },
  device: undefined,
} as Session

const setUp = () => {
  const store = new WorkspaceStore()
  let at = 1_000
  const { lines, log } = keptLog()
  const revoked: string[] = []
  const live = new Set<string>()
  const devices = new Devices(store.devices, { now: () => at, log })
  devices.serve({ revoke: (id) => void revoked.push(id), connected: (id) => live.has(id) })
  return {
    store,
    devices,
    lines,
    revoked,
    live,
    later: (ms: number) => {
      at += ms
    },
  }
}

describe("a device's credential", () => {
  it("is ndd_, a 22-character id and a 43-character secret, fresh each time", () => {
    const first = mintCredential()
    const second = mintCredential()
    expect(first.token).toMatch(/^ndd_[A-Za-z0-9_-]{22}_[A-Za-z0-9_-]{43}$/)
    expect(first.id).not.toBe(second.id)
    expect(first.secret).not.toBe(second.secret)
    // An id or a secret may hold the separator itself: the parts are read by length.
    expect(readCredential(first.token)).toEqual({ id: first.id, secret: first.secret })
  })

  it("reads no other token as one, such as the owner's", () => {
    for (const token of [
      undefined,
      "a".repeat(64),
      `ndd_${"a".repeat(22)}_${"b".repeat(42)}`,
      `ndd_${"a".repeat(22)}_${"b".repeat(43)}x`,
      `ndd_${"a".repeat(22)}_${"b".repeat(42)}=`,
    ])
      expect(readCredential(token)).toBeUndefined()
  })

  it("is proved only by its own secret, of its own id, against a hash of 32 bytes", () => {
    const credential = mintCredential()
    const kept = secretHash(credential)
    expect(kept.byteLength).toBe(32)
    expect(proves(credential, kept)).toBe(true)
    expect(proves({ ...credential, secret: mintCredential().secret }, kept)).toBe(false)
    expect(proves({ ...credential, id: mintCredential().id }, kept)).toBe(false)
    expect(proves(credential, undefined)).toBe(false)
  })
})

describe("a link's credential", () => {
  it("is ndl_, shaped as a device's, and read as neither the other's", () => {
    const link = mintCredential(linkCredential)
    expect(link.token).toMatch(/^ndl_[A-Za-z0-9_-]{22}_[A-Za-z0-9_-]{43}$/)
    expect(readCredential(link.token, linkCredential)).toEqual({ id: link.id, secret: link.secret })
    expect(readCredential(link.token)).toBeUndefined()
    expect(readCredential(mintCredential().token, linkCredential)).toBeUndefined()
  })

  it("is hashed apart from a device's, so neither's hash proves the other", () => {
    const credential = mintCredential(linkCredential)
    const kept = secretHash(credential, linkCredential)
    expect(proves(credential, kept, linkCredential)).toBe(true)
    expect(proves(credential, kept)).toBe(false)
    expect(proves(credential, secretHash(credential), linkCredential)).toBe(false)
  })
})

describe("the runner's devices", () => {
  it("gives a device a credential once, keeps only its hash, and knows it by it", () => {
    const { store, devices } = setUp()
    const { device, credential } = devices.mint("Phone", ownerSession)
    expect(device).toEqual({
      id: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/),
      name: "Phone",
      createdAt: 1_000,
      lastSeenAt: null,
      connected: false,
    })
    const kept = store.devices.find(device.id)
    expect(Buffer.from(kept!.secretHash).toString("hex")).not.toContain(
      Buffer.from(readCredential(credential)!.secret).toString("hex"),
    )
    expect(devices.verify(credential)).toEqual({ device: { id: device.id, name: "Phone" } })
  })

  it("never takes a linked runner for the owner", () => {
    const { devices } = setUp()
    expect(() => devices.mint("Phone", linkSession)).toThrow(mintForbidden)
    const { device } = devices.mint("Phone", ownerSession)
    expect(() => devices.revoke(device.id, linkSession)).toThrow("only itself")
  })

  it("lets only the owner add a device, up to the limit", () => {
    const { devices } = setUp()
    const { device } = devices.mint("Laptop", ownerSession)
    expect(() => devices.mint("Tablet", sessionOf(device.id))).toThrow(
      expect.objectContaining({ code: "FORBIDDEN" }),
    )
    for (let count = 1; count < maxDevices; count += 1)
      devices.mint(`Device ${count}`, ownerSession)
    expect(() => devices.mint("One more", ownerSession)).toThrow(
      expect.objectContaining({ code: "CONFLICT" }),
    )
  })

  it("lists the devices not revoked, oldest first, when each was last seen, and whether it is connected", () => {
    const { devices, live, later } = setUp()
    const laptop = devices.mint("Laptop", ownerSession)
    later(5)
    const phone = devices.mint("Phone", ownerSession)
    later(5)
    devices.verify(phone.credential)
    live.add(phone.device.id)
    expect(devices.list()).toEqual([
      { ...laptop.device, connected: false },
      { ...phone.device, lastSeenAt: 1_010, connected: true },
    ])
    later(5)
    devices.ended(sessionOf(phone.device.id))
    expect(devices.list()[1]?.lastSeenAt).toBe(1_015)
    devices.revoke(laptop.device.id, ownerSession)
    expect(devices.list().map(({ name }) => name)).toEqual(["Phone"])
  })

  it("revokes any device for the owner, and only itself for a device, ending its sessions", () => {
    const { devices, revoked } = setUp()
    const laptop = devices.mint("Laptop", ownerSession)
    const phone = devices.mint("Phone", ownerSession)
    expect(() => devices.revoke(laptop.device.id, sessionOf(phone.device.id))).toThrow(
      expect.objectContaining({ code: "FORBIDDEN" }),
    )
    devices.revoke(phone.device.id, sessionOf(phone.device.id))
    devices.revoke(laptop.device.id, ownerSession)
    expect(revoked).toEqual([phone.device.id, laptop.device.id])
    // Revoked already, or never one: no device to revoke.
    expect(() => devices.revoke(laptop.device.id, ownerSession)).toThrow(
      expect.objectContaining({ code: "NOT_FOUND" }),
    )
    expect(() => devices.revoke(mintCredential().id, ownerSession)).toThrow(
      expect.objectContaining({ code: "NOT_FOUND" }),
    )
  })

  it("tells a revoked device so, but only one that still proves its credential", () => {
    const { devices } = setUp()
    const { device, credential } = devices.mint("Phone", ownerSession)
    devices.revoke(device.id, ownerSession)
    expect(devices.verify(credential)).toEqual({ refused: "revoked" })
    const guessed = `ndd_${device.id}_${mintCredential().secret}`
    expect(devices.verify(guessed)).toBe(false)
    expect(devices.verify(mintCredential().token)).toBe(false)
    // Not a device's credential at all, as the owner's token: for the owner check to judge.
    expect(devices.verify("a".repeat(64))).toBeUndefined()
  })

  it("tells a device whose credential expired so", () => {
    const { store, devices, later } = setUp()
    // No credential expires yet; pairing may give ones that do, with the column kept for it.
    const credential = mintCredential()
    store.devices.add({
      id: credential.id,
      name: "Guest",
      secretHash: secretHash(credential),
      createdAt: 1_000,
      expiresAt: 1_010,
    })
    expect(devices.verify(credential.token)).toEqual({
      device: { id: credential.id, name: "Guest" },
    })
    later(10)
    expect(devices.verify(credential.token)).toEqual({ refused: "expired" })
  })

  it("lets a device in even when the store can't note when it was seen", () => {
    const { store } = setUp()
    const failing = Object.assign(Object.create(store.devices) as typeof store.devices, {
      seen: () => {
        throw new Error("database or disk is full")
      },
    })
    const devices = new Devices(failing, { now: () => 1_000, log: keptLog().log })
    const { device, credential } = devices.mint("Phone", ownerSession)
    expect(devices.verify(credential)).toEqual({ device: { id: device.id, name: "Phone" } })
  })

  it("logs devices by their id and name, never a credential or its secret", () => {
    const { devices, lines } = setUp()
    const { device, credential } = devices.mint("Phone", ownerSession)
    devices.verify(credential)
    devices.verify(`ndd_${device.id}_${mintCredential().secret}`)
    devices.revoke(device.id, ownerSession)
    devices.verify(credential)
    const { secret } = readCredential(credential)!
    expect(lines.some((line) => line.includes(device.id))).toBe(true)
    expect(lines.filter((line) => line.includes(secret) || line.includes(credential))).toEqual([])
    expect(lines.map((line) => /"(device\.[a-z]+)"/.exec(line)?.[1])).toEqual([
      "device.minted",
      "device.refused",
      "device.revoked",
      "device.refused",
    ])
  })
})

describe("devices minted at a linked runner's asking", () => {
  const runner = "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a"
  const app = { runner, device: "a".repeat(22) }

  it("mints one per frontend, and a new one replaces it, ending its sessions", () => {
    const { store, devices, revoked } = setUp()
    const first = devices.mintFor(app, "laptop app", false)!
    expect(devices.verify(first)).toMatchObject({ device: { name: "laptop app" } })
    const second = devices.mintFor(app, "laptop app", false)!
    expect(second).not.toBe(first)
    const firstId = readCredential(first)!.id
    // The first is gone, not revoked: a stale copy of it is unproved, which mints again.
    expect(devices.verify(first)).toBe(false)
    expect(revoked).toEqual([firstId])
    expect(devices.verify(second)).toMatchObject({ device: { name: "laptop app" } })
    expect(devices.list().map(({ name }) => name)).toEqual(["laptop app"])
    // Another runner's frontend of the same id is another device here.
    devices.mintFor(
      { runner: "0b5a1d3c-2f4e-4a6b-8c9d-1e2f3a4b5c6d", device: app.device },
      "x",
      false,
    )
    expect(devices.list()).toHaveLength(2)
    store.close()
  })

  it("won't mint over one signed out here unless the person asked, then mints a new one", () => {
    const { store, devices } = setUp()
    const first = devices.mintFor(app, "laptop app", false)!
    devices.revoke(readCredential(first)!.id, ownerSession)
    expect(devices.verify(first)).toEqual({ refused: "revoked" })
    expect(devices.mintFor(app, "laptop app", false)).toBeNull()
    const again = devices.mintFor(app, "laptop app", true)!
    expect(devices.verify(again)).toMatchObject({ device: { name: "laptop app" } })
    store.close()
  })

  it("revokes one at the linked runner's asking, and one it never minted is nothing to do", () => {
    const { store, devices, revoked } = setUp()
    const phone = { runner, device: "p".repeat(22) }
    const credential = devices.mintFor(phone, "Phone", false)!
    devices.revokeFor({ runner, device: "q".repeat(22) })
    devices.revokeFor(phone)
    expect(devices.verify(credential)).toEqual({ refused: "revoked" })
    expect(revoked).toEqual([readCredential(credential)!.id])
    // Revoked there, the person on that runner didn't sign it out here: minted again as asked.
    expect(devices.mintFor(phone, "Phone", false)).toBeNull()
    store.close()
  })

  it("keeps the newest revoked ones a linked runner asked for, as many as it needs", () => {
    const { store, devices } = setUp()
    for (let index = 0; index < 260; index += 1) {
      const device = { runner, device: String(index).padStart(22, "0") }
      devices.mintFor(device, "Phone", false)
      devices.revokeFor(device)
    }
    // The newest still refuse a mint over them; the oldest went.
    expect(devices.mintFor({ runner, device: "259".padStart(22, "0") }, "Phone", false)).toBeNull()
    expect(store.devices.findVia({ runner, device: "0".padStart(22, "0") })).toBeUndefined()
  })

  it("forgets those of a runner no longer linked, ending their sessions", () => {
    const { store, devices, revoked } = setUp()
    const credential = devices.mintFor(app, "laptop app", false)!
    const id = store.devices.findVia(app)!.id
    devices.forgetUnlinked([runner])
    expect(devices.verify(credential)).toBeDefined()
    devices.forgetUnlinked([])
    expect(store.devices.findVia(app)).toBeUndefined()
    expect(revoked).toContain(id)
  })

  it("counts against the limit, though a replaced one doesn't count twice", () => {
    const { store, devices } = setUp()
    for (let index = 0; index < maxDevices - 1; index += 1) devices.mint(`D${index}`, ownerSession)
    devices.mintFor(app, "laptop app", false)
    expect(devices.mintFor(app, "laptop app", false)).toEqual(expect.any(String))
    expect(() => devices.mintFor({ runner, device: "p".repeat(22) }, "Phone", false)).toThrow(
      `${maxDevices} devices`,
    )
    store.close()
  })

  it("tells the cascade of this runner's own devices revoked, never of one minted for a link", () => {
    const { store, devices } = setUp()
    const told: string[] = []
    const undo = devices.onRevoked((device) => told.push(device.name))
    const own = devices.mint("Phone", ownerSession)
    const linked = devices.mintFor(app, "laptop app", false)!
    devices.revoke(readCredential(linked)!.id, ownerSession)
    devices.revoke(own.device.id, ownerSession)
    expect(told).toEqual(["Phone"])
    undo()
    store.close()
  })
})

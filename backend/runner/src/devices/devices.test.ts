import type { Log } from "@novadeck/log"
import { maxDevices } from "@novadeck/protocol"
import type { Session } from "@novadeck/wire/server"

import { describe, expect, it } from "../test.js"
import { WorkspaceStore } from "../workspaces/store.js"
import { linkCredential, mintCredential, proves, readCredential, secretHash } from "./credential.js"
import { Devices, machinesOff, mintForbidden } from "./devices.js"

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
    expect(() => devices.revoke(device.id, linkSession)).toThrow("Only the person's own")
    expect(() => devices.rename(device.id, "Tablet", linkSession)).toThrow("Only the person's own")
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

  it("revokes any device for the owner or any device, ending its sessions", () => {
    const { devices, revoked } = setUp()
    const laptop = devices.mint("Laptop", ownerSession)
    const phone = devices.mint("Phone", ownerSession)
    const tablet = devices.mint("Tablet", ownerSession)
    // A lost phone is signed out from another device, as from the owner's.
    devices.revoke(phone.device.id, sessionOf(laptop.device.id))
    devices.revoke(tablet.device.id, sessionOf(tablet.device.id))
    devices.revoke(laptop.device.id, ownerSession)
    expect(revoked).toEqual([phone.device.id, tablet.device.id, laptop.device.id])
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

describe("signing in a phone or browser by a link", () => {
  const page = "https://vps.example.com"
  const signInSession = (id: string, origin?: string) =>
    ({ principal: { signIn: { id } }, device: undefined, origin }) as Session

  const signingIn = (
    options: { readonly machines?: boolean; readonly publicUrl?: string | undefined } = {},
  ) => {
    const store = new WorkspaceStore()
    let at = 1_000
    let machines = options.machines ?? true
    const { lines, log } = keptLog()
    const devices = new Devices(store.devices, {
      now: () => at,
      log,
      publicUrl: "publicUrl" in options ? options.publicUrl : "wss://vps.example.com",
      machines: () => machines,
    })
    devices.serve({ revoke: () => {}, connected: () => false })
    // What a page's handshake with the code proves, as the wire keeps it on its session.
    const proved = (code: string, origin?: string): Session => {
      const verdict = devices.verify(code, origin)
      if (typeof verdict !== "object" || !("signIn" in verdict)) throw new Error("no code")
      return signInSession(verdict.signIn.id, origin)
    }
    return {
      store,
      devices,
      lines,
      proved,
      later: (ms: number) => {
        at += ms
      },
      switched: (on: boolean) => {
        machines = on
      },
    }
  }

  it("makes a one-use link to the runner's own page, its code in the fragment", () => {
    const { devices } = signingIn()
    const invite = devices.invite(ownerSession)
    expect(invite.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/)
    expect(invite.url).toBe(`${page}/#sign-in=${invite.code}`)
    expect(invite.expiresAt).toBe(1_000 + 10 * 60_000)
    expect(devices.invite(ownerSession).code).not.toBe(invite.code)
    // A device may make one too: the phone signs in the tablet.
    const { device } = devices.mint("Laptop", ownerSession)
    expect(devices.invite(sessionOf(device.id)).url).toMatch(/^https:\/\/vps\.example\.com\/#/)
  })

  it("trades a code once for a device bound to the page it came from", () => {
    const { devices, proved } = signingIn()
    const { code } = devices.invite(ownerSession)
    const session = proved(code, page)
    const { device, credential } = devices.pair("Firefox on Android", session)
    expect(device).toMatchObject({ name: "Firefox on Android", lastSeenAt: null, connected: false })
    expect(devices.list().map(({ id }) => id)).toEqual([device.id])
    // Spent: neither its handshake nor a second trade goes.
    expect(devices.verify(code, page)).toBe(false)
    expect(() => devices.pair("Again", session)).toThrow(
      expect.objectContaining({ code: "FORBIDDEN" }),
    )
    // The device is that page's: from it, it is in; from another page, or none, refused.
    expect(devices.verify(credential, page)).toEqual({
      device: { id: device.id, name: "Firefox on Android" },
    })
    expect(devices.verify(credential, "https://evil.example.com")).toBe(false)
    expect(devices.verify(credential)).toBe(false)
  })

  it("trades a code only from a web page, leaving it good for one", () => {
    const { devices, proved } = signingIn()
    const { code } = devices.invite(ownerSession)
    // A client that names no page, as a script, or no page's origin, gets no device.
    for (const origin of [undefined, "null", "app://novadeck", "https://vps.example.com/path"])
      expect(() => devices.pair("Script", proved(code, origin))).toThrow("only from a web page")
    expect(devices.list()).toEqual([])
    expect(devices.pair("Phone", proved(code, page)).device.name).toBe("Phone")
  })

  it("keeps a code good when the device can't be kept", () => {
    const { store, devices, proved } = signingIn()
    const session = proved(devices.invite(ownerSession).code, page)
    const add = store.devices.add.bind(store.devices)
    store.devices.add = () => {
      throw new Error("database or disk is full")
    }
    expect(() => devices.pair("Phone", session)).toThrow("disk is full")
    store.devices.add = add
    expect(devices.pair("Phone", session).device.name).toBe("Phone")
  })

  it("lets in the runner's own page and its devices' pages, and no other", () => {
    const { devices, proved } = signingIn()
    expect(devices.allows(page)).toBe(true)
    expect(devices.allows("https://other.example.com")).toBe(false)
    // A page a device of a linked runner is bound to, once that runner asked for one here.
    devices.mintFor(
      { runner: "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a", device: "a".repeat(22) },
      "Phone",
      false,
      "https://other.example.com",
    )
    expect(devices.allows("https://other.example.com")).toBe(true)
    const { device } = devices.pair("Phone", proved(devices.invite(ownerSession).code, page))
    devices.revoke(device.id, ownerSession)
    expect(devices.allows(page)).toBe(true)
  })

  it("refuses a code expired, never made, or mistyped, and reads no other token as one", () => {
    const { devices, later } = signingIn()
    const { code } = devices.invite(ownerSession)
    expect(devices.verify("0000-0000-0000-0000", page)).toBe(false)
    // Only the code as the runner wrote it: the page reads what the person typed first.
    expect(devices.verify(code.toLowerCase(), page)).toBeUndefined()
    expect(devices.verify(code.replaceAll("-", ""), page)).toBeUndefined()
    later(10 * 60_000)
    expect(devices.verify(code, page)).toBe(false)
  })

  it("keeps sixteen codes at once, a new one dropping the oldest", () => {
    const { devices } = signingIn()
    const codes = Array.from({ length: 17 }, () => devices.invite(ownerSession).code)
    expect(devices.verify(codes[0], page)).toBe(false)
    for (const code of codes.slice(1)) expect(devices.verify(code, page)).not.toBe(false)
  })

  it("makes and trades no code while the Machines switch is off, and keeps the devices it has", () => {
    const { devices, proved, switched } = signingIn()
    const { code } = devices.invite(ownerSession)
    const session = proved(code, page)
    const { device, credential } = devices.pair(
      "Phone",
      proved(devices.invite(ownerSession).code, page),
    )
    switched(false)
    expect(() => devices.invite(ownerSession)).toThrow(machinesOff)
    expect(() => devices.pair("Tablet", session)).toThrow(machinesOff)
    // The switch hides the feature: a device signed in keeps working.
    expect(devices.verify(credential, page)).toEqual({ device: { id: device.id, name: "Phone" } })
    // Its code wasn't spent: turned on again within its time, it still trades.
    switched(true)
    expect(devices.pair("Tablet", session).device.name).toBe("Tablet")
    expect(() => signingIn({ machines: false }).devices.invite(ownerSession)).toThrow(
      expect.objectContaining({ code: "FORBIDDEN" }),
    )
  })

  it("makes no link without a public address", () => {
    const { devices } = signingIn({ publicUrl: undefined })
    expect(() => devices.invite(ownerSession)).toThrow(
      expect.objectContaining({ code: "CONFLICT" }),
    )
  })

  it("trades only a sign-in code, up to the device limit", () => {
    const { devices, proved } = signingIn()
    expect(() => devices.pair("Phone", ownerSession)).toThrow(
      expect.objectContaining({ code: "FORBIDDEN" }),
    )
    for (let count = 0; count < maxDevices; count += 1)
      devices.mint(`Device ${count}`, ownerSession)
    const { code } = devices.invite(ownerSession)
    const session = proved(code, page)
    expect(() => devices.pair("One more", session)).toThrow(
      expect.objectContaining({ code: "CONFLICT" }),
    )
    // Not spent by the refusal: one revoked, it goes.
    devices.revoke(devices.list()[0]!.id, ownerSession)
    expect(devices.pair("One more", session).device.name).toBe("One more")
  })

  it("renames any device for the owner or any device; one not listed is NOT_FOUND", () => {
    const { devices } = signingIn()
    const laptop = devices.mint("Laptop", ownerSession)
    const phone = devices.mint("Phone", ownerSession)
    expect(devices.rename(phone.device.id, "Lost phone", sessionOf(laptop.device.id))).toEqual({
      ...phone.device,
      name: "Lost phone",
    })
    expect(devices.list().map(({ name }) => name)).toEqual(["Laptop", "Lost phone"])
    devices.revoke(phone.device.id, ownerSession)
    expect(() => devices.rename(phone.device.id, "Found", ownerSession)).toThrow(
      expect.objectContaining({ code: "NOT_FOUND" }),
    )
  })

  it("logs a code by its id, never the code", () => {
    const { devices, lines, proved } = signingIn()
    const { code } = devices.invite(ownerSession)
    const { credential } = devices.pair("Phone", proved(code, page))
    devices.verify(credential, "https://evil.example.com")
    expect(lines.filter((line) => line.includes(code) || line.includes(credential))).toEqual([])
    expect(lines.map((line) => /"(device\.[a-z]+)"/.exec(line)?.[1])).toEqual([
      "device.invited",
      "device.minted",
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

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
      // Bound to no page, and minted here.
      origin: null,
      from: null,
    })
    const kept = store.devices.find(device.id)
    expect(Buffer.from(kept!.secretHash!).toString("hex")).not.toContain(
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
  const cookieName = "novadeck-device-test"
  const cookieOf = (credential: string) => `other=1; ${cookieName}=${credential}`

  const signingIn = (
    options: {
      readonly machines?: boolean
      readonly publicUrl?: string | undefined
      readonly pageBuilt?: boolean | undefined
    } = {},
  ) => {
    const store = new WorkspaceStore()
    let at = 1_000
    let machines = options.machines ?? true
    const { lines, log } = keptLog()
    const ended: string[] = []
    const devices = new Devices(store.devices, {
      now: () => at,
      log,
      publicUrl: "publicUrl" in options ? options.publicUrl : "wss://vps.example.com",
      machines: () => machines,
      cookie: cookieName,
      ...(options.pageBuilt !== undefined && {
        listener: { pageBuilt: () => options.pageBuilt === true },
      }),
    })
    devices.serve({ revoke: (id) => void ended.push(id), connected: () => false })
    return {
      store,
      devices,
      lines,
      ended,
      // A page at `origin` trading a fresh code.
      signedIn: (name = "Phone", origin = page) => {
        const signed = devices.signIn(devices.invite(ownerSession).code, name, origin)
        if ("refused" in signed) throw new Error(`refused: ${signed.refused}`)
        return signed
      },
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

  it("trades a code once for a device bound to the page, which its cookie then proves", () => {
    const { devices } = signingIn()
    const { code } = devices.invite(ownerSession)
    // As the person typed it.
    const signed = devices.signIn(
      code.toLowerCase().replaceAll("-", " "),
      "Firefox on Android",
      page,
    )
    if ("refused" in signed) throw new Error("refused")
    const { device, credential } = signed
    expect(device).toMatchObject({
      name: "Firefox on Android",
      lastSeenAt: null,
      connected: false,
      origin: page,
      from: null,
    })
    expect(devices.list()).toEqual([expect.objectContaining({ id: device.id, origin: page })])
    // Spent.
    expect(devices.signIn(code, "Again", page)).toEqual({ refused: "code" })
    // The cookie proves it from its page, and only there; a token does too.
    const admitted = { device: { id: device.id, name: "Firefox on Android" } }
    expect(devices.verify(undefined, { origin: page, cookie: cookieOf(credential) })).toEqual(
      admitted,
    )
    expect(devices.verify(credential, { origin: page })).toEqual(admitted)
    expect(
      devices.verify(undefined, {
        origin: "https://evil.example.com",
        cookie: cookieOf(credential),
      }),
    ).toBe(false)
    expect(devices.verify(undefined, { cookie: cookieOf(credential) })).toBe(false)
    // Another runner's cookie on the same host is nothing of this one's.
    expect(devices.verify(undefined, { origin: page, cookie: `x=${credential}` })).toBeUndefined()
    // Another cookie of its name set beside it (on a narrower path, so sent first) shuts no one
    // out.
    expect(
      devices.verify(undefined, {
        origin: page,
        cookie: `${cookieName}=planted; ${cookieName}=${credential}`,
      }),
    ).toEqual(admitted)
    // A token given is what counts, not the cookie beside it.
    expect(
      devices.verify("nonsense", { origin: page, cookie: cookieOf(credential) }),
    ).toBeUndefined()
  })

  it("answers an HttpOnly, SameSite=Strict cookie, Secure wherever a browser keeps one", () => {
    const { devices } = signingIn()
    expect(devices.cookie("ndd_x", page)).toBe(
      `${cookieName}=ndd_x; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=34560000`,
    )
    for (const origin of ["http://127.0.0.1:8787", "http://localhost:5173", "http://[::1]:8787"])
      expect(devices.cookie("ndd_x", origin)).toContain("; Secure")
    // Plain http elsewhere would never get a Secure cookie back.
    expect(devices.cookie("ndd_x", "http://192.168.1.5:8787")).not.toContain("Secure")
    expect(devices.clearCookie(page)).toBe(
      `${cookieName}=; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=0`,
    )
  })

  it("trades a code only from a web page, leaving it good for one", () => {
    const { devices } = signingIn()
    const { code } = devices.invite(ownerSession)
    // A client that names no page, as a script, or no page's origin, gets no device.
    for (const origin of [undefined, "null", "app://novadeck", "https://vps.example.com/path"])
      expect(devices.signIn(code, "Script", origin)).toEqual({ refused: "origin" })
    expect(devices.list()).toEqual([])
    expect(devices.signIn(code, "Phone", page)).toMatchObject({ device: { name: "Phone" } })
  })

  it("keeps a code good when the device can't be kept", () => {
    const { store, devices } = signingIn()
    const { code } = devices.invite(ownerSession)
    const add = store.devices.add.bind(store.devices)
    store.devices.add = () => {
      throw new Error("database or disk is full")
    }
    expect(() => devices.signIn(code, "Phone", page)).toThrow("disk is full")
    store.devices.add = add
    expect(devices.signIn(code, "Phone", page)).toMatchObject({ device: { name: "Phone" } })
  })

  it("signs a page out by its cookie, once, ending its sessions", () => {
    const { devices, signedIn, ended } = signingIn()
    const { device, credential } = signedIn()
    expect(devices.signOut(undefined, page)).toBe(false)
    expect(devices.signOut(cookieOf(`ndd_${device.id}_${mintCredential().secret}`), page)).toBe(
      false,
    )
    // Only from its own page.
    expect(devices.signOut(cookieOf(credential), "http://127.0.0.1:5173")).toBe(false)
    expect(devices.signOut(cookieOf(credential), page)).toBe(true)
    expect(ended).toEqual([device.id])
    expect(devices.list()).toEqual([])
    expect(devices.signOut(cookieOf(credential), page)).toBe(false)
    expect(devices.verify(undefined, { origin: page, cookie: cookieOf(credential) })).toEqual({
      refused: "revoked",
    })
  })

  it("signs a browser in again as the device it replaces, which is signed out everywhere", () => {
    const { devices, signedIn, ended } = signingIn()
    const told: string[] = []
    devices.onRevoked((device) => void told.push(device.id))
    const first = signedIn("Firefox on Linux")
    const other = signedIn("Chrome on Android")
    devices.rename(first.device.id, "Work laptop", ownerSession)
    // The same browser opens a new link while its cookie still proves the first device: it is
    // that browser again, by the name the person gave it.
    const again = devices.signIn(
      devices.invite(ownerSession).code,
      "Firefox on Linux",
      page,
      cookieOf(first.credential),
    )
    if ("refused" in again) throw new Error("refused")
    expect(again.device.name).toBe("Work laptop")
    expect(devices.list().map((device) => device.id)).toEqual([other.device.id, again.device.id])
    expect(ended).toEqual([first.device.id])
    expect(told).toEqual([first.device.id])
    expect(devices.verify(undefined, { origin: page, cookie: cookieOf(first.credential) })).toEqual(
      { refused: "revoked" },
    )
    // A cookie that proves nothing here, one signed out, or one from another page replaces
    // nothing: that is another browser.
    for (const cookie of [
      undefined,
      cookieOf(first.credential),
      cookieOf(`ndd_${again.device.id}_${mintCredential().secret}`),
    ])
      expect(
        devices.signIn(devices.invite(ownerSession).code, "Tablet", page, cookie),
      ).toMatchObject({ device: { name: "Tablet" } })
    expect(
      devices.signIn(
        devices.invite(ownerSession).code,
        "Dev page",
        "http://127.0.0.1:5173",
        cookieOf(again.credential),
      ),
    ).toMatchObject({ device: { name: "Dev page" } })
    expect(devices.list()).toHaveLength(6)
    expect(ended).toEqual([first.device.id])
  })

  it("signs a browser in again at the device limit, as it frees its own row", () => {
    const { devices, signedIn } = signingIn()
    const first = signedIn()
    for (let count = 1; count < maxDevices; count += 1)
      devices.mint(`Device ${count}`, ownerSession)
    const { code } = devices.invite(ownerSession)
    expect(devices.signIn(code, "Another", page)).toEqual({ refused: "full" })
    expect(devices.signIn(code, "Phone", page, cookieOf(first.credential))).toMatchObject({
      device: { name: "Phone" },
    })
    expect(devices.list()).toHaveLength(maxDevices)
  })

  it("lets in the runner's own page and its devices' pages, and no other", () => {
    const { devices, signedIn } = signingIn()
    expect(devices.allows(page)).toBe(true)
    expect(devices.allows("https://other.example.com")).toBe(false)
    // A page a device of a linked runner is bound to, once that runner asked for one here.
    devices.ticketFor(
      { runner: "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a", device: "a".repeat(22) },
      "Phone",
      false,
      "https://other.example.com",
    )
    expect(devices.allows("https://other.example.com")).toBe(true)
    const { device } = signedIn()
    devices.revoke(device.id, ownerSession)
    expect(devices.allows(page)).toBe(true)
    // Signs in only from its own page, or one it trusts.
    expect(devices.signsIn(page, [])).toBe(true)
    expect(devices.signsIn("http://127.0.0.1:5173", ["http://127.0.0.1:5173"])).toBe(true)
    expect(devices.signsIn("https://other.example.com", [])).toBe(false)
    expect(devices.signsIn(undefined, [])).toBe(false)
  })

  it("refuses a code expired, never made, or mistyped", () => {
    const { devices, later } = signingIn()
    const { code } = devices.invite(ownerSession)
    expect(devices.signIn("0000-0000-0000-0000", "Phone", page)).toEqual({ refused: "code" })
    expect(devices.signIn("not a code", "Phone", page)).toEqual({ refused: "code" })
    later(10 * 60_000)
    expect(devices.signIn(code, "Phone", page)).toEqual({ refused: "code" })
  })

  it("keeps sixteen codes at once, a new one dropping the oldest", () => {
    const { devices } = signingIn()
    const codes = Array.from({ length: 17 }, () => devices.invite(ownerSession).code)
    expect(devices.signIn(codes[0]!, "Phone", page)).toEqual({ refused: "code" })
    expect(devices.signIn(codes[16]!, "Phone", page)).toMatchObject({ device: { name: "Phone" } })
  })

  it("makes and trades no code while the Machines switch is off, and keeps the devices it has", () => {
    const { devices, signedIn, switched } = signingIn()
    const { code } = devices.invite(ownerSession)
    const { device, credential } = signedIn()
    switched(false)
    expect(() => devices.invite(ownerSession)).toThrow(machinesOff)
    expect(devices.signIn(code, "Tablet", page)).toEqual({ refused: "off" })
    // The switch hides the feature: a device signed in keeps working.
    expect(devices.verify(undefined, { origin: page, cookie: cookieOf(credential) })).toEqual({
      device: { id: device.id, name: "Phone" },
    })
    // Its code wasn't spent: turned on again within its time, it still trades.
    switched(true)
    expect(devices.signIn(code, "Tablet", page)).toMatchObject({ device: { name: "Tablet" } })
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

  it("trades a code up to the device limit, which leaves it good", () => {
    const { devices } = signingIn()
    for (let count = 0; count < maxDevices; count += 1)
      devices.mint(`Device ${count}`, ownerSession)
    const { code } = devices.invite(ownerSession)
    expect(devices.signIn(code, "One more", page)).toEqual({ refused: "full" })
    devices.revoke(devices.list()[0]!.id, ownerSession)
    expect(devices.signIn(code, "One more", page)).toMatchObject({ device: { name: "One more" } })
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

  it("tells a session which device it is, and none for the owner", () => {
    const { devices, signedIn } = signingIn()
    const { device } = signedIn()
    expect(devices.me(sessionOf(device.id))).toMatchObject({ id: device.id, name: "Phone" })
    expect(devices.me(ownerSession)).toBeNull()
    devices.revoke(device.id, ownerSession)
    expect(devices.me(sessionOf(device.id))).toBeNull()
  })

  it("says where a phone or browser comes in, or why it can't", () => {
    expect(signingIn().devices.door()).toEqual({ reason: "desktop" })
    expect(signingIn({ pageBuilt: true, publicUrl: undefined }).devices.door()).toEqual({
      reason: "no-address",
    })
    expect(signingIn({ pageBuilt: false }).devices.door()).toEqual({ reason: "no-page" })
    expect(signingIn({ pageBuilt: true, machines: false }).devices.door()).toEqual({
      reason: "off",
    })
    expect(signingIn({ pageBuilt: true }).devices.door()).toEqual({ url: `${page}/` })
  })

  it("tells each sign-in once, newest first, read for everyone, or once its device is out", async () => {
    const { devices, signedIn, later } = signingIn()
    const stop = new AbortController()
    const told: string[][] = []
    const watching = (async () => {
      for await (const signIns of devices.watchSignIns(stop.signal))
        told.push(signIns.map(({ device, read }) => `${device.name}${read ? " (read)" : ""}`))
    })()
    // Each change read before the next, as a frontend does; changes between reads come as one.
    const settled = () => new Promise((resolve) => setImmediate(resolve))
    await settled()
    const phone = signedIn("Phone")
    await settled()
    later(1)
    const tablet = signedIn("Tablet")
    await settled()
    const [newest, oldest] = devices.signInNotices()
    expect(newest).toMatchObject({ device: { id: tablet.device.id, name: "Tablet" }, read: false })
    expect(oldest).toMatchObject({ device: { id: phone.device.id }, at: 1_000 })
    devices.readSignIns([newest!.id, "unknown"])
    await settled()
    devices.revoke(phone.device.id, ownerSession)
    await settled()
    stop.abort()
    await watching
    expect(told).toEqual([
      [],
      ["Phone"],
      ["Tablet", "Phone"],
      ["Tablet (read)", "Phone"],
      ["Tablet (read)", "Phone (read)"],
    ])
    // The newest sixteen only.
    for (let count = 0; count < 20; count += 1) {
      later(1)
      devices.signIn(devices.invite(ownerSession).code, `Device ${count}`, page)
    }
    expect(devices.signInNotices()).toHaveLength(16)
    expect(devices.signInNotices()[0]!.device.name).toBe("Device 19")
  })

  it("keeps a sign-in unread where a device, not the owner, signed it out", () => {
    const { devices, signedIn, later } = signingIn()
    const unread = () =>
      devices
        .signInNotices()
        .filter(({ read }) => !read)
        .map(({ device }) => device.name)
    const phone = signedIn("Phone")
    later(1)
    const tablet = signedIn("Tablet")
    later(1)
    const laptop = signedIn("Laptop")
    // Signing itself out, by its own page or the call, or another device out: still news.
    devices.revoke(phone.device.id, sessionOf(phone.device.id))
    devices.revoke(tablet.device.id, sessionOf(laptop.device.id))
    expect(devices.signOut(cookieOf(laptop.credential), page)).toBe(true)
    expect(unread()).toEqual(["Laptop", "Tablet", "Phone"])
    // The owner's sign-out reads it.
    later(1)
    const watch = signedIn("Watch")
    devices.revoke(watch.device.id, ownerSession)
    expect(unread()).toEqual(["Laptop", "Tablet", "Phone"])
  })

  it("logs a code by its id, never the code or a credential", () => {
    const { devices, lines } = signingIn()
    const { code } = devices.invite(ownerSession)
    const signed = devices.signIn(code, "Phone", page)
    if ("refused" in signed) throw new Error("refused")
    devices.verify(undefined, {
      origin: "https://evil.example.com",
      cookie: cookieOf(signed.credential),
    })
    expect(lines.filter((line) => line.includes(code) || line.includes(signed.credential))).toEqual(
      [],
    )
    expect(lines.map((line) => /"(device\.[a-z]+)"/.exec(line)?.[1])).toEqual([
      "device.invited",
      "device.minted",
      "device.refused",
    ])
  })
})

describe("tickets for a web page a linked runner names", () => {
  const page = "https://laptop.example.com"
  const via = { runner: "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a", device: "p".repeat(22) }

  it("is good once, within two minutes, from its page, as the row kept for that page", () => {
    const { devices, later } = setUp()
    const first = devices.ticketFor(via, "Phone", false, page)!
    expect(first.ticket).toMatch(/^ndt_[\w-]{43}$/)
    expect(first.expiresAt).toBe(1_000 + 2 * 60_000)
    const [row] = devices.list()
    expect(row).toMatchObject({ name: "Phone", origin: page, from: via.runner })
    expect(devices.verify(first.ticket, { origin: page })).toEqual({
      device: { id: row!.id, name: "Phone" },
    })
    // Spent: the page asks for another, which is the same row's.
    expect(devices.verify(first.ticket, { origin: page })).toEqual({ refused: "ticket" })
    const second = devices.ticketFor(via, "Phone", false, page)!
    expect(devices.list().map(({ id }) => id)).toEqual([row!.id])
    later(2 * 60_000)
    expect(devices.verify(second.ticket, { origin: page })).toEqual({ refused: "ticket" })
    // From another page, refused, and spent all the same.
    const third = devices.ticketFor(via, "Phone", false, page)!
    expect(devices.verify(third.ticket, { origin: "https://evil.example.com" })).toBe(false)
    expect(devices.verify(third.ticket, { origin: page })).toEqual({ refused: "ticket" })
    // A few at once per page: one asking in a loop drops its own oldest, never others'.
    const other = devices.ticketFor({ ...via, device: "q".repeat(22) }, "Tablet", false, page)!
    const many = Array.from({ length: 5 }, () => devices.ticketFor(via, "Phone", false, page)!)
    expect(devices.verify(many[0]!.ticket, { origin: page })).toEqual({ refused: "ticket" })
    expect(devices.verify(many[4]!.ticket, { origin: page })).toMatchObject({ device: {} })
    expect(devices.verify(other.ticket, { origin: page })).toMatchObject({
      device: { name: "Tablet" },
    })
    // A ticket never made is as one spent.
    expect(devices.verify(`ndt_${"x".repeat(43)}`, { origin: page })).toEqual({ refused: "ticket" })
  })

  it("makes none over a row signed out here unless the person asked, and ends tickets with it", () => {
    const { devices } = setUp()
    const ticket = devices.ticketFor(via, "Phone", false, page)!
    const [row] = devices.list()
    devices.revoke(row!.id, ownerSession)
    expect(devices.verify(ticket.ticket, { origin: page })).toEqual({ refused: "ticket" })
    expect(devices.ticketFor(via, "Phone", false, page)).toBeNull()
    const asked = devices.ticketFor(via, "Phone", true, page)!
    const [again] = devices.list()
    expect(again!.id).not.toBe(row!.id)
    expect(devices.verify(asked.ticket, { origin: page })).toEqual({
      device: { id: again!.id, name: "Phone" },
    })
  })

  it("keeps the page's name as it is named now", () => {
    const { devices } = setUp()
    devices.ticketFor(via, "Phone", false, page)
    devices.ticketFor(via, "Lost phone", false, page)
    expect(devices.list().map(({ name }) => name)).toEqual(["Lost phone"])
  })
})

describe("devices minted at a linked runner's asking", () => {
  const runner = "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a"
  const app = { runner, device: "a".repeat(22) }

  it("renames the rows kept for a runner's devices as it says, and tells of its own renamed", () => {
    const { store, devices, lines } = setUp()
    const told: { id: string; name: string }[] = []
    devices.onRenamed((device) => void told.push(device))
    const phone = { runner, device: "p".repeat(22) }
    devices.mintFor(phone, "Phone", false)
    devices.mintFor(app, "laptop app", false)
    const own = devices.mint("Tablet", ownerSession).device
    // Only this runner's own devices are named to linked runners, and told when renamed.
    expect(devices.names()).toEqual([{ id: own.id, name: "Tablet" }])
    devices.rename(own.id, "Old tablet", ownerSession)
    expect(told).toEqual([{ id: own.id, name: "Old tablet" }])
    const carried = devices.list().find(({ name }) => name === "Phone")!
    devices.rename(carried.id, "Renamed here", ownerSession)
    expect(told).toHaveLength(1)
    // The runner names its own device anew; an id it named nothing for here is skipped.
    devices.renameFor(runner, [
      { id: phone.device, name: "Work phone" },
      { id: "x".repeat(22), name: "Nothing" },
    ])
    devices.renameFor("0b5a1d3c-2f4e-4a6b-8c9d-1e2f3a4b5c6d", [{ id: app.device, name: "Other" }])
    expect(devices.list().map(({ name }) => name)).toEqual([
      "Work phone",
      "laptop app",
      "Old tablet",
    ])
    // One signed out here keeps its name, and nothing is said of a rename that didn't take.
    devices.revokeFor(app)
    const said = lines.length
    devices.renameFor(runner, [{ id: app.device, name: "Old laptop app" }])
    expect(lines.length).toBe(said)
    store.close()
  })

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

import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto"

import { WireError } from "@novadeck/wire"
import type { Session } from "@novadeck/wire/server"

import { Devices, type DevicePool } from "../devices/devices.js"
import { keyId } from "../devices/key.js"
import { describe, expect, it } from "../test.js"
import { WorkspaceStore } from "../workspaces/store.js"
import { LinkDevices, type LinkDevicesOptions } from "./devices.js"

const vps = { id: "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a", name: "vps", word: "vps" }
const owner = { principal: { owner: true } } as Session
const phone = { principal: { device: { id: "p".repeat(22), name: "Phone" } } } as Session
// A frontend minted here at another linked runner's asking.
const carriedPhone = { principal: { device: { id: "v".repeat(22), name: "Phone" } } } as Session

type Asked = { device: unknown; revoke: boolean; asked?: boolean; origin?: string }

// The person's frontends over fake links: `up` says whether vps's link is up, at what revision,
// and what its `link.device` answers.
type Link = {
  revision: number
  answer?: (input: Asked) => Promise<unknown>
  names?: (input: unknown) => Promise<void>
}

const setUp = (link: Link | null, poolKey?: (id: string) => boolean) => {
  const asked: Asked[] = []
  const told: unknown[] = []
  const renamed: ((device: { id: string; name: string }) => void)[] = []
  const renamedFor: unknown[][] = []
  // One session per connection of the link, as the links give.
  const sessions = new WeakMap<Link, unknown>()
  const pending = new Map<string, string[]>()
  const listeners = new Set<() => void>()
  let up = link
  const revoked: ((device: { id: string; name: string }) => void)[] = []
  const forgotten: string[][] = []
  const minted: unknown[][] = []
  const ticketed: unknown[][] = []
  const dropHooks: ((runnerId: string, session: never) => Promise<void>)[] = []
  const options: LinkDevicesOptions = {
    ...(poolKey && { poolKey }),
    links: {
      runner: (id) => (id === vps.id ? vps : undefined),
      runners: () => [vps.id],
      // A machine removed here, yet to be told.
      untold: () => [gone],
      session: () => {
        if (up === null) return undefined
        const current = up
        if (!sessions.has(current))
          sessions.set(current, {
            revision: current.revision,
            client: {
              link: {
                device: (input: Asked) => {
                  asked.push(input)
                  return current.answer?.(input) ?? Promise.resolve({ credential: "ndd_x" })
                },
                names: (input: unknown) => {
                  told.push(input)
                  return current.names?.(input) ?? Promise.resolve()
                },
              },
            },
          })
        return sessions.get(current) as never
      },
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      onDrop: (hook) => {
        dropHooks.push(hook)
        return () => {}
      },
    },
    records: {
      revokes: (id) => pending.get(id) ?? [],
      keepRevokes: (id, ids) => void pending.set(id, [...ids]),
    },
    devices: {
      mintFor: (...args) => {
        minted.push(args)
        return null
      },
      ticketFor: (...args) => {
        ticketed.push(args)
        return { ticket: "ndt_t", expiresAt: 5_000 }
      },
      revokeFor: () => {},
      forgetUnlinked: (linked) => void forgotten.push([...linked]),
      onRevoked: (listener) => {
        revoked.push(listener)
        return () => {}
      },
      onRenamed: (listener) => {
        renamed.push(listener)
        return () => {}
      },
      names: () => [{ id: "p".repeat(22), name: "Phone" }],
      renameFor: (...args) => void renamedFor.push(args),
    },
    deviceRecords: {
      find: (id) =>
        ({
          name: id === "p".repeat(22) ? "Phone" : "?",
          via: id === "v".repeat(22) ? { runner: "r", device: "d" } : null,
        }) as never,
    },
    appId: () => "a".repeat(22),
  }
  const devices = new LinkDevices(options)
  return {
    devices,
    asked,
    pending,
    forgotten,
    minted,
    ticketed,
    revoke: (id: string) => revoked.forEach((listener) => listener({ id, name: "Phone" })),
    rename: (id: string, name: string) => renamed.forEach((listener) => listener({ id, name })),
    told,
    renamedFor,
    // vps was removed here: what waits for it goes over `session` before it is told.
    drop: (session: unknown) =>
      Promise.all(dropHooks.map((hook) => hook(vps.id, session as never))),
    bring: (next: typeof link) => {
      up = next
      listeners.forEach((listener) => listener())
    },
  }
}

const gone = "9b1c2d3e-4f50-4a6b-8c7d-0e1f2a3b4c5d"

describe("a frontend asking for a credential on a linked machine", () => {
  it("keeps dormant bound phones on the legacy credential path until a device pool is committed", async ({
    resources,
  }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    let pool: DevicePool | undefined
    const local = new Devices(store.devices, { pool: { current: () => pool } })
    const key = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({
      format: "jwk",
    })
    const publicKey = Buffer.concat([
      Buffer.from([4]),
      Buffer.from(key.x!, "base64url"),
      Buffer.from(key.y!, "base64url"),
    ])
    const id = keyId(publicKey)
    const slot = "a".repeat(26)
    const epoch = randomBytes(16).toString("base64url")
    const runnerId = randomUUID()
    store.devices.add({
      id,
      name: "Phone",
      publicKey,
      createdAt: 1,
      origin: `https://${slot}.example`,
      binding: { slot, epoch, pairedBy: runnerId },
    })
    const test = setUp({ revision: 52 }, (device) => local.isPoolKey(device))
    resources.defer(() => test.devices.close())
    const session = { principal: { device: { id, name: "Phone" } } } as Session
    await expect(test.devices.credential(vps.id, false, session)).resolves.toEqual({
      credential: "ndd_x",
    })
    expect(test.asked).toHaveLength(1)
    const self = {
      runnerId,
      member: randomBytes(16).toString("base64url"),
      hostKey: randomBytes(32),
    }
    pool = {
      slot,
      epoch,
      origin: `https://${slot}.example`,
      self,
      members: [self],
      neighbours: [],
      drops: [],
    }
    await expect(test.devices.credential(vps.id, false, session)).resolves.toEqual({
      credential: null,
      refused: "outdated",
    })
    expect(test.asked).toHaveLength(1)
  })

  it("refuses a frontend minted here at another runner's asking, which follows from there", async () => {
    const { devices, asked } = setUp({ revision: 37 })
    await expect(devices.credential(vps.id, false, carriedPhone)).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
    expect(asked).toEqual([])
  })

  it("forgets the devices minted for a runner no longer linked, as the links change", () => {
    const { forgotten, bring } = setUp(null)
    bring(null)
    expect(forgotten.at(-1)).toEqual([vps.id])
  })

  it("names the owner as the runner's app, a device as itself, and passes the person's ask", async () => {
    const { devices, asked } = setUp({ revision: 37 })
    await devices.credential(vps.id, false, owner)
    await devices.credential(vps.id, true, phone)
    expect(asked).toEqual([
      { device: { app: "a".repeat(22) }, revoke: false },
      { device: { id: "p".repeat(22), name: "Phone" }, revoke: false, asked: true },
    ])
  })

  it("names an owner's page apart from the desktop app, so neither replaces the other there", async () => {
    const { devices, asked } = setUp({ revision: 39 })
    await devices.credential(vps.id, false, owner)
    await devices.credential(vps.id, false, {
      ...owner,
      origin: "http://127.0.0.1:5173",
    } as Session)
    const [app, page] = asked.map(({ device }) => device as { app: string })
    expect(app).toEqual({ app: "a".repeat(22) })
    expect(page!.app).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(page!.app).not.toBe(app!.app)
    expect(asked[1]!.origin).toBe("http://127.0.0.1:5173")
  })

  it("names the page a device signed in from, and passes on the ticket that machine gives it", async () => {
    const { devices, asked } = setUp({
      revision: 39,
      answer: async () => ({ credential: "ndt_t", expiresAt: 5_000 }),
    })
    const page = { ...phone, origin: "https://vps.example.com" } as Session
    await expect(devices.credential(vps.id, false, page)).resolves.toEqual({
      credential: "ndt_t",
      expiresAt: 5_000,
    })
    expect(asked).toEqual([
      {
        device: { id: "p".repeat(22), name: "Phone" },
        revoke: false,
        origin: "https://vps.example.com",
      },
    ])
    // A machine before 39 would mint a credential good from anywhere: a page asks it for none.
    const older = setUp({ revision: 38 })
    await expect(older.devices.credential(vps.id, false, page)).resolves.toEqual({
      credential: null,
      refused: "outdated",
    })
    expect(older.asked).toEqual([])
    // A frontend that is no page asks it as before.
    await older.devices.credential(vps.id, false, phone)
    expect(older.asked).toHaveLength(1)
  })

  it("says a machine not linked, one not reached now, or one too old to mint, apart", async () => {
    await expect(setUp(null).devices.credential("x", false, owner)).rejects.toMatchObject({
      code: "NOT_FOUND",
    })
    await expect(setUp(null).devices.credential(vps.id, false, owner)).resolves.toEqual({
      credential: null,
      refused: "unreachable",
    })
    await expect(setUp({ revision: 36 }).devices.credential(vps.id, false, owner)).resolves.toEqual(
      { credential: null, refused: "outdated" },
    )
    // Lost on the way: not up after all. That machine's own refusal, in its words.
    const lost = setUp({ revision: 37, answer: () => Promise.reject(new Error("lost")) })
    await expect(lost.devices.credential(vps.id, false, owner)).resolves.toEqual({
      credential: null,
      refused: "unreachable",
    })
    const full = setUp({
      revision: 37,
      answer: () => Promise.reject(new WireError("CONFLICT", "The runner has 64 devices.")),
    })
    await expect(full.devices.credential(vps.id, false, owner)).rejects.toMatchObject({
      code: "CONFLICT",
      message: "vps: The runner has 64 devices.",
    })
    const signedOut = setUp({ revision: 37, answer: async () => ({ credential: null }) })
    await expect(signedOut.devices.credential(vps.id, false, owner)).resolves.toEqual({
      credential: null,
      refused: "signed-out",
    })
  })
})

describe("a linked runner asking for one of its frontends", () => {
  it("gives a page the runner named a ticket bound to it, and its desktop app a credential", () => {
    const { devices, minted, ticketed } = setUp(null)
    const link = { principal: { link: { runnerId: vps.id, name: "vps" } } } as Session
    expect(
      devices.device(
        {
          device: { id: "p".repeat(22), name: "Phone" },
          revoke: false,
          origin: "https://vps.example.com",
        },
        link,
      ),
    ).toEqual({ credential: "ndt_t", expiresAt: 5_000 })
    devices.device({ device: { app: "a".repeat(22) }, revoke: false }, link)
    expect(ticketed).toEqual([
      [{ runner: vps.id, device: "p".repeat(22) }, "Phone", false, "https://vps.example.com"],
    ])
    expect(minted).toEqual([[{ runner: vps.id, device: "a".repeat(22) }, "vps app", false]])
  })
})

describe("a device renamed", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

  it("is renamed on a linked machine at once, and every name goes once per connection", async () => {
    const { rename, bring, told } = setUp(null)
    // Away: nothing to send it over, and nothing kept.
    rename("p".repeat(22), "Work phone")
    expect(told).toEqual([])
    // Up: every device's name, once for that connection, however often the links change.
    const first = { revision: 40 }
    bring(first)
    bring(first)
    await settle()
    expect(told).toEqual([{ devices: [{ id: "p".repeat(22), name: "Phone" }] }])
    rename("p".repeat(22), "Work phone")
    await settle()
    expect(told.at(-1)).toEqual({ devices: [{ id: "p".repeat(22), name: "Work phone" }] })
    // A new connection hears them all again.
    bring({ revision: 40 })
    await settle()
    expect(told).toHaveLength(3)
  })

  it("tells them all again where a connection didn't take them, and none to a runner before 40", async () => {
    let refuse = true
    const link = {
      revision: 40,
      names: () => (refuse ? Promise.reject(new Error("lost")) : Promise.resolve()),
    }
    const { bring, told } = setUp(null)
    bring(link)
    await settle()
    refuse = false
    bring(link)
    await settle()
    expect(told).toHaveLength(2)
    const older = setUp(null)
    older.bring({ revision: 39 })
    older.rename("p".repeat(22), "Work phone")
    await settle()
    expect(older.told).toEqual([])
  })

  it("renames the rows kept for a linked runner's devices, as only a linked runner may", () => {
    const { devices, renamedFor } = setUp(null)
    const named = [{ id: "p".repeat(22), name: "Work phone" }]
    devices.names(named, { principal: { link: { runnerId: vps.id, name: "vps" } } } as Session)
    expect(renamedFor).toEqual([[vps.id, named]])
    expect(() => devices.names(named, phone)).toThrow(
      expect.objectContaining({ code: "FORBIDDEN" }),
    )
  })

  it("asks for a credential by the name the device goes by now, not when it connected", async () => {
    const { devices, asked } = setUp({ revision: 40 })
    const renamedPhone = {
      principal: { device: { id: "p".repeat(22), name: "Old phone" } },
    } as Session
    await devices.credential(vps.id, false, renamedPhone)
    expect(asked).toEqual([{ device: { id: "p".repeat(22), name: "Phone" }, revoke: false }])
  })
})

describe("a device signed out here", () => {
  it("waits for a linked machine that can't take it, and is sent once its link is up", async () => {
    const { revoke, bring, pending, asked } = setUp(null)
    revoke("p".repeat(22))
    expect(pending.get(vps.id)).toEqual(["p".repeat(22)])
    // Up, but refusing: it waits still.
    bring({ revision: 37, answer: () => Promise.reject(new Error("lost")) })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(pending.get(vps.id)).toEqual(["p".repeat(22)])
    bring({ revision: 37 })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(pending.get(vps.id)).toEqual([])
    expect(asked.at(-1)).toEqual({ device: { id: "p".repeat(22), name: "Phone" }, revoke: true })
  })

  it("waits for a machine removed here too, which takes it before it is told", () => {
    const { revoke, pending } = setUp(null)
    revoke("p".repeat(22))
    expect(pending.get(gone)).toEqual(["p".repeat(22)])
  })

  it("goes to a machine removed here before it is told to forget the link", async () => {
    const { revoke, drop, pending } = setUp(null)
    revoke("p".repeat(22))
    const told: unknown[] = []
    await drop({
      revision: 38,
      client: { link: { device: (input: unknown) => (told.push(input), Promise.resolve({})) } },
    })
    expect(told).toEqual([{ device: { id: "p".repeat(22), name: "Phone" }, revoke: true }])
    expect(pending.get(vps.id)).toEqual([])
  })
})

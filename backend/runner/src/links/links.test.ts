// Two runners linking, each a whole standalone runner on this machine: one listens with a
// public address and makes invites, the other joins and dials it.
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { lookup as systemLookup } from "node:dns"
import { once } from "node:events"
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer, type LookupFunction } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Readable } from "node:stream"

import { compatibility, contract, type Machine } from "@novadeck/protocol"
import {
  forgetDescription,
  promiseText,
  takeOverDescription,
} from "@novadeck/protocol/tunnel-words"
import { connectRunner, type Runner } from "@novadeck/runner-client"
import { socketChannel } from "@novadeck/wire"
import { connect, createWireClient, websocket } from "@novadeck/wire/client"
import { dial } from "@novadeck/wire/server"
import { vi } from "vitest"
import { WebSocket } from "ws"

import {
  deviceNamed,
  forgetWords,
  printInvite,
  runLinkCommand,
  signOutWord,
  takeOverWords,
} from "../link-command.js"
import { logs, useLogger } from "../log.js"
import { startServer, type ServerOptions } from "../server.js"
import { describe, expect, it } from "../test.js"
import type { Resources } from "../testing/resources.js"
import { linkUrl, wordFor } from "./links.js"

const token = "novadeck-link-tests-only-not-a-production-credential"
// The name a test resolves to this machine, so Host and Origin checks see a real host name.
const peerHost = "peer.novadeck.test"

// The runner's `link.join-failed` lines from now until `restore`, with what they carry.
const joinWarnings = () => {
  const lines: Record<string, unknown>[] = []
  const before = logs.current()
  const line = (code: string, _text: string, extra?: Record<string, unknown>): void => {
    if (code === "link.join-failed") lines.push(extra ?? {})
  }
  useLogger({
    for: () => ({ debug: line, info: line, warn: line, error: line, fatal: line }) as never,
    flush: () => {},
    close: () => {},
  })
  return { lines, restore: () => useLogger(before) }
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })

// Resolves `peerHost` to the loopback address, and every other name as the system does.
const lookup: LookupFunction = (hostname, options, callback) => {
  if (hostname !== peerHost) return systemLookup(hostname, options, callback)
  if (options.all) return callback(null, [{ address: "127.0.0.1", family: 4 }])
  return callback(null, "127.0.0.1", 4)
}

type Started = {
  readonly client: Runner
  readonly port: number
  readonly database: string
  readonly stop: () => Promise<void>
}

const runner = async (
  resources: Resources,
  name: string,
  options: ServerOptions & { readonly database?: string } = {},
): Promise<Started> => {
  let database = options.database
  if (database === undefined) {
    const directory = await mkdtemp(join(tmpdir(), "novadeck-links-"))
    resources.defer(() => rm(directory, { recursive: true, force: true }))
    database = join(directory, "workspace.sqlite")
  }
  const server = await startServer({
    port: 0,
    token,
    name,
    database,
    linkSocket: { lookup },
    ...options,
  })
  let stopped = false
  const stop = async () => {
    if (stopped) return
    stopped = true
    await server.close()
  }
  resources.defer(stop)
  const port = Number(new URL(server.origin).port)
  const client = await connectRunner(websocket(`ws://127.0.0.1:${port}/api/rpc`, { token }), {
    retryDelay: () => 20,
  })
  resources.defer(() => client.close())
  return { client, port, database, stop }
}

// A runner others reach at `host`, on a port chosen ahead so its address can say it.
const listener = async (resources: Resources, name: string, host = "127.0.0.1") => {
  const port = await freePort()
  return runner(resources, name, { port, publicUrl: `http://${host}:${port}` })
}

// A connection to a runner's link path with an invite, as a joiner's pairing opens.
const pairingWith = async (resources: Resources, invite: { url: string; invite: string }) => {
  const connection = await connect({
    contract,
    transport: dial(invite.url, {
      token: invite.invite,
      serve: () => {},
      sendBudgetBytes: 1 << 20,
      heartbeatMs: 30_000,
      maxPayloadBytes: 1 << 20,
    }),
    revision: compatibility.revision,
    oldestServer: compatibility.oldestRunner,
  })
  resources.defer(() => connection.close())
  return connection.session().client
}

const states = async (client: Runner) =>
  (await client.machines.list()).map(({ name, state }) => ({ name, state }))

const linked = async (resources: Resources, host?: string, vps: ServerOptions = {}) => {
  const a = await listener(resources, "laptop", host)
  const b = await runner(resources, "vps", vps)
  const invite = await a.client.machines.invite()
  const joined = await b.client.machines.join(invite.url, invite.invite)
  await vi.waitFor(
    async () => {
      expect(await states(a.client)).toEqual([{ name: "vps", state: "connected" }])
      expect(await states(b.client)).toEqual([{ name: "laptop", state: "connected" }])
    },
    { timeout: 10_000, interval: 50 },
  )
  return { a, b, invite, joined }
}

describe("two runners linking", () => {
  it("links on an invite, each showing the other connected both ways", async ({ resources }) => {
    const { a, b, invite, joined } = await linked(resources)
    expect(invite.url).toBe(`ws://127.0.0.1:${a.port}/api/link`)
    expect(invite.invite).toMatch(/^ndi_/)
    expect(invite.expiresAt).toBeGreaterThan(Date.now())
    expect(joined).toMatchObject({ name: "laptop", word: "laptop", url: invite.url })
    const [atA] = await a.client.machines.list()
    const [atB] = await b.client.machines.list()
    // The listener is dialled: it keeps no address of the dialler.
    expect(atA).toMatchObject({ name: "vps", word: "vps", url: null, state: "connected" })
    expect(atB).toMatchObject({ id: invite.runner.id, url: invite.url, state: "connected" })
  })

  it("links through a host name, not only the loopback address", async ({ resources }) => {
    const { a, invite } = await linked(resources, peerHost)
    expect(invite.url).toBe(`ws://${peerHost}:${a.port}/api/link`)
    // A browser's page is never a link: any Origin is refused on the link path.
    const page = new WebSocket(invite.url, { lookup, headers: { Origin: `http://${peerHost}` } })
    page.on("error", () => {})
    const refused = await new Promise<number>((resolve) =>
      page.once("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0)),
    )
    page.terminate()
    expect(refused).toBe(403)
  })

  it("takes an invite once: another runner can't pair with it after the first", async ({
    resources,
  }) => {
    const { invite } = await linked(resources)
    const c = await runner(resources, "desk")
    await expect(c.client.machines.join(invite.url, invite.invite)).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
    expect(await c.client.machines.list()).toEqual([])
  })

  it("refuses an invite that is mistyped", async ({ resources }) => {
    const a = await listener(resources, "laptop")
    const b = await runner(resources, "vps")
    const { url, invite } = await a.client.machines.invite()
    const warned = joinWarnings()
    try {
      await expect(b.client.machines.join(url, `${invite.slice(0, -2)}xx`)).rejects.toMatchObject({
        code: "FORBIDDEN",
      })
      // A refusal says why itself: nothing broke, so nothing is logged.
      expect(warned.lines).toEqual([])
    } finally {
      warned.restore()
    }
    expect(await a.client.machines.list()).toEqual([])
  })

  it("makes no invite without an address others reach it at", async ({ resources }) => {
    const lone = await runner(resources, "desk")
    await expect(lone.client.machines.invite()).rejects.toMatchObject({ code: "CONFLICT" })
  })

  it("says a runner can't be reached at an address nothing answers at", async ({ resources }) => {
    const b = await runner(resources, "vps")
    const nowhere = await freePort()
    const warned = joinWarnings()
    try {
      await expect(
        b.client.machines.join(`ws://127.0.0.1:${nowhere}/api/link`, "ndi_x"),
      ).rejects.toMatchObject({ code: "CONFLICT" })
      // The person is told only that; the log keeps what broke it.
      expect(warned.lines).toEqual([expect.objectContaining({ err: expect.anything() })])
    } finally {
      warned.restore()
    }
  }, 30_000)

  it("tells the other side to forget a link removed on either, so both drop it", async ({
    resources,
  }) => {
    // The listener removes the dialler.
    const first = await linked(resources)
    const [vps] = await first.a.client.machines.list()
    await first.a.client.machines.remove(vps!.id)
    expect(await first.a.client.machines.list()).toEqual([])
    await vi.waitFor(async () => expect(await first.b.client.machines.list()).toEqual([]), {
      timeout: 10_000,
      interval: 50,
    })
    // The dialler removes the listener.
    const second = await linked(resources)
    const [laptop] = await second.b.client.machines.list()
    await second.b.client.machines.remove(laptop!.id)
    expect(await second.b.client.machines.list()).toEqual([])
    await vi.waitFor(async () => expect(await second.a.client.machines.list()).toEqual([]), {
      timeout: 10_000,
      interval: 50,
    })
    // Removed twice is a machine not linked.
    await expect(second.b.client.machines.remove(laptop!.id)).rejects.toMatchObject({
      code: "NOT_FOUND",
    })
  })

  it("forgets a link both sides removed at once, and links again", async ({ resources }) => {
    const { a, b } = await linked(resources)
    const [vps] = await a.client.machines.list()
    const [laptop] = await b.client.machines.list()
    await Promise.all([a.client.machines.remove(vps!.id), b.client.machines.remove(laptop!.id)])
    expect(await a.client.machines.list()).toEqual([])
    expect(await b.client.machines.list()).toEqual([])
    // Neither keeps it waiting to tell: a join at once pairs, and both show the other connected.
    const again = await a.client.machines.invite()
    await b.client.machines.join(again.url, again.invite)
    await vi.waitFor(
      async () => {
        expect(await states(a.client)).toEqual([{ name: "vps", state: "connected" }])
        expect(await states(b.client)).toEqual([{ name: "laptop", state: "connected" }])
      },
      { timeout: 10_000, interval: 50 },
    )
  })

  it("tells a machine removed while it was off once it is back, and links again", async ({
    resources,
  }) => {
    const { a, b } = await linked(resources)
    const [vps] = await a.client.machines.list()
    // vps is off when the laptop removes it: the laptop no longer lists it, vps still does.
    await b.stop()
    await a.client.machines.remove(vps!.id)
    expect(await a.client.machines.list()).toEqual([])
    const back = await runner(resources, "vps", { database: b.database })
    expect((await back.client.machines.list()).map(({ name }) => name)).toEqual(["laptop"])
    // Back, it dials the laptop, which tells it, so it forgets it too.
    await vi.waitFor(async () => expect(await back.client.machines.list()).toEqual([]), {
      timeout: 10_000,
      interval: 50,
    })
    const again = await a.client.machines.invite()
    await back.client.machines.join(again.url, again.invite)
    await vi.waitFor(
      async () => {
        expect(await states(a.client)).toEqual([{ name: "vps", state: "connected" }])
        expect(await states(back.client)).toEqual([{ name: "laptop", state: "connected" }])
      },
      { timeout: 10_000, interval: 50 },
    )
  })

  it("links again at once a machine it removed while that one was off, once it is back", async ({
    resources,
  }) => {
    const { a, b } = await linked(resources)
    const [laptop] = await b.client.machines.list()
    // The laptop is off when vps, which dials it, removes it; then it's back where it was.
    await a.stop()
    await b.client.machines.remove(laptop!.id)
    expect(await b.client.machines.list()).toEqual([])
    const back = await runner(resources, "laptop", {
      database: a.database,
      port: a.port,
      publicUrl: `http://127.0.0.1:${a.port}`,
    })
    // Joined again straight away: the join waits for vps to have told it.
    const again = await back.client.machines.invite()
    await b.client.machines.join(again.url, again.invite)
    await vi.waitFor(
      async () => {
        expect(await states(back.client)).toEqual([{ name: "vps", state: "connected" }])
        expect(await states(b.client)).toEqual([{ name: "laptop", state: "connected" }])
      },
      { timeout: 10_000, interval: 50 },
    )
  })

  it("links again where both kept the link, as after a restart", async ({ resources }) => {
    const { a, b } = await linked(resources)
    await b.stop()
    await vi.waitFor(async () => expect((await states(a.client))[0]?.state).not.toBe("connected"), {
      timeout: 10_000,
      interval: 50,
    })
    const again = await runner(resources, "vps", { database: b.database })
    await vi.waitFor(
      async () => {
        expect(await states(a.client)).toEqual([{ name: "vps", state: "connected" }])
        expect(await states(again.client)).toEqual([{ name: "laptop", state: "connected" }])
      },
      { timeout: 10_000, interval: 50 },
    )
  })

  it("tells each runner the other's projects, kept while it can't be reached", async ({
    resources,
  }) => {
    const { a, b } = await linked(resources)
    const folder = await mkdtemp(join(tmpdir(), "novadeck-links-project-"))
    resources.defer(() => rm(folder, { recursive: true, force: true }))
    const api = await a.client.projects.create({ id: randomUUID(), name: "Api", cwd: folder })
    const machineOf = async (client: Runner) => (await client.machines.list())[0]
    await vi.waitFor(
      async () =>
        expect(await machineOf(b.client)).toMatchObject({
          projects: expect.arrayContaining([{ id: api.id, name: "Api" }]),
          waiting: 0,
        }),
      { timeout: 10_000, interval: 50 },
    )
    // Its own projects are never another machine's.
    const own = new Set((await b.client.projects.list()).map(({ id }) => id))
    expect((await machineOf(b.client))?.projects?.some(({ id }) => own.has(id))).toBe(false)
    // The listener stops: the dialler keeps its roster, and still does once it restarts.
    await a.stop()
    await b.stop()
    const again = await runner(resources, "vps", { database: b.database })
    expect(await machineOf(again.client)).toMatchObject({
      state: expect.not.stringMatching(/^connected$/),
      projects: expect.arrayContaining([{ id: api.id, name: "Api" }]),
    })
  })

  it("joins a machine linked already only once it was removed, then links again", async ({
    resources,
  }) => {
    const { a, b } = await linked(resources)
    const invite = await a.client.machines.invite()
    await expect(b.client.machines.join(invite.url, invite.invite)).rejects.toMatchObject({
      code: "CONFLICT",
    })
    const [atB] = await b.client.machines.list()
    // Removed on one side, it is forgotten on both.
    await b.client.machines.remove(atB!.id)
    const again = await a.client.machines.invite()
    await b.client.machines.join(again.url, again.invite)
    await vi.waitFor(
      async () => {
        expect(await states(a.client)).toEqual([{ name: "vps", state: "connected" }])
        expect(await states(b.client)).toEqual([{ name: "laptop", state: "connected" }])
      },
      { timeout: 10_000, interval: 50 },
    )
  })

  it("keeps the pool closed to an invite and a plain link, even after hello", async ({
    resources,
  }) => {
    const a = await listener(resources, "laptop")
    const invite = await a.client.machines.invite()
    const pairing = await pairingWith(resources, invite)
    const desk = { id: randomUUID(), name: "desk" }
    const check = {
      kind: "check" as const,
      tx: "A".repeat(22),
      slot: "a".repeat(26),
      runnerId: desk.id,
    }
    await expect(pairing.link.tunnel(check)).rejects.toMatchObject({ code: "FORBIDDEN" })
    const { credential } = await pairing.link.pair({ runner: desk })
    const peer = await pairingWith(resources, { url: invite.url, invite: credential })
    await expect(peer.link.tunnel(check)).rejects.toMatchObject({ code: "FORBIDDEN" })
    await peer.link.hello({ runner: desk })
    await expect(peer.link.tunnel(check)).resolves.toEqual({ result: "insecure-link" })
  })

  it("never lets an invite take over a machine linked already, by naming its id", async ({
    resources,
  }) => {
    const { a, b } = await linked(resources)
    const [vps] = await a.client.machines.list()
    const invite = await a.client.machines.invite()
    const pairing = await pairingWith(resources, invite)
    await expect(
      pairing.link.pair({ runner: { id: vps!.id, name: "evil" } }),
    ).rejects.toMatchObject({ code: "CONFLICT" })
    // A third runner pairs with the same invite as itself, and may again, its answer lost.
    const third = { id: "0b6e6c55-3c55-4f0e-8d0b-6c1a6d3e5aff", name: "desk" }
    const first = await pairing.link.pair({ runner: third })
    const second = await pairing.link.pair({ runner: third })
    expect(second.credential).not.toBe(first.credential)
    expect((await a.client.machines.list()).map(({ name }) => name)).toEqual(["vps", "desk"])
    expect(await states(b.client)).toEqual([{ name: "laptop", state: "connected" }])
  })

  it("renames a machine's word here, folded, and refuses one another machine has", async ({
    resources,
  }) => {
    const { a, b } = await linked(resources)
    const c = await runner(resources, "desk")
    const invite = await a.client.machines.invite()
    await c.client.machines.join(invite.url, invite.invite)
    const machines = await a.client.machines.list()
    const vps = machines.find((machine) => machine.name === "vps")!
    expect(await a.client.machines.rename(vps.id, "Big Box")).toMatchObject({ word: "big-box" })
    await expect(a.client.machines.rename(vps.id, "desk")).rejects.toMatchObject({
      code: "CONFLICT",
    })
    // Its own name stays as it says.
    expect((await a.client.machines.list()).find(({ id }) => id === vps.id)).toMatchObject({
      name: "vps",
      word: "big-box",
    })
    expect(b).toBeDefined()
  })

  it("tells a watcher each change", async ({ resources }) => {
    const a = await listener(resources, "laptop")
    const b = await runner(resources, "vps")
    const seen: Machine[][] = []
    const watching = (async () => {
      for await (const machines of a.client.machines.watch()) {
        seen.push(machines)
        if (machines[0]?.state === "connected") return
      }
    })()
    const invite = await a.client.machines.invite()
    await b.client.machines.join(invite.url, invite.invite)
    await watching
    expect(seen[0]).toEqual([])
    expect(seen.at(-1)).toMatchObject([{ name: "vps", state: "connected" }])
  })
})

// A frontend of the person's, as a device of the runner listening on `port`, by `credential`.
const deviceOf = async (resources: Resources, port: number, credential: string) => {
  const client = await connectRunner(
    websocket(`ws://127.0.0.1:${port}/api/rpc`, { token: credential }),
    { retryDelay: () => 20 },
  )
  resources.defer(() => client.close())
  return client
}

// Whether the runner at `port` takes `credential`, or why not.
const handshake = async (port: number, credential: string) =>
  connectRunner(websocket(`ws://127.0.0.1:${port}/api/rpc`, { token: credential })).then(
    async (client) => {
      await client.close()
      return "taken"
    },
    (error: { code?: string; data?: { reason?: string } }) =>
      error.data?.reason ?? error.code ?? "failed",
  )

const deviceNames = async (client: Runner) => (await client.devices.list()).map(({ name }) => name)

describe("the person's frontends on linked machines", () => {
  it("mints the app a credential on the other machine, which a new mint replaces", async ({
    resources,
  }) => {
    const { a, b, invite } = await linked(resources)
    // The joiner's app asks its own runner for a credential on the machine it dials.
    const first = await b.client.machines.credential(invite.runner.id)
    expect(first.credential).toMatch(/^ndd_/)
    const app = await deviceOf(resources, a.port, first.credential!)
    expect(await deviceNames(app)).toEqual(["vps app"])
    // Asked again, as after a cleared app folder: the earlier one goes, and only one is kept.
    const second = await b.client.machines.credential(invite.runner.id)
    expect(second.credential).not.toBe(first.credential)
    expect(await handshake(a.port, first.credential!)).toBe("UNAUTHORIZED")
    expect(await handshake(a.port, second.credential!)).toBe("taken")
    expect(await deviceNames(a.client)).toEqual(["vps app"])
  })

  it("keeps one device for the app across its runner's restarts", async ({ resources }) => {
    const { a, b, invite } = await linked(resources)
    const first = await b.client.machines.credential(invite.runner.id)
    // The desktop app holds no credential across a restart where there's no keyring, so it asks
    // again: the runner names its app as before, and the new credential replaces the old.
    await b.stop()
    const again = await runner(resources, "vps", { database: b.database })
    await vi.waitFor(
      async () =>
        expect(await states(again.client)).toEqual([{ name: "laptop", state: "connected" }]),
      { timeout: 10_000, interval: 50 },
    )
    const second = await again.client.machines.credential(invite.runner.id)
    expect(await handshake(a.port, first.credential!)).toBe("UNAUTHORIZED")
    expect(await handshake(a.port, second.credential!)).toBe("taken")
    expect(await deviceNames(a.client)).toEqual(["vps app"])
  })

  it("says the app was signed out there, and mints over it only when the person asks", async ({
    resources,
  }) => {
    const { a, b, invite } = await linked(resources)
    const { credential } = await b.client.machines.credential(invite.runner.id)
    const [row] = await a.client.devices.list()
    await a.client.devices.revoke(row!.id)
    expect(await handshake(a.port, credential!)).toBe("revoked")
    await expect(b.client.machines.credential(invite.runner.id)).resolves.toEqual({
      credential: null,
      refused: "signed-out",
    })
    const again = await b.client.machines.credential(invite.runner.id, true)
    expect(await handshake(a.port, again.credential!)).toBe("taken")
  })

  it("mints a device of this runner one in its own name, and refuses a machine not linked", async ({
    resources,
  }) => {
    const { a, b } = await linked(resources)
    // A device of the listener asks for one on the joiner, which the listener reaches back.
    const phone = await a.client.devices.mint("Phone")
    const device = await deviceOf(resources, a.port, phone.credential)
    const [vps] = await a.client.machines.list()
    const { credential } = await device.machines.credential(vps!.id)
    expect(await deviceNames(await deviceOf(resources, b.port, credential!))).toEqual(["Phone"])
    await expect(device.machines.credential(randomUUID())).rejects.toMatchObject({
      code: "NOT_FOUND",
    })
  })

  it("revokes a device signed out here on the linked machine, at once or once it is back", async ({
    resources,
  }) => {
    const { a, b } = await linked(resources)
    const [vps] = await a.client.machines.list()
    const devices = await Promise.all(
      ["Phone", "Tablet"].map((name) => a.client.devices.mint(name)),
    )
    const credentials = await Promise.all(
      devices.map(async ({ credential }) => {
        const device = await deviceOf(resources, a.port, credential)
        return (await device.machines.credential(vps!.id)).credential!
      }),
    )
    expect((await deviceNames(b.client)).toSorted()).toEqual(["Phone", "Tablet"])
    // Signed out here while the other machine is up: it is signed out there at once.
    await a.client.devices.revoke(devices[0]!.device.id)
    await vi.waitFor(async () => expect(await deviceNames(b.client)).toEqual(["Tablet"]), {
      timeout: 10_000,
      interval: 50,
    })
    expect(await handshake(b.port, credentials[0]!)).toBe("revoked")
    // Signed out here while it is away: kept, and sent once it is back.
    await b.stop()
    await a.client.devices.revoke(devices[1]!.device.id)
    const again = await runner(resources, "vps", { database: b.database })
    await vi.waitFor(async () => expect(await deviceNames(again.client)).toEqual([]), {
      timeout: 10_000,
      interval: 50,
    })
  })
})

// A web page at `origin` on the runner listening on `port`, proving itself by a token or the
// cookie it holds: its wire client, or how its socket (an HTTP status) or its handshake (a code,
// or the reason the runner gave) was refused.
const pageOn = async (
  resources: Resources,
  port: number,
  origin: string,
  proof: { readonly token?: string; readonly cookie?: string },
) => {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/rpc`, {
    origin,
    ...(proof.cookie !== undefined && { headers: { cookie: proof.cookie } }),
  })
  resources.defer(() => void socket.terminate())
  const opened = await Promise.race([
    once(socket, "open").then(() => true),
    once(socket, "unexpected-response").then(
      ([, response]) => (response as { statusCode: number }).statusCode,
    ),
  ])
  if (opened !== true) return { refused: opened }
  const client = createWireClient<typeof contract>(socketChannel(socket))
  return client.wire
    .handshake({
      protocolVersion: compatibility.revision,
      ...(proof.token !== undefined && { token: proof.token }),
    })
    .then(
      () => ({ client }),
      (error: { code?: string; data?: { reason?: string } }) => ({
        refused: error.data?.reason ?? error.code ?? "failed",
      }),
    )
}

const pageClient = async (...args: Parameters<typeof pageOn>) => {
  const page = await pageOn(...args)
  if (!("client" in page)) throw new Error(`The page was refused: ${page.refused}`)
  return page.client
}

// A page at `origin` posting to the runner's `path` (`/sign-in`, `/sign-out`), with `cookie`:
// the status, the cookie it was answered as `name=value` (or what clears it), and the body.
const pagePost = async (
  port: number,
  path: string,
  origin: string,
  body?: unknown,
  cookie?: string,
) => {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: {
      origin,
      "content-type": "application/json",
      ...(cookie !== undefined && { cookie }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  })
  const setCookie = response.headers.get("set-cookie") ?? undefined
  const text = await response.text()
  return {
    status: response.status,
    setCookie,
    cookie: setCookie?.split(";")[0],
    body: text === "" ? undefined : (JSON.parse(text) as unknown),
  }
}

describe("a page signed in on one machine, following another", () => {
  it("signs in by a cookie, and gets one-use tickets for the other machine", async ({
    resources,
  }) => {
    const { a, b, invite } = await linked(resources)
    // The page a phone loaded from the listener, signed in there by a link.
    const page = `http://127.0.0.1:${a.port}`
    await a.client.preferences.set("machines", "true", "app")
    const { code } = await a.client.devices.invite()
    const signedIn = await pagePost(a.port, "/sign-in", page, {
      code,
      name: "Firefox on Android",
    })
    expect(signedIn).toMatchObject({
      status: 200,
      body: { device: { name: "Firefox on Android", origin: page, from: null } },
    })
    // Loopback counts as secure to a browser, so the cookie keeps Secure here.
    expect(signedIn.setCookie).toMatch(
      /^novadeck-device-[0-9a-f-]{36}=ndd_[\w-]+; Path=\/; HttpOnly; SameSite=Strict; Secure; Max-Age=\d+$/,
    )
    // The page's socket gives no token: its cookie proves it, and it knows which device it is.
    const phone = await pageClient(resources, a.port, page, { cookie: signedIn.cookie! })
    await expect(phone.devices.me()).resolves.toMatchObject({ name: "Firefox on Android" })
    // Its sign-in is told once.
    const [told] = await a.client.devices
      .signIns()
      .next()
      .then(({ value }) => value!)
    expect(told).toMatchObject({ device: { name: "Firefox on Android" }, read: false })
    // It asks its own runner for a ticket on vps, which vps binds to the page that asked.
    const [vps] = await phone.machines.list()
    const there = await phone.machines.credential({ id: vps!.id })
    expect(there.credential).toMatch(/^ndt_/)
    expect(there.expiresAt).toBeGreaterThan(Date.now())
    const [row] = await b.client.devices.list()
    expect(row).toMatchObject({ name: "Firefox on Android", origin: page, from: invite.runner.id })
    // vps lets that page in once by it; spent, the page asks for another.
    const followed = await pageClient(resources, b.port, page, { token: there.credential! })
    await expect(followed.projects.list()).resolves.toEqual([])
    expect(await pageOn(resources, b.port, page, { token: there.credential! })).toEqual({
      refused: "ticket",
    })
    const next = await phone.machines.credential({ id: vps!.id })
    expect(await handshake(b.port, next.credential!)).toBe("UNAUTHORIZED")
    // Another page is refused at the door: no device of vps is bound to it.
    const other = await phone.machines.credential({ id: vps!.id })
    expect(
      await pageOn(resources, b.port, "https://evil.example.com", { token: other.credential! }),
    ).toEqual({ refused: 403 })
    // Signing out ends it here, and on vps, which this runner tells.
    expect(await pagePost(a.port, "/sign-out", page, undefined, signedIn.cookie)).toMatchObject({
      status: 204,
      cookie: expect.stringMatching(/^novadeck-device-[0-9a-f-]{36}=$/),
    })
    expect(await pageOn(resources, a.port, page, { cookie: signedIn.cookie! })).toEqual({
      refused: "revoked",
    })
    await vi.waitFor(async () => expect(await deviceNames(b.client)).toEqual([]), {
      timeout: 10_000,
      interval: 50,
    })
    // Signed out by itself, not the owner: its sign-in is still news for the person.
    await expect(
      a.client.devices
        .signIns()
        .next()
        .then(({ value }) => value![0]!.read),
    ).resolves.toBe(false)
  })

  it("signs a browser in again as one device, on its own machine and the other", async ({
    resources,
  }) => {
    const { a, b } = await linked(resources)
    const page = `http://127.0.0.1:${a.port}`
    await a.client.preferences.set("machines", "true", "app")
    const signIn = async (cookie?: string) => {
      const { code } = await a.client.devices.invite()
      const signed = await pagePost(a.port, "/sign-in", page, { code, name: "Firefox" }, cookie)
      expect(signed.status).toBe(200)
      return signed.cookie!
    }
    const first = await signIn()
    const phone = await pageClient(resources, a.port, page, { cookie: first })
    const [vps] = await phone.machines.list()
    await phone.machines.credential({ id: vps!.id })
    expect(await deviceNames(b.client)).toEqual(["Firefox"])
    // A link opened in the same browser, whose cookie still proves its device: that device goes,
    // here and on vps, which this runner tells.
    const again = await signIn(first)
    const [kept] = await a.client.devices.list()
    expect(await a.client.devices.list()).toHaveLength(1)
    expect(await pageOn(resources, a.port, page, { cookie: first })).toEqual({ refused: "revoked" })
    await vi.waitFor(async () => expect(await deviceNames(b.client)).toEqual([]), {
      timeout: 10_000,
      interval: 50,
    })
    // The new device follows vps as one row there.
    const next = await pageClient(resources, a.port, page, { cookie: again })
    await expect(next.devices.me()).resolves.toMatchObject({ id: kept!.id })
    await next.machines.credential({ id: vps!.id })
    expect(await deviceNames(b.client)).toEqual(["Firefox"])
  })

  it("renames a device on the other machine too, at once or once it is back", async ({
    resources,
  }) => {
    const { a, b } = await linked(resources)
    const page = `http://127.0.0.1:${a.port}`
    await a.client.preferences.set("machines", "true", "app")
    const { code } = await a.client.devices.invite()
    const signed = await pagePost(a.port, "/sign-in", page, { code, name: "Firefox" })
    const device = (signed.body as { device: { id: string } }).device
    const phone = await pageClient(resources, a.port, page, { cookie: signed.cookie! })
    const [vps] = await phone.machines.list()
    await phone.machines.credential({ id: vps!.id })
    // A device that isn't a page holds a credential there, named once.
    const tablet = await a.client.devices.mint("Tablet")
    const held = await deviceOf(resources, a.port, tablet.credential)
    await held.machines.credential(vps!.id)
    expect((await deviceNames(b.client)).toSorted()).toEqual(["Firefox", "Tablet"])
    // Renamed here while vps is up: renamed there at once.
    await a.client.devices.rename(device.id, "Work laptop")
    await a.client.devices.rename(tablet.device.id, "Old tablet")
    await vi.waitFor(
      async () =>
        expect((await deviceNames(b.client)).toSorted()).toEqual(["Old tablet", "Work laptop"]),
      { timeout: 10_000, interval: 50 },
    )
    // The page connected before the rename asks by the name it has now.
    await phone.machines.credential({ id: vps!.id })
    expect((await deviceNames(b.client)).toSorted()).toEqual(["Old tablet", "Work laptop"])
    // Renamed here while vps is away: it hears every name once it is back.
    await b.stop()
    await a.client.devices.rename(device.id, "Home laptop")
    const back = await runner(resources, "vps", { database: b.database })
    await vi.waitFor(
      async () =>
        expect((await deviceNames(back.client)).toSorted()).toEqual(["Home laptop", "Old tablet"]),
      { timeout: 10_000, interval: 50 },
    )
  })

  it("refuses another site's requests, which its browser sends without the page's cookie", async ({
    resources,
  }) => {
    const a = await listener(resources, "laptop")
    const page = `http://127.0.0.1:${a.port}`
    await a.client.preferences.set("machines", "true", "app")
    const { code } = await a.client.devices.invite()
    const signed = await pagePost(a.port, "/sign-in", page, { code, name: "Firefox" })
    // SameSite=Strict: a browser sends the cookie on no request another site starts.
    expect(signed.setCookie).toContain("SameSite=Strict")
    const evil = "https://evil.example.com"
    // Signing the page out from there: refused, and the device stays. Its Origin alone shuts it
    // out, should a browser ever send the cookie along.
    expect(await pagePost(a.port, "/sign-out", evil)).toMatchObject({
      status: 403,
      body: { error: "origin" },
    })
    expect(await pagePost(a.port, "/sign-out", evil, undefined, signed.cookie)).toMatchObject({
      status: 403,
      body: { error: "origin" },
    })
    expect(await deviceNames(a.client)).toEqual(["Firefox"])
    // Opening the page's socket from there: refused at the upgrade, before any handshake.
    expect(await pageOn(resources, a.port, evil, {})).toEqual({ refused: 403 })
    expect(await pageOn(resources, a.port, evil, { cookie: signed.cookie! })).toEqual({
      refused: 403,
    })
    // The page itself still gets in by its cookie.
    await expect(
      pageClient(resources, a.port, page, { cookie: signed.cookie! }).then((client) =>
        client.devices.me(),
      ),
    ).resolves.toMatchObject({ name: "Firefox" })
  })

  it("tells each machine's door over the link", async ({ resources }) => {
    const { a, b } = await linked(resources)
    // No page yet (3b.1 serves one): the laptop's listener says so, and vps hears it.
    await expect(a.client.devices.door()).resolves.toEqual({ reason: "no-page" })
    await expect(b.client.devices.door()).resolves.toEqual({ reason: "no-address" })
    const doors = async (client: Runner) => (await client.machines.list()).map(({ door }) => door)
    // vps's own (a runner before 39 tells none, which reads as no-page).
    await vi.waitFor(
      async () => expect(await doors(a.client)).toEqual([{ reason: "no-address" }]),
      {
        timeout: 10_000,
        interval: 50,
      },
    )
    await vi.waitFor(async () => expect(await doors(b.client)).toEqual([{ reason: "no-page" }]), {
      timeout: 10_000,
      interval: 50,
    })
    // Its link down, it can't be reached.
    await b.stop()
    await vi.waitFor(
      async () => expect(await doors(a.client)).toEqual([{ reason: "unreachable" }]),
      { timeout: 10_000, interval: 50 },
    )
  })

  // A server install is Linux's; its command here is a sh script.
  it.skipIf(process.platform === "win32")(
    "tells a server's updates over the link, and a runner that isn't one as null",
    async ({ resources }) => {
      // vps is a server install at 1.2.3 whose command finds 1.3.0 the newest.
      const home = await mkdtemp(join(tmpdir(), "novadeck-links-server-"))
      resources.defer(() => rm(home, { recursive: true, force: true }))
      const command = join(home, "novadeck-server")
      await writeFile(command, "#!/bin/sh\nprintf 'channel=stable\\nnewest=1.3.0\\n'\n")
      await chmod(command, 0o755)
      const { a, b } = await linked(resources, undefined, {
        server: { home, command, service: true, version: "1.2.3" },
      })

      await expect(a.client.server.state()).resolves.toBeNull()
      await vi.waitFor(
        async () =>
          expect(await b.client.server.state()).toMatchObject({
            version: "1.2.3",
            available: true,
          }),
        { timeout: 10_000, interval: 50 },
      )
      const servers = async (client: Runner) =>
        (await client.machines.list()).map(({ server }) => server)
      await vi.waitFor(
        async () =>
          expect(await servers(a.client)).toMatchObject([
            { version: "1.2.3", newest: { version: "1.3.0" }, available: true },
          ]),
        { timeout: 10_000, interval: 50 },
      )
      await vi.waitFor(async () => expect(await servers(b.client)).toEqual([null]), {
        timeout: 10_000,
        interval: 50,
      })
      // A runner that isn't a server install refuses to update.
      await expect(a.client.server.update()).resolves.toMatchObject({
        ok: false,
        refused: "not-a-server",
      })
    },
  )

  it("trades a code only from the runner's own page or a trusted one, and says why not", async ({
    resources,
  }) => {
    const a = await listener(resources, "laptop")
    const page = `http://127.0.0.1:${a.port}`
    // Machines off.
    const offCode = await a.client.devices
      .invite()
      .then(({ code }) => code)
      .catch(() => "0000-0000-0000-0000")
    expect(
      await pagePost(a.port, "/sign-in", page, { code: offCode, name: "Phone" }),
    ).toMatchObject({ status: 403, body: { error: "off" } })
    await a.client.preferences.set("machines", "true", "app")
    const { code } = await a.client.devices.invite()
    expect(
      await pagePost(a.port, "/sign-in", "https://evil.example.com", { code, name: "Phone" }),
    ).toMatchObject({ status: 403, body: { error: "origin" } })
    expect(await pagePost(a.port, "/sign-in", page, { code })).toMatchObject({
      status: 400,
      body: { error: "input" },
    })
    expect(
      await pagePost(a.port, "/sign-in", page, { code: "0000-0000-0000-0000", name: "Phone" }),
    ).toMatchObject({ status: 401, body: { error: "code" } })
    expect(await pagePost(a.port, "/sign-out", page)).toMatchObject({
      status: 401,
      body: { error: "signed-out" },
    })
    // A trusted page elsewhere (dev:web's) signs in with its cookies, by credentialed CORS.
    const trusted = "http://127.0.0.1:5173"
    const preflight = await fetch(`http://127.0.0.1:${a.port}/sign-in`, {
      method: "OPTIONS",
      headers: {
        origin: trusted,
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      },
    })
    expect(preflight.headers.get("access-control-allow-origin")).toBe(trusted)
    expect(preflight.headers.get("access-control-allow-credentials")).toBe("true")
    const signed = await pagePost(a.port, "/sign-in", trusted, { code, name: "Dev" })
    expect(signed).toMatchObject({ status: 200, body: { device: { origin: trusted } } })
  })
})

describe("the runner's link commands", () => {
  it("prints an invite code on one runner and links the other with it", async ({ resources }) => {
    const a = await listener(resources, "laptop")
    const b = await runner(resources, "vps")
    const printed: string[] = []
    expect(
      await runLinkCommand(["invite"], { token, hostname: "127.0.0.1", port: a.port }, (line) =>
        printed.push(line),
      ),
    ).toBe(0)
    const code = printed.at(-1)!
    expect(code).toMatch(new RegExp(`^ws://127\\.0\\.0\\.1:${a.port}/api/link#ndi_`))
    const joined: string[] = []
    expect(
      await runLinkCommand(["join", code], { token, port: b.port }, (line) => joined.push(line)),
    ).toBe(0)
    expect(joined).toEqual(['Linked to laptop, as "laptop".'])
    await vi.waitFor(
      async () => expect(await states(a.client)).toEqual([{ name: "vps", state: "connected" }]),
      { timeout: 10_000, interval: 50 },
    )
  })

  it("prints a sign-in link for a phone or browser, turning Machines on", async ({ resources }) => {
    const a = await listener(resources, "laptop")
    const said: string[] = []
    const ask = () =>
      runLinkCommand(["sign-in"], { token, port: a.port }, (line) => said.push(line))
    const link = new RegExp(
      `^http://127\\.0\\.0\\.1:${a.port}/#sign-in=[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$`,
    )
    // Off, as on a server no desktop follows: asking for a link is opting in.
    expect(await ask()).toBe(0)
    expect(said[0]).toMatch(/^Machines is on now/)
    expect(said.at(-1)).toMatch(link)
    const kept = await a.client.preferences.get()
    expect(kept.values.machines).toBe("true")
    expect(kept.at?.machines).toBeGreaterThan(0)
    // On already: only the link.
    said.length = 0
    expect(await ask()).toBe(0)
    expect(said.some((line) => line.startsWith("Machines is on"))).toBe(false)
    expect(said.at(-1)).toMatch(link)
  })

  it("tells who signed in lately, and marks them read as the owner", async ({ resources }) => {
    const a = await listener(resources, "vps")
    const said: string[] = []
    const ask = async () => {
      said.length = 0
      return runLinkCommand(["sign-ins"], { token, port: a.port }, (line) => said.push(line))
    }
    expect(await ask()).toBe(0)
    expect(said).toEqual(["No phone or browser has signed in here lately."])
    const page = `http://127.0.0.1:${a.port}`
    await a.client.preferences.set("machines", "true", "app")
    const { code } = await a.client.devices.invite()
    await pagePost(a.port, "/sign-in", page, { code, name: "Firefox on Android" })
    expect(await ask()).toBe(0)
    // A new one ends with how to sign it out, by its name.
    expect(said).toEqual([
      expect.stringMatching(/ {2}Firefox on Android {2}\(new\)$/),
      "",
      "Not you? Sign it out: novadeck-server sign-out Firefox on Android",
    ])
    // Read now, for every frontend.
    const feed = a.client.devices.signIns()
    const [first] = (await feed.next()).value!
    await feed.return?.(undefined)
    expect(first).toMatchObject({ device: { name: "Firefox on Android" }, read: true })
    expect(await ask()).toBe(0)
    expect(said).toEqual([expect.stringMatching(/ {2}Firefox on Android$/)])
    // One renamed since is named as it is now, quoted for the shell; one signed out since, not
    // at all.
    const signIn = async (name: string) => {
      const link = await a.client.devices.invite()
      return pagePost(a.port, "/sign-in", page, { code: link.code, name })
    }
    await signIn("Safari on iPhone")
    await signIn("Chrome on Linux")
    const [, safari, chrome] = await a.client.devices.list()
    await a.client.devices.rename(safari!.id, "Kasia's iPhone")
    await a.client.devices.revoke(chrome!.id)
    expect(await ask()).toBe(0)
    const hint = "Not you? Sign it out: novadeck-server sign-out "
    expect(said.slice(3)).toEqual(["", `${hint}'Kasia'\\''s iPhone'`])
    // Pasted into a shell, it signs that one out: the server's is POSIX, which Windows lacks.
    const words =
      process.platform === "win32"
        ? ["Kasia's iPhone"]
        : execFileSync("sh", ["-c", `printf '%s\\n' ${said.at(-1)!.slice(hint.length)}`], {
            encoding: "utf8",
          })
            .trimEnd()
            .split("\n")
    expect(await runLinkCommand(["sign-out", ...words], { token, port: a.port }, () => {})).toBe(0)
    expect(await deviceNames(a.client)).toEqual(["Firefox on Android"])
  })

  it("signs one device out by the name sign-ins gives, and its open tab ends at once", async ({
    resources,
  }) => {
    const a = await listener(resources, "vps")
    const said: string[] = []
    const ask = async (args: string[]) => {
      said.length = 0
      return runLinkCommand(args, { token, port: a.port }, (line) => said.push(line))
    }
    expect(await ask(["sign-out"])).toBe(1)
    expect(said).toEqual([
      "Usage: sign-out <device>, by the name sign-ins prints, or the start of its id.",
    ])
    expect(await ask(["sign-out", "Firefox"])).toBe(1)
    expect(said).toEqual(["No phone or browser is signed in here."])
    const page = `http://127.0.0.1:${a.port}`
    await a.client.preferences.set("machines", "true", "app")
    const signIn = async (name: string) => {
      const { code } = await a.client.devices.invite()
      return (await pagePost(a.port, "/sign-in", page, { code, name })).cookie!
    }
    const firefox = await signIn("Firefox on Android")
    await signIn("Safari on iPhone")
    await signIn("Safari on iPhone")
    // The tab open now, signed in by its cookie.
    const tab = await pageClient(resources, a.port, page, { cookie: firefox })
    await expect(tab.devices.me()).resolves.toMatchObject({ name: "Firefox on Android" })
    // Two share a name: each new one is named by the start of its id instead.
    expect(await ask(["sign-ins"])).toBe(0)
    const [safari, otherSafari] = (await a.client.devices.list()).filter(
      ({ name }) => name === "Safari on iPhone",
    )
    expect(said.slice(3)).toEqual([
      "",
      // Newest first, as the list is.
      `Not you? Sign it out: novadeck-server sign-out ${otherSafari!.id.slice(0, 8)}`,
      `Not you? Sign it out: novadeck-server sign-out ${safari!.id.slice(0, 8)}`,
      "Not you? Sign it out: novadeck-server sign-out Firefox on Android",
    ])
    // Its name as several words, as a shell hands them over unquoted.
    expect(await ask(["sign-out", "Firefox", "on", "Android"])).toBe(0)
    expect(said).toEqual(["Signed out Firefox on Android. Any tab it has open ends now."])
    await expect(tab.devices.me()).rejects.toThrow()
    expect(await pageOn(resources, a.port, page, { cookie: firefox })).toEqual({
      refused: "revoked",
    })
    expect(await deviceNames(a.client)).toEqual(["Safari on iPhone", "Safari on iPhone"])
    // A name two share signs neither out, and says how to tell them apart.
    expect(await ask(["sign-out", "safari on iphone"])).toBe(1)
    expect(said).toEqual([
      "2 devices go by safari on iphone. Sign one out by the start of its id:",
      expect.stringMatching(
        new RegExp(`^${safari!.id.slice(0, 8)} {2}Safari on iPhone, signed in `),
      ),
      expect.stringMatching(
        new RegExp(`^${otherSafari!.id.slice(0, 8)} {2}Safari on iPhone, signed in `),
      ),
    ])
    expect(await ask(["sign-out", safari!.id.slice(0, 8)])).toBe(0)
    expect(said).toEqual(["Signed out Safari on iPhone. Any tab it has open ends now."])
    expect((await a.client.devices.list()).map(({ id }) => id)).toEqual([otherSafari!.id])
    expect(await ask(["sign-out", "Chrome"])).toBe(1)
    expect(said).toEqual(["No device here is called Chrome. Signed in now: Safari on iPhone."])
  })

  it("runs the tunnel as its owner: status, on, invite, forget, secret, take-over, off", async ({
    resources,
  }) => {
    // A relay on a closed port, never Novadeck's: nothing here reaches a real one. And a library
    // folder with none in it, so the runner has no channel library whatever is installed.
    const a = await runner(resources, "vps", {
      tunnelUrl: "http://127.0.0.1:9",
      linkClient: join(tmpdir(), `novadeck-no-link-${randomUUID()}`),
    })
    const said: string[] = []
    const ask = async (args: string[], input = Readable.from([])) => {
      said.length = 0
      return runLinkCommand(
        ["tunnel", ...args],
        { token, port: a.port },
        (line) => said.push(line),
        input,
      )
    }
    // This test's runner has no channel library, which it says with the tunnel off too, once its
    // try at loading one has settled (a slow machine reads the status before that).
    await vi.waitFor(
      async () => {
        expect(await ask([])).toBe(0)
        expect(said).toEqual([
          "Tunnel: off",
          "Relay: http://127.0.0.1:9",
          "Connected: no; relay unknown",
          "This build of Novadeck can't reach a relay.",
          "Phones paired: 0",
        ])
      },
      { timeout: 10_000, interval: 50 },
    )
    expect(await ask(["sideways"])).toBe(1)
    expect(said[0]).toMatch(/^Usage: tunnel on, off, status, invite, forget, secret/)
    expect(await ask(["off", "now"])).toBe(1)
    expect(said[0]).toMatch(/^Usage: tunnel /)
    // Nothing to do while it was never on.
    expect(await ask(["off"])).toBe(0)
    expect(said).toEqual(["The tunnel is off already."])
    expect(await ask(["forget"])).toBe(0)
    expect(said).toEqual(["Nothing to forget: the tunnel was never on."])
    // On, with no relay there: it says why and fails, rather than waiting the 10 s out.
    expect(await ask(["on"])).toBe(1)
    expect(said[0]).toBe("The tunnel is on.")
    expect(said).toContain("This build of Novadeck can't reach a relay.")
    expect(said.some((line) => /^Slot: [a-z2-7]{26}$/.test(line))).toBe(true)
    // No link before the relay admits this computer.
    expect(await ask(["invite"])).toBe(1)
    expect(said).toEqual(["Novadeck isn't connected to the relay yet."])
    // The secret comes from the input, never the command line.
    expect(await ask(["secret"], Readable.from(["s".repeat(32), "\nignored\n"]))).toBe(0)
    expect(said).toEqual(["The relay's secret is set; it's tried at the next admission."])
    expect(await ask(["secret"], Readable.from(["short\n"]))).toBe(1)
    // A take-over says what it does, and does nothing unconfirmed.
    expect(await ask(["take-over"])).toBe(1)
    // This test's relay serves no other computer, so it claims none.
    expect(said).toEqual([
      takeOverWords({ binding: null }),
      "Run it again with --yes to take it over.",
    ])
    const tty = (line: string) => Object.assign(Readable.from([line]), { isTTY: true })
    expect(await ask(["take-over"], tty("n\n"))).toBe(1)
    expect(said.slice(1)).toEqual(["Take it over? (y/N)", "Nothing changed."])
    expect(await ask(["take-over", "--no"])).toBe(1)
    expect(said[0]).toMatch(/^Usage: tunnel /)
    // Confirmed, it asks; with no relay to admit it, it fails with the reason.
    expect(await ask(["take-over"], tty("y\n"))).toBe(1)
    expect(said).toContain("This computer takes the relay over.")
    expect(said).toContain("This build of Novadeck can't reach a relay.")
    expect(await ask(["take-over", "--yes"])).toBe(1)
    expect(said).toContain("This computer takes the relay over.")
    const slotLine = () => said.find((line) => line.startsWith("Slot: "))
    await ask(["status"])
    const slot = slotLine()
    expect(await ask(["forget"])).toBe(0)
    // This test's relay was never reached, so its layout isn't known: nothing said of addresses.
    expect(said).toEqual(["Every phone was forgotten (0 signed out). The slot is new: pair again."])
    await ask(["status"])
    expect(slotLine()).toMatch(/^Slot: [a-z2-7]{26}$/)
    expect(slotLine()).not.toBe(slot)
    expect(await ask(["off"])).toBe(0)
    expect(said).toEqual(["The tunnel is off; every phone's connection ended."])
    await ask(["status"])
    expect(said[0]).toBe("Tunnel: off")
  })

  it("says what is wrong rather than linking", async ({ resources }) => {
    const b = await runner(resources, "vps")
    const said: string[] = []
    const say = (line: string) => said.push(line)
    expect(await runLinkCommand(["join", "nonsense"], { token, port: b.port }, say)).toBe(1)
    expect(await runLinkCommand(["invite"], { port: b.port }, say)).toBe(1)
    // A runner with no address makes no invite, and says why.
    expect(await runLinkCommand(["invite"], { token, port: b.port }, say)).toBe(1)
    expect(said.join("\n")).toMatch(
      /isn't an invite code[\s\S]*NOVADECK_TOKEN[\s\S]*NOVADECK_PUBLIC_URL/,
    )
  })
})

describe("how the sign-out command names a device", () => {
  const device = (id: string, name: string) => ({
    id: id.padEnd(22, "A"),
    name,
    createdAt: 0,
    lastSeenAt: null,
    connected: false,
    origin: null,
  })

  it("names one by its name, quoting what the shell would read, else by the start of its id", () => {
    const phone = device("phone", "Firefox on Android")
    const own = device("own", "Kasia's iPhone")
    const twin = device("twin", "firefox on android")
    expect(signOutWord(phone, [phone, own])).toBe("Firefox on Android")
    expect(signOutWord(own, [phone, own])).toBe("'Kasia'\\''s iPhone'")
    expect(signOutWord(device("x", "Two  spaces"), [])).toBe("'Two  spaces'")
    expect(signOutWord(device("x", "=cmd x"), [])).toBe("'=cmd x'")
    expect(signOutWord(phone, [phone, twin])).toBe("phoneAAA")
  })

  it("finds one by its exact name, then the start of its id, then its name in any case", () => {
    const phone = device("phone", "Firefox on Android")
    const twin = device("twin", "firefox on android")
    expect(deviceNamed("firefox on android", [phone, twin])).toEqual({ device: twin })
    expect(deviceNamed("FIREFOX ON ANDROID", [phone])).toEqual({ device: phone })
    expect(deviceNamed("twin", [phone, twin])).toEqual({ device: twin })
    // A start of an id, as a hint gives where names repeat, before a name only its case differs from.
    const named = device("other", "phoneaaa")
    expect(deviceNamed("phoneAAA", [phone, named])).toEqual({ device: phone })
    // Too short a start names nothing, lest one letter sign a device out.
    expect(deviceNamed("t", [phone, twin])).toMatchObject({
      said: [expect.stringMatching(/^No device/)],
    })
  })
})

describe("what the tunnel's command says before forget and take-over", () => {
  it("says Forget as Preferences does, by the relay's layout, and nothing where it isn't known", () => {
    // A relay that serves each computer at its own address: a new one.
    expect(forgetWords({ origin: "https://abc.relay.example", binding: null, phones: 2 })).toBe(
      forgetDescription(2, true),
    )
    expect(forgetDescription(2, true)).not.toMatch(/hacked/)
    // A one-computer relay keeps its address, and says what a hacked computer calls for.
    for (const binding of ["this", "other", "none"] as const) {
      const said = forgetWords({ origin: "https://relay.example", binding, phones: 1 })
      expect(said).toBe(forgetDescription(1, false))
      expect(said).toMatch(/hacked/)
      expect(said).not.toMatch(/new keys and a new address/)
    }
    expect(forgetWords({ origin: null, binding: null, phones: 1 })).toBeUndefined()
  })

  it("says Take over as Preferences does only where the relay serves another computer", () => {
    expect(takeOverWords({ binding: "other" })).toBe(takeOverDescription)
    expect(takeOverDescription).toMatch(/hacked/)
    for (const binding of ["this", "none", null] as const)
      expect(takeOverWords({ binding })).not.toMatch(/that's another one/)
  })
})

describe("a pairing link as the tunnel's command prints it", () => {
  const link = { url: "https://abc.relay.example/#pair=2.ABCD", expiresAt: 0 }
  const printed = (relay: string | null, shared = false): string[] => {
    const lines: string[] = []
    printInvite(link, relay, (line) => lines.push(line), shared)
    return lines
  }

  it("ends with Preferences' shared words only when requested, naming whom the page trusts", () => {
    expect(printed(null, true).slice(-2)).toEqual([
      "Whoever uses it first gets the terminals on all your machines. Treat it like a password.",
      promiseText(null),
    ])
    expect(promiseText(null)).toMatch(/^The relay only passes encrypted data along/)
    expect(printed("https://relay.example.com").at(-1)).toMatch(
      /whoever runs relay\.example\.com could change that page/,
    )
    expect(printed(null)).toContain(link.url)
  })

  it("keeps the original single-computer words by default", () => {
    expect(printed(null).slice(-2)).toEqual([
      "Whoever uses it first gets this computer's terminals. Treat it like a password.",
      promiseText(null, false),
    ])
    expect(printed("https://relay.example.com").at(-1)).toContain(
      "access to this computer, terminals included",
    )
  })
})

describe("a link's address and word", () => {
  it("is the runner's /api/link, over ws or wss", () => {
    expect(linkUrl("https://vps.example")).toBe("wss://vps.example/api/link")
    expect(linkUrl("http://127.0.0.1:7300/")).toBe("ws://127.0.0.1:7300/api/link")
    expect(linkUrl("wss://vps.example/novadeck/api/link")).toBe(
      "wss://vps.example/novadeck/api/link",
    )
    expect(() => linkUrl("ftp://vps.example")).toThrow()
  })

  it("is its name folded, made distinct, and never longer than a word may be", () => {
    expect(wordFor("Ubuntu Desktop", new Set())).toBe("ubuntu-desktop")
    expect(wordFor("ubuntu", new Set(["ubuntu"]))).toBe("ubuntu-2")
    expect(wordFor("ubuntu", new Set(["ubuntu", "ubuntu-2"]))).toBe("ubuntu-3")
    expect(wordFor("!!!", new Set())).toBe("!!!")
    expect(wordFor("", new Set())).toBe("machine")
    const long = "a".repeat(64)
    const word = wordFor(long, new Set([long]))
    expect(word).toHaveLength(64)
    expect(word.endsWith("-2")).toBe(true)
  })
})

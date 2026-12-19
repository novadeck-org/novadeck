// Two whole runners linking through a relay, neither with an address of its own, over the released
// library's own channel: what `novadeck invite` and `join` do where Direct access is off.
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  compatibility,
  contract,
  inviteCode,
  readInviteCode,
  readRelayLink,
  relayLinkUrl,
} from "@novadeck/protocol"
import { portChannel } from "@novadeck/wire"
import { createWireClient } from "@novadeck/wire/client"
import { relayChannel, serveChannel, type RelayOutcome } from "@novadeck/wire/server"
import { memoryPorts } from "@novadeck/wire/testing"

import { serveWired, wire } from "../runner.js"
import { describe, expect, it } from "../test.js"
import { ptyOptions } from "../testing/pty.js"
import { poolRelay } from "../testing/relay.js"
import type { Resources } from "../testing/resources.js"
import { hostKeyOf, newKeys, slotKeyOf, slotOf } from "../tunnel/keys.js"
import { relayDialler } from "../tunnel/peer.js"

type Options = {
  readonly relay: string
  readonly root?: string
  /** Off for links alone; on, linked runners share one slot, as the app's do. */
  readonly pool?: boolean
}

const computer = async (resources: Resources, name: string, { relay, pool, root }: Options) => {
  const folder = root ?? mkdtempSync(join(tmpdir(), "novadeck-relay-links-"))
  if (root === undefined)
    resources.defer(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }))
  const options = {
    name,
    database: join(folder, "workspace.sqlite"),
    terminals: { ...ptyOptions },
    agents: { login: false, home: folder, env: { PATH: process.env.PATH, HOME: folder } },
    tunnel: { relay, adoption: pool === true },
  }
  const parts = wire(options)
  parts.store.settings.savePreference("machines", "true", { now: 123 })
  const runner = serveWired(options, parts)
  let closed: Promise<void> | undefined
  const close = () => (closed ??= runner.close())
  resources.defer(close)
  const [served, own] = memoryPorts()
  const server = portChannel(served)
  const channel = portChannel(own)
  resources.defer(() => {
    server.close()
    channel.close()
  })
  serveChannel(runner.sessions, server, { verify: () => true, maxCalls: 64 })
  const client = createWireClient<typeof contract>(channel)
  await client.wire.handshake({ protocolVersion: compatibility.revision })
  return { runner, client, store: parts.store, folder, close }
}

type Computer = Awaited<ReturnType<typeof computer>>

const machines = async ({ client }: Computer) =>
  (await client.machines.list()).map(({ name, state }) => `${name} ${state}`)

const connected = (one: Computer, other: Computer, names: readonly [string, string]) =>
  Promise.all([
    expect.poll(() => machines(one), { timeout: 20_000 }).toEqual([`${names[1]} connected`]),
    expect.poll(() => machines(other), { timeout: 20_000 }).toEqual([`${names[0]} connected`]),
  ])

const relayed = async (resources: Resources, pool = false) => {
  const relay = await poolRelay(resources, "v1", pool)
  const host = await computer(resources, "laptop", { relay: relay.url, pool })
  const joiner = await computer(resources, "desktop", { relay: relay.url, pool })
  // The code as a person copies it, pasted in Preferences: `machines.join`.
  const invite = await host.runner.invite()
  const code = readInviteCode(inviteCode(invite))!
  await joiner.client.machines.join({ url: code.url, invite: code.invite })
  await connected(host, joiner, ["laptop", "desktop"])
  return { relay, host, joiner, invite }
}

describe("linking through a relay", () => {
  it("needs no address of either computer, keeps on while linked, and lets go after", async ({
    resources,
  }) => {
    const { host, joiner, invite } = await relayed(resources)
    const address = readRelayLink(invite.url)!
    expect(address.hostKey).toBe(
      Buffer.from(hostKeyOf(host.store.tunnel.get()!.hostKey).publicKey).toString("base64url"),
    )
    expect((await joiner.client.machines.list())[0]!.url).toBe(invite.url)
    expect(host.store.links.all()[0]!.securePair).toBe(true)
    // The computer that only joins needs no relay connection of its own.
    expect((await joiner.client.tunnel.status()).connected).toBe(false)
    // One use.
    await expect(
      joiner.client.machines.join({ url: invite.url, invite: invite.invite }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(host.store.tunnel.relays()).toEqual([joiner.runner.id])
    await joiner.client.machines.remove({ id: host.runner.id! })
    await expect.poll(() => machines(host), { timeout: 20_000 }).toEqual([])
  })

  it("comes back after either computer restarts, the invite long gone", async ({ resources }) => {
    const { relay, host, joiner } = await relayed(resources)
    await host.close()
    await expect.poll(() => machines(joiner)).toEqual(["laptop unreachable"])
    const again = await computer(resources, "laptop", { relay: relay.url, root: host.folder })
    await connected(again, joiner, ["laptop", "desktop"])
    await joiner.close()
    const back = await computer(resources, "desktop", { relay: relay.url, root: joiner.folder })
    await connected(again, back, ["laptop", "desktop"])
  })

  it("finds a computer that gave up its slot for the one the two now share", async ({
    resources,
  }) => {
    const { relay, host, joiner } = await relayed(resources)
    await Promise.all([host.close(), joiner.close()])
    // As a pool leaves them: one slot, each computer its own key.
    const shared = newKeys()
    for (const [name, { folder }] of [
      ["laptop", host],
      ["desktop", joiner],
    ] as const) {
      const { store } = wire({
        name,
        database: join(folder, "workspace.sqlite"),
        terminals: { ...ptyOptions },
        tunnel: { relay: relay.url, adoption: false },
      } as never)
      const key = store.tunnel.get()?.hostKey ?? newKeys().hostKey
      store.tunnel.keys({ slotKey: shared.slotKey, hostKey: key }, 456, store.settings.runnerId())
      store.close()
    }
    const here = await computer(resources, "laptop", { relay: relay.url, root: host.folder })
    const there = await computer(resources, "desktop", { relay: relay.url, root: joiner.folder })
    await connected(here, there, ["laptop", "desktop"])
    const slot = slotOf(slotKeyOf(shared.slotKey).publicKey)
    expect(readRelayLink((await there.client.machines.list())[0]!.url!)?.slot).toBe(slot)
    // Kept, for the next time it starts.
    const { reach } = there.store.links.all()[0]!
    expect(reach.dials && readRelayLink(reach.url)?.slot).toBe(slot)
  })

  it("lets linked computers share one slot for phones, still linked", async ({ resources }) => {
    const { host, joiner } = await relayed(resources, true)
    const slot = (own: Computer) => slotOf(slotKeyOf(own.store.tunnel.get()!.slotKey).publicKey)
    await expect
      .poll(() => joiner.store.tunnel.get() !== undefined && slot(joiner) === slot(host), {
        timeout: 20_000,
      })
      .toBe(true)
    await connected(host, joiner, ["laptop", "desktop"])
  })

  it("opens the other computer's window with the credential minted for it, and no other", async ({
    resources,
  }) => {
    const { host, joiner, invite } = await relayed(resources)
    const address = readRelayLink(invite.url)!
    const { credential } = await joiner.client.machines.credential({
      id: host.runner.id!,
      asked: false,
    })
    const open = relayDialler()
    const window = async (token: string) => {
      const [far, near] = memoryPorts()
      const outcome = new Promise<RelayOutcome>((settled) => {
        const relay = relayChannel({
          page: portChannel(far),
          server: host.runner.id!,
          open: (signal) => open(address, token, signal),
          outcome: settled,
        })
        resources.defer(() => relay.close())
      })
      const client = createWireClient<typeof contract>(portChannel(near))
      const hello = client.wire.handshake({ protocolVersion: compatibility.revision })
      hello.catch(() => {})
      return { client, outcome: await outcome }
    }
    const good = await window(credential!)
    expect(good.outcome).toEqual({ type: "proven" })
    await expect(good.client.projects.list()).resolves.toEqual([])
    expect((await window(`${credential!.slice(0, -2)}xx`)).outcome.type).toBe("refused")
  })
})

describe("a relay address", () => {
  const address = {
    origin: "https://abcdefghijklmnopqrstuvwxyz.novadeck.link",
    slot: "abcdefghijklmnopqrstuvwxyz",
    hostKey: "A".repeat(43),
  }
  it("goes as a link URL and comes back, and no direct one reads as it", () => {
    const url = relayLinkUrl(address)
    expect(readRelayLink(url)).toEqual(address)
    expect(
      readRelayLink(relayLinkUrl({ ...address, origin: "http://127.0.0.1:8080" }))?.origin,
    ).toBe("http://127.0.0.1:8080")
    for (const other of [
      "wss://laptop.example/api/link",
      url.replace("slot=", "slots="),
      url.replace("AAAA", ""),
      url.replace("/api/link", "/api/rpc"),
      "nothing",
    ])
      expect(readRelayLink(other), other).toBeUndefined()
  })
})

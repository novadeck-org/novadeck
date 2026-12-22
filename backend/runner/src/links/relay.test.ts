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
import { slotKeyOf, slotOf } from "../tunnel/keys.js"
import { relayDialler } from "../tunnel/peer.js"

type Options = {
  readonly relay: string
  readonly root?: string
  /** Off for links alone; on, linked runners share one slot for phones, as the app's do. */
  readonly pool?: boolean
  /** What its relay asks of the computers it serves. */
  readonly secret?: string | undefined
}

const computer = async (
  resources: Resources,
  name: string,
  { relay, pool, root, secret }: Options,
) => {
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
  if (secret !== undefined) await client.tunnel.set({ secret })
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

// `one` invites as the command does, and `other` joins with the code as a person copies it.
const link = async (one: Computer, other: Computer) => {
  const invite = await one.runner.invite("relay")
  const code = readInviteCode(inviteCode(invite))!
  await other.client.machines.join({ url: code.url, invite: code.invite })
  return invite
}

const slotIn = ({ store }: Computer): string | undefined => {
  const record = store.tunnel.get()
  return record && slotOf(slotKeyOf(record.slotKey).publicKey)
}
const shared = (...all: readonly Computer[]) =>
  expect
    .poll(() => new Set(all.map(slotIn)).size === 1 && slotIn(all[0]!) !== undefined, {
      timeout: 30_000,
    })
    .toBe(true)
const on = async (own: Computer) => {
  await own.client.tunnel.set({ enabled: true })
  await expect.poll(async () => (await own.client.tunnel.status()).connected).toBe(true)
}

// Sharing a slot may wait out a retry of 15 s.
const sharing = { timeout: 60_000 }

type Layout = "a slot for each computer" | "one slot"
// A relay with one slot is its owner's alone, and asks for their secret.
const secretOf = (layout: Layout) =>
  layout === "one slot" ? "a secret its owner alone has been given" : undefined
const relayed = async (resources: Resources, layout: Layout, pool = false) => {
  const secret = secretOf(layout)
  const relay = await poolRelay(resources, "v1", {
    secure: pool,
    wildcard: layout !== "one slot",
    ...(secret !== undefined && { secret }),
  })
  const host = await computer(resources, "laptop", { relay: relay.url, pool, secret })
  const joiner = await computer(resources, "desktop", { relay: relay.url, pool, secret })
  // As where a phone is paired already: the two then share its slot.
  if (pool) await on(host)
  const invite = await link(host, joiner)
  await connected(host, joiner, ["laptop", "desktop"])
  if (pool && layout !== "one slot") await shared(host, joiner)
  return { relay, host, joiner, invite }
}

describe.each(["a slot for each computer", "one slot"] as const)(
  "linking through a relay with %s",
  (layout) => {
    it("needs no address of either computer, and leaves what is set for phones", async ({
      resources,
    }) => {
      const { host, joiner, invite } = await relayed(resources, layout)
      expect((await joiner.client.machines.list())[0]!.url).toBe(invite.url)
      // Phones are shared only over a link that doesn't hang on their own slot.
      for (const { store } of [host, joiner])
        expect(store.links.all()[0]!.securePair === true).toBe(layout !== "one slot")
      for (const own of [host, joiner])
        // eslint-disable-next-line no-await-in-loop -- One computer after the other.
        expect(await own.client.tunnel.status()).toMatchObject({ enabled: false, connected: false })
      // One use.
      await expect(
        joiner.client.machines.join({ url: invite.url, invite: invite.invite }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" })
      await joiner.client.machines.remove({ id: host.runner.id! })
      await expect.poll(() => machines(host), { timeout: 20_000 }).toEqual([])
    })

    it("comes back after either computer restarts, the invite long gone", async ({ resources }) => {
      const { relay, host, joiner } = await relayed(resources, layout)
      await host.close()
      await expect.poll(() => machines(joiner)).toEqual(["laptop unreachable"])
      const again = await computer(resources, "laptop", { relay: relay.url, root: host.folder })
      await connected(again, joiner, ["laptop", "desktop"])
      await joiner.close()
      const back = await computer(resources, "desktop", { relay: relay.url, root: joiner.folder })
      await connected(again, back, ["laptop", "desktop"])
    })

    it("keeps the link as the phones' relay is turned on and off", async ({ resources }) => {
      const { host, joiner } = await relayed(resources, layout)
      await on(host)
      await connected(host, joiner, ["laptop", "desktop"])
      await host.client.tunnel.set({ enabled: false })
      await connected(host, joiner, ["laptop", "desktop"])
      expect(await host.client.tunnel.status()).toMatchObject({ enabled: false })
      // Still both ways: what the one calls, the other answers.
      await expect(
        joiner.client.machines.credential({ id: host.runner.id!, asked: false }),
      ).resolves.toMatchObject({ credential: expect.any(String) as string })
    })

    it("tells the other computer its link is over, the invite long gone", async ({ resources }) => {
      const { relay, host, joiner } = await relayed(resources, layout)
      await host.close()
      const again = await computer(resources, "laptop", { relay: relay.url, root: host.folder })
      await connected(again, joiner, ["laptop", "desktop"])
      await joiner.client.machines.remove({ id: again.runner.id! })
      // Neither keeps it, to go on dialling: the answer came back.
      for (const { store } of [again, joiner])
        // eslint-disable-next-line no-await-in-loop -- One computer after the other.
        await expect.poll(() => store.links.all(), { timeout: 10_000 }).toEqual([])
      await link(again, joiner)
      await connected(again, joiner, ["laptop", "desktop"])
    })
  },
)

describe("linking through a relay with one slot", () => {
  it("shares no phones over the link, which their slot's every change would end", async ({
    resources,
  }) => {
    const { host, joiner } = await relayed(resources, "one slot", true)
    for (const { client } of [host, joiner])
      // eslint-disable-next-line no-await-in-loop -- One computer after the other.
      await expect
        .poll(async () => (await client.machines.list())[0]?.pool, { timeout: 10_000 })
        .toBe("insecure-link")
    expect(slotIn(joiner)).not.toBe(slotIn(host))
    await connected(host, joiner, ["laptop", "desktop"])
  })

  it("takes the relay for no other slot than the phones', however late it answers", async ({
    resources,
  }) => {
    const relay = await poolRelay(resources, "v1", { slow: 1_500 })
    const host = await computer(resources, "laptop", { relay: relay.url })
    const invites = await Promise.all([host.runner.invite("relay"), host.runner.invite("relay")])
    for (const { url } of invites) expect(readRelayLink(url)!.slot).toBe(slotIn(host))
    await on(host)
  })

  it("keeps a link past Forget for as long as the phones' relay is off, and links again after", async ({
    resources,
  }) => {
    const { relay, host, joiner, invite } = await relayed(resources, "one slot")
    const { slot } = readRelayLink(invite.url)!
    await host.client.tunnel.forget()
    const secret = secretOf("one slot")
    const third = await computer(resources, "third", { relay: relay.url, secret })
    expect(readRelayLink((await link(host, third)).url)!.slot).toBe(slot)
    await expect
      .poll(() => machines(host), { timeout: 20_000 })
      .toEqual(["desktop connected", "third connected"])
    // The relay moves to the phones' new slot: what was linked at the old one is linked again.
    await on(host)
    await expect.poll(() => machines(joiner), { timeout: 20_000 }).toEqual(["laptop unreachable"])
    // Neither can be told at the old one, so the link is removed on both.
    await joiner.client.machines.remove({ id: host.runner.id! })
    await expect(link(host, joiner)).rejects.toThrow("remove this one there too")
    await host.client.machines.remove({ id: joiner.runner.id! })
    const again = await link(host, joiner)
    expect(readRelayLink(again.url)!.slot).toBe(slotIn(host))
    expect(slotIn(host)).not.toBe(slot)
    await expect.poll(() => machines(joiner), { timeout: 20_000 }).toEqual(["laptop connected"])
  })
})

describe("linking through a relay", () => {
  it(
    "keeps the link of a lone computer that invites one already sharing",
    sharing,
    async ({ resources }) => {
      const relay = await poolRelay(resources, "v1", { secure: true, wildcard: true })
      const make = (name: string, root?: string) =>
        computer(resources, name, { relay: relay.url, pool: true, ...(root && { root }) })
      const [a, b, lone] = await Promise.all([make("a"), make("b"), make("lone")])
      await on(a)
      await link(a, b)
      await shared(a, b)
      await connected(a, b, ["a", "b"])
      await link(lone, b)
      await shared(a, b, lone)
      await expect.poll(() => machines(lone), { timeout: 20_000 }).toContain("b connected")
      await lone.close()
      const back = await make("lone", lone.folder)
      await expect.poll(() => machines(back), { timeout: 20_000 }).toContain("b connected")
    },
  )

  for (const who of ["host", "joiner"] as const)
    it(
      `keeps the link as the ${who} forgets every paired device`,
      sharing,
      async ({ resources }) => {
        const { host, joiner } = await relayed(resources, "a slot for each computer", true)
        await on(joiner)
        await connected(host, joiner, ["laptop", "desktop"])
        const before = slotIn(host)
        await { host, joiner }[who].client.tunnel.forget()
        await expect.poll(() => slotIn(host), { timeout: 30_000 }).not.toBe(before)
        await shared(host, joiner)
        await connected(host, joiner, ["laptop", "desktop"])
      },
    )

  it("stays at the relay it was made through when another is chosen", async ({ resources }) => {
    const { host, joiner } = await relayed(resources, "a slot for each computer")
    const other = await poolRelay(resources)
    await host.client.tunnel.set({ relay: other.url })
    await connected(host, joiner, ["laptop", "desktop"])
    const third = await computer(resources, "third", { relay: other.url })
    const invite = await link(host, third)
    expect(readRelayLink(invite.url)!.origin).toBe(other.url)
    await expect
      .poll(() => machines(host), { timeout: 20_000 })
      .toEqual(["desktop connected", "third connected"])
  })

  it("links through a relay whose phone page is older", async ({ resources }) => {
    const relay = await poolRelay(resources, "v1", { wildcard: true, channels: [1] })
    const host = await computer(resources, "laptop", { relay: relay.url })
    const joiner = await computer(resources, "desktop", { relay: relay.url })
    await link(host, joiner)
    await connected(host, joiner, ["laptop", "desktop"])
  })

  it("leaves the relay once the last link is gone, and keeps no place for one dialled", async ({
    resources,
  }) => {
    const { relay, host, joiner } = await relayed(resources, "a slot for each computer")
    await joiner.client.machines.remove({ id: host.runner.id! })
    await expect.poll(() => machines(host), { timeout: 20_000 }).toEqual([])
    await host.close()
    // With the invite over, as after a restart: nothing needs it.
    const admissions = relay.controls.length
    const again = await computer(resources, "laptop", { relay: relay.url, root: host.folder })
    await link(joiner, again)
    await expect.poll(() => machines(again), { timeout: 20_000 }).toEqual(["desktop connected"])
    // The one admission is the inviting computer's.
    expect(relay.controls.length).toBe(admissions + 1)
  })

  it("says why a code can't be made or used, in words for linking", async ({ resources }) => {
    const relay = await poolRelay(resources, "outdated", { wildcard: true })
    const own = await computer(resources, "laptop", { relay: relay.url })
    await expect(own.runner.invite("relay")).rejects.toThrow(
      "This relay needs an update before computers can link through it.",
    )
    expect(await own.client.tunnel.status()).toMatchObject({ enabled: false })
    const good = await poolRelay(resources, "v1", { wildcard: true })
    const host = await computer(resources, "desktop", { relay: good.url })
    const { url, invite } = await host.runner.invite()
    const other = { ...readRelayLink(url)!, hostKey: "A".repeat(42) + "E" }
    await host.close()
    await expect(own.client.machines.join({ url: relayLinkUrl(other), invite })).rejects.toThrow(
      "That computer couldn't be reached through the relay.",
    )
  })

  it("opens the other computer's window with the credential minted for it, and no other", async ({
    resources,
  }) => {
    const { host, joiner, invite } = await relayed(resources, "a slot for each computer")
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
      const opened = { client, ended: false }
      void portChannel(near).closed.then(() => {
        opened.ended = true
      })
      const hello = client.wire.handshake({ protocolVersion: compatibility.revision })
      hello.catch(() => {})
      return Object.assign(opened, { outcome: await outcome })
    }
    const good = await window(credential!)
    expect(good.outcome).toEqual({ type: "proven" })
    await expect(good.client.projects.list()).resolves.toEqual([])
    expect((await window(`${credential!.slice(0, -2)}xx`)).outcome.type).toBe("refused")
    // A linked computer holds so many at once, and leaves the rest of the relay's places to phones.
    const more = await Promise.all(Array.from({ length: 8 }, () => window(credential!)))
    expect(more.filter(({ outcome }) => outcome.type === "refused")).toHaveLength(1)
    // Its windows end with the link.
    await host.client.machines.remove({ id: joiner.runner.id! })
    await expect.poll(() => good.ended, { timeout: 10_000 }).toBe(true)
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

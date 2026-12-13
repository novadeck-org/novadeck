import { createECDH } from "node:crypto"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { createServer } from "node:https"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { compatibility, type contract, type PoolView } from "@novadeck/protocol"
import { portChannel } from "@novadeck/wire"
import { createWireClient } from "@novadeck/wire/client"
import { serveChannel, serveLinks } from "@novadeck/wire/server"
import { memoryPorts } from "@novadeck/wire/testing"
import { vi } from "vitest"

import { keyId } from "./devices/key.js"
import { Links } from "./links/links.js"
import { cert, key } from "./links/transport.fixture.js"
import { serveWired, wire } from "./runner.js"
import { describe, expect, it } from "./test.js"
import { phoneChannel } from "./testing/phone.js"
import { ptyOptions } from "./testing/pty.js"
import { poolRelay } from "./testing/relay.js"
import type { Resources } from "./testing/resources.js"
import { hostKeyOf, newKeys, slotKeyOf, slotOf } from "./tunnel/keys.js"

const peer = async (
  resources: Resources,
  name: string,
  initial: {
    machines?: boolean
    adoption?: boolean
    phones?: number
    relay?: Awaited<ReturnType<typeof poolRelay>>
    enabled?: boolean
  } = {},
) => {
  const root = mkdtempSync(join(tmpdir(), "novadeck-pool-activation-"))
  resources.defer(() => rmSync(root, { recursive: true, force: true }))
  const http = createServer({ cert, key })
  http.listen(0, "127.0.0.1")
  await once(http, "listening")
  resources.defer(() => new Promise<void>((resolve) => http.close(() => resolve())))
  const url = `https://127.0.0.1:${(http.address() as AddressInfo).port}`
  const relay = initial.relay ?? (await poolRelay(resources))
  const options = {
    name,
    publicUrl: url,
    linkSocket: { ca: cert },
    terminals: { ...ptyOptions },
    agents: { login: false, home: root, env: { PATH: process.env.PATH, HOME: root } },
    tunnel: {
      relay: relay.url,
      ...(initial.adoption !== undefined && { adoption: initial.adoption }),
    },
  }
  const parts = wire(options)
  const store = parts.store
  store.settings.savePreference("machines", initial.machines === false ? null : "true", {
    now: 123,
  })
  const keys = newKeys()
  store.tunnel.keys(keys, 123, store.settings.runnerId())
  if (initial.enabled) store.tunnel.set({ enabled: true })
  const slot = slotOf(slotKeyOf(keys.slotKey).publicKey)
  const phones = Array.from({ length: initial.phones ?? 0 }, () => {
    const publicKey = createECDH("prime256v1").generateKeys()
    const id = keyId(publicKey)
    const origin = initial.enabled ? relay.url : `https://${slot}.example`
    store.devices.add({
      id,
      name: "Phone",
      createdAt: 123,
      publicKey,
      origin,
      binding: { slot, epoch: store.tunnel.admitted(origin), pairedBy: store.settings.runnerId() },
    })
    return id
  })
  const runner = serveWired(options, parts)
  resources.defer(() => runner.close())
  const links = runner.links
  if (!(links instanceof Links)) throw new Error("Missing runner links")
  const listener = serveLinks(runner.sessions, {
    path: "/api/link",
    sendBudgetBytes: 8 * 1024 * 1024,
    maxPayloadBytes: 1024 * 1024,
    heartbeatMs: 30_000,
    origins: [],
    verify: (token) => links.verify(token),
    arrived: (half, session) => links.arrived(half, session),
  })
  http.on("upgrade", (request, socket, head) => listener.upgrade(request, socket, head))
  resources.defer(() => listener.close())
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
  return { client, links, runner, store, slot, phones, relay }
}

type Peer = Awaited<ReturnType<typeof peer>>

const linked = async (target: Peer, joining: Peer) => {
  const invite = await target.client.machines.invite()
  await joining.client.machines.join({ url: invite.url, invite: invite.invite })
  const connected = async (own: Peer) => {
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), 5_000)
    const stream = await own.client.machines.watch(undefined, { signal: abort.signal })
    try {
      for await (const machines of stream)
        if (machines.some((machine) => machine.state === "connected")) return
      throw new Error("The verified machine link did not connect.")
    } finally {
      clearTimeout(timer)
      abort.abort()
      await stream.return?.()
    }
  }
  await Promise.all([connected(target), connected(joining)])
  expect(target.links.poolSession(joining.runner.id!)).toBeDefined()
  expect(joining.links.poolSession(target.runner.id!)).toBeDefined()
}

const view = async (own: Peer, matches: (snapshot: PoolView) => boolean): Promise<PoolView> => {
  const abort = new AbortController()
  let latest: PoolView | undefined
  const timer = setTimeout(
    () =>
      abort.abort(
        new Error(`The pool view did not reach its expected state: ${JSON.stringify(latest)}`),
      ),
    5_000,
  )
  const stream = await own.client.machines.watchPool(undefined, { signal: abort.signal })
  try {
    for await (const snapshot of stream) {
      latest = snapshot
      if (matches(snapshot)) return snapshot
    }
    throw new Error("The runner did not publish the expected pool activation state.")
  } finally {
    clearTimeout(timer)
    abort.abort()
    await stream.return?.()
  }
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 100))

const phone = async (own: Peer, resources: Resources) => {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ])
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey))
  const id = keyId(publicKey)
  const record = own.store.tunnel.get()!
  const origin = own.relay.url
  own.store.devices.add({
    id,
    name: "Existing phone",
    publicKey,
    origin,
    createdAt: 123,
    binding: { slot: own.slot, epoch: record.epoch!, pairedBy: own.runner.id! },
  })
  const hostKey = hostKeyOf(record.hostKey).publicKey
  const connect = async () => {
    const connection = await phoneChannel(
      { slot: own.slot, origin, hostKey, id, privateKey: keys.privateKey },
      resources,
    )
    const client = createWireClient<typeof contract>(connection.channel)
    await client.wire.handshake({
      protocolVersion: compatibility.revision,
      token: connection.token,
    })
    expect(await client.projects.list()).toEqual([])
    return { client, connection }
  }
  return { id, connect }
}

describe("runner pool admission behind Machines Experimental", () => {
  it("keeps singleton slots and working phones on an r1-only relay while linking machines", async ({
    resources,
  }) => {
    const target = await peer(resources, "r1 target", {
      relay: await poolRelay(resources, "r1"),
      enabled: true,
    })
    const joining = await peer(resources, "r1 joining", {
      relay: await poolRelay(resources, "r1"),
      enabled: true,
    })
    await Promise.all(
      [target, joining].map((own) =>
        view(own, (snapshot) => snapshot.members[0]?.pool === "ready"),
      ),
    )
    const existing = await Promise.all([target, joining].map((own) => phone(own, resources)))
    const connections = await Promise.all(existing.map((guest) => guest.connect()))
    const before = [target, joining].map((own) => own.store.tunnel.get())
    await linked(target, joining)
    const rows = await Promise.all([target.client.machines.list(), joining.client.machines.list()])
    const views = await Promise.all([target.client.machines.pool(), joining.client.machines.pool()])
    for (const [i, own] of [target, joining].entries()) {
      expect(rows[i]).toEqual([expect.objectContaining({ pool: "update-relay" })])
      expect(own.store.tunnel.get()).toEqual(before[i])
      expect(views[i]!.confirmations).toEqual([])
      expect(own.store.queries.all`SELECT tx FROM tunnel_work`).toEqual([])
      expect(own.store.devices.find(existing[i]!.id)?.revokedAt).toBeNull()
      expect(own.relay.controls).toEqual(["/r1/host"])
      expect(connections[i]!.connection.channel.open).toBe(true)
    }
    await Promise.all(connections.map(({ client }) => client.projects.list()))
    // Both an already open tab and a fresh, proof-authenticated tab keep working.
    await Promise.all(existing.map((guest) => guest.connect()))
  })

  it("waits for relay discovery and wakes the same link when r1 becomes r2", async ({
    resources,
  }) => {
    const target = await peer(resources, "r1 target", {
      relay: await poolRelay(resources, "r1"),
      enabled: true,
    })
    const joining = await peer(resources, "r1 joining", {
      relay: await poolRelay(resources, "r1"),
      enabled: true,
    })
    await linked(target, joining)
    await view(joining, (snapshot) => snapshot.members[0]?.pool === "ready")
    await settle()
    expect((await joining.client.machines.list())[0]?.pool).toBe("update-relay")
    const sessions = [
      target.links.poolSession(joining.runner.id!),
      joining.links.poolSession(target.runner.id!),
    ]
    target.relay.upgrade()
    joining.relay.upgrade()
    // Pairing normally refreshes /version without waiting for cached adoption discovery.
    await Promise.all(
      [target, joining].map((own) => own.client.tunnel.invite().catch(() => undefined)),
    )
    await Promise.all(
      [target, joining].map((own) => view(own, (snapshot) => snapshot.members.length === 2)),
    )
    expect(target.links.poolSession(joining.runner.id!)).toBe(sessions[0])
    expect(joining.links.poolSession(target.runner.id!)).toBe(sessions[1])
    expect((await joining.client.machines.list())[0]?.pool).not.toBe("update-relay")
  })

  it("joins two configured zero-phone runners by default after their verified machine link", async ({
    resources,
  }) => {
    const target = await peer(resources, "target")
    const joining = await peer(resources, "joining")
    expect(target.runner.machines()).toBe(true)
    expect(joining.runner.machines()).toBe(true)
    await linked(target, joining)
    const snapshots = await Promise.all(
      [target, joining].map((own) => view(own, (snapshot) => snapshot.members.length === 2)),
    )
    for (const snapshot of snapshots) {
      expect(snapshot.slot).toBe(target.slot)
      expect(snapshot.members.map((member) => member.runner.id).toSorted()).toEqual(
        [target.runner.id, joining.runner.id].toSorted(),
      )
      expect(snapshot.confirmations ?? []).toEqual([])
    }
  })

  it("retains explicit adoption disable without signing out any phone", async ({ resources }) => {
    const target = await peer(resources, "disabled target", { adoption: false, phones: 1 })
    const joining = await peer(resources, "joining", { phones: 1 })
    await linked(target, joining)
    await settle()
    expect((await target.client.machines.pool()).slot).toBe(target.slot)
    expect((await joining.client.machines.pool()).slot).toBe(joining.slot)
    for (const own of [target, joining]) {
      expect(own.store.devices.find(own.phones[0]!)?.revokedAt).toBeNull()
      expect(own.store.queries.all`SELECT tx FROM tunnel_work`).toEqual([])
    }
    expect(target.relay.reads).toEqual([])
  })

  it("does not contact an off relay when Machines is off on both linked runners", async ({
    resources,
  }) => {
    const target = await peer(resources, "off target", { machines: false })
    const joining = await peer(resources, "off joining", { machines: false })
    await linked(target, joining)
    await settle()
    expect(target.relay.reads).toEqual([])
    expect(joining.relay.reads).toEqual([])
    expect(target.store.tunnel.get()?.enabled).toBe(false)
    expect(joining.store.tunnel.get()?.enabled).toBe(false)
  })

  it("names a peer with Machines off only after its explicit refusal", async ({ resources }) => {
    const target = await peer(resources, "disabled issuer", { machines: false })
    const joining = await peer(resources, "joining")
    await linked(target, joining)
    await vi.waitFor(async () =>
      expect(await joining.client.machines.list()).toEqual([
        expect.objectContaining({
          id: target.runner.id,
          pool: "pending",
          machinesOff: true,
        }),
      ]),
    )
    expect((await joining.client.machines.pool()).slot).toBe(joining.slot)
  })

  it("waits while Machines is off, then wakes the existing headless link without reconnecting", async ({
    resources,
  }) => {
    const target = await peer(resources, "target")
    const joining = await peer(resources, "off", { machines: false })
    await linked(target, joining)
    await settle()
    expect(joining.runner.machines()).toBe(false)
    expect((await target.client.machines.pool()).slot).toBe(target.slot)
    expect((await joining.client.machines.pool()).slot).toBe(joining.slot)
    const session = joining.links.poolSession(target.runner.id!)
    await joining.client.preferences.set({
      key: "machines",
      value: "true",
      writer: "activation test",
    })
    const updated = await view(joining, (snapshot) => snapshot.members.length === 2)
    expect(updated.slot).toBe(target.slot)
    expect(joining.links.poolSession(target.runner.id!)).toBe(session)
  })

  it("keeps losing phones active until the owner confirms the shared link plan", async ({
    resources,
  }) => {
    const target = await peer(resources, "target", { phones: 1 })
    const joining = await peer(resources, "joining", { phones: 1 })
    await linked(target, joining)
    const pending = await view(target, (snapshot) => (snapshot.confirmations?.length ?? 0) > 0)
    expect(pending.confirmations).toEqual([
      { peer: joining.runner.id, joining: joining.runner.id, tx: expect.any(String), phones: 1 },
    ])
    await settle()
    expect(joining.store.devices.find(joining.phones[0]!)?.revokedAt).toBeNull()
    expect(target.store.devices.find(target.phones[0]!)?.revokedAt).toBeNull()
    expect((await joining.client.machines.pool()).slot).toBe(joining.slot)
    const plan = await target.client.machines.linkPlan({ id: joining.runner.id! })
    expect(plan.phones).toBe(1)
    await target.client.machines.confirmLink({ tx: plan.request.tx, digest: plan.request.digest })
    expect((await view(joining, (snapshot) => snapshot.members.length === 2)).slot).toBe(
      target.slot,
    )
    expect(joining.store.devices.find(joining.phones[0]!)).toMatchObject({
      localOnly: true,
      revokedAt: expect.any(Number),
    })
    expect(target.store.devices.find(target.phones[0]!)?.revokedAt).toBeNull()
  })

  it("withdraws a stale confirmation after a real device change without a new link event", async ({
    resources,
  }) => {
    const target = await peer(resources, "target")
    const joining = await peer(resources, "joining", { phones: 2 })
    await linked(target, joining)
    const pending = await view(joining, (snapshot) => snapshot.confirmations?.[0]?.phones === 2)
    const tx = pending.confirmations![0]!.tx
    const plan = await joining.client.machines.linkPlan({ id: target.runner.id! })
    const connection = joining.links.poolSession(target.runner.id!)
    await joining.client.devices.revoke({ id: joining.phones[0]! })
    const refreshed = await view(
      joining,
      (snapshot) =>
        (snapshot.confirmations?.length ?? 0) === 0 &&
        snapshot.requests.some((request) => request.tx === tx && request.phase === "withdrawn"),
    )
    await expect(
      joining.client.machines.confirmLink({ tx: plan.request.tx, digest: plan.request.digest }),
    ).rejects.toMatchObject({ code: "CONFLICT" })
    expect(joining.links.poolSession(target.runner.id!)).toBe(connection)
    expect(joining.store.devices.find(joining.phones[1]!)?.revokedAt).toBeNull()
    expect(refreshed.slot).toBe(joining.slot)
  })
  it("refuses an unconfirmed phone move after Machines is turned off", async ({ resources }) => {
    const target = await peer(resources, "target")
    const joining = await peer(resources, "joining", { phones: 1 })
    await linked(target, joining)
    await view(joining, (snapshot) => snapshot.confirmations?.[0]?.phones === 1)
    const plan = await target.client.machines.linkPlan({ id: joining.runner.id! })
    await joining.client.preferences.set({
      key: "machines",
      value: null,
      writer: "activation test",
    })
    await view(joining, (snapshot) => (snapshot.confirmations?.length ?? 0) === 0)
    await expect(
      target.client.machines.confirmLink({ tx: plan.request.tx, digest: plan.request.digest }),
    ).rejects.toThrow()
    await settle()
    expect((await target.client.machines.pool()).slot).toBe(target.slot)
    expect((await joining.client.machines.pool()).slot).toBe(joining.slot)
    expect(joining.store.devices.find(joining.phones[0]!)?.revokedAt).toBeNull()
    expect(joining.links.poolSession(target.runner.id!)).toBeDefined()
    await expect(joining.client.projects.list()).resolves.toEqual([])
  })
})

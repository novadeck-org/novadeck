import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { createServer } from "node:http"
import { createServer as createTlsServer } from "node:https"
import { connect as connectSocket, type AddressInfo, type Socket } from "node:net"
import { createServer as createProxy } from "node:tls"

import { compatibility, contract } from "@novadeck/protocol"
import {
  createSessions,
  serveLinks,
  type Session,
  type SessionContext,
} from "@novadeck/wire/server"
import { implement } from "@orpc/server"
import type { WebSocket } from "ws"

import { linkCredential, mintCredential, readCredential } from "../devices/credential.js"
import { permits } from "../permits.js"
import { serveWired, wire } from "../runner.js"
import { describe, expect, it } from "../test.js"
import type { Resources } from "../testing/resources.js"
import { newKeys } from "../tunnel/keys.js"
import { WorkspaceStore } from "../workspaces/store.js"
import { credentialId, linkUrl, Links, type LinksOptions } from "./links.js"
import type { LinkRecords } from "./records.js"
import { cert, key } from "./transport.fixture.js"
import { verifiedWss } from "./transport.js"

const guards = { sendBudgetBytes: 1 << 20, heartbeatMs: 30_000, maxPayloadBytes: 1 << 20 }

const makePeer = async (
  resources: Resources,
  name: string,
  options: {
    readonly tls?: boolean
    readonly advertiseTls?: boolean
    readonly socket?: LinksOptions["socket"]
    readonly omitPairClaim?: boolean
    readonly omitHelloClaim?: boolean
    readonly beforeHello?: () => Promise<void>
    readonly beforeServe?: (records: LinkRecords) => void
    readonly revision?: number
  } = {},
) => {
  const store = new WorkspaceStore()
  resources.defer(() => store.close())
  const self = { id: randomUUID(), name }
  const http = options.tls ? createTlsServer({ cert, key }) : createServer()
  http.listen(0, "127.0.0.1")
  await once(http, "listening")
  const port = (http.address() as AddressInfo).port
  const url = `${options.tls ? "https" : "http"}://127.0.0.1:${port}`
  const linkOptions = {
    records: store.links,
    self,
    publicUrl: options.advertiseTls ? url.replace("http:", "https:") : url,
    socket: options.socket,
  }
  let links = new Links(linkOptions)
  const incoming: Session[] = []
  const claims: boolean[] = []
  const api = implement({
    link: { pair: contract.link.pair, hello: contract.link.hello },
  }).$context<SessionContext>()
  const sessions = createSessions({
    revision: options.revision ?? compatibility.revision,
    oldestClient: compatibility.oldestClient,
    server: self,
    permits: (session, path) => permits(session, path, (greeting) => links.greetedOn(greeting)),
    closed: (session) => links.ended(session),
    router: {
      link: {
        pair: api.link.pair.handler(({ input, context }) => {
          claims.push("verifiedWss" in input)
          return links.pair(
            input.runner,
            context.session,
            options.omitPairClaim ? undefined : input.verifiedWss,
          )
        }),
        hello: api.link.hello.handler(async ({ input, context }) => {
          claims.push("verifiedWss" in input)
          await options.beforeHello?.()
          incoming.push(context.session)
          return links.hello(
            input.runner,
            context.session,
            options.omitHelloClaim ? undefined : input.verifiedWss,
          )
        }),
      },
    },
  })
  options.beforeServe?.(store.links)
  links.serve(sessions)
  const proved: string[] = []
  const listener = serveLinks(sessions, {
    ...guards,
    path: "/api/link",
    origins: [],
    verify: (token) => {
      const credential = readCredential(token, linkCredential)
      if (credential !== undefined) proved.push(credential.id)
      return links.verify(token)
    },
    arrived: (half, session) => links.arrived(half, session),
  })
  http.on("upgrade", (request, socket, head) => listener.upgrade(request, socket, head))
  resources.defer(async () => {
    links.close()
    await listener.close()
    await new Promise<void>((resolve) => http.close(() => resolve()))
  })
  return {
    self,
    get links() {
      return links
    },
    records: store.links,
    incoming,
    url,
    proved,
    sessions,
    claims,
    restart: () => {
      links.close()
      links = new Links(linkOptions)
      links.serve(sessions)
    },
  }
}

type Peer = Awaited<ReturnType<typeof makePeer>>

// A trusted TLS terminator forwarding to the runner's plain local listener.
const proxy = async (resources: Resources, peer: Peer) => {
  const sockets = new Set<Socket>()
  const server = createProxy({ cert, key }, (client) => {
    const upstream = connectSocket(Number(new URL(peer.url).port), "127.0.0.1")
    sockets.add(client)
    sockets.add(upstream)
    client.pipe(upstream).pipe(client)
    client.on("error", () => upstream.destroy())
    upstream.on("error", () => client.destroy())
    client.on("close", () => {
      sockets.delete(client)
      upstream.destroy()
    })
    upstream.on("close", () => {
      sockets.delete(upstream)
      client.destroy()
    })
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  resources.defer(async () => {
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  return `https://127.0.0.1:${(server.address() as AddressInfo).port}`
}

// Wait on the link's change event, without a repeated status check.
const changedUntil = (peer: Pick<Peer, "links">, ready: () => boolean) =>
  new Promise<void>((resolve, reject) => {
    const signal = AbortSignal.timeout(10_000)
    const stop = peer.links.subscribe(() => inspect())
    const inspect = () => {
      if (!ready()) return
      stop()
      signal.removeEventListener("abort", timeout)
      resolve()
    }
    const timeout = () => {
      stop()
      reject(new Error("The link did not reach the expected state."))
    }
    signal.addEventListener("abort", timeout, { once: true })
    inspect()
  })

const connected = (peer: Peer) =>
  changedUntil(peer, () => peer.links.list()[0]?.state === "connected")

const link = async (listener: Peer, dialler: Peer, address?: string) => {
  const invite = listener.links.invite()
  await dialler.links.join(address ?? invite.url, invite.invite)
  await Promise.all([connected(listener), connected(dialler)])
}

const allowed = (peer: Peer) => {
  const session = peer.incoming.at(-1)!
  return peer.links.poolSessionOn(session)
}

describe("pool link transport evidence", () => {
  it("keeps an explicitly disabled pool route dormant after verified pairing and both greetings", async ({
    resources,
  }) => {
    const peer = await makePeer(resources, "listener", { tls: true })
    const options = { name: "desk", linkSocket: { ca: cert }, tunnel: { adoption: false } }
    const parts = wire(options)
    const runner = serveWired(options, parts)
    resources.defer(() => runner.close())
    const links = runner.links
    if (!(links instanceof Links)) throw new Error("Missing runner links")
    const runnerId = runner.id
    if (runnerId === null) throw new Error("Missing runner identity")
    const invite = peer.links.invite()
    await links.join(invite.url, invite.invite)
    await changedUntil(peer, () => peer.links.poolSession(runnerId) !== undefined)
    await changedUntil({ links }, () => links.poolSession(peer.self.id) !== undefined)
    const { client } = peer.links.poolSession(runnerId)!
    const store = parts.store
    store.tunnel.keys(newKeys(), 123)
    store.devices.add({
      id: "A".repeat(22),
      name: "Phone",
      publicKey: new Uint8Array(65),
      origin: "https://phone.example",
      createdAt: 456,
    })
    const fingerprint = () =>
      [
        "tunnel",
        "devices",
        "tunnel_members",
        "tunnel_edges",
        "tunnel_drops",
        "tunnel_work",
        "tunnel_lock",
      ].map((table) => store["database"].prepare(`SELECT * FROM ${table}`).all())
    const before = fingerprint()
    const slot = "a".repeat(26)
    const tx = "A".repeat(22)
    const digest = "A".repeat(43)
    const expected = { result: "outdated" }
    await expect(client.link.tunnel({ kind: "check", tx, slot, runnerId })).resolves.toEqual(
      expected,
    )
    await expect(
      client.link.tunnel({
        kind: "prepare",
        tx,
        coordinator: peer.self.id,
        to: runnerId,
        digest,
        proposal: {
          action: "edge",
          target: null,
          before: [digest],
          after: [digest],
          participants: [runnerId, peer.self.id].toSorted(),
        },
      }),
    ).resolves.toEqual(expected)
    await expect(
      client.link.tunnel({
        kind: "state",
        tx,
        head: { slot, founder: peer.self.id, born: 1 },
        version: tx,
        seed: digest,
        enabled: true,
        enabledAt: 1,
        relay: "https://relay.example",
        secret: null,
        relayAt: 1,
        origin: null,
        epoch: null,
        nextEpoch: null,
        retired: null,
      }),
    ).resolves.toEqual(expected)
    expect(fingerprint()).toEqual(before)
  })

  it("fails closed when the opened socket has no valid URL", () => {
    expect(verifiedWss({ url: "not a URL" } as WebSocket)).toBe(false)
    expect(verifiedWss({ url: "wss://localhost" } as WebSocket)).toBe(false)
  })

  it("ignores HTTPS advertisements and forged forwarding headers on a plain actual dial", async ({
    resources,
  }) => {
    const a = await makePeer(resources, "listener", { advertiseTls: true })
    const b = await makePeer(resources, "dialler", {
      socket: {
        headers: { Forwarded: "proto=https", "X-Forwarded-Proto": "https" },
      },
    })
    await link(a, b, a.url)
    expect(a.records.find(b.self.id)?.securePair).toBeUndefined()
    expect(b.records.find(a.self.id)?.securePair).toBeUndefined()
    expect(allowed(a)).toBe(false)
    expect(allowed(b)).toBe(false)
    expect(a.links.session(b.self.id)).toBeDefined()
    expect(b.links.session(a.self.id)).toBeDefined()
  })

  it("requires fresh verified pairing and both greetings on this socket in either direction", async ({
    resources,
  }) => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const a = await makePeer(resources, "listener", { tls: true, beforeHello: () => gate })
    const b = await makePeer(resources, "dialler", { socket: { ca: cert } })
    const invite = a.links.invite()
    await b.links.join(invite.url, invite.invite)
    expect(a.links.poolSession(b.self.id)).toBeUndefined()
    expect(b.links.poolSession(a.self.id)).toBeUndefined()
    release()
    await Promise.all([connected(a), connected(b)])
    expect(a.records.find(b.self.id)?.securePair).toBe(true)
    expect(b.records.find(a.self.id)?.securePair).toBe(true)
    expect(allowed(a)).toBe(true)
    expect(allowed(b)).toBe(true)
    const queued = b.links.poolSession(a.self.id)!
    const incoming = a.incoming.at(-1)!
    b.links.close()
    expect(b.links.poolSession(a.self.id, queued)).toBeUndefined()
    expect(b.links.poolSessionOn(b.incoming.at(-1)!)).toBe(false)
    a.records.reach(
      b.self.id,
      { dials: false, keyId: mintCredential(linkCredential).id, secretHash: new Uint8Array(32) },
      true,
    )
    expect(a.links.poolSessionOn(incoming)).toBe(false)
  })

  it("accepts fresh verified evidence through a trusted TLS terminator", async ({ resources }) => {
    const a = await makePeer(resources, "listener")
    const address = await proxy(resources, a)
    const b = await makePeer(resources, "dialler", { socket: { ca: cert } })
    await link(a, b, address)
    expect(allowed(a)).toBe(true)
    expect(allowed(b)).toBe(true)
  })

  it("recovers a verified pre-52 redemption on the exact edge with the original invite direction", async ({
    resources,
  }) => {
    const issuer = await makePeer(resources, "issuer", { tls: true, revision: 51 })
    const redeemer = await makePeer(resources, "redeemer", { revision: 51, socket: { ca: cert } })
    await link(issuer, redeemer)
    const direction = (local: Peer, remote: Peer) => {
      const record = local.records.find(remote.self.id)!
      return {
        edge: credentialId(record.reach),
        issuer: record.reach.dials ? remote.self.id : local.self.id,
        redeemer: record.reach.dials ? local.self.id : remote.self.id,
      }
    }
    const consent = {
      edge: direction(issuer, redeemer).edge,
      issuer: issuer.self.id,
      redeemer: redeemer.self.id,
    }
    expect(direction(issuer, redeemer)).toEqual(consent)
    expect(direction(redeemer, issuer)).toEqual(consent)
    expect(redeemer.links.poolSession(issuer.self.id)?.revision).toBe(51)
    const issued = issuer.records.find(redeemer.self.id)!
    const redeemed = redeemer.records.find(issuer.self.id)!
    const queued = redeemer.links.poolSession(issuer.self.id)!
    const incoming = issuer.links.session(redeemer.self.id)!
    const reconnected = changedUntil(issuer, () => {
      const current = issuer.links.session(redeemer.self.id)
      return current !== undefined && current !== incoming
    })
    // No pool commit has happened. Recovery starts from the persisted redeemed link alone.
    redeemer.restart()
    const recovered: boolean[] = []
    redeemer.links.attachPool(
      () => ({ pool: "pending" }),
      () => {
        recovered.push(redeemer.links.poolSession(issuer.self.id) !== undefined)
      },
    )
    await Promise.all([reconnected, connected(redeemer)])
    expect(issuer.records.find(redeemer.self.id)).toEqual(issued)
    expect(redeemer.records.find(issuer.self.id)).toEqual(redeemed)
    expect(issued.securePair).toBe(true)
    expect(redeemed.securePair).toBe(true)
    expect(direction(issuer, redeemer)).toEqual(consent)
    expect(direction(redeemer, issuer)).toEqual(consent)
    expect(redeemer.links.poolSession(issuer.self.id, queued)).toBeUndefined()
    expect(allowed(issuer)).toBe(true)
    expect(allowed(redeemer)).toBe(true)
    expect(recovered).toContain(true)
  })

  it("does not manufacture pairing proof for a pre-50 link even over verified TLS", async ({
    resources,
  }) => {
    const issuer = await makePeer(resources, "old issuer", { tls: true, revision: 49 })
    const redeemer = await makePeer(resources, "old redeemer", {
      revision: 49,
      socket: { ca: cert },
    })
    await link(issuer, redeemer)
    const edge = credentialId(redeemer.records.find(issuer.self.id)!.reach)
    expect(issuer.claims).not.toContain(true)
    expect(redeemer.claims).not.toContain(true)
    const incoming = issuer.links.session(redeemer.self.id)!
    const reconnected = changedUntil(issuer, () => {
      const current = issuer.links.session(redeemer.self.id)
      return current !== undefined && current !== incoming
    })
    redeemer.restart()
    await Promise.all([reconnected, connected(redeemer)])
    expect(credentialId(issuer.records.find(redeemer.self.id)!.reach)).toBe(edge)
    expect(credentialId(redeemer.records.find(issuer.self.id)!.reach)).toBe(edge)
    expect(issuer.records.find(redeemer.self.id)?.securePair).toBeUndefined()
    expect(redeemer.records.find(issuer.self.id)?.securePair).toBeUndefined()
    expect(allowed(issuer)).toBe(false)
    expect(allowed(redeemer)).toBe(false)
    expect(issuer.links.session(redeemer.self.id)).toBeDefined()
    expect(redeemer.links.session(issuer.self.id)).toBeDefined()
  })

  it("does not upgrade an old credential merely because its new dial uses TLS", async ({
    resources,
  }) => {
    const a = await makePeer(resources, "listener", { tls: true, omitPairClaim: true })
    const b = await makePeer(resources, "dialler", { socket: { ca: cert } })
    await link(a, b)
    expect(a.records.find(b.self.id)?.securePair).toBeUndefined()
    expect(b.records.find(a.self.id)?.securePair).toBeUndefined()
    expect(allowed(a)).toBe(false)
    expect(allowed(b)).toBe(false)
  })

  it("keeps a credential paired over ws ineligible when reused over verified wss", async ({
    resources,
  }) => {
    const a = await makePeer(resources, "listener")
    const b = await makePeer(resources, "dialler", { socket: { ca: cert } })
    await link(a, b)
    const before = b.records.find(a.self.id)!
    if (!before.reach.dials) throw new Error("Expected the outbound credential.")
    const address = await proxy(resources, a)
    b.records.reach(a.self.id, { ...before.reach, url: linkUrl(address) })
    b.restart()
    await Promise.all([connected(a), connected(b)])
    const after = b.records.find(a.self.id)!
    expect(after.reach).toEqual({ ...before.reach, url: linkUrl(address) })
    expect(after.securePair).toBeUndefined()
    expect(allowed(a)).toBe(false)
    expect(allowed(b)).toBe(false)
  })

  it("permanently disqualifies a credential when the dialler omits its greeting evidence", async ({
    resources,
  }) => {
    const a = await makePeer(resources, "listener", { tls: true, omitHelloClaim: true })
    const b = await makePeer(resources, "dialler", { socket: { ca: cert } })
    await link(a, b)
    expect(a.records.find(b.self.id)?.securePair).toBeUndefined()
    expect(allowed(a)).toBe(false)
    // A later claim cannot restore the stored history.
    a.links.hello(b.self, a.incoming.at(-1)!, true)
    expect(allowed(a)).toBe(false)
  })

  it("does not trust an unchecked certificate or a custom hostname bypass", async ({
    resources,
  }) => {
    const a = await makePeer(resources, "listener", { tls: true })
    const b = await makePeer(resources, "unverified", { socket: { rejectUnauthorized: false } })
    await link(a, b)
    expect(allowed(a)).toBe(false)
    expect(allowed(b)).toBe(false)
    const c = await makePeer(resources, "wrong-host", {
      socket: {
        ca: cert,
        lookup: (_host, options, callback) =>
          options.all
            ? callback(null, [{ address: "127.0.0.1", family: 4 }])
            : callback(null, "127.0.0.1", 4),
        checkServerIdentity: () => false,
      },
    })
    await link(a, c, a.url.replace("127.0.0.1", "wrong.novadeck.test"))
    expect(a.records.find(c.self.id)?.securePair).toBeUndefined()
    expect(c.records.find(a.self.id)?.securePair).toBeUndefined()
    expect(c.links.poolSession(a.self.id)).toBeUndefined()
  })

  it("omits new claims when pairing and greeting a runner before revision 50", async ({
    resources,
  }) => {
    const a = await makePeer(resources, "old-listener", { tls: true, revision: 49 })
    const b = await makePeer(resources, "dialler", { socket: { ca: cert } })
    await link(a, b)
    expect(a.claims).toEqual([false, false])
    expect(allowed(a)).toBe(false)
    expect(allowed(b)).toBe(false)
  })

  it("never sends a secure credential on a plaintext retry", async ({ resources }) => {
    const a = await makePeer(resources, "listener")
    const invite = a.links.invite()
    const runner = { id: randomUUID(), name: "dialler" }
    const paired = a.links.pair(
      runner,
      { principal: a.links.verify(invite.invite) } as Session,
      true,
    )
    const b = await makePeer(resources, "dialler", {
      beforeServe: (records) =>
        records.add({
          runnerId: a.self.id,
          name: a.self.name,
          word: "listener",
          createdAt: 1,
          reach: { dials: true, url: invite.url, outbound: paired.credential },
          securePair: true,
        }),
    })
    await changedUntil(b, () => b.links.list()[0]?.state === "refused")
    expect(a.proved).toEqual([])
    expect(b.links.poolSession(a.self.id)).toBeUndefined()
  })

  it("rejects queued sends and replaced inbound sessions after reconnect", async ({
    resources,
  }) => {
    const a = await makePeer(resources, "listener", { tls: true })
    const b = await makePeer(resources, "dialler", { socket: { ca: cert } })
    await link(a, b)
    const queued = b.links.poolSession(a.self.id)!
    const incoming = a.incoming.at(-1)!
    const replaced = changedUntil(b, () => {
      const session = b.links.poolSession(a.self.id)
      return session !== undefined && session !== queued
    })
    a.sessions.revokeLink(b.self.id)
    expect(a.links.poolSessionOn(incoming)).toBe(false)
    await replaced
    await connected(a)
    expect(b.links.poolSession(a.self.id, queued)).toBeUndefined()
    expect(a.links.poolSessionOn(incoming)).toBe(false)
    expect(allowed(a)).toBe(true)
    expect(allowed(b)).toBe(true)
  })

  it("starts pairing evidence over for every credential issued by a retried invite", async ({
    resources,
  }) => {
    const a = await makePeer(resources, "listener")
    const invite = a.links.invite()
    const session = { principal: a.links.verify(invite.invite) } as Session
    const runner = { id: randomUUID(), name: "dialler" }
    const first = a.links.pair(runner, session, true)
    expect(first.securePair).toBe(true)
    const second = a.links.pair(runner, session)
    expect(second.securePair).toBeUndefined()
    expect(a.records.find(runner.id)?.securePair).toBeUndefined()
    expect(a.records.byKey(readCredential(first.credential, linkCredential)!.id)).toBeUndefined()
    expect(a.records.byKey(readCredential(second.credential, linkCredential)!.id)).toBeDefined()
  })
})

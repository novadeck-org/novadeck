import { randomBytes } from "node:crypto"

import type {
  LinkTunnelAnswer,
  LinkTunnelEnrolled,
  PoolDeviceInput,
  PoolKeyResult,
} from "@novadeck/protocol"

import type { Devices, DevicePool } from "../devices/devices.js"
import { readPoolDevice } from "../devices/pool.js"
import { DomainError } from "../errors.js"
import type { LinkSession } from "../links/links.js"

export type PoolDeliveryOptions = {
  readonly devices: Pick<
    Devices,
    | "importKey"
    | "pendingKeys"
    | "deliveredKey"
    | "rebuildKeys"
    | "keyAcks"
    | "acknowledgeKey"
    | "keyOf"
    | "admitKey"
  >
  readonly current: () => DevicePool | undefined
  /** Rechecks credential, both greetings and verified TLS on the current socket at each call. */
  readonly session: (peer: string, input?: PoolDeviceInput) => LinkSession | undefined
  readonly fenced: () => boolean
  readonly ready: (peer: string) => boolean
  readonly changed: () => void
}

const deadlineMs = 15_000
const ackId = (ack: Omit<LinkTunnelEnrolled, "kind" | "tx">) =>
  JSON.stringify([ack.slot, ack.origin, ack.epoch, ack.id, ack.runnerId, ack.member, ack.hostKey])

/** One unary send at a time per verified edge. Queues and acknowledgements outlive sockets. */
export class PoolDelivery {
  private readonly jobs = new Map<string, Promise<void>>()
  private readonly sent = new Map<string, Set<string>>()
  private readonly connections = new Map<string, LinkSession>()
  private readonly retries = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly stop = new AbortController()

  constructor(private readonly options: PoolDeliveryOptions) {}

  receive(peer: string, input: PoolDeviceInput): { credential: null; keyResult: PoolKeyResult } {
    readPoolDevice(input)
    this.requireSession(peer)
    if (input.key.kind === "enrol" && !this.canAdd(peer))
      return { credential: null, keyResult: "wrong-pool" }
    const keyResult = this.options.devices.importKey(input, { runnerId: peer })
    if (keyResult === "enrolled" || keyResult === "revoked" || keyResult === "full") {
      this.options.changed()
      void this.flush()
    }
    return { credential: null, keyResult }
  }

  enrolled(peer: string, ack: LinkTunnelEnrolled): LinkTunnelAnswer {
    this.requireSession(peer)
    if (!this.canAdd(peer)) return { result: "pending" }
    const pool = this.options.current()
    const member =
      pool?.members.find((entry) => entry.runnerId === ack.runnerId) ??
      (pool?.self.runnerId === ack.runnerId ? pool.self : undefined)
    if (
      pool === undefined ||
      ack.slot !== pool.slot ||
      ack.origin !== pool.origin ||
      ack.epoch !== pool.epoch ||
      member === undefined ||
      ack.member !== member.member ||
      Buffer.from(member.hostKey).toString("base64url") !== ack.hostKey
    )
      return { result: "conflict" }
    const key = this.options.devices.keyOf(ack.id)
    if (key !== undefined) {
      const verdict = this.options.devices.admitKey(ack.id, ack.origin, { seen: false })
      if (verdict === false || (typeof verdict === "object" && "refused" in verdict))
        return { result: "conflict" }
    }
    if (this.options.devices.acknowledgeKey(ack)) {
      // Do not immediately echo the first receipt to the link it arrived on.
      this.sentFor(peer).add(ackId(ack))
      this.options.changed()
      void this.flush()
    }
    return { result: "kept" }
  }

  async flush(peer?: string): Promise<void> {
    if (this.stop.signal.aborted) return
    if (peer !== undefined) return this.flushPeer(peer)
    const pool = this.options.current()
    const peers = new Set([
      ...this.options.devices.pendingKeys().map((row) => row.peer),
      ...(pool?.neighbours ?? []),
    ])
    if (pool !== undefined) peers.delete(pool.self.runnerId)
    await Promise.all([...peers].map((id) => this.flushPeer(id)))
  }

  private flushPeer(peer: string): Promise<void> {
    const retry = this.retries.get(peer)
    if (retry !== undefined) {
      clearTimeout(retry)
      this.retries.delete(peer)
    }
    const existing = this.jobs.get(peer)
    if (existing !== undefined) return existing
    const job = Promise.resolve()
      .then(() => this.send(peer))
      .finally(() => {
        if (this.jobs.get(peer) === job) this.jobs.delete(peer)
      })
    this.jobs.set(peer, job)
    return job
  }

  private async send(peer: string): Promise<void> {
    const attempted = new Set<string>()
    try {
      while (!this.stop.signal.aborted) {
        // Read the latest queue each time: a revoke can replace an enrolment during an await.
        const row = this.options.devices.pendingKeys(peer).find(({ input }) => {
          const token = JSON.stringify(input)
          return !attempted.has(token) && (input.key.kind === "revoke" || this.canAdd(peer))
        })
        const session = this.options.session(peer, row?.input)
        if (session === undefined || !session.channel.open || session.revision < 52) return
        if (this.connections.get(peer) !== session) {
          this.connections.set(peer, session)
          this.sent.delete(peer)
        }
        if (row !== undefined) {
          const { input } = row
          attempted.add(JSON.stringify(input))
          if (
            !this.current(peer, session, input) ||
            (input.key.kind === "enrol" && !this.canAdd(peer))
          )
            return
          // eslint-disable-next-line no-await-in-loop -- Every edge sends only one key call at a time.
          const answer = await session.client.link.device(input, { signal: this.signal() })
          if (!this.current(peer, session, input)) return
          if (input.key.kind === "enrol" && !this.canAdd(peer)) continue
          // A ticket, an expiry, an unknown answer or a contradictory result is never a receipt.
          if (answer.credential !== null || answer.expiresAt !== undefined) continue
          if (answer.keyResult === "revoked") {
            if (input.key.kind === "enrol") {
              this.options.devices.importKey(
                { ...input, key: { ...input.key, kind: "revoke" } },
                { runnerId: peer },
              )
              this.options.changed()
            }
            this.options.devices.deliveredKey(peer, input)
          } else if (answer.keyResult === "enrolled" && input.key.kind === "enrol") {
            this.options.devices.deliveredKey(peer, input)
          } else if (answer.keyResult === "wrong-pool") this.options.changed()
          continue
        }
        if (!this.canAdd(peer)) return
        const known = this.sentFor(peer)
        const ack = this.options.devices.keyAcks().find((item) => !known.has(ackId(item)))
        if (ack === undefined) return
        const token = `ack:${ackId(ack)}`
        if (attempted.has(token)) return
        attempted.add(token)
        if (!this.current(peer, session) || !this.canAdd(peer)) return
        // eslint-disable-next-line no-await-in-loop -- Acknowledgements share the edge's unary queue.
        const answer = await session.client.link.tunnel(
          { kind: "enrolled", tx: randomBytes(16).toString("base64url"), ...ack },
          { signal: this.signal() },
        )
        if (!this.current(peer, session) || !this.canAdd(peer)) return
        if (answer.result === "kept") known.add(ackId(ack))
      }
    } catch {
      // The exact work stays durable. A reconnect or the next flush retries it.
    } finally {
      if (
        !this.stop.signal.aborted &&
        (this.options.devices.pendingKeys(peer).length > 0 ||
          (this.canAdd(peer) &&
            this.options.devices.keyAcks().some((ack) => !this.sentFor(peer).has(ackId(ack)))))
      ) {
        const retry = setTimeout(() => {
          this.retries.delete(peer)
          void this.flush(peer)
        }, deadlineMs)
        retry.unref()
        this.retries.set(peer, retry)
      }
    }
  }

  async reconnect(peer: string): Promise<void> {
    if (this.stop.signal.aborted) return
    this.sent.delete(peer)
    if (this.canAdd(peer)) this.options.devices.rebuildKeys(peer)
    await this.jobs.get(peer)
    await this.flush(peer)
  }

  private canAdd(peer: string): boolean {
    if (this.stop.signal.aborted) return false
    const pool = this.options.current()
    return (
      !this.options.fenced() &&
      this.options.ready(peer) &&
      pool !== undefined &&
      pool.neighbours.includes(peer) &&
      pool.members.some((member) => member.runnerId === peer)
    )
  }

  private current(peer: string, session: LinkSession, input?: PoolDeviceInput): boolean {
    return (
      !this.stop.signal.aborted &&
      session.channel.open &&
      this.options.session(peer, input) === session
    )
  }

  private requireSession(peer: string): void {
    const session = this.options.session(peer)
    if (
      this.stop.signal.aborted ||
      session === undefined ||
      !session.channel.open ||
      session.revision < 52
    )
      throw new DomainError("FORBIDDEN", "This key call needs a current verified pool link.")
    if (this.connections.get(peer) !== session) {
      this.connections.set(peer, session)
      this.sent.delete(peer)
    }
  }

  private sentFor(peer: string): Set<string> {
    let sent = this.sent.get(peer)
    if (sent === undefined) {
      sent = new Set()
      this.sent.set(peer, sent)
    }
    return sent
  }

  private signal(): AbortSignal {
    return AbortSignal.any([this.stop.signal, AbortSignal.timeout(deadlineMs)])
  }

  close(): void {
    this.stop.abort()
    for (const retry of this.retries.values()) clearTimeout(retry)
    this.retries.clear()
    this.sent.clear()
    this.connections.clear()
  }
}

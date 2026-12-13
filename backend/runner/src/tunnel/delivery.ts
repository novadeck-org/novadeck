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
  readonly atomic: <T>(work: () => T) => T
  readonly current: () => DevicePool | undefined
  /** Rechecks credential, both greetings and verified TLS on the current socket at each call. */
  readonly session: (peer: string, input?: PoolDeviceInput) => LinkSession | undefined
  readonly fenced: () => boolean
  readonly ready: (peer: string) => boolean
  readonly changed: () => void
}

const deadlineMs = 15_000
const maxRetryMs = 180_000
type Retry = { timer: ReturnType<typeof setTimeout>; session: LinkSession; work: string }
const ackId = (ack: Omit<LinkTunnelEnrolled, "kind" | "tx">) =>
  JSON.stringify([ack.slot, ack.origin, ack.epoch, ack.id, ack.runnerId, ack.member, ack.hostKey])

/** One unary send at a time per verified edge. Queues and acknowledgements outlive sockets. */
export class PoolDelivery {
  private readonly jobs = new Map<string, Promise<void>>()
  private readonly sent = new Map<string, Set<string>>()
  private readonly connections = new Map<string, LinkSession>()
  private readonly retries = new Map<string, Retry>()
  private readonly failures = new Map<string, number>()
  private readonly cancelling = new Map<string, AbortController>()
  private readonly stop = new AbortController()

  constructor(private readonly options: PoolDeliveryOptions) {}

  receive(peer: string, input: PoolDeviceInput): { credential: null; keyResult: PoolKeyResult } {
    readPoolDevice(input)
    this.requireSession(peer)
    if (input.key.kind === "enrol" && !this.canAdd(peer))
      return { credential: null, keyResult: "wrong-pool" }
    // Even an enrolment can return a tombstone. Commit before the sender
    // uses this answer to remove its durable delivery row.
    const keyResult = this.options.atomic(() =>
      this.options.devices.importKey(input, { runnerId: peer }),
    )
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
    const fresh = this.options.devices.acknowledgeKey(ack)
    let delivered = false
    const recorded =
      fresh || this.options.devices.keyAcks().some((known) => ackId(known) === ackId(ack))
    if (recorded && ack.runnerId === peer) {
      for (const { input } of this.options.devices.pendingKeys(peer)) {
        if (
          input.key.kind !== "enrol" ||
          input.device.id !== ack.id ||
          input.key.slot !== ack.slot ||
          input.key.origin !== ack.origin ||
          input.key.epoch !== ack.epoch
        )
          continue
        delivered = this.options.devices.deliveredKey(peer, input) || delivered
      }
    }
    if (delivered) {
      this.clearRetry(peer)
      this.failures.delete(peer)
    }
    if (fresh || delivered) {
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
    const existing = this.jobs.get(peer)
    if (existing !== undefined) return existing
    const work = this.work(peer)
    const retry = this.retries.get(peer)
    if (retry && retry.session === work.session && retry.work === work.signature)
      return Promise.resolve()
    this.clearRetry(peer)
    // Link events, rather than a timer, wake unreachable or no-longer-authorized recipients.
    if (work.session === undefined) return Promise.resolve()
    const cancel = new AbortController()
    this.cancelling.set(peer, cancel)
    const job = Promise.resolve()
      .then(() => this.send(peer, cancel.signal))
      .finally(() => {
        if (this.jobs.get(peer) === job) this.jobs.delete(peer)
        if (this.cancelling.get(peer) === cancel) this.cancelling.delete(peer)
      })
    this.jobs.set(peer, job)
    return job
  }

  private async send(peer: string, cancelled: AbortSignal): Promise<void> {
    const attempted = new Set<string>()
    try {
      while (!this.stop.signal.aborted && !cancelled.aborted) {
        let row: { input: PoolDeviceInput; session: LinkSession } | undefined
        // Unavailable historical routes retain their work, but cannot block this slot's work.
        for (const { input } of this.options.devices.pendingKeys(peer)) {
          const token = JSON.stringify(input)
          if (attempted.has(token) || (input.key.kind === "enrol" && !this.canAdd(peer))) continue
          attempted.add(token)
          const session = this.available(peer, input)
          if (session !== undefined) {
            row = { input, session }
            break
          }
        }
        if (row !== undefined) {
          const { input, session } = row
          this.observe(peer, session)
          if (
            !this.current(peer, session, input) ||
            (input.key.kind === "enrol" && !this.canAdd(peer))
          )
            continue
          let answer: Awaited<ReturnType<LinkSession["client"]["link"]["device"]>>
          try {
            const signal = this.signal(cancelled)
            // A revoke queued before a cut can still carry a private label.
            // Keep the durable row intact for exact acknowledgement matching.
            const pool = this.options.current()
            const outgoing =
              input.key.kind === "revoke" &&
              (pool?.slot !== input.key.slot || !pool.neighbours.includes(peer))
                ? { ...input, device: { id: input.device.id, name: "Phone" } }
                : input
            // eslint-disable-next-line no-await-in-loop -- One attempt per operation, before considering the next row.
            answer = await this.invoke(signal, () =>
              session.client.link.device(outgoing, { signal }),
            )
          } catch {
            continue
          }
          if (cancelled.aborted || !this.current(peer, session, input)) continue
          if (input.key.kind === "enrol" && !this.canAdd(peer)) continue
          if (answer.credential !== null || answer.expiresAt !== undefined) continue
          if (answer.keyResult === "revoked") {
            if (input.key.kind === "enrol") {
              this.options.atomic(() =>
                this.options.devices.importKey(
                  { ...input, key: { ...input.key, kind: "revoke" } },
                  { runnerId: peer },
                ),
              )
              this.options.changed()
            }
            this.options.devices.deliveredKey(peer, input)
          } else if (answer.keyResult === "enrolled" && input.key.kind === "enrol") {
            this.options.devices.deliveredKey(peer, input)
          } else if (answer.keyResult === "wrong-pool") this.options.changed()
          continue
        }
        const session = this.available(peer)
        if (session === undefined || !this.canAdd(peer)) return
        this.observe(peer, session)
        const known = this.sentFor(peer)
        const ack = this.options.devices
          .keyAcks()
          .find((item) => !known.has(ackId(item)) && !attempted.has(`ack:${ackId(item)}`))
        if (ack === undefined) return
        attempted.add(`ack:${ackId(ack)}`)
        if (!this.current(peer, session) || !this.canAdd(peer)) continue
        try {
          const signal = this.signal(cancelled)
          // eslint-disable-next-line no-await-in-loop -- Acknowledgements share the edge's unary queue.
          const answer = await this.invoke(signal, () =>
            session.client.link.tunnel(
              { kind: "enrolled", tx: randomBytes(16).toString("base64url"), ...ack },
              { signal },
            ),
          )
          if (
            this.current(peer, session) &&
            this.canAdd(peer) &&
            !cancelled.aborted &&
            answer.result === "kept"
          )
            known.add(ackId(ack))
        } catch {
          /* The receipt remains available for a bounded retry. */
        }
      }
    } catch {
      // A local failure leaves the exact durable work untouched.
    } finally {
      if (!this.stop.signal.aborted && !cancelled.aborted) this.retry(peer)
    }
  }

  async reconnect(peer: string): Promise<void> {
    if (this.stop.signal.aborted) return
    this.clearRetry(peer)
    this.failures.delete(peer)
    this.cancelling.get(peer)?.abort()
    this.sent.delete(peer)
    if (this.canAdd(peer)) this.options.devices.rebuildKeys(peer)
    await this.jobs.get(peer)
    this.clearRetry(peer)
    await this.flush(peer)
  }

  private available(peer: string, input?: PoolDeviceInput): LinkSession | undefined {
    const session = this.options.session(peer, input)
    return session?.channel.open && session.revision >= 52 ? session : undefined
  }

  private observe(peer: string, session: LinkSession): void {
    if (this.connections.get(peer) === session) return
    this.connections.set(peer, session)
    this.failures.delete(peer)
    this.sent.delete(peer)
  }

  private work(peer: string): { session: LinkSession | undefined; signature: string } {
    let session: LinkSession | undefined
    const tokens: string[] = []
    for (const { input } of this.options.devices.pendingKeys(peer)) {
      if (input.key.kind === "enrol" && !this.canAdd(peer)) continue
      const available = this.available(peer, input)
      if (available === undefined) continue
      session ??= available
      tokens.push(JSON.stringify(input))
    }
    if (this.canAdd(peer)) {
      const available = this.available(peer)
      if (available !== undefined) {
        for (const ack of this.options.devices.keyAcks()) {
          if (this.sentFor(peer).has(ackId(ack))) continue
          session ??= available
          tokens.push(`ack:${ackId(ack)}`)
        }
      }
    }
    return { session, signature: JSON.stringify(tokens) }
  }

  private clearRetry(peer: string): void {
    const retry = this.retries.get(peer)
    if (retry !== undefined) clearTimeout(retry.timer)
    this.retries.delete(peer)
  }

  private retry(peer: string): void {
    const work = this.work(peer)
    if (work.session === undefined) {
      this.clearRetry(peer)
      return
    }
    const failed = this.failures.get(peer) ?? 0
    this.failures.set(peer, Math.min(failed + 1, 4))
    const delay = Math.min(deadlineMs * 2 ** failed, maxRetryMs)
    const timer = setTimeout(() => {
      this.retries.delete(peer)
      void this.flush(peer)
    }, delay)
    timer.unref()
    this.clearRetry(peer)
    this.retries.set(peer, { timer, session: work.session, work: work.signature })
  }

  private async invoke<T>(signal: AbortSignal, call: () => Promise<T>): Promise<T> {
    signal.throwIfAborted()
    let aborted: (() => void) | undefined
    const cancelled = new Promise<never>((_resolve, reject) => {
      aborted = () => reject(signal.reason)
      signal.addEventListener("abort", aborted, { once: true })
    })
    try {
      return await Promise.race([call(), cancelled])
    } finally {
      if (aborted) signal.removeEventListener("abort", aborted)
    }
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

  private signal(cancelled: AbortSignal): AbortSignal {
    return AbortSignal.any([this.stop.signal, cancelled, AbortSignal.timeout(deadlineMs)])
  }

  close(): void {
    this.stop.abort()
    for (const retry of this.retries.values()) clearTimeout(retry.timer)
    this.retries.clear()
    for (const cancel of this.cancelling.values()) cancel.abort()
    this.cancelling.clear()
    this.failures.clear()
    this.sent.clear()
    this.connections.clear()
  }
}

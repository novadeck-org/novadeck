// The tunnel on the host (architecture/tunnel-design.md, §5): a phone reaches this computer from
// anywhere through a blind relay, end to end encrypted. The runner keeps one control socket to the
// relay (`/r1/host`), admitted in its upgrade request by a header its slot key signs; on each
// `open` the channel library dials a data socket and runs the Noise responder, and hands back a
// wire connection, which is served as every client is (`serveChannel`), with the device's key
// proof checked in `verify`, or a bootstrap connection, which signs a phone in (the app it loads
// there isn't served yet). Contract 1 (the relay protocol) is novadeck-link's PROTOCOL.md; the library's API is its
// client/API.md.
import { randomBytes } from "node:crypto"
import type { ClientRequestArgs } from "node:http"
import type { LookupFunction } from "node:net"

import type { Log } from "@novadeck/log"
import {
  maxDevices,
  type TunnelChange,
  type TunnelInvite,
  type TunnelRelayState,
  type TunnelSettings,
  type TunnelStatus,
} from "@novadeck/protocol"
import { serveChannel, type Sessions, type Verdict } from "@novadeck/wire/server"
import { WebSocket, type ClientOptions } from "ws"

import type { Devices } from "../devices/devices.js"
import { SignIns } from "../devices/sign-in.js"
import { DomainError } from "../errors.js"
import { logs } from "../log.js"
import {
  defaultRelay,
  hostKeyOf,
  newKeys,
  pairingLink,
  slotKeyOf,
  slotOf,
  slotPlace,
  type KeyPair,
  type SlotPlace,
} from "./keys.js"
import type { Link, LinkHost, LinkHostEvent, LinkWebSocket, LinkWireConnection } from "./link.js"
import type { TunnelRecord, TunnelRecords } from "./records.js"

/** How the runner dials the relay: a `ws` socket with these request headers. */
export type TunnelSocket = (url: string, headers: Record<string, string>) => WebSocket

/** What `/version` says of the relay (contract 1, §1.10), as far as the tunnel reads it. */
type RelayVersion = {
  readonly mode?: string
  readonly channels?: readonly number[]
  readonly drained?: boolean
  readonly configured?: boolean
  readonly time?: number
}

export type TunnelOptions = {
  readonly records: TunnelRecords
  readonly devices: Pick<
    Devices,
    "keyOf" | "admitKey" | "signInKey" | "signOutKey" | "onEnded" | "list"
  >
  /** The runner's sessions, which wire connections are served to; given once they exist. */
  readonly sessions: () => Sessions | undefined
  /** The channel library's host role; none where the runner doesn't have it. */
  readonly link: () => Promise<Link | undefined>
  /** The relay used where the person names none (NOVADECK_TUNNEL_URL, else Novadeck's). */
  readonly defaultRelay?: string
  /** The largest initial snapshot: a connection's send budget is it plus 8 MiB. */
  readonly snapshotBytes: number
  /** Whether the tunnel may run now (the person's Machines switch, where it gates it). */
  readonly allowed?: () => boolean
  readonly now?: () => number
  readonly log?: Log
  /** How the relay is dialled; `ws` with `*.localhost` sent to this computer by default. */
  readonly socket?: TunnelSocket
  /** How the relay's `/version` and `/r1/state` are read; the global fetch by default. */
  readonly fetch?: typeof fetch
}

// How often the control socket says it's alive (contract 1, §1.4).
const pingMs = 30_000
// How often the relay's state is checked (design §3, "Draining"), and while paused.
const stateMs = 10 * 60_000
const pausedStateMs = 60_000
// After a 4007 on admission: retry every 5 minutes, with jitter.
const pausedRetryMs = 5 * 60_000
// A `4004 replaced` (another copy of this computer took the slot), or a `503 new-slots` (the relay
// takes no new computers for now): back off an hour.
const hourMs = 60 * 60_000
// The longest problem `tunnel.status` says, in characters.
const maxProblem = 512
// A refused secret: retry from 30 s, doubling to 5 minutes.
const secretRetryMs = [30_000, 60_000, 120_000, 240_000, 300_000] as const
// The smallest unacked cap a relay may name (contract 1, §1.7).
const minCap = 2.5 * 1024 * 1024
// How long a read of the relay waits.
const readMs = 10_000

/** The wire's backoff, plus or minus half of it (design §5). */
const backoff = (attempt: number): number => {
  const base = Math.min(250 * 2 ** attempt, 30_000)
  return Math.round(base * (0.5 + Math.random()))
}

/** A reset drops a slot at once: wait a random 0.5–3 s before reconnecting. */
const resetWait = (): number => 500 + Math.round(Math.random() * 2_500)

// Every `<slot>.localhost`, as a local relay names its slots, is this computer: Node's resolver
// doesn't say so on every system.
const localLookup: LookupFunction = (hostname, options, callback) => {
  const local = hostname === "localhost" || hostname.endsWith(".localhost")
  void import("node:dns").then(({ lookup }) =>
    lookup(local ? "127.0.0.1" : hostname, options, callback as never),
  )
}

// A relay's close frame is acted on at once: on Cloudflare the TCP connection can linger ~10 s
// after it (contract 1 draft 3), and `ws` would wait 30 s to call it closed.
const closeMs = 2_000

/** The relay sockets the tunnel opens: its control socket and the library's data dials. */
export const relaySocket: TunnelSocket = (url, headers) => {
  // `closeTimeout` is ws 8's, which its types don't name yet.
  const options: ClientOptions & ClientRequestArgs & { readonly closeTimeout: number } = {
    headers,
    lookup: localLookup,
    handshakeTimeout: readMs,
    closeTimeout: closeMs,
    // The channel is encrypted: compressing it costs CPU and saves nothing (as the library's wsDial).
    perMessageDeflate: false,
  }
  return new WebSocket(url, options)
}

/**
 * The tunnel: the person's setting (on or off, the relay, an owner-mode secret), the host keys,
 * the control socket and the phones' connections.
 */
export class Tunnel {
  private readonly log: Log
  private readonly now: () => number
  private readonly socket: TunnelSocket
  private readonly fetch: typeof fetch
  // New per run, so a copied store's runner is another instance (contract 1, §1.4).
  private readonly instance = randomBytes(16)
  // Unspent pairing codes: this slot's and relay's only, cleared by Forget and a relay change.
  private codes: SignIns
  private control: WebSocket | undefined
  private admitted = false
  private host: LinkHost | undefined
  private hostFor: string | undefined
  private relayState: TunnelRelayState = "unknown"
  private mode: "open" | "owner" | null = null
  private problem: string | undefined
  private channels: readonly number[] | undefined
  // The relay's clock less this computer's, in ms.
  private offset = 0
  private attempt = 0
  private secretAttempt = 0
  // The secret before the person's last edit, kept for readmission until the new one is admitted.
  private previousSecret: string | undefined
  private retry: NodeJS.Timeout | undefined
  private ping: NodeJS.Timeout | undefined
  private check: NodeJS.Timeout | undefined
  private checking: Promise<void> | undefined
  private closed = false
  private readonly undo: () => void

  constructor(private readonly options: TunnelOptions) {
    this.log = options.log ?? logs.for("tunnel")
    this.now = options.now ?? Date.now
    this.socket = options.socket ?? relaySocket
    this.fetch = options.fetch ?? fetch
    this.codes = new SignIns(this.now)
    // Revoking a device, by any path, ends its tunnel connections.
    this.undo = options.devices.onEnded((device) => this.host?.closeDevice(device))
  }

  // ---- The person's setting -------------------------------------------------------------------

  /** What the person set. */
  settings(): TunnelSettings {
    const record = this.options.records.get()
    return {
      relay: record?.relay ?? null,
      enabled: record?.enabled ?? false,
      secret: record?.secret != null,
    }
  }

  /**
   * Changes what the person set. Turning it on the first time makes the host keys. A new relay
   * clears unspent links; a new secret is tried first, the old one kept until it's admitted.
   */
  set(change: TunnelChange): TunnelSettings {
    if (change.rebind === true)
      throw new DomainError("CONFLICT", "This runner can't take a relay over yet.")
    if (change.relay != null && slotPlace(change.relay, "a".repeat(26)) === undefined)
      throw new DomainError("CONFLICT", "That relay address isn't one: give its https:// address.")
    const { records } = this.options
    if (records.get() === undefined) records.keys(newKeys(), this.now())
    const before = records.get()!
    const relayChanged = change.relay !== undefined && change.relay !== before.relay
    if (relayChanged) this.codes = new SignIns(this.now)
    if (change.secret !== undefined && change.secret !== before.secret)
      this.previousSecret = before.secret ?? undefined
    records.set({
      ...(change.relay !== undefined && { relay: change.relay }),
      ...(change.secret !== undefined && { secret: change.secret }),
      ...(change.enabled !== undefined && { enabled: change.enabled }),
    })
    const after = records.get()!
    if (!after.enabled) this.stop("off")
    else if (relayChanged || !before.enabled) this.restart()
    // A new secret readmits beside the current connection, which stays until it is admitted.
    else if (change.secret !== undefined && change.secret !== before.secret) void this.admit()
    return this.settings()
  }

  /** Starts the tunnel where the person left it on. */
  start(): void {
    if (this.options.records.get()?.enabled === true) this.restart()
  }

  // ---- Pairing ----------------------------------------------------------------------------------

  /**
   * A pairing link: one use, ten minutes, this slot and relay. Read fresh from the relay first, so
   * a paused relay, or one whose loader shares no channel version with this runner, makes none.
   */
  async invite(): Promise<TunnelInvite> {
    const record = this.options.records.get()
    if (record?.enabled !== true)
      throw new DomainError("CONFLICT", 'Turn on "Reach this computer from anywhere" first.')
    const place = this.place(record)!
    const link = await this.options.link()
    if (link === undefined)
      throw new DomainError("CONFLICT", "This build of Novadeck can't pair a phone.")
    await this.readVersion(place)
    if (this.relayState === "paused")
      throw new DomainError("CONFLICT", "The relay is paused. Try again later.")
    if (this.relayState === "unconfigured")
      throw new DomainError("CONFLICT", "Finish setting up the relay first.")
    if (this.relayState === "unknown")
      throw new DomainError("CONFLICT", "Novadeck can't reach the relay right now.")
    if (
      this.channels !== undefined &&
      !this.channels.some((version) => link.channelVersions.includes(version))
    )
      throw new DomainError("CONFLICT", "Update Novadeck on your computer to pair this phone.")
    const { code, expiresAt } = this.codes.make(place.origin)
    this.log.info("tunnel.invited", "A pairing link was made.", {
      data: { slot: this.slot(record) },
    })
    return { url: pairingLink(place.origin, hostKeyOf(record.hostKey).publicKey, code), expiresAt }
  }

  /** "Forget every phone": not in this runner yet, so a CONFLICT. */
  forget(): number {
    throw new DomainError("CONFLICT", "This runner can't forget phones yet.")
  }

  /** How the tunnel stands now. */
  status(): TunnelStatus {
    const record = this.options.records.get()
    const place = record === undefined ? undefined : this.place(record)
    const phones =
      place === undefined
        ? 0
        : this.options.devices.list().filter((device) => device.origin === place.origin).length
    const problem = this.allowed()
      ? this.problem
      : "Turn on Machines in Preferences > Experimental."
    return {
      enabled: record?.enabled ?? false,
      slot: record === undefined ? null : this.slot(record),
      origin: place?.origin ?? null,
      relay: record?.relay ?? this.defaultRelay,
      mode: this.mode,
      connected: this.admitted,
      relayState: this.relayState,
      // A relay that serves one computer at a time isn't taken yet: only per-slot origins.
      binding: null,
      ...(problem !== undefined && record?.enabled === true && { problem }),
      phones,
    }
  }

  /** Ends every connection while the tunnel may not run (Machines off); `start` brings it back. */
  suspend(): void {
    this.stop("off")
  }

  /** Ends the tunnel as the runner closes. */
  close(): void {
    this.closed = true
    this.stop("closing")
    this.undo()
  }

  // ---- The control socket ---------------------------------------------------------------------

  private get defaultRelay(): string {
    return this.options.defaultRelay ?? defaultRelay
  }

  private allowed(): boolean {
    return this.options.allowed?.() ?? true
  }

  private slot(record: TunnelRecord): string {
    return slotOf(slotKeyOf(record.slotKey).publicKey)
  }

  private place(record: TunnelRecord): SlotPlace | undefined {
    return slotPlace(record.relay ?? this.defaultRelay, this.slot(record))
  }

  /** Off, forgotten or closing: every connection ends and nothing reconnects. */
  private stop(why: string): void {
    this.clearTimers()
    const control = this.control
    this.control = undefined
    this.admitted = false
    control?.close(1000, why)
    this.host?.closeAll(1001, why)
    this.host = undefined
    this.hostFor = undefined
    this.problem = undefined
  }

  private clearTimers(): void {
    clearTimeout(this.retry)
    clearInterval(this.ping)
    clearTimeout(this.check)
    this.retry = undefined
    this.ping = undefined
    this.check = undefined
  }

  /** From the start: a fresh read of the relay, then admission. */
  private restart(): void {
    this.stop("restart")
    this.attempt = 0
    this.secretAttempt = 0
    void this.connect()
  }

  private later(ms: number, then: () => void): void {
    clearTimeout(this.retry)
    this.retry = setTimeout(then, ms)
    this.retry.unref()
  }

  private async connect(): Promise<void> {
    const record = this.options.records.get()
    if (this.closed || record?.enabled !== true) return
    if (!this.allowed()) return this.later(pausedStateMs, () => void this.connect())
    const place = this.place(record)
    if (place === undefined) {
      this.problem = "The relay's address isn't one Novadeck can use."
      return
    }
    await this.readVersion(place)
    if (this.relayState === "unknown") {
      this.problem = "Novadeck can't reach the relay."
      return this.later(backoff(this.attempt++), () => void this.connect())
    }
    if (this.relayState === "paused" || this.relayState === "unconfigured")
      return this.scheduleCheck()
    await this.admit()
  }

  /**
   * Admits this computer on a new control socket, beside any current one, which the relay
   * replaces once it's admitted. The secrets are tried newest first; a clock refusal corrects the
   * offset and tries once more.
   */
  private async admit(clockRetried = false, secretIndex = 0): Promise<void> {
    const record = this.options.records.get()
    if (this.closed || record?.enabled !== true) return
    const link = await this.options.link()
    if (link === undefined) {
      this.problem = "This build of Novadeck can't reach a relay."
      return
    }
    const place = this.place(record)!
    const secrets = [record.secret ?? undefined, this.previousSecret].filter(
      (secret, at, all): secret is string => secret !== undefined && all.indexOf(secret) === at,
    )
    const secret = secrets[secretIndex]
    const header = link.admissionHeader({
      slotKey: record.slotKey,
      hostPublicKey: hostKeyOf(record.hostKey).publicKey,
      origin: place.origin,
      instance: this.instance,
      minute: Math.floor((this.now() + this.offset) / 60_000),
      ...(secret !== undefined && { secret }),
    })
    const socket = this.socket(place.hostUrl, { "Novadeck-Tunnel-Admit": header })
    let opened = false
    socket.on("unexpected-response", (_request, response) => {
      const reason = String(response.headers["novadeck-tunnel-reason"] ?? "")
      this.readTime(response.headers["novadeck-tunnel-time"])
      response.resume()
      socket.terminate()
      this.refused(response.statusCode ?? 0, reason, clockRetried, secretIndex, secrets.length)
    })
    socket.on("open", () => {
      opened = true
      this.admittedOn(socket, record, place, link, secret)
    })
    socket.on("message", (data, binary) => {
      if (socket !== this.control) return
      // Binary on the control socket closes it at the relay; nothing to read here.
      if (binary) return
      this.message(socket, data.toString())
    })
    socket.on("close", (code, reason) => {
      if (!opened || socket !== this.control) return
      this.lost(code, reason.toString())
    })
    socket.on("error", (error) => {
      if (opened) return
      // A refused upgrade is told by unexpected-response; anything else is the relay unreached.
      if (error.message.startsWith("Unexpected server response")) return
      this.log.info("tunnel.unreached", "Novadeck couldn't reach the relay.", { err: error })
      if (this.control === undefined) {
        this.relayState = "unknown"
        this.problem = "Novadeck can't reach the relay."
        this.later(backoff(this.attempt++), () => void this.connect())
      }
    })
  }

  private readTime(header: string | string[] | undefined): void {
    const time = Number(Array.isArray(header) ? header[0] : header)
    if (Number.isFinite(time) && time > 0) this.offset = time - this.now()
  }

  /** An admission the relay refused, by its status and reason word (contract 1, §1.4). */
  private refused(
    status: number,
    reason: string,
    clockRetried: boolean,
    secretIndex: number,
    secrets: number,
  ): void {
    this.log.info("tunnel.refused", "The relay refused this computer's admission.", {
      data: { status, reason },
    })
    // A current control socket stays: a refused readmission leaves it as it is.
    const current = this.control !== undefined
    if (reason === "clock" && !clockRetried) return void this.admit(true, secretIndex)
    if (reason === "secret" && secretIndex + 1 < secrets)
      return void this.admit(clockRetried, secretIndex + 1)
    if (reason === "clock") this.problem = "This computer's clock is off from the relay's."
    else if (reason === "secret")
      this.problem = current
        ? "The relay doesn't accept the new secret yet."
        : "The relay refused this computer's secret. Check it in Preferences."
    else if (reason === "unconfigured") {
      this.relayState = "unconfigured"
      this.problem = "Finish setting up the relay."
      return this.scheduleCheck()
    } else if (reason === "replay") {
      // A header at or before what the relay last took (contract 1 draft 2): the next minute's
      // is new to it.
      const minute = 60_000 - ((this.now() + this.offset) % 60_000)
      return this.later(
        minute + 500 + Math.random() * 2_000,
        () => void (current ? this.admit() : this.connect()),
      )
    } else if (status === 503 && reason === "new-slots") {
      // The relay takes no new computers for now (contract 1, §1.11): an hour, and say so.
      this.problem = "The relay takes no new computers for now. Retrying in an hour."
      return this.later(hourMs, () => void (current ? this.admit() : this.connect()))
    } else if (reason === "not-this-relay") this.problem = "This relay serves another computer."
    // A relay's own reason word, cut to what status can say.
    else
      this.problem = `The relay refused this computer (${reason || status}).`.slice(0, maxProblem)
    const wait =
      reason === "secret"
        ? secretRetryMs[Math.min(this.secretAttempt++, secretRetryMs.length - 1)]!
        : backoff(this.attempt++)
    this.later(wait, () => void (current ? this.admit() : this.connect()))
  }

  private admittedOn(
    socket: WebSocket,
    record: TunnelRecord,
    place: SlotPlace,
    link: Link,
    secret: string | undefined,
  ): void {
    const previous = this.control
    this.control = socket
    this.admitted = true
    this.relayState = "ok"
    this.problem = undefined
    this.attempt = 0
    this.secretAttempt = 0
    // The relay replaces the older socket itself; it is no longer this tunnel's.
    if (previous !== undefined && previous !== socket) previous.close(1000, "superseded")
    if (secret !== undefined && secret === (record.secret ?? undefined))
      this.previousSecret = undefined
    this.log.info("tunnel.admitted", "The relay admitted this computer.", {
      data: { slot: this.slot(record) },
    })
    if (this.hostFor !== place.origin) {
      this.host?.closeAll(1001, "moved")
      this.host = this.makeHost(record, place, link)
      this.hostFor = place.origin
    }
    clearInterval(this.ping)
    this.ping = setInterval(() => {
      if (socket.readyState === WebSocket.OPEN) socket.send("ping")
    }, pingMs)
    this.ping.unref()
    this.scheduleCheck()
  }

  private message(socket: WebSocket, text: string): void {
    const [word, token] = text.split(" ")
    if (word !== "open" || token === undefined || token.length > 64) return
    const answer = this.host?.open(token) ?? "busy"
    if (answer === "busy" && socket.readyState === WebSocket.OPEN) socket.send(`busy ${token}`)
  }

  /** The control socket closed (contract 1, §1.8): how and when to come back. */
  private lost(code: number, reason: string): void {
    this.control = undefined
    this.admitted = false
    clearInterval(this.ping)
    const word = reason.split(" ")[0] ?? ""
    this.log.info("tunnel.lost", "The relay's control socket closed.", { data: { code, word } })
    if (this.closed) return
    if (code === 4004) {
      this.problem =
        "Another copy of this computer took its place on the relay. Retrying in an hour."
      return this.later(hourMs, () => void this.connect())
    }
    // Superseded while it was the newest: a race at the relay, not another copy (contract 1,
    // draft 2): admitted again at once.
    if (code === 1000 && word === "superseded") {
      this.attempt = 0
      return void this.admit()
    }
    if (code === 4003 && word === "secret") return void this.admit()
    if (code === 4003 && word === "unconfigured") {
      this.relayState = "unconfigured"
      this.problem = "Finish setting up the relay."
      return this.scheduleCheck()
    }
    if (code === 4007) {
      this.relayState = "paused"
      this.problem = "The relay is paused."
      this.scheduleCheck()
      return this.later(pausedRetryMs * (0.5 + Math.random()), () => void this.connect())
    }
    this.problem = "Reconnecting to the relay."
    // The relay's 4006 names its wait (`retry=<s>`); one without says 5 s (contract 1 draft 2).
    const retry = /(?:^| )retry=(\d{1,5})(?: |$)/.exec(reason)?.[1]
    const wait =
      code === 4006
        ? (retry === undefined ? 5 : Number(retry)) * 1_000
        : code === 1006 || code === 4008
          ? resetWait()
          : backoff(this.attempt++)
    this.later(wait, () => void this.connect())
  }

  // ---- The relay's state ------------------------------------------------------------------------

  /** `/version`: the relay's clock, mode, channels, and whether it's drained or configured. */
  private async readVersion(place: SlotPlace): Promise<void> {
    const version = await this.read<RelayVersion>(place.versionUrl)
    if (version === undefined) {
      this.relayState = "unknown"
      return
    }
    this.mode = version.mode === "open" ? "open" : version.mode === "owner" ? "owner" : null
    this.channels = Array.isArray(version.channels) ? version.channels : undefined
    this.settleState(version)
  }

  private settleState(state: RelayVersion): void {
    if (typeof state.time === "number") this.offset = state.time - this.now()
    this.relayState =
      state.configured === false ? "unconfigured" : state.drained === true ? "paused" : "ok"
    if (this.relayState === "paused") this.problem = "The relay is paused."
    if (this.relayState === "unconfigured") this.problem = "Finish setting up the relay."
  }

  private async read<T>(url: string): Promise<T | undefined> {
    try {
      const response = await this.fetch(url, {
        cache: "no-store",
        signal: AbortSignal.timeout(readMs),
      })
      this.readTime(response.headers.get("novadeck-tunnel-time") ?? undefined)
      if (!response.ok) return undefined
      return (await response.json()) as T
    } catch {
      return undefined
    }
  }

  /** Checks `/r1/state` on the design's schedule: every 10 minutes, every minute while paused. */
  private scheduleCheck(): void {
    clearTimeout(this.check)
    const paused = this.relayState === "paused" || this.relayState === "unconfigured"
    this.check = setTimeout(() => void this.checkState(), paused ? pausedStateMs : stateMs)
    this.check.unref()
  }

  /** Checks the relay's state now, as its schedule does. */
  checkRelay(): Promise<void> {
    return this.checkState()
  }

  /** A check of `/r1/state`, coalesced; one that shows the relay back readmits at once. */
  private checkState(): Promise<void> {
    this.checking ??= (async () => {
      const record = this.options.records.get()
      const place = record === undefined ? undefined : this.place(record)
      if (place === undefined || record?.enabled !== true) return
      const before = this.relayState
      const state = await this.read<RelayVersion>(place.stateUrl)
      if (state === undefined) this.relayState = "unknown"
      else this.settleState(state)
      const back = (before === "paused" || before === "unconfigured") && this.relayState === "ok"
      if (back && this.control === undefined) {
        this.attempt = 0
        void this.admit()
      }
      if (this.relayState === "ok" && this.admitted) this.problem = undefined
      this.scheduleCheck()
    })().finally(() => {
      this.checking = undefined
    })
    return this.checking
  }

  // ---- The phones' connections ------------------------------------------------------------------

  private makeHost(record: TunnelRecord, place: SlotPlace, link: Link): LinkHost {
    const hostKey: KeyPair = hostKeyOf(record.hostKey)
    const { origin } = place
    const { devices } = this.options
    return link.createHost({
      hostKey,
      slot: this.slot(record),
      origin,
      dataUrl: place.dataUrl,
      maxSend: this.options.snapshotBytes + 8 * 1024 * 1024,
      dial: (url, headers) => this.socket(url, headers) as unknown as LinkWebSocket,
      wire: (connection) => this.serve(connection, origin),
      bootstrap: {
        device: (id) => {
          const publicKey = devices.keyOf(id)
          if (publicKey === undefined) return { refused: "unknown" }
          const verdict = devices.admitKey(id, origin)
          return refusedWords(verdict) ?? { publicKey }
        },
        signIn: (request) => {
          const answer = devices.signInKey(request, origin, this.codes)
          if ("device" in answer) return { ok: true }
          // The library's answer has no word of its own for a full runner: the person reads why.
          return answer.refused === "full"
            ? {
                refused: "refused",
                words: `This computer has ${maxDevices} devices; sign one out first.`,
              }
            : { refused: answer.refused }
        },
        // The app a phone loads isn't served over the tunnel yet.
        manifest: () => {
          throw new Error("This computer has no app to serve.")
        },
        file: () => undefined,
        signOut: (id) => void devices.signOutKey(id),
      },
      onEvent: (event) => this.event(event),
    })
  }

  /** A wire connection, served as every client is, its device's key proof checked in `verify`. */
  private serve(connection: LinkWireConnection, origin: string): void {
    const sessions = this.options.sessions()
    if (sessions === undefined) return connection.close(1001, "starting")
    const { devices } = this.options
    serveChannel(sessions, connection.channel, {
      origin,
      maxCalls: 32,
      terminate: () => connection.close(),
      verify: (token): Verdict => {
        // Unknown input answers false, and the tunnel never answers the owner (`true`).
        const proof =
          token === undefined ? null : connection.checkToken(token, (id) => devices.keyOf(id))
        if (proof === null) return false
        const verdict = devices.admitKey(proof.deviceId, origin)
        if (typeof verdict !== "object" || !("device" in verdict)) return verdict
        return connection.bind(proof) ? verdict : { refused: "device-limit" }
      },
    })
  }

  private event(event: LinkHostEvent): void {
    // A phone's connection that ended other than by a plain close says why, as no other log can:
    // the relay is blind to the channel.
    if (event.type === "closed" && event.code !== 1000)
      this.log.info("tunnel.closed", "A phone's tunnel connection ended.", {
        data: { code: event.code, reason: event.reason, by: event.by },
      })
    if (event.type === "dial-failed")
      this.log.info("tunnel.dial-failed", "A data socket to the relay failed.", { data: event })
    if (event.type === "relay-limits")
      this.problem = "This relay's limits are too tight for Novadeck."
    if (event.type === "relay-limits" && event.cap < minCap)
      this.log.warn("tunnel.limits", "The relay's limits are too tight.", { data: event })
    // A pair closed with 4007 says nothing of the relay by itself (the far side may have sent
    // it): a check does.
    if (event.type === "closed" && event.code === 4007) void this.checkState()
  }
}

// A device's refusal as the library's words, or none for one admitted.
const refusedWords = (
  verdict: Verdict,
): { readonly refused: "refused"; readonly words: string } | undefined => {
  if (typeof verdict === "object" && "device" in verdict) return undefined
  if (typeof verdict === "object" && "refused" in verdict)
    return {
      refused: "refused",
      words:
        verdict.refused === "revoked"
          ? "This phone was signed out of the computer. Pair it again."
          : verdict.refused === "expired"
            ? "This phone's sign-in expired. Pair it again."
            : verdict.refused,
    }
  return { refused: "refused", words: "This computer doesn't know this phone. Pair it again." }
}

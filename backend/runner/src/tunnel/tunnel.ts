// The tunnel on the host (architecture/tunnel-design.md, §5): a phone reaches this computer from
// anywhere through a blind relay, end to end encrypted. The runner keeps one control socket to the
// relay (`/v1/host`). Its slot key signs the request and the installed control confirms admission
// before pairing. On each `open` the channel library dials a data socket, runs the Noise responder
// and hands back a wire connection, served as every client is (`serveChannel`), with the device's key
// proof checked in `verify`, or a bootstrap connection, which signs a phone in and gives it the
// app. Contract 1 (the relay protocol) is novadeck-link's PROTOCOL.md; the library's API is its
// client/API.md.
import { randomBytes } from "node:crypto"

import type { Log } from "@novadeck/log"
import {
  maxDevices,
  pageOrigin,
  type RelayAddress,
  tunnelInviteSince,
  type TunnelInviteRefusal,
  type RunnerRef,
  type TunnelBinding,
  type TunnelChange,
  type TunnelInvite,
  type TunnelLibrary,
  type TunnelReason,
  type TunnelRelayState,
  type TunnelSettings,
  type TunnelStatus,
} from "@novadeck/protocol"
import type { Channel } from "@novadeck/wire"
import {
  serveChannel,
  serveLink,
  type Session,
  type Sessions,
  type Verdict,
} from "@novadeck/wire/server"
import { WebSocket } from "ws"
import { z } from "zod"

import { readCredential } from "../devices/credential.js"
import type { Devices } from "../devices/devices.js"
import { SignIns } from "../devices/sign-in.js"
import { DomainError } from "../errors.js"
import type { Links } from "../links/links.js"
import { logs } from "../log.js"
import type { Refused } from "./build.js"
import {
  defaultRelay,
  hostKeyOf,
  newKeys,
  pairingLink,
  slotKeyOf,
  slotOf,
  slotPlace,
  type KeyPair,
  type RelayLayout,
  type SlotPlace,
} from "./keys.js"
import type {
  Link,
  LinkHost,
  LinkHostEvent,
  LinkPinSet,
  LinkWebSocket,
  LinkWireConnection,
} from "./link.js"
import { TunnelPage } from "./page.js"
import { readPeerToken } from "./peer.js"
import type { TunnelRecord, TunnelRecords } from "./records.js"
import { SignedPage, type Held } from "./signed.js"
import { relaySocket, type TunnelSocket } from "./socket.js"

export { relaySocket, type TunnelSocket } from "./socket.js"

/**
 * What `/version` and `/v1/state` say of the relay (contract 1, §1.10), as far as the tunnel reads
 * it. Checked, never cast: an answer of another shape is a relay that didn't answer.
 */
const relayVersion = z.object({
  relay: z.string().optional(),
  protocols: z.array(z.string()).optional(),
  maxHosts: z.unknown().optional(),
  mode: z.string().max(64).optional(),
  layout: z.string().max(64).optional(),
  /** In the single layout, the slot it's bound to, or null for none. */
  slot: z.string().max(64).nullable().optional(),
  channels: z.array(z.number().int().min(1).max(65535)).optional(),
  drained: z.boolean().optional(),
  configured: z.boolean().optional(),
  time: z.number().positive().optional(),
})
type RelayVersion = z.infer<typeof relayVersion>
type Discovery = "v1" | "update-relay" | "denied" | undefined

const selectProtocol = ({ relay, protocols, channels, maxHosts }: RelayVersion): Discovery => {
  if (
    relay !== "novadeck-link" ||
    !protocols?.length ||
    !channels?.length ||
    protocols.some((value) => !/^[a-z][1-9][0-9]*$/.test(value)) ||
    new Set(protocols).size !== protocols.length ||
    new Set(channels).size !== channels.length
  )
    return undefined
  if (!protocols.includes("v1")) return "update-relay"
  if (typeof maxHosts !== "number" || !Number.isInteger(maxHosts) || maxHosts < 1 || maxHosts > 65)
    return undefined
  return "v1"
}

export type PoolHost = {
  hostingChanged(): void
  updateRequired(): string | undefined
  multiple?(): boolean
  pins(device: string): LinkPinSet | undefined
  admitted(record: TunnelRecord, origin: string, layout: RelayLayout | undefined): void
  edited(previous: TunnelRecord, relayChanged: boolean): void
  issuer(): Promise<RunnerRef | null>
  canForget(): boolean
  canHost(): boolean
  removal(): TunnelStatus["removal"]
}

export type TunnelOptions = {
  readonly runnerId: string
  readonly records: Pick<
    TunnelRecords,
    | "admitted"
    | "automatic"
    | "control"
    | "get"
    | "keys"
    | "manage"
    | "manual"
    | "rotation"
    | "set"
    | "started"
  >
  readonly devices: Pick<
    Devices,
    | "keyOf"
    | "admitKey"
    | "seenKey"
    | "signInKey"
    | "signOutKey"
    | "revokeKeys"
    | "onEnded"
    | "list"
    | "verify"
  >
  /**
   * The machines linked to this computer, which come in here too: what a link's credential or an
   * invite proves, one that proved itself, and each link's session as it opens.
   */
  readonly links?: () =>
    | (Pick<Links, "verify" | "arrived"> & { came(session: Session): void })
    | undefined
  /** The runner's sessions, which wire connections are served to; given once they exist. */
  readonly sessions: () => Sessions | undefined
  /** The channel library's host role; none where the runner doesn't have it. */
  readonly link: () => Promise<Link | undefined>
  /** The web build phones load over the tunnel (`page.manifest`, `page.file`); none serves none. */
  readonly web?: string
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
  /** How the relay's `/version` and `/v1/state` are read; the global fetch by default. */
  readonly fetch?: typeof fetch
}

// How often the control socket says it's alive (contract 1, §1.4).
const pingMs = 30_000
// How often the relay's state is checked (design §3, "Draining"), and while paused.
const stateMs = 10 * 60_000
const pausedStateMs = 60_000
// After a 4007 on admission: retry every 5 minutes, with jitter.
const pausedRetryMs = 5 * 60_000
// A `4004 replaced` (another copy of this computer took the slot), a `503 new-slots` (the relay
// takes no new computers for now) or a denied slot: back off an hour.
const hourMs = 60 * 60_000
// A slot the relay's operator turned away (`DENY_SLOTS`, contract 1, §1.12): `403 denied` on any
// request, `4003 denied` on a socket. Another relay, or Forget's new slot, is the way on.
const deniedWords =
  "The relay's operator turned this computer away. Retrying in an hour; another relay, or Forget paired devices for a new address, works now."
// The longest problem `tunnel.status` says, in characters.
const maxProblem = 512
// Pairing codes good at once: a new one ends the one before it, unspent or not, so a link someone
// else saw stops working once the person makes another (or the CLI's `tunnel invite` does).
const liveCodes = 1
// The most connections one linked machine's credential holds at once, its windows' together: they
// share the relay's places with phones.
const peerConnections = 8
// How long `watch` gathers changes before it tells them.
const watchMs = 100

/** Why the tunnel isn't connected (or what it lacks), and how `problem` says it. */
type Issue = TunnelReason | "slot-full"
type Trouble = { readonly reason: Issue; readonly words: string }

// The words of each kind, where nothing more particular is said.
const troubleWords: Readonly<Record<Issue, string>> = {
  "machines-off": "Machines is off. Turn it on in Preferences > Machines.",
  "no-library": "This build of Novadeck can't reach a relay.",
  "bad-address": "The relay's address isn't one Novadeck can use.",
  unreachable: "Novadeck can't reach the relay.",
  reconnecting: "Reconnecting to the relay.",
  clock: "This computer's clock is off from the relay's.",
  unconfigured: "Finish setting up the relay.",
  secret: "The relay refused this computer's secret. Check it in Preferences.",
  paused: "The relay is paused.",
  full: "The relay takes no new computers for now. Retrying in an hour.",
  "slot-full":
    "This slot has as many computers connected as the relay allows. Retrying in an hour.",
  "other-computer": "This relay serves another computer.",
  replaced: "Another copy of this computer took its place on the relay. Retrying in an hour.",
  "update-novadeck": "Update Novadeck on this computer to pair phones through this relay.",
  "update-relay": "This relay needs an update before phones can pair through it.",
  limits: "This relay's limits are too tight for Novadeck.",
  refused: "The relay refused this computer.",
}

// The same, where it is another computer that can't come in, not a phone.
const linkWords: Partial<Record<Issue, string>> = {
  unreachable: "Novadeck can't reach the relay. Check this computer's connection and try again.",
  "no-library": "This build of Novadeck can't link through a relay.",
  "update-relay": "This relay needs an update before computers can link through it.",
  full: "The relay takes no new computers for now. Try again later.",
  "slot-full": "The relay has no room for this computer now. Try again later.",
}
const linkTrouble = (trouble: Trouble): DomainError =>
  new DomainError("CONFLICT", linkWords[trouble.reason] ?? trouble.words)

const trouble = (reason: Issue, words = troubleWords[reason]): Trouble => ({
  reason,
  words: words.slice(0, maxProblem),
})
// A refused secret: retry from 30 s, doubling to 5 minutes.
const secretRetryMs = [30_000, 60_000, 120_000, 240_000, 300_000] as const
// The smallest unacked cap a relay may name (contract 1, §1.7).
const minCap = 2.5 * 1024 * 1024
// How long a read of the relay waits.
const readMs = 10_000
// A control socket the relay hasn't answered for two pings and a margin is gone (a laptop that
// slept, a network that changed), however long TCP takes to say so.
const silentMs = 2 * pingMs + 5_000
// An admission that lasted this long starts the backoff over; a shorter one keeps it growing.
const steadyMs = 60_000
// The furthest the relay's clock is taken from this computer's. Past it, the relay's word isn't
// taken, and an admission it refuses for the clock says this computer's clock is off: a relay
// that answered once with a time far ahead (a former operator, a moment's compromise) could
// otherwise have this computer sign admissions to replay later.
const maxSkewMs = 5 * 60_000
// The most of a relay's `/version` or `/v1/state` answer the runner reads: a few hundred bytes.
const maxAnswerBytes = 16 * 1024
// The host's own rate on `open` (design §3, "Rates"): twice the relay's per slot (4 a second, a
// burst of 8), so a queue the relay drains at its rate, bunched by the network, still fits. An
// `open` past it is answered `busy`.
const openRate = 8
const openBurst = 16
// The wait a relay's 4006 may name (`retry=<s>`), in seconds: at least 1, at most 5 minutes.
const minRetry = 1
const maxRetry = 300
// A pair token: 32 random bytes in base64url (contract 1, §1.4). Anything else isn't one, and never
// goes into a request header.
const pairToken = /^[\w-]{43}$/

/** The wire's backoff, plus or minus half of it (design §5). */
const backoff = (attempt: number): number => {
  const base = Math.min(250 * 2 ** attempt, 30_000)
  return Math.round(base * (0.5 + Math.random()))
}

/** A reset drops a slot at once: wait a random 0.5–3 s before reconnecting. */
const resetWait = (): number => 500 + Math.round(Math.random() * 2_500)

/**
 * A relay's JSON answer, read up to `maxAnswerBytes` and checked against `relayVersion`; undefined
 * for a longer one, or one of another shape.
 */
const relayAnswer = async (response: Response): Promise<RelayVersion | undefined> => {
  if (Number(response.headers.get("content-length")) > maxAnswerBytes) {
    await response.body?.cancel()
    return undefined
  }
  const reader = response.body?.getReader()
  if (reader === undefined) return undefined
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    // eslint-disable-next-line no-await-in-loop -- The body arrives a chunk at a time.
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxAnswerBytes) {
      reader.cancel().catch(() => {})
      return undefined
    }
    chunks.push(value)
  }
  let json: unknown
  try {
    json = JSON.parse(Buffer.concat(chunks).toString("utf8"))
  } catch {
    return undefined
  }
  const parsed = relayVersion.safeParse(json)
  return parsed.success ? parsed.data : undefined
}

/**
 * The tunnel: the person's setting (on or off, the relay, an owner-mode secret), the host keys,
 * the control socket and the phones' connections.
 */
/** An invite made across a Forget, a relay change or off. */
const changed = (): DomainError =>
  new DomainError("CONFLICT", "The tunnel changed meanwhile. Try again.")

export class Tunnel {
  private readonly log: Log
  private readonly now: () => number
  private readonly socket: TunnelSocket
  private readonly fetch: typeof fetch
  // New per run, so a copied store's runner is another instance (contract 1, §1.4).
  private instance: { slot: string; bytes: Uint8Array } | undefined
  private sharingVersion: { url: string; protocol: Discovery } | undefined
  private sharingRead: Promise<void> | undefined
  private sharingCheck: { relay: string; slot: string; at: number } | undefined
  private admittedSlot: string | undefined
  private admission = 0
  private pairingEpoch: string | undefined
  // The unspent pairing code, the newest (`liveCodes`): this slot's and relay's only, cleared by
  // Forget and a relay change.
  private codes: SignIns
  private control: WebSocket | undefined
  // What `status` reads of the relay and the control socket, each set through its accessor
  // below, which tells `watch` of the change.
  private readonly shown: {
    admitted: boolean
    relayState: TunnelRelayState
    mode: "open" | "owner" | null
    problem: Trouble | undefined
    channels: readonly number[] | undefined
    binding: TunnelBinding | null
  } = {
    admitted: false,
    relayState: "unknown",
    mode: null,
    problem: undefined,
    channels: undefined,
    binding: null,
  }
  private host: LinkHost | undefined
  private hostFor: string | undefined
  // How the relay the person set lays out its slots, once read: Novadeck's is known.
  private layout: { readonly relay: string; readonly value: RelayLayout } | undefined
  // In the single layout: the slot the relay last said it's bound to (null for none), and whom
  // that makes it bound to.
  private boundSlot: string | null | undefined
  // The relay's clock less this computer's, in ms.
  private offset = 0
  private attempt = 0
  private secretAttempt = 0
  // The secret this relay last admitted, tried after the person's newer one until that's taken.
  private admittedSecret: string | undefined
  // Each stop starts a new run: an await, a timer or a socket of an older run does nothing.
  private run = 0
  // Control sockets dialled and not yet admitted or refused.
  private readonly opening = new Set<WebSocket>()
  // Waiting for a check of the relay's state to say it's back (paused or unconfigured).
  private parked = false
  // The relay's operator turned this slot away (`deniedWords`): parked, its state read hourly.
  private denied = false
  private admittedAt = 0
  private heardAt = 0
  // The `open`s the host's own rate has left, and when it was last counted.
  private opens = openBurst
  private opensAt = 0
  // The host's bootstrap connections open now, by id: their devices are seen once bound.
  private readonly bootstraps = new Set<number>()
  private retry: NodeJS.Timeout | undefined
  private ping: NodeJS.Timeout | undefined
  private check: NodeJS.Timeout | undefined
  private checking: Promise<void> | undefined
  private closed = false
  private readonly undo: () => void
  private readonly page: TunnelPage
  // The same build as its release made it (`page.signed`), and what its folder check last found
  // wrong, in words for the person.
  private readonly signedPage: SignedPage
  private damaged: Trouble | undefined
  // Settled once the library is loaded, or found missing.
  private readonly loaded: Promise<void>
  // The channel library, once loaded: null where this build has none.
  private library: Link | null | undefined
  // Told on each change of what `status` says, gathered for `watchMs` (`watch`).
  private readonly pairings = new Set<Session>()
  // How many connections each linked machine's credential holds here.
  private readonly held = new Map<string, number>()
  private automaticEdit = false
  private idleCheck: NodeJS.Timeout | undefined
  private readonly watchers = new Set<() => void>()
  private telling: NodeJS.Timeout | undefined

  private get admitted(): boolean {
    return this.shown.admitted
  }
  private set admitted(value: boolean) {
    this.shown.admitted = value
    this.changed()
  }
  private get relayState(): TunnelRelayState {
    return this.shown.relayState
  }
  private set relayState(value: TunnelRelayState) {
    this.shown.relayState = value
    this.changed()
  }
  private get mode(): "open" | "owner" | null {
    return this.shown.mode
  }
  private set mode(value: "open" | "owner" | null) {
    this.shown.mode = value
    this.changed()
  }
  private get problem(): Trouble | undefined {
    return this.shown.problem
  }
  private set problem(value: Trouble | undefined) {
    this.shown.problem = value
    this.changed()
  }
  private get channels(): readonly number[] | undefined {
    return this.shown.channels
  }
  private set channels(value: readonly number[] | undefined) {
    this.shown.channels = value
    this.changed()
  }
  private get binding(): TunnelBinding | null {
    return this.shown.binding
  }
  private set binding(value: TunnelBinding | null) {
    this.shown.binding = value
    this.changed()
  }

  private pool?: PoolHost
  private fenced = false
  private uncertain = false

  attachPool(pool: PoolHost): void {
    this.pool = pool
  }

  fence(uncertain = false): void {
    this.fenced = true
    this.codes = new SignIns(this.now, liveCodes)
    this.host?.fencePins()
    if (uncertain) {
      this.uncertain = true
      this.stop("off")
    }
    this.changed()
  }

  resume(): void {
    this.fenced = false
    if (this.uncertain) {
      this.uncertain = false
      if (this.allowed()) this.start()
    }
    this.host?.resumePins()
    this.changed()
  }

  refreshPins(device?: string): void {
    this.checkIdle()
    if (!this.fenced) this.host?.refreshPins(device)
    this.changed()
  }

  /** Restart on a committed replacement only, after SQLite has installed its keys. */
  reload(): void {
    this.stop("off")
    this.admittedSecret = undefined
    this.binding = null
    this.boundSlot = undefined
    this.codes = new SignIns(this.now, liveCodes)
    if (this.allowed()) this.start()
    this.changed()
  }

  hosting(): "pending" | "ready" | "update-relay" | "slot-full" {
    if (!this.allowed() || this.fenced) return "pending"
    const reason = this.problem?.reason ?? (this.library && this.unshared(this.library)?.reason)
    if (reason === "slot-full" || reason === "update-relay") return reason
    return this.confirmed() && this.library && !reason ? "ready" : "pending"
  }

  /** A configured tunnel needs relay discovery for sharing even while its host is off. */
  sharing(): "pending" | "ready" | "update-relay" {
    const record = this.options.records.get()
    if (!record) return "ready"
    const place = this.place(record)
    if (!place || this.sharingVersion?.url !== place.versionUrl) return "pending"
    const protocol = this.sharingVersion.protocol
    return protocol === "v1" ? "ready" : protocol === "update-relay" ? protocol : "pending"
  }

  /** Demand-driven discovery for a new admission, including a configured tunnel left off.
   * A legacy answer beside a live host schedules a fresh admission on the backoff. */
  checkSharing(): Promise<void> {
    this.sharingRead ??= (async () => {
      const record = this.options.records.get()
      if (this.closed || !record) return
      const relay = this.relayOf(record)
      const slot = this.slot(record)
      const previous = this.sharingCheck
      if (
        previous?.relay === relay &&
        previous.slot === slot &&
        this.now() >= previous.at &&
        this.now() - previous.at < 60_000
      )
        return
      this.sharingCheck = { relay, slot, at: this.now() }
      const run = this.run
      const control = this.control
      const current = () => {
        const kept = this.options.records.get()
        return (
          !this.closed &&
          run === this.run &&
          control === this.control &&
          kept !== undefined &&
          this.relayOf(kept) === relay &&
          this.slot(kept) === slot
        )
      }
      if (!(await this.resolveLayout(record)) || !current()) return
      const place = this.place(record)
      if (place) await this.readVersion(place, current)
    })().finally(() => {
      this.sharingRead = undefined
    })
    return this.sharingRead
  }

  /** A v1 path can land on an old front during a rollout. Bypass the sharing cache,
   * but let simultaneous data and state failures share the same discovery. */
  private missingPath(): Promise<void> {
    this.sharingCheck = undefined
    return this.checkSharing()
  }

  private sharedVersion(place: SlotPlace, protocol: Discovery): void {
    const previous = this.sharing()
    this.sharingVersion = { url: place.versionUrl, protocol }
    const record = this.options.records.get()
    if (record)
      this.sharingCheck = { relay: this.relayOf(record), slot: this.slot(record), at: this.now() }
    if (this.sharing() !== previous) this.changed()
  }

  confirmed(): boolean {
    const record = this.options.records.get()
    return (
      !this.fenced &&
      this.admitted &&
      this.control?.readyState === WebSocket.OPEN &&
      this.problem?.reason !== "secret" &&
      record !== undefined &&
      (record.secret ?? undefined) === this.admittedSecret &&
      this.pairingEpoch !== undefined &&
      this.pairingEpoch === record.epoch
    )
  }

  constructor(private readonly options: TunnelOptions) {
    this.log = options.log ?? logs.for("tunnel")
    this.now = options.now ?? Date.now
    this.socket = options.socket ?? relaySocket
    this.fetch = options.fetch ?? fetch
    this.codes = new SignIns(this.now, liveCodes)
    this.page = new TunnelPage(options.web)
    this.signedPage = new SignedPage(options.web)
    // Revoking a device, by any path, ends its tunnel connections.
    // A replaced device's other tabs read 4008 replaced, as the library closes the one its new
    // key named (client/API.md); the rest 4002, revoked or signed out.
    this.undo = options.devices.onEnded((device, why) => {
      // Keep the old control and host alive long enough to authenticate moved on
      // every bound channel, with pairing codes and unsent pin views already fenced.
      if (why === "moved") this.fence()
      this.host?.closeDevice(device, why === "replaced" ? 4008 : 4002, why)
      // Wait until replacement devices and shared transactions have committed.
      this.checkIdle()
      this.changed()
    })
    // Loaded at once, so whether this build can open the tunnel is known with it off.
    this.loaded = options.link().then(
      (link) => {
        this.library = link ?? null
        this.changed()
      },
      () => {
        this.library = null
        this.changed()
      },
    )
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
   * signs out the old one's phones once it admits this computer, and clears unspent links; a new
   * secret is tried first, the old one kept until it's admitted. `rebind` takes a relay that
   * serves one computer at a time over from whichever it serves, from the next admission on.
   */
  set(change: TunnelChange): TunnelSettings {
    if (this.fenced) throw changed()
    const wasAutomatic = this.options.records.automatic()
    const was = this.options.records.get()
    // A committed adopter may still be waiting for the admitted slot seed.
    // A settings edit must never allocate a competing local slot meanwhile.
    if (!was && this.pool?.canHost() === false) throw changed()
    if (change.rebind === true && !(change.enabled ?? was?.enabled ?? false))
      throw new DomainError(
        "CONFLICT",
        "Start pairing in Preferences > Machines or run novadeck-server tunnel on first.",
      )
    const relayAfter = change.relay === undefined ? was?.relay : change.relay
    if (change.rebind === true && this.layoutOf(relayAfter ?? this.defaultRelay) === "wildcard")
      throw new DomainError(
        "CONFLICT",
        "This relay gives each computer its own address: there's nothing to take over.",
      )
    if (change.relay != null && slotPlace(change.relay, "a".repeat(26)) === undefined)
      throw new DomainError("CONFLICT", "That relay address isn't one: give its https:// address.")
    const { records } = this.options
    if (records.get() === undefined) records.keys(newKeys(), this.now())
    const before = records.get()!
    const relayChanged =
      change.relay !== undefined &&
      (change.relay ?? this.defaultRelay) !== (before.relay ?? this.defaultRelay)
    // A secret forgotten is gone, the one the relay last admitted too: never sent again.
    if (change.secret === null) this.admittedSecret = undefined
    if (relayChanged) {
      this.codes = new SignIns(this.now, liveCodes)
      // One relay's secret is never sent to another, nor what it serves read as the new one's.
      this.admittedSecret = undefined
      this.boundSlot = undefined
      this.binding = null
    }
    records.set(
      {
        ...(change.relay !== undefined && { relay: change.relay }),
        // A relay's secret is its own, kept with the relay it's for: a change of relay forgets it,
        // unless it sets the new one's.
        ...(change.secret !== undefined
          ? {
              secret: change.secret,
              secretRelay: change.secret === null ? null : (relayAfter ?? this.defaultRelay),
            }
          : relayChanged && before.secret !== null && { secret: null, secretRelay: null }),
        ...(change.enabled !== undefined && { enabled: change.enabled }),
        // Asked for: kept until the relay admits it, whichever it then serves. A takeover asked of
        // one relay is never carried to another.
        ...(change.rebind === true
          ? { rebind: { from: null } }
          : relayChanged && before.rebind !== null && { rebind: null }),
      },
      change.enabled === true ? { at: this.now(), runner: this.options.runnerId } : undefined,
      { now: this.now(), relayChanged },
    )
    if (change.enabled !== undefined && !this.automaticEdit) this.options.records.control()
    const after = records.get()!
    this.pool?.edited(before, relayChanged)
    // Turned on: the folder check, read afresh, so an install whose files have changed is said
    // here and now, not first by a phone that can't load it.
    if (after.enabled && !before.enabled) void this.checkPage({ fresh: true })
    if (!after.enabled) this.damaged = undefined
    if (!after.enabled) this.stop("off")
    else if (
      relayChanged ||
      !before.enabled ||
      change.rebind === true ||
      (change.enabled === true && wasAutomatic && !this.automaticEdit && !this.control)
    )
      this.restart()
    // A new secret readmits beside the current connection, which stays until it is admitted.
    else if (change.secret !== undefined && change.secret !== before.secret) void this.admit()
    this.changed()
    return this.settings()
  }

  /** A session owns at most one pairing dialog. Closing it releases only its own hold. */
  pairing(session: Session, active: boolean): void {
    if (active) {
      if (session.closed) throw new DomainError("FORBIDDEN", "The pairing session ended.")
      if (this.fenced) throw changed()
      const held = this.pairings.has(session)
      const automatic = this.options.records.automatic()
      const manual = this.options.records.manual()
      this.pairings.add(session)
      try {
        if (!this.options.records.get()?.enabled) {
          this.options.records.manage(true)
          this.automaticEdit = true
          try {
            this.set({ enabled: true })
          } finally {
            this.automaticEdit = false
          }
        } else if (automatic && !this.control && this.retry === undefined) this.restart()
      } catch (error) {
        if (!held) this.pairings.delete(session)
        try {
          if (manual) this.options.records.control()
          else this.options.records.manage(automatic)
        } catch (err) {
          this.log.warn("tunnel.pairing", "Could not restore pairing ownership.", { err })
        }
        throw error
      }
    } else {
      this.pairings.delete(session)
      this.checkIdle()
    }
  }

  /** Release a pairing dialog whose window or connection went away. */
  release(session: Session): void {
    if (this.pairings.delete(session)) this.checkIdle()
  }

  private checkIdle(): void {
    if (this.closed || this.idleCheck !== undefined) return
    this.idleCheck = setTimeout(() => {
      this.idleCheck = undefined
      if (!this.options.records.automatic()) return
      if (this.automaticallyIdle()) {
        // Enabled is shared by a pool. An idle member stops its transport without
        // switching off another member's pairing dialog. A standalone runner can turn off.
        if (this.options.records.get()?.enabled && !this.pool?.multiple?.()) {
          this.automaticEdit = true
          try {
            this.set({ enabled: false })
          } catch (err) {
            this.log.warn("tunnel.idle", "Could not stop the unused relay connection.", { err })
          } finally {
            this.automaticEdit = false
          }
        } else this.stop("off")
      } else if (
        this.options.records.get()?.enabled &&
        !this.control &&
        this.retry === undefined &&
        this.allowed()
      )
        this.restart()
    }, 0)
    this.idleCheck.unref()
  }

  private automaticallyIdle(): boolean {
    return (
      !!this.options.records.automatic() &&
      this.pairings.size === 0 &&
      !this.options.devices
        .list()
        .some((device) => this.options.devices.keyOf(device.id) !== undefined)
    )
  }

  // ---- Linked machines ------------------------------------------------------------------------

  /** The place this computer serves, while the tunnel is on there, and whether the relay took it. */
  serving():
    | (Pick<TunnelRecord, "slotKey" | "hostKey"> & {
        readonly relay: string
        readonly admitted: boolean
      })
    | undefined {
    const record = this.options.records.get()
    if (this.closed || !record?.enabled || this.automaticallyIdle() || !this.allowed())
      return undefined
    const { slotKey, hostKey } = record
    return { relay: this.relayOf(record), slotKey, hostKey, admitted: this.admitted }
  }

  /** The relay the person chose, and their secret for it. */
  chosen(): { readonly relay: string; readonly secret: string | null } {
    const record = this.options.records.get()
    const relay = record === undefined ? this.defaultRelay : this.relayOf(record)
    return { relay, secret: record?.secretRelay === relay ? record.secret : null }
  }

  /** This computer's own keys on its relay, made where it has none yet, and a rebind still due. */
  keys(): Pick<TunnelRecord, "slotKey" | "hostKey" | "rebind"> {
    const { records } = this.options
    if (this.fenced || this.pool?.canHost() === false) throw changed()
    if (records.get() === undefined) records.keys(newKeys(), this.now())
    return records.get()!
  }

  /** Tells `listener` of changes, gathered, until what it returns is called. */
  onChange(listener: () => void): () => void {
    this.watchers.add(listener)
    return () => void this.watchers.delete(listener)
  }

  /** How the relay lays out its slots, read where it isn't known. */
  async readLayout(): Promise<RelayLayout> {
    const record = this.options.records.get()
    if (record !== undefined && (await this.resolveLayout(record)))
      return this.layoutOf(this.relayOf(record))!
    throw linkTrouble(trouble("unreachable"))
  }

  /** This computer's address on the relay, once the relay admits it. */
  async address(signal: AbortSignal): Promise<RelayAddress> {
    await this.loaded
    if (!this.library?.checkPeer) throw linkTrouble(trouble("no-library"))
    while (!this.admitted) {
      const { problem } = this
      const passing =
        problem === undefined ||
        problem.reason === "unreachable" ||
        problem.reason === "reconnecting"
      if (!passing || signal.aborted || this.closed)
        throw linkTrouble(problem ?? trouble("unreachable"))
      // eslint-disable-next-line no-await-in-loop -- Each change waits for the one before.
      await new Promise<void>((resolve) => {
        const wake = () => {
          off()
          signal.removeEventListener("abort", wake)
          resolve()
        }
        const off = this.onChange(wake)
        signal.addEventListener("abort", wake, { once: true })
      })
    }
    // The channel versions a relay names are its phone page's, which no linked computer loads.
    const record = this.options.records.get()
    const place = record && this.place(record)
    if (record === undefined || place === undefined) throw changed()
    return {
      origin: place.origin,
      slot: this.slot(record),
      hostKey: Buffer.from(hostKeyOf(record.hostKey).publicKey).toString("base64url"),
    }
  }

  // Another computer's connection, of the machine or window its credential names: one past the
  // most a credential may hold is refused.
  private peer(
    connection: LinkWireConnection,
    token: string | undefined,
    check: (credential: string) => Verdict,
  ): Verdict {
    const verdict = peerVerdict(
      this.library?.checkPeer,
      connection,
      token,
      check,
      (who) => (this.held.get(who) ?? 0) < peerConnections,
    )
    const who = holderOf(verdict)
    if (who === undefined) return verdict
    this.held.set(who, (this.held.get(who) ?? 0) + 1)
    void connection.channel.closed.then(() => {
      const left = this.held.get(who)! - 1
      if (left > 0) this.held.set(who, left)
      else this.held.delete(who)
    })
    return verdict
  }

  /** Starts the tunnel where the person left it on. */
  start(): void {
    this.checkIdle()
    // Off too, so the settings never say a secret is kept for a relay it isn't.
    this.bindSecret()
    const record = this.options.records.get()
    if (record !== undefined) {
      const wildcard = slotPlace(this.relayOf(record), this.slot(record), "wildcard")
      this.options.records.started(this.options.runnerId, wildcard?.origin)
    }
    if (record?.enabled === true && !this.automaticallyIdle()) {
      this.restart()
      // Not the folder check, which reads every file: a look at what is there (./signed.ts),
      // which sees an install an update left without a file, or with another in its place.
      void this.lookAtPage()
    }
    this.changed()
  }

  // ---- Pairing ----------------------------------------------------------------------------------

  /**
   * A pairing link: one use, ten minutes, this slot and relay. Read fresh from the relay first, so
   * a paused relay, or one whose loader shares no channel version with this runner, makes none.
   */
  async invite(caller?: Session): Promise<TunnelInvite> {
    const principal = caller?.principal
    const revision = caller?.callerRevision
    const check = () => {
      if (this.fenced) throw changed()
      if (
        caller &&
        (caller.closed ||
          !caller.authenticated ||
          caller.principal !== principal ||
          caller.callerRevision !== revision)
      )
        throw new DomainError("FORBIDDEN", "The pairing session changed.")
    }
    try {
      check()
      return await this.issue(check)
    } catch (error) {
      check()
      if (!(error instanceof DomainError) || error.code !== "CONFLICT") throw error
      const issuer = (await this.pool?.issuer()) ?? null
      check()
      const words = issuer ? error.message + " Try " + issuer.name + " instead." : error.message
      if (revision === undefined || revision < tunnelInviteSince)
        throw issuer ? new DomainError("CONFLICT", words) : error
      const why =
        this.problem?.reason ?? (this.library ? this.unshared(this.library)?.reason : undefined)
      const reason: TunnelInviteRefusal =
        why === "slot-full" || why === "update-relay"
          ? why
          : why === "update-novadeck" || why === "no-library"
            ? "outdated"
            : !this.admitted
              ? "not-admitted"
              : "unavailable"
      throw new DomainError("TUNNEL_UNAVAILABLE", words, { reason, issuer })
    }
  }

  private async issue(check: () => void): Promise<TunnelInvite> {
    const record = this.options.records.get()
    if (record?.enabled !== true || this.automaticallyIdle())
      throw new DomainError(
        "CONFLICT",
        "Start pairing in Preferences > Machines or run novadeck-server tunnel on first.",
      )
    if (!this.allowed()) throw new DomainError("CONFLICT", troubleWords["machines-off"])
    if (!this.admitted && this.binding === "other")
      throw new DomainError("CONFLICT", "This relay serves another computer.")
    if (!this.admitted)
      throw new DomainError(
        "CONFLICT",
        this.problem?.reason === "update-relay" || this.problem?.reason === "slot-full"
          ? this.problem.words
          : "Novadeck isn't connected to the relay yet.",
      )
    const control = this.control
    // A Forget, a relay change or off while it reads: no link for keys or a relay gone.
    const run = this.run
    const link = await this.options.link()
    if (run !== this.run) throw changed()
    if (link === undefined)
      throw new DomainError("CONFLICT", "This build of Novadeck can't pair a phone.")
    const place = (await this.resolveLayout(record)) ? this.place(record) : undefined
    if (run !== this.run) throw changed()
    if (place === undefined)
      throw new DomainError("CONFLICT", "Novadeck can't reach the relay right now.")
    const selected = await this.readVersion(
      place,
      () => run === this.run && control === this.control,
    )
    check()
    if (
      run !== this.run ||
      !this.admitted ||
      control === undefined ||
      control !== this.control ||
      control.readyState !== WebSocket.OPEN ||
      !this.allowed()
    )
      throw changed()
    if (selected === "denied") throw new DomainError("CONFLICT", deniedWords)
    if (selected === "update-relay") throw new DomainError("CONFLICT", troubleWords["update-relay"])
    if (selected === undefined)
      throw new DomainError("CONFLICT", "Novadeck can't reach the relay right now.")
    const current = this.options.records.get()
    if (
      !current?.enabled ||
      this.slot(current) !== this.slot(record) ||
      this.place(current)?.origin !== place.origin
    )
      throw changed()
    if (
      this.binding === "other" ||
      (this.layoutOf(this.relayOf(current)) === "single" && this.boundSlot !== this.slot(current))
    )
      throw new DomainError("CONFLICT", "This relay serves another computer.")
    if (this.relayState === "paused")
      throw new DomainError("CONFLICT", "The relay is paused. Try again later.")
    if (this.relayState === "unconfigured")
      throw new DomainError("CONFLICT", "Finish setting up the relay first.")
    if (this.relayState === "unknown")
      throw new DomainError("CONFLICT", "Novadeck can't reach the relay right now.")
    // No channel version shared: whichever of the two is older needs the update, as status says.
    const unshared = this.unshared(link)
    if (unshared !== undefined) throw new DomainError("CONFLICT", unshared.words)
    const { code, expiresAt } = this.codes.make(place.origin)
    this.log.info("tunnel.invited", "A pairing link was made.", {
      data: { slot: this.slot(record) },
    })
    return { url: pairingLink(place.origin, hostKeyOf(record.hostKey).publicKey, code), expiresAt }
  }

  /**
   * "Forget every phone": new host keys and so a new slot. Every phone is signed out and its
   * connections end, and unspent links stop working. A relay that serves one computer at a time
   * is moved to the new slot, from the old one. How many phones were signed out.
   */
  forget(): number {
    if (this.fenced || this.pool?.canForget() === false)
      throw new DomainError(
        "CONFLICT",
        "Review which machines will keep access before forgetting phones.",
      )
    const { records, devices } = this.options
    const before = records.get()
    if (before === undefined) return 0
    // Novadeck's relay gives each computer its own address; any other may serve one at a time.
    // A rebind still pending keeps its own `from`: the relay serves that slot still, not the one
    // forgotten in between. Written before the keys change, so a crash between never loses it.
    if (this.relayOf(before) !== defaultRelay && before.rebind === null)
      records.set({ rebind: { from: this.slot(before) } })
    // Never delayed by the relay: the phones go now (tunnel-design.md §1).
    const phones = devices.revokeKeys()
    records.keys(newKeys(), this.now(), this.options.runnerId)
    this.codes = new SignIns(this.now, liveCodes)
    this.pool?.edited(before, true)
    this.log.info("tunnel.forgotten", "Every phone was forgotten, and the slot is new.", {
      data: { phones },
    })
    if (records.get()!.enabled) this.restart()
    else this.stop("forgotten")
    this.checkIdle()
    // A new slot, and no phones.
    this.changed()
    return phones
  }

  /** How the tunnel stands now. */
  status(): TunnelStatus {
    const record = this.options.records.get()
    const place = record === undefined ? undefined : this.place(record)
    const phones =
      place === undefined
        ? 0
        : this.options.devices.list().filter((device) => device.origin === place.origin).length
    const enabled = record?.enabled ?? false
    const library: TunnelLibrary | undefined =
      this.library === undefined ? undefined : this.library === null ? "missing" : "present"
    // Machines off and a build with no library are said with it off too: the person reads
    // them before turning it on. The rest only while it's on.
    const update = this.pool?.updateRequired()
    const problem = update
      ? trouble("update-novadeck", update)
      : !this.allowed()
        ? trouble("machines-off")
        : library === "missing"
          ? trouble("no-library")
          : !enabled
            ? undefined
            : (this.problem ??
              (this.admitted && this.library != null ? this.unshared(this.library) : undefined) ??
              this.damaged)
    return {
      enabled,
      slot: record === undefined ? null : this.slot(record),
      origin: place?.origin ?? null,
      relay: record?.relay ?? this.defaultRelay,
      mode: this.mode,
      connected: this.admitted,
      ...(this.admitted && { relayVersion: "v1" as const }),
      relayState: this.relayState,
      binding:
        place !== undefined && this.layoutOf(this.relayOf(record!)) === "single"
          ? this.binding
          : null,
      ...(problem !== undefined && {
        problem: problem.words,
        reason: problem.reason === "slot-full" ? "full" : problem.reason,
      }),
      ...((this.options.records.rotation?.() === "change-secret" ||
        (this.options.records.rotation?.() && problem?.reason === "secret")) && {
        recovery: "change-secret" as const,
      }),
      ...(this.pool?.removal() && { removal: this.pool.removal()! }),
      ...(problem?.reason === "slot-full" && { capacity: "slot-full" as const }),
      phones,
      ...(library !== undefined && { library }),
    }
  }

  /**
   * How it stands now, then again on each change, gathered for `watchMs`, until `signal` aborts.
   * A change that leaves the status as it was isn't told.
   */
  async *watch(signal: AbortSignal): AsyncGenerator<TunnelStatus> {
    let told = ""
    let wake: (() => void) | undefined
    let due = true
    const watcher = () => {
      due = true
      wake?.()
    }
    const aborted = () => wake?.()
    this.watchers.add(watcher)
    signal.addEventListener("abort", aborted)
    try {
      while (!signal.aborted) {
        if (due) {
          due = false
          const status = this.status()
          const text = JSON.stringify(status)
          if (text !== told) {
            told = text
            yield status
          }
          continue
        }
        // eslint-disable-next-line no-await-in-loop -- Waits for the next change, in turn.
        await new Promise<void>((resolve) => {
          wake = resolve
        })
        wake = undefined
      }
    } finally {
      this.watchers.delete(watcher)
      signal.removeEventListener("abort", aborted)
    }
  }

  /** Tells `watch` that what `status` says may have changed, once per `watchMs`. */
  private changed(): void {
    if (!this.closed) this.pool?.hostingChanged()
    if (this.closed || this.watchers.size === 0 || this.telling !== undefined) return
    this.telling = setTimeout(() => {
      this.telling = undefined
      for (const watcher of this.watchers) watcher()
    }, watchMs)
    this.telling.unref()
  }

  /**
   * Where the relay (once its `/version` is read) shares no channel version with the library that
   * it still accepts, phones can't pair until one of the two is updated. Which one follows the
   * library's own rule for an offer with no overlap (contract 2, "No overlap"): a relay whose every
   * version is older than the oldest it accepts, or that offers none, is the one to update
   * (`update-page`); otherwise this build is (`update-host`).
   */
  private unshared(link: Link): Trouble | undefined {
    const theirs = this.channels?.filter(
      (version): version is number => typeof version === "number" && Number.isFinite(version),
    )
    if (theirs === undefined) return undefined
    // Pool-capable runners serve the channel 2 guest.
    if (theirs.includes(2) && link.oldestSafeVersion <= 2) return undefined
    return theirs.every((version) => version < 2)
      ? trouble("update-relay")
      : trouble("update-novadeck")
  }

  /** Ends every connection while the tunnel may not run (Machines off); `start` brings it back. */
  suspend(): void {
    this.stop("off")
    this.changed()
  }

  /** Ends the tunnel as the runner closes. */
  close(): void {
    this.closed = true
    this.stop("closing")
    this.undo()
    clearTimeout(this.idleCheck)
    this.pairings.clear()
    clearTimeout(this.telling)
    this.telling = undefined
    // Watchers hear it as it last stands, now, as no change is told after this.
    for (const watcher of this.watchers) watcher()
  }

  // ---- The control socket ---------------------------------------------------------------------

  private get defaultRelay(): string {
    return this.options.defaultRelay ?? defaultRelay
  }

  private allowed(): boolean {
    return !this.uncertain && (this.options.allowed?.() ?? true) && (this.pool?.canHost() ?? true)
  }

  private slot(record: TunnelRecord): string {
    return slotOf(slotKeyOf(record.slotKey).publicKey)
  }

  private relayOf(record: TunnelRecord): string {
    return record.relay ?? this.defaultRelay
  }

  /** How the relay at `relay` lays out its slots, where known: Novadeck's always per slot. */
  private layoutOf(relay: string): RelayLayout | undefined {
    if (relay === defaultRelay) return "wildcard"
    return this.layout?.relay === relay ? this.layout.value : undefined
  }

  /** Where this slot lives on the relay; undefined while its layout isn't read yet. */
  private place(record: TunnelRecord): SlotPlace | undefined {
    const relay = this.relayOf(record)
    const layout = this.layoutOf(relay)
    return layout === undefined ? undefined : slotPlace(relay, this.slot(record), layout)
  }

  /**
   * Reads how the relay lays out its slots, where it isn't known: its own address answers
   * `/version` only in the single layout, and `404 not-a-slot` in the wildcard one, which
   * answers on slots' hostnames only (contract 1, §1.2). Whether it's known now.
   */
  private async resolveLayout(record: TunnelRecord): Promise<boolean> {
    const relay = this.relayOf(record)
    if (this.layoutOf(relay) !== undefined) return true
    const own = slotPlace(relay, this.slot(record), "single")
    if (own === undefined) return false
    let value: RelayLayout
    try {
      const response = await this.fetch(own.versionUrl, {
        cache: "no-store",
        // A relay's answer is its own: a redirect would have this computer fetch any address.
        redirect: "error",
        signal: AbortSignal.timeout(readMs),
      })
      // Only the relay's own word: a 404 from anything else (a Worker not deployed yet, a typo)
      // is read again on the next try, never kept as a layout.
      if (
        response.status === 404 &&
        response.headers.get("novadeck-tunnel-reason") === "not-a-slot"
      )
        value = "wildcard"
      else if (response.status !== 200) return false
      else {
        const answer = await relayAnswer(response)
        if (answer === undefined || selectProtocol(answer) === undefined) return false
        value = answer.layout === "wildcard" ? "wildcard" : "single"
      }
    } catch {
      return false
    }
    // The person may have changed the relay meanwhile.
    if (this.relayOf(this.options.records.get() ?? record) === relay) {
      this.layout = { relay, value }
      // The slot's origin and the binding status reads follow from it.
      this.changed()
    }
    return this.layoutOf(relay) !== undefined
  }

  /** Off, forgotten or closing: every connection ends and nothing reconnects. */
  private stop(why: string): void {
    this.run += 1
    this.parked = false
    this.denied = false
    for (const socket of this.opening) socket.terminate()
    this.opening.clear()
    this.clearTimers()
    const control = this.control
    this.control = undefined
    this.codes = new SignIns(this.now, liveCodes)
    this.admitted = false
    control?.close(1000, why)
    // 4000 offline across a restart or the runner's close: the phone waits for this computer at
    // the relay. 1001, after which a page stops (client/API.md), only for an off the person
    // asked for (the tunnel or Machines turned off, Forget).
    this.host?.closeAll(why === "restart" || why === "closing" ? 4000 : 1001, why)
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
    this.bindSecret()
    this.stop("restart")
    this.attempt = 0
    this.secretAttempt = 0
    void this.connect()
  }

  /**
   * Keeps the secret only for the relay it was set for: one for another relay, such as a
   * server's after its `NOVADECK_TUNNEL_URL` changed, is forgotten, never sent, and the person
   * sets that relay's again.
   */
  private bindSecret(): void {
    const { records } = this.options
    const record = records.get()
    if (record === undefined || record.secret === null) return
    if (record.secretRelay !== this.relayOf(record)) {
      records.set({ secret: null, secretRelay: null })
      this.admittedSecret = undefined
      this.log.info("tunnel.secret-forgotten", "The relay's secret was for another relay.")
    }
  }

  private later(ms: number, then: () => void): void {
    clearTimeout(this.retry)
    this.retry = setTimeout(then, ms)
    this.retry.unref()
  }

  /**
   * The connect loop's step. It never rejects: whatever made it throw (a relay's answer, a
   * library's refusal) is logged, and the loop tries again later (`failed`).
   */
  private connect(): Promise<void> {
    const run = this.run
    return this.connecting().catch((error: unknown) => this.failed(error, run))
  }

  private async connecting(): Promise<void> {
    const run = this.run
    const record = this.options.records.get()
    if (this.closed || record?.enabled !== true || this.automaticallyIdle()) return
    if (!this.allowed()) return this.later(pausedStateMs, () => void this.connect())
    if (slotPlace(this.relayOf(record), this.slot(record)) === undefined) {
      this.problem = trouble("bad-address")
      return
    }
    const known = await this.resolveLayout(record)
    if (run !== this.run) return
    const place = known ? this.place(record) : undefined
    if (place === undefined) {
      this.relayState = "unknown"
      this.problem = trouble("unreachable")
      return this.later(backoff(this.attempt++), () => void this.connect())
    }
    // Validate the resolved origin, including the slot prefix only for a wildcard relay.
    // A single-layout relay can still fit even when a hypothetical prefix would not.
    if (!pageOrigin.safeParse(place.origin).success) {
      this.problem = trouble("bad-address")
      return
    }
    await this.admit()
  }

  /**
   * Admits this computer on a new control socket, beside any current one, which the relay
   * replaces once it's admitted. The secrets are tried newest first; a clock refusal corrects the
   * offset and tries once more.
   */
  private admit(clockRetried = false, secretIndex = 0): Promise<void> {
    const run = this.run
    return this.admitting(clockRetried, secretIndex).catch((error: unknown) =>
      this.failed(error, run),
    )
  }

  /**
   * A step that threw, as the tunnel's boundary catches it: logged, and tried again on the
   * backoff, beside a control socket that is up (as a refused readmission is), else from the
   * start. Never the runner's crash: it runs the person's terminals too.
   */
  private failed(error: unknown, run: number): void {
    this.log.warn("tunnel.failed", "The tunnel's step failed; trying again.", { err: error })
    if (this.closed || run !== this.run) return
    const current = this.control !== undefined
    if (!current) this.problem = trouble("reconnecting")
    this.later(backoff(this.attempt++), () => void (current ? this.admit() : this.connect()))
  }

  private async admitting(clockRetried: boolean, secretIndex: number): Promise<void> {
    const run = this.run
    const record = this.options.records.get()
    if (this.closed || record?.enabled !== true || this.automaticallyIdle() || !this.allowed())
      return
    const ticket = ++this.admission
    clearTimeout(this.retry)
    const current = () =>
      run === this.run && ticket === this.admission && !this.closed && this.allowed()
    for (const pending of this.opening) pending.terminate()
    this.opening.clear()
    const link = await this.options.link()
    if (!current()) return
    if (link === undefined) {
      this.problem = trouble("no-library")
      return
    }
    // A layout not read yet (the relay unreachable): the connect loop reads it and admits.
    const place = this.place(record)
    if (place === undefined) return
    // Secret retries also enter here directly, without running the connect loop.
    if (!pageOrigin.safeParse(place.origin).success) {
      this.problem = trouble("bad-address")
      return
    }
    // A clock refusal came from the admitting server. A fresh front-end
    // discovery still gates the retry, but its clock must not undo the correction.
    const correctedOffset = this.offset
    const protocol = await this.readVersion(place, current, "admission")
    if (!current()) return
    if (clockRetried) this.offset = correctedOffset
    if (protocol === "denied") return this.deny()
    if (protocol === "update-relay") return
    if (!protocol) {
      this.problem = trouble("unreachable")
      return this.later(backoff(this.attempt++), () => void this.connect())
    }
    if (this.relayState === "paused" || this.relayState === "unconfigured") return this.park()
    const mode = this.mode
    const rotation = this.options.records.rotation?.()
    if (rotation && mode !== "open" && (mode !== "owner" || rotation !== "retry")) {
      this.problem = trouble(
        "secret",
        this.pool?.multiple?.()
          ? "Change the relay's secret before reconnecting the other machines."
          : "Change the relay's secret before reconnecting this computer.",
      )
      return
    }
    const slot = this.slot(record)
    if (this.instance?.slot !== slot) this.instance = { slot, bytes: randomBytes(16) }
    // The kept secret goes only to the relay it was set for (bindSecret keeps them so).
    const kept = record.secretRelay === this.relayOf(record) ? record.secret : null
    const secrets = (
      rotation ? [kept ?? undefined] : [kept ?? undefined, this.admittedSecret]
    ).filter(
      (secret, at, all): secret is string => secret !== undefined && all.indexOf(secret) === at,
    )
    const secret = secrets[secretIndex]
    const header = link.admissionHeader({
      slotKey: record.slotKey,
      hostPublicKey: hostKeyOf(record.hostKey).publicKey,
      origin: place.origin,
      instance: this.instance.bytes,
      minute: Math.floor((this.now() + this.offset) / 60_000),
      ...(secret !== undefined && { secret }),
      // A rebind asked: from this computer's earlier slot, or whichever the relay serves now.
      ...(record.rebind !== null &&
        this.boundSlot !== null &&
        this.boundSlot !== slot && {
          rebind: { expected: record.rebind.from ?? this.boundSlot ?? null },
        }),
    })
    const socket = this.socket(place.hostUrl, { "Novadeck-Tunnel-Admit": header }, "control")
    // A sharing read may have scheduled another retry while admission read /version.
    clearTimeout(this.retry)
    this.opening.add(socket)
    let upgraded = false
    let deadline: NodeJS.Timeout | undefined
    const pending = () => current() && this.opening.has(socket)
    const abandon = () => {
      clearTimeout(deadline)
      return this.opening.delete(socket) && current()
    }
    const rejectPending = () => {
      if (!abandon()) return
      socket.terminate()
      if (!this.control) this.problem = trouble("unreachable")
      this.later(backoff(this.attempt++), () => void this.connect())
    }
    const install = () => {
      if (socket.readyState !== WebSocket.OPEN || !pending()) return
      abandon()
      try {
        this.admittedOn(socket, record, place, link, secret)
      } catch (error) {
        socket.terminate()
        if (socket === this.control) {
          this.control = undefined
          this.admitted = false
          clearInterval(this.ping)
        }
        this.failed(error, run)
      }
    }
    socket.on("unexpected-response", (_request, response) => {
      const active = abandon()
      const reason = String(response.headers["novadeck-tunnel-reason"] ?? "")
      response.resume()
      socket.terminate()
      if (!active) return
      this.readTime(response.headers["novadeck-tunnel-time"])
      const status = response.statusCode ?? 0
      const refuse = () => this.refused(status, reason, clockRetried, secretIndex, secrets.length)
      if (status !== 404 || reason !== "not-found") return refuse()
      // Discovery and the upgrade may have reached different relay versions.
      void this.readVersion(place, current, "admission")
        .then((answer) => {
          if (!current() || answer === "update-relay") return
          if (answer === "denied") return this.deny()
          refuse()
        })
        .catch((error: unknown) => {
          if (current()) this.failed(error, run)
        })
    })
    socket.on("open", () => {
      if (!pending()) return void socket.close(1000, "off")
      upgraded = true
      deadline = setTimeout(rejectPending, readMs)
      deadline.unref()
    })
    socket.on("message", (data, binary) => {
      if (!upgraded) return
      const text = binary ? "" : data.toString()
      if (socket === this.control) {
        this.heardAt = this.now()
        if (!binary) this.message(socket, text)
        return
      }
      if (!pending()) return
      if (text === "admitted") install()
      else rejectPending()
    })
    socket.on("close", (code, reason) => {
      if (socket === this.control) return this.lost(code, reason.toString())
      if (!abandon()) return
      if (!this.control) this.lost(code, reason.toString())
      else this.later(backoff(this.attempt++), () => void this.admit())
    })
    socket.on("error", (error) => {
      if (upgraded || !abandon()) return
      this.log.info("tunnel.unreached", "Novadeck couldn't reach the relay.", { err: error })
      if (this.control === undefined) {
        this.relayState = "unknown"
        this.problem = trouble("unreachable")
      }
      this.later(backoff(this.attempt++), () => void this.connect())
    })
  }

  private readTime(header: string | string[] | undefined): void {
    this.relayTime(Number(Array.isArray(header) ? header[0] : header))
  }

  /** The relay's clock, taken where it's within `maxSkewMs` of this computer's. */
  private relayTime(time: number | undefined): void {
    if (time === undefined || !Number.isFinite(time) || time <= 0) return
    const offset = time - this.now()
    this.offset = Math.abs(offset) <= maxSkewMs ? offset : 0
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
    // The secret admitted before is tried only where no socket is up: one that is stays.
    if (reason === "secret" && secretIndex + 1 < secrets && !current)
      return void this.admit(clockRetried, secretIndex + 1)
    if (reason === "clock") this.problem = trouble("clock")
    else if (reason === "secret")
      this.problem = current
        ? trouble("secret", "The relay doesn't accept the new secret yet.")
        : trouble("secret")
    else if (reason === "unconfigured") {
      this.relayState = "unconfigured"
      this.problem = trouble("unconfigured")
      return this.park()
    } else if (reason === "replay") {
      // A header at or before what the relay last took (contract 1 draft 2): the next minute's
      // is new to it.
      const minute = 60_000 - ((this.now() + this.offset) % 60_000)
      return this.later(
        minute + 500 + Math.random() * 2_000,
        () => void (current ? this.admit() : this.connect()),
      )
    } else if (status === 403 && reason === "denied") {
      return this.deny()
    } else if (status === 503 && (reason === "new-slots" || reason === "slot-full")) {
      // The relay takes no new computers for now (contract 1, §1.11): an hour, and say so.
      this.problem = trouble(reason === "slot-full" ? "slot-full" : "full")
      return this.later(hourMs, () => void (current ? this.admit() : this.connect()))
    } else if (reason === "not-this-relay") {
      // Bound to another computer: the person may take it over (`rebind`); checked again on the
      // state's schedule meanwhile.
      this.binding = "other"
      this.problem = trouble("other-computer")
      return this.later(stateMs, () => void this.connect())
    } else if (status === 409 && reason === "conflict") {
      // A rebind from a slot the relay no longer serves: another computer moved it first. The
      // rebind is dropped; the person may ask again.
      this.options.records.set({ rebind: null })
      this.binding = "other"
      this.problem = trouble("other-computer", "Another computer took this relay first.")
      return this.later(resetWait(), () => void this.connect())
    }
    // A relay's own reason word, cut to what status can say.
    else this.problem = trouble("refused", `The relay refused this computer (${reason || status}).`)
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
    if (
      !this.admitted ||
      previous?.readyState !== WebSocket.OPEN ||
      this.hostFor !== place.dataUrl ||
      this.admittedSlot !== this.slot(record)
    )
      this.codes = new SignIns(this.now, liveCodes)
    this.admittedSlot = this.slot(record)
    this.control = socket
    this.admitted = true
    this.pairingEpoch = this.options.records.admitted(place.origin)
    this.relayState = "ok"
    this.problem = undefined
    // Admission proves v1 even if another front answered an intervening discovery.
    this.sharedVersion(place, "v1")
    this.parked = false
    this.admittedAt = this.now()
    this.heardAt = this.now()
    // The relay replaces the older socket itself; it is no longer this tunnel's.
    if (previous !== undefined && previous !== socket) previous.close(1000, "superseded")
    this.admittedSecret = secret
    if (secret === (record.secret ?? undefined)) this.secretAttempt = 0
    else {
      // Admitted by the secret before the person's edit: the new one is tried again beside it.
      this.problem = trouble("secret", "The relay doesn't accept the new secret yet.")
      const wait = secretRetryMs[Math.min(this.secretAttempt++, secretRetryMs.length - 1)]!
      this.later(wait, () => void this.admit())
    }
    this.log.info("tunnel.admitted", "The relay admitted this computer.", {
      data: { slot: this.slot(record) },
    })
    // A rebind is done once admitted; the relay serves this slot now.
    if (this.options.records.get()?.rebind != null) this.options.records.set({ rebind: null })
    if (this.layoutOf(this.relayOf(record)) === "single") {
      this.boundSlot = this.slot(record)
      this.binding = "this"
    }
    // The relay changed: the old one's phones go, now that this one admits this computer.
    this.pool?.admitted(record, place.origin, this.layoutOf(this.relayOf(record)))
    const left = this.options.devices.revokeKeys(place.origin)
    if (left > 0)
      this.log.info("tunnel.left", "The old relay's phones were signed out.", {
        data: { phones: left },
      })
    if (this.hostFor !== place.dataUrl) {
      this.host?.closeAll(1001, "moved")
      this.host = this.makeHost(record, place, link)
      if (this.fenced) this.host.fencePins()
      this.hostFor = place.dataUrl
    }
    clearInterval(this.ping)
    this.ping = setInterval(() => {
      if (socket !== this.control) return
      if (this.now() - this.heardAt > silentMs) {
        // No `pong` for two pings: the socket is gone, whatever TCP says (contract 1, §1.4).
        this.log.info("tunnel.silent", "The relay stopped answering; reconnecting.")
        socket.terminate()
        return this.lost(1006, "silent")
      }
      if (socket.readyState === WebSocket.OPEN) socket.send("ping")
    }, pingMs)
    this.ping.unref()
    this.scheduleCheck()
  }

  private message(socket: WebSocket, text: string): void {
    const [word, token] = text.split(" ")
    if (word !== "open" || token === undefined || !pairToken.test(token)) return
    let answer: "dialing" | "busy" = "busy"
    if (this.host !== undefined && this.takeOpen())
      try {
        answer = this.host.open(token)
      } catch (error) {
        this.log.info("tunnel.dial-failed", "A data socket to the relay failed.", { err: error })
      }
    if (answer === "busy" && socket.readyState === WebSocket.OPEN) socket.send(`busy ${token}`)
  }

  /** One `open` from the host's own rate, if there's one to take. */
  private takeOpen(): boolean {
    const now = this.now()
    // A clock set back counts as no time passed, never as opens owed.
    const elapsed = Math.max(0, now - this.opensAt)
    this.opens = Math.min(openBurst, this.opens + (elapsed / 1_000) * openRate)
    this.opensAt = now
    if (this.opens < 1) return false
    this.opens -= 1
    return true
  }

  /** The control socket closed (contract 1, §1.8): how and when to come back. */
  private lost(code: number, reason: string): void {
    this.codes = new SignIns(this.now, liveCodes)
    this.control = undefined
    this.admitted = false
    clearInterval(this.ping)
    const word = reason.split(" ")[0] ?? ""
    this.log.info("tunnel.lost", "The relay's control socket closed.", { data: { code, word } })
    if (this.closed || this.opening.size > 0) return
    // A connection that held starts the backoff over; one closed soon after keeps it growing, and
    // waits for it: a relay that admits and closes at once is never readmitted at its own pace.
    const held = this.admittedAt !== 0 && this.now() - this.admittedAt >= steadyMs
    this.admittedAt = 0
    if (held) this.attempt = 0
    const readmit = (): void =>
      held ? void this.admit() : this.later(backoff(this.attempt++), () => void this.admit())
    if (code === 4004) {
      this.problem = trouble("replaced")
      return this.later(hourMs, () => void this.connect())
    }
    // Superseded while it was the newest: a race at the relay, not another copy (contract 1,
    // draft 2): admitted again, at once where it held.
    if (code === 1000 && word === "superseded") return readmit()
    if (code === 4003 && word === "secret") return readmit()
    if (code === 4003 && (word === "rebound" || word === "not-this-relay")) {
      // Another computer took the relay over (contract 1, §1.9).
      this.binding = "other"
      this.problem = trouble("other-computer", "Another computer took this relay over.")
      return this.later(stateMs, () => void this.connect())
    }
    if (code === 4003 && word === "denied") return this.deny()
    if (code === 4003 && word === "unconfigured") {
      this.relayState = "unconfigured"
      this.problem = trouble("unconfigured")
      return this.park()
    }
    if (code === 4007) {
      this.relayState = "paused"
      this.problem = trouble("paused")
      this.park()
      return this.later(pausedRetryMs * (0.5 + Math.random()), () => void this.connect())
    }
    this.problem = trouble("reconnecting")
    // The relay's 4006 names its wait (`retry=<s>`); one without says 5 s (contract 1 draft 2).
    const retry = /(?:^| )retry=(\d{1,5})(?: |$)/.exec(reason)?.[1]
    const wait =
      code === 4006
        ? Math.min(maxRetry, Math.max(minRetry, retry === undefined ? 5 : Number(retry))) * 1_000
        : (code === 1006 || code === 4008) && held
          ? resetWait()
          : Math.max(resetWait(), backoff(this.attempt++))
    this.later(wait, () => void this.connect())
  }

  // ---- The relay's state ------------------------------------------------------------------------

  /**
   * `/version`: the relay's clock, mode, channels, and whether it's drained or configured. Whether
   * the relay's operator turned this slot away.
   */
  private async readVersion(
    place: SlotPlace,
    current: () => boolean,
    purpose: "admission" | "sharing" = "sharing",
  ): Promise<Discovery> {
    const version = await this.read(place.versionUrl)
    if (!current()) return undefined
    const protocol = typeof version === "object" ? selectProtocol(version) : undefined
    if (typeof version !== "object" || !protocol) {
      this.sharedVersion(place, undefined)
      this.relayState = "unknown"
      return version === "denied" ? "denied" : undefined
    }
    const kept = this.options.records.get()
    if (
      kept === undefined ||
      version.layout !== this.layoutOf(this.relayOf(kept)) ||
      (version.mode !== "open" && version.mode !== "owner") ||
      (version.layout === "single" &&
        version.slot !== null &&
        !/^[a-z2-7]{26}$/.test(version.slot ?? ""))
    ) {
      this.sharedVersion(place, undefined)
      this.relayState = "unknown"
      return undefined
    }
    if (protocol === "update-relay") {
      this.sharedVersion(place, protocol)
      // Keep serving existing phones. Repeated invites must not postpone the retry.
      if (
        purpose === "admission" ||
        (this.admitted && !this.opening.size && this.problem?.reason !== protocol)
      )
        this.later(backoff(this.attempt++), () => void this.connect())
      this.problem = trouble(protocol)
      return protocol
    }
    this.denied = false
    this.mode = version.mode === "open" ? "open" : version.mode === "owner" ? "owner" : null
    this.channels = version.channels
    if (version.layout === "single") {
      this.boundSlot = typeof version.slot === "string" ? version.slot : null
      const record = this.options.records.get()
      const slot = record === undefined ? undefined : this.slot(record)
      const from = record?.rebind?.from
      // A Forget's rebind from a slot the relay serves still: this computer's, under its old key.
      this.binding =
        this.boundSlot === null
          ? "none"
          : this.boundSlot === slot || (from != null && this.boundSlot === from)
            ? "this"
            : "other"
    }
    this.settleState(version)
    this.sharedVersion(place, protocol)
    return protocol
  }

  /**
   * A denied slot (`deniedWords`): said, and parked as for a pause, but read once an hour, and
   * admitted again at once when a read says the relay lets it in.
   */
  private deny(): void {
    this.problem = trouble("refused", deniedWords)
    this.denied = true
    clearTimeout(this.retry)
    this.park()
  }

  private settleState(state: RelayVersion): void {
    this.relayTime(state.time)
    this.relayState =
      state.configured === false ? "unconfigured" : state.drained === true ? "paused" : "ok"
    if (this.relayState === "paused") this.problem = trouble("paused")
    if (this.relayState === "unconfigured") this.problem = trouble("unconfigured")
  }

  /** A relay answer or a recognized refusal, undefined where it can't be read. */
  private async read(url: string): Promise<RelayVersion | "denied" | "not-found" | undefined> {
    try {
      const response = await this.fetch(url, {
        cache: "no-store",
        // A relay's answer is its own: a redirect would have this computer fetch any address.
        redirect: "error",
        signal: AbortSignal.timeout(readMs),
      })
      this.readTime(response.headers.get("novadeck-tunnel-time") ?? undefined)
      if (response.status !== 200) {
        await response.body?.cancel()
        const reason = response.headers.get("novadeck-tunnel-reason")
        if (response.status === 404 && reason === "not-found") return "not-found"
        return response.status === 403 && reason === "denied" ? "denied" : undefined
      }
      return await relayAnswer(response)
    } catch {
      return undefined
    }
  }

  /** Waits for a check of the relay's state to say it's back (paused, unconfigured). */
  private park(): void {
    this.parked = true
    this.scheduleCheck()
  }

  /**
   * Checks `/v1/state` on the design's schedule: every 10 minutes, every minute while paused, every
   * hour while denied.
   */
  private scheduleCheck(): void {
    clearTimeout(this.check)
    const paused = this.relayState === "paused" || this.relayState === "unconfigured"
    const wait = this.denied ? hourMs : paused ? pausedStateMs : stateMs
    this.check = setTimeout(() => void this.checkState(), wait)
    this.check.unref()
  }

  /** Checks the relay's state now, as its schedule does. */
  checkRelay(): Promise<void> {
    return this.checkState()
  }

  /** A check of `/v1/state`, coalesced; one that shows the relay back readmits at once. */
  private checkState(): Promise<void> {
    this.checking ??= (async () => {
      const run = this.run
      const record = this.options.records.get()
      const place = record === undefined ? undefined : this.place(record)
      if (place === undefined || record?.enabled !== true) return
      const control = this.control
      const state = await this.read(place.stateUrl)
      if (run !== this.run) return
      if (state === "not-found") {
        if (control === this.control) await this.missingPath()
        if (run === this.run) this.scheduleCheck()
        return
      }
      if (state === undefined || state === "denied") this.relayState = "unknown"
      else {
        this.denied = false
        this.settleState(state)
      }
      // Said where it's seen, and read again in an hour; the relay closes the slot's sockets
      // (4003 denied), and a parked tunnel stays parked until a check reads the relay back.
      if (state === "denied") {
        this.denied = true
        this.problem = trouble("refused", deniedWords)
      }
      // Back from a pause or setup, however many checks failed between: admitted again at once.
      if (
        this.parked &&
        this.relayState === "ok" &&
        this.control === undefined &&
        this.opening.size === 0
      ) {
        this.parked = false
        this.attempt = 0
        clearTimeout(this.retry)
        void this.admit()
      }
      if (this.relayState === "ok" && this.admitted && this.problem?.reason !== "update-relay")
        this.problem = undefined
      this.scheduleCheck()
    })()
      .catch((error: unknown) => {
        // Never the runner's crash; the next check is on its schedule.
        this.log.warn("tunnel.failed", "A check of the relay's state failed.", { err: error })
        this.scheduleCheck()
      })
      .finally(() => {
        this.checking = undefined
      })
    return this.checking
  }

  // ---- The phones' connections ------------------------------------------------------------------

  private makeHost(record: TunnelRecord, place: SlotPlace, link: Link): LinkHost {
    // A new host numbers its connections afresh.
    this.bootstraps.clear()
    const hostKey: KeyPair = hostKeyOf(record.hostKey)
    const { origin } = place
    const { devices } = this.options
    const slot = this.slot(record)
    const host: LinkHost = link.createHost({
      versions: [2],
      oldestSafe: 2,
      hostKey,
      slot,
      pool: {
        runnerId: this.options.runnerId,
        pins: (device) =>
          this.pool?.pins(device) ?? {
            add: [{ runnerId: this.options.runnerId, hostKey: hostKey.publicKey }],
            drop: [],
          },
      },
      origin,
      dataUrl: place.dataUrl,
      maxSend: this.options.snapshotBytes + 8 * 1024 * 1024,
      dial: (url, headers) => {
        const control = this.control
        const socket = this.socket(url, headers, "data")
        socket.on("unexpected-response", (_request, response) => {
          response.resume()
          socket.terminate()
          if (
            control &&
            control === this.control &&
            response.statusCode === 404 &&
            response.headers["novadeck-tunnel-reason"] === "not-found"
          )
            void this.missingPath().catch((err: unknown) => {
              this.log.warn("tunnel.failed", "Relay discovery after a missing data path failed.", {
                err,
              })
            })
        })
        return socket as unknown as LinkWebSocket
      },
      wire: (connection) => this.serve(connection, origin),
      bootstrap: {
        device: (id) => {
          const publicKey = devices.keyOf(id)
          if (publicKey === undefined) return { refused: "unknown" }
          // Looked up before its proof is checked: seen only once bound (`event`).
          const verdict = devices.admitKey(id, origin, { seen: false })
          return refusedWords(verdict) ?? { publicKey }
        },
        signIn: (request) => {
          // A delayed callback from the previous host can't use the new slot's codes.
          if (
            this.host !== host ||
            this.fenced ||
            !this.admitted ||
            !this.pairingEpoch ||
            this.control?.readyState !== WebSocket.OPEN ||
            !this.allowed()
          )
            return { refused: "code" }
          const answer = devices.signInKey(request, origin, this.codes, {
            slot,
            epoch: this.pairingEpoch,
            pairedBy: this.options.runnerId,
          })
          if ("device" in answer) {
            // One more phone.
            this.changed()
            return { ok: true }
          }
          // The library's answer has no word of its own for a full runner: the person reads why.
          return answer.refused === "full"
            ? {
                refused: "refused",
                words: `This computer has ${maxDevices} devices; sign one out first.`,
              }
            : { refused: answer.refused }
        },
        // The app a phone loads: this runner's own web build, in its tunnel form for this origin.
        manifest: async () => {
          const manifest = await this.page.manifest(origin)
          if (manifest === undefined) {
            // The phone reads only that its call failed (contract 1, §2.10): the log says why.
            this.log.warn(
              "tunnel.no-app",
              "A phone asked for the app, and there's none to serve.",
              {
                data: { web: this.options.web ?? null, why: this.page.why ?? null },
              },
            )
            throw new Error("This computer has no app to serve.")
          }
          return manifest
        },
        // The same build as its release made it, to a library that asks for it; an older one
        // never calls this. A folder that isn't its build fails the call, and the phone is
        // offered no older form in its place: the computer says why (`status`).
        ...(this.signs(link) && {
          signed: async () => {
            const held = await this.checkPage()
            if ("refused" in held) throw new Error("This computer's app isn't the build it states.")
            const { statement, manifest, signature } = held.build
            return { statement, manifest, ...(signature !== undefined && { signature }) }
          },
        }),
        // By the build the connection's `page.signed` answered with, so a phone's files are that
        // manifest's whatever the folder holds by now; else the old form's, for this origin.
        file: (_device, path, buildId) =>
          buildId === undefined
            ? this.page.file(origin, path)
            : this.signedPage.file(buildId, path),
        signOut: (id) => void devices.signOutKey(id),
      },
      onEvent: (event) => this.event(event),
    })
    return host
  }

  // Whether phones are given the build as its release made it: a web build to give, and a
  // library that asks for it (`page.signed`). Where they aren't, the folder is never checked,
  // and nothing is said of it: phones load the older form, made from the folder as it is.
  private signs(link: Link | null | undefined): boolean {
    return this.options.web !== undefined && link?.bootstrapOps?.includes("page.signed") === true
  }

  /**
   * The folder check (./signed.ts), and what it found said on the computer: made afresh when
   * the tunnel is turned on, and when a phone asks for the build, where the folder is read again
   * only once it has changed.
   */
  private async checkPage(options: { readonly fresh?: boolean } = {}): Promise<Held | Refused> {
    await this.loaded
    if (!this.signs(this.library)) return { refused: "This runner gives no signed build." }
    const held = await this.signedPage.check(options).catch((error: unknown): Refused => ({
      refused: error instanceof Error ? error.message : "The web build can't be read.",
    }))
    if ("refused" in held) this.say(held.refused)
    // A build read while the folder changed under it doesn't take back what was found since.
    else if (this.signedPage.current(held)) this.say(undefined)
    return held
  }

  // At a start with the tunnel on: what a look at the folder shows wrong, said; a folder that
  // looks right says nothing either way, as only the check reads it.
  private async lookAtPage(): Promise<void> {
    await this.loaded
    if (!this.signs(this.library)) return
    const found = await this.signedPage.look().catch(() => undefined)
    if (found !== undefined && this.options.records.get()?.enabled === true) this.say(found.refused)
  }

  // What is wrong with the page's folder, in words for the person, or that nothing is.
  private say(why: string | undefined): void {
    const before = this.damaged?.words
    this.damaged =
      why === undefined || this.options.records.get()?.enabled !== true
        ? undefined
        : trouble(
            "refused",
            // The advice first: `why` can name a long path, and the words are cut at a length.
            `Phones can't load Novadeck from this computer until it is installed again, or its page built again: the page isn't the build it came with. ${why}`,
          )
    if (this.damaged?.words === before) return
    if (this.damaged !== undefined)
      this.log.warn("tunnel.damaged", "The web build isn't the one its files state.", {
        data: { web: this.options.web ?? null, why: why ?? null },
      })
    this.changed()
  }

  /**
   * A wire connection, served as every client is once its first message says what it is: a phone,
   * its device's key proof checked in `verify`; a linked machine, or one with an invite to link,
   * whose channel goes both ways; or a machine's window, with the device credential it has here.
   */
  private serve(connection: LinkWireConnection, origin: string): void {
    const sessions = this.options.sessions()
    // 4001: the runner is starting; the phone backs off and comes back.
    if (sessions === undefined) return connection.close(4001, "starting")
    const { devices } = this.options
    const terminate = () => connection.close()
    onFirst(connection.channel, (first, channel) => {
      const links = this.options.links?.()
      if (isLink(first) && links !== undefined) {
        const session = serveLink(sessions, channel, {
          verify: (token) => this.peer(connection, token, (credential) => links.verify(credential)),
          arrived: (half, proven) => links.arrived(half, proven),
          terminate,
        })
        return links.came(session)
      }
      if (isPeer(first)) {
        serveChannel(sessions, channel, {
          maxCalls: 32,
          terminate,
          verify: (token) =>
            this.peer(
              connection,
              token,
              (credential) =>
                readCredential(credential) !== undefined && (devices.verify(credential) ?? false),
            ),
        })
        return
      }
      if (this.fenced) return connection.close(1001, "off")
      serveChannel(sessions, channel, {
        origin,
        maxCalls: 32,
        terminate,
        verify: (token) => keyVerdict(devices, connection, origin, token),
      })
    })
  }

  private event(event: LinkHostEvent): void {
    // A bootstrap connection's device is seen once its proof checked out (`bound`); a wire
    // connection's is seen in `keyVerdict`, after its proof.
    if (event.type === "opened" && event.mode === "bootstrap") this.bootstraps.add(event.id)
    if (event.type === "bound" && this.bootstraps.has(event.id))
      this.options.devices.seenKey(event.deviceId)
    if (event.type === "closed") this.bootstraps.delete(event.id)
    // A phone's connection that ended other than by a plain close says why, as no other log can:
    // the relay is blind to the channel.
    if (event.type === "closed" && event.code !== 1000)
      this.log.info("tunnel.closed", "A phone's tunnel connection ended.", {
        data: { code: event.code, reason: event.reason, by: event.by },
      })
    if (event.type === "dial-failed")
      this.log.info("tunnel.dial-failed", "A data socket to the relay failed.", { data: event })
    if (event.type === "relay-limits") this.problem = trouble("limits")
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

/**
 * A wire connection's verdict on the token its first call carries (`serveChannel`'s `verify`):
 * a phone's key proof, checked on the channel's handshake, of a key device admitted from this
 * slot's origin and bound to the connection. Anything else is refused; the tunnel never answers
 * the owner (`true`).
 */
export const keyVerdict = (
  devices: Pick<Devices, "keyOf" | "admitKey">,
  connection: Pick<LinkWireConnection, "checkToken" | "bind">,
  origin: string,
  token: string | undefined,
): Verdict => {
  const proof = token === undefined ? null : connection.checkToken(token, (id) => devices.keyOf(id))
  if (proof === null) return false
  const verdict = devices.admitKey(proof.deviceId, origin)
  // Only the app that started the runner is its owner: never a phone, whatever a check said.
  if (verdict === true) return false
  if (typeof verdict !== "object" || !("device" in verdict)) return verdict
  return connection.bind(proof) ? verdict : { refused: "device-limit" }
}

/**
 * Another computer's verdict on the token its first call carries: the credential this runner gave
 * it, checked by `check`, beside the proof that it opened this very connection, which is bound
 * to it. A credential alone, as one read elsewhere, is refused, and so is the owner's token.
 */
export const peerVerdict = (
  checkPeer: Link["checkPeer"],
  connection: Pick<LinkWireConnection, "bind" | "handshakeHash">,
  token: string | undefined,
  check: (credential: string) => Verdict,
  room: (who: string) => boolean = () => true,
): Verdict => {
  const given = readPeerToken(token)
  const proof = given && checkPeer?.(given.proof, connection.handshakeHash)
  if (!given || !proof) return false
  const verdict = check(given.credential)
  if (verdict === true) return false
  if (typeof verdict !== "object" || "refused" in verdict) return verdict
  const who = holderOf(verdict)
  if (who !== undefined && !room(who)) return { refused: "device-limit" }
  return connection.bind(proof) ? verdict : { refused: "device-limit" }
}

// Whom a good verdict admits: a linked machine, or one of its windows' devices.
const holderOf = (verdict: Verdict): string | undefined =>
  typeof verdict !== "object"
    ? undefined
    : "link" in verdict
      ? `link ${verdict.link.runnerId}`
      : "device" in verdict
        ? `device ${verdict.device.id}`
        : undefined

// A link's frames name their half in their first character (`split` in @novadeck/wire); every
// other client's are bare JSON.
const isLink = (first: unknown): boolean => typeof first === "string" && first.startsWith("q")
const isPeer = (first: unknown): boolean =>
  typeof first === "string" && first.includes('"token":"p1.')

/** Tells `choose` a channel's first message, and the channel, whose reader still gets them all. */
const onFirst = (channel: Channel, choose: (first: unknown, channel: Channel) => void): void => {
  const waiting: unknown[] = []
  let chosen = false
  let receive: ((data: unknown) => void) | undefined
  channel.listen((data) => {
    if (receive !== undefined) return receive(data)
    waiting.push(data)
    if (chosen) return
    chosen = true
    choose(data, {
      get open() {
        return channel.open
      },
      send: (message) => channel.send(message),
      listen: (reader) => {
        receive = reader
        for (const held of waiting.splice(0)) reader(held)
      },
      closed: channel.closed,
      close: () => channel.close(),
    })
  })
}

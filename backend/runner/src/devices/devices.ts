import { randomBytes } from "node:crypto"

import type { Log } from "@novadeck/log"
import {
  maxDeviceSignIns,
  maxDevices,
  pageOrigin,
  type Device,
  type DeviceInvite,
  type DeviceSignIn,
  type Door,
  type MintedDevice,
  type SignInRefusal,
} from "@novadeck/protocol"
import type { PoolDeviceInput, PoolDeviceRevoke } from "@novadeck/protocol"
import type { Session, Sessions, Upgrade, Verdict } from "@novadeck/wire/server"

import { DomainError } from "../errors.js"
import { logs } from "../log.js"
import { mintCredential, proves, readCredential, secretHash } from "./credential.js"
import { keyId, keyShaped, keyTokenPrefix } from "./key.js"
import {
  PoolDeviceKeys,
  type DevicePoolOptions,
  type DeviceKeyAck,
  type KeySource,
} from "./pool.js"
import type { DeviceRecord, DeviceRecords, KeyBinding, Via } from "./records.js"
export type {
  DevicePool,
  DevicePoolOptions,
  DeviceRevokeBatch,
  DevicePoolMember,
  DeviceKeyAck,
  PendingDeviceKey,
  KeySource,
} from "./pool.js"
import { pageOf, SignIns, Tickets } from "./sign-in.js"

/**
 * Why a device ended: revoked (by the owner, a device, Forget, a relay change), replaced by the
 * key that signed in in its place, signed out by itself, or moved when this host surrenders its slot.
 */
export type DeviceEnd = "revoked" | "replaced" | "signed-out" | "moved"

/** What a device that calls `devices.mint` is told: only the owner may add a device. */
export const mintForbidden = "Only the owner's connection can add a device."

/** What `devices.invite` and a sign-in are told while the Machines switch is off here. */
export const machinesOff =
  "Signing in a phone or browser is Experimental: turn on Machines in Preferences > Experimental."

export type DevicesOptions = {
  readonly pool?: DevicePoolOptions
  readonly now?: () => number
  readonly log?: Log
  /**
   * Where others reach this runner (NOVADECK_PUBLIC_URL, or the address a desktop app's listener
   * was given, read at each call): its page is there. None makes no link.
   */
  readonly publicUrl?: string | (() => string | undefined) | undefined
  /**
   * Whether the person's Experimental Machines switch is on here, read at each call: off, no
   * sign-in link is made or traded. Off by default.
   */
  readonly machines?: () => boolean
  /**
   * The cookie a page signed in here is proved by, named for this runner, as runners on one
   * host share its cookies.
   */
  readonly cookie?: string
  /**
   * The listener a phone or browser reaches this runner on, and whether it has a page to serve
   * there, read at each call; none for a desktop app's runner while it doesn't listen.
   */
  readonly listener?: Listener | (() => Listener | undefined)
  /** What a link refused for want of an address says to do: set NOVADECK_PUBLIC_URL, unless told. */
  readonly noAddress?: string
}

/** A listener a phone or browser reaches a runner on, and whether it has a page to serve there. */
type Listener = { readonly pageBuilt: () => boolean }

/** What a sign-in at `POST /sign-in` gives: a device and its credential, or why not. */
export type SignedIn =
  | { readonly device: Device; readonly credential: string }
  | { readonly refused: Extract<SignInRefusal, "code" | "off" | "origin" | "full"> }

/** What a phone's sign-in over the tunnel asks: a code, as `POST /sign-in`'s, and its key. */
export type KeySignIn = {
  /** The tunnel invite's code, as the link carried it. */
  readonly code: string
  readonly name: string
  readonly deviceId: string
  /** The new key, the uncompressed P-256 point: its signature over the connection checked. */
  readonly publicKey: Uint8Array
  /** An earlier device this browser holds, retired by the new one where its own key proves it. */
  readonly replaces?:
    | {
        readonly deviceId: string
        /** The earlier device's key as the request gave it, where it did. */
        readonly publicKey?: Uint8Array | undefined
        /** Whether the earlier device's key signed the new one. */
        readonly checkReplaces: (earlier: Uint8Array) => boolean
      }
    | undefined
}

/** What a phone's sign-in over the tunnel is answered: its device, or why not. */
export type KeySignedIn =
  | { readonly device: string }
  | { readonly refused: Extract<SignInRefusal, "bad-proof" | "known-key" | "code" | "full"> }

/** The codes a sign-in trades: `devices.invite`'s for `POST /sign-in`, the tunnel's own for a key. */
export type SignInCodes = Pick<SignIns, "find" | "spend">

// Who signs in, beside the code: a web page, maybe holding an earlier device of its own in its
// cookie; or a phone's key over the tunnel.
type Signer =
  | { readonly kind: "page"; readonly cookie: string | undefined }
  | { readonly kind: "key"; readonly request: KeySignIn; readonly binding: KeyBinding }

// What the sign-in core makes: the device kept, and a page's credential.
type Core =
  | {
      readonly id: string
      readonly name: string
      readonly createdAt: number
      readonly token?: string
    }
  | { readonly refused: Extract<SignInRefusal, "bad-proof" | "known-key" | "code" | "full"> }

// How long a page's cookie is kept, as long as a browser keeps one (400 days); the device
// itself never expires.
const cookieSeconds = 400 * 24 * 60 * 60

// Hosts a browser counts as secure without TLS, where a Secure cookie sticks over http.
const loopback = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/

/**
 * The runner's devices: each has a credential of its own beside the owner's token, which
 * proves it at the handshake and is revoked on its own. The sessions are given once they
 * exist, as they serve the router these devices are part of.
 */
export class Devices {
  private sessions: Pick<Sessions, "revoke" | "connected"> | undefined
  private readonly log: Log
  private readonly now: () => number
  private readonly revokes = new Set<(device: { id: string; name: string }) => void>()
  private readonly renames = new Set<(device: { id: string; name: string }) => void>()
  private readonly signIns: SignIns
  private readonly tickets: Tickets
  private readonly address: () => string | undefined
  private readonly machines: () => boolean
  private readonly cookieName: string
  private readonly listener: () => Listener | undefined
  private readonly noAddress: string
  private readonly told = new Set<(signIns: DeviceSignIn[]) => void>()
  private readonly ends = new Set<(device: string, why: DeviceEnd) => void>()
  private readonly poolKeys: PoolDeviceKeys
  private readonly direct = new WeakSet<object>()

  constructor(
    private readonly records: DeviceRecords,
    options: DevicesOptions = {},
  ) {
    this.now = options.now ?? Date.now
    this.log = options.log ?? logs.for("devices")
    this.poolKeys = new PoolDeviceKeys(records, options.pool, this.now, (record, why) =>
      this.finishRevoked(record, null, why ?? "revoked"),
    )
    this.signIns = new SignIns(() => this.now())
    this.tickets = new Tickets(() => this.now())
    const { publicUrl, listener } = options
    this.address = typeof publicUrl === "function" ? publicUrl : () => publicUrl
    this.machines = options.machines ?? (() => false)
    this.cookieName = options.cookie ?? "novadeck-device"
    this.listener = typeof listener === "function" ? listener : () => listener
    this.noAddress = options.noAddress ?? "Set NOVADECK_PUBLIC_URL."
  }

  // The runner's own page, at its public address now; none without one.
  private get page(): { readonly url: string; readonly origin: string } | undefined {
    const address = this.address()
    return address === undefined ? undefined : pageOf(address)
  }

  /** The sessions whose devices these are: revoking one ends them, and listing asks them. */
  serve(sessions: Pick<Sessions, "revoke" | "connected">): void {
    this.sessions = sessions
  }

  /**
   * What a handshake proves of a device: by its token, a device's credential or a ticket, or,
   * with none, by the cookie a page signed in here holds (`upgrade.cookie`). The device, a
   * refusal with why (`revoked`, `expired`) to one that proves its credential still, `ticket`
   * to a ticket spent or expired (the page asks for another), `false` to one that doesn't prove
   * itself or comes from another page than the one it is bound to (`upgrade.origin`), or
   * `undefined` for nothing that is a device's at all.
   */
  verify(token: string | undefined, upgrade: Partial<Upgrade> = {}): Verdict | undefined {
    // One way in per transport: a key's proof is good over the tunnel only (`admitKey`).
    if (token?.startsWith(keyTokenPrefix)) return false
    const { origin } = upgrade
    const ticket = this.tickets.spend(token, origin)
    if (ticket === "stale") return { refused: "ticket" }
    if (ticket === false) {
      this.log.warn("device.refused", "A ticket came from another page.", {
        data: { origin: origin ?? null },
      })
      return false
    }
    if (ticket !== undefined) {
      const record = this.records.find(ticket.device)
      if (record === undefined || record.revokedAt !== null) return { refused: "revoked" }
      return this.admit(record)
    }
    // With no token, the cookie's credential that proves, else its first, refused as it is.
    const credential =
      token !== undefined
        ? readCredential(token)
        : (this.cookieRecord(upgrade.cookie)?.credential ??
          readCredential(this.cookiesOf(upgrade.cookie)[0]))
    if (credential === undefined) return undefined
    const record = this.records.find(credential.id)
    if (!proves(credential, record?.secretHash) || record === undefined) {
      // Only an id the runner has is worth a line: a guessed one is noise.
      if (record !== undefined)
        this.log.warn("device.refused", "A device's credential didn't prove itself.", {
          data: { device: record.id },
        })
      return false
    }
    const reason =
      record.revokedAt !== null
        ? "revoked"
        : record.expiresAt !== null && record.expiresAt <= this.now()
          ? "expired"
          : undefined
    if (reason !== undefined) {
      this.log.info("device.refused", "A device's credential is no longer good.", {
        data: { device: record.id, reason },
      })
      return { refused: reason }
    }
    // A device a page signed in as is that page's alone: another page holding its credential is
    // refused as a wrong one is. One bound to no page, as one the owner minted, goes anywhere
    // the listener lets in.
    if (record.origin !== null && record.origin !== origin) {
      this.log.warn("device.refused", "A device's credential came from another page.", {
        data: { device: record.id, origin: origin ?? null },
      })
      return false
    }
    return this.admit(record, true)
  }

  // A device proved: noted as seen.
  private admit(record: DeviceRecord, direct = false): Verdict {
    try {
      this.records.seen(record.id, this.now())
    } catch (error) {
      // A store that can't write (a full disk) misses when it was last seen, not the device.
      this.log.warn("device.unseen", "Novadeck could not note when a device was last seen.", {
        data: { device: record.id },
        err: error,
      })
    }
    const device = { id: record.id, name: record.name }
    if (direct) this.direct.add(device)
    return { device }
  }

  /** A direct, still-authorized destination session; tickets and unknown provenance fail closed. */
  approvalEligible(session: Session): boolean {
    if (!session.authenticated || session.closed || session.principal === undefined) return false
    if ("owner" in session.principal) return true
    if (!("device" in session.principal) || !this.direct.has(session.principal.device)) return false
    const record = this.records.find(session.principal.device.id)
    return (
      record !== undefined &&
      record.via === null &&
      record.revokedAt === null &&
      (record.expiresAt === null || record.expiresAt > this.now())
    )
  }

  /** A proven key may be answered revoked; a guessed id or absent proof may not. */
  revokedKey(device: string, proved: Uint8Array): boolean {
    const record = this.records.find(device)
    return (
      record?.publicKey != null &&
      record.revokedAt !== null &&
      keyShaped(proved) &&
      keyId(proved) === device &&
      Buffer.from(record.publicKey).equals(proved)
    )
  }

  isPoolKey(id: string): boolean {
    const record = this.records.find(id)
    return record !== undefined && this.poolKeys.isPoolKey(record)
  }

  importKey(input: PoolDeviceInput, source: KeySource) {
    return this.poolKeys.importKey(input, source)
  }
  applyRevokes(items: readonly PoolDeviceRevoke[], peers: readonly string[]) {
    return this.poolKeys.applyRevokes(items, peers)
  }
  pendingKeys(peer?: string) {
    return this.poolKeys.pendingKeys(peer)
  }
  deliveredKey(peer: string, input: PoolDeviceInput): boolean {
    return this.poolKeys.deliveredKey(peer, input)
  }
  rebuildKeys(peer: string): void {
    this.poolKeys.rebuildKeys(peer)
  }
  retryKeys(): number {
    return this.poolKeys.retryKeys()
  }
  acknowledgeKey(input: DeviceKeyAck): boolean {
    return this.poolKeys.acknowledgeKey(input)
  }
  keyAcks(): DeviceKeyAck[] {
    return this.poolKeys.keyAcks()
  }
  pins(id: string) {
    return this.poolKeys.pins(id)
  }
  clearKeyBinding(slot: string): void {
    this.poolKeys.clearKeyBinding(slot)
  }
  dropKeyAcks(member: string): void {
    this.poolKeys.dropKeyAcks(member)
  }
  retireKeys(slot: string, epoch: string): number {
    return this.poolKeys.retireKeys(slot, epoch)
  }
  surrenderingKeys(slot: string, origin: string | null) {
    return this.records.surrenderingKeys(slot, origin)
  }
  surrenderKeys(slot: string, origin: string | null): number {
    return this.poolKeys.surrenderKeys(slot, origin)
  }
  cleanupKeys(slot: string): number {
    return this.poolKeys.cleanupKeys(slot)
  }
  // The credentials this runner's cookie holds in a `Cookie` header: every one of its name, as
  // another page on the host may have set one beside the page's own (on a narrower path, sent
  // first), which mustn't shut the page out. A few at most.
  private cookiesOf(header: string | undefined): string[] {
    if (header === undefined || header.length > 65_536) return []
    const values: string[] = []
    for (const part of header.split(";")) {
      const at = part.indexOf("=")
      if (at > 0 && part.slice(0, at).trim() === this.cookieName)
        values.push(part.slice(at + 1).trim())
      if (values.length === 4) break
    }
    return values
  }

  // The device record the first of a cookie's credentials proves, with its credential.
  private cookieRecord(header: string | undefined) {
    for (const value of this.cookiesOf(header)) {
      const credential = readCredential(value)
      const record = credential && this.records.find(credential.id)
      if (credential !== undefined && record !== undefined && proves(credential, record.secretHash))
        return { credential, record }
    }
    return undefined
  }

  // The device of the page `origin` a request's cookie proves, not signed out: the browser it
  // came from, as this runner signed it in.
  private pageDevice(header: string | undefined, origin: string): DeviceRecord | undefined {
    for (const value of this.cookiesOf(header)) {
      const credential = readCredential(value)
      const record = credential && this.records.find(credential.id)
      if (
        credential !== undefined &&
        record !== undefined &&
        proves(credential, record.secretHash) &&
        record.revokedAt === null &&
        record.via === null &&
        record.origin === origin
      )
        return record
    }
    return undefined
  }

  /** Notes when a device's session ended, as when it was last seen. */
  ended(session: Session): void {
    if (session.device !== undefined) this.records.seen(session.device.id, this.now())
  }

  /** Gives a new device its credential, which is answered once and kept only as a hash. */
  mint(name: string, by: Session): MintedDevice {
    // The gate refuses a device's call first (`permits`); the rule is the domain's all the same.
    owner(by, mintForbidden)
    if (this.records.count() >= maxDevices)
      throw new DomainError("CONFLICT", `The runner has ${maxDevices} devices; revoke one first.`)
    const credential = mintCredential()
    const createdAt = this.now()
    this.records.add({ id: credential.id, name, secretHash: secretHash(credential), createdAt })
    this.log.info("device.minted", "A device was given a credential.", {
      data: { device: credential.id, name },
    })
    return {
      device: {
        id: credential.id,
        name,
        createdAt,
        lastSeenAt: null,
        connected: false,
        origin: null,
        from: null,
      },
      credential: credential.token,
    }
  }

  /**
   * Whether a browser page at `origin` may connect: this runner's own page (at its public
   * address), or one a device not revoked is bound to.
   */
  allows(origin: string): boolean {
    return origin === this.page?.origin || this.records.origins().includes(origin)
  }

  /**
   * A sign-in link for a phone or browser: one use, good for ten minutes. FORBIDDEN while the
   * Machines switch is off here; a CONFLICT for a runner with no public address.
   */
  invite(by: Session): DeviceInvite {
    if (!this.machines()) throw new DomainError("FORBIDDEN", machinesOff)
    // A phone on the tunnel adds no device: only the computer's own tunnel invite does.
    const caller = by.device === undefined ? undefined : this.records.find(by.device.id)
    if (caller?.publicKey != null)
      throw new DomainError("FORBIDDEN", "A phone on the tunnel can't invite another device.")
    const page = this.page
    if (page === undefined)
      throw new DomainError(
        "CONFLICT",
        `This runner has no address a phone or browser reaches it at. ${this.noAddress}`,
      )
    const { id, ...invite } = this.signIns.make(page.url)
    this.log.info("device.invited", "A sign-in link was made.", {
      data: { code: id, by: by.device?.id ?? null },
    })
    return invite
  }

  /**
   * Trades the sign-in code `text` (as the person typed it) for a device named `name`, bound to
   * the page `origin` it came from: once only. Refused while the Machines switch is off here
   * (`off`), from no web page (`origin`), for a code wrong, spent or expired (`code`), or at
   * `maxDevices` (`full`), which leaves the code good, as does a device the store can't keep.
   * A page whose request still holds a device of this page (`cookie`, the request's `Cookie`)
   * signs in as that browser again: the new device replaces it, by its name, and it is signed
   * out, as on every linked machine. One holding none is another browser, as a second one is.
   */
  signIn(text: string, name: string, origin: string | undefined, cookie?: string): SignedIn {
    if (!this.machines()) return { refused: "off" }
    // A code is a page's to trade: a client that names no page would get a credential bound to
    // none, good from anywhere.
    if (origin === undefined || !pageOrigin.safeParse(origin).success) return { refused: "origin" }
    const made = this.signInCore(text, name, origin, this.signIns, { kind: "page", cookie })
    if ("refused" in made) {
      // A page's sign-in proves nothing but its code.
      if (made.refused === "code" || made.refused === "full") return { refused: made.refused }
      throw new Error(`A page's sign-in can't be refused as ${made.refused}.`)
    }
    return {
      device: {
        id: made.id,
        name: made.name,
        createdAt: made.createdAt,
        lastSeenAt: null,
        connected: false,
        origin,
        from: null,
      },
      credential: made.token!,
    }
  }

  /**
   * Signs a phone in over the tunnel with a key of its own, trading a code of `codes` (the
   * tunnel's own invites) for a device bound to the slot's origin `origin`. The tunnel has checked
   * the key's signature over its connection; the rest is `signIn`'s, in the same order.
   */
  signInKey(
    request: KeySignIn,
    origin: string,
    codes: SignInCodes,
    binding: KeyBinding,
  ): KeySignedIn {
    const made = this.signInCore(request.code, request.name, origin, codes, {
      kind: "key",
      request,
      binding,
    })
    return "refused" in made ? made : { device: made.id }
  }

  /**
   * A key device's public key, revoked or not, for the tunnel to check a proof against: a revoked
   * one still proves itself, and is then refused as revoked (`admitKey`). None for an id the
   * runner has no key device for.
   */
  keyOf(device: string): Uint8Array | undefined {
    return this.records.find(device)?.publicKey ?? undefined
  }

  /**
   * What a key device that proved itself over the tunnel is admitted as, from the slot's origin
   * `origin`: refused as every device is (revoked, expired); `false` from another origin, or for
   * no key device at all. Never the owner. It notes the device seen now, unless `seen` is false:
   * a lookup before the device's proof checked out (a bootstrap `hello`'s) changes nothing, and
   * `seenKey` notes it once the proof did.
   */
  admitKey(device: string, origin: string, options: { readonly seen?: boolean } = {}): Verdict {
    const record = this.records.find(device)
    if (record?.publicKey == null) return false
    if (record.revokedAt !== null) return { refused: "revoked" }
    if (record.expiresAt !== null && record.expiresAt <= this.now()) return { refused: "expired" }
    if (record.origin !== origin) {
      this.log.warn("device.refused", "A device's key came from another slot.", {
        data: { device: record.id, origin },
      })
      return false
    }
    if (options.seen === false) return { device: { id: record.id, name: record.name } }
    return this.admit(record, true)
  }

  /** Notes the key device `device` seen now, its proof checked out; none for one revoked. */
  seenKey(device: string): void {
    const record = this.records.find(device)
    if (record?.publicKey != null && record.revokedAt === null) this.admit(record)
  }

  /**
   * Signs out the key device `device` itself, over its own bootstrap connection; whether it was
   * one not revoked.
   */
  signOutKey(device: string): boolean {
    const record = this.records.find(device)
    if (record?.publicKey == null || record.revokedAt !== null) return false
    return this.revoked(record.id, record.id, "signed-out")
  }

  /**
   * Revokes the phones' keys on the tunnel, ending their connections: every one ("Forget every
   * phone"), or those bound to any origin but `keep` (the relay changed, and the new one admitted
   * this computer). How many.
   */
  revokeKeys(keep?: string): number {
    let revoked = 0
    for (const { id, origin } of this.records.keys())
      if (origin !== keep && this.revoked(id, null)) revoked += 1
    return revoked
  }

  /**
   * Calls `listener` with every device revoked, by any path, and why, until it is undone: the
   * tunnel ends its connections, with the close the phone reads.
   */
  onEnded(listener: (device: string, why: DeviceEnd) => void): () => void {
    this.ends.add(listener)
    return () => this.ends.delete(listener)
  }

  /**
   * The one sign-in both ways in share (architecture/tunnel-design.md, "Sign-in over the
   * tunnel"), checked in this order, so no refusal spends the code: a key's shape (`bad-proof`); a
   * key the runner already has a device for, revoked or not (`known-key`); the earlier device it
   * says it replaces (`bad-proof`); the code (`code`); and `maxDevices`, counting the device it
   * replaces as gone (`full`). Then it keeps the device, spends the code, signs the device it
   * replaces out, here and on every linked machine, and notes the sign-in to tell the person.
   */
  private signInCore(
    text: string,
    name: string,
    origin: string,
    codes: SignInCodes,
    signer: Signer,
  ): Core {
    let replaced: DeviceRecord | undefined
    if (signer.kind === "key") {
      const { request } = signer
      const { publicKey } = request
      if (!keyShaped(publicKey) || keyId(publicKey) !== request.deviceId) {
        this.log.info("device.unsigned", "A sign-in's key wasn't one Novadeck can use.", {
          data: { origin },
        })
        return { refused: "bad-proof" }
      }
      // Known before the device it replaces is looked at: a sign-in whose answer was lost, retried
      // as it was, finds the device it replaced signed out by that sign-in.
      const known = this.records.find(request.deviceId)
      if (known !== undefined)
        // Another device of the same id: a key whose hash meets a credential's, or another key's.
        return known.publicKey !== null && Buffer.from(known.publicKey).equals(publicKey)
          ? { refused: "known-key" }
          : { refused: "bad-proof" }
      if (request.replaces !== undefined) {
        const { replaces } = request
        replaced = this.records.find(replaces.deviceId)
        const earlier = replaced?.publicKey
        if (
          earlier == null ||
          replaced?.revokedAt !== null ||
          replaced.via !== null ||
          replaced.origin !== origin ||
          (replaces.publicKey !== undefined && !Buffer.from(earlier).equals(replaces.publicKey)) ||
          !replaces.checkReplaces(earlier)
        ) {
          this.log.info("device.unsigned", "A sign-in's earlier device didn't check out.", {
            data: { origin, replaces: replaces.deviceId },
          })
          return { refused: "bad-proof" }
        }
      }
    }
    const code = codes.find(text)
    if (code === undefined) {
      this.log.info("device.unsigned", "A sign-in code was wrong, spent or expired.", {
        data: { origin },
      })
      return { refused: "code" }
    }
    if (signer.kind === "page") replaced = this.pageDevice(signer.cookie, origin)
    if (this.records.count() - (replaced === undefined ? 0 : 1) >= maxDevices)
      return { refused: "full" }
    // The same browser keeps the name the person gave it, as a page or with a new key.
    if (replaced !== undefined) name = replaced.name
    const createdAt = this.now()
    const credential = signer.kind === "page" ? mintCredential() : undefined
    const id = signer.kind === "page" ? credential!.id : signer.request.deviceId
    const token = credential?.token
    let retired: DeviceRecord | undefined
    this.records.transaction(() => {
      if (signer.kind === "page") {
        this.records.add({ id, name, secretHash: secretHash(credential!), createdAt, origin })
      } else {
        this.records.add({
          id,
          name,
          publicKey: signer.request.publicKey,
          createdAt,
          origin,
          binding: signer.binding,
        })
        this.poolKeys.stored(this.records.find(id)!, "enrol")
      }
      if (replaced !== undefined) retired = this.keepRevoke(replaced.id)
    })
    // Spent once the device is kept, so a store that can't write it leaves the code good.
    codes.spend(code)
    this.log.info(
      "device.minted",
      signer.kind === "page"
        ? "A device signed in with a sign-in code."
        : "A phone signed in over the tunnel with a key.",
      { data: { device: id, name, code, origin, replaced: replaced?.id ?? null } },
    )
    // The earlier device goes, here and on every linked machine: nothing would prove it again.
    if (retired !== undefined)
      this.poolKeys.committed(() => this.finishRevoked(retired!, id, "replaced"))
    if (signer.kind === "key") this.poolKeys.changed(id)
    this.noteSignIn({ id, name }, createdAt)
    return token === undefined ? { id, name, createdAt } : { id, name, createdAt, token }
  }

  /**
   * Signs out the device a page's cookie holds (`header`, the request's `Cookie`), as one
   * signing itself out from its own page (`origin`); resolves whether there was one to sign out.
   */
  signOut(header: string | undefined, origin: string | undefined): boolean {
    const record = this.cookieRecord(header)?.record
    if (record === undefined || record.revokedAt !== null || record.origin !== origin) return false
    this.revoked(record.id, record.id)
    return true
  }

  /** The `Set-Cookie` a page signed in from `origin` is answered: HttpOnly, SameSite=Strict. */
  cookie(credential: string, origin: string): string {
    return `${this.cookieName}=${credential}; ${this.cookieFlags(origin)}; Max-Age=${cookieSeconds}`
  }

  /** The `Set-Cookie` that clears a page's cookie. */
  clearCookie(origin: string | undefined): string {
    return `${this.cookieName}=; ${this.cookieFlags(origin)}; Max-Age=0`
  }

  // Secure wherever a browser keeps a Secure cookie: over https, or http on this machine's own
  // loopback. A page served over plain http elsewhere (a LAN address) would never get it back,
  // so it goes without, over a connection that is in the clear anyway.
  private cookieFlags(origin: string | undefined): string {
    const url = origin === undefined ? undefined : URL.parse(origin)
    const secure =
      url === undefined || url === null || url.protocol === "https:" || loopback.test(url.hostname)
    return `Path=/; HttpOnly; SameSite=Strict${secure ? "; Secure" : ""}`
  }

  /** Whether `origin` may sign in here: this runner's own page, or one of `trusted`. */
  signsIn(origin: string | undefined, trusted: readonly string[]): boolean {
    return origin !== undefined && (origin === this.page?.origin || trusted.includes(origin))
  }

  /**
   * Where a phone or browser comes in through this runner: its page's URL, or why it can't
   * (a desktop app's runner, no public address, no page build, the Machines switch off).
   */
  door(): Door {
    const listener = this.listener()
    if (listener === undefined) return { reason: "desktop" }
    const page = this.page
    if (page === undefined) return { reason: "no-address" }
    if (!listener.pageBuilt()) return { reason: "no-page" }
    if (!this.machines()) return { reason: "off" }
    return { url: page.url }
  }

  // ---- Sign-ins told once -------------------------------------------------------------------

  /** The sign-ins to tell the person of, newest first. */
  signInNotices(): DeviceSignIn[] {
    return this.records.signIns()
  }

  /** Marks sign-ins read, for every frontend. */
  readSignIns(ids: readonly string[]): void {
    if (this.records.readSignIns({ ids }) > 0) this.tellSignIns()
  }

  /** Calls `listener` with the sign-ins on each change, until it is undone. */
  onSignIns(listener: (signIns: DeviceSignIn[]) => void): () => void {
    this.told.add(listener)
    return () => this.told.delete(listener)
  }

  /** The sign-ins, then again on each change, newest of them only, until `signal` aborts. */
  async *watchSignIns(signal: AbortSignal): AsyncGenerator<DeviceSignIn[]> {
    let next: DeviceSignIn[] | undefined = this.records.signIns()
    let wake: (() => void) | undefined
    const undo = this.onSignIns((signIns) => {
      next = signIns
      wake?.()
    })
    const aborted = () => wake?.()
    signal.addEventListener("abort", aborted)
    try {
      while (!signal.aborted) {
        if (next !== undefined) {
          const signIns = next
          next = undefined
          yield signIns
          continue
        }
        // eslint-disable-next-line no-await-in-loop -- Waits for the next change, in turn.
        await new Promise<void>((resolve) => {
          wake = resolve
        })
        wake = undefined
      }
    } finally {
      undo()
      signal.removeEventListener("abort", aborted)
    }
  }

  private noteSignIn(device: { readonly id: string; readonly name: string }, at: number): void {
    try {
      this.records.addSignIn(
        { id: randomBytes(9).toString("base64url"), device, at },
        maxDeviceSignIns,
      )
      this.tellSignIns()
    } catch (error) {
      // A sign-in not told is a note missed, not a sign-in.
      this.log.warn("device.untold", "Novadeck could not keep a sign-in to tell.", {
        data: { device: device.id },
        err: error,
      })
    }
  }

  private tellSignIns(): void {
    const signIns = this.records.signIns()
    for (const listener of this.told) listener(signIns)
  }

  /**
   * Names a device anew: the owner or any device may. One not listed is NOT_FOUND. One of this
   * runner's own is renamed on every linked runner too (`onRenamed`).
   */
  rename(id: string, name: string, by: Session): Device {
    person(by, "Only the person's own connections name a device.")
    const device = this.list().find((listed) => listed.id === id)
    if (device === undefined || !this.records.rename(id, name))
      throw new DomainError("NOT_FOUND", "The runner has no such device.")
    if (device.from === null && !this.poolKeys.isPoolKey(this.records.find(id)!))
      for (const listener of this.renames) listener({ id, name })
    return { ...device, name }
  }

  /** Calls `listener` with each of this runner's own devices renamed, until it is undone. */
  onRenamed(listener: (device: { id: string; name: string }) => void): () => void {
    this.renames.add(listener)
    return () => this.renames.delete(listener)
  }

  /** This runner's own devices not revoked, by the names they go by now. */
  names(): { id: string; name: string }[] {
    return this.records
      .active()
      .filter(
        (device) => device.from === null && !this.poolKeys.isPoolKey(this.records.find(device.id)!),
      )
      .map(({ id, name }) => ({ id, name }))
  }

  /**
   * Renames the rows kept for the frontends the linked runner `runner` named, as it says they
   * are called now (`link.names`); ids it keeps none for are skipped.
   */
  renameFor(runner: string, devices: readonly { id: string; name: string }[]): void {
    for (const { id, name } of devices) {
      const held = this.records.findVia({ runner, device: id })
      // One revoked here keeps its name: no rename takes.
      if (held === undefined || held.name === name || !this.records.rename(held.id, name)) continue
      this.log.info("device.renamed", "A device was renamed at a linked runner's asking.", {
        data: { device: held.id, runner },
      })
    }
  }

  /** The device `by` is, or null for the owner (a desktop app is): how a page knows itself. */
  me(by: Session): Device | null {
    const id = by.device?.id
    return id === undefined ? null : (this.list().find((device) => device.id === id) ?? null)
  }

  /** The devices not revoked, oldest first, and whether each is connected now. */
  list(): Device[] {
    return this.records
      .active()
      .map((device) => ({ ...device, connected: this.sessions?.connected(device.id) ?? false }))
  }

  /**
   * Revokes a device's credential and ends its sessions. The owner or any device may revoke
   * any device: a device can already run anything here, and a lost phone must be removable
   * from another device. One of this runner's own is then revoked on every linked runner too
   * (`onRevoked`).
   */
  revoke(id: string, by: Session): void {
    person(by, "Only the person's own connections sign a device out.")
    if (!this.revoked(id, by.device?.id ?? null))
      throw new DomainError("NOT_FOUND", "The runner has no such device.")
  }

  // Revokes the device `id` as `by` asked (a device, or null for the owner): its sessions and
  // tickets end, and one of this runner's own is revoked on every linked runner too. Its sign-ins
  // are read where the owner signed it out, or a new key replaced it (which tells a sign-in of its
  // own): never where a device did, so one that signed in by a link someone else saw can't sign
  // itself out, or out of another device, to hide a sign-in from the person (revision 48). Whether
  // it was one not revoked yet.
  private revoked(id: string, by: string | null, why: DeviceEnd = "revoked"): boolean {
    const record = this.records.transaction(() => this.keepRevoke(id))
    if (record === undefined) return false
    this.poolKeys.committed(() => this.finishRevoked(record, by, why))
    this.poolKeys.changed(id)
    // Capacity work remains durable if this retry fails; the real revoke already committed.
    try {
      this.poolKeys.retryKeys()
    } catch (error) {
      this.log.warn("device.pending", "A pending key could not be retried.", { err: error })
    }
    return true
  }

  private keepRevoke(id: string): DeviceRecord | undefined {
    const record = this.records.find(id)
    if (record === undefined || !this.records.revoke(id, this.now())) return undefined
    this.poolKeys.stored(this.records.find(id)!, "revoke")
    return record
  }

  private finishRevoked(record: DeviceRecord, by: string | null, why: DeviceEnd): void {
    const { id } = record
    this.log.info("device.revoked", "A device's credential was revoked.", {
      data: { device: id, by },
    })
    // A moved close must be authenticated by the channel host before the wire
    // session tears its channel down. Other device endings keep their usual order.
    if (why !== "moved") this.sessions?.revoke(id)
    this.tickets.drop(id)
    // A listener that throws leaves the rest of the revocation to run.
    for (const listener of this.ends)
      try {
        listener(id, why)
      } catch (error) {
        this.log.warn("device.ended", "A listener of revoked devices failed.", { err: error })
      }
    if (why === "moved") this.sessions?.revoke(id)
    if ((by === null || why === "replaced") && this.records.readSignIns({ device: id }) > 0)
      this.tellSignIns()
    if (record.via === null && why !== "moved")
      for (const listener of this.revokes) listener({ id: record.id, name: record.name })
  }

  /** Calls `listener` with each of this runner's own devices revoked, until it is undone. */
  onRevoked(listener: (device: { id: string; name: string }) => void): () => void {
    this.revokes.add(listener)
    return () => this.revokes.delete(listener)
  }

  /**
   * Mints a credential for a frontend a linked runner named (`via`), as `name`, replacing the
   * one it held here: that row goes, and its sessions end. One revoked here (the person signed
   * it out on this runner) is minted over only where the person `asked`, else `null`. A web
   * page is given a ticket instead (`ticketFor`).
   */
  mintFor(via: Via, name: string, asked: boolean): string | null {
    const own = this.records.find(via.device)
    if (own !== undefined && this.poolKeys.isPoolKey(own)) return null
    const held = this.records.findVia(via)
    if (held !== undefined && held.revokedAt !== null && !asked) {
      this.log.info("device.unminted", "A linked runner asked for a device signed out here.", {
        data: { device: held.id, runner: via.runner },
      })
      return null
    }
    const active = held !== undefined && held.revokedAt === null ? 1 : 0
    if (this.records.count() - active >= maxDevices)
      throw new DomainError("CONFLICT", `The runner has ${maxDevices} devices; revoke one first.`)
    if (held !== undefined) {
      this.records.delete(held.id)
      this.sessions?.revoke(held.id)
    }
    const credential = mintCredential()
    this.records.add({
      id: credential.id,
      name,
      secretHash: secretHash(credential),
      createdAt: this.now(),
      via,
    })
    this.log.info("device.minted", "A device was given a credential at a linked runner's asking.", {
      data: {
        device: credential.id,
        name,
        runner: via.runner,
        replaced: held?.id ?? null,
      },
    })
    return credential.token
  }

  /**
   * A ticket for a web page a linked runner named (`via`), as `name`, from `origin`: good for
   * one handshake here within two minutes, as the device row kept for that page, made where
   * there is none yet. One revoked here is made again only where the person `asked`, else
   * `null`.
   */
  ticketFor(
    via: Via,
    name: string,
    asked: boolean,
    origin: string,
  ): { readonly ticket: string; readonly expiresAt: number } | null {
    const own = this.records.find(via.device)
    if (own !== undefined && this.poolKeys.isPoolKey(own)) return null
    let held = this.records.findVia(via)
    if (held !== undefined && held.revokedAt !== null && !asked) {
      this.log.info("device.unminted", "A linked runner asked for a device signed out here.", {
        data: { device: held.id, runner: via.runner },
      })
      return null
    }
    // The row stays the page's from one ticket to the next, unless signed out or for another
    // page; its credential is never given, so it is made and dropped.
    if (held === undefined || held.revokedAt !== null || held.origin !== origin) {
      const active = held !== undefined && held.revokedAt === null ? 1 : 0
      if (this.records.count() - active >= maxDevices)
        throw new DomainError("CONFLICT", `The runner has ${maxDevices} devices; revoke one first.`)
      if (held !== undefined) {
        this.records.delete(held.id)
        this.sessions?.revoke(held.id)
        this.tickets.drop(held.id)
      }
      const credential = mintCredential()
      this.records.add({
        id: credential.id,
        name,
        secretHash: secretHash(credential),
        createdAt: this.now(),
        via,
        origin,
      })
      this.log.info("device.minted", "A page was given a device at a linked runner's asking.", {
        data: { device: credential.id, name, runner: via.runner, origin },
      })
      held = this.records.find(credential.id)!
    } else if (held.name !== name) this.records.rename(held.id, name)
    return this.tickets.make(held.id, origin)
  }

  /**
   * Revokes the credential of a frontend a linked runner named (`via`), as when the person
   * signed it out there, and ends its sessions; one it never got is nothing to do.
   */
  revokeFor(via: Via): void {
    const held = this.records.findVia(via)
    if (held === undefined || !this.records.revoke(held.id, this.now())) return
    this.log.info(
      "device.revoked",
      "A device's credential was revoked at a linked runner's asking.",
      {
        data: { device: held.id, runner: via.runner },
      },
    )
    this.sessions?.revoke(held.id)
    this.tickets.drop(held.id)
    // Each stays to refuse a mint over it, as many as a runner's frontends need at most.
    this.records.trimRevokedVia(via.runner, maxRevokedVia)
  }

  /**
   * Forgets the devices minted at the asking of a runner no longer linked (`linked` are), and
   * ends their sessions: nothing could revoke them here any more.
   */
  forgetUnlinked(linked: readonly string[]): void {
    for (const id of this.records.unlinked(linked)) {
      this.records.delete(id)
      this.sessions?.revoke(id)
      this.log.info("device.forgotten", "A device minted for a runner no longer linked went.", {
        data: { device: id },
      })
    }
  }
}

// How many revoked devices minted at one linked runner's asking are kept.
const maxRevokedVia = 256

// Only the person's own sessions pass, the owner's or a device's: a linked runner's or an
// invite's don't.
const person = (session: Session, message: string): void => {
  const { principal } = session
  if (principal !== undefined && !("owner" in principal) && !("device" in principal))
    throw new DomainError("FORBIDDEN", message)
}

// Only the owner's session passes: a device's, a linked runner's or an invite's doesn't.
const owner = (session: Session, message: string): void => {
  const { principal } = session
  if (principal !== undefined && !("owner" in principal))
    throw new DomainError("FORBIDDEN", message)
}

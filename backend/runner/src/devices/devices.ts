import type { Log } from "@novadeck/log"
import {
  maxDevices,
  pageOrigin,
  type Device,
  type DeviceInvite,
  type MintedDevice,
} from "@novadeck/protocol"
import type { Session, Sessions, Verdict } from "@novadeck/wire/server"

import { DomainError } from "../errors.js"
import { logs } from "../log.js"
import { mintCredential, proves, readCredential, secretHash } from "./credential.js"
import type { DeviceRecords, Via } from "./records.js"
import { pageOf, SignIns } from "./sign-in.js"

/** What a device that calls `devices.mint` is told: only the owner may add a device. */
export const mintForbidden = "Only the owner's connection can add a device."

/** What `devices.invite` and `devices.pair` are told while the Machines switch is off here. */
// A server nobody has signed in to learns of the switch from a desktop that follows it, so the
// CLI's `sign-in` there says where to turn it on.
export const machinesOff =
  "Signing in a phone or browser is Experimental: turn on Machines in Preferences > Experimental, on a desktop that follows this machine."

export type DevicesOptions = {
  readonly now?: () => number
  readonly log?: Log
  /** Where others reach this runner (NOVADECK_PUBLIC_URL): its page is there. None makes no link. */
  readonly publicUrl?: string | undefined
  /**
   * Whether the person's Experimental Machines switch is on here, read at each call: off, no
   * sign-in link is made or traded. Off by default.
   */
  readonly machines?: () => boolean
}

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
  private readonly signIns: SignIns
  private readonly page: { readonly url: string; readonly origin: string } | undefined
  private readonly machines: () => boolean

  constructor(
    private readonly records: DeviceRecords,
    options: DevicesOptions = {},
  ) {
    this.now = options.now ?? Date.now
    this.log = options.log ?? logs.for("devices")
    this.signIns = new SignIns(() => this.now())
    this.page = options.publicUrl === undefined ? undefined : pageOf(options.publicUrl)
    this.machines = options.machines ?? (() => false)
  }

  /** The sessions whose devices these are: revoking one ends them, and listing asks them. */
  serve(sessions: Pick<Sessions, "revoke" | "connected">): void {
    this.sessions = sessions
  }

  /**
   * What a handshake's token proves of a device: the device, a refusal with why (`revoked`,
   * `expired`) to one that proves its credential still, `false` to one that doesn't or comes
   * from another page than the one it is bound to (`origin`, the connection's), or `undefined`
   * for a token that isn't a device's credential at all. A sign-in code proves itself too, as
   * good for `pair` alone.
   */
  verify(token: string | undefined, origin?: string): Verdict | undefined {
    const code = this.signIns.verify(token)
    if (code !== undefined) return code
    const credential = readCredential(token)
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
    const now = this.now()
    const reason =
      record.revokedAt !== null
        ? "revoked"
        : record.expiresAt !== null && record.expiresAt <= now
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
    try {
      this.records.seen(record.id, now)
    } catch (error) {
      // A store that can't write (a full disk) misses when it was last seen, not the device.
      this.log.warn("device.unseen", "Novadeck could not note when a device was last seen.", {
        data: { device: record.id },
        err: error,
      })
    }
    return { device: { id: record.id, name: record.name } }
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
      device: { id: credential.id, name, createdAt, lastSeenAt: null, connected: false },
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
    if (this.page === undefined)
      throw new DomainError(
        "CONFLICT",
        "This runner has no address a phone or browser reaches it at: set NOVADECK_PUBLIC_URL.",
      )
    const { id, ...invite } = this.signIns.make(this.page.url)
    this.log.info("device.invited", "A sign-in link was made.", {
      data: { code: id, by: by.device?.id ?? null },
    })
    return invite
  }

  /**
   * Trades the sign-in code `by` proved itself with for a device named `name`, bound to the
   * page its connection came from: once only. FORBIDDEN while the Machines switch is off, for a
   * session that holds no code, one from no web page, or a code spent meanwhile; a CONFLICT at
   * `maxDevices`.
   */
  pair(name: string, by: Session): MintedDevice {
    const principal = by.principal
    const code = principal !== undefined && "signIn" in principal ? principal.signIn.id : undefined
    if (code === undefined)
      throw new DomainError("FORBIDDEN", "Only a sign-in code is traded for a device.")
    if (!this.machines()) throw new DomainError("FORBIDDEN", machinesOff)
    // A code is a page's to trade: a client that names no page would get a credential bound to
    // none, good from anywhere.
    const origin = by.origin
    if (origin === undefined || !pageOrigin.safeParse(origin).success)
      throw new DomainError("FORBIDDEN", "A sign-in code is traded only from a web page.")
    if (this.records.count() >= maxDevices)
      throw new DomainError("CONFLICT", `The runner has ${maxDevices} devices; revoke one first.`)
    if (!this.signIns.good(code))
      throw new DomainError("FORBIDDEN", "That sign-in code is spent or has expired.")
    const credential = mintCredential()
    const createdAt = this.now()
    this.records.add({
      id: credential.id,
      name,
      secretHash: secretHash(credential),
      createdAt,
      origin,
    })
    // Spent once the device is kept, so a store that can't write it leaves the code good.
    this.signIns.spend(code)
    this.log.info("device.minted", "A device signed in with a sign-in code.", {
      data: { device: credential.id, name, code, origin },
    })
    return {
      device: { id: credential.id, name, createdAt, lastSeenAt: null, connected: false },
      credential: credential.token,
    }
  }

  /** Names a device anew: the owner or any device may. One not listed is NOT_FOUND. */
  rename(id: string, name: string, by: Session): Device {
    person(by, "Only the person's own connections name a device.")
    if (!this.records.rename(id, name))
      throw new DomainError("NOT_FOUND", "The runner has no such device.")
    const device = this.list().find((listed) => listed.id === id)
    if (device === undefined) throw new DomainError("NOT_FOUND", "The runner has no such device.")
    return device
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
    if (!this.records.revoke(id, this.now()))
      throw new DomainError("NOT_FOUND", "The runner has no such device.")
    this.log.info("device.revoked", "A device's credential was revoked.", {
      data: { device: id, by: by.device?.id ?? null },
    })
    this.sessions?.revoke(id)
    const record = this.records.find(id)
    if (record !== undefined && record.via === null)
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
   * it out on this runner) is minted over only where the person `asked`, else `null`. A
   * frontend that is a web page names its `origin`, the only one the credential is good from.
   */
  mintFor(via: Via, name: string, asked: boolean, origin?: string): string | null {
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
      ...(origin !== undefined && { origin }),
    })
    this.log.info("device.minted", "A device was given a credential at a linked runner's asking.", {
      data: {
        device: credential.id,
        name,
        runner: via.runner,
        replaced: held?.id ?? null,
        origin: origin ?? null,
      },
    })
    return credential.token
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

// Only the person's own sessions pass, the owner's or a device's: a linked runner's, an
// invite's or a sign-in code's don't.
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

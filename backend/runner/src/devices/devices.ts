import type { Log } from "@novadeck/log"
import { maxDevices, type Device, type MintedDevice } from "@novadeck/protocol"
import type { Session, Sessions, Verdict } from "@novadeck/wire/server"

import { DomainError } from "../errors.js"
import { logs } from "../log.js"
import { mintCredential, proves, readCredential, secretHash } from "./credential.js"
import type { DeviceRecords, Via } from "./records.js"

/** What a device that calls `devices.mint` is told: only the owner may add a device. */
export const mintForbidden = "Only the owner's connection can add a device."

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

  constructor(
    private readonly records: DeviceRecords,
    options: { readonly now?: () => number; readonly log?: Log } = {},
  ) {
    this.now = options.now ?? Date.now
    this.log = options.log ?? logs.for("devices")
  }

  /** The sessions whose devices these are: revoking one ends them, and listing asks them. */
  serve(sessions: Pick<Sessions, "revoke" | "connected">): void {
    this.sessions = sessions
  }

  /**
   * What a handshake's token proves of a device: the device, a refusal with why (`revoked`,
   * `expired`) to one that proves its credential still, `false` to one that doesn't, or
   * `undefined` for a token that isn't a device's credential at all.
   */
  verify(token: string | undefined): Verdict | undefined {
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

  /** The devices not revoked, oldest first, and whether each is connected now. */
  list(): Device[] {
    return this.records
      .active()
      .map((device) => ({ ...device, connected: this.sessions?.connected(device.id) ?? false }))
  }

  /**
   * Revokes a device's credential and ends its sessions. The owner may revoke any device, a
   * device only itself. One of this runner's own is then revoked on every linked runner too
   * (`onRevoked`).
   */
  revoke(id: string, by: Session): void {
    const principal = by.principal
    const owner = principal === undefined || "owner" in principal
    if (!owner && by.device?.id !== id)
      throw new DomainError("FORBIDDEN", "A device can revoke only itself.")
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
   * it out on this runner) is minted over only where the person `asked`, else `null`.
   */
  mintFor(via: Via, name: string, asked: boolean): string | null {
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
      data: { device: credential.id, name, runner: via.runner, replaced: held?.id ?? null },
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

// Only the owner's session passes: a device's, a linked runner's or an invite's doesn't.
const owner = (session: Session, message: string): void => {
  const { principal } = session
  if (principal !== undefined && !("owner" in principal))
    throw new DomainError("FORBIDDEN", message)
}

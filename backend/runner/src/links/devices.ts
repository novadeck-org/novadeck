// The person's frontends as devices of linked runners (architecture/multi-runner-frontend.md,
// "Credentials"): a frontend asks its own runner for a credential on a machine it follows
// (`machines.credential`), which asks that machine to mint one over the link (`link.device`);
// a device the person signs out here is signed out on every linked machine, and a machine that
// can't be reached then is told once it is back (`links.revokes`). A device renamed here is
// renamed there too (`link.names`): at once where the link is up, and on every machine each time
// its link comes up, with every device's name, so one away hears it once it is back.
import { createHash } from "node:crypto"

import type { Log } from "@novadeck/log"
import {
  contract,
  type LinkedDevice,
  type MachineCredential,
  type LinkedCredential,
} from "@novadeck/protocol"
import { normalize, WireError } from "@novadeck/wire"
import { serves } from "@novadeck/wire/client"
import type { Session } from "@novadeck/wire/server"

import type { Devices } from "../devices/devices.js"
import type { DeviceRecords } from "../devices/records.js"
import { DomainError } from "../errors.js"
import { logs } from "../log.js"
import type { Links, LinkSession } from "./links.js"
import type { LinkRecords } from "./records.js"

// The id an owner's page at `origin` goes by on linked runners: its own, as the app's is.
const pageOf = (app: string, origin: string): string =>
  createHash("sha256").update(`${app}\0${origin}`).digest("base64url").slice(0, 22)

// How long a linked runner has to answer a mint or a revoke.
const askMs = 15_000
// How many revokes wait for one linked runner at most: the oldest go past it.
const maxPendingRevokes = 256
// The revision from which `link.device` binds a credential to the page that asked (`origin`).
const pageOriginSince = 39

export type LinkDevicesOptions = {
  readonly links: Pick<Links, "runner" | "runners" | "untold" | "session" | "subscribe" | "onDrop">
  readonly records: Pick<LinkRecords, "revokes" | "keepRevokes">
  readonly devices: Pick<
    Devices,
    | "mintFor"
    | "ticketFor"
    | "revokeFor"
    | "onRevoked"
    | "forgetUnlinked"
    | "onRenamed"
    | "names"
    | "renameFor"
  >
  readonly deviceRecords: Pick<DeviceRecords, "find">
  /** The id this runner names its owner's frontend by: its desktop app's. */
  readonly appId: () => string
  readonly poolKey?: (id: string) => boolean
  readonly log?: Log
}

/** The person's frontends as devices of the linked runners. */
export class LinkDevices {
  private readonly log: Log
  // The linked runners whose pending revokes are being sent now.
  private readonly sending = new Set<string>()
  // The link connections told every device's name, as each must be once it is up.
  private readonly toldNames = new WeakSet<LinkSession>()
  private readonly undo: (() => void)[] = []
  private closed = false

  constructor(private readonly options: LinkDevicesOptions) {
    this.log = options.log ?? logs.for("links")
    this.undo.push(
      options.devices.onRevoked((device) => this.revoked(device.id)),
      options.devices.onRenamed((device) => this.renamed(device)),
      // A link that comes up takes what waits for it, and every device's name; one removed takes
      // the devices minted at its asking.
      options.links.subscribe(() => {
        const linked = options.links.runners()
        options.devices.forgetUnlinked(linked)
        for (const runnerId of linked) {
          void this.flush(runnerId)
          void this.tellNames(runnerId)
        }
      }),
      // A machine removed here takes the revokes that wait for it before it forgets the link.
      options.links.onDrop((runnerId, link) => this.flush(runnerId, link)),
    )
  }

  // ---- machines.credential: this runner's frontend asks -------------------------------------

  /**
   * A credential on the linked runner `id` for the frontend `session` is: the owner's is this
   * runner's desktop app, a device is itself. A web page's (a session with an origin) is a
   * ticket, good for one handshake there within two minutes (`expiresAt`). Null where that
   * runner signed it out, and the person didn't ask to sign in again.
   */
  async credential(id: string, asked: boolean, session: Session): Promise<MachineCredential> {
    const device = this.named(session)
    if ("id" in device && this.options.poolKey?.(device.id))
      return { credential: null, refused: "outdated" }
    const machine = this.options.links.runner(id)
    if (machine === undefined)
      throw new DomainError("NOT_FOUND", "This runner isn't linked to that machine.")
    const link = this.options.links.session(id)
    if (link === undefined) return { credential: null, refused: "unreachable" }
    // A web page's credential there is a ticket bound to the page, which a runner before 39
    // can't give: it would mint a credential good from anywhere, so a page asks it for none.
    const origin = session.origin
    if (
      !serves(contract, ["link", "device"], link.revision) ||
      (origin !== undefined && link.revision < pageOriginSince)
    )
      return { credential: null, refused: "outdated" }
    try {
      const { credential, expiresAt } = await link.client.link.device(
        { device, revoke: false, ...(asked && { asked }), ...(origin !== undefined && { origin }) },
        { signal: AbortSignal.timeout(askMs) },
      )
      this.log.info("link.device-minted", "A linked runner gave a frontend a credential.", {
        data: { runner: id, app: "app" in device, signedOut: credential === null },
      })
      if (credential === null) return { credential, refused: "signed-out" }
      return expiresAt === undefined ? { credential } : { credential, expiresAt }
    } catch (error) {
      const refused = normalize(error)
      const code = refused instanceof WireError ? refused.code : undefined
      this.log.warn("link.device-refused", "A linked runner gave no credential.", {
        data: { runner: id, code: code ?? null },
      })
      // That runner's own words where it said why (full, say); a link lost on the way is one
      // that isn't up.
      if (code === "CONFLICT" && refused instanceof Error)
        throw new DomainError("CONFLICT", `${machine.word}: ${refused.message}`)
      return { credential: null, refused: "unreachable" }
    }
  }

  // The frontend a session is, as linked runners name it.
  private named(session: Session): LinkedDevice {
    const principal = session.principal
    if (principal === undefined || "owner" in principal) {
      const app = this.options.appId()
      // A page holding the owner's token (as `pnpm dev:web`'s) is a frontend of its own there:
      // named as the desktop app, each would replace the other's row in turn.
      return session.origin === undefined ? { app } : { app: pageOf(app, session.origin) }
    }
    if ("device" in principal) {
      // A frontend minted here at a linked runner's asking follows machines from that runner:
      // asked here, its credentials would outlive the person signing it out there.
      if (this.options.deviceRecords.find(principal.device.id)?.via)
        throw new DomainError("FORBIDDEN", "A machine's frontend follows machines from its own.")
      // By the name it goes by now: the session's is the one it had when it connected, and a
      // ticket's name renames the row there.
      const name =
        this.options.deviceRecords.find(principal.device.id)?.name ?? principal.device.name
      return { id: principal.device.id, name }
    }
    throw new DomainError("FORBIDDEN", "Only the person's frontends follow machines.")
  }

  // ---- link.device: a linked runner asks for one of its frontends --------------------------

  /** Mints, or revokes, a credential here for the frontend the linked runner names. */
  device(
    input: {
      readonly device: LinkedDevice
      readonly revoke: boolean
      readonly asked?: boolean | undefined
      readonly origin?: string | undefined
    },
    session: Session,
  ): LinkedCredential {
    const principal = session.principal
    const runnerId = principal !== undefined && "link" in principal ? principal.link.runnerId : ""
    const runner = this.options.links.runner(runnerId)
    if (runner === undefined)
      throw new DomainError("FORBIDDEN", "Only a linked runner names its frontends.")
    const via = {
      runner: runnerId,
      device: "app" in input.device ? input.device.app : input.device.id,
    }
    if (input.revoke) {
      this.options.devices.revokeFor(via)
      return { credential: null }
    }
    // The desktop app goes by its runner's name here, a device by its own.
    const name =
      "app" in input.device ? `${runner.name.slice(0, 60).trim()} app` : input.device.name
    // A web page is given a ticket, never a credential it would keep.
    if (input.origin !== undefined) {
      const ticket = this.options.devices.ticketFor(via, name, input.asked === true, input.origin)
      return ticket === null
        ? { credential: null }
        : { credential: ticket.ticket, expiresAt: ticket.expiresAt }
    }
    return { credential: this.options.devices.mintFor(via, name, input.asked === true) }
  }

  // ---- link.names: a linked runner's devices renamed -----------------------------------------

  /** Renames the rows kept here for the linked runner's devices, as it says they are called. */
  names(devices: readonly { id: string; name: string }[], session: Session): void {
    const principal = session.principal
    const runnerId = principal !== undefined && "link" in principal ? principal.link.runnerId : ""
    if (this.options.links.runner(runnerId) === undefined)
      throw new DomainError("FORBIDDEN", "Only a linked runner names its devices.")
    this.options.devices.renameFor(runnerId, devices)
  }

  // One of this runner's devices was renamed: every linked runner up now renames its row too.
  // One away hears every name once its link is up again.
  private renamed(device: { id: string; name: string }): void {
    for (const runnerId of this.options.links.runners()) {
      const link = this.options.links.session(runnerId)
      if (link !== undefined) void this.sendNames(runnerId, link, [device])
    }
  }

  // Tells a linked runner every device's name, once per connection of its link.
  private async tellNames(runnerId: string): Promise<void> {
    const link = this.options.links.session(runnerId)
    if (this.closed || link === undefined || this.toldNames.has(link)) return
    this.toldNames.add(link)
    const devices = this.options.devices.names()
    if (devices.length > 0) await this.sendNames(runnerId, link, devices)
  }

  private async sendNames(
    runnerId: string,
    link: LinkSession,
    devices: readonly { id: string; name: string }[],
  ): Promise<void> {
    // A runner before 40 keeps the name it was given.
    if (!serves(contract, ["link", "names"], link.revision)) return
    try {
      await link.client.link.names(
        { devices: [...devices] },
        { signal: AbortSignal.timeout(askMs) },
      )
    } catch (error) {
      // Told again in full once the links change, as when this one comes up again; until then a
      // rename it didn't take waits.
      this.toldNames.delete(link)
      this.log.info("link.names-wait", "A linked runner didn't take the devices' names.", {
        data: { runner: runnerId },
        err: error,
      })
    }
  }

  // ---- The revoke cascade -------------------------------------------------------------------

  // One of this runner's devices was revoked: every linked runner revokes it too, now or once
  // it can be reached.
  private revoked(deviceId: string): void {
    // A machine removed here, yet to be told, takes it too, before it is.
    for (const runnerId of [...this.options.links.runners(), ...this.options.links.untold()]) {
      const pending = this.options.records.revokes(runnerId).filter((id) => id !== deviceId)
      pending.push(deviceId)
      if (pending.length > maxPendingRevokes)
        this.log.warn("link.revokes-dropped", "Revokes waiting for a linked runner were dropped.", {
          data: { runner: runnerId, dropped: pending.length - maxPendingRevokes },
        })
      this.options.records.keepRevokes(runnerId, pending.slice(-maxPendingRevokes))
      void this.flush(runnerId)
    }
  }

  // Sends the revokes waiting for a linked runner, while its link is up (or over `over`, a
  // removed one's); what fails waits for the next time it comes up.
  private async flush(runnerId: string, over?: LinkSession): Promise<void> {
    if (this.closed || this.sending.has(runnerId)) return
    if (this.options.records.revokes(runnerId).length === 0) return
    const link = over ?? this.options.links.session(runnerId)
    if (link === undefined || !serves(contract, ["link", "device"], link.revision)) return
    this.sending.add(runnerId)
    try {
      for (;;) {
        const [next] = this.options.records.revokes(runnerId)
        if (next === undefined || this.closed) return
        const name = this.options.deviceRecords.find(next)?.name ?? "Device"
        // eslint-disable-next-line no-await-in-loop -- One revoke at a time, in order.
        await link.client.link.device(
          { device: { id: next, name }, revoke: true },
          { signal: AbortSignal.timeout(askMs) },
        )
        this.options.records.keepRevokes(
          runnerId,
          this.options.records.revokes(runnerId).filter((id) => id !== next),
        )
        this.log.info("link.device-revoked", "A linked runner revoked a device signed out here.", {
          data: { runner: runnerId, device: next },
        })
      }
    } catch (error) {
      this.log.info("link.revoke-waits", "A revoke waits for a linked runner to take it.", {
        data: { runner: runnerId },
        err: error,
      })
    } finally {
      this.sending.delete(runnerId)
    }
  }

  close(): void {
    this.closed = true
    for (const undo of this.undo.splice(0)) undo()
  }
}

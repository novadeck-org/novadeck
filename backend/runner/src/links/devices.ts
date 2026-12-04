// The person's frontends as devices of linked runners (architecture/multi-runner-frontend.md,
// "Credentials"): a frontend asks its own runner for a credential on a machine it follows
// (`machines.credential`), which asks that machine to mint one over the link (`link.device`);
// a device the person signs out here is signed out on every linked machine, and a machine that
// can't be reached then is told once it is back (`links.revokes`).
import type { Log } from "@novadeck/log"
import { contract, type LinkedDevice, type MachineCredential } from "@novadeck/protocol"
import { normalize, WireError } from "@novadeck/wire"
import { serves } from "@novadeck/wire/client"
import type { Session } from "@novadeck/wire/server"

import type { Devices } from "../devices/devices.js"
import type { DeviceRecords } from "../devices/records.js"
import { DomainError } from "../errors.js"
import { logs } from "../log.js"
import type { Links } from "./links.js"
import type { LinkRecords } from "./records.js"

// How long a linked runner has to answer a mint or a revoke.
const askMs = 15_000
// How many revokes wait for one linked runner at most: the oldest go past it.
const maxPendingRevokes = 256

export type LinkDevicesOptions = {
  readonly links: Pick<Links, "runner" | "runners" | "session" | "subscribe">
  readonly records: Pick<LinkRecords, "revokes" | "keepRevokes">
  readonly devices: Pick<Devices, "mintFor" | "revokeFor" | "onRevoked">
  readonly deviceRecords: Pick<DeviceRecords, "find">
  /** The id this runner names its owner's frontend by: its desktop app's. */
  readonly appId: () => string
  readonly log?: Log
}

/** The person's frontends as devices of the linked runners. */
export class LinkDevices {
  private readonly log: Log
  // The linked runners whose pending revokes are being sent now.
  private readonly sending = new Set<string>()
  private readonly undo: (() => void)[] = []
  private closed = false

  constructor(private readonly options: LinkDevicesOptions) {
    this.log = options.log ?? logs.for("links")
    this.undo.push(
      options.devices.onRevoked((device) => this.revoked(device.id)),
      // A link that comes up takes what waits for it.
      options.links.subscribe(() => {
        for (const runnerId of options.links.runners()) void this.flush(runnerId)
      }),
    )
  }

  // ---- machines.credential: this runner's frontend asks -------------------------------------

  /**
   * A credential on the linked runner `id` for the frontend `session` is: the owner's is this
   * runner's desktop app, a device is itself. Null where that runner signed it out, and the
   * person didn't ask to sign in again.
   */
  async credential(id: string, asked: boolean, session: Session): Promise<MachineCredential> {
    const device = this.named(session)
    const machine = this.options.links.runner(id)
    if (machine === undefined)
      throw new DomainError("NOT_FOUND", "This runner isn't linked to that machine.")
    const link = this.options.links.session(id)
    if (link === undefined)
      throw new DomainError("CONFLICT", `${machine.word} can't be reached now.`)
    if (!serves(contract, ["link", "device"], link.revision))
      throw new DomainError(
        "CONFLICT",
        `${machine.word} runs an older Novadeck: update Novadeck there to follow it.`,
      )
    try {
      const answer = await link.client.link.device(
        { device, revoke: false, ...(asked && { asked }) },
        { signal: AbortSignal.timeout(askMs) },
      )
      this.log.info("link.device-minted", "A linked runner gave a frontend a credential.", {
        data: { runner: id, app: "app" in device, signedOut: answer.credential === null },
      })
      return answer
    } catch (error) {
      const refused = normalize(error)
      const code = refused instanceof WireError ? refused.code : undefined
      this.log.warn("link.device-refused", "A linked runner gave no credential.", {
        data: { runner: id, code: code ?? null },
      })
      // That runner's own words where it said why (full, say); else that it didn't answer.
      throw new DomainError(
        "CONFLICT",
        code === "CONFLICT" && refused instanceof Error
          ? `${machine.word}: ${refused.message}`
          : `${machine.word} didn't give a credential: try again.`,
      )
    }
  }

  // The frontend a session is, as linked runners name it.
  private named(session: Session): LinkedDevice {
    const principal = session.principal
    if (principal === undefined || "owner" in principal) return { app: this.options.appId() }
    if ("device" in principal) return { id: principal.device.id, name: principal.device.name }
    throw new DomainError("FORBIDDEN", "Only the person's frontends follow machines.")
  }

  // ---- link.device: a linked runner asks for one of its frontends --------------------------

  /** Mints, or revokes, a credential here for the frontend the linked runner names. */
  device(
    input: {
      readonly device: LinkedDevice
      readonly revoke: boolean
      readonly asked?: boolean | undefined
    },
    session: Session,
  ): MachineCredential {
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
    return { credential: this.options.devices.mintFor(via, name, input.asked === true) }
  }

  // ---- The revoke cascade -------------------------------------------------------------------

  // One of this runner's devices was revoked: every linked runner revokes it too, now or once
  // it can be reached.
  private revoked(deviceId: string): void {
    for (const runnerId of this.options.links.runners()) {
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

  // Sends the revokes waiting for a linked runner, while its link is up; what fails waits for
  // the next time it comes up.
  private async flush(runnerId: string): Promise<void> {
    if (this.closed || this.sending.has(runnerId)) return
    if (this.options.records.revokes(runnerId).length === 0) return
    const link = this.options.links.session(runnerId)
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

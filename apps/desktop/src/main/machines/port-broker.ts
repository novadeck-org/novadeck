import { maxWebSocketMessageBytes } from "@novadeck/protocol"
import { deviceUrl } from "@novadeck/runner-client"
import { portChannel, type Channel } from "@novadeck/wire"
import { mainPort } from "@novadeck/wire/electron"
import { relaySocket, type RelayOutcome } from "@novadeck/wire/server"
import type { IpcMainEvent, MessageChannelMain } from "electron"

import { machinePortChannel } from "../../bridge.js"
import type { MachineLinks } from "./links.js"

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Request = { readonly id: string; readonly machine: string }

/** A page's request for a port, `{ id, machine }`, when it is one. */
export const parseMachineRequest = (value: unknown): Request | undefined => {
  if (typeof value !== "object" || value === null) return undefined
  const { id, machine } = value as Record<string, unknown>
  if (typeof id !== "string" || id.length === 0 || id.length > 128) return undefined
  if (typeof machine !== "string" || !uuid.test(machine)) return undefined
  return { id, machine }
}

export type MachinePorts = {
  /** Closes every relay, as the app quits. */
  close(): void
}

/**
 * Hands each page that asks a port to another machine, from Electron's main process. The page's
 * request `{ id, machine }` is answered at once with a port, so it never waits on a credential;
 * the other end is then relayed to the machine's device address with the credential main holds
 * in the handshake (`relaySocket`). A machine with no address here, no credential to be had or
 * no answer closes the port, which the page sees as a disconnect.
 */
export const machinePorts = (options: {
  readonly ipc: {
    on(channel: string, listener: (event: IpcMainEvent, value: unknown) => void): unknown
  }
  readonly allow: (event: IpcMainEvent) => boolean
  readonly channel: () => Pick<MessageChannelMain, "port1" | "port2">
  readonly links: MachineLinks
  /** The link address the own runner dials a machine at; see `OwnRunner.address`. */
  readonly address: (machine: string) => Promise<string | null | undefined>
  /** Opens the relay; `relaySocket` unless a test stands in. */
  readonly relay?: typeof relaySocket
  readonly sendBudgetBytes?: number
  readonly heartbeatMs?: number
}): MachinePorts => {
  const relay = options.relay ?? relaySocket
  const open = new Set<{ close(): void }>()
  let closed = false
  const connect = async (machine: string, page: Channel): Promise<void> => {
    const address = await options.address(machine)
    const url = typeof address === "string" ? deviceUrl(address) : null
    if (url === null) return page.close()
    const token = await options.links.credential(machine)
    if (token === undefined || closed || !page.open) return page.close()
    const handle = relay({
      page,
      url,
      token,
      server: machine,
      maxPayloadBytes: maxWebSocketMessageBytes,
      sendBudgetBytes: options.sendBudgetBytes ?? 16 * 1024 * 1024,
      heartbeatMs: options.heartbeatMs ?? 15_000,
      outcome: (outcome: RelayOutcome) => {
        if (outcome.type === "refused") void options.links.refused(machine, outcome.reason, token)
      },
    })
    open.add(handle)
    void page.closed.then(() => open.delete(handle))
  }
  options.ipc.on(machinePortChannel, (event, value) => {
    const request = parseMachineRequest(value)
    if (request === undefined || !options.allow(event) || closed) return
    const { port1, port2 } = options.channel()
    event.sender.postMessage(machinePortChannel, request.id, [port2])
    const page = portChannel(mainPort(port1))
    // Frames the page sends meanwhile wait in the port's queue until `relaySocket` listens.
    void connect(request.machine, page).catch(() => page.close())
  })
  return {
    close() {
      closed = true
      for (const handle of open) handle.close()
      open.clear()
    },
  }
}

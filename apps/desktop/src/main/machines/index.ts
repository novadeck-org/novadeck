import type { Log } from "@novadeck/log"
import { relayDialler } from "@novadeck/runner/peer"
import type {
  IpcMainEvent,
  IpcMainInvokeEvent,
  MessageChannelMain,
  MessagePortMain,
} from "electron"

import { tunnelOverrides } from "../../runner/tunnel.js"
import type { KeyStorage } from "../transcript-key.js"
import { registerMachineAccessIpc, tellMachineAccess } from "./access-ipc.js"
import { credentialStore } from "./credentials.js"
import { machineLinks } from "./links.js"
import { ownRunner } from "./own-runner.js"
import { machinePorts } from "./port-broker.js"

type Ipc = {
  on(channel: string, listener: (event: IpcMainEvent, value: unknown) => void): unknown
  handle(
    channel: string,
    listener: (event: IpcMainInvokeEvent, value: unknown) => Promise<boolean>,
  ): unknown
}

/**
 * Following other machines, in the main process: pages ask for ports to a machine, main relays
 * each with a credential it keeps, and tells every window why it has none. Starts nothing until
 * a page asks for a port or signs in; a page asks only with the Machines switch on.
 * Returns what ends it, as the app quits: sockets first, then the own runner client.
 */
export const followMachines = (options: {
  readonly ipc: Ipc
  readonly fromApp: (event: IpcMainEvent | IpcMainInvokeEvent) => boolean
  readonly pages: () => readonly { send(channel: string, ...args: unknown[]): void }[]
  readonly channel: () => Pick<MessageChannelMain, "port1" | "port2">
  readonly deliver: (port: MessagePortMain) => boolean
  readonly storage: KeyStorage
  readonly platform: NodeJS.Platform
  readonly file: string
  readonly log: Log
}): { close(): Promise<void> } => {
  const runner = ownRunner({
    deliver: options.deliver,
    channel: options.channel,
    warn: (message, error) => options.log.warn("machines.own-runner", message, { err: error }),
  })
  const links = machineLinks({
    store: credentialStore({
      storage: options.storage,
      platform: options.platform,
      file: options.file,
      log: options.log,
    }),
    mint: runner.mint,
    warn: (message, error) => options.log.warn("machines.links", message, { err: error }),
  })
  links.watch(tellMachineAccess(options.pages))
  registerMachineAccessIpc(options.ipc, {
    fromApp: options.fromApp,
    access: links.access,
    signIn: links.signIn,
  })
  const ports = machinePorts({
    ipc: options.ipc,
    allow: options.fromApp,
    channel: options.channel,
    links,
    address: runner.address,
    dial: relayDialler(tunnelOverrides(process.env).link),
  })
  return {
    close: async () => {
      ports.close()
      await runner.close()
    },
  }
}

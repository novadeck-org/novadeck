import type { MachineAccess } from "@novadeck/protocol/bridge"
import type { IpcMainEvent, IpcMainInvokeEvent } from "electron"

import {
  machineAccessChannel,
  machineAccessRequestChannel,
  machineSignInChannel,
} from "../../bridge.js"
import { parseMachineRequest } from "./port-broker.js"

type Page = { send(channel: string, ...args: unknown[]): void }

/** Tells each of these pages each machine's `MachineAccess`, on each change. */
export const tellMachineAccess =
  (pages: () => readonly Page[]) =>
  (access: Readonly<Record<string, MachineAccess>>): void => {
    for (const page of pages()) page.send(machineAccessChannel, access)
  }

/**
 * Answers a page's request to be told the current access, as it asks each time it starts
 * listening, and its request to sign in again on a machine. Both are dropped from any page but
 * the app's own.
 */
export const registerMachineAccessIpc = (
  ipc: {
    on(channel: string, listener: (event: IpcMainEvent) => void): unknown
    handle(
      channel: string,
      listener: (event: IpcMainInvokeEvent, machine: unknown) => Promise<boolean>,
    ): unknown
  },
  options: {
    readonly fromApp: (event: IpcMainEvent | IpcMainInvokeEvent) => boolean
    readonly access: () => Readonly<Record<string, MachineAccess>>
    readonly signIn: (machine: string) => Promise<boolean>
  },
): void => {
  ipc.on(machineAccessRequestChannel, (event) => {
    if (options.fromApp(event)) event.sender.send(machineAccessChannel, options.access())
  })
  ipc.handle(machineSignInChannel, async (event, machine) => {
    if (!options.fromApp(event)) return false
    const checked = parseMachineRequest({ id: "-", machine })
    return checked === undefined ? false : options.signIn(checked.machine)
  })
}

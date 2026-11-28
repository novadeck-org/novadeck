import { parseKeepAwakeWish, type KeepAwakeWish } from "@novadeck/protocol/bridge"
import type { IpcMainEvent } from "electron"

import {
  keepAwakeChannel,
  keepAwakeHoldingChannel,
  keepAwakeHoldingRequestChannel,
} from "../../bridge.js"

type KeepAwakeIpc = {
  on(channel: string, listener: (event: IpcMainEvent, value: unknown) => void): unknown
}

/**
 * Follows the page's word on what the person wishes. `fromApp` tells a report of the app's own
 * page from any other's, which is dropped, as is anything but a `KeepAwakeWish` or a boolean,
 * which an older page sends for "while agents work".
 */
export const registerKeepAwakeIpc = (
  ipc: KeepAwakeIpc,
  fromApp: (event: IpcMainEvent) => boolean,
  wish: (wish: KeepAwakeWish) => void,
): void => {
  ipc.on(keepAwakeChannel, (event, value) => {
    if (!fromApp(event)) return
    if (typeof value === "boolean") return wish({ on: value, always: false, until: null })
    const parsed = parseKeepAwakeWish(value)
    if (parsed) wish(parsed)
  })
}

/** Something that takes a message from the main process: a window's page. */
export type Page = { send(channel: string, ...args: unknown[]): void }

/** Tells each of these pages whether the computer is being kept awake, on each change. */
export const tellKeepAwake =
  (pages: () => readonly Page[]) =>
  (holding: boolean): void => {
    for (const page of pages()) page.send(keepAwakeHoldingChannel, holding)
  }

/**
 * Answers the page's request to be told whether the computer is kept awake, as it asks each time
 * it starts listening, so a page that loaded again learns the current state. Requests from any
 * page but the app's own are dropped.
 */
export const registerKeepAwakeHoldingIpc = (
  ipc: { on(channel: string, listener: (event: IpcMainEvent) => void): unknown },
  fromApp: (event: IpcMainEvent) => boolean,
  holding: () => boolean,
): void => {
  ipc.on(keepAwakeHoldingRequestChannel, (event) => {
    if (fromApp(event)) event.sender.send(keepAwakeHoldingChannel, holding())
  })
}

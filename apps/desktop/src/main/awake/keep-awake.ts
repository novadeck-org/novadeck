import { parseKeepAwakeWish, type KeepAwakeWish } from "@novadeck/protocol/bridge"
import type { IpcMainEvent } from "electron"

import {
  keepAwakeChannel,
  keepAwakeHoldingChannel,
  keepAwakeHoldingRequestChannel,
} from "../../bridge.js"

/** A hold that keeps the computer from sleeping on its own until it is released. */
export type Hold = { release(): void }

/** The clock and timer the wish's end is kept by, as the globals unless a test gives its own. */
export type Clock = {
  now(): number
  after(ms: number, run: () => void): unknown
  cancel(timer: unknown): void
}

const systemClock: Clock = {
  now: () => Date.now(),
  after: (ms, run) => setTimeout(run, ms),
  cancel: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
}

// The longest a timer waits before the wish's end is checked against the clock again. Timers
// stop while the computer sleeps, and the clock may be set, so a long wait would end late.
const longestWait = 60_000

const noWish: KeepAwakeWish = { on: false, always: false, until: null }

/**
 * Keeps the computer awake as the person wishes (Preferences and the footer's cup, which the
 * page reports): `hold` takes a hold while the wish is on and an agent is at work (which the
 * runner reports), or it holds whatever agents do (`always`) and its `until` hasn't come. The
 * hold is released as soon as neither is so: when the last agent rests, at `until` by the app's
 * own timer, or at `end`. `changed` hears each change of whether a hold is taken. The
 * screen still dims, turns off and locks as it would; only the computer's own sleep waits.
 */
export const createKeepAwake = (
  hold: () => Hold,
  { clock = systemClock, changed }: { clock?: Clock; changed?: (holding: boolean) => void } = {},
) => {
  let wished: KeepAwakeWish = noWish
  let working = false
  let held: Hold | undefined
  let timer: unknown
  const settle = (): void => {
    if (timer !== undefined) clock.cancel(timer)
    timer = undefined
    // The time `always` has left; it ends that alone, never what agents at work hold.
    const left = !wished.always || wished.until === null ? Infinity : wished.until - clock.now()
    const should = wished.on && (working || (wished.always && left > 0))
    const was = held !== undefined
    if (should) held ??= hold()
    else {
      held?.release()
      held = undefined
    }
    if (wished.on && left > 0 && left !== Infinity)
      timer = clock.after(Math.min(left, longestWait), settle)
    if (was !== (held !== undefined)) changed?.(held !== undefined)
  }
  return {
    /** What the person wishes, as the page last said. */
    wish(next: KeepAwakeWish): void {
      wished = next
      settle()
    },
    /** Whether an agent is at work, as the runner last said. */
    working(value: boolean): void {
      working = value
      settle()
    },
    /** Whether a hold is taken now. */
    holding: (): boolean => held !== undefined,
    /** Checks the wish's end against the clock again, as the computer wakes from sleep. */
    recheck: settle,
    /** Releases any hold, as the app quits. */
    end(): void {
      wished = noWish
      settle()
    },
  }
}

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

import type { BackendConnectionState, TerminalKey, ThemeSource } from "@novadeck/core/port"
import { createStore, type Store } from "@novadeck/core/store"
import { terminalKeyId } from "@novadeck/core/terminals/registry"
import type { TerminalMetadata } from "@novadeck/core/types"
import type { RendererPool } from "@novadeck/emulator/browser"
import type { AttachStream, TerminalEvent } from "@novadeck/terminal"
import { openEmulator } from "@novadeck/terminal-views/emulator"
import { createTerminalMount, screenMarkup } from "@novadeck/terminal-views/mount"
import { copiedNotice, pasteNotice } from "@novadeck/terminal-views/paste-notice"
import { pageRendererPool } from "@novadeck/terminal-views/renderer-pool"
import { noTheme, terminalTheme } from "@novadeck/terminal-views/theme"
import { createTerminalScreens, type TerminalScreensOptions } from "@novadeck/terminal/view"

import type { DemoAgentLink } from "../agents/link"
import {
  createDemoTerminalScreen,
  type DemoIntro,
  type DemoTerminalScreen,
} from "../screen/terminal"
import type { DemoEngine } from "./engine"
import type { DemoScreenState, DemoTerminalRuntime } from "./runtime"

// The demo's terminals, drawn as the runner's are: real terminals, through the same screens
// and mount, each fed by a screen the demo writes as terminal output (see screen/terminal.ts).

// Where a demo terminal draws and what it opens with: the page's theme (none in tests), the
// WebGL pool (the page's), and a terminal's own opening output in place of its program's.
export type DemoTerminalSetup = {
  readonly theme?: ThemeSource
  readonly pool?: RendererPool
  readonly introOf?: (terminal: TerminalMetadata, key: TerminalKey) => DemoIntro | undefined
  // The debug layer's: what its terminals read of the connection, how they restart, and what
  // their screens are doing.
  readonly runtime?: DemoTerminalRuntime
}

// The size a screen is written at until the screens fit it: a terminal's usual one.
const opening = { cols: 80, rows: 24 }
// The most a pasted file may be, as the runner takes them.
const maxUploadBytes = 32 * 1024 * 1024

const always = createStore<BackendConnectionState>("connected")

// Resolves once `ready` holds of the store, at once where it already does.
const until = <S>(store: Store<S>, ready: (state: S) => boolean): Promise<void> =>
  new Promise((resolve) => {
    if (ready(store.getSnapshot())) return resolve()
    const stop = store.subscribe(() => {
      if (!ready(store.getSnapshot())) return
      stop()
      resolve()
    })
  })

// What the demo's terminals are drawn from: the screens' options, and how its screens are
// linked to the agents' conversations.
export const demoScreensOptions = (
  engine: DemoEngine,
  { theme = noTheme, pool = pageRendererPool(), introOf, runtime }: DemoTerminalSetup = {},
) => {
  let link: DemoAgentLink | undefined
  // Each terminal's screen, and what stops it hearing its terminal.
  const screens = new Map<
    string,
    { readonly screen: DemoTerminalScreen; readonly stop: () => void }
  >()
  // Each terminal's stream that draws it now, which the debug layer ends to show its output
  // on the way again, or hands to another window (`observed`).
  const streams = new Map<
    string,
    { readonly key: TerminalKey; readonly end: () => void; readonly observed: () => void }
  >()
  const connection = runtime?.connection ?? always

  const screenOf = (key: TerminalKey): DemoTerminalScreen => {
    const id = terminalKeyId(key)
    const known = screens.get(id)
    if (known) return known.screen
    const terminal = engine.terminal(key)
    const made = createDemoTerminalScreen({
      key,
      engine,
      intro: terminal && introOf?.(terminal, key),
      link: () => link,
      size: opening,
    })
    // It goes with its terminal, and its stream with a shell that starts again, so the
    // screens lock until it has.
    const stop = engine.subscribe(key, () => {
      if (engine.terminal(key)?.state === "starting") streams.get(id)?.end()
      if (engine.has(key)) return
      stop()
      made.dispose()
      if (screens.get(id)?.screen === made) screens.delete(id)
    })
    screens.set(id, { screen: made, stop })
    return made
  }

  // What the debug layer says a screen is doing: its output still on the way.
  const attaching = (key: TerminalKey): boolean =>
    runtime?.screens.getSnapshot().get(terminalKeyId(key))?.attaching === true
  // Whether the debug layer has another window holding the terminal's keyboard, and how.
  const observedOf = (id: string): DemoScreenState["observed"] =>
    runtime?.screens.getSnapshot().get(id)?.observed
  const endAttaching = (): void => {
    for (const { key, end, observed } of streams.values()) {
      if (attaching(key)) end()
      else observed()
    }
  }
  // While the backend runs: stopped, as a reboot or the app going leaves it, its terminals
  // read as closed, so the terminal screens let theirs go, and its own demo screens and waits go
  // too.
  let running = true
  let stopAttaching = runtime?.screens.subscribe(endAttaching)

  // A stream of the terminal's screen: the whole of it, then each change, until closed. Its
  // keys and sizes go back to the screen.
  const streamOf = (key: TerminalKey, screen: DemoTerminalScreen): AttachStream => {
    const id = terminalKeyId(key)
    const queue: TerminalEvent[] = []
    let sequence = 0
    let closed = false
    let wake: (() => void) | undefined
    let detach: (() => void) | undefined
    const push = (event: TerminalEvent): void => {
      queue.push(event)
      wake?.()
    }
    const close = (): void => {
      if (closed) return
      closed = true
      detach?.()
      if (streams.get(id)?.end === close) streams.delete(id)
      wake?.()
    }
    // Another window may have the keyboard, as the debug layer says: this stream observes then,
    // until it takes it.
    let mode: "control" | "observe" = observedOf(id) ? "observe" : "control"
    const listeners = new Set<(next: "control" | "observe") => void>()
    const moved = (next: "control" | "observe"): void => {
      if (next === mode) return
      mode = next
      for (const listener of listeners) listener(next)
    }
    streams.get(id)?.end()
    streams.set(id, { key, end: close, observed: () => observedOf(id) && moved("observe") })
    // Bracketed paste, so a paste reaches the line editor whole rather than line by line;
    // the screens reset the emulator before a snapshot, so each one sets it again.
    const { cols, rows } = screen.size()
    push({
      sequence: (sequence += 1),
      type: "snapshot",
      data: `\x1b[?2004h${screen.snapshot()}`,
      cols,
      rows,
      exit: null,
    })
    detach = screen.attach((data) => push({ sequence: (sequence += 1), type: "output", data }))
    return {
      get mode() {
        return mode
      },
      onMode: (listener) => {
        listeners.add(listener)
        return () => void listeners.delete(listener)
      },
      // Refused while the other window types and the view asked only if it's idle, as the
      // runner refuses it.
      take: (options) => {
        if (observedOf(id) === "typing" && options?.ifIdleMs !== undefined)
          return Promise.reject(
            Object.assign(new Error("Another window is typing."), { code: "CONTROL_BUSY" }),
          )
        runtime?.took?.(key)
        moved("control")
        return Promise.resolve()
      },
      [Symbol.asyncIterator]: () => ({
        next: async (): Promise<IteratorResult<TerminalEvent, undefined>> => {
          // Waits for the next event, or the end; `close` wakes it too.
          const idle = (): boolean => queue.length === 0 && !closed
          while (idle())
            // eslint-disable-next-line no-await-in-loop -- One event at a time, in order.
            await new Promise<void>((resolve) => (wake = resolve))
          const event = queue.shift()
          return event ? { value: event, done: false } : { value: undefined, done: true }
        },
        return: (): Promise<IteratorResult<TerminalEvent, undefined>> => {
          close()
          return Promise.resolve({ value: undefined, done: true })
        },
      }),
      write: (data) => {
        if (!closed) screen.input(data)
        return Promise.resolve()
      },
      resize: (nextCols, nextRows) => {
        if (!closed) screen.resize({ cols: nextCols, rows: nextRows })
        return Promise.resolve()
      },
      close,
    }
  }

  // Whether the terminal's screen can be shown: its shell has started, as the debug layer may
  // hold one starting, and its output isn't on its way.
  const showable = (key: TerminalKey): boolean =>
    engine.terminal(key)?.state !== "starting" && !attaching(key)
  // Resolves once it can be shown, or its terminal is gone: one wait for each terminal while
  // it lasts, as the screens ask on every key and every second.
  const waits = new Map<string, Promise<boolean>>()
  const waiting = new Set<() => void>()
  const shown = (key: TerminalKey): Promise<boolean> => {
    if (showable(key) || !engine.has(key)) return Promise.resolve(engine.has(key))
    const id = terminalKeyId(key)
    const known = waits.get(id)
    if (known) return known
    const wait = new Promise<boolean>((resolve) => {
      const end = (shows: boolean): void => {
        stopEngine()
        stopScreens?.()
        waits.delete(id)
        waiting.delete(stop)
        resolve(shows)
      }
      const check = (): void => {
        if (!showable(key) && engine.has(key)) return
        end(engine.has(key))
      }
      const stop = (): void => end(false)
      const stopEngine = engine.subscribe(key, check)
      const stopScreens = runtime?.screens.subscribe(check)
      waiting.add(stop)
    })
    waits.set(id, wait)
    return wait
  }

  const options: TerminalScreensOptions<TerminalKey> = {
    keyOf: terminalKeyId,
    emulator: openEmulator({ pool, screenReader: true }),
    theme: terminalTheme(theme),
    store: createStore,
    // As far in from the window's edge as the demo's output always sat.
    markup: { ...screenMarkup, containerClass: `${screenMarkup.containerClass} p-3` },
    attach: async (key) => {
      const shows = running && (await shown(key))
      // Stopped while it waited: the screens let the terminal go.
      if (!shows || !running) throw new Error("The terminal closed")
      return streamOf(key, screenOf(key))
    },
    // A stream ends only for a screen held back a while, so the screens attach again once it
    // can be shown.
    lifecycle: (key) =>
      running && engine.has(key)
        ? {
            ready: shown(key),
            get revived() {
              return shown(key).then(() => {})
            },
            get closed() {
              return !engine.has(key)
            },
            get size() {
              return screenOf(key).size()
            },
          }
        : undefined,
    connection,
    reconnected: () => until(connection, (state) => state === "connected"),
    classify: () => "fatal",
    waitsAfter: () => false,
    restart: (key) => runtime?.restart(key),
    // A demo screen costs nothing to keep while its terminal lasts.
    retain: { afterMs: Number.POSITIVE_INFINITY, shown: () => true },
    copied: copiedNotice,
    paste: {
      // Saved nowhere, the demo says where it would be, or fails where the debug layer asks.
      upload: (key, file) =>
        runtime?.failPaste?.(key)
          ? Promise.reject(new Error("The debug panel failed this paste"))
          : Promise.resolve(`/tmp/novadeck-paste/${file.name}`),
      maxBytes: maxUploadBytes,
      notice: pasteNotice(maxUploadBytes),
    },
  }

  return {
    options,
    start: (): void => {
      running = true
      stopAttaching ??= runtime?.screens.subscribe(endAttaching)
    },
    stop: (): void => {
      running = false
      stopAttaching?.()
      stopAttaching = undefined
      ;[...waiting].forEach((stop) => stop())
      ;[...streams.values()].forEach(({ end }) => end())
      screens.forEach(({ screen, stop: unheard }) => {
        unheard()
        screen.dispose()
      })
      screens.clear()
    },
    // Links the terminals' screens to the agents' conversations, as `withConversations` does.
    link: (next: DemoAgentLink): void => {
      link = next
      screens.forEach(({ screen }) => screen.refresh())
    },
  }
}

export const createDemoTerminals = (engine: DemoEngine, setup: DemoTerminalSetup = {}) => {
  const { options, link, start, stop } = demoScreensOptions(engine, setup)
  const screens = createTerminalScreens(options)
  // Who hears of a surface wanting a terminal seen: a backend with sleepers (see `wakes.ts`).
  let seeing: ((key: TerminalKey) => () => void) | undefined
  return {
    mountTerminal: createTerminalMount(screens, (key) => seeing?.(key) ?? (() => {})),
    // The backend that wakes sleepers hears each terminal a surface wants seen.
    wakeWith: (next: (key: TerminalKey) => () => void): void => {
      seeing = next
    },
    // Whether the debug layer holds this sleeper asleep (see `DemoTerminalRuntime.holds`).
    holds: (key: TerminalKey): boolean => setup.runtime?.holds?.(key) ?? false,
    setFont: screens.setFont,
    typeInto: screens.typeInto,
    // Closes every open screen at once, its xterm with it: a screen outlives the mounts that
    // showed it, parked until its terminal closes, so a page that is going (a test's) ends them
    // here, or an output still on its way writes to a terminal of a window that is gone.
    close: (): void => screens.release(() => true),
    link,
    start,
    stop,
  }
}

export type DemoTerminals = ReturnType<typeof createDemoTerminals>

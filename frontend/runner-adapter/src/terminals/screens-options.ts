import type { MessagesState } from "@novadeck/core/messages"
import type { TerminalKey, ThemeSource } from "@novadeck/core/port"
import { createStore, type Store } from "@novadeck/core/store"
import { terminalKeyId } from "@novadeck/core/terminals/registry"
import type { RendererPool } from "@novadeck/emulator/browser"
import { maxUploadBytes } from "@novadeck/protocol"
import { desktopApp } from "@novadeck/protocol/bridge"
import { hasCode, type AttachedTerminal } from "@novadeck/runner-client"
import type { AttachStream, Exit } from "@novadeck/terminal"
import { openEmulator } from "@novadeck/terminal-views/emulator"
import { screenMarkup } from "@novadeck/terminal-views/mount"
import {
  copiedNotice,
  pasteNotice as sharedNotice,
  tookNotice,
} from "@novadeck/terminal-views/paste-notice"
import { pageRendererPool } from "@novadeck/terminal-views/renderer-pool"
import { ringRows, type RingFeed } from "@novadeck/terminal-views/rings"
import { terminalTheme } from "@novadeck/terminal-views/theme"
import type { PasteFailure } from "@novadeck/terminal/view"
import { parkedCap, parkMs, type TerminalScreensOptions } from "@novadeck/terminal/view"

import type { SurfaceRuntime } from "../backend"
import { exitStatus, restartable } from "./activity"

// How long a screen stays once its session leaves the screen, so going back to a session or
// a project within a working break finds its output in place instead of a screen to reopen.
export const retainMs = 30 * 60 * 1000

// The runner's attachment, which the screens follow as the terminal library's stream. The
// runtime notes the attachment itself, so the stream is mapped back to it.
const attachments = new WeakMap<AttachStream, AttachedTerminal>()
const streamOf = (attached: AttachedTerminal): AttachStream => {
  const stream: AttachStream = {
    // Live: control passes between clients while the screen follows it.
    get mode() {
      return attached.mode
    },
    onMode: (listener) => attached.onMode(listener),
    take: (options) => attached.take(options),
    [Symbol.asyncIterator]: () => attached[Symbol.asyncIterator](),
    write: (data) => attached.write(data),
    resize: (cols, rows) => attached.resize({ cols, rows }),
    close: () => void attached.detach(),
  }
  attachments.set(stream, attached)
  return stream
}

// Whether a shell that exited like this waits for Enter to start again, rather than closing
// its terminal or having been asked to end.
const waitsForEnter = (exit: Exit): boolean => {
  const status = exitStatus(exit)
  return status !== "clean" && restartable(status)
}

// What a failed paste tells the person, in the app's words: a file the runner found too large
// is too large too.
const words = sharedNotice(maxUploadBytes)
export const pasteNotice = (failure: PasteFailure): string =>
  words(
    failure.kind === "file" && hasCode(failure.error, "UPLOAD_TOO_LARGE")
      ? { ...failure, tooLarge: true }
      : failure,
  )

const none: readonly never[] = []

// What a terminal's screen draws its doorbell rows from: the rings and deliveries the runner
// lists with the terminal's messages.
export const ringFeed = (messages: Store<MessagesState>, terminalId: string): RingFeed => ({
  get: () => {
    const { terminals } = messages.getSnapshot()
    const mine = Object.values(terminals).find((each) => each.terminalId === terminalId)
    return {
      rings: mine?.rings ?? none,
      deliveries: mine?.deliveries ?? none,
      agent: mine?.agent === true,
    }
  },
  subscribe: (listener) => messages.subscribe(listener),
})

// The runner backend's terminal screens: its runtime, the emulator drawn with the page's
// WebGL pool and theme, a screen reader's tree for the terminal in focus, the doorbell's
// rows drawn from the messages, and the app's words and policies.
export const screensOptions = (
  runtime: SurfaceRuntime,
  {
    pool = pageRendererPool(),
    cap = parkedCap,
    theme,
    messages,
    elsewhere = false,
    captureInput,
  }: {
    pool?: RendererPool
    cap?: number
    theme: ThemeSource
    messages?: Store<MessagesState>
    // Whether the runner is on another machine than this page's, where a path here names nothing.
    elsewhere?: boolean
    captureInput?: () => (attached: AttachedTerminal, data: string) => Promise<void>
  },
): TerminalScreensOptions<TerminalKey> => ({
  keyOf: terminalKeyId,
  ...(captureInput && {
    captureInput: () => {
      const write = captureInput()
      return (stream, data) => write(attachments.get(stream)!, data)
    },
  }),
  emulator: openEmulator({ pool, screenReader: true }),
  ...(messages && {
    overlay: (key, view) => ringRows(view, { feed: ringFeed(messages, key.terminalId), theme }),
  }),
  theme: terminalTheme(theme),
  store: createStore,
  markup: screenMarkup,
  attach: async (key) => streamOf(await runtime.attach(key.terminalId)),
  lifecycle: (key) => runtime.entry(key),
  connection: runtime.connection,
  reconnected: () => runtime.connected(),
  classify: (error) =>
    hasCode(error, "RESOURCE_LIMIT") ||
    // On a runner that can't hand control over (no `terminals.controls`), with project windows
    // the window that showed the project lets go of the terminal a moment after this one asks
    // for it: ask again until it has. Where it can, an attach observes instead of failing.
    (hasCode(error, "CONTROL_IN_USE") &&
      runtime.sharing?.() === true &&
      runtime.observes?.() !== true)
      ? "busy"
      : hasCode(error, "DISCONNECTED")
        ? "offline"
        : "fatal",
  waitsAfter: waitsForEnter,
  restart: (key) => runtime.restart(key),
  track: (work) => runtime.track(work),
  park: { afterMs: parkMs, keep: cap },
  retain: { afterMs: retainMs, shown: (key) => runtime.shown(key) },
  copied: copiedNotice,
  took: tookNotice,
  paste: {
    upload: (key, file) => runtime.upload(key.terminalId, file),
    // The desktop app's runner is on this machine, so a copied file's own path names it; one on
    // another machine gets the file itself, uploaded.
    ...(!elsewhere && { pathOf: desktopApp()?.pathForFile }),
    maxBytes: maxUploadBytes,
    notice: pasteNotice,
  },
  on: {
    exited: (key, exit) => runtime.exited(key, exit),
    resized: (key, size) => runtime.resized(key, size),
    stage: (key, stage) => runtime.screen(key, stage),
    lost: (key, error) => runtime.lost(key, error),
    waiting: (key, error) => {
      if (hasCode(error, "CONTROL_IN_USE")) runtime.elsewhere?.(key)
    },
    attached: (key, stream) => runtime.attached(key, attachments.get(stream)!),
  },
})

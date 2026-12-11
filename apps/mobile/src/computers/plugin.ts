import { registerPlugin } from "@capacitor/core"

// The one interface the shell and the native side share: `ComputerView`, which Kotlin and Swift
// each implement (android/, ios/). Native code owns the list of computers, each computer's
// data store and its web view. The shell asks, draws three screens and holds nothing: no key,
// no pairing link, no page content.
//
// What the interface keeps out on purpose:
// - A pairing link never crosses it. `scan` and `paste` take no argument: native code reads
//   the camera or the clipboard itself and hands the link to the computer's own loader.
// - Nothing loads a computer's page except `open`, `scan` and `paste`, each from the person's
//   tap. There is no preload: iOS wipes a store that was used for 30 days without a tap in it.
// - An end the person can cause (a cancel, a bad link, no camera) resolves as an outcome. A
//   rejection means a bug.

/** Where a computer's pairing stands. */
export type ComputerState =
  /** Added, and its pairing hasn't ended either way: opening it settles that. */
  | "notFinished"
  | "paired"
  /** Restored from a backup onto this phone: its row came along, its key couldn't. */
  | "pairAgain"

/** A row of the native list. A computer being removed isn't in it (see `stores`). */
export type Computer = {
  readonly id: string
  /** The computer's own origin on the relay, as `https://<slot>.novadeck.link`. */
  readonly origin: string
  /** The name the person gave it, or the one it was listed under. Never read from its page. */
  readonly name: string
  /** When it was added, in milliseconds since 1970. */
  readonly added: number
  readonly state: ComputerState
}

/** Why no computer can open for now. */
export type Blocked =
  /** Android: the installed WebView can't keep each computer's data apart. */
  | "updateWebView"
  /** The phone hasn't been unlocked since it started, so the app can't tell whose data it holds. */
  | "locked"

/** How an Add ended. */
export type AddResult =
  /**
   * The computer's view is open. `already`: the link was for a computer listed and paired, which
   * was opened as it is, and nothing was added.
   */
  | {
      readonly outcome: "opened"
      readonly id: string
      readonly origin: string
      readonly already: boolean
    }
  | { readonly outcome: "cancelled" }
  /**
   * The link was good and the phone couldn't keep the computer (its storage is full, say).
   * For an Add that has no call to reject: iOS's Paste button tells its end by `added` alone.
   */
  | { readonly outcome: "failed" }
  /**
   * Nothing was opened. `otherRelay` names the link's host (never more of the link), which
   * `openInBrowser` then opens.
   */
  | {
      readonly outcome: "refused"
      readonly why: "notALink" | "otherRelay" | "noCamera"
      readonly host?: string
    }

/** A rectangle in CSS pixels of the shell's layout viewport. */
export type Rect = {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** One of the app's own data stores, by the store's id (not its computer's). */
export type Store = { readonly id: string; readonly state: "kept" | "removing" }

/** Why a computer's view closed. */
export type Closed = {
  readonly id: string
  /** `back`: the person left it. `unpaired`: its pairing failed for good, and its row is gone. */
  readonly why: "back" | "unpaired" | "removed"
}

/** A computer's view that couldn't go on: its page didn't load, or its process died. */
export type Failed = { readonly id: string; readonly kind: "load" | "process" }

export type ComputerEvents = {
  /** An Add that ended on a native control (`pasteControl`), with no call to resolve. */
  readonly added: AddResult
  /**
   * Android: the phone's Back, pressed while the shell had said a screen is over the list
   * (`overList`). Native code then takes the list as shown, until told otherwise.
   */
  readonly back: Record<string, never>
  /** The computer's loader signed in. */
  readonly paired: { readonly id: string }
  /** The computer's own page opened. */
  readonly reachedApp: { readonly id: string }
  readonly closed: Closed
  readonly failed: Failed
}

export type ListenerHandle = { readonly remove: () => Promise<void> }

export type ComputerViewPlugin = {
  /** Reads a pairing link with the camera and opens its computer. */
  scan(): Promise<AddResult>
  /**
   * Reads a pairing link from the clipboard and opens its computer. Android only: iOS asks
   * "Allow Paste?" on every such read, so it uses `pasteControl` and leaves this unimplemented.
   */
  paste(): Promise<AddResult>
  /**
   * iOS only: draws the system's own Paste button over `rect`, or removes it for `null`. The
   * shell sends the rect again when its layout moves. A tap ends in an `added` event.
   */
  pasteControl(options: { readonly rect: Rect | null }): Promise<void>
  /**
   * Android only: says whether the shell shows a screen over the list. While it does, the
   * phone's Back raises `back` in place of leaving the app. iOS has no Back and leaves this
   * unimplemented.
   */
  overList(options: { readonly over: boolean }): Promise<void>
  /** Opens the link last refused as `otherRelay` in the phone's browser, once. */
  openInBrowser(): Promise<void>
  /** Opens a listed computer's view. Only ever from the person's tap: see the top of this file. */
  open(options: { readonly id: string }): Promise<void>
  close(options: { readonly id: string }): Promise<void>
  /**
   * Removes a computer: closes its view, takes it off the list and deletes its store. `gone`
   * is whether the store is deleted already; `false` means it goes at the app's next start,
   * which is every time on iOS.
   */
  clear(options: { readonly id: string }): Promise<{ readonly gone: boolean }>
  /** The list, in the order the computers were added, and whether they can open. */
  list(): Promise<{ readonly computers: readonly Computer[]; readonly blocked?: Blocked }>
  rename(options: { readonly id: string; readonly name: string }): Promise<void>
  /** The app's own stores, for a look at what a removal left: none, once the app starts again. */
  stores(): Promise<{ readonly stores: readonly Store[] }>
  addListener<Name extends keyof ComputerEvents>(
    name: Name,
    listener: (event: ComputerEvents[Name]) => void,
  ): Promise<ListenerHandle>
}

/** The plugin's name, which the native classes register under. */
export const pluginName = "ComputerView"

/**
 * The native plugin. In a browser (`pnpm dev`) there is none, so Vite's server stands a made-up
 * list in for it (vite.config.ts sets the flag while serving only); a build never carries that.
 */
export const computerView = registerPlugin<ComputerViewPlugin>(
  pluginName,
  import.meta.env.NOVADECK_STAND_IN
    ? { web: () => import("./fake").then((fake) => fake.demo()) }
    : {},
)

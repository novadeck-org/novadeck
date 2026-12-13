import { registerPlugin } from "@capacitor/core"

// Only native code handles a QR code or a paste. The shell gets one opaque row id,
// never a link, a key, a machine name or page content.
export type Pool = { readonly id: string; readonly state: "notFinished" | "paired" | "pairAgain" }
export type Blocked = "updateWebView" | "locked"
export type Registry = {
  readonly pool?: Pool
  readonly unconfirmed: boolean
  readonly blocked?: Blocked
}
export type AddResult =
  | { readonly outcome: "opened"; readonly id: string }
  | { readonly outcome: "replace"; readonly id: string }
  | { readonly outcome: "cancelled" }
  | { readonly outcome: "failed" }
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

export type Closed = {
  readonly id: string
  readonly why: "unpaired" | "pair" | "unpair" | "moved" | "revoked"
}
export type Failed = { readonly id: string; readonly kind: "load" | "process" }

export type ComputerEvents = {
  readonly added: AddResult
  readonly back: Record<string, never>
  readonly paired: { readonly id: string }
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
   * Android only: says whether the shell can handle Back. While it does, the
   * phone's Back raises `back` in place of leaving the app. iOS has no Back and leaves this
   * unimplemented.
   */
  overList(options: { readonly over: boolean }): Promise<void>
  /** Opens the link last refused as `otherRelay` in the phone's browser, once. */
  openInBrowser(): Promise<void>
  open(options: { readonly id: string }): Promise<void>
  /** Discard a pending replacement link. No store or device changes. */
  cancelReplacement(): Promise<void>
  /** Only after native-shell confirmation. A timeout is unconfirmed.
   * Native also resolves a never-paired row when the client verifies an empty store. */
  unpair(options: {
    readonly id: string
    readonly replace: boolean
  }): Promise<{ readonly told: boolean }>
  /** Acknowledge any warning and optionally consume the pending native link. */
  finish(options: { readonly replace: boolean }): Promise<AddResult>
  list(): Promise<Registry>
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
 * The native plugin. In a browser (`pnpm dev`) there is none, so Vite's server stands a fake
 * registry in for it (vite.config.ts sets the flag while serving only); a build never carries that.
 */
export const computerView = registerPlugin<ComputerViewPlugin>(
  pluginName,
  import.meta.env.NOVADECK_STAND_IN
    ? { web: () => import("./fake").then((fake) => fake.demo()) }
    : {},
)

// What the runner uses of the channel library's host role (`@novadeck/link-client/host`,
// client/API.md, version 1), typed here so the tunnel compiles and is tested without it: the
// runner loads the library itself (`loadLink`) and hands it in. Its shapes follow API.md.
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { logs } from "../log.js"

/** A key pair as raw bytes. */
export type LinkKeyPair = { readonly secretKey: Uint8Array; readonly publicKey: Uint8Array }

/** `@novadeck/wire`'s Channel shape, as a wire connection gives it. */
export type LinkChannel = {
  readonly open: boolean
  send(message: string | Uint8Array<ArrayBuffer>): void
  listen(receive: (data: unknown) => void): void
  readonly closed: Promise<void>
  close(): void
}

export type LinkKeyProof = {
  readonly deviceId: string
  readonly publicKey: Uint8Array
  readonly replaces?: Uint8Array
  /** Another computer's, not a phone's: it gets no pins, and no fence holds it. */
  readonly peer?: true
}

/** A wire connection, Noise done and its mode read. */
export type LinkWireConnection = {
  readonly channel: LinkChannel
  readonly handshakeHash: Uint8Array
  readonly version: number
  checkToken(
    token: string,
    publicKeyFor: (deviceId: string) => Uint8Array | undefined,
  ): LinkKeyProof | null
  bind(proof: LinkKeyProof): boolean
  close(code?: number, reason?: string): void
}

export type LinkDeviceAnswer =
  | { readonly publicKey: Uint8Array }
  | { readonly refused: "unknown" }
  | { readonly refused: "revoked" }
  | { readonly refused: "refused"; readonly words: string }

export type LinkSignInRequest = {
  readonly code: string
  readonly name: string
  readonly deviceId: string
  readonly publicKey: Uint8Array
  readonly replaces?: {
    readonly deviceId: string
    readonly publicKey: Uint8Array
    readonly checkReplaces: (oldPublicKey: Uint8Array) => boolean
  }
}

export type LinkSignInAnswer =
  | { readonly ok: true }
  | { readonly refused: "known-key" | "code" | "bad-proof" }
  | { readonly refused: "refused"; readonly words: string }

export type LinkManifest = {
  readonly build: string
  readonly files: readonly {
    readonly path: string
    readonly size: number
    readonly sha256: string
    readonly headers: Readonly<Record<string, string>>
  }[]
  readonly viewerFrame?: string
}

/** The library's `SignedBuild`: the statement and the manifest as written, and a signature. */
export type LinkSignedBuild = {
  readonly statement: Uint8Array
  readonly manifest: Uint8Array
  readonly signature?: Uint8Array
}

export type LinkBootstrapHandlers = {
  device(deviceId: string): LinkDeviceAnswer | Promise<LinkDeviceAnswer>
  signIn(request: LinkSignInRequest): LinkSignInAnswer | Promise<LinkSignInAnswer>
  manifest(deviceId: string): LinkManifest | Promise<LinkManifest>
  /**
   * `page.signed` (the library from 0.2.0; an older one never calls it): the build's exact
   * bytes. Left out, the library answers `unknown-op`, and the phone asks for the old form.
   */
  signed?(deviceId: string): LinkSignedBuild | Promise<LinkSignedBuild>
  /**
   * `buildId` is the build this connection's `page.signed` answered with (the SHA-256 of its
   * statement); none on a connection that asked for the old form, or from an older library.
   */
  file(
    deviceId: string,
    path: string,
    buildId?: string,
  ): Uint8Array | undefined | Promise<Uint8Array | undefined>
  signOut(deviceId: string): void | Promise<void>
}

export type LinkHostEvent =
  | { type: "opened"; id: number; mode: "wire" | "bootstrap"; version: number }
  | { type: "bound"; id: number; deviceId: string }
  | { type: "closed"; id: number; code: number; reason: string; by: "host" | "guest" | "relay" }
  | { type: "relay-limits"; cap: number; rate: number; burst: number }
  | { type: "dial-failed"; id: number }

/** The WebSocket members the library dials data sockets with. */
export type LinkWebSocket = {
  readonly readyState: number
  readonly bufferedAmount: number
  binaryType: string
  send(data: string | Uint8Array<ArrayBuffer>): void
  close(code?: number, reason?: string): void
  addEventListener(type: string, listener: (event: never) => void): void
}

/** A committed view for one device: self first, then enrolled peers, and explicit drops. */
export type LinkPinSet = {
  readonly add: readonly { readonly runnerId: string; readonly hostKey: Uint8Array }[]
  readonly drop: readonly Uint8Array[]
}

export type LinkHostOptions = {
  readonly hostKey: LinkKeyPair
  /** Enables channel 2; read one synchronous committed snapshot for this device. */
  readonly pool?: { readonly runnerId: string; pins(deviceId: string): LinkPinSet }
  readonly slot: string
  readonly origin: string
  readonly dataUrl: string
  readonly maxSend: number
  readonly aggregateBudget?: number
  readonly maxConnections?: number
  readonly maxPending?: number
  /** Defaults to [1, 2] with pool, [1] otherwise, independently of channelVersions. */
  readonly versions?: readonly number[]
  readonly oldestSafe?: number
  readonly dial?: (url: string, headers: Record<string, string>) => LinkWebSocket
  readonly wire: (connection: LinkWireConnection) => void
  readonly bootstrap: LinkBootstrapHandlers
  readonly onEvent?: (event: LinkHostEvent) => void
}

export type LinkHost = {
  open(pairToken: string): "dialing" | "busy"
  /** The pinned host library exposes the full pin lifecycle, including channel 1 hosts. */
  refreshPins(deviceId?: string): void
  /** Cancel unsent views synchronously before voting, including writes under backpressure. */
  fencePins(): void
  /** Refresh survivors from the committed view after the durable decision. */
  resumePins(): void
  readonly count: { readonly wire: number; readonly bootstrap: number; readonly pending: number }
  closeDevice(deviceId: string, code?: number, reason?: string): void
  closeAll(code?: number, reason?: string): void
  /** Every connection but other computers' (the library from 0.6.0, as `checkPeer`). */
  closeDevices?(code?: number, reason?: string): void
}

/** The library's host role, as the tunnel uses it. */
export type Link = {
  readonly channelVersions: readonly number[]
  /** The oldest channel version the host still accepts from a phone. */
  readonly oldestSafeVersion: number
  /**
   * The bootstrap operations the library answers, where it says them. One that names
   * `page.signed` calls the `signed` handler; one that names none (0.1.0) never does.
   */
  readonly bootstrapOps?: readonly string[]
  admissionHeader(options: {
    readonly slotKey: Uint8Array | LinkKeyPair
    readonly hostPublicKey: Uint8Array
    readonly origin: string
    readonly instance: Uint8Array
    readonly minute: number
    readonly secret?: Uint8Array | string
    readonly rebind?: { readonly expected: string | null }
    readonly nonce?: Uint8Array
  }): string
  createHost(options: LinkHostOptions): LinkHost
  /** The peer role's check of another computer's proof (the library from 0.6.0). */
  readonly checkPeer?: (proof: string, handshakeHash: Uint8Array) => LinkKeyProof | null
}

/**
 * The library, loaded where the runner has it: from `folder` (another built copy, for dev and
 * tests; NOVADECK_LINK_CLIENT), else the package the runner depends on, novadeck-link's release
 * tarball; none where neither loads.
 */
export const loadLink = async (folder?: string): Promise<Link | undefined> => {
  try {
    // The package by its literal name, so the desktop app's and the server's bundles carry it.
    // The host role carries the channel versions it speaks.
    const role = (name: "host" | "peer") =>
      import(pathToFileURL(join(folder!, "dist", name, "index.js")).href)
    const [host, peer] = await Promise.all(
      folder === undefined
        ? [import("@novadeck/link-client/host"), import("@novadeck/link-client/peer")]
        : [role("host"), role("peer").catch(() => ({}))],
    )
    return { ...(host as Link), ...(peer as Pick<Link, "checkPeer">) }
  } catch (error) {
    // A release carries the library: say why it didn't load.
    logs.for("tunnel").warn("tunnel.library", "The channel library didn't load.", { err: error })
    return undefined
  }
}

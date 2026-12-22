// Joining another computer through its relay (`@novadeck/link-client/peer`, novadeck-link's
// client/API.md), as a linked runner dials it and as the desktop app's main process does for a
// window: an end to end encrypted channel only the computer that holds the address's key can
// answer, and the credential to present on it, beside the proof that this end opened it.
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import type { RelayAddress } from "@novadeck/protocol"
import { WireError, type Channel } from "@novadeck/wire"
import type { Opened } from "@novadeck/wire/server"
import type { WebSocket } from "ws"

import { relaySocket } from "./socket.js"

/** The library's peer role, as Novadeck uses it. */
export type PeerLibrary = {
  openPeer(options: {
    readonly slot: string
    readonly origin: string
    readonly hostKey: string
    readonly webSocket: (url: string) => WebSocket
    readonly signal?: AbortSignal
  }): Promise<{ readonly channel: Channel; readonly proof: string }>
}

/** The library, from `folder` (NOVADECK_LINK_CLIENT), else the package this build carries. */
const loadPeer = async (folder?: string): Promise<PeerLibrary> =>
  (folder === undefined
    ? await import("@novadeck/link-client/peer")
    : await import(pathToFileURL(join(folder, "dist", "peer", "index.js")).href)) as PeerLibrary

/** A credential as it goes over a relay, with the proof of the connection it goes over. */
const peerToken = (proof: string, credential: string): string => `${proof} ${credential}`

/** The proof and the credential a token holds, or `undefined` for one that isn't such. */
export const readPeerToken = (
  token: string | undefined,
): { readonly proof: string; readonly credential: string } | undefined => {
  const at = token?.startsWith("p1.") ? token.indexOf(" ") : -1
  return at < 0 ? undefined : { proof: token!.slice(0, at), credential: token!.slice(at + 1) }
}

// Why the channel didn't open, to the person, by the library's `LinkError`.
const wordsOf = (error: unknown): string => {
  const { kind, ending } = error as {
    readonly kind?: string
    readonly ending?: { readonly advice?: string }
  }
  if (kind === "update-relay")
    return "The relay needs an update before computers can link through it."
  if (kind === "discovery")
    return "The relay couldn't be reached. Check this computer's connection and try again."
  if (ending?.advice === "paused") return "The relay is paused. Try again later."
  return "That computer couldn't be reached through the relay. Check that it's on and online, then make a new code there."
}

/** Opens channels to other computers through their relays, each with `credential` made good on it. */
export const relayDialler = (folder?: string) => {
  let loaded: Promise<PeerLibrary> | undefined
  return async (
    address: RelayAddress,
    credential: string,
    signal: AbortSignal,
  ): Promise<Opened> => {
    try {
      const library = await (loaded ??= loadPeer(folder))
      const { channel, proof } = await library.openPeer({
        ...address,
        signal,
        webSocket: (url) => relaySocket(url, {}, "guest"),
      })
      return { channel, token: peerToken(proof, credential) }
    } catch (error) {
      throw new WireError("DISCONNECTED", wordsOf(error), { cause: error })
    }
  }
}

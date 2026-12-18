import type { TunnelReason, TunnelView } from "@novadeck/core/machine-links"
import { relayHost } from "@novadeck/core/tunnel-words"

export { relayHost }

// Keep the same access and recovery advice as the server command, in the space beside the QR code.
export const promiseText = (relay: string | null): string => {
  const host = relay === null ? "Novadeck's relay" : relayHost(relay)
  return `${host} serves the page you open. Its operator could change that page to use your access to your machines and terminals.${relay === null ? " You can run your own relay." : ""}`
}

export const pairingWarning =
  "Keep this link private. It gives access to your machines and terminals."

export const forgetDescription = (phones: number, newAddress = true): string => {
  const effect = phones ? `This signs out ${phonesText(phones)}.` : "No devices paired."
  const recovery = newAddress
    ? ""
    : " If someone took control of a computer that used this relay, move the relay to a new address too. Pages at the old address can stay open."
  return `${effect} Pairing codes expire and this computer gets new keys${newAddress ? " and a new relay address" : ""}.${recovery}`
}

export const takeOverDescription =
  "This relay serves one computer at a time. Paired devices lose access to the other computer until it reconnects to this or another relay. If someone took control of that computer, change the relay secret and address before taking over."

// What Preferences > Machines > Connect a device says of the tunnel (architecture/tunnel-phase4.md):
// pure, so each line can be read beside its case.

export const tunnelLabel = "Pair a phone or laptop"

export const forgetPoolDescription =
  "All paired devices sign out and pairing codes expire. Your machines get a new relay address."

export const tunnelDescription = "Scan a QR code or open a link to use Novadeck in your browser."

// Only a desktop app's own runner: the host goes when the app or the computer does.
export const tunnelHostNote = "Keep Novadeck open and this computer awake to reach it."

export const tunnelPrivacyNote =
  "The relay sees IP addresses, traffic sizes and timing. It sees which machines your device tries and in what order, even when they're offline. Reconnects, reused keys, old relay addresses and the size of encrypted updates can reveal repeat visits and which machines share access."

// Released builds carry the library; a dev build may not.
export const noLibraryText =
  "This build lacks the tunnel library. Install a release of Novadeck to pair a device."

// Whether a relay address as typed is the one kept, as the runner keeps it: by its origin.
const originOf = (address: string): string => URL.parse(address.trim())?.origin ?? address.trim()

export const sameRelay = (typed: string | null, kept: string | null): boolean =>
  typed === null || kept === null ? typed === kept : originOf(typed) === originOf(kept)

// The relay in use, by name: Novadeck's, or the host of the person's own.
export const relayName = (view: Pick<TunnelView, "relay">): string =>
  view.relay === null ? "Novadeck's relay" : relayHost(view.relay)

// What each reason says, where the runner gives one (revision 47). Novadeck's relay is ours to
// update, so its "update" line says to wait.
// A secret the relay doesn't take while it still admits this computer is a new one it doesn't
// have yet: a redeploy takes minutes.
const reasonText = (reason: TunnelReason, own: boolean, connected = false): string | null => {
  switch (reason) {
    case "machines-off":
      return "Machines is off, so the tunnel is too. Turn it on in Preferences → Machines."
    case "no-library":
      return noLibraryText
    case "bad-address":
      return "Novadeck can't use that relay address. Enter your relay's HTTPS address."
    case "unreachable":
      return "Can't reach the relay. Novadeck keeps trying."
    case "reconnecting":
      return "Reconnecting to the relay."
    case "clock":
      return "Check this computer's clock. Its time differs from the relay's."
    case "unconfigured":
      return own
        ? "Set the same secret on your relay and here."
        : "Novadeck's relay is unavailable. Try pairing later."
    case "secret":
      return connected
        ? "The new secret isn't active yet. This can take a few minutes."
        : "The relay refused this secret. Check it's the one set on the relay."
    case "paused":
      return "The relay is paused. Paired devices can't connect."
    case "full":
      return "The relay is full. Novadeck tries again in an hour."
    case "slot-full":
      return "This address has no room for another computer. Novadeck tries again in an hour."
    case "other-computer":
      return "This relay serves another computer. Take it over for this one, or pick another relay."
    case "replaced":
      return "Another copy of this computer took its place on the relay. Close Novadeck on one of them."
    case "update-novadeck":
      return "Update Novadeck to pair devices through this relay."
    case "update-relay":
      return own
        ? "Your relay needs an update before devices can pair."
        : "Novadeck's relay needs an update. Try pairing later."
    case "limits":
      return "Raise the connection limits on your relay."
    case "refused":
      return null
  }
}

// How it stands now, in the pairing dialog; none while it's off and nothing stops it. A
// reason wins over "Connected": a relay can admit this computer and still take no new phone
// (paused, a secret it doesn't take yet, no channel version shared).
export const tunnelStatusText = (view: TunnelView): string | null => {
  if (view.library === "missing") return noLibraryText
  const own = view.relay !== null
  // Shown with the tunnel off too, as the runner says.
  if (!view.enabled) return view.reason === "machines-off" ? reasonText(view.reason, own) : null
  if (view.reason !== undefined)
    return (
      reasonText(view.reason, own, view.connected) ??
      view.problem ??
      "The relay refused this computer."
    )
  if (view.relayProtocol === "unknown") return reasonText("update-relay", own)
  // A runner at 46 says a paused relay by its state alone, and other trouble in words.
  if (view.connected && view.relayState === "paused") return reasonText("paused", own)
  if (view.connected) return `Connected through ${relayName(view)}.`
  return view.problem ?? "Connecting to the relay."
}

// Whether the status line is a problem to fix rather than news: anything but connecting, and a
// relay that is only out of reach for now.
export const tunnelTrouble = (view: TunnelView): boolean =>
  view.library === "missing" ||
  (view.enabled && view.relayProtocol === "unknown") ||
  (view.enabled &&
    view.reason !== undefined &&
    view.reason !== "reconnecting" &&
    view.reason !== "unreachable" &&
    // A new secret on its way is news, not trouble.
    !(view.reason === "secret" && view.connected)) ||
  (view.enabled && view.connected && view.relayState === "paused")

// Whether a phone can pair now: the relay admits this computer, takes new phones, and nothing
// stands in the way.
export const canPair = (view: TunnelView): boolean =>
  view.enabled &&
  view.connected &&
  view.reason === undefined &&
  view.relayProtocol !== "unknown" &&
  view.relayState !== "paused" &&
  view.library !== "missing"

export const phonesText = (phones: number): string =>
  phones === 1 ? "1 device" : `${phones} devices`

// The countdown beside a code: minutes and seconds left.
export const leftText = (ms: number): string => {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

// A relay change asks first where it signs devices out.
export const relayChangeQuestion = (phones: number, to: string): string =>
  `${phonesText(phones)} ${phones === 1 ? "signs" : "sign"} out once this computer connects to ${to}. Pair ${phones === 1 ? "it" : "them"} again with a new code.`

export const forgotText = (phones: number, shared = false): string =>
  phones === 0
    ? `Keys replaced${shared ? " on all your machines" : ""}. No devices were paired.`
    : `${phonesText(phones)} signed out${shared ? " on all your machines" : ""}. Pair ${phones === 1 ? "it" : "them"} again with a new code.`

// How many UTF-8 bytes a secret is, as the relay counts it.
const bytesOf = (text: string): number => new TextEncoder().encode(text).length

// What's wrong with a secret as typed, or null for one the relay takes.
// The relay takes a secret byte for byte, but where it's set (wrangler secret put) trims the
// end, so one ending in a space or a new line could never match.
export const secretProblem = (secret: string): string | null => {
  if (/\s$/.test(secret)) return "The secret can't end in a space or a new line."
  const bytes = bytesOf(secret)
  if (bytes < 32) return "The relay secret needs at least 32 bytes."
  if (bytes > 256) return "The relay secret can be at most 256 bytes."
  return null
}

// What's wrong with a relay address as typed, or null for one worth sending: the runner has
// the last word.
export const relayProblem = (address: string): string | null => {
  const url = URL.parse(address.trim())
  if (url === null) return "That isn't an address. Try https://relay.example.com."
  if (url.protocol !== "https:") return "Start the relay address with https://."
  return null
}

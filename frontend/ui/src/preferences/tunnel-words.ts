import type { TunnelReason, TunnelView } from "@novadeck/core/machine-links"
import { relayHost } from "@novadeck/core/tunnel-words"

export {
  forgetDescription,
  pairingWarning,
  promiseText,
  relayHost,
  takeOverDescription,
} from "@novadeck/core/tunnel-words"

// What Preferences > Machines > From anywhere says of the tunnel (architecture/tunnel-phase4.md):
// pure, so each line can be read beside its case.

export const tunnelLabel = "Reach your machines from anywhere"

export const forgetPoolDescription =
  "Your machines get a new address on the relay. Every phone pairs again, and codes you made stop working."

export const tunnelDescription =
  "Pair your phone with a QR code. It reaches this computer and every linked machine from any network, through a relay that only passes encrypted data along. Each one only while its Novadeck is open and it's awake."

// Only a desktop app's own runner: the host goes when the app or the computer does.
export const tunnelHostNote = "A server you keep running is the steadier host."

export const tunnelPrivacyNote =
  "The relay sees IP addresses, timing, data sizes, slot and computer fingerprints, reconnects in one run, and the order of computers your phone offers. It can link those computers even while they're offline. Reused keys, the previous slot sent when taking over a relay, and encrypted membership update sizes can link visits or suggest which computers share access."

// Released builds carry the library; a dev build may not.
export const noLibraryText =
  "This build of Novadeck doesn't have the tunnel's library, so it can't open the tunnel. Install a release of Novadeck to get it."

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
      return "Machines is off, so the tunnel is too. Turn it on in Experimental."
    case "no-library":
      return noLibraryText
    case "bad-address":
      return "Novadeck can't use that relay address. Give the https address your relay answers at."
    case "unreachable":
      return "Can't reach the relay. Novadeck keeps trying."
    case "reconnecting":
      return "Reconnecting to the relay."
    case "clock":
      return "This computer's clock is off from the relay's. Set the right time, and Novadeck tries again."
    case "unconfigured":
      return own
        ? "Your relay isn't set up yet. Set its secret there, then the same one below."
        : "Novadeck's relay isn't set up right now. Phones pair again once it is."
    case "secret":
      return connected
        ? "The relay doesn't take the new secret yet. A redeploy can take a few minutes."
        : "The relay doesn't take this secret. Check it's the one set on the relay."
    case "paused":
      return "The relay is paused: phones can't reach this computer through it for now."
    case "full":
      return "The relay takes no new addresses for now. Novadeck tries again in an hour."
    case "slot-full":
      return "This address has no room for another computer. Novadeck tries again in an hour."
    case "other-computer":
      return "This relay serves another computer. Take it over for this one, or pick another relay."
    case "replaced":
      return "Another copy of this computer took its place on the relay. Turn the tunnel off on one of them."
    case "update-novadeck":
      return "Update Novadeck to pair phones through this relay."
    case "update-relay":
      return own
        ? "Your relay needs an update. Deploy its latest version, then phones pair again."
        : "Novadeck's relay needs an update. Phones pair again once it has one."
    case "limits":
      return "This relay's limits are too tight for Novadeck. Raise them where it runs."
    case "refused":
      return null
  }
}

// How it stands now, as a line under the switch; none while it's off and nothing stops it. A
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
  if (view.connected)
    return view.phones === 0
      ? `Connected through ${relayName(view)}.`
      : `Connected. Your phones reach your machines through ${relayName(view)}.`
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
  phones === 1 ? "1 phone" : `${phones} phones`

// The countdown beside a code: minutes and seconds left.
export const leftText = (ms: number): string => {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

// A relay change asks first where it signs phones out.
export const relayChangeQuestion = (phones: number, to: string): string =>
  `Your ${phones === 1 ? "phone signs" : `${phones} phones sign`} out once this computer connects to ${to}. Pair ${phones === 1 ? "it" : "them"} again with a new code.`

// A relay that gives each computer its own address (no binding) gives a new one too, so a page
// a phone saved stops working; a one-computer relay keeps its own address.
export const forgetRowText = (newAddress: boolean): string =>
  `${newAddress ? "New keys and a new address" : "New keys"} on the relay, every phone signed out, on all your machines. For a phone or a code in the wrong hands.`

export const forgotText = (phones: number, shared = false): string =>
  phones === 0
    ? `Done. New keys${shared ? " on all your machines" : ""}, no phone to sign out.`
    : `Done. ${phonesText(phones)} signed out${shared ? " on all your machines" : ""}. Pair ${phones === 1 ? "it" : "them"} again with a new code.`

// How many UTF-8 bytes a secret is, as the relay counts it.
const bytesOf = (text: string): number => new TextEncoder().encode(text).length

// What's wrong with a secret as typed, or null for one the relay takes.
// The relay takes a secret byte for byte, but where it's set (wrangler secret put) trims the
// end, so one ending in a space or a new line could never match.
export const secretProblem = (secret: string): string | null => {
  if (/\s$/.test(secret))
    return "The secret can't end in a space or a new line. Set one that doesn't, there and here."
  const bytes = bytesOf(secret)
  if (bytes < 32) return "The secret is at least 32 characters. Use the one set on your relay."
  if (bytes > 256) return "The secret is at most 256 characters."
  return null
}

// What's wrong with a relay address as typed, or null for one worth sending: the runner has
// the last word.
export const relayProblem = (address: string): string | null => {
  const url = URL.parse(address.trim())
  if (url === null)
    return "That isn't an address. Give your relay's, such as https://relay.example.com."
  if (url.protocol !== "https:") return "A relay's address starts with https://."
  return null
}

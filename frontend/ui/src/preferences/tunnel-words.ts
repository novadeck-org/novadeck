import type { TunnelReason, TunnelView } from "@novadeck/core/machine-links"

// What Preferences > Machines > From anywhere says of the tunnel (architecture/tunnel-phase4.md):
// pure, so each line can be read beside its case.

export const tunnelLabel = "Reach this computer from anywhere"

export const tunnelDescription =
  "Pair your phone with a QR code. It reaches Novadeck here from any network, through a relay that only passes encrypted data along."

// Only a desktop app's own runner: the host goes when the app or the computer does.
export const tunnelHostNote =
  "Only while Novadeck is open here and this computer is awake. A server you keep running is the steadier host."

export const noLibraryText =
  "This build of Novadeck can't open the tunnel: it doesn't include the tunnel's library yet."

// The promise (tunnel-design.md, "What we promise"), in the design's words. A changed page holds
// the phone's device key, so it gets what the phone gets, terminals included, not only what it
// sees. A relay given by address names its host, and claims no more than that whoever runs it
// could change the page: Novadeck can't tell who does.
export const promiseText = (relay: string | null): string =>
  relay === null
    ? "The relay only passes encrypted data along: it can't read your work. But the page your phone runs comes from the relay, so whoever runs the relay could change that page and use your phone's access to this computer, terminals included. Ours is public code, deployed only from our CI. If you'd rather not trust us with that, run your own relay."
    : `The relay only passes encrypted data along: it can't read your work. But the page your phone runs comes from the relay, so whoever runs ${relayHost(relay)} could change that page and use your phone's access to this computer, terminals included. If that's you, it's only you.`

// Under a pairing code: it's a key to this computer until it's used or runs out, by its QR code
// or its link (one use, no confirmation here: the owner's call of 12-09).
export const pairingWarning =
  "Whoever uses it first gets this computer's terminals. Treat it like a password."

// A relay's address as the person reads it: its host, without https.
export const relayHost = (address: string): string => URL.parse(address)?.host || address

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
      return "The relay takes no new computers for now. Novadeck tries again in an hour."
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
  // A runner at 46 says a paused relay by its state alone, and other trouble in words.
  if (view.connected && view.relayState === "paused") return reasonText("paused", own)
  if (view.connected)
    return view.phones === 0
      ? `Connected through ${relayName(view)}.`
      : `Connected. Your phones reach this computer through ${relayName(view)}.`
  return view.problem ?? "Connecting to the relay."
}

// Whether the status line is a problem to fix rather than news: anything but connecting, and a
// relay that is only out of reach for now.
export const tunnelTrouble = (view: TunnelView): boolean =>
  view.library === "missing" ||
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
  `Your ${phonesText(phones)} ${phones === 1 ? "is" : "are"} signed out once ${to} takes this computer. Pair ${phones === 1 ? "it" : "them"} again after.`

// A relay that gives each computer its own address (no binding) gives a new one too, so a page
// a phone saved stops working; a one-computer relay keeps its own address.
export const forgetRowText = (newAddress: boolean): string =>
  `${newAddress ? "New keys and a new address" : "New keys"} on the relay, every phone signed out. For a phone or a code in the wrong hands.`

export const forgetDescription = (phones: number, newAddress = true): string =>
  `This computer starts over on the relay with new keys${newAddress ? " and a new address" : ""}. ${
    phones === 0
      ? "No phone is paired now"
      : phones === 1
        ? "Your phone is signed out"
        : `All ${phones} phones are signed out`
  }, and every code you made stops working.${
    // A one-computer relay keeps its address, and a hacked computer's page left open at it shares
    // the address's storage with the next build (novadeck-link SECURITY.md): only a new address
    // starts clean. Not for a lost phone or code, which can't reach this phone's storage.
    newAddress
      ? ""
      : " If you think a computer that used this relay was hacked, also serve the relay at a new address. A page left open at the old address can outlast the new keys."
  }`

export const forgotText = (phones: number): string =>
  phones === 0
    ? "Done. New keys, no phone to sign out."
    : `Done. ${phonesText(phones)} signed out. Pair ${phones === 1 ? "it" : "them"} again with a new code.`

// The relay keeps which computer it serves whatever address it's reached at, so a new address
// still needs taking over; a computer that took it unasked holds the secret, so that goes too.
export const takeOverDescription =
  "Your relay serves one computer at a time, and right now that's another one. Taking it over moves it here. That computer's phones stop reaching it until it gets a relay of its own, or takes this one back. If you think that computer was hacked, set a new secret on the relay and serve it at a new address, then take it over there."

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

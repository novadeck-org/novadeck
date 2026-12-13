// What Novadeck says of the tunnel wherever the person meets it, Preferences and the server's
// command alike (architecture/tunnel-phase4.md): plain data, so the UI's core and the runner read
// the same words.

// A relay's address as the person reads it: its host, without https.
export const relayHost = (address: string): string => URL.parse(address)?.host || address

// The promise (tunnel-design.md, "What we promise"), in the design's words. A changed page holds
// the phone's device key, so it gets what the phone gets, terminals included, not only what it
// sees. A relay given by address names its host, and claims no more than that whoever runs it
// could change the page: Novadeck can't tell who does.
export const promiseText = (relay: string | null, shared = true): string => {
  const access = shared ? "your machines" : "this computer"
  return relay === null
    ? `The relay only passes encrypted data along: it can't read your work. But the page your phone runs comes from the relay, so whoever runs the relay could change that page and use your phone's access to ${access}, terminals included. Ours is public code, deployed only from our CI. If you'd rather not trust us with that, run your own relay.`
    : `The relay only passes encrypted data along: it can't read your work. But the page your phone runs comes from the relay, so whoever runs ${relayHost(relay)} could change that page and use your phone's access to ${access}, terminals included. If that's you, it's only you.`
}

// Under a pairing code: it's a key to your machines until it's used or runs out, by its QR code
// or its link (one use, no confirmation here: the owner's call of 12-09).
export const pairingWarning =
  "Whoever uses it first gets the terminals on all your machines. Treat it like a password."

// The server command keeps the original scope unless shared membership is known and enabled.
export const localPairingWarning =
  "Whoever uses it first gets this computer's terminals. Treat it like a password."

// What "Forget every phone" does, said before it: `newAddress` where the relay gives each computer
// its own (no binding), as a one-computer relay keeps its address.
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

// The relay keeps which computer it serves whatever address it's reached at, so a new address
// still needs taking over; a computer that took it unasked holds the secret, so that goes too.
export const takeOverDescription =
  "Your relay serves one computer at a time, and right now that's another one. Taking it over moves it here. That computer's phones stop reaching it until it gets a relay of its own, or takes this one back. If you think that computer was hacked, set a new secret on the relay and serve it at a new address, then take it over there."

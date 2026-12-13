import type { Store } from "./store"

// The seam a browser's or a phone's page signs in through (architecture/multi-runner-3b-ui.md,
// "The seam"): the views read these stores and call these actions, and nothing else, so a new
// design replaces only the views. The page is served by a runner (its own runner), which signs it
// in with a cookie its script never reads; every other machine it follows is reached by a ticket
// its own runner asks that machine for, kept only for the one connection.

// How the page stands before the app shows:
// - `needs-sign-in`: this browser isn't signed in to its own runner.
// - `checking`: the page asks its runner whether the sign-in it holds (a cookie, a phone's key)
//   still stands, as at start or when it reconnects; no code is involved, so none is asked for.
// - `signing-in`: a code is being traded, and the app starts on the device it made.
// - `code-refused`: the code was wrong, spent, or older than ten minutes.
// - `signed-out-here`: this browser was signed out (its device revoked).
// - `unreachable`: the runner doesn't answer; the page tries again by itself.
// - `sign-in-closed`: the runner takes no sign-in now, for the reason in `closed`; the code stays
//   good, and `retry` trades it again once the person fixed that. The page doesn't try by itself.
// - `relay-outdated`: over the tunnel, the relay's `/client.js` didn't load, or speaks a version
//   this app doesn't (architecture/tunnel-design.md, §6). Nothing here fixes it: the relay needs
//   an update, and `retry` loads the page again.
// - `computer-outdated`: over the tunnel, the computer says its Novadeck is too old for this page
//   (4005 `update-host`). Novadeck there needs an update, and `retry` loads the page again.
// - `signed-in`: the app shows.
export type PageState =
  | "needs-sign-in"
  | "checking"
  | "signing-in"
  | "code-refused"
  | "signed-out-here"
  | "unreachable"
  | "sign-in-closed"
  | "relay-outdated"
  | "computer-outdated"
  | "signed-in"

// Why a runner takes no sign-in now: Machines is off there (`off`), or it has as many devices as
// it takes (`full`, 64), so one has to be signed out first.
export type SignInClosed = "off" | "full"

export type Page = {
  readonly state: Store<PageState>
  // Why sign-in is closed, while `state` is `sign-in-closed`; null otherwise.
  readonly closed: Store<SignInClosed | null>
  // The command a person runs the page's runner by in its own shell, as the runner says it
  // (`novadeck-server`), for a sign-in code made there; null where it says none (a desktop app's
  // runner, one run from the repository, the tunnel's computer) or hasn't yet.
  readonly command: Store<string | null>
  // Trades a sign-in code (or a whole sign-in link) for this browser's sign-in on its own runner,
  // shared by all its tabs. The page also signs in by itself from a link's `#sign-in=<code>`,
  // then strips it. Tunnel pages open their pairing loader instead.
  readonly signIn: (code: string) => void
  // From `signed-out-here`: asks for a new link; tunnel pages open the pairing loader.
  readonly signInAgain: () => void
  // From `unreachable`: tries again now (the page also tries again by itself). From
  // `sign-in-closed`: trades the code again.
  readonly retry: () => void
  // Signs this browser out at its own runner, which ends it on every machine, in every tab.
  // A phone may hand confirmation to native and keep its session until that confirmation.
  // Rejects where it couldn't (the runner didn't answer): then nothing changed, and the app runs on.
  readonly signOut: () => Promise<void>
  // A phone's page over the tunnel (architecture/tunnel-design.md, §6), absent elsewhere: it
  // reaches one computer, and pairs again at the relay's loader (`pair`, which leaves the page),
  // from a new QR code or link. The loader owns the link key and code.
  readonly tunnel?:
    | {
        readonly pair: () => void
        // The last attempt to open pairing failed. The person can try again here.
        readonly pairFailed?: Store<boolean>
        // The name reported for the exact live pin by the guest, absent for an unnamed target.
        readonly targetName?: Store<string | undefined>
        // Authenticated retirement advice from a computer that moved to another pool.
        readonly moved?: Store<boolean>
        // Whether this phone signed out while its computer couldn't be told: its key is gone
        // here, but the computer lists it until it's signed out there. Until it pairs again.
        readonly unheard: Store<boolean>
        // Whether the last try to reach the computer failed its check (a channel handshake that
        // didn't hold, as where a relay changes what it passes along), while `state` is
        // `unreachable`: the computer may well be awake, so the page doesn't say to wake it.
        readonly unchecked: Store<boolean>
      }
    | undefined
}

// A sign-in link a machine made: one use, good for ten minutes. `url` is the machine's own
// address with `#sign-in=<code>`; the code can also be typed by hand.
export type SignInLink = {
  readonly url: string
  readonly code: string
  readonly expiresAt: number
}

// Where a browser can come in through a machine: its page's address, or why it can't (no public
// address, no page built there, Machines off there, a desktop app with no listener, or this
// frontend doesn't reach it).
export type Door =
  | { readonly url: string }
  | {
      readonly reason: "no-address" | "no-page" | "off" | "desktop" | "unreachable"
    }

// A browser signed in, listed once by the row on the machine it signed in through: signing it
// out there ends it on every machine, as its passes to the others come from there. Desktop apps
// aren't browsers.
export type SignedInBrowser = {
  readonly id: string
  readonly name: string
  // The machine it signed in through, by its runner's id.
  readonly through: string
  // When a session of it last proved itself or ended there, in epoch ms; null where none has.
  readonly lastSeenAt: number | null
  // Whether a session of it is open there now.
  readonly connected: boolean
  // Whether it is this browser.
  readonly thisOne: boolean
  // The page it signed in from (`https://host`), as its machine lists it; null or absent where
  // that isn't told. A phone paired over the tunnel signed in from the tunnel's origin.
  readonly origin?: string | null
  readonly rename: (name: string) => Promise<void>
  // Signs it out on the machine it came through, which ends it everywhere. On `thisOne` it is the
  // page's own sign-out (`Page.signOut`): the cookie is cleared too, and every tab asks for a link.
  readonly signOut: () => Promise<void>
}

// The browsers' side of the machines followed (architecture/multi-runner-3b-ui.md, "The seam"):
// `Machines.browsers`.
export type Browsers = {
  // Every browser signed in through any machine this frontend reaches, oldest first, kept current
  // while anything subscribes; null until the first machine answers.
  readonly list: Store<readonly SignedInBrowser[] | null>
  // Each machine's door (`machine.door`), by its runner's id, this frontend's own machine among
  // them even while it follows no other; kept current while anything subscribes.
  readonly doors: Store<Readonly<Record<string, Door>>>
  // A new sign-in link on `machine`, only where its door has a url.
  readonly signInLink: (machine: string) => Promise<SignInLink>
  // What this frontend's own machine is called while it follows no other: "this server" on a
  // page one serves (the default), "this computer" in the desktop app.
  readonly ownWord?: string
}

import type { Backend } from "@novadeck/core/port"
import { deviceUrl } from "@novadeck/runner-client"

import type { MachinesOptions } from "./index"
import { deviceName } from "./page/device-name"
import { httpCommand, httpSignIn, httpSignOut } from "./page/http"
import { machineKeeper, type MachineKeeper } from "./page/keeper"
import { pageSession, type PageSession } from "./page/page"
import { pageTabs } from "./page/tabs"
import { pageRunnerUrl, ticketSocket } from "./page/transport"
import {
  openTunnelGuest,
  tunnelGuest,
  tunnelSignIn,
  tunnelSignOut,
  tunnelSocket,
  type TunnelGuest,
} from "./page/tunnel"
import { reloadOnNewVersion } from "./server-updates"

// A browser's page served by a runner (architecture/multi-runner-frontend.md, "Step 3b"): the
// page store the sign-in views read, and how the backend follows the other machines from it,
// each dialled by the page itself with a ticket its own runner asks that machine for.

// A runner serves its page only while the person's Machines switch, an Experimental one, is on:
// the page is Experimental's, and has no updates of its own (a reload loads the runner's).
export const servedUpdates: NonNullable<Backend["updates"]> = {
  onOffer: () => () => {},
  openPage: () => {},
  channel: { get: async () => "experimental", set: () => {} },
}

export type PageStart = {
  readonly page: PageSession
  // How the backend follows the other machines, by tickets.
  readonly machines: (follow: () => Promise<boolean>) => MachinesOptions
  readonly close: () => void
}

// The page's sign-in link in its address, read as the page opens and as a link opened in its tab
// changes it, then taken out of it.
const addressFragment = (page: Window) => ({
  read: () => page.location.hash,
  strip: () => {
    const { pathname, search } = page.location
    page.history.replaceState(page.history.state, "", `${pathname}${search}`)
  },
  watch: (listener: () => void) => {
    page.addEventListener("hashchange", listener)
    return () => page.removeEventListener("hashchange", listener)
  },
})

// What the page follows the other machines with: their link addresses as the own runner lists
// them, each turned into its device address, and a ticket there for each connection.
export const pageMachines = (
  page: Pick<PageSession, "device" | "signOut">,
  keeper: MachineKeeper,
  follow: () => Promise<boolean>,
  // Told each version the page's server runs: the page loads again once it's another.
  servedVersion?: (version: string) => void,
): MachinesOptions => ({
  transport: (machine, url) =>
    ticketSocket(deviceUrl(url) ?? undefined, () => keeper.ticket(machine)),
  follow,
  access: (listener) => {
    listener(keeper.access())
    return keeper.watch(listener)
  },
  signIn: (machine) => keeper.signIn(machine),
  refused: (machine, reason) => keeper.refused(machine, reason),
  thisDevice: () => page.device(),
  signOutHere: () => page.signOut(),
  ...(servedVersion && { servedVersion }),
})

export const startPage = (page: Window = window): PageStart => {
  const tabs = pageTabs()
  const session = pageSession({
    url: pageRunnerUrl(page.location),
    name: deviceName(page.navigator.userAgent),
    signIn: httpSignIn(page.location.href),
    signOut: httpSignOut(page.location.href),
    command: httpCommand(page.location.href),
    fragment: addressFragment(page),
    tabs,
  })
  const keeper = machineKeeper({
    ask: async (machine, asked) => {
      const own = session.current()
      if (!own) throw Object.assign(new Error("Not connected."), { code: "DISCONNECTED" })
      return own.supports("machines.credential")
        ? own.machines.credential(machine, asked)
        : { credential: null, refused: "outdated" }
    },
  })
  // Each sign-in is another device, which no machine has signed out: what the keeper knew of the
  // one before goes.
  const stopSessions = session.session.subscribe(() => keeper.forget())
  // One for the page's life, across every connection it makes.
  const servedVersion = reloadOnNewVersion(() => page.location.reload())
  // A tab that reconnected as the device another tab's sign-in made: no machine signed that out.
  const stopReassigned = session.reassigned.subscribe(() => keeper.forget())
  return {
    page: session,
    machines: (follow) => pageMachines(session, keeper, follow, servedVersion),
    close: () => {
      stopSessions()
      stopReassigned()
      keeper.close()
      session.close()
      tabs.close()
    },
  }
}

/**
 * The page over the tunnel (architecture/tunnel-design.md, §6): the same page session, its own
 * runner reached through the relay's `/client.js` rather than a cookie, signed in and out with
 * the phone's key. One computer per page: no other machines, so the backend gets no `machines`
 * from it, and no sign-in links for other browsers.
 */
export const startTunnelPage = (
  page: Window = window,
  open: () => Promise<TunnelGuest> = () => openTunnelGuest(page),
): Omit<PageStart, "machines"> & { readonly name: string } => {
  const tabs = pageTabs()
  const name = deviceName(page.navigator.userAgent)
  // The relay's loader, at its root, pairs a phone from a QR code or a pasted link.
  const pair = (): void => page.location.assign(new URL("/", page.location.href).href)
  // A phone with no computer pinned here (as an installed app starts) can't take a code: it pairs
  // at the loader. Any other failure is the page's to say (`relay-outdated`, `unreachable`).
  const guest = tunnelGuest(open, pair)
  // Opened at once, so a phone with nothing pinned goes to pair before it shows anything.
  void guest().catch(() => {})
  const session = pageSession({
    url: page.location.origin,
    name,
    transport: () => tunnelSocket(guest),
    signIn: tunnelSignIn(guest),
    signOut: tunnelSignOut(guest),
    tabs,
    tunnel: { pair, reload: () => page.location.reload() },
  })
  return {
    page: session,
    name,
    close: () => {
      session.close()
      tabs.close()
    },
  }
}

export { RelayOutdated, tunnelMode } from "./page/tunnel"
export type { PageSession } from "./page/page"

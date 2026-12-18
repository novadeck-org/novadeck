import type {
  ListenerSettings,
  ListenerView,
  MachineLink,
  MachineLinks,
  MachineListener,
} from "@novadeck/core/machine-links"
import type { Machine, Machines } from "@novadeck/core/machines"
import type { Browsers, Door, SignedInBrowser } from "@novadeck/core/page"
import { createStore, type MutableStore } from "@novadeck/core/store"

import { createDemoMachinePool, type DemoPoolScene } from "./machine-pool"
import { demoPage } from "./page"
import { createDemoTunnel, demoTunnelOn, type DemoTunnel } from "./tunnel"

export { demoTunnelOff, demoTunnelOn, type DemoTunnel } from "./tunnel"
export { demoPoolRunners, type DemoPoolScene } from "./machine-pool"

// The demo's machines (machines.ts in core), by their runners' ids: none, as on every runner yet,
// until the debug panel's Machines group lists some. This computer is "laptop"; vps is the
// runner Preferences > Machines links, by the same id.
export type DemoMachines = Machines & {
  readonly set: (list: readonly Machine[]) => void
  // Whether this window follows the machines, as one that opened with Machines on does; off, it
  // has no `follow`, as one Machines came on in after it opened.
  readonly setFollowing: (following: boolean) => void
  // Sets the browsers Preferences > Machines > Browsers lists: null where this app can't list
  // them.
  readonly setBrowsers: (browsers: readonly DemoBrowser[] | null) => void
  // Sets each machine's door, by id.
  readonly setDoors: (doors: Readonly<Record<string, Door>>) => void
  // Makes the browsers' actions (rename, sign out, a new link) fail as an unreachable runner's do.
  readonly setFailing: (failing: boolean) => void
  // Makes the next sign-in links run out at once.
  readonly setSpent: (spent: boolean) => void
}

// A signed-in browser as the debug panel sets it: the seam's row without its actions.
export type DemoBrowser = Omit<SignedInBrowser, "rename" | "signOut">

// A phone signed in through vps now, and a browser through vps seen a day ago.
export const demoBrowsers: readonly DemoBrowser[] = [
  {
    id: "p".repeat(22),
    name: "Firefox on Android",
    through: "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a",
    lastSeenAt: null,
    connected: true,
    thisOne: false,
  },
  {
    id: "b".repeat(22),
    name: "Chrome on Windows",
    through: "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a",
    lastSeenAt: Date.UTC(2026, 11, 4, 18, 30),
    connected: false,
    thisOne: false,
  },
]

// A phone paired with this computer over its tunnel, seen an hour ago.
export const demoPhone: DemoBrowser = {
  id: "f".repeat(22),
  name: "Safari on iPhone",
  through: "0b9d6c43-6d2e-4b8a-9f51-3c2a7e1d5f60",
  lastSeenAt: Date.UTC(2026, 11, 8, 16, 0),
  connected: false,
  thisOne: false,
  // The tunnel's address on Novadeck's relay, which marks it a phone.
  origin: demoTunnelOn.origin,
}

// The debug panel can pair devices without a real relay. Keep its browser list and
// the pairing count in sync, leaving direct browser sessions alone.
export const connectDemoPairing = (machines: DemoMachines, tunnel: DemoTunnel): void => {
  const list = machines.browsers!.list
  let origin: string | null = null
  let phones = 0
  tunnel.view.subscribe(() => {
    const next = tunnel.view.getSnapshot()
    if (!next || next === "none" || (next.origin === origin && next.phones === phones)) return
    const rows = list.getSnapshot() ?? []
    const direct = rows.filter((row) => !row.origin || row.origin !== origin)
    const kept = rows.filter((row) => row.origin && row.origin === next.origin)
    origin = next.origin
    phones = next.phones
    if (!phones && rows.length === direct.length) return
    machines.setBrowsers([
      ...Array.from(
        { length: phones },
        (_, i) =>
          kept[i] ?? {
            ...demoPhone,
            origin,
            connected: true,
            id: crypto.randomUUID(),
            name: i === 0 ? demoPhone.name : "Chrome on laptop " + i,
          },
      ),
      ...direct,
    ])
  })
  list.subscribe(() => {
    const rows = list.getSnapshot()
    const current = tunnel.view.getSnapshot()
    if (!origin || !rows || !current || current === "none") return
    const count = rows.filter((row) => row.origin === origin).length
    if (count >= phones) return
    phones = count
    tunnel.setTunnel({ ...current, phones })
    if (!phones) void tunnel.pairing(false)
  })
}

// This computer is a desktop app, which a browser can't open; vps has a page at its address.
export const demoDoors: Readonly<Record<string, Door>> = {
  "0b9d6c43-6d2e-4b8a-9f51-3c2a7e1d5f60": { reason: "desktop" },
  "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a": { url: "https://vps.example/" },
}

// What an action says where the runner doesn't answer, as the real page's does.
const unreachable = (): Promise<never> =>
  Promise.reject(new Error("Novadeck can't reach the runner."))

// The browsers' side: a made-up link, and browsers that sign out and rename at once; this one
// signs out through the page, as the seam says.
const demoMachineBrowsers = (): Browsers &
  Pick<DemoMachines, "setBrowsers" | "setDoors" | "setFailing" | "setSpent"> => {
  let failing = false
  let spent = false
  const list: MutableStore<readonly SignedInBrowser[] | null> = createStore<
    readonly SignedInBrowser[] | null
  >(null)
  const doors = createStore<Readonly<Record<string, Door>>>(demoDoors)
  const rows = (browsers: readonly DemoBrowser[] | null): readonly SignedInBrowser[] | null =>
    browsers?.map((browser) => ({
      ...browser,
      rename: async (name: string) => {
        if (failing) return unreachable()
        list.update((now) =>
          rows(
            now?.map((each) => (each.id === browser.id ? { ...each, name: name.trim() } : each)) ??
              null,
          ),
        )
      },
      signOut: async () => {
        if (failing) return unreachable()
        if (browser.thisOne) return demoPage.signOut()
        list.update((now) => now?.filter((each) => each.id !== browser.id) ?? null)
      },
    })) ?? null
  list.update(() => rows(demoBrowsers))
  return {
    list,
    doors,
    signInLink: async (machine) => {
      if (failing) return unreachable()
      const door = doors.getSnapshot()[machine]
      const url = door && "url" in door ? door.url : "https://vps.example/"
      return {
        url: `${url}#sign-in=K7QM-2D9X-PR4T-HV8N`,
        code: "K7QM-2D9X-PR4T-HV8N",
        expiresAt: spent ? Date.now() - 60_000 : Date.now() + 10 * 60_000,
      }
    },
    setBrowsers: (browsers) => list.update(() => rows(browsers)),
    setDoors: (next) => doors.update(() => next),
    setFailing: (next) => {
      failing = next
    },
    setSpent: (next) => {
      spent = next
    },
  }
}

export const demoLaptop: Machine = {
  id: "0b9d6c43-6d2e-4b8a-9f51-3c2a7e1d5f60",
  word: "laptop",
  name: "laptop",
  state: "connected",
}

export const demoVpsMachine: Machine = {
  id: "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a",
  word: "vps",
  name: "vps",
  state: "connected",
}

export const demoGpuBox: Machine = {
  id: "a4e2b7c9-1d3f-4e6a-8b5c-7d9e0f1a2b3c",
  word: "gpu-box",
  name: "gpu-box",
  state: "connected",
}

// Signing in again to a machine that signed this app out lets it in at once.
// Following in the demo changes nothing: its machines are whatever the debug panel sets.
const demoFollow = (): void => {}

export const createDemoMachines = (): DemoMachines => {
  const list = createStore<readonly Machine[]>([])
  const browsers = demoMachineBrowsers()
  let following = true
  const demo: DemoMachines = {
    here: demoLaptop.id,
    list,
    setFollowing: (next) => {
      following = next
    },
    set: (next) => list.update(() => next),
    browsers: { list: browsers.list, doors: browsers.doors, signInLink: browsers.signInLink },
    setBrowsers: browsers.setBrowsers,
    setDoors: browsers.setDoors,
    setFailing: browsers.setFailing,
    setSpent: browsers.setSpent,
    signIn: async (id) => {
      list.update((machines) =>
        machines.map((each) =>
          each.id === id && each.state === "signed-out"
            ? { ...each, state: "connected" as const }
            : each,
        ),
      )
      return list.getSnapshot().some((each) => each.id === id)
    },
  }
  // Read at each look, as Preferences reads it: absent while this window doesn't follow them.
  Object.defineProperty(demo, "follow", {
    enumerable: true,
    get: () => (following ? demoFollow : undefined),
  })
  return demo
}

export const isDemoMachines = (machines: Machines | undefined): machines is DemoMachines =>
  machines !== undefined && "set" in machines

// The demo's linked machines (Preferences > Machines, Experimental): none until the debug panel
// links some. A join links "vps" whatever the code, and is refused
// while vps is linked, as the runner refuses a machine linked already. This computer's listener
// is off until turned on; the debug panel sets how it stands, and makes the next turn-on fail.
export type DemoMachineLinks = MachineLinks & {
  readonly setPoolScene: (scene: DemoPoolScene) => void
  readonly set: (list: readonly MachineLink[]) => void
  readonly listener: MachineListener
  readonly setListener: (view: ListenerView) => void
  // Makes the next turn-on fail with `failure`, as a port taken does; null lets it listen.
  readonly setListenFailure: (failure: string | null) => void
  // This computer's tunnel: off until turned on (tunnel.ts).
  readonly tunnel: DemoTunnel
}

// The listener's stand-in. It takes an address as the runner does, by a short version of its
// rules: https or wss, or http on this computer at the listener's port.
const listenerProblem = ({ url, port }: ListenerSettings): string | null => {
  const address = URL.parse(url.trim())
  if (address === null)
    return `${url.trim()} isn't an address. Give the one others open, such as https://laptop.tailnet.ts.net.`
  if (address.protocol === "https:" || address.protocol === "wss:") return null
  if (address.protocol !== "http:" && address.protocol !== "ws:")
    return "The address starts with https://. Tailscale or a proxy gives you one."
  if (!["localhost", "127.0.0.1", "[::1]"].includes(address.hostname))
    return "Plain http reaches this computer only. For other devices, put https in front: Tailscale or a proxy."
  if (address.hostname === "[::1]")
    return `Novadeck listens on 127.0.0.1. Give http://127.0.0.1:${port}.`
  const at = Number(address.port || 80)
  return at === port
    ? null
    : `That address points at port ${at}, but Novadeck listens on ${port}. Make them the same.`
}

const demoListener = (
  // Told the page's address once it listens, and null once it stops.
  told: (url: string | null) => void,
): Pick<DemoMachineLinks, "listener" | "setListener" | "setListenFailure"> => {
  const view = createStore<ListenerView | null>({ settable: true, settings: null, state: "off" })
  let failure: string | null = null
  const show = (next: ListenerView): ListenerView => {
    view.update(() => next)
    const page = next.state === "on" && next.settings ? URL.parse(next.settings.url) : null
    told(
      page
        ? `${page.protocol === "wss:" ? "https:" : page.protocol === "ws:" ? "http:" : page.protocol}//${page.host}/`
        : null,
    )
    return next
  }
  return {
    listener: {
      view,
      refresh: () => {},
      set: async (settings) => {
        // Off keeps the address for next time, as the runner does.
        if (settings === null)
          return show({
            settable: true,
            settings: view.getSnapshot()?.settings ?? null,
            state: "off",
          })
        const problem = listenerProblem(settings)
        if (problem !== null) throw new Error(problem)
        const given = new URL(settings.url.trim())
        const kept = { url: `${given.protocol}//${given.host}/`, port: settings.port }
        return show(
          failure === null
            ? { settable: true, settings: kept, state: "on" }
            : { settable: true, settings: kept, state: "failed", failure },
        )
      },
    },
    setListener: (next) => void show(next),
    setListenFailure: (next) => {
      failure = next
    },
  }
}

export const demoVps: MachineLink = {
  id: demoVpsMachine.id,
  name: "vps",
  word: "vps",
  url: "wss://vps.example/api/link",
  state: "connected",
  since: Date.UTC(2026, 11, 1),
}

// A machine's word as the runner folds it (its `projectWord`): lowercase, each run of anything
// but letters and digits one dash, none at either end, at most 64 characters; a word of nothing
// but such characters keeps them, its spaces as dashes.
const folded = (word: string): string => {
  const lower = word.normalize("NFKC").toLowerCase()
  const plain = lower.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "")
  const whole = plain || lower.trim().replace(/\s+/g, "-")
  let cut = ""
  for (const character of whole) {
    if (cut.length + character.length > 64) break
    cut += character
  }
  return cut.replace(/-+$/, "") || cut
}

export const createDemoMachineLinks = (
  // Told this computer's page address while its listener is on, and null while it's off.
  door: (url: string | null) => void = () => {},
): DemoMachineLinks => {
  const list = createStore<readonly MachineLink[]>([])
  const baseTunnel = createDemoTunnel()
  const sharing = createDemoMachinePool(list, baseTunnel)
  return {
    list,
    set: (next) => {
      sharing.reset()
      list.update(() => next)
    },
    ...demoListener(door),
    pool: sharing.pool,
    setPoolScene: sharing.setPoolScene,
    linkPlan: sharing.linkPlan,
    confirmLink: sharing.confirmLink,
    removePlan: sharing.removePlan,
    removePool: sharing.removePool,
    tunnel: {
      ...baseTunnel,
      pool: sharing.pool,
      forgetPlan: sharing.forgetPlan,
      forgetPool: sharing.forgetPool,
    },
    join: async () => {
      const known = list.getSnapshot().find((each) => each.id === demoVps.id)
      if (known)
        throw new Error(
          `This runner is linked to ${known.word} already: remove it first to link it again.`,
        )
      list.update((links) => [...links, demoVps])
      return sharing.joined(demoVps)
    },
    remove: async (id) => {
      sharing.remove([id])
    },
    rename: async (id, word) => {
      const machine = list.getSnapshot().find((each) => each.id === id)
      const next = folded(word)
      if (next === "") throw new Error("A machine's word needs a letter or a digit.")
      if (list.getSnapshot().some((each) => each.id !== id && each.word === next))
        throw new Error(`Another machine here goes by "${next}".`)
      if (!machine) return sharing.renameIndirect(id, next)
      const renamed = { ...machine, word: next }
      list.update((links) => links.map((each) => (each.id === id ? renamed : each)))
      return renamed
    },
  }
}

export const isDemoMachineLinks = (links: MachineLinks | undefined): links is DemoMachineLinks =>
  links !== undefined && "set" in links

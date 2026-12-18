import type { MachineLink, MachineLinks, MachinePoolView } from "@novadeck/core/machine-links"
import type { Machine, MachineLinking, Machines } from "@novadeck/core/machines"
import type { ServerUpdate, ServerUpdates } from "@novadeck/core/server-update"
import { forgetServerUpdatePresses } from "@novadeck/core/server-update-press"
import { createStore } from "@novadeck/core/store"
import type { PreferencesValue } from "@novadeck/core/types"
import { nextFrame, render, type Rendered } from "@novadeck/test-kit/render"
import { act, createElement, type ComponentProps } from "react"
import { afterEach, vi } from "vitest"

import { describe, eventually, expect, it } from "../test"
import { Preferences } from "./Preferences"
import { readPreferences } from "./preferences-storage"

vi.hoisted(() => {
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
})

const mounted: Rendered[] = []
afterEach(() => mounted.splice(0).forEach((page) => page.unmount()))

const vps: MachineLink = {
  id: "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a",
  name: "vps",
  word: "vps",
  url: "wss://vps.example/api/link",
  state: "connected",
  since: 1,
}

const fakeLinks = (overrides: Partial<MachineLinks> = {}) => {
  const list = createStore<readonly MachineLink[]>([])
  const calls: string[] = []
  const links: MachineLinks = {
    list,
    join: async (code) => {
      calls.push(`join ${code}`)
      list.update(() => [vps])
      return vps
    },
    remove: async (id) => {
      calls.push(`remove ${id}`)
      list.update(() => [])
    },
    rename: async (id, word) => {
      calls.push(`rename ${id} ${word}`)
      return { ...vps, word }
    },
    ...overrides,
  }
  return { links, list, calls }
}

const experimental = { on: true, onChange: () => {}, revealed: true, onReveal: () => {} }

const show = async (props: Partial<ComponentProps<typeof Preferences>>): Promise<void> => {
  const page = render(
    createElement(Preferences, {
      open: true,
      tab: "machines",
      onTabChange: () => {},
      value: readPreferences(),
      onChange: () => {},
      onClose: () => {},
      ...props,
    }),
  )
  mounted.push(page)
  await nextFrame()
}

const tabs = (): string[] =>
  [...document.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent ?? "")
const on: PreferencesValue = { ...readPreferences(), machines: true }
const button = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => each.textContent === name || each.getAttribute("aria-label") === name,
  )
const confirm = () =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(
    (each) => each.textContent === "Link" || each.textContent?.startsWith("Remove"),
  )
const type = (input: HTMLInputElement, text: string): void =>
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
    setter.call(input, text)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })

describe("the Machines row on the Experimental page", () => {
  it("isn't there where the backend's runner links none, as one before revision 35", async () => {
    await show({ tab: "experimental", experimental })
    expect(document.getElementById("machines-label")).toBeNull()
  })

  it("turns the Machines page on, kept as this device's preference", async () => {
    const changes: PreferencesValue[] = []
    await show({
      tab: "experimental",
      experimental,
      machineLinks: fakeLinks().links,
      onChange: (value) => changes.push(value),
    })
    expect(tabs()).not.toContain("Machines")
    const toggle = document.querySelector<HTMLElement>(
      '[role="switch"][aria-labelledby="machines-label"]',
    )
    expect(toggle?.getAttribute("aria-checked")).toBe("false")
    act(() => toggle?.click())
    expect(changes.at(-1)?.machines).toBe(true)
  })
})

describe("the Machines page", () => {
  it("starts and stops the pool watch with the open Machines page and its switch", async () => {
    const stop = vi.fn<() => void>()
    const follow = vi.fn<() => () => void>(() => stop)
    const { links } = fakeLinks({ pool: { ...createStore(null), follow } })
    const preferences = (
      open: boolean,
      tab: "machines" | "appearance",
      value = on,
      phone = false,
    ) =>
      createElement(Preferences, {
        open,
        tab,
        value,
        phone,
        experimental,
        machineLinks: links,
        onTabChange: () => {},
        onChange: () => {},
        onClose: () => {},
      })
    const page = render(preferences(false, "machines"))
    page.rerender(preferences(true, "machines", { ...on, machines: false }))
    await nextFrame()
    page.rerender(preferences(true, "appearance"))
    expect(follow).not.toHaveBeenCalled()
    page.rerender(preferences(true, "machines"))
    expect(follow).toHaveBeenCalledOnce()
    page.rerender(preferences(true, "appearance"))
    expect(stop).toHaveBeenCalledOnce()
    page.rerender(preferences(true, "machines"))
    expect(follow).toHaveBeenCalledTimes(2)
    page.rerender(preferences(false, "machines"))
    expect(stop).toHaveBeenCalledTimes(2)
    // The phone layout shows all enabled sections in one scroll.
    page.rerender(preferences(true, "appearance", on, true))
    await nextFrame()
    expect(follow).toHaveBeenCalledTimes(3)
    page.rerender(preferences(true, "appearance", { ...on, machines: false }, true))
    expect(stop).toHaveBeenCalledTimes(3)
    page.unmount()
  })

  it("offers a reload where Machines came on after this window opened, and only there", async () => {
    const reload = vi.fn<() => void>()
    await show({ value: on, experimental, machineLinks: fakeLinks().links, reload })
    expect(document.body.textContent).toContain("Reload to see your machines")
    act(() => button("Reload")!.click())
    expect(reload).toHaveBeenCalledTimes(1)
    mounted.splice(0).forEach((page) => page.unmount())
    // A window that follows them already has nothing to reload.
    const machines: Machines = {
      here: vps.id,
      list: createStore<readonly Machine[]>([]),
      follow: () => {},
    }
    await show({ value: on, experimental, machineLinks: fakeLinks().links, machines, reload })
    expect(document.body.textContent).not.toContain("Reload to see your machines")
  })

  it("shows nothing of linked machines with its switch off, as on a build before it", async () => {
    const { links, list } = fakeLinks()
    list.update(() => [vps])
    const selected = (): string | null =>
      document.querySelector('[role="tab"][aria-selected="true"]')?.textContent ?? null
    // Asked for by a URL naming the page, with Experimental on but the switch off.
    await show({ value: readPreferences(), experimental, machineLinks: links })
    expect(tabs()).not.toContain("Machines")
    expect(selected()).toBe("Appearance")
    expect(document.querySelector('[role="tabpanel"][aria-labelledby$="machines"]')).toBeNull()
    expect(document.getElementById(`machine-${vps.id}`)).toBeNull()
    expect(document.querySelector('input[aria-label="Invite code"]')).toBeNull()
  })

  it("shows only while Experimental and its switch are on", async () => {
    await show({ value: on, machineLinks: fakeLinks().links })
    expect(tabs()).not.toContain("Machines")
    await show({ value: on, experimental, machineLinks: fakeLinks().links })
    expect(tabs()).toContain("Machines")
  })

  it("offers only a pasted invite and lists the machine after joining", async () => {
    const { links, calls } = fakeLinks()
    await show({ value: on, experimental, machineLinks: links })
    const section = document.querySelector(
      'section[aria-labelledby="preferences-linked-machines"]',
    )!
    expect(section.querySelector("form")?.textContent).toContain("Link a remote runner")
    expect(section.querySelectorAll(".settings-card")).toHaveLength(1)
    expect(section.textContent).not.toContain("No machine is linked yet.")
    expect(button("Make invite")).toBeUndefined()
    expect(document.body.textContent).toContain("novadeck-server invite")
    const field = document.querySelector<HTMLInputElement>('input[aria-label="Invite code"]')!
    type(field, "wss://vps.example/api/link#ndi_xyz")
    act(() => button("Join")?.click())
    await eventually(() => expect(document.body.textContent).toContain("Linked to vps."))
    expect(calls).toEqual(["join wss://vps.example/api/link#ndi_xyz"])
    expect(section.querySelectorAll(".settings-card")).toHaveLength(2)
    expect(section.querySelector(`[id="machine-${vps.id}"]`)?.textContent).toBe("vps")
    expect(document.getElementById(`machine-${vps.id}-description`)?.textContent).toContain(
      "Connected",
    )
  })

  it("shows server setup commands without changing linked machines", async () => {
    const { links, calls } = fakeLinks()
    await show({ value: on, experimental, machineLinks: links })
    act(() => button("Set up a server")?.click())
    await eventually(() =>
      expect(
        document.querySelector('[role="dialog"][aria-label="Set up a remote runner"]'),
      ).not.toBeNull(),
    )
    const setup = document.querySelector('[role="dialog"][aria-label="Set up a remote runner"]')!
    expect(setup.textContent).toContain("Linux server")
    expect(setup.textContent).toContain("HTTPS address")
    expect(setup.querySelector('[aria-label="Server install command"]')?.textContent).toBe(
      "curl -fsSL https://github.com/novadeck-org/novadeck/releases/latest/download/install-server.sh | sh",
    )
    expect(setup.querySelector('[aria-label="Server invite command"]')?.textContent).toBe(
      "novadeck-server invite",
    )
    expect(calls).toEqual([])
    act(() => button("Back to Linked machines")?.click())
    await eventually(() =>
      expect(
        document.querySelector(
          '[role="dialog"][aria-label="Set up a remote runner"]:not([aria-hidden="true"])',
        ),
      ).toBeNull(),
    )
    expect(button("Join")).toBeDefined()
  })

  it("says why a join failed, in the runner's words", async () => {
    const { links } = fakeLinks({
      join: () => Promise.reject(new Error("That invite was refused.")),
    })
    await show({ value: on, experimental, machineLinks: links })
    type(document.querySelector<HTMLInputElement>('input[aria-label="Invite code"]')!, "x")
    act(() => button("Join")?.click())
    await eventually(() => expect(document.body.textContent).toContain("That invite was refused."))
  })

  it("says how many messages wait for a machine, and nothing where none do", async () => {
    const { links, list } = fakeLinks()
    list.update(() => [{ ...vps, state: "unreachable", waiting: 3 }])
    await show({ value: on, experimental, machineLinks: links })
    const description = () => document.getElementById(`machine-${vps.id}-description`)?.textContent
    expect(description()).toBe("Can't be reached · 3 messages waiting · wss://vps.example/api/link")
    act(() => list.update(() => [{ ...vps, waiting: 0 }]))
    await eventually(() => expect(description()).toBe("Connected · wss://vps.example/api/link"))
  })

  it("renames and removes a linked machine", async () => {
    const { links, list, calls } = fakeLinks()
    list.update(() => [{ ...vps, state: "refused" }])
    await show({ value: on, experimental, machineLinks: links })
    expect(document.getElementById(`machine-${vps.id}-description`)?.textContent).toContain(
      "Refused: link it again",
    )
    act(() => button("Rename vps")?.click())
    type(document.querySelector<HTMLInputElement>('input[aria-label="New name for vps"]')!, "box")
    act(() => button("Save")?.click())
    await eventually(() => expect(calls).toContain(`rename ${vps.id} box`))
    act(() => button("Remove vps")?.click())
    await eventually(() => expect(document.body.textContent).toContain("Remove vps?"))
    expect(calls).not.toContain(`remove ${vps.id}`)
    act(() => confirm()!.click())
    await eventually(() => expect(document.getElementById(`machine-${vps.id}`)).toBeNull())
    const section = document.getElementById("machines-join")!.closest("section")!
    expect(section.querySelectorAll(".settings-card")).toHaveLength(1)
    expect(button("Join")).toBeDefined()
    expect(calls).toContain(`remove ${vps.id}`)
  })

  it("says how this app reaches a machine it follows, and signs in again where it was signed out", async () => {
    const { links, list } = fakeLinks()
    list.update(() => [vps])
    const followed = createStore<readonly Machine[]>([
      { id: vps.id, word: "vps", name: "vps", state: "signed-out" },
    ])
    const asked: string[] = []
    const machines: Machines = {
      here: "0b9d6c43-6d2e-4b8a-9f51-3c2a7e1d5f60",
      list: followed,
      signIn: async (id) => {
        asked.push(id)
        followed.update((each) => each.map((one) => ({ ...one, state: "connected" as const })))
        return true
      },
    }
    await show({ value: on, experimental, machineLinks: links, machines })
    const description = () => document.getElementById(`machine-${vps.id}-description`)?.textContent
    expect(description()).toBe("Connected · App signed out · wss://vps.example/api/link")
    act(() => button("Sign in to vps again")?.click())
    await eventually(() => expect(description()).toBe("Connected · wss://vps.example/api/link"))
    expect(asked).toEqual([vps.id])
    expect(button("Sign in to vps again")).toBeUndefined()
  })

  it("says so where the machine doesn't let this app in again", async () => {
    const { links, list } = fakeLinks()
    list.update(() => [vps])
    const machines: Machines = {
      here: "0b9d6c43-6d2e-4b8a-9f51-3c2a7e1d5f60",
      list: createStore<readonly Machine[]>([
        { id: vps.id, word: "vps", name: "vps", state: "signed-out" },
      ]),
      signIn: async () => false,
    }
    await show({ value: on, experimental, machineLinks: links, machines })
    act(() => button("Sign in to vps again")?.click())
    await eventually(() =>
      expect(document.body.textContent).toContain("vps refused sign-in. Try again later."),
    )
  })
})

describe("the Machines page, where this app follows the machines", () => {
  const nas: MachineLink = {
    ...vps,
    id: "2c4e6a8b-1d3f-4b5c-8e7a-9f0b1c2d3e4f",
    name: "nas",
    word: "nas",
    url: "wss://nas.example/api/link",
  }
  const following = (linking: Partial<MachineLinking> = {}) => {
    const unlinked = createStore<Readonly<Record<string, readonly string[]>>>({})
    const calls: string[] = []
    const machines: Machines = {
      here: "0b9d6c43-6d2e-4b8a-9f51-3c2a7e1d5f60",
      list: createStore<readonly Machine[]>([
        { id: vps.id, word: "vps", name: "vps", state: "connected" },
        { id: nas.id, word: "nas", name: "nas", state: "connected" },
      ]),
      linking: {
        unlinked,
        add: async (code) => {
          calls.push(`add ${code}`)
          return { word: "nas", linked: [], failed: [{ word: "vps", why: "vps was busy." }] }
        },
        finish: async (id) => {
          calls.push(`finish ${id}`)
          unlinked.update(() => ({}))
          return { word: "vps", linked: ["nas"], failed: [] }
        },
        rename: async (id, word) => {
          calls.push(`rename ${id} ${word}`)
        },
        ...linking,
      },
    }
    return { machines, unlinked, calls }
  }

  it("adds a machine by its invite, and says which machine it couldn't be linked to", async () => {
    const { links, calls: own } = fakeLinks()
    const { machines, calls } = following()
    await show({ value: on, experimental, machineLinks: links, machines })
    expect(button("Make invite")).toBeUndefined()
    expect(document.getElementById("machines-join")?.textContent).toBe("Link a remote runner")
    type(
      document.querySelector<HTMLInputElement>('input[aria-label="Invite code"]')!,
      "wss://nas#x",
    )
    act(() => button("Join")?.click())
    await eventually(() =>
      expect(document.body.textContent).toContain(
        "Linked to nas. Couldn't link nas to vps. vps was busy. Choose Finish to try again.",
      ),
    )
    expect(calls).toEqual(["add wss://nas#x"])
    // The own runner's join alone isn't asked: the add does it.
    expect(own).toEqual([])
  })

  it("says what a machine isn't linked to, finishes it, and renames it everywhere", async () => {
    const { links, list, calls: own } = fakeLinks()
    list.update(() => [vps, nas])
    const { machines, unlinked, calls } = following()
    unlinked.update(() => ({ [vps.id]: [nas.id], [nas.id]: [vps.id] }))
    await show({ value: on, experimental, machineLinks: links, machines })
    const description = () => document.getElementById(`machine-${vps.id}-description`)?.textContent
    const section = document.getElementById("machines-join")!.closest("section")!
    expect(section.querySelectorAll(".settings-card")).toHaveLength(2)
    expect(description()).toContain("Not linked to nas")
    act(() => button("Finish linking vps")?.click())
    await eventually(() => expect(description()).not.toContain("Not linked"))
    expect(calls).toEqual([`finish ${vps.id}`])
    expect(button("Finish linking vps")).toBeUndefined()
    act(() => button("Rename vps")?.click())
    type(document.querySelector<HTMLInputElement>('input[aria-label="New name for vps"]')!, "box")
    act(() => button("Save")?.click())
    await eventually(() => expect(calls).toContain(`rename ${vps.id} box`))
    expect(own).toEqual([])
  })

  it("says what a finish couldn't link, in the runner's words", async () => {
    const { links, list } = fakeLinks()
    list.update(() => [vps, nas])
    const { machines, unlinked } = following({
      finish: async () => ({
        word: "vps",
        linked: [],
        failed: [{ word: "nas", why: "nas refused it." }],
      }),
    })
    unlinked.update(() => ({ [vps.id]: [nas.id] }))
    await show({ value: on, experimental, machineLinks: links, machines })
    act(() => button("Finish linking vps")?.click())
    await eventually(() =>
      expect(document.body.textContent).toContain("Couldn't link vps to nas. nas refused it."),
    )
  })

  it("joins and renames on this computer's runner alone where this app follows none", async () => {
    const { links, list, calls } = fakeLinks()
    list.update(() => [vps])
    await show({ value: on, experimental, machineLinks: links })
    expect(document.getElementById("machines-join")?.textContent).toBe("Link a remote runner")
    expect(button("Add")).toBeUndefined()
    expect(button("Finish linking vps")).toBeUndefined()
    act(() => button("Rename vps")?.click())
    type(document.querySelector<HTMLInputElement>('input[aria-label="New name for vps"]')!, "box")
    act(() => button("Save")?.click())
    await eventually(() => expect(calls).toEqual([`rename ${vps.id} box`]))
  })
})

describe("a server's update on the Machines page", () => {
  const behind: ServerUpdate = {
    version: "1.21.2",
    channel: "stable",
    blocked: false,
    newest: "1.21.4",
    available: true,
    checkedAt: 1,
    checkFailed: null,
    running: null,
    last: null,
  }
  const fakeServers = (here: ServerUpdate | null, linked: Record<string, ServerUpdate> = {}) => {
    const hereStore = createStore<ServerUpdate | null>(here)
    const linkedStore = createStore<Readonly<Record<string, ServerUpdate>>>(linked)
    const update = vi.fn<(id?: string) => Promise<void>>(async () => {})
    const servers: ServerUpdates = { here: hereStore, linked: linkedStore, update }
    return { servers, here: hereStore, linked: linkedStore, update }
  }
  const status = (): string[] =>
    [...document.querySelectorAll("[data-server-update]")].map((each) => each.textContent ?? "")

  afterEach(forgetServerUpdatePresses)

  it("offers a linked server's newer release on its row, and updates that machine", async () => {
    const { links, list } = fakeLinks()
    list.update(() => [vps])
    const { servers, update } = fakeServers(null, { [vps.id]: behind })
    await show({ value: on, experimental, machineLinks: links, serverUpdates: servers })
    expect(status()).toEqual(["Update available1.21.4 is out on stable. vps runs 1.21.2."])
    // A desktop app's own runner is no server: no This server section.
    expect(document.body.textContent).not.toContain("This server")
    await act(async () => button("Update vps now")!.click())
    expect(update).toHaveBeenCalledWith(vps.id)
    expect(status()).toEqual(["Updating to 1.21.4Starting."])
  })

  it("follows a pressed update through the restart to how it ended", async () => {
    const { links, list } = fakeLinks()
    list.update(() => [vps])
    const { servers, linked } = fakeServers(null, { [vps.id]: behind })
    await show({ value: on, experimental, machineLinks: links, serverUpdates: servers })
    await act(async () => button("Update vps now")!.click())
    act(() =>
      linked.update(() => ({
        [vps.id]: { ...behind, running: { step: "downloading", to: "1.21.4" } },
      })),
    )
    expect(status()).toEqual(["Updating to 1.21.4Downloading."])
    expect(document.querySelector('[role="progressbar"][aria-label="Updating vps"]')).not.toBeNull()
    // Gone for its restart, then back on the new version.
    act(() => list.update(() => [{ ...vps, state: "connecting" }]))
    expect(status()).toEqual(["Updating to 1.21.4Restarting. Novadeck reconnects on its own."])
    act(() => {
      list.update(() => [vps])
      linked.update(() => ({
        [vps.id]: {
          ...behind,
          version: "1.21.4",
          available: false,
          last: { ok: true, from: "1.21.2", to: "1.21.4", at: 5 },
        },
      }))
    })
    expect(status()).toEqual(["Updated to 1.21.4"])
  })

  it("says why an update couldn't start, in the server's words, and offers it again", async () => {
    const { links, list } = fakeLinks()
    list.update(() => [vps])
    const { servers, update } = fakeServers(null, { [vps.id]: behind })
    update.mockRejectedValueOnce(new Error("An update is already running there."))
    await show({ value: on, experimental, machineLinks: links, serverUpdates: servers })
    await act(async () => button("Update vps now")!.click())
    await eventually(() =>
      expect(document.querySelector('[role="alert"]')?.textContent).toBe(
        "An update is already running there.",
      ),
    )
    expect(button("Update vps now")?.disabled).toBe(false)
  })

  it("shows the server's own update on its own page, and offers it", async () => {
    const { servers, update } = fakeServers(behind)
    await show({ value: on, experimental, machineLinks: fakeLinks().links, serverUpdates: servers })
    expect(document.body.textContent).toContain("This server")
    expect(status()).toEqual(["Update available1.21.4 is out on stable. This server runs 1.21.2."])
    await act(async () => button("Update this server now")!.click())
    expect(update).toHaveBeenCalledWith(undefined)
  })

  it("greys Update now on a row whose link is down, as its state is the link's", async () => {
    const { links, list } = fakeLinks()
    list.update(() => [{ ...vps, state: "unreachable" }])
    const { servers } = fakeServers(null, { [vps.id]: behind })
    await show({ value: on, experimental, machineLinks: links, serverUpdates: servers })
    expect(status()).toEqual([
      "Update available1.21.4 is out on stable. vps runs 1.21.2. Update now works once vps is connected.",
    ])
    expect(button("Update vps now")?.disabled).toBe(true)
  })

  it("offers no Update now on a server started by hand", async () => {
    const { servers } = fakeServers({ ...behind, blocked: true })
    await show({ value: on, experimental, machineLinks: fakeLinks().links, serverUpdates: servers })
    expect(status()[0]).toContain("novadeck-server update")
    expect(button("Update this server now")).toBeUndefined()
  })
})

describe("one list of linked machines", () => {
  const laptop = { id: "e30c8468-2c2d-47a5-b591-7ccf45d71f9b", name: "laptop" }
  const home = { id: "e30c8469-2c2d-47a5-b591-7ccf45d71f9a", name: "home-pc" }
  const view: MachinePoolView = {
    self: laptop,
    members: [
      { runner: laptop, direct: false, pool: "ready" },
      { runner: vps, direct: true, pool: "ready" },
      { runner: home, direct: false, through: vps.id, pool: "ready" },
    ],
    confirmations: [],
  }
  const pending = { tx: "123", peer: vps.id, joining: vps.id, phones: 2 }
  const plan = {
    request: { ...pending, digest: "abc", issuer: vps.id, joining: vps, roster: [laptop, vps] },
    phones: 2,
  }
  const dialog = () => document.querySelector('[role="alertdialog"]')
  const click = (label: string) => act(() => button(label)!.click())
  const paste = () => {
    type(document.querySelector<HTMLInputElement>('input[aria-label="Invite code"]')!, "code")
    click("Join")
  }
  it("uses the local name for the first hop, never duplicates a direct member or lists self", async () => {
    const pool = createStore<MachinePoolView | null>(view)
    const { links, list, calls } = fakeLinks({ pool })
    list.update(() => [{ ...vps, word: "server" }])
    await show({ value: on, experimental, machineLinks: links })
    expect(document.querySelectorAll(`[id="machine-${vps.id}"]`)).toHaveLength(1)
    expect(button("Remove laptop")).toBeUndefined()
    expect(document.getElementById(`machine-${home.id}-description`)?.textContent).toBe(
      "Connected · Through server",
    )
    expect(document.body.textContent).not.toContain("Your paired devices can't reach")
    act(() =>
      pool.update(() => ({
        ...view,
        members: view.members.map((row) =>
          row.runner.id === home.id ? { ...row, pool: "outdated" } : row,
        ),
      })),
    )
    expect(document.getElementById(`machine-${home.id}-description`)?.textContent).toBe(
      "Connected · Through server",
    )
    expect(document.body.textContent).toContain(
      "Your paired devices can't reach home-pc until you update Novadeck there",
    )
    click("Rename home-pc")
    type(
      document.querySelector<HTMLInputElement>('input[aria-label="New name for home-pc"]')!,
      "office",
    )
    click("Save")
    await eventually(() => expect(calls).toContain(`rename ${home.id} office`))
    act(() => pool.update(() => ({ ...view, members: [] })))
    expect(button("Remove home-pc")).toBeUndefined()
    expect(button("Remove server")).toBeDefined()
  })
  it("shows an indirect machine away when its first hop drops or Forget cannot reach it", async () => {
    const pool = createStore<MachinePoolView | null>(view)
    const { links, list } = fakeLinks({ pool })
    const server = { ...vps, word: "server" }
    list.update(() => [server])
    await show({ value: on, experimental, machineLinks: links })
    const state = () => document.getElementById(`machine-${home.id}-description`)?.textContent
    expect(state()).toBe("Connected · Through server")
    act(() => list.update(() => [{ ...server, state: "unreachable" }]))
    expect(state()).toBe("Away · Through server")
    act(() => list.update(() => [server]))
    expect(state()).toBe("Connected · Through server")
    act(() =>
      pool.update(() => ({
        ...view,
        members: view.members.map((m) => (m.runner.id === home.id ? { ...m, away: true } : m)),
      })),
    )
    expect(state()).toBe("Away · Through server")
  })
  it("puts exceptions and the blocking machine on the affected row", async () => {
    const { links, list } = fakeLinks({ pool: createStore({ ...view, members: [] }) })
    list.update(() => [{ ...vps, pool: "pending", blocking: home }])
    await show({ value: on, experimental, machineLinks: links })
    const row = () => document.getElementById(`machine-${vps.id}`)!.parentElement!
    expect(row().textContent).toContain("once Novadeck is open on home-pc")
    act(() => list.update(() => [{ ...vps, pool: "pending" }]))
    expect(row().textContent).toContain("Your paired devices don't reach vps yet.")
    act(() => list.update(() => [{ ...vps, pool: "outdated", blocking: laptop }]))
    expect(row().textContent).toContain("update Novadeck here")
    act(() => list.update(() => [{ ...vps, pool: "sharing-settings", blocking: laptop }]))
    expect(row().textContent).toContain(
      "Novadeck can't read its sharing settings. Update Novadeck here.",
    )
    act(() =>
      list.update(() => [{ ...vps, word: "server", pool: "sharing-settings", blocking: vps }]),
    )
    expect(row().textContent).toContain(
      "Novadeck can't read its sharing settings. Update Novadeck on server.",
    )
    for (const [pool, note] of [
      ["outdated", "update Novadeck there"],
      ["insecure-link", "using an https address"],
      ["slot-full", "no room"],
      ["merge-required", "shares paired devices"],
      ["update-relay", "Novadeck's relay needs an update"],
      ["link-again", "Link vps again to reach it from your paired devices."],
      ["sharing-settings", "Update Novadeck here and on vps."],
      ["machines-off", "Turn on Machines in Preferences → Experimental on vps"],
      ["member-limit", "Remove a machine to make room. Novadeck tries again automatically."],
      [
        "admission-full",
        "Too many machines are joining at once. Novadeck tries again automatically.",
      ],
      ["conflict", "can't reach vps"],
    ] as const) {
      act(() => list.update(() => [{ ...vps, pool }]))
      expect(row().querySelector('[data-tone="warning"]')?.textContent).toContain(note)
    }
  })
  for (const here of [true, false])
    it(`reviews a fresh invite with the sign-outs ${here ? "here" : "there"} only after redemption`, async () => {
      const joining = here ? laptop : vps
      const pool = createStore<MachinePoolView | null>({ ...view, members: [] })
      const confirmLink = vi.fn<NonNullable<MachineLinks["confirmLink"]>>(async () => {})
      const linkPlan = vi.fn<NonNullable<MachineLinks["linkPlan"]>>(async () => ({
        ...plan,
        request: { ...plan.request, joining },
      }))
      const { links } = fakeLinks({ pool, linkPlan, confirmLink })
      await show({ value: on, experimental, machineLinks: links })
      paste()
      await eventually(() => expect(document.body.textContent).toContain("Linked to vps."))
      expect(dialog()).toBeNull()
      act(() =>
        pool.update(() => ({
          ...view,
          members: [],
          confirmations: [{ ...pending, joining: joining.id }],
        })),
      )
      await eventually(() =>
        expect(dialog()?.textContent).toContain(here ? "Link laptop to vps?" : "Link vps?"),
      )
      expect(dialog()?.textContent).toContain(`The 2 devices paired with ${joining.name} sign out.`)
      expect(dialog()?.textContent).toContain(
        `To pair them again, get a new code on any of ${here ? "these" : "your"} machines.`,
      )
      expect(dialog()?.textContent).toContain(vps.id.slice(0, 8))
      expect(linkPlan).toHaveBeenCalledWith(vps.id)
      expect(confirmLink).not.toHaveBeenCalled()
      await act(async () => {
        confirm()!.click()
      })
      await eventually(() => expect(confirmLink).toHaveBeenCalledExactlyOnceWith("123", "abc"))
    })
  it("uses the same machine kinds across the subject and roster, including on a server", async () => {
    const next = { ...pending, peer: laptop.id }
    const server = { id: "server-id", name: "server" }
    const pool = createStore<MachinePoolView>({
      self: vps,
      members: [],
      confirmations: [next],
      kinds: {
        [vps.id]: "server",
        [laptop.id]: "laptop",
        [server.id]: "server",
        [home.id]: "desktop",
      },
    })
    const { links, list } = fakeLinks({
      pool,
      confirmLink: async () => {},
      linkPlan: async () => ({
        ...plan,
        request: { ...plan.request, issuer: laptop.id, roster: [laptop, server, home] },
      }),
    })
    list.update(() => [{ ...vps, ...laptop, word: laptop.name }])
    await show({ value: on, experimental, machineLinks: links })
    click("Confirm linking laptop")
    await eventually(() => expect(dialog()?.textContent).toContain("Link vps to laptop?"))
    expect(dialog()?.textContent).toContain("Paired devices then reach all four.")
    expect(dialog()?.textContent).toContain("devices paired with vps sign out")
    expect(dialog()?.querySelectorAll(".lucide-server")).toHaveLength(2)
    expect(dialog()?.querySelectorAll(".lucide-laptop")).toHaveLength(2)
    expect(dialog()?.querySelectorAll(".lucide-monitor")).toHaveLength(1)
  })
  it("opens only the newly added desktop machine while the rest of the links are still being made", async () => {
    const pool = createStore<MachinePoolView | null>({ ...view, members: [] })
    const linkPlan = vi.fn<NonNullable<MachineLinks["linkPlan"]>>(async () => plan)
    const { links, calls, list } = fakeLinks({ pool, linkPlan, confirmLink: async () => {} })
    let finishAdding!: () => void
    const added = new Promise<void>((resolve) => {
      finishAdding = resolve
    })
    const add = vi.fn<MachineLinking["add"]>(async (_code, onLinked) => {
      list.update(() => [vps])
      onLinked?.(vps.id)
      await added
      return { word: vps.word, linked: [], failed: [] }
    })
    const machines: Machines = {
      list: createStore([]),
      here: laptop.id,
      follow: () => {},
      linking: {
        add,
        unlinked: createStore({}),
        finish: vi.fn<MachineLinking["finish"]>(),
        rename: vi.fn<MachineLinking["rename"]>(),
      },
    }
    await show({ value: on, experimental, machineLinks: links, machines })
    type(document.querySelector<HTMLInputElement>('input[aria-label="Invite code"]')!, "code")
    click("Join")
    expect(add).toHaveBeenCalledWith("code", expect.any(Function))
    expect(calls).toEqual([])
    const other = { ...pending, peer: home.id, joining: home.id, tx: "other" }
    act(() => pool.update(() => ({ ...view, confirmations: [other] })))
    expect(dialog()).toBeNull()
    expect(linkPlan).not.toHaveBeenCalled()
    act(() => pool.update(() => ({ ...view, confirmations: [other, pending] })))
    await eventually(() => expect(dialog()?.textContent).toContain("Link vps?"))
    expect(linkPlan).toHaveBeenCalledExactlyOnceWith(vps.id)
    await act(async () => {
      finishAdding()
    })
  })
  it("leaves a confirmation on the row after the fresh invite's 30 seconds expire", async () => {
    const pool = createStore<MachinePoolView | null>({ ...view, members: [] })
    const linkPlan = vi.fn<NonNullable<MachineLinks["linkPlan"]>>(async () => plan)
    const { links } = fakeLinks({ pool, linkPlan, confirmLink: async () => {} })
    await show({ value: on, experimental, machineLinks: links })
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      await act(async () => {
        paste()
      })
      expect(document.body.textContent).toContain("Linked to vps.")
      act(() => vi.advanceTimersByTime(30_001))
      act(() => pool.update(() => ({ ...view, confirmations: [pending] })))
      expect(button("Confirm linking vps")).toBeDefined()
      expect(dialog()).toBeNull()
      expect(linkPlan).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
  it("refuses a fetched plan with the right transaction but a different phone count", async () => {
    const pool = createStore({ ...view, confirmations: [pending] })
    const { links, list } = fakeLinks({
      pool,
      linkPlan: async () => ({ ...plan, phones: 3 }),
      confirmLink: async () => {},
    })
    list.update(() => [vps])
    await show({ value: on, experimental, machineLinks: links })
    click("Confirm linking vps")
    await eventually(() => expect(dialog()?.textContent).toContain("plan changed"))
    expect(confirm()?.disabled).toBe(true)
  })
  it("waits for the stream and reloads the review before allowing Link", async () => {
    const current = { ...view, confirmations: [pending] }
    const pool = createStore<MachinePoolView | null>(current)
    const linkPlan = vi.fn<NonNullable<MachineLinks["linkPlan"]>>(async () => plan)
    const confirmLink = vi.fn<NonNullable<MachineLinks["confirmLink"]>>(async () => {})
    const { links, list } = fakeLinks({ pool, linkPlan, confirmLink })
    list.update(() => [vps])
    await show({ value: on, experimental, machineLinks: links })
    act(() => {
      button("Confirm linking vps")!.click()
      pool.update(() => null)
    })
    expect(linkPlan).not.toHaveBeenCalled()
    expect(dialog()?.textContent).toContain("Checking linked machines")
    expect(confirm()?.disabled).toBe(true)
    act(() => pool.update(() => current))
    await eventually(() => expect(dialog()?.textContent).toContain("Link vps?"))
    expect(linkPlan).toHaveBeenCalledOnce()
    act(() => pool.update(() => null))
    expect(confirm()?.disabled).toBe(true)
    linkPlan.mockResolvedValueOnce({ ...plan, request: { ...plan.request, digest: "fresh" } })
    act(() => pool.update(() => current))
    await eventually(() => expect(confirm()?.disabled).toBe(false))
    expect(linkPlan).toHaveBeenCalledTimes(2)
    await act(async () => confirm()!.click())
    expect(confirmLink).toHaveBeenCalledExactlyOnceWith(pending.tx, "fresh")
  })
  for (const automatic of [true, false])
    it(`keeps an invalidated ${automatic ? "fresh" : "row"} review open until dismissed`, async () => {
      const pool = createStore<MachinePoolView | null>({ ...view, confirmations: [pending] })
      const { links, list } = fakeLinks({
        pool,
        linkPlan: async () => plan,
        confirmLink: async () => {},
      })
      if (!automatic) list.update(() => [vps])
      await show({ value: on, experimental, machineLinks: links })
      if (automatic) paste()
      else click("Confirm linking vps")
      await eventually(() => expect(dialog()?.textContent).toContain("Link vps?"))
      act(() =>
        pool.update(() => ({
          ...view,
          confirmations: automatic ? [] : [{ ...pending, tx: "next" }],
        })),
      )
      expect(dialog()?.textContent).toContain("The plan changed. Open it again.")
      if (!automatic) {
        act(() => {
          list.update(() => [])
          pool.update(() => null)
        })
        expect(dialog()?.textContent).toContain("The plan changed. Open it again.")
      }
      expect(confirm()?.disabled).toBe(true)
      click("Cancel")
      expect(dialog()).toBeNull()
    })
  it("checks the latest confirmation even before the page receives its next notification", async () => {
    let latest: MachinePoolView = { ...view, confirmations: [pending] }
    const pool = { getSnapshot: () => latest, subscribe: () => () => {} }
    const confirmLink = vi.fn<NonNullable<MachineLinks["confirmLink"]>>(async () => {})
    const { links, list } = fakeLinks({ pool, linkPlan: async () => plan, confirmLink })
    list.update(() => [vps])
    await show({ value: on, experimental, machineLinks: links })
    click("Confirm linking vps")
    await eventually(() => expect(confirm()?.disabled).toBe(false))
    latest = view
    act(() => confirm()!.click())
    expect(confirmLink).not.toHaveBeenCalled()
    expect(dialog()?.textContent).toContain("plan changed")
  })
  it("never confirms an earlier link on its own and refuses a changed preview", async () => {
    const pool = createStore<MachinePoolView | null>({ ...view, confirmations: [pending] })
    const confirmLink = vi.fn<NonNullable<MachineLinks["confirmLink"]>>(async () => {})
    const linkPlan = vi.fn<NonNullable<MachineLinks["linkPlan"]>>(async () => ({
      ...plan,
      request: { ...plan.request, tx: "new" },
    }))
    const { links, list } = fakeLinks({ pool, linkPlan, confirmLink })
    list.update(() => [vps])
    await show({ value: on, experimental, machineLinks: links })
    expect(linkPlan).not.toHaveBeenCalled()
    expect(dialog()).toBeNull()
    click("Confirm linking vps")
    await eventually(() => expect(dialog()?.textContent).toContain("plan changed"))
    expect(confirm()?.disabled).toBe(true)
    click("Cancel")
    expect(confirmLink).not.toHaveBeenCalled()
  })
  it("previews an indirect removal, and cancellation never calls either remove method", async () => {
    const removePool = vi.fn<NonNullable<MachineLinks["removePool"]>>(async () => {})
    const removePlan = vi.fn<NonNullable<MachineLinks["removePlan"]>>(async () => ({
      tx: "simple",
      away: [],
      cut: [],
    }))
    const stop = vi.fn<() => void>()
    const follow = vi.fn<() => () => void>(() => stop)
    const { links, list, calls } = fakeLinks({
      pool: { ...createStore(view), follow },
      removePlan,
      removePool,
    })
    list.update(() => [vps])
    await show({ value: on, experimental, machineLinks: links })
    click("Remove home-pc")
    await eventually(() =>
      expect(dialog()?.textContent).toContain("unlinks home-pc from every machine, including vps"),
    )
    expect(removePlan).toHaveBeenCalledWith(home.id)
    expect(follow).toHaveBeenCalledTimes(2)
    click("Cancel")
    expect(stop).toHaveBeenCalledOnce()
    expect(removePool).not.toHaveBeenCalled()
    expect(calls).toEqual([])
  })
  it("shows both sides of a split and only submits that exact plan", async () => {
    const removePool = vi.fn<NonNullable<MachineLinks["removePool"]>>(async () => {})
    const removePlan = async () => ({
      tx: "split",
      away: [],
      cut: [home],
      keep: [laptop],
      phones: 3,
    })
    const { links, list, calls } = fakeLinks({ pool: createStore(view), removePlan, removePool })
    list.update(() => [vps])
    await show({ value: on, experimental, machineLinks: links })
    click("Remove vps")
    await eventually(() => expect(dialog()?.textContent).toContain("home-pc goes with it"))
    expect(dialog()?.textContent).toContain(
      "home-pc is linked only to vps. Removing vps leaves the two of them linked to each other",
    )
    expect(dialog()?.textContent).toContain("Pair 3 devices again with laptop")
    expect(dialog()?.querySelectorAll("ul")).toHaveLength(2)
    expect(removePool).not.toHaveBeenCalled()
    await act(async () => {
      confirm()!.click()
    })
    expect(removePool).toHaveBeenCalledExactlyOnceWith(vps.id, "split")
    expect(calls).toEqual([])
  })
  it("falls back to the existing remove confirmation while the pool stream is unavailable", async () => {
    const pool = createStore<MachinePoolView | null>(null)
    const { links, list, calls } = fakeLinks({ pool })
    list.update(() => [vps])
    await show({ value: on, experimental, machineLinks: links })
    click("Remove vps")
    expect(dialog()?.textContent).toContain(
      "it unlinks from every machine and your paired devices stop reaching it.",
    )
    await act(async () => {
      confirm()!.click()
    })
    expect(calls).toEqual([`remove ${vps.id}`])
  })
  it("rechecks membership before a plain remove when the stream recovers", async () => {
    const pool = createStore<MachinePoolView | null>(null)
    const { links, list, calls } = fakeLinks({ pool })
    list.update(() => [vps])
    await show({ value: on, experimental, machineLinks: links })
    click("Remove vps")
    act(() => pool.update(() => view))
    act(() => confirm()!.click())
    expect(dialog()?.textContent).toContain("plan changed")
    expect(calls).toEqual([])
  })
  it("never falls back to plain remove on preview refusal or an away member", async () => {
    const removePool = vi.fn<NonNullable<MachineLinks["removePool"]>>(async () => {})
    const removePlan = vi
      .fn<NonNullable<MachineLinks["removePlan"]>>(async () => ({
        tx: "away",
        away: [home],
        cut: [],
      }))
      .mockRejectedValueOnce(new Error("Try later."))
    const { links, list, calls } = fakeLinks({ pool: createStore(view), removePlan, removePool })
    list.update(() => [vps])
    await show({ value: on, experimental, machineLinks: links })
    click("Remove vps")
    await eventually(() => expect(document.body.textContent).toContain("Try later."))
    click("Remove vps")
    await eventually(() => expect(dialog()?.textContent).toContain("Open Novadeck on home-pc"))
    expect(confirm()?.disabled).toBe(true)
    expect(removePool).not.toHaveBeenCalled()
    expect(calls).toEqual([])
  })
})

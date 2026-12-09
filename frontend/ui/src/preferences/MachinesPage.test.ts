import type { MachineLink, MachineLinks } from "@novadeck/core/machine-links"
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
    invite: async () => {
      calls.push("invite")
      return { code: "wss://laptop.example/api/link#ndi_abc", runnerName: "laptop", expiresAt: 1 }
    },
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
    expect(document.body.textContent).not.toContain("Invite another runner")
  })

  it("shows only while Experimental and its switch are on", async () => {
    await show({ value: on, machineLinks: fakeLinks().links })
    expect(tabs()).not.toContain("Machines")
    await show({ value: on, experimental, machineLinks: fakeLinks().links })
    expect(tabs()).toContain("Machines")
  })

  it("makes an invite to copy, and joins with a pasted one, listing the machine", async () => {
    const { links, calls } = fakeLinks()
    await show({ value: on, experimental, machineLinks: links })
    expect(document.body.textContent).toContain("No machine is linked yet.")
    act(() => button("Make invite")?.click())
    await eventually(() =>
      expect(document.body.textContent).toContain("wss://laptop.example/api/link#ndi_abc"),
    )
    const field = document.querySelector<HTMLInputElement>('input[aria-label="Invite code"]')!
    type(field, "wss://vps.example/api/link#ndi_xyz")
    act(() => button("Join")?.click())
    await eventually(() => expect(document.body.textContent).toContain("Linked to vps."))
    expect(calls).toEqual(["invite", "join wss://vps.example/api/link#ndi_xyz"])
    expect(document.getElementById(`machine-${vps.id}`)?.textContent).toBe("vps")
    expect(document.getElementById(`machine-${vps.id}-description`)?.textContent).toContain(
      "Connected",
    )
  })

  it("says why an invite or a join failed, in the runner's words", async () => {
    const { links } = fakeLinks({
      invite: () => Promise.reject(new Error("set NOVADECK_PUBLIC_URL.")),
      join: () => Promise.reject(new Error("That invite was refused.")),
    })
    await show({ value: on, experimental, machineLinks: links })
    act(() => button("Make invite")?.click())
    await eventually(() => expect(document.body.textContent).toContain("set NOVADECK_PUBLIC_URL."))
    type(document.querySelector<HTMLInputElement>('input[aria-label="Invite code"]')!, "x")
    act(() => button("Join")?.click())
    await eventually(() => expect(document.body.textContent).toContain("That invite was refused."))
  })

  it("says how many messages wait for a machine, and nothing where none do", async () => {
    const { links, list } = fakeLinks()
    list.update(() => [{ ...vps, state: "unreachable", waiting: 3 }])
    await show({ value: on, experimental, machineLinks: links })
    const description = () => document.getElementById(`machine-${vps.id}-description`)?.textContent
    expect(description()).toBe(
      "Can't be reached · 3 messages waiting · Dialled at wss://vps.example/api/link",
    )
    act(() => list.update(() => [{ ...vps, waiting: 0 }]))
    await eventually(() =>
      expect(description()).toBe("Connected · Dialled at wss://vps.example/api/link"),
    )
  })

  it("renames and removes a linked machine", async () => {
    const { links, list, calls } = fakeLinks()
    list.update(() => [{ ...vps, state: "refused" }])
    await show({ value: on, experimental, machineLinks: links })
    expect(document.getElementById(`machine-${vps.id}-description`)?.textContent).toContain(
      "Refused: link it again",
    )
    act(() => button("Rename vps")?.click())
    type(document.querySelector<HTMLInputElement>('input[aria-label="New word for vps"]')!, "box")
    act(() => button("Save")?.click())
    await eventually(() => expect(calls).toContain(`rename ${vps.id} box`))
    act(() => button("Remove vps")?.click())
    await eventually(() => expect(document.body.textContent).toContain("No machine is linked yet."))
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
    expect(description()).toBe(
      "Connected · It signed this app out · Dialled at wss://vps.example/api/link",
    )
    act(() => button("Sign in to vps again")?.click())
    await eventually(() =>
      expect(description()).toBe(
        "Connected · This app is connected to it · Dialled at wss://vps.example/api/link",
      ),
    )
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
      expect(document.body.textContent).toContain("vps didn't let this app in. Try again later."),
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
    expect(document.getElementById("machines-join")?.textContent).toBe("Add a machine")
    type(
      document.querySelector<HTMLInputElement>('input[aria-label="Invite code"]')!,
      "wss://nas#x",
    )
    act(() => button("Add")?.click())
    await eventually(() =>
      expect(document.body.textContent).toContain(
        "Linked to nas. Couldn't link nas to vps. vps was busy. Try Finish on its row later.",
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
    expect(description()).toContain("Not linked to nas")
    act(() => button("Finish linking vps")?.click())
    await eventually(() => expect(description()).not.toContain("Not linked"))
    expect(calls).toEqual([`finish ${vps.id}`])
    expect(button("Finish linking vps")).toBeUndefined()
    act(() => button("Rename vps")?.click())
    type(document.querySelector<HTMLInputElement>('input[aria-label="New word for vps"]')!, "box")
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
    expect(document.getElementById("machines-join")?.textContent).toBe("Join a runner")
    expect(button("Add")).toBeUndefined()
    expect(button("Finish linking vps")).toBeUndefined()
    act(() => button("Rename vps")?.click())
    type(document.querySelector<HTMLInputElement>('input[aria-label="New word for vps"]')!, "box")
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

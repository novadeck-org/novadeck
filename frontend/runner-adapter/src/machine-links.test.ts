import type { Machine, MachineInvite } from "@novadeck/protocol"
import type { Runner } from "@novadeck/runner-client"
import { vi } from "vitest"

import { createRunnerMachineLinks } from "./machine-links"
import { describe, expect, it } from "./test"
import { channel } from "./testing/channel"

const vps: Machine = {
  id: "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a",
  name: "vps",
  word: "vps",
  url: "wss://vps.example/api/link",
  state: "connected",
  since: 1,
}

const invite: MachineInvite = {
  runner: { id: "0b6e6c55-3c55-4f0e-8d0b-6c1a6d3e5aff", name: "laptop" },
  url: "wss://laptop.example/api/link",
  invite: "ndi_abc_def",
  expiresAt: 600_000,
}

const calls = () => {
  const watched = channel<Machine[]>()
  type Calls = Runner["machines"]
  const machines = {
    list: vi.fn<Calls["list"]>(async () => [vps]),
    watch: vi.fn<Calls["watch"]>(() => watched.iterator),
    invite: vi.fn<Calls["invite"]>(async () => invite),
    join: vi.fn<Calls["join"]>(async () => vps),
    remove: vi.fn<Calls["remove"]>(async () => {}),
    rename: vi.fn<Calls["rename"]>(async () => ({ ...vps, word: "box" })),
    credential: vi.fn<Calls["credential"]>(async () => ({
      credential: null,
      refused: "unreachable",
    })),
  } satisfies Calls
  return { machines, watched }
}

describe("the runner's linked machines", () => {
  it("follows the machines into the list as the runner tells each change", async () => {
    const { machines, watched } = calls()
    const links = createRunnerMachineLinks(machines)
    links.follow()
    links.follow()
    expect(machines.watch).toHaveBeenCalledTimes(1)
    watched.push([vps])
    await vi.waitFor(() => expect(links.links.list.getSnapshot()).toEqual([vps]))
    watched.push([{ ...vps, state: "unreachable" }])
    await vi.waitFor(() =>
      expect(links.links.list.getSnapshot()).toEqual([{ ...vps, state: "unreachable" }]),
    )
    // How many messages wait for it, from a runner that says (revision 36).
    watched.push([{ ...vps, waiting: 2, projects: [] }])
    await vi.waitFor(() => expect(links.links.list.getSnapshot()).toEqual([{ ...vps, waiting: 2 }]))
    links.stop()
    expect(watched.returned()).toBe(1)
  })

  it("gives an invite as one line, and joins with that line", async () => {
    const { machines } = calls()
    const { links } = createRunnerMachineLinks(machines)
    const made = await links.invite()
    expect(made).toEqual({
      code: "wss://laptop.example/api/link#ndi_abc_def",
      runnerName: "laptop",
      expiresAt: 600_000,
    })
    expect(await links.join(` ${made.code} `)).toEqual(vps)
    expect(machines.join).toHaveBeenCalledWith("wss://laptop.example/api/link", "ndi_abc_def")
  })

  it("refuses to join with text that isn't an invite code, asking the runner nothing", async () => {
    const { machines } = calls()
    const { links } = createRunnerMachineLinks(machines)
    await expect(links.join("ndi_abc_def")).rejects.toThrow("isn't an invite code")
    expect(machines.join).not.toHaveBeenCalled()
  })

  it("removes and renames by the runner's id", async () => {
    const { machines } = calls()
    const { links } = createRunnerMachineLinks(machines)
    await links.remove(vps.id)
    expect(machines.remove).toHaveBeenCalledWith(vps.id)
    expect(await links.rename(vps.id, "box")).toMatchObject({ word: "box" })
  })
})

describe("this computer's listener", () => {
  it("is absent where the runner has none to set", () => {
    const { machines } = calls()
    expect(createRunnerMachineLinks(machines).links.listener).toBeUndefined()
  })

  it("is read as the links are followed, and again after each change made here", async () => {
    const { machines } = calls()
    type Calls = Runner["listener"]
    const listener = {
      get: vi.fn<Calls["get"]>(async () => ({ settable: true, settings: null, state: "off" })),
      set: vi.fn<Calls["set"]>(async (settings) => ({
        settable: true,
        settings: settings && { ...settings, url: `${settings.url}/` },
        state: "on",
      })),
    } satisfies Calls
    const links = createRunnerMachineLinks(machines, undefined, listener)
    const view = links.links.listener!.view
    expect(view.getSnapshot()).toBeNull()
    links.follow()
    await vi.waitFor(() =>
      expect(view.getSnapshot()).toEqual({ settable: true, settings: null, state: "off" }),
    )
    await links.links.listener!.set({ url: "https://laptop.tailnet.ts.net", port: 8787 })
    expect(listener.set).toHaveBeenCalledWith({ url: "https://laptop.tailnet.ts.net", port: 8787 })
    expect(view.getSnapshot()).toEqual({
      settable: true,
      settings: { url: "https://laptop.tailnet.ts.net/", port: 8787 },
      state: "on",
    })
    links.stop()
  })
})

import type { Machine } from "@novadeck/core/machines"
import { createStore } from "@novadeck/core/store"
import type { Machine as LinkedMachine } from "@novadeck/protocol"
import type { Runner } from "@novadeck/runner-client"
import { WireError } from "@novadeck/wire"
import { vi } from "vitest"

import { describe, expect, it } from "../test"
import { channel } from "../testing/channel"
import { type LinkingParty, machineLinking } from "./linking"

// Linking the machines a page follows to each other, over fake runners: which pairs aren't
// linked, which side makes the invite, what an add waits for, and a rename on every runner.

const ids = {
  desk: "0b9d6c43-6d2e-4b8a-9f51-3c2a7e1d5f60",
  vps: "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a",
  nas: "2c4e6a8b-1d3f-4b5c-8e7a-9f0b1c2d3e4f",
}
type Name = keyof typeof ids

const link = (name: Name): LinkedMachine => ({
  id: ids[name],
  name,
  word: name,
  url: null,
  state: "connected",
  since: 1,
})

// A runner's machine calls: what it links to (`links`, told to `watch` as it changes), whether
// others reach it (`reached`), and what was asked of it.
const fake = (name: Name, reached: boolean) => {
  let links: LinkedMachine[] = []
  const listeners = new Set<(links: LinkedMachine[]) => void>()
  const asked: string[] = []
  const tell = () => listeners.forEach((listener) => listener(links))
  const machines = {
    watch: () => {
      const queue: LinkedMachine[][] = [links]
      let wake: (() => void) | undefined
      const listener = (next: LinkedMachine[]) => {
        queue.push(next)
        wake?.()
      }
      listeners.add(listener)
      const iterator = {
        [Symbol.asyncIterator]: () => iterator,
        next: async () => {
          while (queue.length === 0)
            // eslint-disable-next-line no-await-in-loop -- Each wait is for the next change.
            await new Promise<void>((resolve) => (wake = resolve))
          return { done: false as const, value: queue.shift()! }
        },
        return: async () => {
          listeners.delete(listener)
          return { done: true as const, value: undefined }
        },
      }
      return iterator
    },
    invite: async () => {
      asked.push("invite")
      if (!reached) throw new Error(`${name} has no address others reach it at.`)
      return { url: `wss://${name}.example/api/link`, invite: `ndi_${name}` }
    },
    join: async (url: string, invite: string) => {
      asked.push(`join ${invite}`)
      const other = invite.slice(4) as Name
      links = [...links, link(other)]
      tell()
      return link(other)
    },
    remove: async (id: string) => {
      asked.push(`remove ${id}`)
      links = links.filter((each) => each.id !== id)
      tell()
    },
    rename: async (id: string, word: string) => {
      asked.push(`rename ${id} ${word}`)
      if (!links.some((each) => each.id === id))
        throw new WireError("NOT_FOUND", "This runner isn't linked to that machine.")
      links = links.map((each) => (each.id === id ? { ...each, word } : each))
      tell()
      return links.find((each) => each.id === id)!
    },
  }
  const party: LinkingParty = { id: ids[name], runner: { machines } as unknown as Runner }
  return {
    party,
    asked,
    machines,
    set: (names: Name[]) => {
      links = names.map(link)
      tell()
    },
  }
}

const page = (names: Name[]) => {
  const machines = createStore<readonly Machine[]>(
    names.map((name) => ({ id: ids[name], word: name, name, state: "connected" })),
  )
  return machines
}

describe("linking the machines a page follows", () => {
  it("says which pairs aren't linked, as each runner says what it links to", async () => {
    const desk = fake("desk", false)
    const vps = fake("vps", true)
    const nas = fake("nas", true)
    desk.set(["vps", "nas"])
    vps.set(["desk"])
    nas.set(["desk"])
    const linking = machineLinking({
      own: desk.party,
      reached: () => [vps.party, nas.party],
      machines: page(["desk", "vps", "nas"]),
    })
    await vi.waitFor(() =>
      expect(linking.unlinked.getSnapshot()).toEqual({
        [ids.vps]: [ids.nas],
        [ids.nas]: [ids.vps],
      }),
    )
    // Finishing vps: vps makes the invite, nas joins.
    expect(await linking.finish(ids.vps)).toEqual({ word: "vps", linked: ["nas"], failed: [] })
    expect(vps.asked).toEqual(["invite"])
    expect(nas.asked).toEqual(["join ndi_vps"])
    vps.set(["desk", "nas"])
    await vi.waitFor(() => expect(linking.unlinked.getSnapshot()).toEqual({}))
    linking.stop()
  })

  it("asks the other side for the invite where one has no address, and says why a pair failed", async () => {
    const desk = fake("desk", false)
    const vps = fake("vps", true)
    desk.set(["vps"])
    vps.set([])
    const linking = machineLinking({
      own: desk.party,
      reached: () => [vps.party],
      machines: page(["desk", "vps"]),
    })
    await vi.waitFor(() => expect(linking.unlinked.getSnapshot()[ids.desk]).toEqual([ids.vps]))
    // The desk makes no invite: vps does, and the desk joins, the link it kept alone gone first.
    expect(await linking.finish(ids.desk)).toEqual({ word: "desk", linked: ["vps"], failed: [] })
    expect(desk.asked).toEqual([`remove ${ids.vps}`, "invite", "join ndi_vps"])
    // A join refused says so, in the runner's words.
    desk.set(["vps"])
    vps.set([])
    vps.machines.invite = async () => {
      throw new Error("vps has no address others reach it at.")
    }
    await vi.waitFor(() => expect(linking.unlinked.getSnapshot()[ids.desk]).toEqual([ids.vps]))
    expect(await linking.finish(ids.desk)).toEqual({
      word: "desk",
      linked: [],
      failed: [{ word: "vps", why: "vps has no address others reach it at." }],
    })
    linking.stop()
  })

  it("adds a machine: the own runner joins, then it is linked to every other once reached", async () => {
    const desk = fake("desk", false)
    const vps = fake("vps", true)
    const nas = fake("nas", true)
    desk.set(["vps"])
    vps.set(["desk"])
    const reached = [vps.party]
    const machines = page(["desk", "vps"])
    const linking = machineLinking({ own: desk.party, reached: () => reached, machines })
    const adding = linking.add("wss://nas.example/api/link#ndi_nas")
    // Followed once reached, a moment later.
    setTimeout(() => {
      nas.set(["desk"])
      reached.push(nas.party)
      machines.update((list) => [
        ...list,
        { id: ids.nas, word: "nas", name: "nas", state: "connected" },
      ])
    }, 20)
    expect(await adding).toEqual({ word: "nas", linked: ["vps"], failed: [] })
    expect(desk.asked).toEqual(["join ndi_nas"])
    expect(nas.asked).toEqual(["invite"])
    expect(vps.asked).toEqual(["join ndi_nas"])
    linking.stop()
  })

  it("reports own redemption before reaching the new machine and resolves a stopped wait", async () => {
    const desk = fake("desk", false)
    let redeem!: (machine: LinkedMachine) => void
    desk.machines.join = () =>
      new Promise<LinkedMachine>((resolve) => {
        redeem = resolve
      })
    const linking = machineLinking({
      own: desk.party,
      reached: () => [],
      machines: page(["desk"]),
      reachMs: 60_000,
    })
    const onLinked = vi.fn<(id: string) => void>()
    const adding = linking.add("wss://vps.example/api/link#ndi_vps", onLinked)
    expect(onLinked).not.toHaveBeenCalled()
    redeem(link("vps"))
    await vi.waitFor(() => expect(onLinked).toHaveBeenCalledExactlyOnceWith(ids.vps))
    linking.stop()
    expect(await adding).toEqual({ word: "vps", linked: [], failed: [], unreached: true })
  })
  it("suppresses a cancelled redemption callback without changing the completed link result", async () => {
    const desk = fake("desk", false)
    let redeem!: (machine: LinkedMachine) => void
    desk.machines.join = () =>
      new Promise<LinkedMachine>((resolve) => {
        redeem = resolve
      })
    const linking = machineLinking({ own: desk.party, reached: () => [], machines: page(["desk"]) })
    const onLinked = vi.fn<(id: string) => void>()
    const adding = linking.add("wss://vps.example/api/link#ndi_vps", onLinked)
    linking.stop()
    redeem(link("vps"))
    expect(await adding).toEqual({ word: "vps", linked: [], failed: [], unreached: true })
    expect(onLinked).not.toHaveBeenCalled()
  })
  it("ignores a replaced runner's late list even when the machine UUID is unchanged", async () => {
    const desk = fake("desk", false)
    desk.set(["vps"])
    const vps = fake("vps", true)
    const first = channel<LinkedMachine[]>(),
      second = channel<LinkedMachine[]>()
    const old: LinkingParty = {
      id: ids.vps,
      runner: { machines: { ...vps.machines, watch: () => first.iterator } } as unknown as Runner,
    }
    const fresh: LinkingParty = {
      id: ids.vps,
      runner: { machines: { ...vps.machines, watch: () => second.iterator } } as unknown as Runner,
    }
    const reached = [old]
    const machines = page(["desk", "vps"])
    const linking = machineLinking({ own: desk.party, reached: () => reached, machines })
    first.push([link("desk")])
    await vi.waitFor(() => expect(linking.unlinked.getSnapshot()).toEqual({}))
    reached[0] = fresh
    machines.update((list) => [...list])
    second.push([link("desk")])
    first.push([])
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(first.returned()).toBe(1)
    expect(linking.unlinked.getSnapshot()).toEqual({})
    linking.stop()
    expect(second.returned()).toBe(1)
  })

  it("says a machine added but not reached in time was linked here only", async () => {
    const desk = fake("desk", false)
    const linking = machineLinking({
      own: desk.party,
      reached: () => [],
      machines: page(["desk"]),
      reachMs: 30,
    })
    expect(await linking.add("wss://vps.example/api/link#ndi_vps")).toEqual({
      word: "vps",
      linked: [],
      failed: [],
      unreached: true,
    })
    await expect(linking.add("not a code")).rejects.toThrow("isn't an invite code")
    linking.stop()
  })

  it("renames a machine on every runner that holds a word for it, and says where it couldn't", async () => {
    const desk = fake("desk", false)
    const vps = fake("vps", true)
    const nas = fake("nas", true)
    desk.set(["vps", "nas"])
    vps.set(["desk", "nas"])
    nas.set(["desk"])
    const linking = machineLinking({
      own: desk.party,
      reached: () => [vps.party, nas.party],
      machines: page(["desk", "vps", "nas"]),
    })
    await vi.waitFor(() => expect(Object.keys(linking.unlinked.getSnapshot())).toHaveLength(2))
    await linking.rename(ids.nas, "store")
    expect(desk.asked).toEqual([`rename ${ids.nas} store`])
    expect(vps.asked).toEqual([`rename ${ids.nas} store`])
    // nas holds no word for itself.
    expect(nas.asked).toEqual([])
    vps.machines.rename = async () => {
      throw new Error("Another machine here goes by that.")
    }
    await expect(linking.rename(ids.nas, "box")).rejects.toThrow(
      "Renamed here. vps kept its old word. Another machine here goes by that.",
    )
    linking.stop()
  })

  it("finishes a link one side forgot by removing what the other still keeps, then linking", async () => {
    const desk = fake("desk", false)
    const vps = fake("vps", true)
    const nas = fake("nas", true)
    desk.set(["vps", "nas"])
    vps.set(["desk", "nas"])
    nas.set(["desk"])
    const linking = machineLinking({
      own: desk.party,
      reached: () => [vps.party, nas.party],
      machines: page(["desk", "vps", "nas"]),
    })
    await vi.waitFor(() => expect(linking.unlinked.getSnapshot()[ids.vps]).toEqual([ids.nas]))
    expect(await linking.finish(ids.vps)).toEqual({ word: "vps", linked: ["nas"], failed: [] })
    expect(vps.asked).toEqual([`remove ${ids.nas}`, "invite"])
    expect(nas.asked).toEqual(["join ndi_vps"])
    linking.stop()
  })

  it("finishes it all the same where the side that kept the link forgot it meanwhile", async () => {
    const desk = fake("desk", false)
    const vps = fake("vps", true)
    const nas = fake("nas", true)
    desk.set(["vps", "nas"])
    vps.set(["desk", "nas"])
    nas.set(["desk"])
    const linking = machineLinking({
      own: desk.party,
      reached: () => [vps.party, nas.party],
      machines: page(["desk", "vps", "nas"]),
    })
    await vi.waitFor(() => expect(linking.unlinked.getSnapshot()[ids.vps]).toEqual([ids.nas]))
    // nas removed vps and told it to forget the link; vps did, before it says so.
    vps.machines.remove = async (id: string) => {
      vps.asked.push(`remove ${id}`)
      throw new WireError("NOT_FOUND", "This runner isn't linked to that machine.")
    }
    expect(await linking.finish(ids.vps)).toEqual({ word: "vps", linked: ["nas"], failed: [] })
    expect(vps.asked).toEqual([`remove ${ids.nas}`, "invite"])
    expect(nas.asked).toEqual(["join ndi_vps"])
    linking.stop()
  })

  it("finishes it all the same where the other side, told to forget it, did so meanwhile", async () => {
    const desk = fake("desk", false)
    const vps = fake("vps", true)
    const nas = fake("nas", true)
    desk.set(["vps", "nas"])
    // vps removed nas and is telling it to forget the link: nas still lists vps, as the page
    // last heard, but has forgotten it by the time Finish asks it to remove it.
    vps.set(["desk"])
    nas.set(["desk", "vps"])
    const linking = machineLinking({
      own: desk.party,
      reached: () => [vps.party, nas.party],
      machines: page(["desk", "vps", "nas"]),
    })
    await vi.waitFor(() => expect(linking.unlinked.getSnapshot()[ids.vps]).toEqual([ids.nas]))
    nas.machines.remove = async (id: string) => {
      nas.asked.push(`remove ${id}`)
      throw new WireError("NOT_FOUND", "This runner isn't linked to that machine.")
    }
    expect(await linking.finish(ids.vps)).toEqual({ word: "vps", linked: ["nas"], failed: [] })
    expect(nas.asked).toEqual([`remove ${ids.vps}`, "join ndi_vps"])
    expect(vps.asked).toEqual(["invite"])
    linking.stop()
  })

  it("tries the other way round where a join can't reach the address", async () => {
    const desk = fake("desk", false)
    const vps = fake("vps", true)
    const nas = fake("nas", true)
    desk.set(["vps", "nas"])
    vps.set(["desk"])
    nas.set(["desk"])
    // vps can't reach the address nas gives on its own network.
    const join = vps.machines.join
    vps.machines.join = async (url, invite) => {
      if (invite === "ndi_nas") throw new Error("That runner couldn't be reached at that address.")
      return join(url, invite)
    }
    const linking = machineLinking({
      own: desk.party,
      reached: () => [vps.party, nas.party],
      machines: page(["desk", "vps", "nas"]),
    })
    await vi.waitFor(() => expect(linking.unlinked.getSnapshot()[ids.nas]).toEqual([ids.vps]))
    expect(await linking.finish(ids.nas)).toEqual({ word: "nas", linked: ["vps"], failed: [] })
    expect(nas.asked).toEqual(["invite", "join ndi_vps"])
    // Its join of nas's invite failed; then it made one, which nas joined.
    expect(vps.asked).toEqual(["invite"])
    linking.stop()
  })

  it("adds a machine linked already to the others without asking them again", async () => {
    const desk = fake("desk", false)
    const vps = fake("vps", true)
    const nas = fake("nas", true)
    desk.set(["vps"])
    vps.set(["desk", "nas"])
    const reached = [vps.party]
    const machines = page(["desk", "vps"])
    const linking = machineLinking({ own: desk.party, reached: () => reached, machines })
    const adding = linking.add("wss://nas.example/api/link#ndi_nas")
    // Linked to vps already, from their shells; its list comes once it is reached and watched.
    nas.set(["desk", "vps"])
    setTimeout(() => {
      reached.push(nas.party)
      machines.update((list) => [
        ...list,
        { id: ids.nas, word: "nas", name: "nas", state: "connected" },
      ])
    }, 20)
    expect(await adding).toEqual({ word: "nas", linked: [], failed: [] })
    expect(vps.asked).toEqual([])
    expect(nas.asked).toEqual([])
    linking.stop()
  })
})

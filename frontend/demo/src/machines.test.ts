import {
  connectDemoPairing,
  createDemoMachines,
  createDemoMachineLinks,
  demoBrowsers,
  demoVps,
} from "./machines"
import { describe, expect, it } from "./test"

describe("the demo's linked machines", () => {
  it("stops the relay after the last paired device signs out, keeping direct sessions", async () => {
    const machines = createDemoMachines()
    const { tunnel } = createDemoMachineLinks()
    connectDemoPairing(machines, tunnel)
    machines.setBrowsers(demoBrowsers)
    const devices = () => machines.browsers!.list.getSnapshot()!
    await tunnel.pairing(true)
    tunnel.pairPhone()
    await tunnel.pairing(false)
    expect(devices()).toHaveLength(demoBrowsers.length + 1)
    expect(tunnel.view.getSnapshot()).toMatchObject({ enabled: true, phones: 1 })
    await devices()
      .find((row) => row.origin)!
      .signOut()
    expect(devices().map((row) => row.id)).toEqual(demoBrowsers.map((row) => row.id))
    expect(tunnel.view.getSnapshot()).toMatchObject({ enabled: false, phones: 0 })
  })

  it("refuses to join a machine linked already, as the runner does", async () => {
    const links = createDemoMachineLinks()
    await links.join("any code")
    links.set([{ ...demoVps, state: "unreachable", waiting: 3 }])
    await expect(links.join("any code")).rejects.toThrow(/linked to vps already/)
    expect(links.list.getSnapshot()).toEqual([{ ...demoVps, state: "unreachable", waiting: 3 }])
  })

  it("folds a new word as the runner does, and refuses one taken or with nothing to keep", async () => {
    const links = createDemoMachineLinks()
    links.set([demoVps, { ...demoVps, id: "d1c6a0f2-2b3c-4d5e-8f90-a1b2c3d4e5f6", word: "box" }])
    expect((await links.rename(demoVps.id, "  My VPS! ")).word).toBe("my-vps")
    expect((await links.rename(demoVps.id, "!!!")).word).toBe("!!!")
    await expect(links.rename(demoVps.id, "Box")).rejects.toThrow(/goes by "box"/)
    await expect(links.rename(demoVps.id, "   ")).rejects.toThrow(/a letter or a digit/)
  })
})

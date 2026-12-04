import { createDemoMachineLinks, demoVps } from "./machines"
import { describe, expect, it } from "./test"

describe("the demo's linked machines", () => {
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

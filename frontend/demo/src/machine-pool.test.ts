import { createDemoMachineLinks, demoPoolRunners, demoVps, type DemoPoolScene } from "./machines"
import { describe, expect, it } from "./test"

const { laptop, server, home, vps } = demoPoolRunners
const setup = (scene: DemoPoolScene) => {
  const links = createDemoMachineLinks()
  links.setPoolScene(scene)
  return links
}

describe("interactive shared-machine demo scenes", () => {
  it("keeps the existing empty and legacy join defaults until a scene is chosen", async () => {
    const links = createDemoMachineLinks()
    expect(links.pool!.getSnapshot()?.members).toEqual([])
    expect(links.tunnel.pool).toBe(links.pool)
    expect(await links.join("any invite")).toEqual(demoVps)
    expect(links.pool!.getSnapshot()?.members).toEqual([])
    await links.remove(demoVps.id)
    expect(links.list.getSnapshot()).toEqual([])
  })

  it("combines direct links with an indirect member's first hop, and resets through legacy actions", () => {
    const links = setup("healthy")
    expect(links.list.getSnapshot().map((r) => r.id)).toEqual([server.id, vps.id])
    expect(links.pool!.getSnapshot()?.members).toContainEqual({
      runner: home,
      direct: false,
      through: server.id,
      pool: "ready",
    })
    links.set([demoVps])
    expect(links.pool!.getSnapshot()?.members).toEqual([])
  })

  it("renames a machine through its first hop and previews losing it with that hop", async () => {
    const links = setup("healthy")
    await links.rename(home.id, "office")
    const plan = await links.tunnel.forgetPlan!([server.id])
    expect(plan.away).toEqual([{ ...home, name: "office" }])
    expect(plan.keep).toEqual([laptop, vps])
  })

  for (const scene of ["join-here", "join-there"] as const)
    it(`waits for the explicit join review with phones on ${scene}`, async () => {
      const links = setup(scene)
      const joined = await links.join("any invite")
      const waiting = links.pool!.getSnapshot()!.confirmations.find((r) => r.peer === joined.id)!
      expect(waiting.phones).toBe(2)
      const plan = await links.linkPlan!(joined.id)
      expect(plan.request.tx).toBe(waiting.tx)
      expect(plan.phones).toBe(2)
      expect(plan.request.joining).toEqual(vps)
      expect(plan.request.roster).toEqual([laptop, server, home])
      await expect(links.confirmLink!(plan.request.tx, "changed")).rejects.toThrow(/plan changed/)
      expect(links.pool!.getSnapshot()!.confirmations).toHaveLength(1)
      await links.confirmLink!(plan.request.tx, plan.request.digest)
      expect(links.pool!.getSnapshot()!.confirmations).toEqual([])
      expect(links.pool!.getSnapshot()!.members.every((r) => r.pool === "ready")).toBe(true)
      if (scene === "join-here") {
        expect(links.tunnel.view.getSnapshot()).toMatchObject({ phones: 0 })
        expect(
          links.pool!.getSnapshot()!.members.find((r) => r.runner.id === home.id),
        ).toMatchObject({ direct: false, through: laptop.id })
      }
    })

  it("keeps the pending row until its bound confirmation succeeds, and rejects stale reviews", async () => {
    const links = setup("pending")
    const plan = await links.linkPlan!(vps.id)
    expect(links.pool!.getSnapshot()!.confirmations[0]!.tx).toBe(plan.request.tx)
    await links.confirmLink!(plan.request.tx, plan.request.digest)
    expect(links.list.getSnapshot().find((r) => r.id === vps.id)?.pool).toBe("ready")
    links.setPoolScene("pending")
    const stale = await links.linkPlan!(vps.id)
    links.setPoolScene("healthy")
    await expect(links.confirmLink!(stale.request.tx, stale.request.digest)).rejects.toThrow(
      /plan changed/,
    )
  })

  it("offers a simple review for an indirect member and a split review naming both sides", async () => {
    const links = setup("remove")
    const simple = await links.removePlan!(home.id)
    expect(simple.cut).toEqual([])
    await links.removePool!(home.id, simple.tx)
    expect(links.pool!.getSnapshot()!.members.map((r) => r.runner.id)).toEqual([server.id, vps.id])
    links.setPoolScene("split")
    const split = await links.removePlan!(server.id)
    expect(split).toMatchObject({ cut: [home], keep: [laptop, vps], phones: 3 })
    await expect(links.removePool!(vps.id, split.tx)).rejects.toThrow(/plan changed/)
    await links.removePool!(server.id, split.tx)
    expect(links.pool!.getSnapshot()!.members.map((r) => r.runner.id)).toEqual([vps.id])
    expect(links.list.getSnapshot().map((r) => r.id)).toEqual([vps.id])
    expect(links.tunnel.view.getSnapshot()).toMatchObject({ phones: 0 })
  })

  it("updates Leave out previews and separates the away machine before Forget commits", async () => {
    const links = setup("forget")
    expect(links.pool!.getSnapshot()?.members.find((m) => m.runner.id === home.id)?.away).toBe(true)
    const first = await links.tunnel.forgetPlan!([])
    expect(first).toMatchObject({ keep: [laptop, server, vps], away: [home], excluded: [] })
    const changed = await links.tunnel.forgetPlan!([vps.id])
    expect(changed).toMatchObject({ keep: [laptop, server], away: [home], excluded: [vps] })
    expect(await links.tunnel.forgetPool!(changed.tx)).toEqual({ phones: 3 })
    expect(links.pool!.getSnapshot()!.members.map((r) => r.runner.id)).toEqual([server.id])
    await expect(links.tunnel.forgetPool!(first.tx)).rejects.toThrow(/plan changed/)
  })

  it("reaches every sharing exception, including an indirect update and a blocking runner", () => {
    const links = setup("exceptions")
    const members = links.pool!.getSnapshot()!.members
    expect(new Set(members.map((r) => r.pool))).toEqual(
      new Set([
        "ready",
        "pending",
        "outdated",
        "insecure-link",
        "slot-full",
        "merge-required",
        "update-relay",
        "conflict",
      ]),
    )
    const refused = links.list
      .getSnapshot()
      .filter((link) => !members.some((m) => m.runner.id === link.id))
    expect(refused.map((link) => link.pool)).toEqual([
      "link-again",
      "member-limit",
      "admission-full",
      "sharing-settings",
      "machines-off",
    ])
    expect(members.find((r) => r.runner.id === vps.id)?.blocking).toEqual(home)
    expect(members.find((r) => r.runner.id === home.id)).toMatchObject({
      direct: false,
      pool: "outdated",
    })
  })
})

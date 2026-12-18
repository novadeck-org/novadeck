import { ORPCError } from "@orpc/server"
import { describe, expect, it } from "vitest"

import { api, fakeRunner } from "./runner.test-support.js"

const tx = "A".repeat(22)
const digest = "A".repeat(43)
const slot = "a".repeat(26)
const own = { id: "00000000-0000-4000-8000-000000000001", name: "laptop" }
const peer = { id: "00000000-0000-4000-8000-000000000002", name: "server" }
const admission = { tx, digest, slot, sponsor: own, joining: peer, roster: [own, peer] }

describe("automatic relay pairing", () => {
  it("holds and releases pairing through the owner-only procedure", async () => {
    const active: boolean[] = []
    const { runner } = await fakeRunner({
      tunnel: {
        pairing: api.tunnel.pairing.handler(({ input }) => {
          active.push(input.active)
        }),
      },
    })
    expect(runner.supports("tunnel.pairing")).toBe(true)
    await runner.tunnel.pairing!(true)
    await runner.tunnel.pairing!(false)
    expect(active).toEqual([true, false])
  })
  it("does not offer automatic pairing to a revision 59 runner", async () => {
    const { runner } = await fakeRunner({}, { revision: 59 })
    expect(runner.supports("tunnel.pairing")).toBe(false)
    await expect(runner.tunnel.pairing!(true)).rejects.toMatchObject({ code: "UNSUPPORTED" })
  })
})

describe("revision 52 pool calls", () => {
  it("sends explicit previews and confirmations as separate calls with the exact identities", async () => {
    const calls: { path: string; input: unknown }[] = []
    const record = (path: string, input: unknown) => calls.push({ path, input })
    const removePlan = { tx, cut: [], away: [peer] }
    const joinPlan = { tx, slot, roster: [own], phones: 0 }
    const forgetPlan = { tx, keep: [own], away: [], excluded: [peer] }
    const { runner } = await fakeRunner({
      machines: {
        removePlan: api.machines.removePlan.handler(({ input }) => {
          record("removePlan", input)
          return removePlan
        }),
        removePool: api.machines.removePool.handler(({ input }) => {
          record("removePool", input)
        }),
        joinPlan: api.machines.joinPlan.handler(({ input }) => {
          record("joinPlan", input)
          return joinPlan
        }),
        joinPool: api.machines.joinPool.handler(({ input }) => {
          record("joinPool", input)
        }),
        admissions: api.machines.admissions.handler(() => {
          record("admissions", undefined)
          return [admission]
        }),
        approve: api.machines.approve.handler(({ input }) => {
          record("approve", input)
        }),
      },
      tunnel: {
        forgetPlan: api.tunnel.forgetPlan.handler(({ input }) => {
          record("forgetPlan", input)
          return forgetPlan
        }),
        forgetPool: api.tunnel.forgetPool.handler(({ input }) => {
          record("forgetPool", input)
          return { phones: 2 }
        }),
      },
    })
    expect(await runner.machines.removePlan(peer.id)).toEqual(removePlan)
    expect(await runner.machines.joinPlan(peer.id)).toEqual(joinPlan)
    expect(await runner.tunnel.forgetPlan([peer.id])).toEqual(forgetPlan)
    expect(await runner.machines.admissions()).toEqual([admission])
    expect(calls.map((call) => call.path)).toEqual([
      "removePlan",
      "joinPlan",
      "forgetPlan",
      "admissions",
    ])
    await runner.machines.removePool(peer.id, tx)
    await runner.machines.joinPool(tx)
    expect(await runner.tunnel.forgetPool(tx)).toEqual({ phones: 2 })
    await runner.machines.approve(tx, digest, false)
    expect(calls).toEqual([
      { path: "removePlan", input: { id: peer.id } },
      { path: "joinPlan", input: { id: peer.id } },
      { path: "forgetPlan", input: { exclude: [peer.id] } },
      { path: "admissions", input: undefined },
      { path: "removePool", input: { id: peer.id, tx } },
      { path: "joinPool", input: { tx } },
      { path: "forgetPool", input: { tx } },
      { path: "approve", input: { tx, digest, allow: false } },
    ])
  })

  it("refuses every new call on revision 51 without falling back to legacy mutation", async () => {
    let legacy = 0
    const { runner } = await fakeRunner(
      {
        machines: {
          remove: api.machines.remove.handler(() => {
            legacy++
          }),
        },
        tunnel: {
          forget: api.tunnel.forget.handler(() => {
            legacy++
            return { phones: 0 }
          }),
        },
      },
      { revision: 51 },
    )
    const calls = [
      ["machines.removePlan", () => runner.machines.removePlan(peer.id)],
      ["machines.removePool", () => runner.machines.removePool(peer.id, tx)],
      ["machines.linkPlan", () => runner.machines.linkPlan(peer.id)],
      ["machines.confirmLink", () => runner.machines.confirmLink(tx, digest)],
      ["machines.joinPlan", () => runner.machines.joinPlan(peer.id)],
      ["machines.joinPool", () => runner.machines.joinPool(tx)],
      ["machines.admissions", () => runner.machines.admissions()],
      ["machines.approve", () => runner.machines.approve(tx, digest, true)],
      ["tunnel.forgetPlan", () => runner.tunnel.forgetPlan([])],
      ["tunnel.forgetPool", () => runner.tunnel.forgetPool(tx)],
    ] as const
    await Promise.all(
      calls.map(([path, invoke]) => {
        expect(runner.supports(path)).toBe(false)
        return expect(invoke()).rejects.toMatchObject({ code: "UNSUPPORTED" })
      }),
    )
    expect(legacy).toBe(0)
    await runner.machines.remove(peer.id)
    await runner.tunnel.forget()
    expect(legacy).toBe(2)
  })

  it("preserves session authority and stale-plan refusals without automatic retries", async () => {
    const calls: string[] = []
    const { runner } = await fakeRunner({
      machines: {
        approve: api.machines.approve.handler(() => {
          calls.push("approve")
          throw new ORPCError("FORBIDDEN", { message: "Direct sign-in required" })
        }),
        joinPool: api.machines.joinPool.handler(() => {
          calls.push("joinPool")
          throw new ORPCError("CONFLICT", { message: "Preview changed" })
        }),
      },
    })
    await expect(runner.machines.approve(tx, digest, true)).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
    await expect(runner.machines.joinPool(tx)).rejects.toMatchObject({ code: "CONFLICT" })
    expect(calls).toEqual(["approve", "joinPool"])
  })
})

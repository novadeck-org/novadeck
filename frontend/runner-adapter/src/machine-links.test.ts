import type {
  Machine,
  MachineInvite,
  PoolView,
  TunnelSettings,
  TunnelStatus,
} from "@novadeck/protocol"
import type { Runner } from "@novadeck/runner-client"
import { vi } from "vitest"

import { createRunnerMachineLinks, runnerTunnel, tunnelPollMs, tunnelViewOf } from "./machine-links"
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

const tx = "A".repeat(22)
const digest = "A".repeat(43)
const roster = [invite.runner, { id: vps.id, name: vps.name }]

const calls = () => {
  const watched = channel<Machine[]>()
  const poolWatched = channel<PoolView>()
  type Calls = Runner["machines"]
  const machines = {
    pool: vi.fn<Calls["pool"]>(),
    watchPool: vi.fn<Calls["watchPool"]>(() => poolWatched.iterator),
    list: vi.fn<Calls["list"]>(async () => [vps]),
    watch: vi.fn<Calls["watch"]>(() => watched.iterator),
    invite: vi.fn<Calls["invite"]>(async () => invite),
    join: vi.fn<Calls["join"]>(async () => vps),
    remove: vi.fn<Calls["remove"]>(async () => {}),
    removePlan: vi.fn<Calls["removePlan"]>(async () => ({ tx, cut: [], away: [] })),
    removePool: vi.fn<Calls["removePool"]>(async () => {}),
    linkPlan: vi.fn<Calls["linkPlan"]>(),
    confirmLink: vi.fn<Calls["confirmLink"]>(),
    joinPlan: vi.fn<Calls["joinPlan"]>(async () => ({
      tx,
      slot: "a".repeat(26),
      roster,
      phones: 0,
    })),
    joinPool: vi.fn<Calls["joinPool"]>(async () => {}),
    admissions: vi.fn<Calls["admissions"]>(async () => [
      { tx, digest, sponsor: invite.runner, joining: roster[1]!, slot: "a".repeat(26), roster },
    ]),
    approve: vi.fn<Calls["approve"]>(async () => {}),
    rename: vi.fn<Calls["rename"]>(async () => ({ ...vps, word: "box" })),
    credential: vi.fn<Calls["credential"]>(async () => ({
      credential: null,
      refused: "unreachable",
    })),
  } satisfies Calls
  return { machines, watched, poolWatched }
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

  it("joins with a pasted invite, ignoring surrounding whitespace", async () => {
    const { machines } = calls()
    const { links } = createRunnerMachineLinks(machines)
    expect(await links.join(" wss://laptop.example/api/link#ndi_abc_def ")).toEqual(vps)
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

const poolSnapshot: PoolView = {
  self: invite.runner,
  slot: "a".repeat(26),
  version: tx,
  members: [
    { runner: invite.runner, direct: false, pool: "ready" },
    { runner: { id: vps.id, name: vps.name }, direct: true, pool: "ready" },
  ],
  requests: [],
  admissions: [],
  change: null,
  lastChange: null,
  recent: [],
}

describe("the authoritative machine pool", () => {
  it("shares the complete watched roster with the tunnel and drops obsolete confirmations", async () => {
    const { machines, poolWatched, watched } = calls()
    const { tunnel } = tunnelCalls()
    const adapter = createRunnerMachineLinks(
      machines,
      undefined,
      undefined,
      { calls: tunnel, watches: true },
      () => true,
    )
    expect(adapter.links.pool).toBe(adapter.links.tunnel!.pool)
    expect(adapter.links.pool!.getSnapshot()).toBeNull()
    adapter.follow()
    adapter.follow()
    expect(machines.watchPool).not.toHaveBeenCalled()
    const leavePage = adapter.links.pool!.follow!()
    const closeReview = adapter.links.tunnel!.pool!.follow!()
    expect(machines.watchPool).toHaveBeenCalledOnce()
    expect(machines.pool).not.toHaveBeenCalled()
    const indirect = { id: "ffffffff-ffff-4fff-8fff-ffffffffffff", name: "遠い橋🌿" }
    poolWatched.push({
      ...poolSnapshot,
      members: [
        ...poolSnapshot.members,
        {
          runner: indirect,
          direct: false,
          through: vps.id,
          away: true,
          pool: "outdated",
          blocking: indirect,
        },
      ],
      confirmations: [{ peer: vps.id, joining: invite.runner.id, tx, phones: 2 }],
    })
    await vi.waitFor(() =>
      expect(adapter.links.pool!.getSnapshot()).toMatchObject({
        members: [
          ...poolSnapshot.members,
          {
            runner: indirect,
            direct: false,
            through: vps.id,
            away: true,
            pool: "outdated",
            blocking: indirect,
          },
        ],
        confirmations: [{ peer: vps.id, joining: invite.runner.id, tx, phones: 2 }],
      }),
    )
    poolWatched.push(poolSnapshot)
    await vi.waitFor(() => expect(adapter.links.pool!.getSnapshot()?.confirmations).toEqual([]))
    leavePage()
    leavePage()
    expect(poolWatched.returned()).toBe(0)
    expect(adapter.links.pool!.getSnapshot()?.self).toEqual(invite.runner)
    closeReview()
    expect(poolWatched.returned()).toBe(1)
    expect(watched.returned()).toBe(0)
    adapter.stop()
    expect(adapter.links.pool!.getSnapshot()).toBeNull()
  })
  it("ignores an old stream's late item after the replacement stream has already populated the view", async () => {
    const { machines, poolWatched } = calls()
    const next = channel<PoolView>()
    const oldReads = vi.spyOn(poolWatched.iterator, "next")
    machines.watchPool.mockReturnValueOnce(poolWatched.iterator).mockReturnValueOnce(next.iterator)
    const adapter = createRunnerMachineLinks(machines, undefined, undefined, undefined, () => true)
    const leave = adapter.links.pool!.follow!()
    expect(machines.watchPool).not.toHaveBeenCalled()
    adapter.follow()
    poolWatched.push(poolSnapshot)
    await vi.waitFor(() => expect(adapter.links.pool!.getSnapshot()?.self).toEqual(invite.runner))
    adapter.stop()
    adapter.follow()
    next.push(poolSnapshot)
    await vi.waitFor(() => expect(adapter.links.pool!.getSnapshot()?.confirmations).toEqual([]))
    const fresh = adapter.links.pool!.getSnapshot()
    poolWatched.push({
      ...poolSnapshot,
      confirmations: [{ peer: vps.id, joining: invite.runner.id, tx, phones: 3 }],
    })
    // The third next starts only after consume has handled the old stream's late item.
    await vi.waitFor(() => expect(oldReads).toHaveBeenCalledTimes(3))
    expect(adapter.links.pool!.getSnapshot()).toBe(fresh)
    next.fail(Object.assign(new Error("Direct sign-in ended"), { code: "FORBIDDEN" }))
    await vi.waitFor(() => expect(adapter.links.pool!.getSnapshot()).toBeNull())
    adapter.stop()
    leave()
  })
  it("re-follows ended and refused watches with capped backoff and cancels a waiting retry", async () => {
    vi.useFakeTimers()
    const { machines } = calls()
    const opened: ReturnType<typeof channel<PoolView>>[] = []
    machines.watchPool.mockImplementation(() => {
      const source = channel<PoolView>()
      opened.push(source)
      return source.iterator
    })
    const adapter = createRunnerMachineLinks(machines, undefined, undefined, undefined, () => true)
    try {
      adapter.follow()
      const leave = adapter.links.pool!.follow!()
      /* eslint-disable no-await-in-loop -- Advance each refusal and its backoff before the next retry. */
      for (const delay of [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]) {
        const source = opened.at(-1)!
        if (opened.length % 2)
          source.fail(Object.assign(new Error("Session ended"), { code: "UNAUTHORIZED" }))
        else source.end()
        await vi.advanceTimersByTimeAsync(0)
        expect(adapter.links.pool!.getSnapshot()).toBeNull()
        const count = machines.watchPool.mock.calls.length
        adapter.follow()
        await vi.advanceTimersByTimeAsync(delay - 1)
        expect(machines.watchPool).toHaveBeenCalledTimes(count)
        await vi.advanceTimersByTimeAsync(1)
        expect(machines.watchPool).toHaveBeenCalledTimes(count + 1)
      }
      /* eslint-enable no-await-in-loop */
      opened.at(-1)!.push(poolSnapshot)
      await vi.advanceTimersByTimeAsync(0)
      expect(adapter.links.pool!.getSnapshot()?.self).toEqual(invite.runner)
      opened.at(-1)!.fail(Object.assign(new Error("Temporary refusal"), { code: "FORBIDDEN" }))
      await vi.advanceTimersByTimeAsync(0)
      expect(adapter.links.pool!.getSnapshot()).toBeNull()
      const recovered = machines.watchPool.mock.calls.length
      await vi.advanceTimersByTimeAsync(999)
      expect(machines.watchPool).toHaveBeenCalledTimes(recovered)
      await vi.advanceTimersByTimeAsync(1)
      expect(machines.watchPool).toHaveBeenCalledTimes(recovered + 1)
      opened.at(-1)!.end()
      await vi.advanceTimersByTimeAsync(0)
      leave()
      const stopped = machines.watchPool.mock.calls.length
      await vi.advanceTimersByTimeAsync(60_000)
      expect(machines.watchPool).toHaveBeenCalledTimes(stopped)
      expect(adapter.links.pool!.getSnapshot()).toBeNull()
      const close = adapter.links.pool!.follow!()
      expect(machines.watchPool).toHaveBeenCalledTimes(stopped + 1)
      close()
      expect(opened.at(-1)!.returned()).toBe(1)
    } finally {
      adapter.stop()
      vi.useRealTimers()
    }
  })
  it("recovers from a synchronous watch refusal without failing the ordinary machine list", async () => {
    vi.useFakeTimers()
    const { machines, poolWatched } = calls()
    machines.watchPool.mockImplementationOnce(() => {
      throw new Error("Unavailable session")
    })
    const adapter = createRunnerMachineLinks(machines, undefined, undefined, undefined, () => true)
    try {
      adapter.follow()
      const leave = adapter.links.pool!.follow!()
      expect(machines.watch).toHaveBeenCalledOnce()
      expect(adapter.links.pool!.getSnapshot()).toBeNull()
      await vi.advanceTimersByTimeAsync(1_000)
      poolWatched.push(poolSnapshot)
      await vi.advanceTimersByTimeAsync(0)
      expect(adapter.links.pool!.getSnapshot()?.self).toEqual(invite.runner)
      leave()
    } finally {
      adapter.stop()
      vi.useRealTimers()
    }
  })
  it("does not start unsupported watches or expose partial revision 54 actions", () => {
    const { machines } = calls()
    const old = createRunnerMachineLinks(machines, undefined, undefined, undefined, () => false)
    old.follow()
    expect(old.links.pool).toBeUndefined()
    expect(old.links.linkPlan).toBeUndefined()
    expect(old.links.confirmLink).toBeUndefined()
    expect(machines.watchPool).not.toHaveBeenCalled()
    old.stop()
    const partial = createRunnerMachineLinks(
      machines,
      undefined,
      undefined,
      undefined,
      (path) => path === "machines.linkPlan",
    ).links
    expect(partial.linkPlan).toBeUndefined()
    expect(partial.confirmLink).toBeUndefined()
  })
  it("tracks the exact link plan and waits for explicit digest-bound confirmation", async () => {
    const { machines } = calls()
    const plan = {
      request: { tx, digest, issuer: invite.runner.id, joining: invite.runner, roster },
      phones: 2,
    }
    machines.linkPlan.mockResolvedValue({
      ...plan,
      request: {
        ...plan.request,
        sponsor: vps.id,
        edge: tx,
        redeemer: vps.id,
        member: tx,
        slot: "a".repeat(26),
        version: tx,
      },
    })
    const tracked: Promise<unknown>[] = []
    const links = createRunnerMachineLinks(
      machines,
      (work) => {
        tracked.push(work)
        return work
      },
      undefined,
      undefined,
      () => true,
    ).links
    expect(await links.linkPlan!(vps.id)).toEqual(plan)
    expect(machines.confirmLink).not.toHaveBeenCalled()
    await links.confirmLink!(tx, digest)
    expect(machines.confirmLink).toHaveBeenCalledWith(tx, digest)
    expect(tracked).toHaveLength(2)
    const refused = Object.assign(new Error("Plan changed"), { code: "CONFLICT" })
    machines.confirmLink.mockRejectedValueOnce(refused)
    await expect(links.confirmLink!(tx, digest)).rejects.toBe(refused)
    machines.removePlan.mockResolvedValue({ tx, cut: [], away: [], keep: roster, phones: 2 })
    expect(await links.removePlan!(vps.id)).toEqual({
      tx,
      cut: [],
      away: [],
      keep: roster,
      phones: 2,
    })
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

const settings: TunnelSettings = { relay: null, enabled: true, secret: false }
const status: TunnelStatus = {
  enabled: true,
  slot: "a".repeat(26),
  origin: `https://${"a".repeat(26)}.novadeck.link`,
  relay: "https://novadeck.link",
  mode: "open",
  connected: false,
  relayState: "unknown",
  binding: null,
  problem: "Novadeck can't reach the relay.",
  reason: "unreachable",
  phones: 2,
  library: "present",
}

const tunnelCalls = () => {
  const watched = channel<TunnelStatus>()
  type Calls = Runner["tunnel"]
  // What the runner keeps: a set changes what a later get reads, as on a runner.
  let kept = settings
  const tunnel = {
    get: vi.fn<Calls["get"]>(async () => kept),
    set: vi.fn<Calls["set"]>(async (change) => {
      kept = {
        relay: change.relay === undefined ? kept.relay : change.relay,
        enabled: change.enabled ?? kept.enabled,
        secret: kept.secret,
      }
      return kept
    }),
    invite: vi.fn<Calls["invite"]>(async () => ({ url: "https://x/#t1.k.c", expiresAt: 1 })),
    forget: vi.fn<Calls["forget"]>(async () => ({ phones: 2 })),
    forgetPlan: vi.fn<Calls["forgetPlan"]>(async () => ({
      tx,
      keep: roster,
      away: [],
      excluded: [],
    })),
    forgetPool: vi.fn<Calls["forgetPool"]>(async () => ({ phones: 2 })),
    status: vi.fn<Calls["status"]>(async () => status),
    watch: vi.fn<Calls["watch"]>(() => watched.iterator),
  } satisfies Calls
  return { tunnel, watched }
}

const tunnelMachines = () => calls().machines

describe("pool plans and confirmations", () => {
  it("keeps new actions absent for older runners or incomplete procedure pairs", () => {
    const { machines } = calls()
    const { tunnel } = tunnelCalls()
    const options = { calls: tunnel, watches: true }
    const old = createRunnerMachineLinks(machines, undefined, undefined, options, () => false).links
    expect(old.removePlan).toBeUndefined()
    expect(old.removePool).toBeUndefined()
    expect(old.joinPlan).toBeUndefined()
    expect(old.joinPool).toBeUndefined()
    expect(old.admissions).toBeUndefined()
    expect(old.approve).toBeUndefined()
    expect(old.tunnel!.forgetPlan).toBeUndefined()
    expect(old.tunnel!.forgetPool).toBeUndefined()
    const partial = createRunnerMachineLinks(machines, undefined, undefined, options, (path) =>
      path.endsWith("Plan"),
    ).links
    expect(partial.removePlan).toBeUndefined()
    expect(partial.joinPlan).toBeUndefined()
    expect(partial.tunnel!.forgetPlan).toBeUndefined()
  })

  it("forwards each frozen plan and waits for a separate explicit confirmation", async () => {
    const { machines } = calls()
    const { tunnel } = tunnelCalls()
    const tracked: Promise<unknown>[] = []
    const track = <T>(work: Promise<T>) => {
      tracked.push(work)
      return work
    }
    const links = createRunnerMachineLinks(
      machines,
      track,
      undefined,
      { calls: tunnel, watches: true },
      () => true,
    ).links
    expect(await links.removePlan!(vps.id)).toEqual({ tx, cut: [], away: [] })
    expect(await links.joinPlan!(vps.id)).toMatchObject({ tx, roster })
    expect(await links.tunnel!.forgetPlan!([vps.id])).toMatchObject({ tx, keep: roster })
    expect(machines.removePool).not.toHaveBeenCalled()
    expect(machines.joinPool).not.toHaveBeenCalled()
    expect(tunnel.forgetPool).not.toHaveBeenCalled()
    await links.removePool!(vps.id, tx)
    await links.joinPool!(tx)
    await links.tunnel!.forgetPool!(tx)
    expect(machines.removePool).toHaveBeenCalledWith(vps.id, tx)
    expect(machines.joinPool).toHaveBeenCalledWith(tx)
    expect(tunnel.forgetPlan).toHaveBeenCalledWith([vps.id])
    expect(tunnel.forgetPool).toHaveBeenCalledWith(tx)
    expect(machines.remove).not.toHaveBeenCalled()
    expect(tunnel.forget).not.toHaveBeenCalled()
    expect(tracked).toHaveLength(6)
  })

  it("reads destination admissions without approving and preserves denial and authority failures", async () => {
    const { machines } = calls()
    const links = createRunnerMachineLinks(
      machines,
      undefined,
      undefined,
      undefined,
      () => true,
    ).links
    const [request] = await links.admissions!()
    expect(request).toMatchObject({ tx, digest, roster })
    expect(machines.approve).not.toHaveBeenCalled()
    await links.approve!(tx, digest, false)
    expect(machines.approve).toHaveBeenCalledWith(tx, digest, false)
    const refused = Object.assign(new Error("Direct sign-in required"), { code: "FORBIDDEN" })
    machines.approve.mockRejectedValueOnce(refused)
    await expect(links.approve!(tx, digest, true)).rejects.toBe(refused)
    expect(machines.approve).toHaveBeenCalledTimes(2)
    expect(machines.joinPool).not.toHaveBeenCalled()
  })

  it("carries pool capability, blockers and pending recovery into the view", async () => {
    const { machines, watched } = calls()
    const links = createRunnerMachineLinks(machines)
    links.follow()
    watched.push([{ ...vps, pool: "outdated", blocking: invite.runner }])
    await vi.waitFor(() =>
      expect(links.links.list.getSnapshot()).toEqual([
        { ...vps, pool: "outdated", blocking: invite.runner },
      ]),
    )
    const problems = ["link-again", "sharing-settings", "member-limit", "admission-full"] as const
    watched.push(
      problems.map((poolProblem) => ({ ...vps, id: poolProblem, pool: "conflict", poolProblem })),
    )
    await vi.waitFor(() =>
      expect(links.links.list.getSnapshot()).toEqual(
        problems.map((pool) => ({ ...vps, id: pool, pool })),
      ),
    )
    watched.push([{ ...vps, pool: "pending", machinesOff: true }])
    await vi.waitFor(() =>
      expect(links.links.list.getSnapshot()).toEqual([{ ...vps, pool: "machines-off" }]),
    )
    const removal = { tx, pending: roster, cut: [] }
    expect(
      tunnelViewOf(settings, { ...status, reason: "secret", recovery: "change-secret", removal }),
    ).toMatchObject({ reason: "secret", recovery: "change-secret", removal })
    expect(tunnelViewOf(settings, { ...status, recovery: "newer" })).toMatchObject({
      recovery: "unknown",
    })
    links.stop()
  })
})

describe("the runner's tunnel", () => {
  it("releases a pairing only after its start finishes", async () => {
    const { tunnel } = tunnelCalls()
    let release!: () => void
    const started = new Promise<void>((resolve) => {
      release = resolve
    })
    const pairing = vi.fn<(active: boolean) => Promise<void>>(async (active: boolean) => {
      if (active) await started
    })
    const view = runnerTunnel(
      { ...tunnel, pairing },
      (work) => work,
      true,
      undefined,
      (path) => path === "tunnel.pairing",
    )
    const first = view.pairing(true)
    const close = view.pairing(false)
    await vi.waitFor(() => expect(pairing.mock.calls).toEqual([[true]]))
    release()
    await Promise.all([first, close])
    expect(pairing.mock.calls).toEqual([[true], [false]])
    expect(view.view.getSnapshot()).toMatchObject({ enabled: true })
  })

  it("never changes an older runner's manual switch on behalf of a dialog", async () => {
    const { tunnel } = tunnelCalls()
    const view = runnerTunnel(tunnel, (work) => work, true)
    await view.pairing(true)
    await view.pairing(false)
    tunnel.status.mockResolvedValueOnce({ ...status, enabled: false })
    await expect(view.pairing(true)).rejects.toThrow("Update Novadeck")
    await view.pairing(false)
    expect(tunnel.set).not.toHaveBeenCalled()
  })

  it("joins what the person set with how it stands, and says what a runner at 46 can't", () => {
    expect(tunnelViewOf(settings, status)).toEqual({
      enabled: true,
      relay: null,
      relayAddress: "https://novadeck.link",
      secret: false,
      connected: false,
      relayState: "unknown",
      mode: "open",
      binding: null,
      library: "present",
      reason: "unreachable",
      problem: "Novadeck can't reach the relay.",
      phones: 2,
      origin: status.origin,
    })
    const { library: _, reason: __, ...older } = status
    expect(tunnelViewOf(settings, older)).toMatchObject({ library: "unknown" })
    expect(tunnelViewOf(settings, older).reason).toBeUndefined()
    // A kind a later runner adds reads as a refusal.
    expect(tunnelViewOf(settings, { ...status, reason: "later" as never }).reason).toBe("refused")
  })

  it("distinguishes a full address from new addresses being closed, retaining unknown limits", () => {
    expect(tunnelViewOf(settings, { ...status, reason: "full" }).reason).toBe("full")
    expect(
      tunnelViewOf(settings, { ...status, reason: "full", capacity: "slot-full" }).reason,
    ).toBe("slot-full")
    expect(tunnelViewOf(settings, { ...status, reason: "full", capacity: "newer" }).reason).toBe(
      "full",
    )
    expect(tunnelViewOf(settings, { ...status, reason: undefined, capacity: "newer" }).reason).toBe(
      "refused",
    )
  })

  it("keeps v1 and treats a later relay protocol as unknown", () => {
    expect(tunnelViewOf(settings, { ...status, relayVersion: "v1" }).relayProtocol).toBe("v1")
    expect(tunnelViewOf(settings, { ...status, relayVersion: "newer" }).relayProtocol).toBe(
      "unknown",
    )
    expect(tunnelViewOf(settings, status).relayProtocol).toBeUndefined()
  })

  it("follows the status while anyone follows it, and stops with the last", async () => {
    const { tunnel, watched } = tunnelCalls()
    const links = createRunnerMachineLinks(tunnelMachines(), undefined, undefined, {
      calls: tunnel,
      watches: true,
    })
    const view = links.links.tunnel!.view
    expect(view.getSnapshot()).toBeNull()
    const one = links.links.tunnel!.follow()
    const two = links.links.tunnel!.follow()
    expect(tunnel.watch).toHaveBeenCalledTimes(1)
    watched.push(status)
    await vi.waitFor(() => expect(view.getSnapshot()).toMatchObject({ phones: 2, relay: null }))
    watched.push({ ...status, connected: true, relayState: "ok", reason: undefined })
    await vi.waitFor(() => expect(view.getSnapshot()).toMatchObject({ connected: true }))
    one()
    one()
    expect(watched.returned()).toBe(0)
    two()
    expect(watched.returned()).toBe(1)
  })

  it("reads what the person set again with each status, as elsewhere may change it", async () => {
    const { tunnel, watched } = tunnelCalls()
    const tunnelView = runnerTunnel(tunnel, (work) => work, true)
    const stop = tunnelView.follow()
    watched.push(status)
    await vi.waitFor(() => expect(tunnelView.view.getSnapshot()).not.toBeNull())
    // The relay changed in another window.
    tunnel.get.mockResolvedValueOnce({ ...settings, relay: "https://relay.example" })
    watched.push({ ...status, relay: "https://relay.example" })
    await vi.waitFor(() =>
      expect(tunnelView.view.getSnapshot()).toMatchObject({ relay: "https://relay.example" }),
    )
    // The server's CLI set a secret, on the same relay.
    tunnel.get.mockResolvedValueOnce({ ...settings, relay: "https://relay.example", secret: true })
    watched.push({ ...status, relay: "https://relay.example", connected: true })
    await vi.waitFor(() => expect(tunnelView.view.getSnapshot()).toMatchObject({ secret: true }))
    stop()
  })

  it("comes through a failed read: the next status reads what the person set again", async () => {
    const { tunnel, watched } = tunnelCalls()
    tunnel.get.mockRejectedValueOnce(
      Object.assign(new Error("Not connected."), { code: "DISCONNECTED" }),
    )
    const tunnelView = runnerTunnel(tunnel, (work) => work, true)
    const stop = tunnelView.follow()
    watched.push(status)
    await vi.waitFor(() => expect(tunnelView.view.getSnapshot()).toMatchObject({ phones: 2 }))
    stop()
  })

  it("shows none to a connection that isn't the owner's, and stops asking", async () => {
    const { tunnel, watched } = tunnelCalls()
    tunnel.get.mockRejectedValue(
      Object.assign(new Error("Only the owner can do that."), { code: "FORBIDDEN" }),
    )
    const tunnelView = runnerTunnel(tunnel, (work) => work, true)
    const stop = tunnelView.follow()
    await vi.waitFor(() => expect(tunnelView.view.getSnapshot()).toBe("none"))
    expect(watched.returned()).toBe(1)
    stop()
    expect(watched.returned()).toBe(1)
  })

  it("shows the switch as set at once, while the status catches up", async () => {
    const { tunnel, watched } = tunnelCalls()
    tunnel.get.mockResolvedValue({ ...settings, enabled: false })
    const tunnelView = runnerTunnel(tunnel, (work) => work, true)
    const stop = tunnelView.follow()
    watched.push({ ...status, enabled: false })
    await vi.waitFor(() => expect(tunnelView.view.getSnapshot()).toMatchObject({ enabled: false }))
    await tunnelView.set({ enabled: true })
    expect(tunnelView.view.getSnapshot()).toMatchObject({ enabled: true })
    stop()
  })

  it("never lets an older read of what the person set replace a newer one", async () => {
    const { tunnel, watched } = tunnelCalls()
    let release: ((read: TunnelSettings) => void) | undefined
    tunnel.get.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)))
    const tunnelView = runnerTunnel(tunnel, (work) => work, true)
    const stop = tunnelView.follow()
    watched.push(status)
    await tunnelView.set({ relay: "https://relay.example" })
    expect(tunnelView.view.getSnapshot()).toMatchObject({ relay: "https://relay.example" })
    // The first read, held until now, answers as things stood before the change.
    release!(settings)
    await Promise.resolve()
    expect(tunnelView.view.getSnapshot()).toMatchObject({ relay: "https://relay.example" })
    stop()
  })

  it("reads a runner at 46 every 2 s while followed", async () => {
    const { tunnel } = tunnelCalls()
    let tick: (() => void) | undefined
    const cleared = vi.fn<() => void>()
    const tunnelView = runnerTunnel(
      tunnel,
      (work) => work,
      false,
      (then, ms) => {
        expect(ms).toBe(tunnelPollMs)
        tick = then
        return cleared
      },
    )
    const stop = tunnelView.follow()
    await vi.waitFor(() => expect(tunnelView.view.getSnapshot()).toMatchObject({ phones: 2 }))
    expect(tunnel.watch).not.toHaveBeenCalled()
    tunnel.status.mockResolvedValueOnce({ ...status, phones: 3 })
    tick!()
    await vi.waitFor(() => expect(tunnelView.view.getSnapshot()).toMatchObject({ phones: 3 }))
    // A change made here is read back at once, not at the next poll.
    const reads = tunnel.status.mock.calls.length
    tunnel.status.mockResolvedValueOnce({ ...status, connected: true })
    await tunnelView.set({ enabled: true })
    expect(tunnel.status).toHaveBeenCalledTimes(reads + 1)
    expect(tunnelView.view.getSnapshot()).toMatchObject({ connected: true })
    stop()
    expect(cleared).toHaveBeenCalledTimes(1)
  })

  it("says a runner with no tunnel has none", async () => {
    const { tunnel } = tunnelCalls()
    tunnel.get.mockRejectedValue(
      Object.assign(new Error("This runner has no tunnel."), {
        code: "CONFLICT",
      }),
    )
    const tunnelView = runnerTunnel(
      tunnel,
      (work) => work,
      false,
      () => () => {},
    )
    tunnelView.follow()
    await vi.waitFor(() => expect(tunnelView.view.getSnapshot()).toBe("none"))
  })

  it("passes on the person's changes, link and forget, and reads it again where nothing follows", async () => {
    const { tunnel } = tunnelCalls()
    const tracked: unknown[] = []
    const tunnelView = runnerTunnel(tunnel, (work) => (tracked.push(work), work), true)
    await tunnelView.set({ relay: "https://relay.example" })
    expect(tunnel.set).toHaveBeenCalledWith({ relay: "https://relay.example" })
    expect(tunnel.status).toHaveBeenCalledTimes(1)
    expect(tunnelView.view.getSnapshot()).toMatchObject({ relay: "https://relay.example" })
    await expect(tunnelView.invite()).resolves.toEqual({ url: "https://x/#t1.k.c", expiresAt: 1 })
    await expect(tunnelView.forget()).resolves.toEqual({ phones: 2 })
    expect(tracked).toHaveLength(3)
  })
})

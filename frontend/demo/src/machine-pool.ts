import type {
  MachineLink,
  MachinePoolState,
  MachinePoolView,
  PoolForgetPlan,
  PoolLinkPlan,
  PoolRemovePlan,
  PoolRunnerRef,
} from "@novadeck/core/machine-links"
import { createStore, type MutableStore } from "@novadeck/core/store"

import { demoTunnelOn, type DemoTunnel } from "./tunnel"

export type DemoPoolScene =
  | "healthy"
  | "join-here"
  | "join-there"
  | "outdated"
  | "exceptions"
  | "pending"
  | "remove"
  | "split"
  | "forget"

export const demoPoolRunners = {
  laptop: { id: "0b9d6c43-6d2e-4b8a-9f51-3c2a7e1d5f60", name: "laptop" },
  server: { id: "3c71e2a9-9b47-4a43-92d3-50fc6ce1fd54", name: "server" },
  home: { id: "8e5f1c07-647c-4eba-854d-9472874699cb", name: "home-pc" },
  vps: { id: "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a", name: "vps" },
} satisfies Record<string, PoolRunnerRef>
const { laptop, server, home, vps } = demoPoolRunners
const ref = (value: number, name: string): PoolRunnerRef => ({
  id: `00000000-0000-4000-8000-${value.toString().padStart(12, "0")}`,
  name,
})
const others = [
  ref(1, "old-pi"),
  ref(2, "nas"),
  ref(3, "mini"),
  ref(4, "studio"),
  ref(5, "workstation"),
]
const row = (
  runner: PoolRunnerRef,
  pool: MachinePoolState = "ready",
  direct = true,
): MachinePoolView["members"][number] => ({
  runner,
  pool,
  direct,
  ...(!direct && { through: server.id }),
})
const link = (runner: PoolRunnerRef, pool: MachinePoolState = "ready"): MachineLink => ({
  ...runner,
  word: runner.name,
  state: "connected",
  pool,
  url:
    runner.id === vps.id
      ? null
      : `${pool === "insecure-link" ? "ws" : "wss"}://${runner.name}.example/api/link`,
  since: Date.UTC(2026, 11, 1),
})
const id = (value: number): string => value.toString(36).padStart(22, "a")

type Removal = { readonly peer: string; readonly plan: PoolRemovePlan }

/** A live demo of the shared machine list. Defaults stay empty until a debug scene selects it. */
export const createDemoMachinePool = (
  list: MutableStore<readonly MachineLink[]>,
  tunnel: DemoTunnel,
) => {
  const empty: MachinePoolView = { self: laptop, members: [], confirmations: [] }
  const pool = createStore<MachinePoolView | null>(empty)
  let scene: DemoPoolScene | null = null
  let serial = 100
  const links = new Map<string, PoolLinkPlan>()
  const removals = new Map<string, Removal>()
  const forgets = new Map<string, PoolForgetPlan>()
  const clearPlans = () => {
    links.clear()
    removals.clear()
    forgets.clear()
  }
  const current = () => pool.getSnapshot()
  const refs = (): readonly PoolRunnerRef[] =>
    current() ? [current()!.self, ...current()!.members.map((m) => m.runner)] : [laptop]
  const find = (peer: string): PoolRunnerRef => {
    const found = refs().find((r) => r.id === peer) ?? list.getSnapshot().find((r) => r.id === peer)
    if (!found) throw new Error("That machine isn't linked.")
    return { id: found.id, name: found.name }
  }
  const remove = (peers: readonly string[]) => {
    list.update((rows) => rows.filter((r) => !peers.includes(r.id)))
    pool.update(
      (view) =>
        view && {
          ...view,
          members: view.members.filter((r) => !peers.includes(r.runner.id)),
          confirmations: view.confirmations.filter((r) => !peers.includes(r.peer)),
        },
    )
    clearPlans()
  }
  return {
    pool,
    reset: () => {
      scene = null
      pool.update(() => empty)
      clearPlans()
    },
    setPoolScene: (next: DemoPoolScene) => {
      scene = next
      clearPlans()
      let members = [row(server), row(home, "ready", false), row(vps)]
      let direct = [link(server), link(vps)]
      let self: PoolRunnerRef = laptop
      if (next === "join-here") {
        self = vps
        members = []
        direct = []
      }
      if (next === "join-there") {
        members = members.filter((r) => r.runner.id !== vps.id)
        direct = [link(server)]
      }
      if (next === "outdated") {
        members = members.map((r) => (r.runner.id === vps.id ? { ...r, pool: "outdated" } : r))
        direct = [link(server), link(vps, "outdated")]
      }
      if (next === "exceptions") {
        members = [
          row(server),
          row(home, "outdated", false),
          { ...row(vps, "pending"), blocking: home },
          ...others.map((r, index) =>
            row(
              r,
              (
                [
                  "insecure-link",
                  "slot-full",
                  "merge-required",
                  "update-relay",
                  "conflict",
                ] as const
              )[index]!,
            ),
          ),
        ]
        direct = members
          .filter((r) => r.direct)
          .map((r) => ({ ...link(r.runner, r.pool), ...(r.blocking && { blocking: r.blocking }) }))
        // A refused link belongs in the list without becoming a member.
        direct.push(
          link(ref(6, "office"), "link-again"),
          link(ref(7, "lab"), "member-limit"),
          link(ref(8, "backup"), "admission-full"),
          { ...link(ref(9, "garage"), "sharing-settings"), blocking: ref(9, "garage") },
          link(ref(10, "study"), "machines-off"),
        )
      }
      if (next === "pending") {
        members = members.map((r) => (r.runner.id === vps.id ? { ...r, pool: "pending" } : r))
        direct = [link(server), link(vps, "pending")]
      }
      if (next === "forget")
        members = members.map((m) =>
          m.runner.id === home.id ? { ...m, away: true, pool: "pending" } : m,
        )
      list.update(() => direct)
      pool.update(() => ({
        self,
        kinds: {
          [vps.id]: "server",
          [server.id]: "server",
          [laptop.id]: "laptop",
          [home.id]: "desktop",
        },
        members,
        confirmations:
          next === "pending"
            ? [{ peer: vps.id, joining: vps.id, tx: id(++serial), phones: 2 }]
            : [],
      }))
      tunnel.setTunnelFailure(null)
      tunnel.setTunnel({ ...demoTunnelOn, phones: next === "join-here" ? 2 : 3 })
    },
    joined: (joined: MachineLink): MachineLink => {
      if (scene === null) return joined
      const peer = scene === "join-here" ? laptop : joined
      const next = { ...joined, ...peer, word: peer.name, pool: "pending" as const }
      list.update((rows) => rows.map((r) => (r.id === joined.id ? next : r)))
      if (scene === "join-here" || scene === "join-there")
        pool.update(
          (view) =>
            view && {
              ...view,
              confirmations: [{ peer: next.id, joining: vps.id, tx: id(++serial), phones: 2 }],
            },
        )
      return next
    },
    linkPlan: async (peer: string): Promise<PoolLinkPlan> => {
      find(peer)
      const tx = current()?.confirmations.find((r) => r.peer === peer)?.tx ?? id(++serial)
      const existing = links.get(tx)
      if (existing) return existing
      const plan: PoolLinkPlan = {
        request: {
          tx,
          digest: "h".repeat(43),
          issuer: peer,
          joining: scene === "join-here" ? vps : find(peer),
          roster:
            scene === "join-here" ? [laptop, server, home] : refs().filter((r) => r.id !== peer),
        },
        phones: scene === "join-here" || scene === "join-there" || scene === "pending" ? 2 : 0,
      }
      links.set(tx, plan)
      return plan
    },
    confirmLink: async (tx: string, digest: string): Promise<void> => {
      const plan = links.get(tx)
      if (!plan || plan.request.digest !== digest)
        throw new Error("The plan changed. Open it again.")
      const peer = plan.request.issuer
      list.update((rows) => rows.map((r) => (r.id === peer ? { ...r, pool: "ready" } : r)))
      pool.update((view) => {
        if (!view) return view
        const joined = scene === "join-here" ? plan.request.roster : [plan.request.joining]
        const members = [...view.members]
        for (const runner of joined)
          if (runner.id !== view.self.id && !members.some((r) => r.runner.id === runner.id))
            members.push({
              ...row(runner, "ready", runner.id === peer),
              ...(runner.id !== peer && { through: peer }),
            })
        return {
          ...view,
          members: members.map((r) => (r.runner.id === peer ? { ...r, pool: "ready" } : r)),
          confirmations: view.confirmations.filter((r) => r.tx !== tx),
        }
      })
      if (scene === "join-here") tunnel.setTunnel({ ...demoTunnelOn, phones: 0 })
      clearPlans()
    },
    remove,
    renameIndirect: (peer: string, word: string): MachineLink => {
      const member = current()?.members.find((m) => m.runner.id === peer && !m.direct)
      if (!member) throw new Error("That machine isn't linked.")
      const runner = { id: peer, name: word }
      pool.update(
        (view) =>
          view && {
            ...view,
            members: view.members.map((m) => (m.runner.id === peer ? { ...m, runner } : m)),
          },
      )
      return link(runner, member.pool)
    },
    removePlan: async (peer: string): Promise<PoolRemovePlan> => {
      find(peer)
      const cut =
        current()
          ?.members.filter((m) => m.through === peer)
          .map((m) => m.runner) ?? []
      const keep = refs().filter((r) => r.id !== peer && !cut.some((c) => c.id === r.id))
      const status = tunnel.view.getSnapshot()
      const phones = status && status !== "none" ? status.phones : 0
      const plan: PoolRemovePlan = {
        tx: id(++serial),
        cut,
        away: [],
        ...(cut.length && { keep, phones }),
      }
      removals.set(plan.tx, { peer, plan })
      return plan
    },
    removePool: async (peer: string, tx: string): Promise<void> => {
      const held = removals.get(tx)
      if (!held || held.peer !== peer) throw new Error("The plan changed. Open it again.")
      remove([peer, ...held.plan.cut.map((r) => r.id)])
      if (held.plan.cut.length) tunnel.setTunnel({ ...demoTunnelOn, phones: 0 })
    },
    forgetPlan: async (exclude: readonly string[]): Promise<PoolForgetPlan> => {
      if (exclude.some((peer) => peer === current()?.self.id || !refs().some((r) => r.id === peer)))
        throw new Error("The plan changed. Open it again.")
      const excluded = refs().filter((r) => exclude.includes(r.id))
      const away =
        current()
          ?.members.filter(
            (m) =>
              !exclude.includes(m.runner.id) &&
              (m.away || (m.through && exclude.includes(m.through))),
          )
          .map((m) => m.runner) ?? []
      const plan: PoolForgetPlan = {
        tx: id(++serial),
        keep: refs().filter((r) => !exclude.includes(r.id) && !away.some((a) => a.id === r.id)),
        away,
        excluded,
      }
      forgets.set(plan.tx, plan)
      return plan
    },
    forgetPool: async (tx: string): Promise<{ phones: number }> => {
      const plan = forgets.get(tx)
      if (!plan) throw new Error("The plan changed. Open it again.")
      const result = await tunnel.forget()
      remove([...plan.excluded, ...plan.away].map((r) => r.id))
      return result
    },
  }
}

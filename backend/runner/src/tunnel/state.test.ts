import { randomUUID } from "node:crypto"

import { describe, expect, it } from "../test.js"
import type { Resources } from "../testing/resources.js"
import { WorkspaceStore } from "../workspaces/store.js"
import { joinPool, proposalDigest, removePool } from "./graph.js"
import { PoolJournal } from "./journal.js"
import { newKeys } from "./keys.js"
import { PoolState, poolNonce } from "./state.js"
import { nextHop, transition } from "./transition.js"

const setup = (resources: Resources) => {
  const create = (name: string) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    const self = { id: randomUUID(), name }
    const journal = new PoolJournal(store.queries)
    return {
      store,
      self,
      journal,
      state: new PoolState(store, journal, self, "https://relay.example"),
    }
  }
  const a = create("desk")
  const b = create("laptop")
  const tunnel = a.store.tunnel
  tunnel.keys(newKeys(), 1, a.self.id)
  tunnel.admitted("https://relay.example")
  tunnel.set(
    {
      enabled: true,
      relay: "https://relay.example",
      secret: "a".repeat(32),
      secretRelay: "https://relay.example",
    },
    undefined,
    { now: 500, relayChanged: false },
  )
  const destination = a.state.current()
  const joining = b.state.current()
  const tx = poolNonce()
  const edge = { a: a.self.id, b: b.self.id, edge: poolNonce() }
  const plan = joinPool({
    destination,
    joining,
    edge,
    issuer: a.self.id,
    redeemer: b.self.id,
    candidate: b.state.candidate(tx).member,
    version: poolNonce(),
  })
  return { a, b, tx, plan, output: plan.after[0]!, tunnel }
}

describe("the local end of a shared slot", () => {
  it("withholds the rotated slot across restarts until the new owner secret is admitted", ({
    resources,
  }) => {
    const { a, tunnel, tx } = setup(resources)
    const previous = tunnel.get()!
    tunnel.rotate(true, poolNonce())
    expect(tunnel.get()?.secret).toBeNull()
    expect(tunnel.rotation()).toBe("change-secret")
    expect(a.state.state(tx)).toBeUndefined()
    const restarted = new PoolState(a.store, a.journal, a.self, "https://relay.example")
    tunnel.set({ secret: previous.secret, secretRelay: previous.relay })
    expect(tunnel.rotation()).toBe("change-secret")
    tunnel.set({ secret: "b".repeat(32) })
    expect(tunnel.rotation()).toBe("retry")
    expect(restarted.state(tx)).toBeUndefined()
    tunnel.finishRotation()
    expect(tunnel.rotation()).toBeUndefined()
    expect(restarted.state(tx)?.secret).toBe("b".repeat(32))
  })

  it("rebuilds the exact graph and refuses a forged transition even with a recomputed digest", ({
    resources,
  }) => {
    const { a, b, tx, plan, output } = setup(resources)
    const lookup = (hash: string) => [...plan.before, output].find((s) => s.hash === hash)
    const proposal = plan.proposal
    const input = {
      kind: "prepare" as const,
      tx,
      to: b.self.id,
      coordinator: a.self.id,
      proposal,
      digest: proposalDigest(tx, a.self.id, proposal),
    }
    expect(transition(input, b.state.current(), lookup)).toEqual(plan)
    const different = { ...proposal, participants: [a.self.id] }
    expect(() =>
      transition(
        { ...input, proposal: different, digest: proposalDigest(tx, a.self.id, different) },
        b.state.current(),
        lookup,
      ),
    ).toThrow()
    expect(() => transition(input, b.state.current(), () => undefined)).toThrow()
    expect(nextHop(plan.tree, b.self.id, a.self.id)).toBe(a.self.id)
    expect(nextHop(plan.tree, a.self.id, b.self.id)).toBe(b.self.id)
    expect(nextHop(plan.tree, a.self.id, randomUUID())).toBeUndefined()
  })

  it("keeps a private candidate through commit, requires the right seed and installs only that host", ({
    resources,
  }) => {
    const { a, b, tx, output } = setup(resources)
    a.journal.install(output)
    b.journal.install(output)
    expect(b.state.install(output)).toBe(false)
    expect(b.state.local(output)).toBe(false)
    const state = a.state.state(tx)!
    expect(() =>
      b.state.receive({ ...state, seed: Buffer.alloc(32).toString("base64url") }),
    ).toThrow()
    expect(b.store.tunnel.get()).toBeUndefined()
    expect(b.journal.atomic(() => b.state.receive(state))).toBe(true)
    expect(b.state.local(output)).toBe(true)
    expect(b.state.state(tx)).toEqual(state)
    expect(b.state.receive(state)).toBe(false)
    expect(b.store.tunnel.get()!.hostKey).not.toEqual(a.store.tunnel.get()!.hostKey)
    expect(b.state.devicePool()?.neighbours).toEqual([a.self.id])
    const cut = removePool({
      base: output,
      coordinator: a.self.id,
      target: b.self.id,
      version: poolNonce(),
    })
    a.journal.install(cut.after[0]!)
    expect(a.state.devicePool()?.drops).toHaveLength(1)
    expect(() => a.state.receive(state)).toThrow()
  })

  it("marks incoming access automatic until the local owner explicitly takes control", ({
    resources,
  }) => {
    const { a, b, tx, output } = setup(resources)
    a.journal.install(output)
    b.journal.install(output)
    const first = a.state.state(tx)!
    b.state.receive(first)
    expect(b.store.tunnel.automatic()).toBe(true)
    const off = {
      kind: "switch" as const,
      tx,
      slot: first.head.slot,
      version: first.version,
      enabled: false,
      enabledAt: first.enabledAt + 1,
    }
    b.state.receive(off)
    b.store.tunnel.control()
    b.state.receive({ ...off, enabled: true, enabledAt: off.enabledAt + 1 })
    expect(b.store.tunnel.automatic()).toBe(false)
    expect(b.store.tunnel.manual()).toBe(true)
  })

  it("stamps local edits monotonically, keeps carried stamps and never accepts a stale pair", ({
    resources,
  }) => {
    const { a, b, tx, output, tunnel } = setup(resources)
    a.journal.install(output)
    b.journal.install(output)
    const first = a.state.state(tx)!
    b.state.receive(first)
    tunnel.set({ enabled: false, secret: null, secretRelay: null }, undefined, {
      now: 1,
      relayChanged: false,
    })
    const off = a.state.state(tx)!
    expect(off).toMatchObject({ enabledAt: 501, relayAt: 501, enabled: false, secret: null })
    expect(b.state.receive(off)).toBe(true)
    expect(b.state.receive(first)).toBe(false)
    expect(b.state.state(tx)).toEqual(off)
    expect(b.state.receive({ ...off, enabled: true })).toBe(true)
    expect(b.state.state(tx)?.enabledAt).toBe(501)
  })

  it("reuses X before an admission at Y and then shares a fresh epoch per successful change", ({
    resources,
  }) => {
    const { a, b, tx, output, tunnel } = setup(resources)
    a.journal.install(output)
    b.journal.install(output)
    const first = a.state.state(tx)!
    b.state.receive(first)
    const relay = "https://other.example"
    const edit = (address: string) =>
      tunnel.set({ relay: address, secret: null, secretRelay: null }, undefined, {
        now: 1,
        relayChanged: true,
      })
    edit(relay)
    expect(a.state.devicePool()).toBeUndefined()
    edit(first.relay)
    expect(tunnel.admitted(first.origin!)).toBe(first.epoch)
    edit(relay)
    const pending = a.state.state(tx)!
    expect(b.state.receive(pending)).toBe(true)
    expect(b.state.devicePool()).toBeUndefined()
    expect(tunnel.admitted(relay)).toBe(pending.nextEpoch)
    expect(b.store.tunnel.admitted(relay)).toBe(pending.nextEpoch)
    expect(b.state.state(tx)).toEqual(a.state.state(tx))
    edit(first.relay)
    const back = tunnel.admitted(first.origin!)
    expect(new Set([first.epoch, pending.nextEpoch, back]).size).toBe(3)
  })
})

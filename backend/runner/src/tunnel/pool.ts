import {
  isPoolCandidate,
  poolDeviceRevoke,
  poolRecoverySince,
  type LinkDropInput,
  type LinkTunnelAnswer,
  type LinkTunnelInput,
  type LinkTunnelPayload,
  type Machine,
  type PoolDeviceInput,
  type PoolHead,
  type PoolMember,
  type PoolRemoval,
  type RunnerRef,
} from "@novadeck/protocol"
import type { Session } from "@novadeck/wire/server"

import type { Devices } from "../devices/devices.js"
import { readPoolDevice } from "../devices/pool.js"
import { DomainError } from "../errors.js"
import { credentialId, type Links, type LinkSession } from "../links/links.js"
import type { WorkspaceStore } from "../workspaces/store.js"
import { PoolAdmissions, isAdmissionInput, type AdmissionPeer } from "./admission.js"
import { PoolCapabilities } from "./capabilities.js"
import { PoolChanges } from "./change.js"
import { PoolDelivery } from "./delivery.js"
import { PoolExchange } from "./exchange.js"
import {
  digest,
  edgePool,
  joinPool,
  proposalDigest,
  routeTree,
  type PoolPlan,
  type PoolRoute,
  type PoolSnapshot,
} from "./graph.js"
import { handoffRecipient, PoolHandoffs, type HandoffContext } from "./handoff.js"
import { PoolJournal, type PoolWork } from "./journal.js"
import { defaultRelay, slotKeyOf, slotOf, type RelayLayout } from "./keys.js"
import type { TunnelRecord } from "./records.js"
import { PoolRemovalPlans } from "./removal.js"
import { PoolReports } from "./reports.js"
import { PoolRoutes, type PoolRoutePeer as RoutePeer } from "./routes.js"
import { PoolStaging } from "./staging.js"
import { poolChangeId, poolNonce, PoolState, unconfigured } from "./state.js"
import { edgesOf, memberOf, nextHop, transition } from "./transition.js"
import type { PoolHost, Tunnel } from "./tunnel.js"

type Options = {
  self: RunnerRef
  links: Links
  devices: Devices
  tunnel: Tunnel
  store: WorkspaceStore
  journal: PoolJournal
  relay?: string
  adoption: boolean
  enabled: () => boolean
}
type Prepare = LinkTunnelPayload<"prepare">
type Probe = {
  coordinator: string
  tree: readonly PoolRoute[]
  hashes: readonly string[]
  digest: string
}
const conflict = (): never => {
  throw new DomainError("CONFLICT", "The pool changed. Review the machines and try again.")
}
const forbidden = (): never => {
  throw new DomainError("FORBIDDEN", "This request needs the current authorized pool connection.")
}
const missing = { result: "pending" } as const
const outdated = { result: "outdated" } as const
const slot = (record: TunnelRecord) => slotOf(slotKeyOf(record.slotKey).publicKey)
const includes = (snapshot: PoolSnapshot, id: string) => memberOf(snapshot, id) !== undefined

/** Recovery and rotation keep working with adoption disabled. An ordinary link alone
 * cannot authorize a pool exchange, change, key transfer or remote credential. */
export class Pool implements PoolHost {
  readonly state: PoolState
  readonly handoffs: PoolHandoffs
  readonly delivery: PoolDelivery
  readonly admissions: PoolAdmissions
  readonly removals: PoolRemovalPlans
  private readonly changes: PoolChanges
  private readonly staging: PoolStaging
  private readonly routes: PoolRoutes
  private readonly exchange: PoolExchange
  private readonly here: string
  private readonly sessions = new Map<string, WeakRef<Session>>()
  private readonly probes = new Map<string, Probe>()
  private addingEdge = false
  private retryEdge: NodeJS.Timeout | undefined
  private readonly stop = new AbortController()
  private closed = false
  private scheduled = false
  private readonly capabilities: PoolCapabilities
  private readonly reports: PoolReports
  private blocked: RunnerRef | undefined

  constructor(private readonly options: Options) {
    const { self, links, devices, store, tunnel, journal } = options
    const here = (this.here = self.id)
    this.capabilities = new PoolCapabilities(store.queries, here)
    const restored = journal.current()
    if (restored) this.blocked = this.capabilities.blocker(restored.roster)
    const current = () => this.state.current()
    const authorized = (session: string, role: "owner" | "destination") => {
      const active = this.sessions.get(session)?.deref()
      if (!active?.authenticated || active.closed || !active.principal) return false
      return (
        "owner" in active.principal || (role === "destination" && devices.approvalEligible(active))
      )
    }
    const send = (peer: string, input: LinkTunnelInput) => this.send(peer, input)
    this.reports = new PoolReports({
      here,
      paths: this.capabilities,
      session: (id) => this.memberSession(id),
      send,
      changed: () => links.refreshPool(),
    })
    const enqueue = (work: () => Promise<void>) =>
      queueMicrotask(() => {
        if (!this.closed) void work().catch(() => this.changed())
      })
    const start = (tx: string, plan: PoolPlan) => this.start(tx, plan)
    const changed = () => this.changed()
    this.state = new PoolState(store, journal, self, options.relay ?? defaultRelay)
    this.handoffs = new PoolHandoffs(store.queries, {
      runner: here,
      atomic: (fn) => journal.atomic(fn),
      context: (page) => {
        const work = journal.work(page.tx)
        if (!work || work.digest !== page.digest || work.revision > poolRecoverySince)
          return undefined
        return this.handoff(work, page.by)
      },
      apply: (items, peers) => {
        const held = journal.current()?.roster
        const neighbours =
          held?.head?.slot === items[0]?.key.slot && held
            ? edgesOf(held).flatMap(({ a, b }) => (a === here ? [b] : b === here ? [a] : []))
            : []
        devices.applyRevokes(
          items,
          neighbours.filter((id) => peers.includes(id)),
        )
      },
      send: (to, page) => this.route(to, page),
    })
    this.delivery = new PoolDelivery({
      devices,
      current: () => this.state.devicePool(),
      session: (id, input) => this.keySession(id, input),
      fenced: () => this.fenced(),
      ready: (id) => this.exchange.ready(id, "revoked"),
      changed: () => tunnel.refreshPins(),
    })
    this.exchange = new PoolExchange({
      store,
      self: here,
      journal,
      state: this.state,
      devices,
      tunnel,
      delivery: this.delivery,
      session: (id) => this.memberSession(id),
      send,
      fenced: () => this.fenced(),
      capabilities: (id) => this.capabilities.offer(current().roster, id),
      observe: (id, rows, replayed) => {
        const updated = this.capabilities.receive(current().roster, id, rows, replayed)
        if (this.gate() || updated) this.changed()
      },
      changed: () => links.refreshPool(),
    })
    this.admissions = new PoolAdmissions({
      here,
      current,
      authorized,
      send,
      enqueue,
      start,
      changed,
      peer: (id) => this.peer(id),
      candidate: (peer) => {
        const keys = store.queries
          .all`SELECT id,public_key FROM devices WHERE public_key IS NOT NULL AND revoked_at IS NULL ORDER BY id`
        return {
          snapshot: current(),
          candidate: this.state.candidate(peer.edge).member,
          phones: keys.length,
          fingerprint: digest(keys),
        }
      },
      propose: async (peer, request) => {
        const joining = unconfigured(request.joining, request.version)
        if (joining.hash !== request.before || request.joining.id !== peer.runnerId)
          return conflict()
        return {
          tx: poolChangeId(),
          plan: joinPool({
            destination: current(),
            joining,
            edge: { a: here, b: peer.runnerId, edge: peer.edge },
            issuer: peer.issuer,
            redeemer: peer.redeemer,
            candidate: {
              ...joining.roster.members[0]!,
              member: request.member,
              hostKey: request.hostKey,
            },
            version: poolNonce(),
            ...this.live(),
          }),
        }
      },
    })
    this.removals = new PoolRemovalPlans({
      here,
      current: () => {
        if (!journal.current()?.roster.head && (!options.adoption || !store.tunnel.get()))
          return conflict()
        return current()
      },
      authorized,
      send,
      enqueue,
      start,
      live: () => this.live(),
      phones: () => tunnel.status().phones,
      fresh: (tx) => this.fresh(tx),
      candidate: (tx, output) => this.candidate(tx, output),
    })
    this.staging = new PoolStaging({
      here,
      journal,
      current,
      send,
      context: (tx) => this.probes.get(tx),
      allowed: (peer, tx) => !!this.memberSession(peer) || this.admissions.canStage(peer, tx),
    })
    this.changes = new PoolChanges(journal, this.handoffs, {
      runner: here,
      send: (to, input) => this.route(to, input),
      validate: (peer, input) => this.validate(peer, input),
      validPath: (plan) => this.paths(plan.tree),
      context: (work, voter) => this.handoff(work, voter),
      pending: (id) => [
        ...new Map(
          devices
            .pendingKeys()
            .flatMap(({ input }) =>
              input.key.kind === "revoke" && input.key.slot === id
                ? [[input.device.id, poolDeviceRevoke.parse(input)] as const]
                : [],
            ),
        ).values(),
      ],
      fence: (work, uncertain) => this.fence(work, uncertain),
      apply: (work) => this.apply(work),
      resume: (work) => this.resume(work),
      progressed: (tx) => {
        if (!this.closed) this.routes.kick(tx)
      },
      currentVersion: () => journal.current()?.roster.version,
    })
    this.routes = new PoolRoutes(store.queries, journal, {
      runner: here,
      send: (peer, input) => send(peer.runnerId, input),
      live: (peer) => this.authorizedEdge(peer.runnerId, peer.edge, true),
      applied: (work) =>
        work.pending.length === 0 && (work.phase === "committed" || work.phase === "aborted"),
      drained: (work) =>
        work.revision <= poolRecoverySince &&
        this.handoffs.complete(this.handoff(work, here)) &&
        !devices
          .pendingKeys()
          .some(
            ({ peer, input }) =>
              input.key.kind === "revoke" &&
              this.routes
                .retained(peer, work.tx)
                .some((p) => p.slot === input.key.slot && this.cut(peer)?.tx === work.tx),
          ),
      release: (peer) => this.release(peer),
    })
    tunnel.attachPool(this)
    links.attachPool(
      (id) => this.status(id),
      () => this.schedule(),
      (id) => !!this.cut(id),
      (id) => this.notice(id),
    )
    this.changes.recover()
    this.routes.recover()
  }

  private fresh(tx: string) {
    const slotId = this.state.candidate(tx, true).slot ?? conflict()
    return { head: { slot: slotId, born: Date.now(), founder: this.here }, version: poolNonce() }
  }

  private candidate(tx: string, output: { head: PoolHead; version: string }): PoolMember {
    const here = output.head.founder === this.here
    const candidate = this.state.candidate(tx, here)
    if (here && candidate.slot !== output.head.slot) return conflict()
    const { queries } = this.options.store
    const payload = JSON.stringify({ head: output.head, version: output.version })
    const row = queries.get`SELECT payload FROM tunnel_candidates WHERE tx=${tx}`
    if (row?.payload === "{}")
      void queries.run`UPDATE tunnel_candidates SET payload=${payload} WHERE tx=${tx}`
    else if (row?.payload !== payload) return conflict()
    return candidate.member
  }

  session(session: Session): string {
    if (!session.authenticated || session.closed) return forbidden()
    for (const [id, ref] of this.sessions)
      if (!ref.deref() || ref.deref()?.closed) this.sessions.delete(id)
    this.sessions.set(session.id, new WeakRef(session))
    return session.id
  }

  private peer(id: string): AdmissionPeer | undefined {
    const record = this.options.store.links.find(id)
    const session = this.options.links.poolSession(id)
    if (this.closed || !record || record.removedAt !== undefined || !session) return undefined
    return {
      runnerId: id,
      edge: credentialId(record.reach),
      revision: session.revision,
      issuer: record.reach.dials ? id : this.here,
      redeemer: record.reach.dials ? this.here : id,
      securePair: record.securePair === true,
      verifiedWss: true,
      greeted: true,
      active: true,
    }
  }

  private cut(id: string) {
    const record = this.options.store.links.find(id)
    if (!record) return undefined
    const edge = credentialId(record.reach)
    const cut = this.routes.cutOn(id, edge)
    return cut && { ...cut, edge }
  }

  private notice(id: string): LinkDropInput {
    const cut = this.cut(id)
    if (!cut?.notice || this.routes.holding(cut.edge)) return undefined
    const work = this.options.journal.work(cut.tx)
    if (!work || work.phase !== "committed" || work.revision > poolRecoverySince) return undefined
    return {
      edge: cut.edge,
      slot: cut.slot,
      member: cut.member,
      scope: work.proposal.action === "remove" && work.proposal.target === id ? "member" : "edge",
    }
  }

  private authorizedEdge(id: string, edge: string, recovery = false): boolean {
    const { links, store } = this.options
    const session = recovery ? links.recoverySession(id) : links.poolSession(id)
    const record = store.links.find(id)
    return (
      !this.closed &&
      !!session &&
      session.revision >= poolRecoverySince &&
      !!record &&
      record.removedAt === undefined &&
      credentialId(record.reach) === edge
    )
  }

  private allowed(id: string, input: LinkTunnelInput): boolean {
    switch (input.kind) {
      case "commit":
      case "abort":
      case "status":
      case "receipt":
      case "release":
      case "handoff":
        return this.routes.retained(id, input.tx).some((peer) => this.routes.accepts(peer, input))
      default:
        return false
    }
  }

  private keySession(id: string, input?: PoolDeviceInput) {
    const current = this.memberSession(id)
    if (!input || (input.key.slot === this.options.journal.current()?.roster.head?.slot && current))
      return current
    if (input.key.kind !== "revoke") return undefined
    const rows = this.options.store.queries
      .all`SELECT tx FROM tunnel_routes WHERE peer=${id} AND slot=${input.key.slot} AND json_extract(payload,'$.released')=0`
    for (const row of rows) {
      const work = this.options.journal.work(String(row.tx))
      if (!work || work.revision > poolRecoverySince) continue
      if (
        this.routes.retained(id, work.tx).some((peer) =>
          this.routes.accepts(peer, {
            kind: "revoke",
            tx: work.tx,
            digest: work.digest,
            slot: input.key.slot,
          }),
        )
      )
        return this.options.links.recoverySession(id)
    }
    return undefined
  }

  private memberSession(id: string): LinkSession | undefined {
    const current = this.options.journal.current()
    if (!current?.roster.head) return undefined
    return edgesOf(current.roster).some(
      (e) =>
        ((e.a === this.here && e.b === id) || (e.b === this.here && e.a === id)) &&
        this.authorizedEdge(id, e.edge),
    )
      ? this.options.links.poolSession(id)
      : undefined
  }

  private live() {
    const snapshot = this.options.journal.current()
    const revisions: Record<string, number> = { [this.here]: poolRecoverySince }
    for (const id of this.options.links.runners()) {
      const session = this.options.links.session(id)
      if (session) revisions[id] = session.revision
    }
    const liveEdges = new Set(
      snapshot
        ? edgesOf(snapshot.roster)
            .filter((e) => e.a !== this.here && e.b !== this.here)
            .map((e) => e.edge)
        : [],
    )
    for (const id of this.options.links.runners()) {
      const peer = this.peer(id)
      if (peer && peer.revision >= poolRecoverySince) liveEdges.add(peer.edge)
    }
    return { liveEdges, revisions }
  }

  private paths(tree: readonly PoolRoute[]): boolean {
    return tree.every((route) => {
      if (!route.parent || !route.edge) return true
      if (route.runnerId === this.here) return this.authorizedEdge(route.parent, route.edge)
      return route.parent !== this.here || this.authorizedEdge(route.runnerId, route.edge)
    })
  }

  private async send(id: string, input: LinkTunnelInput): Promise<LinkTunnelAnswer> {
    if (this.closed) return missing
    const { links } = this.options
    const select = () =>
      links.poolSession(id) ?? (this.allowed(id, input) ? links.recoverySession(id) : undefined)
    const session = select()
    if (this.closed || !session || session.revision < poolRecoverySince) return missing
    try {
      const answer = await session.client.link.tunnel(input, {
        signal: AbortSignal.any([this.stop.signal, AbortSignal.timeout(15000)]),
      })
      if (this.closed || select() !== session) return missing
      return answer
    } catch {
      return missing
    }
  }

  private treeFor(input: Prepare): Probe {
    const { tx, coordinator, proposal, digest: claimed } = input
    if (
      !proposal.participants.includes(this.here) ||
      !proposal.participants.includes(input.to) ||
      proposalDigest(tx, coordinator, proposal) !== claimed
    )
      return conflict()
    const previous = this.probes.get(tx)
    if (previous) return previous.digest === claimed ? previous : conflict()
    const current = this.options.journal.current() ?? conflict()
    if (!proposal.before.includes(current.hash)) return conflict()
    const joining = proposal.join?.joining
    const tree: PoolRoute[] = []
    const join = proposal.join
    if (joining === this.here) {
      if (!join || !this.admissions.canStage(coordinator, tx)) return forbidden()
      tree.push({ runnerId: coordinator, parent: null, edge: null })
    } else {
      const { roster } = current
      if (!roster.members.some((m) => m.runnerId === coordinator)) return forbidden()
      const members = roster.members.filter((m) => proposal.participants.includes(m.runnerId))
      if (proposal.action !== "forget" && members.length !== roster.members.length)
        return conflict()
      const index = (i: number) => members.indexOf(roster.members[i]!)
      const edges: typeof roster.edges = roster.edges.flatMap(([a, b, id]) =>
        index(a) < 0 || index(b) < 0 ? [] : [[index(a), index(b), id]],
      )
      tree.push(...routeTree({ ...roster, members, edges }, coordinator))
    }
    if (join) tree.push({ runnerId: join.joining, edge: join.edge, parent: coordinator })
    if (!this.paths(tree)) return conflict()
    return {
      tree,
      coordinator,
      hashes: [...proposal.before, ...proposal.after],
      digest: claimed,
      ...(join && { join: { edge: join.edge, sponsor: coordinator, joining: join.joining } }),
    }
  }

  private async start(tx: string, plan: PoolPlan): Promise<void> {
    const leaving = plan.proposal.action === "forget" && this.options.journal.locked()
    if ((this.locked() && !leaving) || (plan.proposal.action === "join" && !this.options.adoption))
      return conflict()
    const input: Prepare = {
      kind: "prepare",
      tx,
      coordinator: this.here,
      to: this.here,
      proposal: plan.proposal,
      digest: proposalDigest(tx, this.here, plan.proposal),
    }
    const probe = this.treeFor(input)
    this.probes.set(tx, probe)
    try {
      // Establish each branch before sending any snapshot across it. A probe cannot vote
      // until the receiver has checked the exact full input and output snapshots.
      const offered = await Promise.all(
        plan.participants
          .filter((id) => id !== this.here)
          .map((id) => this.route(id, { ...input, to: id })),
      )
      if (offered.some((answer) => answer.result !== "pending") || !this.paths(plan.tree))
        return conflict()
      await this.staging.stage(tx, plan)
      this.options.journal.atomic(() => {
        if (leaving) {
          this.removals.validate(tx, plan)
          this.changes.leaveForForget(leaving.tx)
        }
        const result = this.changes.coordinate(tx, plan)
        if (
          !["pending", "prepared", "committed"].includes(result.result) ||
          !this.options.journal.work(tx)
        )
          return conflict()
      })
      if ((await this.changes.wait(tx)).result !== "committed") return conflict()
    } finally {
      this.probes.delete(tx)
    }
  }

  private async route(
    to: string,
    input: LinkTunnelPayload<"prepare" | "commit" | "abort" | "status" | "handoff">,
    from?: string,
  ): Promise<LinkTunnelAnswer> {
    const work = this.options.journal.work(input.tx)
    const tree = work?.tree ?? this.probes.get(input.tx)?.tree
    if (!tree) return missing
    const next = nextHop(tree, this.here, to)
    const edge = tree.find(
      (r) =>
        (r.runnerId === next && r.parent === this.here) ||
        (r.parent === next && r.runnerId === this.here),
    )?.edge
    if (!next || next === from || !edge || !this.authorizedEdge(next, edge, true)) return missing
    const reply = await this.send(next, input)
    if (
      this.closed ||
      !this.authorizedEdge(next, edge, true) ||
      (reply.by !== undefined && reply.by !== to && input.kind !== "handoff")
    )
      return missing
    return reply
  }

  private validate(peer: string, input: Prepare): PoolPlan {
    const { journal } = this.options
    const current = journal.current() ?? conflict()
    const plan = transition(input, current, (hash) => journal.snapshot(input.tx, hash))
    if (peer !== this.here && nextHop(plan.tree, this.here, input.coordinator) !== peer)
      return forbidden()
    if (!this.paths(plan.tree)) return conflict()
    const output = plan.after.find((s) => includes(s, this.here))
    if (plan.proposal.action === "edge" && output) {
      const prior = edgesOf(current.roster)
      const added = edgesOf(output.roster).find((e) => !prior.some((p) => p.edge === e.edge))
      if (added) {
        if (!this.options.adoption || !this.options.enabled()) return forbidden()
        const other = added.a === this.here ? added.b : added.b === this.here ? added.a : undefined
        if (other && !this.authorizedEdge(other, added.edge)) return forbidden()
      }
    }
    if (output && output.roster.head?.slot !== current.roster.head?.slot) {
      const member = memberOf(output, this.here)!
      if (!this.state.matches(member)) return conflict()
      if (!plan.proposal.join) {
        const staged = this.candidate(input.tx, {
          head: output.roster.head ?? conflict(),
          version: output.roster.version,
        })
        if (staged.member !== member.member || staged.hostKey !== member.hostKey) return conflict()
      }
    }
    if (peer === this.here && ["remove", "split", "forget"].includes(plan.proposal.action))
      this.removals.validate(input.tx, plan)
    if (plan.proposal.join) {
      if (!this.options.adoption || !this.options.enabled()) return forbidden()
      if (input.coordinator === this.here && journal.locked()?.tx === input.tx)
        this.admissions.consume(input.tx, input.digest, plan)
      else this.admissions.verifyVote(input.tx, input.digest, plan)
    }
    return plan
  }

  private handoff(work: PoolWork, voter: string): HandoffContext {
    const plan = this.changes.planOf(work)
    const before = plan.before.find((s) => includes(s, voter))?.roster ?? conflict()
    const after = plan.after.map((s) => s.roster)
    return {
      tx: work.tx,
      digest: work.digest,
      slot: before.head?.slot ?? null,
      voter,
      members: before.members.map((m) => m.runnerId).filter((id) => plan.participants.includes(id)),
      survivors: after
        .filter((s) => s.head?.slot === before.head?.slot)
        .flatMap((s) => s.members.map((m) => m.runnerId)),
      recipient: handoffRecipient(before, after, plan.participants),
    }
  }

  private peers(work: PoolWork): RoutePeer[] {
    const plan = this.changes.planOf(work)
    return work.tree.flatMap((route) => {
      const runnerId =
        route.parent === this.here
          ? route.runnerId
          : route.runnerId === this.here
            ? route.parent
            : null
      if (!runnerId || !route.edge) return []
      const input =
        plan.before.find((s) => includes(s, runnerId) && s.roster.head) ??
        plan.after.find((s) => includes(s, runnerId))
      if (!input?.roster.head) return []
      return [
        {
          runnerId,
          edge: route.edge,
          member: memberOf(input, runnerId)!.member,
          slot: input.roster.head.slot,
          credential: { edge: route.edge },
        },
      ]
    })
  }

  private fence(work: PoolWork, uncertain: boolean): void {
    if (
      work.metadata.leftForForget === true &&
      this.options.journal.current()?.roster.version !== work.input
    )
      return
    this.options.tunnel.fence(uncertain)
    if (work.revision <= poolRecoverySince) this.routes.retain(work, this.peers(work))
  }

  private apply(work: PoolWork): void {
    const { store, journal, devices } = this.options
    const plan = this.changes.planOf(work)
    const previous = journal.current() ?? conflict()
    if (previous.roster.version !== work.input) return conflict()
    const output = plan.after.find((s) => includes(s, this.here))
    const old = previous.roster.head?.slot
    const replacement = old !== output?.roster.head?.slot
    this.routes.retain(work, this.peers(work))
    if (old && replacement) {
      devices.clearKeyBinding(old)
      devices.cleanupKeys(old)
    }
    for (const drop of plan.drops) devices.dropKeyAcks(drop.member)
    if (old)
      for (const edge of edgesOf(previous.roster)) {
        const id = edge.a === this.here ? edge.b : edge.b === this.here ? edge.a : undefined
        if (!id || (output && edgesOf(output.roster).some((e) => e.edge === edge.edge))) continue
        const record = store.links.find(id)
        if (!record || credentialId(record.reach) !== edge.edge) continue
        const parent = work.tree.find((r) => r.runnerId === this.here)?.parent
        const child = work.tree.some((r) => r.runnerId === id && r.parent === this.here)
        this.routes.cut(
          work,
          { runnerId: id, slot: old, member: memberOf(previous, id)!.member, edge: edge.edge },
          child || (parent !== id && (!plan.participants.includes(id) || this.here < id)),
        )
        void store.queries
          .run`DELETE FROM tunnel_pending WHERE peer=${id} AND slot=${old} AND kind='enrol'`
      }
    journal.install(output)
    if (replacement) {
      const active = output && memberOf(output, this.here)?.member
      void store.queries.run`DELETE FROM tunnel_candidates WHERE member IS NOT ${active ?? null}`
    }
    if (!output) {
      void store.queries.run`DELETE FROM tunnel WHERE id=1`
      return
    }
    if (!this.state.install(output)) {
      void store.queries.run`DELETE FROM tunnel WHERE id=1`
    } else if (old && replacement) {
      const record = store.tunnel.get()!
      const owner = record.secret !== null || this.options.tunnel.status().mode === "owner"
      if ((record.relay ?? this.options.relay ?? defaultRelay) !== defaultRelay)
        store.tunnel.set({ rebind: { from: old } })
      store.tunnel.rotate(owner, poolNonce())
    }
  }

  private resume(work: PoolWork): void {
    const { journal, tunnel, links, store } = this.options
    this.probes.delete(work.tx)
    if (work.phase === "committed") {
      this.exchange.reset()
      this.admissions.invalidate()
      const plan = this.changes.planOf(work)
      const old = plan.before.find((s) => includes(s, this.here))?.roster.head
      const next = journal.current()?.roster.head
      if (old?.slot !== next?.slot) {
        links.clearInvites()
        tunnel.reload()
        store.tunnel.notify()
      }
    }
    if (work.phase === "aborted") {
      const edge = work.proposal.join?.edge
      void store.queries
        .run`DELETE FROM tunnel_candidates WHERE tx=${work.tx} OR tx=${edge ?? null}`
      this.admissions.invalidate()
    }
    if (!journal.locked()) tunnel.resume()
    this.changed()
    this.schedule()
    this.routes.kick(work.tx)
  }

  private release(peer: RoutePeer): void {
    const cut = this.cut(peer.runnerId)
    if (
      cut?.edge === peer.edge &&
      cut.notice &&
      !this.routes.holding(peer.edge) &&
      this.options.store.links.find(peer.runnerId)?.removedAt === undefined
    )
      this.options.links.retire(peer.runnerId)
    this.changed()
  }

  private async change(
    id: string,
    input: LinkTunnelPayload<"prepare" | "commit" | "abort" | "status">,
  ): Promise<LinkTunnelAnswer> {
    const { journal } = this.options
    const work = journal.work(input.tx)
    if (work && work.revision > poolRecoverySince) return outdated
    if (work && work.digest !== input.digest) return { result: "conflict" }
    if (!work && input.kind === "prepare") {
      const probe = this.treeFor(input)
      if (nextHop(probe.tree, this.here, input.coordinator) !== id) return forbidden()
      if (!this.probes.has(input.tx) && this.probes.size >= 128) return { result: "full" }
      this.probes.set(input.tx, probe)
      if (input.to === this.here && !probe.hashes.every((hash) => journal.snapshot(input.tx, hash)))
        return missing
    }
    const tree = work?.tree ?? this.probes.get(input.tx)?.tree
    if (!tree) {
      if (
        input.to !== this.here ||
        (input.kind !== "status" && input.kind !== "abort") ||
        !this.memberSession(id) ||
        (input.kind === "abort" && id !== input.coordinator)
      )
        return forbidden()
      return this.changes.receive(id, input)
    }
    const hop = tree.find(
      (r) =>
        (r.runnerId === this.here && r.parent === id) ||
        (r.runnerId === id && r.parent === this.here),
    )
    if (!hop?.edge || !this.authorizedEdge(id, hop.edge, true)) return forbidden()
    if (input.kind !== "status" && nextHop(tree, this.here, input.coordinator) !== id)
      return forbidden()
    if (
      input.kind === "status" &&
      input.to !== input.coordinator &&
      nextHop(tree, this.here, input.coordinator) !== id
    )
      return forbidden()
    if (input.to !== this.here) return this.route(input.to, input, id)
    return this.changes.receive(id, input)
  }

  private verified(session: Session): string {
    const principal = session.principal
    if (!principal || !("link" in principal) || !this.options.links.recoverySessionOn(session))
      return forbidden()
    const id = principal.link.runnerId
    if ((this.options.links.recoverySession(id)?.revision ?? 0) < poolRecoverySince)
      return forbidden()
    return id
  }

  key(session: Session, input: PoolDeviceInput) {
    const id = this.verified(session)
    readPoolDevice(input)
    if (!this.keySession(id, input)) return forbidden()
    if (!this.memberSession(id) || this.state.devicePool()?.slot !== input.key.slot) {
      if (input.key.kind !== "revoke") return forbidden()
      const pool = this.state.devicePool()
      this.options.devices.applyRevokes(
        [poolDeviceRevoke.parse(input)],
        pool?.slot === input.key.slot ? pool.neighbours.filter((p) => p !== id) : [],
      )
      return { credential: null, keyResult: "revoked" } as const
    }
    this.options.devices.revokeFor({ runner: id, device: input.device.id })
    return this.delivery.receive(id, input)
  }

  async receive(session: Session, input: LinkTunnelInput): Promise<LinkTunnelAnswer> {
    const { journal, links } = this.options
    if (!links.recoverySessionOn(session)) return { result: "insecure-link" }
    if (
      !this.options.adoption &&
      !journal.current() &&
      !journal.outstanding().length &&
      !links.restricted(session)
    )
      return outdated
    const id = this.verified(session)
    if (links.restricted(session) && !this.allowed(id, input)) return forbidden()
    try {
      if (isAdmissionInput(input)) {
        if (!this.options.adoption || !this.options.enabled() || this.locked()) return outdated
        return this.admissions.receive(id, input)
      }
      switch (input.kind) {
        case "prepare":
        case "commit":
        case "abort":
        case "status":
          return this.change(id, input)
        case "snapshot":
          return this.staging.receive(id, input)
        case "drop":
          if (this.probes.has(input.tx)) return this.staging.receive(id, input)
          return this.exchange.receive(id, input)
        case "offer":
        case "barrier":
        case "retire":
        case "state":
        case "switch":
          if (!this.memberSession(id)) return forbidden()
          return this.exchange.receive(id, input)
        case "check":
          if (!this.memberSession(id) || journal.current()?.roster.head?.slot !== input.slot)
            return forbidden()
          return this.checkIssuer(input.runnerId, input.tx, id)
        case "candidate":
        case "host":
          if (!this.memberSession(id)) return forbidden()
          if (input.kind === "host") {
            const roster = journal.current()!.roster
            if (input.version === roster.version) return this.reports.receive(roster, id, input)
          }
          if (input.kind === "candidate" && !isPoolCandidate(input)) return { result: "conflict" }
          return this.removals.receive(id, input)
        case "enrolled":
          return this.delivery.enrolled(id, input)
        case "handoff": {
          const work = journal.work(input.tx)
          if (!work || work.revision > poolRecoverySince) return missing
          if (input.digest !== work.digest || nextHop(work.tree, this.here, input.by) !== id)
            return forbidden()
          const { recipient } = this.handoff(work, input.by)
          if (!recipient) return forbidden()
          if (recipient !== this.here) return this.route(recipient, input, id)
          return this.handoffs.receive(id, input)
        }
        case "receipt":
        case "release": {
          const peer = this.routes
            .retained(id, input.tx)
            .find((p) => this.authorizedEdge(id, p.edge, true))
          if (!peer) return forbidden()
          if (input.kind === "receipt" && journal.work(input.tx)?.pending.length)
            this.changes.kick(input.tx)
          return this.routes.receive(peer, input)
        }
      }
    } catch (error) {
      if (error instanceof DomainError) throw error
      return { result: "conflict" }
    }
  }

  private async checkIssuer(to: string, tx: string, from?: string): Promise<LinkTunnelAnswer> {
    const current = this.options.journal.current()
    if (this.fenced() || !current?.roster.head || !includes(current, to)) return missing
    if (to === this.here)
      return this.options.tunnel.hosting() === "ready" ? { result: "ready" } : missing
    const hop = nextHop(routeTree(current.roster, to), this.here, to)
    if (!hop || hop === from || !this.memberSession(hop)) return missing
    const reply = await this.send(hop, {
      kind: "check",
      tx,
      slot: current.roster.head.slot,
      runnerId: to,
    })
    return !this.closed && this.options.journal.current()?.hash === current.hash && !this.fenced()
      ? reply
      : missing
  }

  async issuer(): Promise<RunnerRef | null> {
    const snapshot = this.options.journal.current()
    if (!snapshot?.roster.head || this.fenced()) return null
    for (const member of snapshot.roster.members) {
      if (
        member.runnerId === this.here ||
        this.reports.get(snapshot.roster, member.runnerId) !== "ready"
      )
        continue
      // eslint-disable-next-line no-await-in-loop -- Pick the first confirmed UUID without probing later members.
      const reply = await this.checkIssuer(member.runnerId, poolNonce())
      if (this.closed || snapshot.hash !== this.options.journal.current()?.hash) return null
      if (
        reply.result === "ready" &&
        this.reports.get(snapshot.roster, member.runnerId) === "ready"
      )
        return { id: member.runnerId, name: member.name }
    }
    return null
  }

  private shared(): boolean {
    const snapshot = this.options.journal.current()
    return !!snapshot && (snapshot.roster.members.length > 1 || snapshot.drops.length > 0)
  }

  private fenced(): boolean {
    return !!this.blocked || this.locked()
  }
  private locked(): boolean {
    return this.closed || !!this.options.journal.locked() || this.newer()
  }
  private newer(): boolean {
    return !!this.options.store.queries
      .get`SELECT 1 FROM tunnel_work w WHERE w.required_revision>${poolRecoverySince}
      AND (w.decision IS NULL OR json_array_length(w.pending,'$.runners')>0 OR json_extract(w.graph,'$.metadata.leftForForget')=1
      OR EXISTS(SELECT 1 FROM tunnel_routes r WHERE r.tx=w.tx AND json_extract(r.payload,'$.released')=0)) LIMIT 1`
  }
  updateRequired(): string | undefined {
    if (this.newer()) return "Update Novadeck to finish joining."
    if (this.blocked) return "Update Novadeck on " + this.blocked.name + " to resume phone access."
    return undefined
  }
  canForget(): boolean {
    return !this.shared() && !this.fenced()
  }
  canHost(): boolean {
    if (this.closed || this.blocked || this.newer()) return false
    const snapshot = this.options.journal.current()
    if (
      snapshot &&
      this.options.journal
        .outstanding()
        .some(
          (work) => work.metadata.leftForForget === true && work.input === snapshot.roster.version,
        )
    )
      return false
    return !snapshot?.roster.head || this.state.local(snapshot)
  }
  pins(device: string) {
    if (!this.shared() || !this.state.devicePool()) return undefined
    return this.options.devices.pins(device)
  }
  removal(): PoolRemoval | undefined {
    const { journal, store } = this.options
    const awaiting = store.queries
      .all`SELECT tx,peer FROM tunnel_routes WHERE json_extract(payload,'$.released')=0`
    const work = [
      ...journal.outstanding(),
      ...Array.from(new Set(awaiting.map((row) => String(row.tx)))).flatMap(
        (tx) => journal.work(tx) ?? [],
      ),
    ].find(
      (w) =>
        w.coordinator === this.here &&
        (w.proposal.action === "remove" || w.proposal.action === "split") &&
        w.phase !== "aborted",
    )
    if (!work || work.revision > poolRecoverySince) return undefined
    const plan = this.changes.planOf(work)
    const members = plan.before[0]!.roster.members
    const kept = plan.after.find((s) => includes(s, this.here))
    const refs = (ids: readonly string[]) =>
      members.filter((m) => ids.includes(m.runnerId)).map((m) => ({ id: m.runnerId, name: m.name }))
    return {
      tx: work.tx,
      pending: refs([
        ...work.pending,
        ...awaiting.filter((row) => row.tx === work.tx).map((row) => String(row.peer)),
      ]),
      cut: refs(
        members
          .filter(
            (m) => m.runnerId !== work.proposal.target && (!kept || !includes(kept, m.runnerId)),
          )
          .map((m) => m.runnerId),
      ),
    }
  }

  edited(previous: TunnelRecord, relayChanged: boolean): void {
    const { store, journal, devices } = this.options
    const current = journal.current()
    if (!current) return
    const record = store.tunnel.get()
    if (!record) return
    if (
      current.roster.head?.slot !== slot(record) &&
      record.founder &&
      current.roster.members.length === 1
    ) {
      journal.install(this.state.singleton())
      this.admissions.invalidate()
    }
    if (relayChanged) devices.clearKeyBinding(slot(previous))
    this.exchange.reset()
    this.schedule()
  }

  admitted(record: TunnelRecord, origin: string, _layout: RelayLayout | undefined): void {
    const { devices, store, journal } = this.options
    const current = store.tunnel.get()
    if (!current?.epoch || current.origin !== origin) return
    if (store.tunnel.rotation()) store.tunnel.finishRotation()
    if (this.options.adoption && !journal.current()) this.state.current()
    if (!journal.current()) return
    const id = slot(record)
    journal.atomic(() => {
      if (record.epoch && record.epoch !== current.epoch) devices.retireKeys(id, record.epoch)
    })
    this.exchange.reset()
    this.schedule()
  }

  private status(id: string): Pick<Machine, "pool" | "blocking"> {
    if (this.newer()) return { pool: "outdated", blocking: this.options.self }
    if (!this.options.adoption && !this.shared()) return {}
    if (this.blocked) return { pool: "outdated", blocking: this.blocked }
    const session = this.options.links.session(id)
    if (!session) return { pool: "pending" }
    if (!this.peer(id)) return { pool: "insecure-link" }
    if (session.revision < poolRecoverySince) return { pool: "outdated" }
    const snapshot = this.options.journal.current()
    const hosting = snapshot && this.reports.get(snapshot.roster, id)
    if (hosting === "slot-full" || hosting === "update-relay") return { pool: hosting }
    return { pool: hosting === "ready" && this.exchange.ready(id) ? "ready" : "pending" }
  }

  private changed(): void {
    if (this.closed) return
    this.options.tunnel.refreshPins()
    this.options.links.refreshPool()
  }

  private gate(): boolean {
    const snapshot = this.options.journal.current()
    const previous = this.blocked
    const updated =
      snapshot &&
      this.capabilities.local(
        snapshot.roster,
        (id) => this.options.links.session(id)?.revision,
        (id) => this.exchange.replayed(id),
      )
    this.blocked = snapshot && this.capabilities.blocker(snapshot.roster)
    if (!!previous !== !!this.blocked) {
      if (this.blocked) this.options.tunnel.suspend()
      else {
        this.exchange.reset()
        this.options.tunnel.start()
      }
    }
    return !!updated || this.blocked?.id !== previous?.id
  }

  /** Both endpoints already belong to this roster. Vote on the existing tree
   * before sending anything over a newly paired shortcut. */
  private connectMembers(base: PoolSnapshot): void {
    if (
      this.addingEdge ||
      this.retryEdge ||
      this.locked() ||
      !this.options.adoption ||
      !this.options.enabled()
    )
      return
    for (const { runnerId: id } of base.roster.members) {
      if (id <= this.here || this.memberSession(id)) continue
      const peer = this.peer(id)
      if (!peer || peer.revision < poolRecoverySince) continue
      this.addingEdge = true
      void Promise.resolve()
        .then(() => {
          const plan = edgePool({
            base,
            coordinator: this.here,
            edge: { a: this.here, b: id, edge: peer.edge },
            version: poolNonce(),
          })
          return this.start(poolChangeId(), plan)
        })
        .catch(() => {
          if (!this.closed)
            this.retryEdge = setTimeout(() => {
              this.retryEdge = undefined
              this.schedule()
            }, 15_000).unref()
        })
        .finally(() => {
          this.addingEdge = false
          if (!this.retryEdge) this.schedule()
        })
      return
    }
  }

  hostingChanged(): void {
    if (!this.closed && this.shared()) this.schedule()
  }

  private schedule(): void {
    if (this.scheduled || this.closed) return
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      if (this.closed) return
      this.admissions.reconcile()
      const current = this.options.journal.current()
      if (this.gate()) this.changed()
      void this.delivery.flush()
      this.routes.recover()
      for (const work of this.options.journal.outstanding()) {
        if (work.revision <= poolRecoverySince) this.changes.kick(work.tx)
      }
      if (!current) return
      if (current.roster.members.length > 1) this.connectMembers(current)
      if (current.roster.members.length > 1)
        this.reports.sync(current.roster, this.options.tunnel.hosting())
      for (const m of current.roster.members)
        if (m.runnerId !== this.here) this.exchange.sync(m.runnerId)
    })
  }

  joining(): PoolAdmissions {
    if (!this.options.adoption || !this.options.enabled() || this.locked()) return conflict()
    return this.admissions
  }

  isPoolKey(id: string): boolean {
    const row = this.options.store.devices.find(id)
    return !!row?.binding && !row.localOnly
  }

  async legacyRemove(session: Session, id: string): Promise<void> {
    const current = this.options.journal.current()
    if (this.locked() || this.cut(id)) return conflict()
    if (!current || !includes(current, id)) return this.options.links.remove(id)
    const caller = this.session(session)
    const preview = this.removals.removePlan(caller, id)
    if (preview.cut.length || preview.away.length) return conflict()
    await this.removals.removePool(caller, id, preview.tx)
  }

  async forget(session: Session): Promise<{ phones: number }> {
    if (this.newer()) return conflict()
    if (!this.options.journal.current()?.roster.head) {
      if (!this.options.store.tunnel.get()?.founder) {
        const phones = this.options.tunnel.forget()
        this.options.links.clearInvites()
        this.admissions.invalidate()
        return { phones }
      }
      this.state.current()
    }
    const caller = this.session(session)
    const plan = this.removals.forgetPlan(caller, [])
    if (plan.away.length || plan.excluded.length) return conflict()
    await this.removals.prepareAll(caller, plan.tx)
    return this.removals.forgetPool(caller, plan.tx)
  }

  drop(session: Session, input: LinkDropInput): void {
    if (input === undefined) {
      if (this.options.links.restricted(session)) return forbidden()
      const principal = session.principal
      const current = this.options.journal.current()
      if (principal && "link" in principal && current && includes(current, principal.link.runnerId))
        return forbidden()
      return this.options.links.dropped(session)
    }
    const id = this.verified(session)
    if (
      this.cut(id)?.edge !== input.edge ||
      this.routes.holding(input.edge) ||
      this.memberSession(id)
    )
      return forbidden()
    const row = this.cut(id)
    if (row?.slot !== input.slot) return forbidden()
    const work = row && this.options.journal.work(String(row.tx))
    if (!work || work.phase !== "committed" || work.revision > poolRecoverySince) return forbidden()
    const before = this.changes.planOf(work).before.find((s) => s.roster.head?.slot === input.slot)
    if (
      !before ||
      memberOf(before, this.here)?.member !== input.member ||
      (input.scope === "member") !==
        (work.proposal.action === "remove" && work.proposal.target === this.here)
    )
      return forbidden()
    this.options.links.dropped(session, true)
  }

  close(): void {
    this.closed = true
    this.stop.abort()
    clearTimeout(this.retryEdge)
    this.exchange.close()
    this.reports.close()
    this.changes.close()
    this.routes.close()
    this.delivery.close()
    this.removals.close()
    this.sessions.clear()
  }
}

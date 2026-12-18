import {
  isPoolCandidate,
  poolDeviceRevoke,
  poolLinkSince,
  poolStatusSince,
  poolRecoverySince,
  poolSurrenderSince,
  type LinkDropInput,
  type LinkTunnelAnswer,
  type LinkTunnelInput,
  type LinkTunnelPayload,
  type Machine,
  type PoolDeviceInput,
  type PoolDeviceRevoke,
  type PoolHead,
  type PoolMember,
  type PoolRemoval,
  type PoolRoster,
  type PoolView,
  type RunnerRef,
} from "@novadeck/protocol"
import type { Session } from "@novadeck/wire/server"

import type { Devices } from "../devices/devices.js"
import { readPoolDevice } from "../devices/pool.js"
import { DomainError } from "../errors.js"
import { credentialId, type Links, type LinkSession } from "../links/links.js"
import { projectWord } from "../messaging/addresses.js"
import type { WorkspaceStore } from "../workspaces/store.js"
import {
  PoolAdmissions,
  isAdmissionInput,
  type AdmissionPeer,
  type LinkProblem,
} from "./admission.js"
import { PoolAutoJoins } from "./auto-joins.js"
import { PoolCapabilities } from "./capabilities.js"
import { PoolChanges } from "./change.js"
import { PoolDelivery } from "./delivery.js"
import { displayPool } from "./display.js"
import { PoolExchange } from "./exchange.js"
import {
  digest,
  edgePool,
  isSurrender,
  joinPool,
  snapshotOf,
  proposalDigest,
  removalTree,
  routeTree,
  type PoolPlan,
  type PoolRoute,
  type PoolSnapshot,
} from "./graph.js"
import { handoffRecipient, PoolHandoffs, type HandoffContext } from "./handoff.js"
import { PoolJournal, type PoolWork } from "./journal.js"
import { defaultRelay, slotKeyOf, slotOf, type RelayLayout } from "./keys.js"
import { poolOutcomes } from "./outcomes.js"
import type { TunnelRecord } from "./records.js"
import { PoolRemovalPlans } from "./removal.js"
import { PoolReports } from "./reports.js"
import { PoolRoutes, type PoolRoutePeer as RoutePeer } from "./routes.js"
import { PoolStaging, type PoolStagingContext } from "./staging.js"
import { poolChangeId, poolNonce, PoolState, unconfigured } from "./state.js"
import { edgesOf, memberOf, nextHop, transition } from "./transition.js"
import type { PoolHost, Tunnel } from "./tunnel.js"
import { PoolViews } from "./views.js"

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
type Probe = PoolStagingContext & {
  support?: () => boolean
  digest: string
  version: string
}
const conflict = (): never => {
  throw new DomainError("CONFLICT", "The pool changed. Review the machines and try again.")
}
const forbidden = (): never => {
  throw new DomainError("FORBIDDEN", "This request needs the current authorized pool connection.")
}
type LinkAttempt = {
  session: LinkSession
  version: string
  timer?: NodeJS.Timeout
  due?: boolean
  refusal?: { reason: string; delay: number }
}
class EdgeRefusal extends Error {}
const missing = { result: "pending" } as const
const outdated = { result: "outdated" } as const
const slot = (record: TunnelRecord) => slotOf(slotKeyOf(record.slotKey).publicKey)
const includes = (snapshot: PoolSnapshot, id: string) => memberOf(snapshot, id) !== undefined

/** Recovery and rotation keep working with adoption disabled. An ordinary link alone
 * cannot authorize a pool exchange, change, key transfer or remote credential. */
export class Pool implements PoolHost {
  readonly views: PoolViews
  private readonly unsubscribe: () => void
  private uncertain: string | undefined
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
  private readonly barriers: PoolAutoJoins
  private readonly problems = new Map<string, LinkProblem>()
  private readonly attempts = new Map<string, LinkAttempt>()
  private readonly refusedWhileOff = new WeakMap<LinkSession, string>()
  private addingEdge = false
  private readonly retries = new Map<
    string,
    { session: LinkSession; attempts: number; timer?: NodeJS.Timeout; refused?: boolean }
  >()
  private readonly expiry = new Map<string, NodeJS.Timeout>()
  private readonly deliverySessions = new Map<string, LinkSession>()
  private readonly confirming = new Set<string>()
  private starting = false
  private pruning = false
  private readonly stop = new AbortController()
  private closed = false
  private scheduled = false
  private readonly capabilities: PoolCapabilities
  private readonly reports: PoolReports
  private blocked: RunnerRef | undefined
  private sharing: ReturnType<Tunnel["sharing"]> | undefined

  constructor(private readonly options: Options) {
    const { self, links, devices, store, tunnel, journal } = options
    const here = (this.here = self.id)
    this.views = new PoolViews(
      (session) => devices.approvalEligible(session),
      (owner, revision) => this.snapshot(owner, revision),
    )
    this.unsubscribe = journal.subscribe(() => this.views.changed())
    this.barriers = new PoolAutoJoins(store.queries)
    journal.atomic(() => this.barriers.restore())
    this.capabilities = new PoolCapabilities(store.queries, here)
    journal.prune({ orphans: true })
    const restored = journal.current()
    if (restored) this.blocked = this.capabilities.blocker(restored.roster)
    const current = () => this.state.current()
    const authorized = (session: string, role: "owner" | "destination" | "surrender") => {
      const active = this.sessions.get(session)?.deref()
      if (!active?.authenticated || active.closed || !active.principal) return false
      if (role === "surrender" && (active.callerRevision ?? 0) < poolSurrenderSince) return false
      return (
        "owner" in active.principal || (role === "destination" && devices.approvalEligible(active))
      )
    }
    const send = (peer: string, input: LinkTunnelInput) => this.send(peer, input)
    const refresh = () => {
      this.views.changed()
      links.refreshPool()
    }
    this.reports = new PoolReports({
      here,
      paths: this.capabilities,
      session: (id) => this.memberSession(id),
      send,
      changed: refresh,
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
      signal: this.stop.signal,
      atomic: (fn) => journal.atomic(fn),
      context: (page) => {
        const work = journal.work(page.tx)
        if (!work || work.digest !== page.digest || work.revision > poolSurrenderSince)
          return undefined
        return this.handoff(work, page.by)
      },
      apply: (items, peers) => {
        const held = journal.current()?.roster
        const neighbours =
          held?.head?.slot === items[0]?.key.slot && held
            ? edgesOf(held).flatMap(({ a, b }) => (a === here ? [b] : b === here ? [a] : []))
            : []
        this.applyRevokes(
          items,
          neighbours.filter((id) => peers.includes(id)),
        )
      },
      send: (to, page) => this.route(to, page),
    })
    this.delivery = new PoolDelivery({
      devices,
      atomic: (work) => journal.atomic(work),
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
      changed: refresh,
    })
    this.admissions = new PoolAdmissions({
      here,
      current,
      authorized,
      send,
      enqueue,
      start,
      changed,
      // Only a live exchange can attest a direct edge. Each subsequent probe
      // verifies the remaining hops before the coordinator can start voting.
      capable: (snapshot) =>
        snapshot.hash === current().hash &&
        edgesOf(snapshot.roster).every(({ a, b }) => {
          const id = a === here ? b : b === here ? a : null
          return !id || this.exchange.supportsSurrender(id)
        }),
      retainedEdge: (id, edge) => {
        const link = store.links.find(id)
        return (
          !!link?.securePair && link.removedAt === undefined && credentialId(link.reach) === edge
        )
      },
      peer: (id) => this.peer(id),
      automatic: (peer) => this.automatic(peer),
      problem: (id, value) => {
        if (this.problems.get(id) === value) return
        if (value) {
          this.problems.set(id, value)
          const session = links.poolSession(id)
          if (session && value !== "update-relay") {
            const previous = this.attempts.get(id)
            clearTimeout(previous?.timer)
            const held: LinkAttempt = { session, version: journal.current()?.roster.version ?? "" }
            this.attempts.set(id, held)
            if (
              this.peer(id)?.redeemer === here &&
              value !== "link-again" &&
              value !== "sharing-settings"
            ) {
              // A remote change can clear a refusal without a new session.
              // Back off in case the issuer's nudge never arrives.
              const prior = previous?.refusal
              const delay =
                prior?.reason === value
                  ? Math.min(prior.delay * 2, 900_000)
                  : value === "admission-full" || value === "machines-off"
                    ? 15_000
                    : 90_000
              held.refusal = { reason: value, delay }
              this.retryLink(id, held, delay)
            }
          }
        } else this.problems.delete(id)
        this.changed()
      },
      candidate: (peer) => {
        const snapshot = current()
        const keys = snapshot.roster.head
          ? devices.surrenderingKeys(snapshot.roster.head.slot, store.tunnel.get()?.origin ?? null)
          : store.queries
              .all`SELECT id,public_key FROM devices WHERE public_key IS NOT NULL AND revoked_at IS NULL ORDER BY id`
        return {
          snapshot,
          candidate: this.state.candidate(peer.edge).member,
          phones: keys.length,
          fingerprint: digest(keys),
        }
      },
      propose: async (peer, request) => {
        const empty = unconfigured(request.joining, request.version)
        const destination = current()
        if (request.joining.id !== peer.runnerId) return conflict()
        if (!request.surrender && empty.hash !== request.before) return conflict()
        if (
          request.surrender &&
          (peer.revision < poolSurrenderSince ||
            (destination.roster.members.length === 1 && peer.redeemer !== peer.runnerId))
        )
          return conflict()
        // Compute the exact output from public candidate fields. Until both owners
        // approve, the losing input is represented only by its opaque commitment.
        const joining = request.surrender
          ? snapshotOf({
              ...empty.roster,
              members: [{ ...empty.roster.members[0]!, revision: poolSurrenderSince }],
            })
          : empty
        const plan = this.join(peer, request, joining, poolNonce())
        if (request.surrender) plan.proposal.before = [destination.hash, request.before].toSorted()
        return { tx: poolChangeId(), plan }
      },
      resolve: (peer, request, plan, joining) =>
        this.join(peer, request, joining, plan.after[0]!.roster.version),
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
      discard: (tx) => {
        if (this.closed) return
        if (!journal.work(tx)) journal.discard(tx)
      },
      candidate: (tx, output) => this.candidate(tx, output),
    })
    this.staging = new PoolStaging({
      here,
      journal,
      current,
      send,
      context: (tx) => {
        const probe = this.probes.get(tx)
        if (!probe || probe.support?.() === false) return undefined
        const { coordinator, tree, hashes, join } = probe
        return { coordinator, tree, hashes, ...(join && { join }) }
      },
      allowed: (peer, tx) => !!this.memberSession(peer) || this.admissions.canStage(peer, tx),
    })
    this.changes = new PoolChanges(journal, this.handoffs, {
      runner: here,
      send: (to, input) => this.route(to, input),
      validate: (peer, input) => this.validate(peer, input),
      validPath: (plan, tx) =>
        this.paths(plan.tree) && (!isSurrender(plan) || this.probes.get(tx)?.support?.() === true),
      context: (work, voter) => this.handoff(work, voter),
      abortDrained: (work) => {
        const { slot: inputSlot } = this.handoff(work, here)
        return !devices
          .pendingKeys()
          .some(({ input }) => input.key.kind === "revoke" && input.key.slot === inputSlot)
      },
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
      retain: (work) => this.routes.retain(work, this.peers(work)),
      fence: (work, uncertain) => this.fence(work, uncertain),
      apply: (work) => this.apply(work),
      resume: (work) => this.resume(work),
      progressed: (tx) => {
        if (!this.closed) {
          this.routes.kick(tx)
          this.prune()
        }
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
        work.revision <= poolSurrenderSince &&
        (work.phase === "aborted" || this.handoffs.complete(this.handoff(work, here))) &&
        !devices
          .pendingKeys()
          .some(
            ({ peer, input }) =>
              input.key.kind === "revoke" &&
              this.routes.retained(peer, work.tx).some((p) => p.slot === input.key.slot),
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
    if (options.adoption && links.runners().length) this.schedule()
  }

  private join(
    peer: AdmissionPeer,
    request: LinkTunnelPayload<"joinRequest">,
    joining: PoolSnapshot,
    version: string,
  ): PoolPlan {
    if (this.options.tunnel.sharing() !== "ready") return conflict()
    return joinPool({
      destination: this.state.current(),
      joining,
      version,
      edge: { a: this.here, b: peer.runnerId, edge: peer.edge },
      issuer: peer.issuer,
      redeemer: peer.redeemer,
      candidate: {
        ...joining.roster.members[0]!,
        member: request.member,
        hostKey: request.hostKey,
      },
      ...this.live(),
    })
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
    for (const [id, ref] of this.sessions) {
      const active = ref.deref()
      if (active === session) return id
      if (!active || active.closed) this.sessions.delete(id)
    }
    // A replacement handshake may reuse both the socket id and the shared
    // owner principal. Confirmation authority lasts for one handshake only.
    const token = poolNonce()
    this.sessions.set(token, new WeakRef(session))
    return token
  }

  endSession(session: Session, reason: "closed" | "replaced"): void {
    this.views.end(session, reason)
    for (const [id, ref] of this.sessions) {
      if (ref.deref() !== session) continue
      this.sessions.delete(id)
      // Wake other frontends even when the links and roster did not change.
      this.schedule()
      break
    }
  }

  private peer(id: string): AdmissionPeer | undefined {
    if (this.closed) return undefined
    const record = this.options.store.links.find(id)
    const session = this.options.links.poolSession(id)
    if (!record || record.removedAt !== undefined || !session) return undefined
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
    if (!work || work.phase !== "committed" || work.revision > poolSurrenderSince) return undefined
    return {
      edge: cut.edge,
      slot: cut.slot,
      member: cut.member,
      scope: work.proposal.action === "remove" && work.proposal.target === id ? "member" : "edge",
    }
  }

  private authorizedEdge(id: string, edge: string, recovery = false): boolean {
    if (this.closed) return false
    const { links, store } = this.options
    const session = recovery ? links.recoverySession(id) : links.poolSession(id)
    const record = store.links.find(id)
    return (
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
      if (!work || work.revision > poolSurrenderSince) continue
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
    const revisions: Record<string, number> = { [this.here]: poolSurrenderSince }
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

  // Bind each incident hop to the same live session from the first probe through
  // staging and voting. Every bridge repeats this check for its own children.
  private agreement(tree: readonly PoolRoute[], joinEdge: string): () => boolean {
    const hops = tree.flatMap(({ runnerId, parent, edge }) => {
      const id = parent === this.here ? runnerId : runnerId === this.here ? parent : null
      if (!id || !edge) return []
      const session = this.options.links.poolSession(id) ?? conflict()
      return [{ id, edge, session }]
    })
    return () =>
      hops.length > 0 &&
      hops.every(
        ({ id, edge, session }) =>
          session.revision >= poolSurrenderSince &&
          session.channel.open &&
          this.options.links.poolSession(id) === session &&
          this.authorizedEdge(id, edge) &&
          (edge === joinEdge || this.exchange.supportsSurrender(id)),
      )
  }

  private minimum(input: LinkTunnelInput): number {
    if (
      input.kind === "linkIntent" ||
      input.kind === "linkRetry" ||
      input.kind === "confirmJoin" ||
      (input.kind === "joinRequest" && input.linked) ||
      (input.kind === "preview" && input.attempt)
    )
      return poolLinkSince
    if (
      input.kind === "surrender" ||
      ("surrender" in input && input.surrender) ||
      (input.kind === "abort" && input.route?.surrender)
    )
      return poolSurrenderSince
    switch (input.kind) {
      case "commit":
      case "abort":
      case "status":
      case "handoff":
      case "receipt":
      case "release":
      case "prepare":
        return (
          this.options.journal.work(input.tx)?.revision ??
          this.options.journal.finished(input.tx)?.revision ??
          this.options.journal.rejected(input.tx)?.revision ??
          poolRecoverySince
        )
      default:
        return poolRecoverySince
    }
  }

  private async send(id: string, input: LinkTunnelInput): Promise<LinkTunnelAnswer> {
    if (this.closed) return missing
    const { links } = this.options
    const select = () =>
      links.poolSession(id) ?? (this.allowed(id, input) ? links.recoverySession(id) : undefined)
    const session = select()
    if (this.closed || !session || session.revision < this.minimum(input)) return missing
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

  private treeFor(input: Prepare, recovery?: PoolRoster): Probe {
    const { tx, coordinator, proposal, digest: claimed } = input
    if (
      !proposal.participants.includes(this.here) ||
      !proposal.participants.includes(input.to) ||
      proposalDigest(tx, coordinator, proposal) !== claimed
    )
      return conflict()
    const previous = this.probes.get(tx)
    if (previous && previous.digest !== claimed) return conflict()
    const current = recovery
      ? { roster: recovery, hash: digest(recovery) }
      : (this.options.journal.current() ?? conflict())
    if (!proposal.before.includes(current.hash)) return conflict()
    const joining = proposal.join?.joining
    const tree: PoolRoute[] = []
    const join = proposal.join
    if (joining === this.here) {
      if (!join || (!recovery && !this.admissions.canStage(coordinator, tx))) return forbidden()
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
      const base = { ...roster, members, edges }
      tree.push(
        ...(proposal.action === "remove"
          ? removalTree(base, coordinator, proposal.target ?? conflict())
          : routeTree(base, coordinator)),
      )
    }
    if (join) tree.push({ runnerId: join.joining, edge: join.edge, parent: coordinator })
    if (!recovery && !this.paths(tree)) return conflict()
    if (previous && !recovery && !!previous.support !== !!input.surrender) return conflict()
    const support = input.surrender
      ? (previous?.support ?? this.agreement(tree, join?.edge ?? conflict()))
      : undefined
    if (support && !support()) return conflict()
    if (
      previous &&
      (previous.version !== current.roster.version || digest(previous.tree) !== digest(tree))
    )
      return conflict()
    return {
      tree,
      coordinator,
      version: current.roster.version,
      hashes: [...proposal.before, ...proposal.after],
      digest: claimed,
      ...(support && { support }),
      ...(join && {
        join: {
          edge: join.edge,
          sponsor: coordinator,
          joining: join.joining,
          ...(support && { surrender: true }),
        },
      }),
    }
  }

  private async start(tx: string, plan: PoolPlan): Promise<void> {
    if (this.closed || this.starting) return conflict()
    this.starting = true
    try {
      await this.runChange(tx, plan)
    } finally {
      this.starting = false
      this.schedule()
    }
  }

  // Don't let a succeeding cut retire the losing coordinator's only path
  // to a voter that never prepared. Forget can always leave a broken pool.
  private abortPending(action: Prepare["proposal"]["action"]): boolean {
    if (action !== "remove" && action !== "split") return false
    const delivery = this.options.journal
      .outstanding()
      .find((w) => w.coordinator === this.here && w.phase === "aborted" && w.pending.length)
    if (!delivery) return false
    this.changes.kick(delivery.tx)
    return true
  }

  private async runChange(tx: string, plan: PoolPlan): Promise<void> {
    if (plan.proposal.action === "join" && this.options.tunnel.sharing() !== "ready")
      return conflict()
    if (this.abortPending(plan.proposal.action)) return conflict()
    const leaving = plan.proposal.action === "forget" && this.options.journal.locked()
    if (this.departed() && plan.proposal.action !== "forget") return conflict()
    if ((this.locked() && !leaving) || (plan.proposal.action === "join" && !this.options.adoption))
      return conflict()
    const input: Prepare = {
      kind: "prepare",
      tx,
      coordinator: this.here,
      to: this.here,
      proposal: plan.proposal,
      ...(isSurrender(plan) && { surrender: true }),
      digest: proposalDigest(tx, this.here, plan.proposal),
    }
    const probe = this.treeFor(input)
    this.probes.set(tx, probe)
    try {
      // Establish each branch before sending any snapshot across it. A probe cannot vote
      // until the receiver has checked the exact full input and output snapshots.
      const voters = plan.participants.filter((id) => id !== this.here)
      const offered = await Promise.all(voters.map((id) => this.route(id, { ...input, to: id })))
      if (this.closed) return conflict()
      if (
        plan.proposal.action === "edge" &&
        offered.some((a) => a.result === "outdated" || a.result === "insecure-link")
      )
        throw new EdgeRefusal()
      if (
        offered.some(
          (answer, i) =>
            answer.result !== "pending" ||
            answer.tx !== tx ||
            answer.by !== voters[i] ||
            answer.coordinator !== this.here ||
            answer.digest !== input.digest ||
            answer.version !== plan.before.find((s) => includes(s, voters[i]!))?.roster.version,
        ) ||
        !this.paths(plan.tree)
      )
        return conflict()
      await this.staging.stage(tx, plan)
      if (this.closed) return conflict()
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
      // close() releases undecided waiters. Their continuations can run after
      // the store closes. Recovery prunes orphaned snapshots on the next open.
      if (!this.closed) this.discardProbe(tx)
    }
  }

  private async route(
    to: string,
    input: LinkTunnelPayload<"prepare" | "commit" | "abort" | "status" | "handoff">,
    from?: string,
    fallback?: readonly PoolRoute[],
  ): Promise<LinkTunnelAnswer> {
    if (this.closed) return missing
    const work = this.options.journal.work(input.tx)
    const tree = work?.tree ?? this.probes.get(input.tx)?.tree ?? fallback
    if (!tree) return missing
    if (input.kind === "prepare" && input.surrender && !this.probes.get(input.tx)?.support?.())
      return outdated
    const next = nextHop(tree, this.here, to)
    const edge = tree.find(
      (r) =>
        (r.runnerId === next && r.parent === this.here) ||
        (r.parent === next && r.runnerId === this.here),
    )?.edge
    if (!next || next === from || !edge || !this.authorizedEdge(next, edge, true)) return missing
    const outgoing =
      input.kind === "abort" && work?.coordinator === this.here
        ? {
            ...input,
            route: {
              proposal: work.proposal,
              ...(work.revision === poolSurrenderSince && { surrender: true as const }),
              roster: this.changes.planOf(work).before.find((s) => includes(s, this.here))!.roster,
            },
          }
        : input
    const reply = await this.send(next, outgoing)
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
      if (!journal.work(input.tx) && this.options.tunnel.sharing() !== "ready") return conflict()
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
    if (uncertain) this.uncertain = work.tx
    this.options.tunnel.fence(uncertain)
    this.views.changed()
  }

  private apply(work: PoolWork): void {
    const { store, journal, devices } = this.options
    const plan = this.changes.planOf(work)
    const previous = journal.current() ?? conflict()
    if (previous.roster.version !== work.input) return conflict()
    const output = plan.after.find((s) => includes(s, this.here))
    const old = previous.roster.head?.slot
    const replacement = old !== output?.roster.head?.slot
    this.barriers.decision(plan.before, plan.after, plan.proposal.action)
    this.routes.retain(work, this.peers(work))
    if (old && replacement) {
      if (isSurrender(plan)) devices.surrenderKeys(old, store.tunnel.get()?.origin ?? null)
      else {
        devices.clearKeyBinding(old)
        devices.cleanupKeys(old)
      }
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
    void store.queries
      .run`DELETE FROM settings WHERE key GLOB 'pool.word.*' AND substr(key,11) NOT IN (SELECT member FROM tunnel_members)`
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
      const mode = this.options.tunnel.status().mode
      const owner =
        mode === "owner" ||
        (mode == null &&
          record.secret !== null &&
          record.secretRelay === (record.relay ?? this.options.relay ?? defaultRelay))
      if ((record.relay ?? this.options.relay ?? defaultRelay) !== defaultRelay)
        store.tunnel.set({ rebind: { from: old } })
      store.tunnel.rotate(owner, poolNonce())
    }
  }

  private resume(work: PoolWork): void {
    const { journal, tunnel, links, store } = this.options
    this.discardProbe(work.tx)
    if (this.uncertain === work.tx) this.uncertain = undefined
    this.removals.settled(work.tx)
    if (work.phase === "committed") {
      this.exchange.reset()
      this.admissions.invalidate(work.tx)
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
    this.prune()
  }

  private prune(): void {
    if (this.pruning || this.closed) return
    this.pruning = true
    queueMicrotask(() => {
      this.pruning = false
      if (!this.closed) this.options.journal.prune()
    })
  }

  private discardProbe(tx: string): void {
    clearTimeout(this.expiry.get(tx))
    this.expiry.delete(tx)
    this.probes.delete(tx)
    if (!this.options.journal.work(tx)) this.options.journal.discard(tx)
  }

  // A routed abort is only a hint. Ask for the coordinator's durable decision
  // outside the inbound handler. A lost reply leaves the vote untouched.
  private confirmAbort(
    id: string,
    edge: string,
    tree: readonly PoolRoute[],
    input: LinkTunnelPayload<"abort">,
    version: string,
    revision: number,
  ): void {
    const { links, journal } = this.options
    const { tx, coordinator, digest: claimed } = input
    if (this.confirming.has(tx) || this.confirming.size >= 128) return
    const session = links.recoverySession(id)
    this.confirming.add(tx)
    void Promise.resolve()
      .then(async () => {
        if (this.closed || !session || links.recoverySession(id) !== session) return
        const answer = await this.route(
          coordinator,
          { kind: "status", tx, coordinator, to: coordinator, digest: claimed },
          undefined,
          tree,
        )
        if (
          this.closed ||
          links.recoverySession(id) !== session ||
          !this.authorizedEdge(id, edge, true) ||
          answer.result !== "aborted" ||
          answer.by !== coordinator ||
          answer.version !== version ||
          answer.tx !== tx ||
          answer.digest !== claimed ||
          answer.coordinator !== coordinator
        )
          return
        const work = journal.work(tx)
        if (
          work &&
          (work.digest !== claimed ||
            work.coordinator !== coordinator ||
            (work.metadata.leftForForget !== true &&
              work.input !== journal.current()?.roster.version))
        )
          return
        if (journal.finished(tx)) return
        this.changes.receive(id, input, revision)
        this.discardProbe(tx)
      })
      .catch(() => this.changed())
      .finally(() => this.confirming.delete(tx))
  }

  private remember(tx: string, probe: Probe): boolean {
    if (this.probes.has(tx)) return true
    if (this.probes.size >= 128) return false
    this.probes.set(tx, probe)
    clearTimeout(this.expiry.get(tx))
    this.expiry.set(
      tx,
      setTimeout(() => {
        if (!this.closed) this.discardProbe(tx)
      }, 75_000).unref(),
    )
    return true
  }

  private async change(
    id: string,
    input: LinkTunnelPayload<"prepare" | "commit" | "abort" | "status">,
  ): Promise<LinkTunnelAnswer> {
    const { journal } = this.options
    const { tx, coordinator, digest: claimed, to } = input
    const work = journal.work(tx)
    const finished = !work ? journal.finished(tx) : undefined
    const probe = this.probes.get(tx)
    const rejected = !work && !finished ? journal.rejected(tx) : undefined
    const held = work ?? finished ?? probe ?? rejected
    if (held && (held.digest !== claimed || held.coordinator !== coordinator))
      return { result: "conflict" }
    if ((work?.revision ?? finished?.revision ?? rejected?.revision ?? 0) > poolSurrenderSince)
      return outdated
    if (input.kind === "prepare" && proposalDigest(tx, coordinator, input.proposal) !== claimed)
      return { result: "conflict" }
    if (finished) {
      if (
        !finished.routes.some(
          (r) =>
            r.runnerId === id &&
            this.authorizedEdge(id, r.edge, true) &&
            (input.kind === "status" ? r.child : r.parent),
        )
      )
        return forbidden()
      if (
        (input.kind === "abort" && finished.phase !== "aborted") ||
        (input.kind === "commit" && finished.phase !== "committed")
      )
        return { result: "conflict" }
      if (to !== this.here) {
        // An intermediate may drain and compact before a never-prepared leaf
        // answers the coordinator. Forward only along the saved branch.
        if (finished.phase !== "aborted") return forbidden()
        let next: string | undefined
        if (input.kind === "status" && to === coordinator)
          next = finished.routes.find((r) => r.parent)?.runnerId
        else if (input.kind === "abort" && input.route) {
          const { tree } = this.treeFor(
            { ...input, kind: "prepare", proposal: input.route.proposal },
            input.route.roster,
          )
          next = nextHop(tree, this.here, to)
          if (
            !tree.some(
              (r) =>
                r.runnerId === next &&
                r.parent === this.here &&
                finished.routes.some(
                  (saved) => saved.child && saved.runnerId === next && saved.edge === r.edge,
                ),
            )
          )
            return forbidden()
        }
        const outgoing = finished.routes.find((r) => r.runnerId === next)
        if (
          !outgoing ||
          outgoing.runnerId === id ||
          !this.authorizedEdge(outgoing.runnerId, outgoing.edge)
        )
          return forbidden()
        const reply = await this.send(outgoing.runnerId, input)
        return reply.by === to &&
          reply.coordinator === coordinator &&
          reply.tx === tx &&
          reply.digest === claimed &&
          this.authorizedEdge(outgoing.runnerId, outgoing.edge)
          ? reply
          : missing
      }
      return {
        result: finished.phase,
        tx,
        coordinator,
        digest: claimed,
        by: this.here,
        version: finished.input,
        ...(finished.revokes && { revokes: finished.revokes }),
        ...(finished.handoff !== undefined && { handoff: finished.handoff }),
      }
    }
    let bound = probe
    if (!work && input.kind === "prepare") {
      if (journal.rejected(tx)) return { result: "conflict" }
      if (
        (input.proposal.action === "edge" || input.proposal.action === "join") &&
        (!this.options.adoption || !this.options.enabled())
      )
        return outdated
      if (input.proposal.action === "join" && this.options.tunnel.sharing() !== "ready")
        return {
          result: this.options.tunnel.sharing() === "update-relay" ? "update-relay" : "pending",
        }
      bound = this.treeFor(input)
      if (nextHop(bound.tree, this.here, coordinator) !== id || !this.paths(bound.tree))
        return forbidden()
      if (!this.remember(tx, bound)) return { result: "full" }
      if (to === this.here && !bound.hashes.every((hash) => journal.snapshot(tx, hash)))
        return {
          result: "pending",
          tx,
          coordinator,
          by: this.here,
          digest: claimed,
          version: bound.version,
        }
    }
    if (
      !work &&
      input.kind === "prepare" &&
      to === this.here &&
      this.abortPending(input.proposal.action)
    )
      return missing
    // A restart can erase a probe before the first vote. The supplied public
    // input may reconstruct that exact rejection route, never authorize a vote.
    if (!work && !bound && input.kind === "abort" && input.route) {
      const { proposal, roster } = input.route
      if (!this.memberSession(id) && !(proposal.join?.joining === this.here && id === coordinator))
        return forbidden()
      bound = this.treeFor({ ...input, kind: "prepare", proposal }, roster)
    }
    const tree = work?.tree ?? bound?.tree
    if (!tree) {
      if (
        to !== this.here ||
        !this.memberSession(id) ||
        !(
          (input.kind === "status" && coordinator === this.here) ||
          (input.kind === "abort" && coordinator === id)
        )
      )
        return forbidden()
      return this.changes.receive(id, input)
    }
    const local = tree.find((r) => r.runnerId === this.here)
    const parent = local?.parent === id
    const edge = parent
      ? local.edge
      : tree.find((r) => r.runnerId === id && r.parent === this.here)?.edge
    if (!edge || !this.authorizedEdge(id, edge, true)) return forbidden()
    if (input.kind === "status" ? (to === coordinator ? parent : !parent) : !parent)
      return forbidden()
    if (to !== this.here) {
      // Retain a short-lived return path for a descendant's status question.
      if (!work && !probe && bound && !this.remember(tx, bound)) return { result: "full" }
      return this.route(to, input, id, tree)
    }
    if (
      work &&
      (input.kind === "commit" || input.kind === "abort") &&
      work.phase !== "committed" &&
      work.phase !== "aborted" &&
      work.metadata.leftForForget !== true &&
      work.input !== journal.current()?.roster.version
    )
      return { result: "conflict" }
    const revision =
      bound?.support || (input.kind === "abort" && input.route?.surrender)
        ? poolSurrenderSince
        : poolRecoverySince
    if (
      input.kind === "abort" &&
      coordinator !== id &&
      !journal.rejected(tx) &&
      work?.phase !== "aborted" &&
      work?.phase !== "committed"
    ) {
      const version = work
        ? this.changes.planOf(work).before.find((s) => includes(s, coordinator))?.roster.version
        : bound?.version
      if (!version) return forbidden()
      this.confirmAbort(id, edge, tree, input, version, revision)
      return missing
    }
    const answer = this.changes.receive(id, input, revision)
    if (answer.result === "conflict" && answer.held) {
      // The older coordinator can retry this same proposal when the lock clears.
      // Its staged snapshots expire on the original deadline.
      this.probes.delete(tx)
    } else if (
      answer.result === "conflict" ||
      answer.result === "unknown" ||
      answer.result === "outdated" ||
      answer.result === "full"
    )
      this.discardProbe(tx)
    return answer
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

  /** A retired bridge can still be the only path between old peers.
   * Record and queue together, before acknowledging. The journal's first
   * (slot, device) insertion prevents a replay from reviving a drained row.
   * Delivery rechecks the exact credential on each live recovery session. */
  private applyRevokes(
    items: readonly PoolDeviceRevoke[],
    neighbours: readonly string[],
    source?: string,
  ): void {
    const { devices, store, journal } = this.options
    const oldSlot = items[0]?.key.slot
    if (!oldSlot) return
    if (oldSlot === journal.current()?.roster.head?.slot) {
      devices.applyRevokes(items, neighbours)
      return
    }
    const rows = store.queries.all`
      SELECT DISTINCT r.peer,r.edge FROM tunnel_routes r JOIN tunnel_work w ON w.tx=r.tx
      WHERE r.slot=${oldSlot} AND json_extract(r.payload,'$.released')=0
        AND w.required_revision<=${poolSurrenderSince}`
    const peers = new Set<string>()
    for (const row of rows) {
      const id = String(row.peer)
      if (id === source) continue
      const link = store.links.find(id)
      if (link && link.removedAt === undefined && credentialId(link.reach) === row.edge)
        peers.add(id)
    }
    const fresh: PoolDeviceRevoke[] = []
    const known: PoolDeviceRevoke[] = []
    for (const item of items) {
      const saved = store.queries
        .get`SELECT 1 FROM tunnel_revokes WHERE slot=${oldSlot} AND id=${item.device.id}`
      // The legacy device envelope requires a label. Never relay the private name.
      const revoke = { ...item, device: { id: item.device.id, name: "Phone" } }
      if (saved) known.push(revoke)
      else fresh.push(revoke)
    }
    if (known.length) devices.applyRevokes(known, [])
    if (fresh.length) {
      devices.applyRevokes(fresh, [...peers])
      journal.afterCommit(() => this.schedule())
    }
  }

  key(session: Session, input: PoolDeviceInput) {
    const id = this.verified(session)
    readPoolDevice(input)
    if (!this.keySession(id, input)) return forbidden()
    if (!this.memberSession(id) || this.state.devicePool()?.slot !== input.key.slot) {
      if (input.key.kind !== "revoke") return forbidden()
      const pool = this.state.devicePool()
      this.options.journal.atomic(() =>
        this.applyRevokes(
          [poolDeviceRevoke.parse(input)],
          pool?.slot === input.key.slot ? pool.neighbours.filter((p) => p !== id) : [],
          id,
        ),
      )
      return { credential: null, keyResult: "revoked" } as const
    }
    this.options.devices.revokeFor({ runner: id, device: input.device.id })
    return this.delivery.receive(id, input)
  }

  private machinesOff(
    id: string,
    input: LinkTunnelPayload<"linkIntent" | "joinRequest">,
  ): LinkTunnelAnswer {
    const session = this.options.links.poolSession(id)
    // Revision 54 treats unknown refusals as conflicts. Keep its normal pending retry.
    if (!session || session.revision < poolStatusSince) return missing
    const peer = this.peer(id)
    if (
      peer?.securePair &&
      peer.issuer === this.here &&
      input.issuer === peer.issuer &&
      input.redeemer === peer.redeemer &&
      input.edge === peer.edge
    )
      this.refusedWhileOff.set(session, peer.edge)
    return { result: "machines-off" }
  }

  async receive(session: Session, input: LinkTunnelInput): Promise<LinkTunnelAnswer> {
    const { journal, links } = this.options
    if (this.closed || !links.recoverySessionOn(session)) return { result: "insecure-link" }
    if (
      !this.options.adoption &&
      !this.shared() &&
      !(
        "tx" in input &&
        (journal.work(input.tx) || journal.finished(input.tx) || journal.rejected(input.tx))
      ) &&
      !journal.outstanding().length &&
      !links.restricted(session)
    )
      return outdated
    const id = this.verified(session)
    if ((links.recoverySession(id)?.revision ?? 0) < this.minimum(input)) return outdated
    if (
      links.restricted(session) &&
      !this.allowed(id, input) &&
      input.kind !== "receipt" &&
      input.kind !== "release"
    )
      return forbidden()
    try {
      if (input.kind === "linkRetry") {
        // This is a hint to repeat our own negotiation on the same live
        // credential. It carries no authorization or membership data.
        const peer = this.peer(id)
        if (
          !peer?.securePair ||
          peer.edge !== input.edge ||
          peer.issuer !== id ||
          peer.redeemer !== this.here
        )
          return forbidden()
        const attempt = this.attempts.get(id)
        if (
          !attempt?.refusal ||
          !this.problems.has(id) ||
          attempt.session !== links.poolSession(id) ||
          !this.automatic(peer)
        )
          return { result: "stale" }
        clearTimeout(attempt.timer)
        attempt.due = true
        this.schedule()
        return { result: "kept" }
      }
      if (isAdmissionInput(input)) {
        const linked =
          input.kind === "linkIntent" || (input.kind === "joinRequest" && input.linked)
            ? input
            : undefined
        if (linked && this.options.adoption && !this.options.enabled())
          return this.machinesOff(id, linked)
        if (linked && this.options.adoption && this.locked()) return missing
        if (!this.options.adoption || !this.options.enabled() || this.locked()) return outdated
        if (linked && this.barriers.unreadable) return { result: "sharing-settings" }
        if (input.kind !== "withdrawAdmission" && input.kind !== "admissionDecision") {
          if (
            input.kind === "linkIntent" ||
            input.kind === "askJoin" ||
            input.kind === "joinRequest"
          )
            await this.options.tunnel.checkSharing()
          if (
            !links.recoverySessionOn(session) ||
            links.restricted(session) ||
            this.verified(session) !== id
          )
            return { result: "insecure-link" }
          if (linked && !this.options.enabled()) return this.machinesOff(id, linked)
          if (!this.options.adoption || !this.options.enabled() || this.locked()) return outdated
          const sharing = this.options.tunnel.sharing()
          if (sharing !== "ready")
            return { result: sharing === "update-relay" ? "update-relay" : "pending" }
        }
        return this.admissions.receive(id, input)
      }
      if ((input.kind === "offer" || input.kind === "drop") && !this.memberSession(id)) {
        if (!this.options.adoption || !this.options.enabled() || this.locked()) return outdated
        const page = this.admissions.surrenderPage(id, input)
        if (page) return page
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
          if (!work || work.revision > poolSurrenderSince) return missing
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
          if (!peer) {
            const record = this.options.store.links.find(id)
            const edge = record && credentialId(record.reach)
            if (
              edge &&
              this.authorizedEdge(id, edge, true) &&
              journal.replay(input.tx, id, edge, input)
            )
              return { result: "kept" }
            return forbidden()
          }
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
      .get`SELECT 1 FROM tunnel_work w WHERE w.required_revision>${poolSurrenderSince}
      AND (w.decision IS NULL OR json_array_length(w.pending,'$.runners')>0 OR json_extract(w.graph,'$.metadata.leftForForget')=1
      OR EXISTS(SELECT 1 FROM tunnel_routes r WHERE r.tx=w.tx AND json_extract(r.payload,'$.released')=0)) LIMIT 1`
  }
  updateRequired(): string | undefined {
    if (this.newer()) return "Update Novadeck to finish joining."
    if (this.departed()) return "Run Forget paired devices again to finish leaving the old pool."
    if (this.blocked) return "Update Novadeck on " + this.blocked.name + " to resume phone access."
    return undefined
  }
  canForget(): boolean {
    return !this.shared() && !this.fenced()
  }
  multiple(): boolean {
    return (this.options.journal.current()?.roster.members.length ?? 0) > 1
  }
  private departed(): boolean {
    const current = this.options.journal.current()
    return (
      !!current &&
      this.options.journal
        .outstanding()
        .some(
          (work) => work.metadata.leftForForget === true && work.input === current.roster.version,
        )
    )
  }
  canHost(): boolean {
    if (this.closed || this.blocked || this.newer() || this.departed()) return false
    const snapshot = this.options.journal.current()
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
    if (!work || work.revision > poolSurrenderSince) return undefined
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

  /** Indirect machines have no ordinary link row. Keep their local display
   * words under the membership id, outside the roster used for votes. */
  private words(roster: PoolRoster): Map<string, string> {
    const { queries } = this.options.store
    const saved = queries.all`SELECT key,value FROM settings WHERE key GLOB 'pool.word.*'`
    const words = new Map(saved.map(({ key, value }) => [String(key), String(value)]))
    return new Map(
      roster.members.flatMap((m) => {
        const word = words.get("pool.word." + m.member)
        return word ? [[m.runnerId, word] as const] : []
      }),
    )
  }

  rename(session: Session, id: string, word: string): Machine {
    const { links, journal, store } = this.options
    if ((session.callerRevision ?? 0) < poolLinkSince || links.runners().includes(id))
      return links.rename(id, word)
    const view = this.views.read(session)
    const row = view.members.find((m) => m.runner.id === id)
    const roster = journal.current()?.roster
    const member = roster?.members.find((m) => m.runnerId === id)
    if (!row?.through || !roster?.head || !member)
      throw new DomainError("NOT_FOUND", "This runner isn't linked to that machine.")
    const next = projectWord(word)
    if (!next) throw new DomainError("CONFLICT", "A machine's word needs a letter or a digit.")
    if (
      store.links.words().has(next) ||
      view.members.some((m) => m.runner.id !== id && projectWord(m.runner.name) === next)
    )
      throw new DomainError("CONFLICT", `Another machine here goes by "${next}".`)
    const key = "pool.word." + member.member
    void store.queries
      .run`INSERT INTO settings (key,value) VALUES (${key},${next}) ON CONFLICT(key) DO UPDATE SET value=excluded.value`
    this.views.changed()
    return {
      id,
      name: member.name,
      word: next,
      url: null,
      since: roster.head.born,
      state: row.pool === "ready" ? "connected" : "unreachable",
      pool: row.pool,
    }
  }

  /** Read committed state only. Starting a preview, materializing a roster or
   * marking an approval as seen must always take an explicit call. */
  private snapshot(owner: boolean, revision: number): PoolView {
    const linked = revision >= poolLinkSince
    const { self, journal, store, tunnel } = this.options
    const current = journal.current()
    const roster = current?.roster
    const direct = new Set(
      roster
        ? edgesOf(roster).flatMap(({ a, b }) => (a === self.id ? [b] : b === self.id ? [a] : []))
        : [],
    )
    const words = linked && roster ? this.words(roster) : undefined
    const reachable =
      revision >= poolStatusSince &&
      current?.roster.head &&
      direct.size + 1 < current.roster.members.length
        ? new Set(this.removals.reachable(current))
        : undefined
    const blocking = this.newer() ? self : this.blocked
    const locked = blocking === undefined && !!journal.locked()
    const member = (runner: RunnerRef): PoolView["members"][number] => {
      const hop =
        linked && roster && !direct.has(runner.id) && runner.id !== self.id
          ? this.capabilities.branch(roster, runner.id).parent
          : undefined
      const word = hop && words?.get(runner.id)
      const row = {
        runner: word ? { ...runner, name: word } : runner,
        direct: direct.has(runner.id),
        ...(hop && {
          through: hop,
          ...(reachable && !reachable.has(runner.id) && { away: true as const }),
        }),
      }
      if (blocking) return { ...row, pool: "outdated", blocking }
      if (locked) return { ...row, pool: "pending" }
      if (runner.id === self.id) return { ...row, pool: tunnel.hosting() }
      if (!roster) return { ...row, pool: "pending" }
      if (row.direct) return { ...row, pool: this.peerStatus(runner.id, roster) }
      // A reported host is reachable only through its verified branch in this roster.
      const parent = hop ?? this.capabilities.branch(roster, runner.id).parent
      const hosting = this.reports.get(roster, runner.id) ?? "pending"
      const ready = hosting !== "ready" || (parent && this.exchange.ready(parent))
      return { ...row, pool: ready ? hosting : "pending" }
    }
    // A configured founder can predate the first pool write. Give that singleton
    // a stable display version without allocating a roster or persisting any keys.
    const founder = !current ? store.tunnel.get() : undefined
    const initial = founder?.founder && store.tunnel.metadata()?.born != null ? slot(founder) : null
    return displayPool({
      self,
      slot: roster?.head?.slot ?? initial,
      version: roster?.head
        ? roster.version
        : initial &&
          Buffer.from(digest(["singleton", initial]), "base64url")
            .subarray(0, 16)
            .toString("base64url"),
      members: roster?.head
        ? roster.members.map(({ runnerId, name }) => member({ id: runnerId, name }))
        : initial
          ? [member(self)]
          : [],
      ...(owner &&
        linked &&
        this.options.adoption && { confirmations: this.admissions.confirmations() }),
      ...this.admissions.view(owner, (id) => store.links.find(id)?.name ?? id, current),
      ...poolOutcomes(store.queries, journal, self.id, this.uncertain),
    })
  }

  private status(id: string): Pick<Machine, "pool" | "poolProblem" | "blocking" | "machinesOff"> {
    if (this.newer()) return { pool: "outdated", blocking: this.options.self }
    if (!this.options.adoption && !this.shared()) return {}
    if (this.blocked) return { pool: "outdated", blocking: this.blocked }
    const roster = this.options.journal.current()?.roster
    const candidate = this.options.adoption && !roster?.members.some((m) => m.runnerId === id)
    if (candidate) {
      const record = this.options.store.links.find(id)
      if (record?.securePair && this.barriers.unreadable)
        return { pool: "conflict", poolProblem: "sharing-settings", blocking: this.options.self }
      if (
        this.cut(id) ||
        (record?.securePair && !this.barriers.allowed(id, credentialId(record.reach)))
      )
        return { pool: "conflict", poolProblem: "link-again" }
    }
    const pool = this.peerStatus(id, roster)
    if (candidate && pool === "pending") {
      const problem = this.problems.get(id)
      if (problem === "machines-off") return { pool, machinesOff: true }
      if (problem === "sharing-settings") {
        const name = this.options.store.links.find(id)?.name ?? id
        return { pool: "conflict", poolProblem: problem, blocking: { id, name } }
      }
      if (problem === "link-again" || problem === "member-limit" || problem === "admission-full")
        return { pool: "conflict", poolProblem: problem }
      if (problem) return { pool: problem }
    }
    if (pool === "pending" && roster && !roster.members.some((member) => member.runnerId === id)) {
      // A new admission needs the destination tree. Show the first known
      // unavailable branch while a member is away instead of prompting again.
      const waiting = roster.members.find(
        (member) =>
          member.runnerId !== this.here &&
          this.capabilities.branch(roster, member.runnerId).parent === member.runnerId &&
          !this.memberSession(member.runnerId),
      )
      if (waiting) return { pool, blocking: { id: waiting.runnerId, name: waiting.name } }
    }
    return { pool }
  }

  private peerStatus(id: string, roster?: PoolRoster): NonNullable<Machine["pool"]> {
    const session = this.options.links.session(id)
    if (!session) return "pending"
    if (!this.peer(id)?.securePair) return "insecure-link"
    if (session.revision < poolRecoverySince || this.retries.get(id)?.refused) return "outdated"
    if (this.options.adoption && !roster?.members.some((m) => m.runnerId === id)) {
      if (session.revision < poolLinkSince) return "outdated"
      return this.options.tunnel.sharing() === "update-relay" ? "update-relay" : "pending"
    }
    const hosting = roster && this.reports.get(roster, id)
    if (hosting === "slot-full" || hosting === "update-relay") return hosting
    return hosting === "ready" && this.exchange.ready(id) ? "ready" : "pending"
  }

  private changed(): void {
    if (this.closed) return
    this.views.changed()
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
    for (const [id, retry] of this.retries) {
      if (
        !includes(base, id) ||
        this.options.links.poolSession(id) !== retry.session ||
        this.memberSession(id)
      ) {
        clearTimeout(retry.timer)
        this.retries.delete(id)
      }
    }
    if (
      this.addingEdge ||
      this.starting ||
      this.departed() ||
      this.locked() ||
      !this.options.adoption ||
      !this.options.enabled()
    )
      return
    for (const { runnerId: id } of base.roster.members) {
      if (id <= this.here || this.memberSession(id)) continue
      const peer = this.peer(id)
      if (!peer || peer.revision < poolRecoverySince) continue
      const session = this.options.links.poolSession(id)
      const held = this.retries.get(id)
      if (!session || held?.timer || held?.refused || (held?.attempts ?? 0) >= 4) continue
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
        .catch((error: unknown) => {
          if (this.closed || this.options.links.poolSession(id) !== session) return
          const attempts = (held?.attempts ?? 0) + 1
          const refused = error instanceof EdgeRefusal
          this.retries.set(id, {
            session,
            attempts,
            refused,
            ...(!refused &&
              attempts < 4 && {
                timer: setTimeout(
                  () => {
                    if (this.closed || this.retries.get(id)?.session !== session) return
                    this.retries.set(id, { session, attempts })
                    this.schedule()
                  },
                  15_000 * 2 ** (attempts - 1),
                ).unref(),
              }),
          })
          if (refused) this.changed()
        })
        .finally(() => {
          this.addingEdge = false
          this.schedule()
        })
      return
    }
  }

  private automatic(peer: AdmissionPeer): boolean {
    return this.options.tunnel.sharing() === "ready" && this.linkAllowed(peer)
  }

  private linkAllowed(peer: AdmissionPeer): boolean {
    return (
      this.options.adoption &&
      this.options.enabled() &&
      !this.closed &&
      !this.departed() &&
      !this.cut(peer.runnerId) &&
      this.barriers.allowed(peer.runnerId, peer.edge)
    )
  }

  private retryLink(id: string, attempt: LinkAttempt, delay: number): void {
    attempt.timer = setTimeout(() => {
      if (this.attempts.get(id) !== attempt) return
      attempt.due = true
      this.schedule()
    }, delay).unref()
  }

  /** One negotiation per current link. Retry lost requests, stale previews
   * and peers that were not yet ready when the link came up. */
  private connectLinks(base: PoolSnapshot | undefined): void {
    if (!this.options.adoption) return
    const { links } = this.options
    const version = base?.roster.version ?? ""
    for (const [id, retry] of this.attempts) {
      const sameSession = links.poolSession(id) === retry.session
      const member = base && includes(base, id)
      if (sameSession && !member && retry.version !== version && this.problems.has(id)) {
        const peer = this.peer(id)
        if (
          peer?.issuer === this.here &&
          peer.securePair &&
          peer.revision >= poolLinkSince &&
          this.automatic(peer)
        )
          void this.send(id, { kind: "linkRetry", edge: peer.edge })
      }
      if (!sameSession || retry.version !== version || member) {
        clearTimeout(retry.timer)
        this.attempts.delete(id)
        this.problems.delete(id)
      }
    }
    if (this.locked() || this.starting || this.blocked || !this.options.enabled()) return
    for (const id of links.runners()) {
      if (base && includes(base, id)) continue
      const session = links.poolSession(id)
      if (!session) continue
      // Turning Machines back on can leave both the connection and the roster unchanged.
      const refused = this.refusedWhileOff.get(session)
      if (refused) {
        this.refusedWhileOff.delete(session)
        const peer = this.peer(id)
        if (
          peer?.securePair &&
          peer.issuer === this.here &&
          peer.edge === refused &&
          this.linkAllowed(peer)
        )
          void this.send(id, { kind: "linkRetry", edge: refused })
      }
      const previous = this.attempts.get(id)
      if (previous && !previous.due) continue
      const peer = this.peer(id)
      if (!peer || !peer.securePair || peer.revision < poolLinkSince || !this.linkAllowed(peer))
        continue
      const attempt: LinkAttempt = {
        session,
        version,
        ...(previous?.refusal && { refusal: previous.refusal }),
      }
      this.attempts.set(id, attempt)
      this.retryLink(id, attempt, 15_000)
      if (this.problems.delete(id)) this.changed()
      void this.options.tunnel
        .checkSharing()
        .then(() => {
          if (this.attempts.get(id) !== attempt || links.poolSession(id) !== session) return
          if (
            this.options.tunnel.sharing() === "update-relay" ||
            (peer.redeemer !== this.here && this.options.tunnel.sharing() === "ready")
          )
            clearTimeout(attempt.timer)
          if (peer.redeemer === this.here && this.automatic(peer))
            return this.admissions.connect(id)
        })
        .catch(() => this.views.changed())
    }
  }

  hostingChanged(): void {
    const sharing = this.options.tunnel.sharing()
    if (sharing !== this.sharing) {
      this.sharing = sharing
      for (const [id, attempt] of this.attempts) {
        clearTimeout(attempt.timer)
        this.problems.delete(id)
      }
      this.attempts.clear()
    }
    this.views.changed()
    if (!this.closed && (this.shared() || this.options.adoption)) this.schedule()
  }

  private schedule(): void {
    if (this.scheduled || this.closed) return
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      if (this.closed) return
      this.admissions.reconcile()
      this.removals.reconcile()
      const current = this.options.journal.current()
      if (this.gate()) this.changed()
      this.views.changed()
      const peers = new Set([
        ...this.options.links.runners(),
        ...this.options.devices.pendingKeys().map((row) => row.peer),
      ])
      for (const id of this.deliverySessions.keys())
        if (!peers.has(id)) this.deliverySessions.delete(id)
      for (const id of peers) {
        const session = this.options.links.recoverySession(id)
        if (!session) this.deliverySessions.delete(id)
        else if (this.deliverySessions.get(id) !== session) {
          this.deliverySessions.set(id, session)
          void this.delivery.reconnect(id)
        }
      }
      void this.delivery.flush()
      this.routes.recover()
      for (const work of this.options.journal.outstanding()) {
        if (work.revision <= poolSurrenderSince) this.changes.kick(work.tx)
      }
      this.connectLinks(current)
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
    return this.options.devices.isPoolKey(id)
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

  async forget(session: Session): Promise<{ phones: number; shared?: true }> {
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
    if (plan.away.length || plan.excluded.length) {
      if ((session.callerRevision ?? 0) < poolRecoverySince)
        throw new DomainError("CONFLICT", "Update Novadeck to choose which machines keep access.")
      return conflict()
    }
    await this.removals.prepareAll(caller, plan.tx)
    const result = await this.removals.forgetPool(caller, plan.tx)
    return plan.keep.length > 1 && (session.callerRevision ?? 0) >= poolStatusSince
      ? { ...result, shared: true }
      : result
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
    if (!work || work.phase !== "committed" || work.revision > poolSurrenderSince)
      return forbidden()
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
    this.admissions.dispose()
    this.views.close()
    this.unsubscribe()
    this.stop.abort()
    for (const timer of this.expiry.values()) clearTimeout(timer)
    for (const retry of this.retries.values()) clearTimeout(retry.timer)
    this.expiry.clear()
    this.retries.clear()
    for (const attempt of this.attempts.values()) clearTimeout(attempt.timer)
    this.attempts.clear()
    this.probes.clear()
    this.deliverySessions.clear()
    this.exchange.close()
    this.reports.close()
    this.changes.close()
    this.routes.close()
    this.delivery.close()
    this.removals.close()
    this.sessions.clear()
  }
}

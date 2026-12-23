import {
  linkTunnelInput,
  poolAdmissionRequest,
  poolSurrenderSince,
  poolLinkSince,
  type PoolLinkPlan,
  type LinkTunnelAnswer,
  type LinkTunnelInput,
  type PoolAdmission,
  type PoolAdmissionRequest,
  type PoolJoinPlan,
  type PoolMember,
  type PoolView,
} from "@novadeck/protocol"

import { DomainError } from "../errors.js"
import {
  checkSnapshot,
  digest,
  dropHash,
  joinPool,
  PoolGraphError,
  proposalDigest,
  requireCapability,
  routeTree,
  snapshotOf,
  type PoolPlan,
  type PoolRoute,
  type PoolSnapshot,
} from "./graph.js"
import { poolNonce } from "./state.js"
import {
  SurrenderPages,
  verifySurrenderPlan,
  verifySurrenderPreview,
  type SurrenderPage,
} from "./surrender.js"

type Payload<Kind extends LinkTunnelInput["kind"]> = Extract<LinkTunnelInput, { kind: Kind }>
type JoinRequest = Payload<"joinRequest">
type Decision = Payload<"admissionDecision">
export type AdmissionInput = Payload<
  | "linkIntent"
  | "confirmJoin"
  | "askJoin"
  | "joinRequest"
  | "preview"
  | "joinConsent"
  | "admission"
  | "admissionDecision"
  | "withdrawAdmission"
  | "surrender"
>
export type AdmissionSend = AdmissionInput | SurrenderPage

export const isAdmissionInput = (input: LinkTunnelInput): input is AdmissionInput =>
  [
    "linkIntent",
    "confirmJoin",
    "askJoin",
    "joinRequest",
    "preview",
    "joinConsent",
    "admission",
    "admissionDecision",
    "withdrawAdmission",
    "surrender",
  ].includes(input.kind)

/** Evidence from the current authenticated credential and both greetings, never an advertised URL. */
export type AdmissionPeer = {
  readonly runnerId: string
  readonly edge: string
  readonly issuer: string
  readonly redeemer: string
  readonly revision: number
  readonly securePair: boolean
  readonly verifiedWss: boolean
  readonly greeted: boolean
  readonly active: boolean
}

export type JoinCandidate = {
  readonly snapshot: PoolSnapshot
  readonly candidate: PoolMember
  readonly phones: number
  /** Local affected-key set identity. This value never crosses a link. */
  readonly fingerprint: string
}

export type LinkProblem =
  | "merge-required"
  | "admission-full"
  | "member-limit"
  | "link-again"
  | "sharing-settings"
  | "machines-off"
  | "conflict"
  | "outdated"
  | "update-relay"

export type AdmissionOptions = {
  readonly here: string
  readonly current: () => PoolSnapshot
  readonly peer: (id: string) => AdmissionPeer | undefined
  /** A reconnect can lose the session without changing a frozen tree edge. */
  readonly automatic?: (peer: AdmissionPeer) => boolean
  readonly problem?: (id: string, problem: LinkProblem | undefined) => void
  readonly retainedEdge?: (id: string, edge: string) => boolean
  /** Checks the current principal and active direct-device provenance. */
  readonly authorized: (session: string, role: "owner" | "destination" | "surrender") => boolean
  /** Returns the same staged public candidate on retries; changes invalidate the old preview. */
  readonly candidate: (peer: AdmissionPeer) => JoinCandidate
  readonly propose: (
    peer: AdmissionPeer,
    request: JoinRequest,
  ) => Promise<{ readonly tx: string; readonly plan: PoolPlan }>
  /** Live revision-53 announcements on the exact committed input and its paths. */
  readonly capable?: (snapshot: PoolSnapshot) => boolean
  readonly resolve?: (
    peer: AdmissionPeer,
    request: JoinRequest,
    plan: PoolPlan,
    joining: PoolSnapshot,
  ) => PoolPlan
  readonly send: (peer: string, input: AdmissionSend) => Promise<LinkTunnelAnswer>
  /** Schedules outside the link handler. The caller owns failures and retry scheduling. */
  readonly enqueue: (work: () => Promise<void>) => void
  /** Starts asynchronously; the durable sponsor vote must call consume under its own lock. */
  readonly start: (tx: string, plan: PoolPlan) => Promise<void>
  readonly changed?: () => void
}

type Pending = {
  readonly request: PoolAdmissionRequest
  readonly base: PoolSnapshot
  readonly tree: readonly PoolRoute[]
  plan?: PoolPlan
  readonly preview?: PoolPlan
  readonly incoming?: JoinRequest
  readonly seen: Map<string, string>
  reviewed?: Map<string, string>
  decision?: Decision
  approvedBy?: string
  consent?: boolean
  started: boolean
  consumed: boolean
  pages?: SurrenderPages
  foreign?: PoolSnapshot
  requesting?: boolean
  retryTimer?: ReturnType<typeof setTimeout>
  retryDelay?: number
  completed?: boolean
}
type Joining = {
  readonly peer: AdmissionPeer
  readonly local: JoinCandidate
  readonly input: JoinRequest
  readonly seen: Map<string, string>
  reviewed?: Map<string, string>
  request?: PoolAdmissionRequest
  /** The submitted decision permits a reverse prepare before its acknowledgement arrives. */
  intent?: boolean
  acknowledged?: boolean
  retryTimer?: ReturnType<typeof setTimeout>
  retryDelay?: number
  released?: boolean
  sending?: boolean
  confirmedBy?: string
  linkedBy?: string
  completed?: boolean
}

const conflict = (message = "The join preview changed. Open it again."): never => {
  throw new DomainError("CONFLICT", message)
}
const forbidden = (): never => {
  throw new DomainError("FORBIDDEN", "This session cannot approve this admission.")
}
const same = (a: unknown, b: unknown): boolean => digest(a) === digest(b)
const refs = (snapshot: PoolSnapshot): PoolAdmissionRequest["roster"] =>
  snapshot.roster.members.map(({ runnerId, name }) => ({ id: runnerId, name }))

/** In-memory H1 consent. Losing inputs are released only after the two confirmations. */
export class PoolAdmissions {
  private readonly pending = new Map<string, Pending>()
  private readonly closed = new Map<string, Pending>()
  private readonly joining = new Map<string, Joining>()
  private readonly closedJoining = new Map<string, Joining>()
  private readonly building = new Map<string, JoinRequest>()

  constructor(private readonly options: AdmissionOptions) {}

  private peer(id: string, minimum = 52): AdmissionPeer {
    const peer = this.options.peer(id)
    if (!peer || !peer.active || !peer.securePair || !peer.verifiedWss || !peer.greeted)
      return forbidden()
    if (!Number.isSafeInteger(peer.revision) || peer.revision < minimum)
      return conflict("Update Novadeck on the linked machine to join.")
    return peer
  }

  private direction(peer: AdmissionPeer, edge: string, issuer?: string, redeemer?: string): void {
    if (
      peer.edge !== edge ||
      (issuer !== undefined && peer.issuer !== issuer) ||
      (redeemer !== undefined && peer.redeemer !== redeemer)
    )
      forbidden()
    if (
      new Set([peer.issuer, peer.redeemer]).size !== 2 ||
      ![peer.issuer, peer.redeemer].includes(this.options.here) ||
      ![peer.issuer, peer.redeemer].includes(peer.runnerId)
    )
      forbidden()
  }

  private async send(
    id: string,
    input: AdmissionSend,
    edge?: string,
    minimum = 52,
  ): Promise<LinkTunnelAnswer> {
    const peer = this.peer(id, minimum)
    if (edge !== undefined && peer.edge !== edge) return forbidden()
    return this.options.send(id, input)
  }

  private authorized(session: string, role: "owner" | "destination" | "surrender"): void {
    if (!this.options.authorized(session, role)) forbidden()
  }

  private capable(snapshot: PoolSnapshot, linked = false): void {
    if (this.options.capable) {
      if (this.options.capable(snapshot)) return
      if (!linked) conflict("Wait for every machine to support this join.")
      // Only a live, authenticated peer proves an old version. The stored
      // roster revision can predate an upgrade or a pending exchange.
      for (const { runnerId } of snapshot.roster.members) {
        const peer = this.options.peer(runnerId)
        if (
          peer?.active &&
          peer.securePair &&
          peer.verifiedWss &&
          peer.greeted &&
          peer.revision < poolSurrenderSince
        )
          throw new PoolGraphError("outdated", [runnerId])
      }
      throw new PoolGraphError("pending")
    }
    const revisions: Record<string, number> = { [this.options.here]: poolSurrenderSince }
    for (const member of snapshot.roster.members) {
      const peer = this.options.peer(member.runnerId)
      if (peer?.active)
        revisions[member.runnerId] = this.peer(member.runnerId, poolSurrenderSince).revision
    }
    requireCapability(snapshot.roster.members, revisions, poolSurrenderSince)
  }

  private localBase(joining: Joining, current: PoolSnapshot | undefined): boolean {
    return current === undefined
      ? joining.local.snapshot.roster.head === null
      : current.hash === joining.local.snapshot.hash
  }

  private localVisible(
    joining: Joining,
    current: PoolSnapshot | undefined,
    authority = true,
  ): boolean {
    try {
      if (
        authority &&
        joining.confirmedBy &&
        !this.options.authorized(
          joining.confirmedBy,
          joining.input.surrender ? "surrender" : "owner",
        )
      )
        return false
      const peer = this.peer(
        joining.peer.runnerId,
        joining.input.surrender ? poolSurrenderSince : 52,
      )
      if (joining.input.linked && !this.eligible(peer)) return false
      if (authority && joining.linkedBy && !this.options.authorized(joining.linkedBy, "owner"))
        return false
      this.direction(peer, joining.peer.edge, joining.peer.issuer, joining.peer.redeemer)
      if (joining.input.surrender) this.capable(joining.local.snapshot)
      return this.localBase(joining, current)
    } catch {
      return false
    }
  }

  private localValid(joining: Joining): boolean {
    try {
      return (
        this.localVisible(joining, this.options.current()) &&
        same(this.options.candidate(this.peer(joining.peer.runnerId)), joining.local)
      )
    } catch {
      return false
    }
  }

  private pendingVisible(
    pending: Pending,
    current: PoolSnapshot | undefined,
    authority = true,
  ): boolean {
    try {
      if (
        authority &&
        pending.approvedBy &&
        !this.options.authorized(
          pending.approvedBy,
          pending.incoming?.linked ? "owner" : "destination",
        )
      )
        return false
      if (current === undefined || current.hash !== pending.base.hash) return false
      // A reconnect starts with no capability announcements. Retain the
      // request on the same credentials, then check live support at release
      // and again before voting.
      const retained = (id: string, edge: string) =>
        this.options.retainedEdge?.(id, edge) ?? this.peer(id).edge === edge
      for (const route of pending.tree) {
        if (route.parent === this.options.here) {
          if (!retained(route.runnerId, route.edge!)) return false
        } else if (route.runnerId === this.options.here && route.parent !== null) {
          if (!retained(route.parent, route.edge!)) return false
        }
      }
      if (pending.request.sponsor === this.options.here) {
        const peer = this.peer(
          pending.request.joining.id,
          pending.incoming?.surrender ? poolSurrenderSince : 52,
        )
        if (pending.incoming?.linked && !this.eligible(peer)) return false
        this.direction(peer, pending.request.edge, pending.request.issuer, pending.request.redeemer)
      }
      return true
    } catch {
      return false
    }
  }

  private valid(pending: Pending): boolean {
    try {
      return this.pendingVisible(pending, this.options.current())
    } catch {
      return false
    }
  }

  /** A watch is a display only. In particular it cannot mint a slot, stage a candidate or mark
   * a session as having seen the exact confirmation. Undefined is an unconfigured runner. */
  view(
    owner: boolean,
    name: (id: string) => string,
    current?: PoolSnapshot,
  ): Pick<PoolView, "requests" | "admissions"> {
    const activeRequests = [...this.joining.values()]
      .filter((joining) => this.localVisible(joining, current, false))
      .toSorted((a, b) =>
        a.peer.runnerId < b.peer.runnerId ? -1 : a.peer.runnerId > b.peer.runnerId ? 1 : 0,
      )
    const peers = new Set(activeRequests.map((joining) => joining.peer.runnerId))
    const closedRequests = [...this.closedJoining.values()].toReversed().filter((joining) => {
      if (
        joining.completed ||
        peers.has(joining.peer.runnerId) ||
        !this.localBase(joining, current)
      )
        return false
      peers.add(joining.peer.runnerId)
      return true
    })
    const requests: PoolView["requests"] = owner
      ? [...activeRequests, ...closedRequests]
          .slice(0, 64)
          .toSorted((a, b) =>
            a.peer.runnerId < b.peer.runnerId ? -1 : a.peer.runnerId > b.peer.runnerId ? 1 : 0,
          )
          .map((joining) => ({
            peer: { id: joining.peer.runnerId, name: name(joining.peer.runnerId) },
            tx: joining.request?.tx ?? null,
            phase:
              this.joining.get(joining.peer.runnerId) !== joining ||
              !this.localVisible(joining, current) ||
              joining.intent === false
                ? "withdrawn"
                : joining.acknowledged === true
                  ? "waiting"
                  : joining.intent === true
                    ? "confirming"
                    : joining.request
                      ? "review"
                      : "requested",
          }))
      : []
    const active = [...this.pending.values()].filter((pending) =>
      this.pendingVisible(pending, current, false),
    )
    const closed = [...this.closed.values()]
      .toReversed()
      .filter(
        (pending) =>
          !pending.completed &&
          !this.pending.has(pending.request.tx) &&
          current?.hash === pending.base.hash,
      )
    const admissions: PoolView["admissions"] = [...active, ...closed]
      .slice(0, 64)
      .toSorted((a, b) => (a.request.tx < b.request.tx ? -1 : a.request.tx > b.request.tx ? 1 : 0))
      .map((pending) => {
        const request = pending.request
        return {
          tx: request.tx,
          digest: request.digest,
          sponsor: { ...request.roster.find((ref) => ref.id === request.sponsor)! },
          joining: { ...request.joining },
          slot: request.slot,
          version: request.version,
          phase: this.closed.has(request.tx)
            ? "withdrawn"
            : pending.consumed
              ? "waiting"
              : !this.pendingVisible(pending, current) ||
                  pending.decision?.allow === false ||
                  pending.consent === false
                ? "withdrawn"
                : pending.decision?.allow === true || pending.started || pending.consumed
                  ? "waiting"
                  : "review",
        }
      })
    return { requests, admissions }
  }

  private notify(): void {
    this.options.changed?.()
  }

  /** Keeps unchanged requests across reconnects; a re-pair, roster edit or lost fixed hop clears them. */
  reconcile(): void {
    for (const item of [...this.pending.values(), ...this.joining.values()])
      for (const token of item.reviewed?.keys() ?? [])
        if (!this.options.authorized(token, "owner")) item.reviewed?.delete(token)
    for (const [tx, pending] of this.pending) {
      for (const session of pending.seen.keys())
        if (!this.options.authorized(session, "destination")) pending.seen.delete(session)
      if (!pending.consumed && !this.valid(pending)) this.close(tx, pending)
    }
    for (const [id, joining] of this.joining) {
      for (const session of joining.seen.keys())
        if (!this.options.authorized(session, joining.input.surrender ? "surrender" : "owner"))
          joining.seen.delete(session)
      if (!this.localValid(joining)) {
        this.closeJoining(id, joining)
      }
    }
  }

  invalidate(committedTx?: string): void {
    for (const [tx, pending] of this.pending) this.close(tx, pending, tx === committedTx)
    for (const [id, joining] of this.joining)
      this.closeJoining(
        id,
        joining,
        joining.request?.tx === committedTx && committedTx !== undefined,
      )
    this.building.clear()
    this.notify()
  }

  private close(tx: string, pending: Pending, committed = false): void {
    clearTimeout(pending.retryTimer)
    delete pending.retryTimer
    this.pending.delete(tx)
    pending.completed = committed
    pending.seen.clear()
    delete pending.reviewed
    delete pending.approvedBy
    this.closed.set(tx, pending)
    if (this.closed.size > 128) this.closed.delete(this.closed.keys().next().value!)
    if (pending.request.sponsor === this.options.here && !committed) {
      this.options.enqueue(async () => {
        await this.send(
          pending.request.joining.id,
          {
            kind: "withdrawAdmission",
            tx,
            digest: pending.request.digest,
            sponsor: this.options.here,
            version: pending.request.version,
            to: pending.request.joining.id,
          },
          pending.request.edge,
        )
      })
      for (const route of pending.tree)
        if (route.runnerId !== this.options.here)
          this.options.enqueue(async () => {
            await this.forward(pending, route.runnerId, {
              kind: "withdrawAdmission",
              tx,
              digest: pending.request.digest,
              sponsor: this.options.here,
              version: pending.request.version,
              to: route.runnerId,
            })
          })
    }
    this.notify()
  }

  private closeJoining(id: string, joining: Joining, committed = false): void {
    if (this.joining.get(id) === joining) this.joining.delete(id)
    clearTimeout(joining.retryTimer)
    joining.completed = committed
    joining.seen.clear()
    delete joining.intent
    delete joining.acknowledged
    delete joining.released
    delete joining.reviewed
    delete joining.linkedBy
    delete joining.confirmedBy
    this.closedJoining.set(joining.request?.tx ?? `peer:${id}`, joining)
    if (this.closedJoining.size > 128)
      this.closedJoining.delete(this.closedJoining.keys().next().value!)
    this.notify()
  }

  private eligible(peer: AdmissionPeer): boolean {
    return peer.revision >= poolLinkSince && this.options.automatic?.(peer) === true
  }

  private report(id: string, answer: LinkTunnelAnswer): boolean {
    const { result } = answer
    switch (result) {
      case "full":
        this.options.problem?.(id, "admission-full")
        return true
      case "link-again":
      case "sharing-settings":
      case "machines-off":
      case "merge-required":
      case "member-limit":
      case "outdated":
      case "update-relay":
      case "conflict":
        this.options.problem?.(id, result)
        return true
      default:
        return false
    }
  }

  private refused(id: string, result: LinkTunnelAnswer["result"]): LinkTunnelAnswer {
    this.report(id, { result })
    return { result }
  }

  /** Only the original redeemer starts negotiation. The first greeting after
   * an upgrade or a crash drives exactly the same exchange as a new link. */
  async connect(id: string): Promise<void> {
    this.reconcile()
    const peer = this.peer(id, poolLinkSince)
    this.direction(peer, peer.edge)
    if (!this.eligible(peer) || peer.redeemer !== this.options.here) return
    const base = this.options.current()
    if (base.roster.members.some((m) => m.runnerId === id)) return
    const answer = await this.send(
      id,
      {
        kind: "linkIntent",
        edge: peer.edge,
        issuer: peer.issuer,
        redeemer: peer.redeemer,
        configured: !!base.roster.head,
        members: base.roster.members.length,
      },
      peer.edge,
      poolLinkSince,
    )
    const live = this.peer(id, poolLinkSince)
    this.direction(live, peer.edge, peer.issuer, peer.redeemer)
    if (!this.eligible(live) || this.options.current().hash !== base.hash) return
    this.report(id, answer)
    if (answer.result === "ready" || answer.result === "kept") this.options.problem?.(id, undefined)
    if (answer.result === "ready" && base.roster.members.length === 1) this.begin(id, true)
  }

  /** Summary only. A view doesn't count as having reviewed a plan. */
  confirmations(): NonNullable<PoolView["confirmations"]> {
    // A changing direction can briefly leave two attempts. Prefer the
    // sponsor's current preview, and expose at most one decision per peer.
    const rows = new Map<string, NonNullable<PoolView["confirmations"]>[number]>()
    for (const [id, joining] of this.joining) {
      if (joining.input.linked?.phones && joining.request && joining.intent === undefined)
        rows.set(id, {
          peer: id,
          joining: this.options.here,
          tx: joining.request.tx,
          phones: joining.local.phones,
        })
    }
    for (const pending of this.pending.values()) {
      const { request, incoming } = pending
      if (
        incoming?.linked?.phones &&
        pending.consent === undefined &&
        pending.approvedBy === undefined &&
        request.sponsor === this.options.here
      )
        rows.set(request.joining.id, {
          peer: request.joining.id,
          joining: request.joining.id,
          tx: request.tx,
          phones: incoming.linked.phones,
        })
    }
    return [...rows.values()].toSorted((a, b) => a.peer.localeCompare(b.peer))
  }

  linkPlan(session: string, id: string): PoolLinkPlan {
    this.authorized(session, "owner")
    this.reconcile()
    const row = this.confirmations().find((r) => r.peer === id)
    if (!row) return conflict()
    const item = row.joining === this.options.here ? this.joining.get(id) : this.pending.get(row.tx)
    const request = item?.request
    if (!item || !request || request.tx !== row.tx) return conflict()
    item.reviewed ??= new Map()
    item.reviewed.set(session, request.digest)
    return { request: structuredClone(request), phones: row.phones }
  }

  async confirmLink(session: string, tx: string, claimed: string): Promise<void> {
    this.authorized(session, "owner")
    this.reconcile()
    const joining = [...this.joining.values()].find((j) => j.request?.tx === tx)
    if (joining?.request && joining.input.linked?.phones) {
      if (joining.request.digest !== claimed || joining.reviewed?.get(session) !== claimed)
        return forbidden()
      joining.linkedBy ??= session
      return this.consent(joining, joining.request)
    }
    const pending = this.pending.get(tx)
    if (!pending?.incoming?.linked?.phones || pending.request.sponsor !== this.options.here)
      return conflict()
    if (pending.request.digest !== claimed || pending.reviewed?.get(session) !== claimed)
      return forbidden()
    const { edge, joining: other } = pending.request
    pending.approvedBy ??= session
    this.notify()
    const answer = await this.send(
      other.id,
      { kind: "confirmJoin", tx, digest: claimed, edge, attempt: pending.incoming.linked.attempt },
      edge,
      poolLinkSince,
    )
    if (pending.completed || pending.consent) return
    if (this.pending.get(tx) !== pending || !this.valid(pending)) return conflict()
    if (answer.result === "pending") {
      // A lost reply can precede a valid reverse consent. Keep this exact
      // confirmation live and retry it only while the same session owns it.
      if (pending.retryTimer) return
      pending.retryDelay = Math.min((pending.retryDelay ?? 500) * 2, 30_000)
      pending.retryTimer = setTimeout(() => {
        delete pending.retryTimer
        if (this.pending.get(tx) !== pending || pending.consent !== undefined) return
        this.options.enqueue(async () => this.confirmLink(session, tx, claimed))
      }, pending.retryDelay).unref()
    } else if (answer.result !== "kept") {
      this.close(tx, pending)
      return conflict()
    }
  }

  private preview(pending: Pending): Payload<"preview"> {
    const linked = pending.incoming?.linked
    return { kind: "preview", request: pending.request, ...(linked && { attempt: linked.attempt }) }
  }

  /** The owner may request a preview before it exists; no UI handler waits on a reverse call. */
  begin(id: string, linked = false): void {
    this.reconcile()
    const peer = this.peer(id)
    this.direction(peer, peer.edge)
    if (linked && !this.eligible(peer)) return forbidden()
    let joining = this.joining.get(id)
    if (!joining) {
      const local = structuredClone(this.options.candidate(peer))
      checkSnapshot(local.snapshot)
      const roster = local.snapshot.roster
      const self = roster.members[0]
      if (
        roster.members.length !== 1 ||
        roster.edges.length !== 0 ||
        !self ||
        self.runnerId !== this.options.here
      )
        conflict("This computer must leave its current pool before joining.")
      if (
        roster.head === null &&
        (self!.member !== roster.version || self!.hostKey !== null || self!.revision !== 52)
      )
        conflict()
      if (roster.head !== null) {
        this.peer(id, poolSurrenderSince)
        this.capable(local.snapshot)
        if (
          self!.hostKey === null ||
          local.candidate.member === self!.member ||
          local.candidate.hostKey === self!.hostKey
        )
          conflict()
      }
      if (local.candidate.runnerId !== this.options.here || local.candidate.hostKey === null)
        conflict()
      const input: JoinRequest = {
        kind: "joinRequest",
        ...(linked && { linked: { attempt: poolNonce(), phones: local.phones } }),
        edge: peer.edge,
        issuer: peer.issuer,
        redeemer: peer.redeemer,
        joining: { id: this.options.here, name: self!.name },
        member: local.candidate.member,
        hostKey: local.candidate.hostKey!,
        version: roster.version,
        before: local.snapshot.hash,
        ...(roster.head !== null && { surrender: true as const }),
      }
      if (
        !linkTunnelInput.safeParse(input).success ||
        !Number.isInteger(local.phones) ||
        local.phones < 0 ||
        local.phones > 64
      )
        conflict()
      joining = { peer: structuredClone(peer), local, input, seen: new Map() }
      this.joining.set(id, joining)
      this.notify()
    }
    const current = joining
    this.options.enqueue(async () => {
      if (this.joining.get(id) !== current || !this.localValid(current)) return
      const answer = await this.send(
        id,
        current.input,
        peer.edge,
        current.input.surrender ? poolSurrenderSince : 52,
      )
      if (current.input.linked && this.joining.get(id) === current) {
        if (this.report(id, answer) || answer.result === "stale") this.closeJoining(id, current)
      }
    })
  }

  private ask(peer: AdmissionPeer, session: string, snapshot: PoolSnapshot): void {
    const id = peer.runnerId
    this.direction(peer, peer.edge)
    this.options.enqueue(async () => {
      const answer = await this.send(id, { kind: "askJoin", edge: peer.edge }, peer.edge)
      // Between configured singletons only the redeemer gives up its slot.
      // An issuer can be the joining side only when the peer is a larger pool.
      if (
        answer.result !== "merge-required" ||
        snapshot.roster.members.length !== 1 ||
        peer.revision < poolSurrenderSince ||
        this.options.current().hash !== snapshot.hash ||
        !this.options.authorized(session, "surrender")
      )
        return
      this.direction(this.peer(id, poolSurrenderSince), peer.edge, peer.issuer, peer.redeemer)
      this.begin(id)
    })
  }

  joinPlan(session: string, id: string): PoolJoinPlan {
    this.authorized(session, "owner")
    const snapshot = this.options.current()
    const current = snapshot.roster
    const peer = this.peer(id)
    if (
      current.head &&
      !this.joining.has(id) &&
      (peer.issuer === this.options.here || current.members.length > 1)
    ) {
      const incoming = [...this.pending.values()].find(
        ({ request }) =>
          request.sponsor === this.options.here &&
          request.joining.id === id &&
          request.edge === peer.edge,
      )
      if (incoming && this.valid(incoming)) {
        if (incoming.consent) return conflict("Joining is waiting for approval here.")
        return conflict("Confirm joining on the other computer.")
      }
      this.ask(peer, session, snapshot)
      if (current.members.length === 1 && peer.revision >= poolSurrenderSince)
        return conflict("Checking which computer can join. Try again shortly.")
      return conflict("Confirm joining on the other computer.")
    }
    if (current.head !== null) this.authorized(session, "surrender")
    this.begin(id)
    const joining = this.joining.get(id)!
    const request = joining.request
    if (!request) return conflict("The join preview is still pending. Try again once it arrives.")
    joining.seen.set(session, request.digest)
    return {
      tx: request.tx,
      slot: request.slot,
      roster: structuredClone(request.roster.filter((ref) => ref.id !== this.options.here)),
      phones: joining.local.phones,
    }
  }

  async joinPool(session: string, tx: string, allow = true): Promise<void> {
    this.authorized(session, "owner")
    this.reconcile()
    const joining = [...this.joining.values()].find((entry) => entry.request?.tx === tx)
    if (!joining?.request)
      return conflict("The join preview is still pending. Try again once it arrives.")
    if (joining.input.surrender) this.authorized(session, "surrender")
    if (joining.input.linked) return forbidden()
    const request = joining.request
    if (joining.seen.get(session) !== request.digest) return forbidden()
    if (joining.intent !== undefined && joining.intent !== allow)
      return conflict(
        joining.intent
          ? "Confirmation was already sent. You can no longer cancel this join here."
          : "This join was already declined.",
      )
    if (allow && joining.confirmedBy === undefined) joining.confirmedBy = session
    await this.consent(joining, request, allow)
  }

  private async consent(
    joining: Joining,
    request: PoolAdmissionRequest,
    allow = true,
  ): Promise<void> {
    if (
      !this.localValid(joining) ||
      this.joining.get(joining.peer.runnerId) !== joining ||
      joining.request !== request
    )
      return conflict()
    const { tx } = request
    joining.intent = allow
    this.notify()
    const answer = await this.send(
      joining.peer.runnerId,
      {
        kind: "joinConsent",
        tx,
        digest: request.digest,
        edge: request.edge,
        member: request.member,
        allow,
      },
      request.edge,
    ).catch((error: unknown) => {
      if (error instanceof DomainError) throw error
      return { result: "pending" } as const
    })
    if (answer.result === "pending" && allow) {
      // The reply can be lost after the sponsor has already begun voting.
      // Keep that one decision visible and replay only its exact consent.
      if (this.joining.get(joining.peer.runnerId) !== joining || joining.acknowledged) return
      if (!joining.retryTimer) {
        joining.retryDelay = Math.min((joining.retryDelay ?? 500) * 2, 30_000)
        joining.retryTimer = setTimeout(() => {
          delete joining.retryTimer
          if (joining.acknowledged || this.joining.get(joining.peer.runnerId) !== joining) return
          this.options.enqueue(async () => this.consent(joining, request))
        }, joining.retryDelay)
        joining.retryTimer.unref()
      }
      return
    }
    if (answer.result !== "kept") {
      if (answer.result === "stale") this.closeJoining(joining.peer.runnerId, joining)
      conflict()
    }
    if (joining.confirmedBy)
      this.authorized(joining.confirmedBy, joining.input.surrender ? "surrender" : "owner")
    if (this.joining.get(joining.peer.runnerId) !== joining) {
      if (!allow && this.closedJoining.get(tx) === joining) return
      if (joining.completed) return
      conflict()
    }
    if (!this.localValid(joining)) {
      this.closeJoining(joining.peer.runnerId, joining)
      conflict()
    }
    clearTimeout(joining.retryTimer)
    joining.acknowledged = true
    if (!allow) this.closeJoining(joining.peer.runnerId, joining)
    else this.notify()
  }

  admissions(session: string): PoolAdmission[] {
    this.authorized(session, "destination")
    this.reconcile()
    return [...this.pending.values()]
      .toSorted((a, b) => (a.request.tx < b.request.tx ? -1 : 1))
      .map((pending) => {
        const request = pending.request
        pending.seen.set(session, request.digest)
        const sponsor = request.roster.find((ref) => ref.id === request.sponsor)!
        return structuredClone({
          tx: request.tx,
          digest: request.digest,
          sponsor,
          joining: request.joining,
          slot: request.slot,
          roster: request.roster,
        })
      })
  }

  async approve(
    session: string,
    input: { readonly tx: string; readonly digest: string; readonly allow: boolean },
  ): Promise<void> {
    this.authorized(session, "destination")
    this.reconcile()
    const pending = this.pending.get(input.tx)
    if (!pending || pending.request.digest !== input.digest) return conflict()
    if (pending.seen.get(session) !== input.digest) return forbidden()
    const request = pending.request
    const decision: Decision = {
      kind: "admissionDecision",
      tx: input.tx,
      digest: input.digest,
      sponsor: request.sponsor,
      edge: request.edge,
      member: request.member,
      slot: request.slot,
      version: request.version,
      by: this.options.here,
      allow: input.allow,
    }
    if (request.sponsor === this.options.here && !pending.decision && input.allow)
      pending.approvedBy = session
    const answer =
      request.sponsor === this.options.here
        ? this.decide(pending, decision)
        : await this.forward(pending, request.sponsor, decision)
    if (answer.result !== "kept") {
      if (answer.result === "stale") this.close(input.tx, pending)
      conflict()
    }
    this.authorized(session, "destination")
    if (
      request.sponsor !== this.options.here &&
      this.pending.get(input.tx) === pending &&
      !pending.decision
    ) {
      pending.decision = structuredClone(decision)
      this.notify()
    }
  }

  private next(tree: readonly PoolRoute[], to: string): { id: string; edge: string } {
    const self = tree.find((route) => route.runnerId === this.options.here)
    let node = tree.find((route) => route.runnerId === to)
    if (!self || !node || to === this.options.here) return forbidden()
    const seen = new Set<string>()
    while (node!.parent !== null && node!.parent !== this.options.here) {
      if (seen.has(node!.runnerId)) return forbidden()
      seen.add(node!.runnerId)
      node = tree.find((route) => route.runnerId === node!.parent)
      if (!node) return forbidden()
    }
    if (node!.parent === this.options.here) return { id: node!.runnerId, edge: node!.edge! }
    if (self!.parent === null || self!.edge === null) return forbidden()
    return { id: self!.parent, edge: self!.edge }
  }

  private forward(pending: Pending, to: string, input: AdmissionInput): Promise<LinkTunnelAnswer> {
    if (input.kind !== "withdrawAdmission" && !this.valid(pending)) conflict()
    const hop = this.next(pending.tree, to)
    return this.send(hop.id, input, hop.edge)
  }

  private decide(pending: Pending, decision: Decision): LinkTunnelAnswer {
    if (!this.valid(pending)) return { result: "stale" }
    if (pending.decision) {
      if (same(pending.decision, decision)) this.ready(pending)
      return { result: same(pending.decision, decision) ? "kept" : "conflict" }
    }
    pending.decision = structuredClone(decision)
    if (!decision.allow) this.close(decision.tx, pending)
    else {
      this.notify()
      this.ready(pending)
    }
    return { result: "kept" }
  }

  /** Shutdown does not enqueue link work. */
  dispose(): void {
    for (const pending of this.pending.values()) clearTimeout(pending.retryTimer)
    for (const joining of this.joining.values()) clearTimeout(joining.retryTimer)
    this.pending.clear()
    this.closed.clear()
    this.joining.clear()
    this.closedJoining.clear()
    this.building.clear()
  }

  private retryInput(pending: Pending): void {
    if (pending.retryTimer) return
    pending.retryDelay = Math.min((pending.retryDelay ?? 500) * 2, 30_000)
    pending.retryTimer = setTimeout(() => {
      delete pending.retryTimer
      this.reconcile()
      if (this.pending.get(pending.request.tx) !== pending || pending.started) return
      pending.requesting = false
      this.ready(pending)
    }, pending.retryDelay)
    pending.retryTimer.unref()
  }

  private ready(pending: Pending): void {
    if (!pending.decision?.allow || pending.consent !== true || pending.started) return
    if (pending.incoming?.surrender && this.options.capable?.(pending.base) === false) {
      this.retryInput(pending)
      return
    }
    if (pending.incoming?.surrender && !pending.foreign) {
      if (pending.requesting) return
      pending.requesting = true
      this.retryInput(pending)
      this.options.enqueue(async () => {
        if (
          this.pending.get(pending.request.tx) !== pending ||
          pending.foreign ||
          !this.valid(pending) ||
          this.options.capable?.(pending.base) === false
        )
          return
        try {
          const answer = await this.send(
            pending.request.joining.id,
            {
              kind: "surrender",
              tx: pending.request.tx,
              digest: pending.request.digest,
              edge: pending.request.edge,
              member: pending.request.member,
            },
            pending.request.edge,
            poolSurrenderSince,
          )
          if (
            answer.result !== "kept" &&
            answer.result !== "pending" &&
            !pending.foreign &&
            this.pending.get(pending.request.tx) === pending
          )
            this.close(pending.request.tx, pending)
        } catch (error) {
          pending.requesting = false
          throw error
        }
      })
      return
    }
    if (!pending.plan) return
    pending.started = true
    this.notify()
    this.options.enqueue(async () => {
      if (this.pending.get(pending.request.tx) !== pending || !this.valid(pending)) return
      try {
        await this.options.start(pending.request.tx, structuredClone(pending.plan!))
      } catch (error) {
        pending.started = false
        if (pending.foreign && this.pending.get(pending.request.tx) === pending)
          this.retryInput(pending)
        this.notify()
        throw error
      }
    })
  }

  /** Surrender pages never enter ordinary sync or committed history. */
  surrenderPage(id: string, input: SurrenderPage): LinkTunnelAnswer | undefined {
    const pending = this.pending.get(input.tx) ?? this.closed.get(input.tx)
    if (!pending?.incoming?.surrender)
      return input.kind === "offer" && input.surrender ? { result: "stale" } : undefined
    this.reconcile()
    if (!this.pending.has(input.tx) || !this.valid(pending)) return { result: "stale" }
    const peer = this.peer(id, poolSurrenderSince)
    const request = pending.request
    this.direction(peer, request.edge, request.issuer, request.redeemer)
    if (id !== request.joining.id) return forbidden()
    if (pending.consent !== true || pending.decision?.allow !== true) return { result: "conflict" }
    pending.pages ??= new SurrenderPages({
      tx: input.tx,
      hash: pending.incoming.before,
      version: pending.incoming.version,
      runnerId: id,
    })
    if (pending.pages.accept(input) !== "kept") {
      this.close(input.tx, pending)
      return { result: "conflict" }
    }
    const foreign = pending.pages.snapshot()
    if (foreign && !pending.foreign) {
      try {
        if (!this.options.resolve || !pending.preview) conflict()
        const plan = structuredClone(
          this.options.resolve!(peer, pending.incoming, structuredClone(pending.preview!), foreign),
        )
        verifySurrenderPlan(pending.base, pending.incoming, plan, foreign)
        if (
          proposalDigest(input.tx, request.sponsor, plan.proposal) !== request.digest ||
          !same(plan.tree, pending.preview!.tree)
        )
          conflict()
        clearTimeout(pending.retryTimer)
        delete pending.retryTimer
        pending.foreign = foreign
        pending.plan = plan
        this.ready(pending)
      } catch {
        this.close(input.tx, pending)
        return { result: "conflict" }
      }
    }
    return { result: "kept" }
  }

  /** Exact public recomputation, used on D before its vote and on A under the durable vote lock. */
  verifyVote(tx: string, claimed: string, plan: PoolPlan): void {
    this.reconcile()
    const pending = this.pending.get(tx)
    const joining = [...this.joining.values()].find((entry) => entry.request?.tx === tx)
    const request = pending?.request ?? joining?.request
    if (!request || request.digest !== claimed) conflict()
    const join = plan.proposal.join
    if (
      plan.proposal.action !== "join" ||
      !join ||
      join.edge !== request!.edge ||
      join.issuer !== request!.issuer ||
      join.redeemer !== request!.redeemer ||
      join.joining !== request!.joining.id ||
      join.destination !== request!.slot
    )
      conflict()
    if (
      proposalDigest(tx, request!.sponsor, plan.proposal) !== claimed ||
      plan.before.length !== 2 ||
      plan.after.length !== 1
    )
      conflict()
    for (const snapshot of [...plan.before, ...plan.after]) checkSnapshot(snapshot)
    const destination = plan.before.find(
      (snapshot) =>
        snapshot.roster.head?.slot === request!.slot &&
        snapshot.roster.version === request!.version,
    )
    const singleton = plan.before.find(
      (snapshot) =>
        snapshot.roster.members.length === 1 &&
        snapshot.roster.members[0]!.runnerId === request!.joining.id,
    )
    const adopter = plan.after[0]!.roster.members.find(
      (member) => member.runnerId === request!.joining.id,
    )
    if (
      !destination ||
      !singleton ||
      !adopter ||
      adopter.member !== request!.member ||
      !same(refs(plan.after[0]!), request!.roster)
    )
      conflict()
    const surrender = singleton!.roster.head !== null
    if (surrender) {
      this.capable(joining?.local.snapshot ?? destination!)
      if (pending?.request.sponsor === this.options.here && !pending.foreign) conflict()
      if (joining && (!joining.input.surrender || !joining.released)) conflict()
      const input: JoinRequest = joining?.input ??
        pending?.incoming ?? {
          kind: "joinRequest",
          edge: request!.edge,
          issuer: request!.issuer,
          redeemer: request!.redeemer,
          joining: request!.joining,
          member: adopter!.member,
          hostKey: adopter!.hostKey!,
          version: singleton!.roster.version,
          before: singleton!.hash,
          surrender: true,
        }
      verifySurrenderPlan(destination!, input, plan, singleton!)
      if (joining) this.peer(joining.peer.runnerId, poolSurrenderSince)
      if (pending)
        for (const route of pending.tree) {
          if (route.parent === this.options.here) this.peer(route.runnerId, poolSurrenderSince)
          else if (route.runnerId === this.options.here && route.parent !== null)
            this.peer(route.parent, poolSurrenderSince)
        }
    } else if (joining?.input.surrender || pending?.incoming?.surrender) conflict()
    const recomputed = joinPool({
      destination: destination!,
      joining: singleton!,
      edge: { a: request!.sponsor, b: request!.joining.id, edge: request!.edge },
      issuer: request!.issuer,
      redeemer: request!.redeemer,
      candidate: adopter!,
      version: plan.after[0]!.roster.version,
    })
    if (!same(recomputed.proposal, plan.proposal) || !same(recomputed.after, plan.after)) conflict()
    if (pending && pending.base.hash !== destination!.hash) conflict()
    if (pending?.plan && !same(pending.plan, plan)) conflict()
    if (
      joining &&
      (joining.intent !== true ||
        joining.local.snapshot.hash !== singleton!.hash ||
        joining.local.candidate.member !== adopter!.member ||
        joining.local.candidate.hostKey !== adopter!.hostKey)
    )
      conflict()
  }

  /** Must be consumed inside the sponsor's vote transaction, never by an acknowledgement. */
  consume(tx: string, claimed: string, plan: PoolPlan): void {
    const saved = this.pending.get(tx) ?? this.closed.get(tx)
    if (saved?.consumed) {
      if (saved.request.digest !== claimed || !same(saved.plan, plan)) conflict()
      return
    }
    this.verifyVote(tx, claimed, plan)
    const pending = this.pending.get(tx)
    if (
      !pending ||
      pending.request.sponsor !== this.options.here ||
      !pending.decision?.allow ||
      pending.consent !== true ||
      pending.consumed
    )
      conflict()
    pending!.consumed = true
    this.notify()
  }

  /** Grants staging only on the exact proposed credential after its required local consent. */
  canStage(peer: string, tx: string): boolean {
    this.reconcile()
    const pending = this.pending.get(tx)
    if (pending && pending.request.sponsor === this.options.here)
      return (
        pending.request.joining.id === peer &&
        pending.consent === true &&
        pending.decision?.allow === true &&
        (!pending.incoming?.surrender || pending.foreign !== undefined) &&
        this.valid(pending)
      )
    const joining = this.joining.get(peer)
    return (
      joining?.request?.tx === tx &&
      joining.intent === true &&
      (!joining.input.surrender || joining.released === true) &&
      this.localValid(joining)
    )
  }

  async receive(id: string, input: AdmissionInput): Promise<LinkTunnelAnswer> {
    const peer = this.peer(id)
    if (!linkTunnelInput.safeParse(input).success) return { result: "conflict" }
    this.reconcile()
    switch (input.kind) {
      case "linkIntent": {
        this.direction(peer, input.edge, input.issuer, input.redeemer)
        if (peer.redeemer !== id) return forbidden()
        if (!this.eligible(peer)) return { result: "link-again" }
        const { roster } = this.options.current()
        if (roster.members.some((m) => m.runnerId === id)) return { result: "stale" }
        if (!roster.head && !input.configured) return { result: "kept" }
        if (roster.members.length > 1 && input.members > 1) {
          this.options.problem?.(id, "merge-required")
          return { result: "merge-required" }
        }
        this.options.problem?.(id, undefined)
        if (!roster.head || input.members > 1) {
          this.begin(id, true)
          return { result: "kept" }
        }
        return { result: "ready" }
      }
      case "confirmJoin": {
        const joining = this.joining.get(id)
        const request = joining?.request
        this.direction(peer, input.edge)
        if (
          !joining?.input.linked?.phones ||
          !request ||
          joining.input.linked.attempt !== input.attempt ||
          request.tx !== input.tx ||
          request.digest !== input.digest ||
          !this.localValid(joining)
        )
          return { result: "stale" }
        // Reverse work must run after the handler has answered.
        this.options.enqueue(async () => this.consent(joining, request))
        return { result: "kept" }
      }
      case "askJoin":
        this.direction(peer, input.edge)
        if (this.options.current().roster.members.length !== 1) return { result: "merge-required" }
        this.begin(id)
        return { result: "kept" }
      case "surrender": {
        const joining = this.joining.get(id)
        const request = joining?.request
        if (
          !joining?.input.surrender ||
          !request ||
          request.tx !== input.tx ||
          !this.localValid(joining)
        )
          return { result: "stale" }
        this.peer(id, poolSurrenderSince)
        this.direction(peer, input.edge, request.issuer, request.redeemer)
        if (input.digest !== request.digest || input.member !== request.member)
          return { result: "conflict" }
        if (joining.intent !== true || (!joining.confirmedBy && !joining.input.linked))
          return { result: "stale" }
        if (joining.confirmedBy) this.authorized(joining.confirmedBy, "surrender")
        joining.released = true
        if (joining.sending) return { result: "kept" }
        joining.sending = true
        this.options.enqueue(async () => {
          try {
            const valid = (): boolean =>
              this.joining.get(id) === joining &&
              joining.released === true &&
              this.localValid(joining)
            const snapshot = joining.local.snapshot
            const pages: SurrenderPage[] = [
              {
                kind: "offer",
                tx: input.tx,
                roster: structuredClone(snapshot.roster),
                surrender: true,
              },
              ...snapshot.drops.map((drop): SurrenderPage => ({
                kind: "drop",
                tx: input.tx,
                hash: snapshot.hash,
                ...drop,
              })),
            ]
            for (const page of pages) {
              if (!valid()) return
              // eslint-disable-next-line no-await-in-loop -- The offer must precede all ordered drops.
              const answer = await this.send(id, page, request.edge, poolSurrenderSince)
              if (answer.result !== "kept") return
            }
          } finally {
            delete joining.sending
          }
        })
        return { result: "kept" }
      }
      case "joinRequest": {
        this.direction(peer, input.edge, input.issuer, input.redeemer)
        if (input.joining.id !== id) return forbidden()
        if (input.linked && !this.eligible(peer)) return { result: "link-again" }
        const singleton = snapshotOf({
          head: null,
          version: input.version,
          members: [
            {
              runnerId: id,
              member: input.version,
              name: input.joining.name,
              revision: 52,
              hostKey: null,
            },
          ],
          edges: [],
          drops: 0,
          dropHash: dropHash([]),
        })
        if (!input.surrender && singleton.hash !== input.before) return { result: "conflict" }
        const base = checkSnapshot(this.options.current())
        if (
          input.linked &&
          (!base.roster.head || base.roster.members.some((m) => m.runnerId === id))
        )
          return { result: "stale" }
        if (input.surrender) {
          this.peer(id, poolSurrenderSince)
          if (base.roster.head === null) return { result: "pending" }
          if (base.roster.members.length === 1 && input.redeemer !== id)
            return input.linked ? this.refused(id, "conflict") : { result: "merge-required" }
          if (!input.linked) this.capable(base)
        }
        const existing = [...this.pending.values()].find(
          (pending) => pending.request.edge === input.edge,
        )
        if (
          existing?.incoming?.linked &&
          input.linked &&
          !existing.consumed &&
          existing.incoming.linked.attempt !== input.linked.attempt
        ) {
          this.close(existing.request.tx, existing)
        } else if (existing) {
          if (!same(existing.incoming, input)) return { result: "conflict" }
          this.options.enqueue(async () => {
            if (this.valid(existing)) {
              await this.send(id, this.preview(existing), input.edge)
              this.ready(existing)
            }
          })
          return { result: "kept" }
        }
        const building = this.building.get(input.edge)
        if (building)
          return {
            result: same(building, input) ? (input.linked ? "pending" : "kept") : "conflict",
          }
        if (this.pending.size + this.building.size >= 64)
          return input.linked ? this.refused(id, "full") : { result: "full" }
        const frozen = structuredClone(input)
        this.building.set(input.edge, frozen)
        // A linked request needs the result of the local graph checks before
        // we acknowledge it. Only reverse calls must wait for the handler.
        const build = async (): Promise<void> => {
          try {
            if (this.building.get(input.edge) !== frozen) return
            if (frozen.linked && frozen.surrender) this.capable(base, true)
            const proposed = await this.options.propose(peer, frozen)
            if (
              this.building.get(input.edge) !== frozen ||
              this.options.current().hash !== base.hash
            )
              return
            this.direction(
              this.peer(id, input.surrender ? poolSurrenderSince : 52),
              input.edge,
              input.issuer,
              input.redeemer,
            )
            const { tx } = proposed
            const plan = structuredClone(proposed.plan)
            const request: PoolAdmissionRequest = {
              tx,
              digest: proposalDigest(tx, this.options.here, plan.proposal),
              sponsor: this.options.here,
              edge: input.edge,
              issuer: input.issuer,
              redeemer: input.redeemer,
              joining: input.joining,
              member: input.member,
              slot: base.roster.head?.slot ?? "",
              version: base.roster.version,
              roster: refs(plan.after[0]!),
            }
            if (
              !poolAdmissionRequest.safeParse(request).success ||
              this.pending.has(tx) ||
              this.closed.has(tx)
            )
              conflict()
            const record: Pending = {
              request,
              base,
              ...(input.surrender ? { preview: plan } : { plan }),
              incoming: frozen,
              tree: routeTree(base.roster, this.options.here),
              seen: new Map(),
              started: false,
              consumed: false,
            }
            this.building.delete(input.edge)
            this.pending.set(tx, record)
            try {
              if (frozen.surrender) verifySurrenderPreview(base, frozen, plan)
              else this.verifyVote(tx, request.digest, plan)
              const from = plan.before.find((snapshot) => snapshot.hash === frozen.before)
              const assigned = plan.after[0]!.roster.members.find(
                (member) => member.runnerId === id,
              )
              if (
                (!frozen.surrender && (!from || from.roster.version !== frozen.version)) ||
                assigned?.hostKey !== frozen.hostKey ||
                assigned.member !== frozen.member
              )
                conflict()
            } catch (error) {
              this.pending.delete(tx)
              throw error
            }
            if (frozen.linked) {
              if (!this.valid(record)) return this.close(tx, record)
              this.decide(record, {
                kind: "admissionDecision",
                tx,
                digest: request.digest,
                sponsor: request.sponsor,
                edge: request.edge,
                member: request.member,
                slot: request.slot,
                version: request.version,
                by: this.options.here,
                allow: true,
              })
            }
            this.notify()
            const publish = async (): Promise<void> => {
              if (this.pending.get(tx) !== record || !this.valid(record)) return
              await this.send(id, this.preview(record), input.edge)
              for (const route of record.tree)
                if (route.runnerId !== this.options.here)
                  // eslint-disable-next-line no-await-in-loop -- One runner after another, in the tree's order.
                  await this.forward(record, route.runnerId, {
                    kind: "admission",
                    request,
                    to: route.runnerId,
                  })
            }
            if (frozen.linked) this.options.enqueue(publish)
            else await publish()
          } finally {
            if (this.building.get(input.edge) === frozen) this.building.delete(input.edge)
          }
        }
        if (!input.linked) this.options.enqueue(build)
        else {
          try {
            await build()
          } catch (error) {
            if (
              this.options.peer(id)?.edge !== input.edge ||
              this.options.current().hash !== base.hash
            )
              return { result: "stale" }
            const reason = error instanceof PoolGraphError ? error.result : "conflict"
            return this.refused(id, reason === "full" ? "member-limit" : reason)
          }
        }
        return { result: "kept" }
      }
      case "preview": {
        const joining = this.joining.get(id)
        const request = input.request
        if (
          !joining ||
          input.attempt !== joining.input.linked?.attempt ||
          this.closedJoining.has(request.tx) ||
          !this.localValid(joining)
        )
          return { result: "stale" }
        this.direction(peer, request.edge, request.issuer, request.redeemer)
        if (
          request.sponsor !== id ||
          request.joining.id !== this.options.here ||
          request.joining.name !== joining.input.joining.name ||
          request.member !== joining.local.candidate.member
        )
          return forbidden()
        if (joining.input.surrender) {
          this.peer(id, poolSurrenderSince)
          if (
            joining.local.snapshot.roster.head!.slot === request.slot ||
            (request.roster.length === 2 && request.redeemer !== this.options.here)
          )
            return { result: "conflict" }
        }
        if (joining.request && !same(joining.request, request)) {
          // A restarted sponsor may have lost its volatile proposal. Keep the
          // candidate, but never carry a decision or a retry to a different tx.
          if (!joining.input.linked || request.tx === joining.request.tx)
            return { result: "conflict" }
          this.closeJoining(id, joining)
          const next: Joining = {
            peer: joining.peer,
            local: joining.local,
            input: joining.input,
            seen: new Map(),
          }
          this.joining.set(id, next)
          return this.receive(id, input)
        }
        joining.request ??= structuredClone(request)
        this.notify()
        if (
          joining.input.linked &&
          (!joining.local.phones || joining.intent === true) &&
          !joining.acknowledged
        ) {
          const preview = joining.request
          this.options.enqueue(async () => this.consent(joining, preview))
        }
        return { result: "kept" }
      }
      case "joinConsent": {
        const pending = this.pending.get(input.tx) ?? this.closed.get(input.tx)
        if (!pending || pending.request.sponsor !== this.options.here) return { result: "stale" }
        const request = pending.request
        if (id !== request.joining.id) return forbidden()
        this.direction(peer, request.edge, request.issuer, request.redeemer)
        if (
          input.digest !== request.digest ||
          input.edge !== request.edge ||
          input.member !== request.member
        )
          return { result: "conflict" }
        if (!this.pending.has(input.tx))
          return {
            result:
              (pending.completed || !input.allow) && pending.consent === input.allow
                ? "kept"
                : "stale",
          }
        if (pending.incoming?.surrender) this.peer(id, poolSurrenderSince)
        if (pending.consent !== undefined) {
          if (pending.consent === input.allow) this.ready(pending)
          return { result: pending.consent === input.allow ? "kept" : "conflict" }
        }
        if (pending.incoming?.linked && pending.approvedBy) {
          clearTimeout(pending.retryTimer)
          delete pending.retryTimer
          delete pending.retryDelay
        }
        pending.consent = input.allow
        if (!input.allow) this.close(input.tx, pending)
        else {
          this.notify()
          this.ready(pending)
        }
        return { result: "kept" }
      }
      case "admission": {
        const request = input.request
        if (request.sponsor === this.options.here) return { result: "stale" }
        if (this.closed.has(request.tx)) return { result: "stale" }
        if (
          !same(
            [request.issuer, request.redeemer].toSorted(),
            [request.sponsor, request.joining.id].toSorted(),
          )
        )
          return { result: "conflict" }
        const base = checkSnapshot(this.options.current())
        if (base.roster.head?.slot !== request.slot || base.roster.version !== request.version)
          return { result: "stale" }
        if (
          base.roster.members.some((member) => member.runnerId === request.joining.id) ||
          !same(
            [...refs(base), request.joining].toSorted((a, b) => (a.id < b.id ? -1 : 1)),
            request.roster,
          )
        )
          return { result: "conflict" }
        const tree = routeTree(base.roster, request.sponsor)
        const self = tree.find((route) => route.runnerId === this.options.here)
        if (!self || self.parent !== id || self.edge !== peer.edge) return forbidden()
        const existing = this.pending.get(request.tx)
        if (existing && !same(existing.request, request)) return { result: "conflict" }
        if (
          !existing &&
          input.to === this.options.here &&
          this.pending.size + this.building.size >= 64
        )
          return { result: "full" }
        const record = existing ?? {
          request: structuredClone(request),
          base,
          tree,
          seen: new Map(),
          started: false,
          consumed: false,
        }
        if (input.to !== this.options.here) return this.forward(record, input.to, input)
        this.pending.set(request.tx, record)
        this.notify()
        return { result: "kept" }
      }
      case "admissionDecision": {
        const pending = this.pending.get(input.tx) ?? this.closed.get(input.tx)
        if (!pending || !this.valid(pending)) return { result: "stale" }
        const request = pending.request
        if (
          input.digest !== request.digest ||
          input.sponsor !== request.sponsor ||
          input.edge !== request.edge ||
          input.member !== request.member ||
          input.slot !== request.slot ||
          input.version !== request.version
        )
          return { result: "conflict" }
        const hop = this.next(pending.tree, input.by)
        if (hop.id !== id || hop.edge !== peer.edge) return forbidden()
        if (!this.pending.has(input.tx))
          return {
            result:
              pending.decision &&
              same(pending.decision, input) &&
              (!input.allow || pending.completed)
                ? "kept"
                : "stale",
          }
        return request.sponsor === this.options.here
          ? this.decide(pending, input)
          : this.forward(pending, request.sponsor, input)
      }
      case "withdrawAdmission": {
        const joining = this.joining.get(id)
        const known = joining?.request?.tx === input.tx ? joining : this.closedJoining.get(input.tx)
        if (known?.request) {
          const request = known.request
          this.direction(peer, request.edge, request.issuer, request.redeemer)
          if (
            input.to !== this.options.here ||
            input.sponsor !== id ||
            request.sponsor !== id ||
            input.digest !== request.digest ||
            input.version !== request.version
          )
            return { result: "conflict" }
          if (this.joining.get(id) === known) this.closeJoining(id, known)
          return { result: "kept" }
        }
        const pending = this.pending.get(input.tx) ?? this.closed.get(input.tx)
        if (!pending) return { result: "stale" }
        const request = pending.request
        const self = pending.tree.find((route) => route.runnerId === this.options.here)
        if (self?.parent !== id || self.edge !== peer.edge) return forbidden()
        if (
          input.digest !== request.digest ||
          input.sponsor !== request.sponsor ||
          input.version !== request.version
        )
          return { result: "conflict" }
        if (input.to !== this.options.here) return this.forward(pending, input.to, input)
        this.close(input.tx, pending)
        return { result: "kept" }
      }
    }
  }
}

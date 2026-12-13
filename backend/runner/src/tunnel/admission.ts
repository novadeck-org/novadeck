import {
  linkTunnelInput,
  poolAdmissionRequest,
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
  proposalDigest,
  routeTree,
  snapshotOf,
  type PoolPlan,
  type PoolRoute,
  type PoolSnapshot,
} from "./graph.js"

type Payload<Kind extends LinkTunnelInput["kind"]> = Extract<LinkTunnelInput, { kind: Kind }>
type JoinRequest = Payload<"joinRequest">
type Decision = Payload<"admissionDecision">
export type AdmissionInput = Payload<
  | "askJoin"
  | "joinRequest"
  | "preview"
  | "joinConsent"
  | "admission"
  | "admissionDecision"
  | "withdrawAdmission"
>

export const isAdmissionInput = (input: LinkTunnelInput): input is AdmissionInput =>
  [
    "askJoin",
    "joinRequest",
    "preview",
    "joinConsent",
    "admission",
    "admissionDecision",
    "withdrawAdmission",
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

export type AdmissionOptions = {
  readonly here: string
  readonly current: () => PoolSnapshot
  readonly peer: (id: string) => AdmissionPeer | undefined
  /** Checks the current principal and active direct-device provenance. */
  readonly authorized: (session: string, role: "owner" | "destination") => boolean
  /** Returns the same staged public candidate on retries; changes invalidate the old preview. */
  readonly candidate: (peer: AdmissionPeer) => JoinCandidate
  readonly propose: (
    peer: AdmissionPeer,
    request: JoinRequest,
  ) => Promise<{ readonly tx: string; readonly plan: PoolPlan }>
  readonly send: (peer: string, input: AdmissionInput) => Promise<LinkTunnelAnswer>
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
  readonly plan?: PoolPlan
  readonly incoming?: JoinRequest
  readonly seen: Map<string, string>
  decision?: Decision
  approvedBy?: string
  consent?: boolean
  started: boolean
  consumed: boolean
  completed?: boolean
}
type Joining = {
  readonly peer: AdmissionPeer
  readonly local: JoinCandidate
  readonly input: JoinRequest
  readonly seen: Map<string, string>
  request?: PoolAdmissionRequest
  /** The submitted decision permits a reverse prepare before its acknowledgement arrives. */
  intent?: boolean
  acknowledged?: boolean
  confirmedBy?: string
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

/** In-memory H1 consent. No secrets, snapshots or votes are sent by this helper. */
export class PoolAdmissions {
  private readonly pending = new Map<string, Pending>()
  private readonly closed = new Map<string, Pending>()
  private readonly joining = new Map<string, Joining>()
  private readonly closedJoining = new Map<string, Joining>()
  private readonly building = new Map<string, JoinRequest>()

  constructor(private readonly options: AdmissionOptions) {}

  private peer(id: string): AdmissionPeer {
    const peer = this.options.peer(id)
    if (!peer || !peer.active || !peer.securePair || !peer.verifiedWss || !peer.greeted)
      return forbidden()
    if (peer.revision < 52) return conflict("Update Novadeck on the linked machine to join.")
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

  private async send(id: string, input: AdmissionInput, edge?: string): Promise<LinkTunnelAnswer> {
    const peer = this.peer(id)
    if (edge !== undefined && peer.edge !== edge) return forbidden()
    return this.options.send(id, input)
  }

  private authorized(session: string, role: "owner" | "destination"): void {
    if (!this.options.authorized(session, role)) forbidden()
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
        !this.options.authorized(joining.confirmedBy, "owner")
      )
        return false
      const peer = this.peer(joining.peer.runnerId)
      this.direction(peer, joining.peer.edge, joining.peer.issuer, joining.peer.redeemer)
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
        !this.options.authorized(pending.approvedBy, "destination")
      )
        return false
      if (current === undefined || current.hash !== pending.base.hash) return false
      for (const route of pending.tree) {
        if (route.parent === this.options.here) {
          if (this.peer(route.runnerId).edge !== route.edge) return false
        } else if (route.runnerId === this.options.here && route.parent !== null) {
          if (this.peer(route.parent).edge !== route.edge) return false
        }
      }
      if (pending.request.sponsor === this.options.here) {
        const peer = this.peer(pending.request.joining.id)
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
    for (const [tx, pending] of this.pending) {
      for (const session of pending.seen.keys())
        if (!this.options.authorized(session, "destination")) pending.seen.delete(session)
      if (!pending.consumed && !this.valid(pending)) this.close(tx, pending)
    }
    for (const [id, joining] of this.joining) {
      for (const session of joining.seen.keys())
        if (!this.options.authorized(session, "owner")) joining.seen.delete(session)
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
    this.pending.delete(tx)
    pending.completed = committed
    pending.seen.clear()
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
    joining.completed = committed
    joining.seen.clear()
    delete joining.intent
    delete joining.acknowledged
    delete joining.confirmedBy
    this.closedJoining.set(joining.request?.tx ?? `peer:${id}`, joining)
    if (this.closedJoining.size > 128)
      this.closedJoining.delete(this.closedJoining.keys().next().value!)
    this.notify()
  }

  /** The owner may request a preview before it exists; no UI handler waits on a reverse call. */
  begin(id: string): void {
    this.reconcile()
    const peer = this.peer(id)
    this.direction(peer, peer.edge)
    let joining = this.joining.get(id)
    if (!joining) {
      const local = structuredClone(this.options.candidate(peer))
      checkSnapshot(local.snapshot)
      const roster = local.snapshot.roster
      const self = roster.members[0]
      if (
        roster.head !== null ||
        roster.members.length !== 1 ||
        roster.edges.length !== 0 ||
        !self ||
        self.runnerId !== this.options.here ||
        self.member !== roster.version ||
        self.hostKey !== null ||
        self.revision !== 52
      )
        conflict("This computer must leave its current pool before joining.")
      if (local.candidate.runnerId !== this.options.here || local.candidate.hostKey === null)
        conflict()
      const input: JoinRequest = {
        kind: "joinRequest",
        edge: peer.edge,
        issuer: peer.issuer,
        redeemer: peer.redeemer,
        joining: { id: this.options.here, name: self!.name },
        member: local.candidate.member,
        hostKey: local.candidate.hostKey!,
        version: roster.version,
        before: local.snapshot.hash,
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
      await this.send(id, current.input, peer.edge)
    })
  }

  ask(id: string): void {
    const peer = this.peer(id)
    this.direction(peer, peer.edge)
    this.options.enqueue(async () => {
      await this.send(id, { kind: "askJoin", edge: peer.edge }, peer.edge)
    })
  }

  joinPlan(session: string, id: string): PoolJoinPlan {
    this.authorized(session, "owner")
    const current = this.options.current().roster
    if (current.head && !current.members.some((m) => m.runnerId === id)) {
      this.ask(id)
      return conflict(
        "Confirm joining on the other computer. A computer with its own slot must leave it first.",
      )
    }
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
    const request = joining.request
    if (joining.seen.get(session) !== request.digest) return forbidden()
    if (joining.intent !== undefined && joining.intent !== allow) return conflict()
    joining.intent = allow
    if (allow && joining.confirmedBy === undefined) joining.confirmedBy = session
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
    )
    if (answer.result !== "kept") {
      if (answer.result === "stale") this.closeJoining(joining.peer.runnerId, joining)
      conflict()
    }
    this.authorized(session, "owner")
    if (this.joining.get(joining.peer.runnerId) !== joining) {
      if (!allow && this.closedJoining.get(tx) === joining) return
      if (joining.completed) return
      conflict()
    }
    if (!this.localValid(joining)) {
      this.closeJoining(joining.peer.runnerId, joining)
      conflict()
    }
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
    if (pending.decision) return { result: same(pending.decision, decision) ? "kept" : "conflict" }
    pending.decision = structuredClone(decision)
    if (!decision.allow) this.close(decision.tx, pending)
    else {
      this.notify()
      this.ready(pending)
    }
    return { result: "kept" }
  }

  private ready(pending: Pending): void {
    if (!pending.decision?.allow || pending.consent !== true || pending.started || !pending.plan)
      return
    pending.started = true
    this.notify()
    this.options.enqueue(async () => {
      if (this.pending.get(pending.request.tx) !== pending || !this.valid(pending)) return
      try {
        await this.options.start(pending.request.tx, structuredClone(pending.plan!))
      } catch (error) {
        pending.started = false
        this.notify()
        throw error
      }
    })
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
        snapshot.roster.head === null &&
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
        this.valid(pending)
      )
    const joining = this.joining.get(peer)
    return joining?.request?.tx === tx && joining.intent === true && this.localValid(joining)
  }

  async receive(id: string, input: AdmissionInput): Promise<LinkTunnelAnswer> {
    const peer = this.peer(id)
    if (!linkTunnelInput.safeParse(input).success) return { result: "conflict" }
    this.reconcile()
    switch (input.kind) {
      case "askJoin":
        this.direction(peer, input.edge)
        this.begin(id)
        return { result: "kept" }
      case "joinRequest": {
        this.direction(peer, input.edge, input.issuer, input.redeemer)
        if (input.joining.id !== id) return forbidden()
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
        if (singleton.hash !== input.before) return { result: "conflict" }
        const existing = [...this.pending.values()].find(
          (pending) => pending.request.edge === input.edge,
        )
        if (existing) {
          if (!same(existing.incoming, input)) return { result: "conflict" }
          this.options.enqueue(async () => {
            if (this.valid(existing))
              await this.send(id, { kind: "preview", request: existing.request }, input.edge)
          })
          return { result: "kept" }
        }
        const building = this.building.get(input.edge)
        if (building) return { result: same(building, input) ? "kept" : "conflict" }
        if (this.pending.size + this.building.size >= 64) return { result: "full" }
        const frozen = structuredClone(input)
        const base = checkSnapshot(this.options.current())
        this.building.set(input.edge, frozen)
        this.options.enqueue(async () => {
          try {
            if (this.building.get(input.edge) !== frozen) return
            const proposed = await this.options.propose(peer, frozen)
            if (
              this.building.get(input.edge) !== frozen ||
              this.options.current().hash !== base.hash
            )
              return
            this.direction(this.peer(id), input.edge, input.issuer, input.redeemer)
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
              plan,
              incoming: frozen,
              tree: routeTree(base.roster, this.options.here),
              seen: new Map(),
              started: false,
              consumed: false,
            }
            this.building.delete(input.edge)
            this.pending.set(tx, record)
            try {
              this.verifyVote(tx, request.digest, plan)
              const from = plan.before.find((snapshot) => snapshot.hash === frozen.before)
              const assigned = plan.after[0]!.roster.members.find(
                (member) => member.runnerId === id,
              )
              if (
                !from ||
                from.roster.version !== frozen.version ||
                assigned?.hostKey !== frozen.hostKey ||
                assigned.member !== frozen.member
              )
                conflict()
            } catch (error) {
              this.pending.delete(tx)
              throw error
            }
            this.notify()
            await this.send(id, { kind: "preview", request }, input.edge)
            for (const route of record.tree)
              if (route.runnerId !== this.options.here)
                await this.forward(record, route.runnerId, {
                  kind: "admission",
                  request,
                  to: route.runnerId,
                })
          } finally {
            if (this.building.get(input.edge) === frozen) this.building.delete(input.edge)
          }
        })
        return { result: "kept" }
      }
      case "preview": {
        const joining = this.joining.get(id)
        const request = input.request
        if (!joining || this.closedJoining.has(request.tx) || !this.localValid(joining))
          return { result: "stale" }
        this.direction(peer, request.edge, request.issuer, request.redeemer)
        if (
          request.sponsor !== id ||
          request.joining.id !== this.options.here ||
          request.joining.name !== joining.input.joining.name ||
          request.member !== joining.local.candidate.member
        )
          return forbidden()
        if (joining.request && !same(joining.request, request)) return { result: "conflict" }
        joining.request = structuredClone(request)
        this.notify()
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
        if (pending.consent !== undefined)
          return { result: pending.consent === input.allow ? "kept" : "conflict" }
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

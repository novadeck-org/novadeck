import { randomBytes } from "node:crypto"

import {
  linkTunnelInput,
  isPoolCandidate,
  poolId,
  poolRunnerId,
  type LinkTunnelAnswer,
  type LinkTunnelInput,
  type PoolForgetPlan,
  type PoolHead,
  type PoolMember,
  type PoolRemovePlan,
  type PoolRoster,
  type PoolCandidate,
} from "@novadeck/protocol"

import { DomainError } from "../errors.js"
import {
  checkSnapshot,
  componentOf,
  digest,
  removePool,
  requireCapability,
  rotatePool,
  routeTree,
  type PoolLive,
  type PoolPlan,
  type PoolRoute,
  type PoolSnapshot,
} from "./graph.js"
import { poolChangeId } from "./state.js"

type Payload<Kind extends LinkTunnelInput["kind"]> = Extract<LinkTunnelInput, { kind: Kind }>
type Candidate = PoolCandidate
type Host = Payload<"host">
export type RemovalInput = Candidate | Host
export type PoolOutput = { readonly head: PoolHead; readonly version: string }
export type RemovalOptions = {
  readonly here: string
  readonly current: () => PoolSnapshot
  readonly authorized: (session: string, role: "owner" | "destination") => boolean
  /** Current authenticated availability, including revision overrides through bridges. */
  readonly live: () => PoolLive
  readonly fresh: (tx: string) => PoolOutput
  readonly candidate: (tx: string, output: PoolOutput) => PoolMember
  readonly send: (peer: string, input: RemovalInput) => Promise<LinkTunnelAnswer>
  readonly enqueue: (work: () => Promise<void>) => void
  readonly start: (tx: string, plan: PoolPlan) => Promise<void>
  readonly phones: () => number
  readonly id?: () => string
  readonly now?: () => number
  /** Prunes ephemeral candidates; the caller retains keys owned by unresolved durable work. */
  readonly discard?: (tx: string) => void
}

type Preview = {
  readonly tx: string
  readonly session: string
  readonly base: PoolSnapshot
  readonly binding: string
  readonly keep: readonly string[]
  readonly away: readonly string[]
  readonly excluded: readonly string[]
  readonly target?: string
  readonly cut: readonly string[]
  readonly version: string
  readonly expiresAt: number
  output?: PoolOutput
  exchange?: Exchange
  plan?: PoolPlan
  started?: Promise<void>
  phones?: number
}
type Exchange = {
  readonly tx: string
  readonly base: PoolSnapshot
  readonly coordinator: string
  readonly participants: readonly string[]
  readonly output: PoolOutput
  readonly tree: readonly PoolRoute[]
  readonly requested: Set<string>
  readonly candidates: Map<string, PoolMember>
  readonly expiresAt: number
}

const lifetimeMs = 5 * 60_000

const conflict = (message = "The plan changed. Open it again."): never => {
  throw new DomainError("CONFLICT", message)
}
const forbidden = (): never => {
  throw new DomainError("FORBIDDEN", "This session cannot change this pool.")
}
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const equal = (a: unknown, b: unknown): boolean => digest(a) === digest(b)
const members = (snapshot: PoolSnapshot): string[] =>
  snapshot.roster.members.map((member) => member.runnerId)

/** Session-bound previews and public candidate exchange. Durable voting belongs to the runtime. */
export class PoolRemovalPlans {
  private readonly previews = new Map<string, Preview>()
  private readonly exchanges = new Map<string, Exchange>()
  private readonly retired = new Map<string, number>()
  constructor(private readonly options: RemovalOptions) {}

  private now(): number {
    return this.options.now?.() ?? performance.now()
  }

  /** Decisions release only ephemeral state; durable work and recovery routes live elsewhere. */
  settled(tx: string): void {
    this.previews.delete(tx)
    this.exchanges.delete(tx)
    this.waiting.get(tx)?.()
    if (this.retired.has(tx)) return
    this.retired.set(tx, this.now() + lifetimeMs)
    if (this.retired.size > 128) this.retired.delete(this.retired.keys().next().value!)
    this.options.discard?.(tx)
  }

  /** Called on use and available to the runtime's session/availability change hooks. */
  reconcile(): void {
    const now = this.now()
    for (const [tx, until] of this.retired) if (now >= until) this.retired.delete(tx)
    for (const [tx, preview] of this.previews) {
      let valid = false
      try {
        valid =
          this.options.authorized(
            preview.session,
            preview.target === undefined ? "owner" : "destination",
          ) &&
          (preview.started !== undefined || now < preview.expiresAt) &&
          this.options.current().hash === preview.base.hash &&
          this.binding(preview.base) === preview.binding
      } catch {
        /* An unavailable session or graph cannot keep an ephemeral preview valid. */
      }
      if (!valid) this.settled(tx)
    }
    for (const [tx, exchange] of this.exchanges) if (!this.valid(exchange)) this.settled(tx)
  }

  private id(change = false): string {
    const id =
      this.options.id?.() ?? (change ? poolChangeId() : randomBytes(16).toString("base64url"))
    if (
      !poolId.safeParse(id).success ||
      this.previews.has(id) ||
      this.exchanges.has(id) ||
      this.retired.has(id)
    )
      conflict()
    return id
  }

  private authorized(session: string, role: "owner" | "destination"): void {
    if (!this.options.authorized(session, role)) forbidden()
  }

  private live(): PoolLive {
    const live = this.options.live()
    if (live.liveEdges === undefined)
      conflict("Machine availability is still being checked. Try again once it arrives.")
    return live
  }

  private binding(base: PoolSnapshot): string {
    const live = this.live()
    const edges = new Set(live.liveEdges)
    return digest([
      base.hash,
      base.roster.edges.filter((edge) => edges.has(edge[2])).map((edge) => edge[2]),
      base.roster.members.map((member) => [
        member.runnerId,
        Object.hasOwn(live.revisions ?? {}, member.runnerId)
          ? (live.revisions?.[member.runnerId] ?? null)
          : member.revision,
      ]),
    ])
  }

  private refs(base: PoolSnapshot, ids: readonly string[]): PoolRemovePlan["cut"] {
    return base.roster.members
      .filter((member) => ids.includes(member.runnerId))
      .map((member) => ({ id: member.runnerId, name: member.name }))
  }

  private save(preview: Preview): void {
    for (const [tx, previous] of this.previews)
      if (
        previous.session === preview.session &&
        previous.target === preview.target &&
        !previous.started
      ) {
        this.settled(tx)
      }
    if (this.previews.size >= 65)
      conflict("Too many pool changes are waiting. Finish or cancel one first.")
    this.previews.set(preview.tx, preview)
  }

  removePlan(session: string, target: string, details = false): PoolRemovePlan {
    this.reconcile()
    this.authorized(session, "destination")
    const base = checkSnapshot(this.options.current())
    if (
      base.roster.head === null ||
      target === this.options.here ||
      !members(base).includes(target)
    )
      conflict()
    requireCapability(base.roster.members, this.live().revisions)
    const keep = componentOf(base.roster, this.options.here, [target])
    const cut = members(base).filter((id) => id !== target && !keep.includes(id))
    const reached = componentOf(base.roster, this.options.here, [], this.live().liveEdges)
    const away = members(base).filter((id) => !reached.includes(id))
    const tx = this.id(true)
    const split = details && cut.length ? { phones: this.options.phones() } : undefined
    this.save({
      ...split,
      tx,
      session,
      target,
      base,
      binding: this.binding(base),
      keep,
      away,
      cut,
      excluded: [],
      version: this.id(),
      expiresAt: this.now() + lifetimeMs,
    })
    return {
      tx,
      cut: this.refs(base, cut),
      away: this.refs(base, away),
      ...(split && { ...split, keep: this.refs(base, keep) }),
    }
  }

  /** The machine list and Forget must agree about the reachable component. */
  reachable(base: PoolSnapshot, exclude: readonly string[] = [], live = this.live()): string[] {
    const incapable = base.roster.members
      .filter((member) => {
        const revision = Object.hasOwn(live.revisions ?? {}, member.runnerId)
          ? live.revisions?.[member.runnerId]
          : member.revision
        return (
          revision === null ||
          revision === undefined ||
          !Number.isSafeInteger(revision) ||
          revision < 52
        )
      })
      .map((member) => member.runnerId)
    return componentOf(base.roster, this.options.here, [...exclude, ...incapable], live.liveEdges)
  }

  forgetPlan(session: string, exclude: readonly string[]): PoolForgetPlan {
    this.reconcile()
    this.authorized(session, "owner")
    const base = checkSnapshot(this.options.current())
    if (
      exclude.length > 64 ||
      new Set(exclude).size !== exclude.length ||
      exclude.includes(this.options.here) ||
      exclude.some((id) => !poolRunnerId.safeParse(id).success || !members(base).includes(id))
    )
      conflict()
    const live = this.live()
    const keep = this.reachable(base, exclude, live)
    requireCapability(
      base.roster.members.filter((member) => keep.includes(member.runnerId)),
      live.revisions,
    )
    const excluded = [...exclude].toSorted(compare)
    const away = members(base).filter((id) => !keep.includes(id) && !excluded.includes(id))
    const tx = this.id(true)
    this.save({
      tx,
      session,
      base,
      binding: this.binding(base),
      keep,
      away,
      excluded,
      cut: [],
      version: this.id(),
      expiresAt: this.now() + lifetimeMs,
    })
    return {
      tx,
      keep: this.refs(base, keep),
      away: this.refs(base, away),
      excluded: this.refs(base, excluded),
    }
  }

  private checked(session: string, tx: string, target?: string): Preview {
    this.reconcile()
    this.authorized(session, target === undefined ? "owner" : "destination")
    const preview = this.previews.get(tx)
    if (!preview || preview.session !== session || preview.target !== target) return conflict()
    if (target && preview.phones !== undefined && preview.phones !== this.options.phones())
      return conflict()
    if (
      !preview.started &&
      (this.options.current().hash !== preview.base.hash ||
        this.binding(preview.base) !== preview.binding)
    )
      return conflict()
    return preview
  }

  private subset(base: PoolSnapshot, participants: readonly string[]): PoolRoster {
    const chosen = base.roster.members.filter((member) => participants.includes(member.runnerId))
    const indexes = new Map(chosen.map((member, index) => [member.runnerId, index]))
    const edges = base.roster.edges.flatMap(([a, b, edge]): PoolRoster["edges"] => {
      const from = indexes.get(base.roster.members[a]!.runnerId)
      const to = indexes.get(base.roster.members[b]!.runnerId)
      return from === undefined || to === undefined ? [] : [[from, to, edge]]
    })
    return { ...base.roster, members: chosen, edges }
  }

  private exchange(
    tx: string,
    base: PoolSnapshot,
    coordinator: string,
    output: PoolOutput,
    participants: readonly string[],
  ): Exchange {
    if (this.retired.has(tx)) conflict()
    const prior = this.exchanges.get(tx)
    if (prior) {
      if (
        prior.base.hash !== base.hash ||
        prior.coordinator !== coordinator ||
        !equal(prior.output, output) ||
        !equal(prior.participants, participants)
      )
        return conflict()
      return prior
    }
    if (
      participants.length === 0 ||
      participants.length > 65 ||
      !participants.includes(coordinator) ||
      !participants.includes(this.options.here) ||
      participants.some(
        (id, index) => !members(base).includes(id) || (index > 0 && participants[index - 1]! >= id),
      )
    )
      conflict()
    const live = this.live()
    if (this.exchanges.size >= 65)
      conflict("Too many machines are preparing. Try again once they're ready.")
    const tree = routeTree(
      this.subset(base, participants),
      coordinator,
      live.liveEdges,
      live.revisions,
    )
    const exchange: Exchange = {
      tx,
      base,
      coordinator,
      output: structuredClone(output),
      participants: [...participants],
      tree,
      requested: new Set(),
      candidates: new Map(),
      expiresAt: this.now() + lifetimeMs,
    }
    this.exchanges.set(tx, exchange)
    return exchange
  }

  private valid(exchange: Exchange): boolean {
    if (this.exchanges.get(exchange.tx) !== exchange || this.now() >= exchange.expiresAt)
      return false
    if (this.options.current().hash !== exchange.base.hash) return false
    try {
      return equal(
        routeTree(
          this.subset(exchange.base, exchange.participants),
          exchange.coordinator,
          this.live().liveEdges,
          this.live().revisions,
        ),
        exchange.tree,
      )
    } catch {
      return false
    }
  }

  private route(exchange: Exchange, to: string): PoolRoute {
    let node = exchange.tree.find((route) => route.runnerId === to)
    const visited = new Set<string>()
    while (node?.parent !== this.options.here && node?.parent !== null) {
      if (!node || visited.has(node.runnerId)) return forbidden()
      visited.add(node.runnerId)
      node = exchange.tree.find((route) => route.runnerId === node!.parent)
    }
    if (!node || node.parent !== this.options.here || node.edge === null) return forbidden()
    return node
  }

  private async send(
    exchange: Exchange,
    to: string,
    input: RemovalInput,
  ): Promise<LinkTunnelAnswer> {
    if (!this.valid(exchange)) return conflict()
    const route = this.route(exchange, to)
    return this.options.send(route.runnerId, input)
  }

  private stage(exchange: Exchange): PoolMember {
    const previous = exchange.candidates.get(this.options.here)
    if (previous) return previous
    const candidate = structuredClone(this.options.candidate(exchange.tx, exchange.output))
    if (candidate.runnerId !== this.options.here || candidate.hostKey === null) conflict()
    exchange.candidates.set(this.options.here, candidate)
    return candidate
  }

  private requestCandidates(preview: Preview): Exchange {
    if (!preview.output) preview.output = structuredClone(this.options.fresh(preview.tx))
    const participants = preview.target === undefined ? preview.keep : members(preview.base)
    const exchange = this.exchange(
      preview.tx,
      preview.base,
      this.options.here,
      preview.output,
      participants,
    )
    preview.exchange = exchange
    this.stage(exchange)
    for (const to of preview.keep)
      if (to !== this.options.here && !exchange.candidates.has(to)) {
        exchange.requested.add(to)
        const input: Candidate = {
          kind: "candidate",
          tx: preview.tx,
          coordinator: this.options.here,
          to,
          head: preview.output.head,
          version: preview.output.version,
          participants: [...participants],
        }
        this.options.enqueue(async () => {
          if (!this.valid(exchange)) return
          await this.send(exchange, to, input)
        })
      }
    return exchange
  }

  private readonly waiting = new Map<string, () => void>()

  /** Older owners have one call for a complete rotation and no confirmation
   * token to retry. Wait for the same public reports under the original plan. */
  async prepareAll(session: string, tx: string): Promise<void> {
    const preview = this.checked(session, tx)
    if (preview.away.length || preview.excluded.length) return conflict()
    await this.prepare(preview)
  }

  /** Wait for candidate responses on this exact plan so a confirmation on
   * the Machines page never needs a second click. */
  async prepareConfirmed(session: string, tx: string, target?: string): Promise<void> {
    const preview = this.checked(session, tx, target)
    if (preview.started || (target && (!preview.cut.length || preview.away.length))) return
    await this.prepare(preview)
  }

  private async prepare(preview: Preview) {
    const { tx, session, target } = preview
    if (this.waiting.has(tx)) return conflict()
    const exchange = this.requestCandidates(preview)
    const ready = () => preview.keep.every((id) => exchange.candidates.has(id))
    if (ready()) return
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(tx)
        reject(
          new DomainError(
            "CONFLICT",
            "Machines are still preparing. Try again once they're ready.",
          ),
        )
      }, 15000)
      timer.unref()
      this.waiting.set(tx, () => {
        if (this.previews.has(tx) && !ready()) return
        clearTimeout(timer)
        this.waiting.delete(tx)
        resolve()
      })
    })
    this.checked(session, tx, target)
  }

  private candidates(preview: Preview): readonly PoolMember[] {
    const exchange = this.requestCandidates(preview)
    const missing = preview.keep.filter((id) => !exchange.candidates.has(id))
    if (missing.length)
      conflict(
        `Waiting for ${this.refs(preview.base, missing)
          .map((member) => member.name)
          .join(", ")} to prepare. Try again once they're ready.`,
      )
    return preview.keep.map((id) => exchange.candidates.get(id)!)
  }

  /** Recheck a frozen confirmation under the runtime's first vote lock. */
  validate(tx: string, plan: PoolPlan): void {
    this.reconcile()
    const preview = this.previews.get(tx)
    if (
      !preview ||
      !preview.plan ||
      (preview.target !== undefined &&
        preview.phones !== undefined &&
        preview.phones !== this.options.phones()) ||
      !equal(preview.plan, plan) ||
      this.options.current().hash !== preview.base.hash ||
      this.binding(preview.base) !== preview.binding
    )
      conflict()
    this.authorized(preview!.session, preview!.target === undefined ? "owner" : "destination")
  }

  async removePool(session: string, target: string, tx: string): Promise<void> {
    const preview = this.checked(session, tx, target)
    if (preview.started) return preview.started
    if (preview.away.length)
      conflict(
        `Removing ${this.refs(preview.base, [target])[0]!.name} needs every machine online: ${this.refs(
          preview.base,
          preview.away,
        )
          .map((member) => member.name)
          .join(", ")} is away.`,
      )
    const candidates = preview.cut.length ? this.candidates(preview) : undefined
    const plan = removePool({
      base: preview.base,
      coordinator: this.options.here,
      target,
      version: preview.version,
      ...(candidates && { fresh: { ...preview.output!, candidates } }),
      ...this.live(),
    })
    preview.plan = structuredClone(plan)
    this.validate(tx, plan)
    preview.started = this.options.start(tx, structuredClone(plan)).catch((error: unknown) => {
      this.settled(tx)
      throw error
    })
    return preview.started
  }

  async forgetPool(session: string, tx: string): Promise<{ readonly phones: number }> {
    const preview = this.checked(session, tx)
    if (!preview.started) {
      const candidates = this.candidates(preview)
      const plan = rotatePool({
        base: preview.base,
        coordinator: this.options.here,
        action: "forget",
        keep: preview.keep,
        ...preview.output!,
        candidates,
        ...this.live(),
      })
      preview.plan = structuredClone(plan)
      this.validate(tx, plan)
      preview.phones = this.options.phones()
      preview.started = this.options.start(tx, structuredClone(plan)).catch((error: unknown) => {
        this.settled(tx)
        throw error
      })
    }
    await preview.started
    return { phones: preview.phones! }
  }

  async receive(peer: string, input: RemovalInput): Promise<LinkTunnelAnswer> {
    this.reconcile()
    if (
      !linkTunnelInput.safeParse(input).success ||
      (input.kind !== "candidate" && input.kind !== "host") ||
      (input.kind === "candidate" && !isPoolCandidate(input))
    )
      return { result: "conflict" }
    const base = checkSnapshot(this.options.current())
    if (!members(base).includes(peer)) return forbidden()
    if (this.retired.has(input.tx)) return { result: "stale" }
    if (input.kind === "candidate") {
      const participants = input.participants
      if (!participants.includes(input.to)) return { result: "conflict" }
      const expected = routeTree(
        this.subset(base, participants),
        input.coordinator,
        this.live().liveEdges,
        this.live().revisions,
      ).find((route) => route.runnerId === this.options.here)
      if (
        !expected ||
        expected.parent !== peer ||
        !expected.edge ||
        !new Set(this.live().liveEdges).has(expected.edge)
      )
        return forbidden()
      let exchange: Exchange
      if (!this.exchanges.has(input.tx) && this.exchanges.size >= 65) return { result: "full" }
      try {
        exchange = this.exchange(
          input.tx,
          base,
          input.coordinator,
          { head: input.head, version: input.version },
          participants,
        )
      } catch (error) {
        if (error instanceof DomainError) throw error
        return { result: "conflict" }
      }
      const self = exchange.tree.find((route) => route.runnerId === this.options.here)
      if (
        !self ||
        self.parent !== peer ||
        !self.edge ||
        !new Set(this.live().liveEdges).has(self.edge)
      )
        return forbidden()
      exchange.requested.add(input.to)
      if (input.to !== this.options.here) return this.send(exchange, input.to, input)
      const candidate = this.stage(exchange)
      const report: Host = {
        kind: "host",
        tx: input.tx,
        slot: input.head.slot,
        version: input.version,
        runnerId: this.options.here,
        member: candidate.member,
        hostKey: candidate.hostKey!,
        hosting: "pending",
      }
      this.options.enqueue(async () => {
        if (!this.valid(exchange)) return
        const parent = exchange.tree.find((route) => route.runnerId === this.options.here)!
        if (parent.parent === null) return forbidden()
        await this.options.send(parent.parent, report)
      })
      return { result: "kept" }
    }
    const exchange = this.exchanges.get(input.tx)
    if (!exchange || !this.valid(exchange)) return { result: "stale" }
    if (
      input.hosting !== "pending" ||
      input.slot !== exchange.output.head.slot ||
      input.version !== exchange.output.version ||
      !exchange.requested.has(input.runnerId)
    )
      return { result: "conflict" }
    const child = this.route(exchange, input.runnerId)
    if (child.runnerId !== peer || !child.edge || !new Set(this.live().liveEdges).has(child.edge))
      return forbidden()
    if (exchange.coordinator !== this.options.here) {
      const self = exchange.tree.find((route) => route.runnerId === this.options.here)!
      if (self.parent === null) return forbidden()
      return this.options.send(self.parent!, input)
    }
    const member = base.roster.members.find((entry) => entry.runnerId === input.runnerId)
    if (!member) return { result: "conflict" }
    const candidate = { ...member, member: input.member, hostKey: input.hostKey }
    const previous = exchange.candidates.get(input.runnerId)
    if (previous && !equal(previous, candidate)) return { result: "conflict" }
    exchange.candidates.set(input.runnerId, candidate)
    this.waiting.get(input.tx)?.()
    return { result: "kept" }
  }

  close(): void {
    for (const tx of new Set([...this.previews.keys(), ...this.exchanges.keys()])) this.settled(tx)
  }
}

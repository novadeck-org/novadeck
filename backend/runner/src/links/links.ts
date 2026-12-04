// The runners this one is linked to, as machines (architecture/multi-runner.md, step 1): each link
// is one socket, dialled by one end, that both ends serve and call on. The dialler keeps it open
// for good (`keep`, `dial`); the listener calls back over the sockets the dialler opened
// (`inbound`). Every connection starts with `link.hello` both ways, and a link is `connected`
// once both have passed.
import type { Log } from "@novadeck/log"
import {
  answerReaders,
  compatibility,
  contract,
  maxMachines,
  maxWebSocketMessageBytes,
  type Machine,
  type MachineInvite,
  type MachineState,
  type RunnerRef,
} from "@novadeck/protocol"
import { normalize, WireError, type Channel } from "@novadeck/wire"
import { connect, keep, serves, type Transport } from "@novadeck/wire/client"
import {
  dial,
  inbound,
  otherServer,
  serveChannel,
  type ServerIdentity,
  type Session,
  type Sessions,
  type Verdict,
} from "@novadeck/wire/server"

import {
  linkCredential,
  mintCredential,
  proves,
  readCredential,
  secretHash,
} from "../devices/credential.js"
import type { CredentialKind } from "../devices/credential.js"
import { DomainError } from "../errors.js"
import { logs } from "../log.js"
import { projectWord } from "../messaging/addresses.js"
import type { LinkReach, LinkRecord, LinkRecords } from "./records.js"

/** An invite's credential: shaped as a link's, kept in memory only. */
export const inviteCredential: CredentialKind = { prefix: "ndi_", label: "invite" }

/** How long an invite is good for. */
export const inviteMs = 10 * 60_000
// How many invites are good at once; a new one past them drops the oldest.
const maxInvites = 16
// How long `machines.join` waits to reach the other runner and pair.
const joinMs = 15_000
// The link socket's guards: one budget and heartbeat for both directions.
const guards = {
  sendBudgetBytes: 8 * 1024 * 1024,
  heartbeatMs: 15_000,
  maxPayloadBytes: maxWebSocketMessageBytes,
}

/** Where a link's socket is served, on the runner's own listener. */
export const linkPath = "/api/link"

type Wire = ReturnType<typeof keep<typeof contract>>

/** The other runner's session on a link's current connection: how this runner calls it. */
export type LinkSession = ReturnType<Wire["session"]>

/** What messaging adds to the links (links/messages.ts). */
export type LinkAttachment = {
  /** A link was removed: what waits on that runner goes. */
  readonly removed: (runnerId: string) => void
  /** What a machine adds for its runner: the projects it has, and the messages waiting for it. */
  readonly machine: (runnerId: string) => Pick<Machine, "projects" | "waiting">
}

type Invite = {
  readonly hash: Uint8Array
  readonly expiresAt: number
  // The runner that paired with it, and the credential it was given, once one has.
  runnerId?: string
  keyId?: string
}

// A link as it runs: the connection this runner calls the other on, and how that went.
type Live = {
  readonly wire: Wire
  // Set while the listener waits for the dialler: hands its next socket's half to `wire`.
  readonly arrive?: (half: Channel) => void
  // This runner's `link.hello` on the current connection: passed, or what refused it.
  hello: "passed" | WireError | undefined
  // Whether the wire was ever tried: before, the link is `connecting`.
  tried: boolean
  readonly stop: AbortController
}

export type LinksOptions = {
  readonly records: LinkRecords
  /** This runner, as its handshake names it. */
  readonly self: ServerIdentity
  /** Where other runners reach this one (NOVADECK_PUBLIC_URL); none makes no invite. */
  readonly publicUrl?: string
  readonly now?: () => number
  readonly log?: Log
  /** Options for the sockets this runner dials, as a test's own host lookup. */
  readonly socket?: Parameters<typeof dial>[1]["socket"]
  /** How long the link waits before trying again; the wire's backoff where unset. */
  readonly retryDelay?: (attempt: number, error: WireError) => number
}

/** The link URL a runner's public address names: its `/api/link`, over ws or wss. */
export const linkUrl = (address: string): string => {
  const url = new URL(address)
  if (url.protocol === "http:") url.protocol = "ws:"
  else if (url.protocol === "https:") url.protocol = "wss:"
  if (url.protocol !== "ws:" && url.protocol !== "wss:")
    throw new DomainError(
      "CONFLICT",
      "A runner's address starts with https://, http://, wss:// or ws://.",
    )
  if (url.pathname === "/" || url.pathname === "") url.pathname = linkPath
  url.search = ""
  url.hash = ""
  return url.toString()
}

/**
 * The word a machine named `name` goes by here: its name folded as a project's is, or `machine`,
 * made distinct from `taken` with a number (`ubuntu-2`), never longer than a word may be.
 */
export const wordFor = (name: string, taken: ReadonlySet<string>): string => {
  const base = projectWord(name) || "machine"
  if (!taken.has(base)) return base
  for (let number = 2; ; number += 1) {
    const suffix = `-${number}`
    const word = `${base.slice(0, 64 - suffix.length).replace(/-+$/, "")}${suffix}`
    if (!taken.has(word)) return word
  }
}

/** The runner's links: its machines, their invites, and the connections that keep them. */
export class Links {
  private sessions: Sessions | undefined
  private readonly live = new Map<string, Live>()
  private readonly invites = new Map<string, Invite>()
  // The sessions whose `link.hello` passed, by session id: each the link's other direction.
  private readonly greeted = new Map<string, string>()
  private readonly listeners = new Set<() => void>()
  private attachment: LinkAttachment | undefined
  private readonly log: Log
  private readonly now: () => number
  private closed = false

  constructor(private readonly options: LinksOptions) {
    this.log = options.log ?? logs.for("links")
    this.now = options.now ?? Date.now
  }

  /** The sessions the links' calls are served by: what ends a link's sockets, and serves its calls. */
  serve(sessions: Sessions): void {
    this.sessions = sessions
    for (const record of this.options.records.all()) this.start(record)
  }

  // ---- What a handshake on the link path proves ------------------------------------------

  /**
   * What a token given on the link path proves: a linked runner, by the credential this one
   * gave it, or an invite not yet spent; `false` for anything else.
   */
  verify(token: string | undefined): Verdict {
    const link = readCredential(token, linkCredential)
    if (link !== undefined) {
      const record = this.options.records.byKey(link.id)
      const kept = record && !record.reach.dials ? record.reach.secretHash : undefined
      // Hashed whether the id is known or not, as a device's is, so the answer takes as long.
      if (!proves(link, kept, linkCredential) || record === undefined) return false
      // The invite it was paired with is spent once its credential comes in.
      for (const [id, invite] of this.invites) if (invite.keyId === link.id) this.invites.delete(id)
      return { link: { runnerId: record.runnerId, name: record.name } }
    }
    const invite = readCredential(token, inviteCredential)
    if (invite === undefined) return false
    const kept = this.invites.get(invite.id)
    const good = kept !== undefined && kept.expiresAt > this.now()
    return proves(invite, good ? kept.hash : undefined, inviteCredential) && good
      ? { invite: { id: invite.id } }
      : false
  }

  /** A dialler proved itself on the link path: its socket's other half is how to call it. */
  arrived(half: Channel, session: Session): void {
    const principal = session.principal
    if (principal === undefined || !("link" in principal)) return
    this.live.get(principal.link.runnerId)?.arrive?.(half)
  }

  // ---- machines.* ------------------------------------------------------------------------

  list(): Machine[] {
    return this.options.records.all().map((record) => this.machineOf(record))
  }

  /** The machines, then again on each change, until `signal` aborts. */
  async *watch(signal: AbortSignal): AsyncGenerator<Machine[]> {
    let wake: (() => void) | undefined
    let changed = true
    const listener = () => {
      changed = true
      wake?.()
    }
    this.listeners.add(listener)
    const stopped = () => wake?.()
    signal.addEventListener("abort", stopped)
    try {
      while (!signal.aborted) {
        if (!changed)
          // eslint-disable-next-line no-await-in-loop -- Each change waits for the one before.
          await new Promise<void>((resolve) => {
            wake = resolve
          })
        wake = undefined
        if (signal.aborted) return
        changed = false
        yield this.list()
      }
    } finally {
      this.listeners.delete(listener)
      signal.removeEventListener("abort", stopped)
    }
  }

  invite(): MachineInvite {
    const address = this.options.publicUrl
    if (address === undefined)
      throw new DomainError(
        "CONFLICT",
        "This runner has no address other runners reach it at: set NOVADECK_PUBLIC_URL.",
      )
    const now = this.now()
    for (const [id, invite] of this.invites) if (invite.expiresAt <= now) this.invites.delete(id)
    while (this.invites.size >= maxInvites) this.invites.delete(this.invites.keys().next().value!)
    const credential = mintCredential(inviteCredential)
    const expiresAt = now + inviteMs
    this.invites.set(credential.id, {
      hash: secretHash(credential, inviteCredential),
      expiresAt,
    })
    this.log.info("link.invited", "An invite to link was made.", {
      data: { invite: credential.id },
    })
    return { runner: this.self(), url: linkUrl(address), invite: credential.token, expiresAt }
  }

  /** Links this runner to the one that made `invite`, at `url`, and dials it from now on. */
  join(address: string, invite: string): Promise<Machine> {
    // One at a time: two joins to one runner would each keep the credential its answer gave.
    const joined = this.joining.then(() => this.joinOnce(address, invite))
    this.joining = joined.catch(() => {})
    return joined
  }
  private joining: Promise<unknown> = Promise.resolve()

  // Why joining failed, as the person is told, with what broke it logged: a failure that isn't
  // the other runner's refusal says only that it couldn't be reached.
  private joinFailed(error: unknown): DomainError {
    const refused = joinRefused(error)
    if (!(error instanceof DomainError))
      this.log.warn("link.join-failed", "Joining another runner failed.", {
        data: { code: refused.code },
        err: error,
      })
    return refused
  }

  private async joinOnce(address: string, invite: string): Promise<Machine> {
    const url = linkUrl(address)
    const signal = AbortSignal.timeout(joinMs)
    const wire = connect({
      contract,
      transport: dial(url, {
        ...guards,
        token: invite,
        // Nothing is served on a pairing socket: the other side calls back only on a link's.
        serve: () => {},
        ...(this.options.socket !== undefined && { socket: this.options.socket }),
      }),
      revision: compatibility.revision,
      oldestServer: compatibility.oldestRunner,
      outputs: answerReaders,
      signal,
    }).catch((error: unknown) => {
      throw this.joinFailed(error)
    })
    const connection = await wire
    try {
      const session = connection.session()
      const server = session.server
      if (server === undefined || !serves(contract, ["link", "pair"], session.revision))
        throw new DomainError("CONFLICT", "That runner is too old to link: update Novadeck there.")
      if (server.id === this.options.self.id)
        throw new DomainError("CONFLICT", "That is this runner: a runner can't link to itself.")
      // Joining adds a machine; one linked already is removed first, so a runner at a pasted
      // address can never take over a link by naming its id.
      const known = this.options.records.find(server.id)
      if (known !== undefined)
        throw new DomainError(
          "CONFLICT",
          `This runner is linked to ${known.word} already: remove it first to link it again.`,
        )
      // Full here is said before pairing, or the other runner would keep a link this one can't.
      if (this.options.records.all().length >= maxMachines)
        throw new DomainError(
          "CONFLICT",
          `This runner is linked to ${maxMachines} machines; remove one first.`,
        )
      const paired = await session.client.link
        .pair({ runner: this.self() }, { signal })
        .catch((error: unknown) => {
          throw this.joinFailed(error)
        })
      if (paired.runner.id !== server.id)
        throw new DomainError("CONFLICT", "Another runner answered than the one at that address.")
      // That runner paired here through an invite of this one's while it answered: that link
      // stands, and this join gives way rather than replace it.
      if (this.options.records.find(server.id) !== undefined)
        throw new DomainError("CONFLICT", "That runner linked to this one meanwhile, by an invite.")
      const record = this.keep(paired.runner, { dials: true, url, outbound: paired.credential })
      this.log.info("link.joined", "This runner linked to another, which it dials.", {
        data: { runner: record.runnerId, word: record.word },
      })
      return this.machineOf(record)
    } finally {
      connection.close()
    }
  }

  remove(id: string): void {
    if (!this.options.records.remove(id))
      throw new DomainError("NOT_FOUND", "This runner isn't linked to that machine.")
    this.stop(id)
    this.sessions?.revokeLink(id)
    for (const [invite, kept] of this.invites) if (kept.runnerId === id) this.invites.delete(invite)
    this.log.info("link.removed", "A link was removed.", { data: { runner: id } })
    this.attachment?.removed(id)
    this.changed()
  }

  rename(id: string, word: string): Machine {
    const folded = projectWord(word)
    if (folded === "")
      throw new DomainError("CONFLICT", "A machine's word needs a letter or a digit.")
    const record = this.options.records.find(id)
    if (record === undefined)
      throw new DomainError("NOT_FOUND", "This runner isn't linked to that machine.")
    const taken = this.options.records.words()
    taken.delete(record.word)
    if (taken.has(folded))
      throw new DomainError("CONFLICT", `Another machine here goes by "${folded}".`)
    this.options.records.rename(id, folded)
    this.changed()
    return this.machineOf(this.options.records.find(id)!)
  }

  // ---- link.* -----------------------------------------------------------------------------

  /** Trades the invite `session` proved itself with for a credential bound to `runner`. */
  pair(runner: RunnerRef, session: Session): { runner: RunnerRef; credential: string } {
    const principal = session.principal
    const id = principal !== undefined && "invite" in principal ? principal.invite.id : undefined
    const invite = id === undefined ? undefined : this.invites.get(id)
    if (invite === undefined || invite.expiresAt <= this.now())
      throw new DomainError("FORBIDDEN", "That invite is spent or has expired.")
    if (invite.runnerId !== undefined && invite.runnerId !== runner.id)
      throw new DomainError("FORBIDDEN", "That invite was used by another runner.")
    if (runner.id === this.options.self.id)
      throw new DomainError("CONFLICT", "A runner can't link to itself.")
    // An invite adds a machine: it never takes over one linked already, whose id anyone it
    // greeted knows. Only pairing again with the invite that paired it, its answer lost, may.
    if (invite.runnerId !== runner.id && this.options.records.find(runner.id) !== undefined)
      throw new DomainError(
        "CONFLICT",
        "This runner is linked to that machine already: remove it there first to link it again.",
      )
    const credential = mintCredential(linkCredential)
    this.keep(runner, {
      dials: false,
      keyId: credential.id,
      secretHash: new Uint8Array(secretHash(credential, linkCredential)),
    })
    invite.runnerId = runner.id
    invite.keyId = credential.id
    this.log.info("link.paired", "Another runner paired with an invite, and dials here.", {
      data: { runner: runner.id },
    })
    return { runner: this.self(), credential: credential.token }
  }

  /** The other runner's greeting on a connection: who it is, by its credential, and its name. */
  hello(runner: RunnerRef, session: Session): { runner: RunnerRef } {
    const principal = session.principal
    const link = principal !== undefined && "link" in principal ? principal.link : undefined
    if (link === undefined || link.runnerId !== runner.id)
      throw new DomainError("FORBIDDEN", "A link greets as the runner its credential was given to.")
    const record = this.options.records.find(runner.id)
    if (record === undefined)
      throw new DomainError("FORBIDDEN", "This runner isn't linked to that one.")
    if (record.name !== runner.name) this.options.records.named(runner.id, runner.name)
    this.greeted.set(session.id, runner.id)
    this.changed()
    return { runner: this.self() }
  }

  /** Whether `session`'s `link.hello` passed: until it has, no other `link.*` call is served. */
  greetedOn(session: Session): boolean {
    return this.greeted.has(session.id)
  }

  /** A session ended: a link's way in, if its hello had passed. */
  ended(session: Session): void {
    if (this.greeted.delete(session.id)) this.changed()
  }

  /** Ends every link's connection, for the runner closing. */
  close(): void {
    this.closed = true
    // A map's own iteration goes on past the entry it just deleted.
    for (const id of this.live.keys()) this.stop(id)
  }

  // ---- For messaging (links/messages.ts) --------------------------------------------------

  /** Adds messaging's part: a removal's sweep, and what a machine says of its runner's projects. */
  attach(attachment: LinkAttachment): void {
    this.attachment = attachment
    this.changed()
  }

  /** The linked runner of id `runnerId`, by its name and the word it goes by here. */
  runner(runnerId: string): { id: string; name: string; word: string } | undefined {
    const record = this.options.records.find(runnerId)
    return record && { id: record.runnerId, name: record.name, word: record.word }
  }

  /** The linked runners' ids, oldest link first. */
  runners(): readonly string[] {
    return this.options.records.all().map(({ runnerId }) => runnerId)
  }

  /**
   * The other runner's session on the link's connection, once this runner's hello passed on
   * it; undefined while the link isn't up that way.
   */
  session(runnerId: string): LinkSession | undefined {
    const live = this.live.get(runnerId)
    if (live?.hello !== "passed" || live.wire.status.value.state !== "connected") return undefined
    try {
      return live.wire.session()
    } catch {
      return undefined
    }
  }

  /** Calls `listener` once the machines change, until the function it returns is called. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Something a machine says changed outside the links, as the messages waiting for it. */
  refresh(): void {
    this.changed()
  }

  // ---- Running links ---------------------------------------------------------------------

  private self(): RunnerRef {
    return { id: this.options.self.id, name: this.options.self.name }
  }

  // Keeps a link to `runner` reached as `reach`: a new one, or one paired again, which drops
  // the earlier credential and connection.
  private keep(runner: RunnerRef, reach: LinkReach): LinkRecord {
    const { records } = this.options
    const earlier = records.find(runner.id)
    if (earlier === undefined) {
      if (records.all().length >= maxMachines)
        throw new DomainError(
          "CONFLICT",
          `This runner is linked to ${maxMachines} machines; remove one first.`,
        )
      records.add({
        runnerId: runner.id,
        name: runner.name,
        word: wordFor(runner.name, records.words()),
        reach,
        createdAt: this.now(),
      })
    } else {
      records.reach(runner.id, reach)
      if (earlier.name !== runner.name) records.named(runner.id, runner.name)
      this.stop(runner.id)
      this.sessions?.revokeLink(runner.id)
    }
    const record = records.find(runner.id)!
    this.start(record)
    this.changed()
    return record
  }

  private start(record: LinkRecord): void {
    const { sessions } = this
    if (this.closed || sessions === undefined) return
    const runnerId = record.runnerId
    const stop = new AbortController()
    let transport: Transport
    let arrive: ((half: Channel) => void) | undefined
    if (record.reach.dials) {
      transport = dial(record.reach.url, {
        ...guards,
        token: record.reach.outbound,
        server: runnerId,
        // The other runner's calls come back on the socket this one opened: they are the link's.
        serve: (half) =>
          void serveChannel(sessions, half, {
            verify: () => {
              const current = this.options.records.find(runnerId)
              return current !== undefined && { link: { runnerId, name: current.name } }
            },
            maxCalls: 32,
          }),
        ...(this.options.socket !== undefined && { socket: this.options.socket }),
      })
    } else {
      const door = inbound()
      transport = door
      arrive = (half) => door.arrive(half)
    }
    const wire = keep({
      contract,
      transport,
      revision: compatibility.revision,
      oldestServer: compatibility.oldestRunner,
      outputs: answerReaders,
      // The listener can't dial: each attempt waits for the dialler, which backs off itself.
      ...(arrive !== undefined
        ? { retryDelay: () => 0 }
        : this.options.retryDelay !== undefined && { retryDelay: this.options.retryDelay }),
    })
    const live: Live = { wire, ...(arrive && { arrive }), hello: undefined, tried: false, stop }
    this.live.set(runnerId, live)
    void this.follow(runnerId, live)
  }

  private stop(runnerId: string): void {
    const live = this.live.get(runnerId)
    if (live === undefined) return
    this.live.delete(runnerId)
    live.stop.abort()
    live.wire.close()
  }

  // Greets the other runner on each connection, and says how the link stands as it changes.
  private async follow(runnerId: string, live: Live): Promise<void> {
    const { wire } = live
    // The status before any attempt: past it, the link has been tried.
    const untried = wire.status.value
    let epoch: string | undefined
    while (!live.stop.signal.aborted) {
      const status = wire.status.value
      if (status.state === "closed") return
      if (status.state === "connected" && status.epoch !== epoch) {
        epoch = status.epoch
        live.tried = true
        live.hello = undefined
        this.changed()
        try {
          const session = wire.session()
          // eslint-disable-next-line no-await-in-loop -- One greeting per connection, in turn.
          const answer = await session.client.link.hello({ runner: this.self() })
          if (answer.runner.id !== runnerId)
            throw new WireError("UNAUTHORIZED", "Another runner answered.", {
              data: { reason: otherServer },
            })
          const record = this.options.records.find(runnerId)
          if (record !== undefined && record.name !== answer.runner.name)
            this.options.records.named(runnerId, answer.runner.name)
          live.hello = "passed"
        } catch (error) {
          // A call's refusal comes as the client's own error, made a wire error here.
          const refused = normalize(error)
          live.hello =
            refused instanceof WireError ? refused : new WireError("DISCONNECTED", "Lost.")
          if (live.hello.code !== "DISCONNECTED")
            this.log.warn("link.unwelcome", "A linked runner refused this one's hello.", {
              data: { runner: runnerId, code: live.hello.code },
            })
        }
        this.changed()
        continue
      }
      if (status.state === "reconnecting") {
        if (live.hello !== undefined || epoch !== undefined) {
          live.hello = undefined
          epoch = undefined
        }
        if (status !== untried) live.tried = true
        this.changed()
      }
      // eslint-disable-next-line no-await-in-loop -- The link's states follow one another.
      await Promise.race([wire.status.next(), aborted(live.stop.signal)])
    }
  }

  private machineOf(record: LinkRecord): Machine {
    return {
      id: record.runnerId,
      name: record.name,
      word: record.word,
      url: record.reach.dials ? record.reach.url : null,
      state: this.stateOf(record.runnerId),
      since: record.createdAt,
      ...this.attachment?.machine(record.runnerId),
    }
  }

  private stateOf(runnerId: string): MachineState {
    const live = this.live.get(runnerId)
    const out = live?.wire.status.value.state === "connected" && live.hello === "passed"
    const back = [...this.greeted.values()].includes(runnerId)
    if (out && back) return "connected"
    if (out || back) return "partly-linked"
    if (live === undefined || !live.tried) return "connecting"
    const status = live.wire.status.value
    const error =
      live.hello instanceof WireError ? live.hello : "error" in status ? status.error : undefined
    if (error?.code === "UNAUTHORIZED" || error?.code === "FORBIDDEN") return "refused"
    if (error?.code === "INCOMPATIBLE_PROTOCOL" || error?.code === "UNSUPPORTED")
      return "incompatible"
    return "unreachable"
  }

  // Tells the watchers, once what they would read differs from what they last read.
  private changed(): void {
    const shown = JSON.stringify(this.list())
    if (shown === this.shown) return
    this.shown = shown
    for (const listener of this.listeners) listener()
  }
  private shown = ""
}

const aborted = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) resolve()
    else signal.addEventListener("abort", () => resolve(), { once: true })
  })

// Why joining failed, as the person is told.
const joinRefused = (error: unknown): DomainError => {
  if (error instanceof DomainError) return error
  // A call's refusal comes as the client's own error, made a wire error here.
  const normalized = normalize(error)
  const code = normalized instanceof WireError ? normalized.code : undefined
  if (code === "UNAUTHORIZED" || code === "FORBIDDEN")
    return new DomainError(
      "FORBIDDEN",
      "That invite was refused: it is spent, expired or mistyped.",
    )
  // The other runner's own refusal, as linked already or full, says why in its words.
  if (code === "CONFLICT" && normalized instanceof Error)
    return new DomainError("CONFLICT", normalized.message)
  if (code === "INCOMPATIBLE_PROTOCOL" || code === "UNSUPPORTED")
    return new DomainError(
      "CONFLICT",
      "That runner and this one are too far apart in versions to link: update the older.",
    )
  return new DomainError("CONFLICT", "That runner couldn't be reached at that address.")
}

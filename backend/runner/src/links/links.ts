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
  readRelayLink,
  relayLinkUrl,
  type LinkDropInput,
  type Machine,
  type MachineInvite,
  type MachineState,
  type RelayAddress,
  type RunnerRef,
} from "@novadeck/protocol"
import { normalize, WireError, type Channel } from "@novadeck/wire"
import { connect, keep, serves, type Transport } from "@novadeck/wire/client"
import {
  dial,
  dialOver,
  inbound,
  otherServer,
  revokeGraceMs,
  serveChannel,
  type DialOptions,
  type Opened,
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
import { verifiedWss as socketVerifiedWss } from "./transport.js"

/** An invite's credential: shaped as a link's, kept in memory only. */
export const inviteCredential: CredentialKind = { prefix: "ndi_", label: "invite" }

/** How long an invite is good for. */
export const inviteMs = 10 * 60_000
// How many invites are good at once; a new one past them drops the oldest.
const maxInvites = 16
// How long `machines.join` waits to reach the other runner and pair.
const joinMs = 15_000
// How long `machines.join` waits for a machine removed here to be told, before linking it again.
const toldMs = 8_000
// How long the other runner has to forget a removed link (`link.drop`) once asked.
const dropMs = 10_000
// How long a removed link is kept for the other runner to be told: past it, it never will be.
export const removedMs = 30 * 24 * 60 * 60_000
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
  /**
   * What a machine adds for its runner: the projects it has, the messages waiting for it, and
   * its door and its updates, as it last told.
   */
  readonly machine: (runnerId: string) => Pick<Machine, "projects" | "waiting" | "door" | "server">
}

type Invite = {
  readonly hash: Uint8Array
  readonly expiresAt: number
  // The runner that paired with it, and the credential it was given, once one has.
  runnerId?: string
  keyId?: string
}

// The two halves of one socket, tied to the exact credential that opened it.
type Connection = {
  readonly channel: Channel
  readonly incoming: Session
  readonly keyId: string
  readonly verifiedWss: boolean
}

// A link as it runs: the connection this runner calls the other on, and how that went.
type Live = {
  readonly wire: Wire
  // Set while the listener waits for the dialler: hands its next socket's half to `wire`.
  readonly arrive?: (half: Channel, session: Session) => void
  // This runner's `link.hello` on the current connection: passed, or what refused it.
  hello: "passed" | WireError | undefined
  connection?: Connection
  // Whether the wire was ever tried: before, the link is `connecting`.
  tried: boolean
  readonly stop: AbortController
}

export type LinksOptions = {
  readonly records: LinkRecords
  /** This runner, as its handshake names it. */
  readonly self: ServerIdentity
  /**
   * Where other runners reach this one (NOVADECK_PUBLIC_URL, or the address a desktop app's
   * listener was given, read at each invite); none makes no invite.
   */
  readonly publicUrl?: string | (() => string | undefined)
  /** What an invite refused for want of an address says to do: set NOVADECK_PUBLIC_URL, unless told. */
  readonly noAddress?: string
  readonly now?: () => number
  readonly log?: Log
  /** Options for the sockets this runner dials, as a test's own host lookup. */
  readonly socket?: Parameters<typeof dial>[1]["socket"]
  /** How other computers are reached through a relay; none where this runner can't. */
  readonly relay?: {
    readonly open: (
      address: RelayAddress,
      credential: string,
      signal: AbortSignal,
    ) => Promise<Opened>
    /** A machine paired with this one on `session`, whichever way it came. */
    readonly paired: (runnerId: string, session: Session) => void
    /** What the links are changed: one may have ended. */
    readonly changed: () => void
  }
  /** How long the link waits before trying again; the wire's backoff where unset. */
  readonly retryDelay?: (attempt: number, error: WireError) => number
}

/**
 * The link URL a runner's public address names: its `/api/link`, over ws or wss. An address on a
 * relay stays as it is.
 */
export const linkUrl = (address: string): string => {
  const relay = readRelayLink(address)
  if (relay !== undefined) return relayLinkUrl(relay)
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

/**
 * The runner's links: its machines, their invites, and the connections that keep them. A
 * machine removed here keeps its link until the other runner is told to forget it too
 * (`link.drop`), after what waits for it (`beforeDrop`): no longer a machine, nor listed.
 */
export class Links {
  private sessions: Sessions | undefined
  private readonly live = new Map<string, Live>()
  private readonly invites = new Map<string, Invite>()
  // The sessions whose `link.hello` passed, by session id: each the link's other direction.
  private readonly greeted = new Map<string, string>()
  private readonly secureGreetings = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private attachment: LinkAttachment | undefined
  // What goes to a removed machine before it is told to forget the link, as the revokes waiting
  // for it; and the removed machines being told now.
  private readonly beforeDrop = new Set<(runnerId: string, session: LinkSession) => Promise<void>>()
  private readonly telling = new Set<string>()
  private readonly tellAgain = new Set<string>()
  private readonly dropTimers = new Map<string, ReturnType<typeof setTimeout>>()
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
    for (const record of this.options.records.all()) {
      // One removed so long ago that its runner will never be told is forgotten as it is.
      if (
        record.removedAt !== undefined &&
        record.removedAt + removedMs <= this.now() &&
        !this.retainedPeer(record.runnerId)
      )
        this.options.records.remove(record.runnerId)
      else this.start(record)
    }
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
    this.live.get(principal.link.runnerId)?.arrive?.(half, session)
  }

  // ---- machines.* ------------------------------------------------------------------------

  private poolStatus?: (
    id: string,
  ) => Pick<Machine, "pool" | "poolProblem" | "blocking" | "machinesOff">
  private poolChanged?: () => void
  private poolRestricted: ((id: string) => boolean) | undefined
  // Latched until explicit cleanup: clearing a release predicate never restores ordinary rights.
  private readonly retainedOnly = new Set<string>()
  private readonly recoveryViews = new WeakMap<LinkSession, LinkSession>()
  private readonly recoverySources = new WeakMap<LinkSession, LinkSession>()
  private readonly retiring = new Set<string>()
  private poolDrop: ((id: string) => Exclude<LinkDropInput, undefined> | undefined) | undefined

  attachPool(
    status: (id: string) => Pick<Machine, "pool" | "poolProblem" | "blocking" | "machinesOff">,
    changed: () => void,
    restricted?: (id: string) => boolean,
    dropped?: (id: string) => Exclude<LinkDropInput, undefined> | undefined,
  ): void {
    this.poolStatus = status
    this.poolChanged = changed
    this.poolRestricted = restricted
    this.poolDrop = dropped
    this.fenceRetained()
  }
  refreshPool(): void {
    this.changed()
  }

  /** A retained credential has recovery rights only, even on a previously admitted session. */
  restricted(session: Session): boolean {
    const principal = session.principal
    return (
      principal !== undefined && "link" in principal && this.retainedPeer(principal.link.runnerId)
    )
  }

  private retainedPeer(id: string): boolean {
    return this.retainedOnly.has(id) || this.poolRestricted?.(id) === true
  }

  private fenceRetained(): void {
    for (const record of this.options.records.all()) {
      if (
        this.poolRestricted?.(record.runnerId) !== true ||
        this.retainedOnly.has(record.runnerId) ||
        this.retiringPeer(record.runnerId)
      )
        continue
      this.retainedOnly.add(record.runnerId)
      // Closing the old sessions ends ordinary streams and invalidates queued raw client refs.
      // The exact credential stays enabled and reconnects for recovery calls only.
      this.stop(record.runnerId)
      this.sessions?.revokeLink(record.runnerId)
      this.start(record)
    }
  }

  list(): Machine[] {
    return this.linked().map((record) => this.machineOf(record))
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

  private inviteGeneration = 0
  clearInvites(): void {
    this.inviteGeneration++
    this.invites.clear()
  }

  /** Whether other runners can reach this one directly now. */
  direct(): boolean {
    return this.address() !== undefined
  }

  private address(): string | undefined {
    const { publicUrl } = this.options
    return typeof publicUrl === "function" ? publicUrl() : publicUrl
  }

  /** An invite to link to this runner: at `relay`, where given, else at its own address. */
  invite(relay?: RelayAddress): MachineInvite {
    const address = relay === undefined ? this.address() : relayLinkUrl(relay)
    if (address === undefined)
      throw new DomainError(
        "CONFLICT",
        `This runner has no address other runners reach it at. ${this.options.noAddress ?? "Set NOVADECK_PUBLIC_URL."}`,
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
    const generation = this.inviteGeneration
    const joined = this.joining.then(() => this.joinOnce(address, invite, generation))
    this.joining = joined.catch(() => {})
    return joined
  }
  private joining: Promise<unknown> = Promise.resolve()

  // Why joining failed, as the person is told. A failure that isn't the other runner's refusal
  // tells them only that it couldn't be reached, so what broke it is logged.
  // Where the relay said why, `why` is that.
  private joinFailed(error: unknown, why?: string): DomainError {
    const refused = joinRefused(error)
    if (refused.message !== unreachable) return refused
    this.log.warn("link.join-failed", "Joining another runner failed.", { err: error })
    return why === undefined ? refused : new DomainError("CONFLICT", why)
  }

  private async joinOnce(address: string, invite: string, generation: number): Promise<Machine> {
    const url = linkUrl(address)
    const signal = AbortSignal.timeout(joinMs)
    let verifiedWss = false
    let why: string | undefined
    const wire = connect({
      contract,
      transport: this.dial(url, {
        token: invite,
        opened: (verified) => {
          verifiedWss = verified
        },
        failed: (words) => {
          why = words
        },
        // Nothing is served on a pairing socket: the other side calls back only on a link's.
        serve: () => {},
      }),
      revision: compatibility.revision,
      oldestServer: compatibility.oldestRunner,
      outputs: answerReaders,
      signal,
    }).catch((error: unknown) => {
      throw this.joinFailed(error, why)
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
      if (this.retainedPeer(server.id))
        throw new DomainError("CONFLICT", "That machine still has pool recovery work.")
      const known = this.machine(server.id)
      if (known !== undefined)
        throw new DomainError(
          "CONFLICT",
          `This runner is linked to ${known.word} already: remove it first to link it again.`,
        )
      // One removed here is told first, which it is as soon as the link to it is up.
      const untold = await this.told(server.id, signal)
      // Full here is said before pairing, or the other runner would keep a link this one can't.
      if (this.linked().length >= maxMachines)
        throw new DomainError(
          "CONFLICT",
          `This runner is linked to ${maxMachines} machines; remove one first.`,
        )
      const paired = await session.client.link
        .pair({ runner: this.self(), ...(session.revision >= 50 && { verifiedWss }) }, { signal })
        .catch((error: unknown) => {
          const refused = this.joinFailed(error)
          // It still holds the link this runner removed, not having heard yet.
          if (untold && refused.code === "CONFLICT" && refused.message.includes("linked to that"))
            throw new DomainError(
              "CONFLICT",
              "That runner still holds the link this one removed: remove this one there too, then link with a new invite.",
            )
          throw refused
        })
      if (generation !== this.inviteGeneration)
        throw new DomainError("CONFLICT", "The machine invite expired.")
      if (paired.runner.id !== server.id)
        throw new DomainError("CONFLICT", "Another runner answered than the one at that address.")
      // That runner paired here through an invite of this one's while it answered: that link
      // stands, and this join gives way rather than replace it.
      if (this.machine(server.id) !== undefined)
        throw new DomainError("CONFLICT", "That runner linked to this one meanwhile, by an invite.")
      const record = this.keep(
        paired.runner,
        { dials: true, url, outbound: paired.credential },
        verifiedWss && paired.securePair === true,
      )
      this.log.info("link.joined", "This runner linked to another, which it dials.", {
        data: { runner: record.runnerId, word: record.word },
      })
      return this.machineOf(record)
    } finally {
      connection.close()
    }
  }

  /**
   * Removes the machine: it is no longer one here at once, and the link is kept, on a fresh
   * connection, only to tell the other runner to forget it too, now or once it can be reached.
   */
  remove(id: string): void {
    if (this.poolRestricted?.(id) === true)
      throw new DomainError("CONFLICT", "That machine still has pool recovery work.")
    this.removeNow(id)
  }

  /** Runtime cleanup after a durable subtree release; a committed cut sends only its scoped drop. */
  retire(id: string): void {
    if (this.poolDrop?.(id) === undefined)
      throw new DomainError("CONFLICT", "The completed pool departure is missing.")
    this.retiring.add(id)
    this.removeNow(id, true)
  }

  private retiringPeer(id: string): boolean {
    return (
      this.retiring.has(id) ||
      (this.options.records.find(id)?.removedAt !== undefined && this.poolDrop?.(id) !== undefined)
    )
  }

  private removeNow(id: string, retirement = false): void {
    const released = this.retainedOnly.delete(id)
    const record = this.options.records.find(id)
    if (
      !this.options.records.leave(id, this.now()) &&
      !((released || retirement) && record?.removedAt !== undefined)
    )
      throw new DomainError("NOT_FOUND", "This runner isn't linked to that machine.")
    this.stop(id)
    this.sessions?.revokeLink(id)
    for (const [invite, kept] of this.invites) if (kept.runnerId === id) this.invites.delete(invite)
    this.log.info("link.removed", "A link was removed; the other runner is yet to be told.", {
      data: { runner: id },
    })
    this.attachment?.removed(id)
    this.changed()
    this.start(this.options.records.find(id)!)
  }

  rename(id: string, word: string): Machine {
    const folded = projectWord(word)
    if (folded === "")
      throw new DomainError("CONFLICT", "A machine's word needs a letter or a digit.")
    const record = this.machine(id)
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
  pair(
    runner: RunnerRef,
    session: Session,
    verifiedWss?: boolean,
  ): { runner: RunnerRef; credential: string; securePair?: true } {
    if (this.retainedPeer(runner.id))
      throw new DomainError("CONFLICT", "That machine still has pool recovery work.")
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
    if (invite.runnerId !== runner.id && this.machine(runner.id) !== undefined)
      throw new DomainError(
        "CONFLICT",
        "This runner is linked to that machine already: remove it there first to link it again.",
      )
    const credential = mintCredential(linkCredential)
    this.keep(
      runner,
      {
        dials: false,
        keyId: credential.id,
        secretHash: new Uint8Array(secretHash(credential, linkCredential)),
      },
      verifiedWss === true,
    )
    invite.runnerId = runner.id
    invite.keyId = credential.id
    this.options.relay?.paired(runner.id, session)
    this.log.info("link.paired", "Another runner paired with an invite, and dials here.", {
      data: { runner: runner.id },
    })
    return {
      runner: this.self(),
      credential: credential.token,
      ...(verifiedWss === true && { securePair: true }),
    }
  }

  /** The other runner's greeting on a connection: who it is, by its credential, and its name. */
  hello(runner: RunnerRef, session: Session, verifiedWss?: boolean): { runner: RunnerRef } {
    const principal = session.principal
    const link = principal !== undefined && "link" in principal ? principal.link : undefined
    if (link === undefined || link.runnerId !== runner.id)
      throw new DomainError("FORBIDDEN", "A link greets as the runner its credential was given to.")
    // One removed here is refused, as one never linked: only this runner's hello there passes,
    // to tell it to forget the link.
    const kept = this.options.records.find(runner.id)
    const record =
      kept?.removedAt === undefined || this.retainedPeer(runner.id) || this.retiringPeer(runner.id)
        ? kept
        : undefined
    if (record === undefined)
      throw new DomainError("FORBIDDEN", "This runner isn't linked to that one.")
    // Only the dialler attests to TLS, including when a trusted proxy terminates it.
    if (!record.reach.dials && verifiedWss !== true) this.options.records.insecure(runner.id)
    if (record.name !== runner.name) this.options.records.named(runner.id, runner.name)
    if (!record.reach.dials) {
      if (verifiedWss === true) this.secureGreetings.add(session.id)
      else this.secureGreetings.delete(session.id)
    }
    this.greeted.set(session.id, runner.id)
    this.changed()
    return { runner: this.self() }
  }

  /** Whether `session`'s `link.hello` passed: until it has, no other `link.*` call is served. */
  greetedOn(session: Session): boolean {
    return this.greeted.has(session.id)
  }

  /** Whether this exact live session may carry pool calls now; recheck before committing. */
  poolSessionOn(session: Session): boolean {
    const principal = session.principal
    if (
      !session.authenticated ||
      session.closed ||
      principal === undefined ||
      !("link" in principal)
    )
      return false
    const runnerId = principal.link.runnerId
    const live = this.live.get(runnerId)
    const connection = live?.connection
    return connection?.incoming === session && this.poolSession(runnerId) !== undefined
  }

  /** A pool send's current session. Pass queued work's session to reject a replaced socket. */
  poolSession(runnerId: string, expected?: LinkSession): LinkSession | undefined {
    return this.machine(runnerId) === undefined
      ? undefined
      : this.verifiedSession(runnerId, expected)
  }

  /** The exact TLS-verified connection, including a retained peer's restricted transport. */
  recoverySession(runnerId: string, expected?: LinkSession): LinkSession | undefined {
    const source =
      expected === undefined ? undefined : (this.recoverySources.get(expected) ?? expected)
    const session = this.verifiedSession(runnerId, source)
    if (session === undefined) return undefined
    let view = this.recoveryViews.get(session)
    if (view === undefined) {
      const wrap = (target: object, path: readonly string[]): object =>
        new Proxy(target, {
          get: (node, key) => {
            const value: unknown = Reflect.get(node, key)
            return typeof key === "string" &&
              value !== null &&
              (typeof value === "object" || typeof value === "function")
              ? wrap(value, [...path, key])
              : value
          },
          apply: (node, receiver, args) => {
            if (
              path.length !== 2 ||
              path[0] !== "link" ||
              !["hello", "tunnel", "device", "drop"].includes(path[1]!) ||
              (path[1] === "drop" && args[0] === undefined) ||
              this.verifiedSession(runnerId, session) !== session
            )
              return Promise.reject(
                new WireError("FORBIDDEN", "That connection permits pool recovery calls only."),
              )
            return Reflect.apply(node as (...values: unknown[]) => unknown, receiver, args)
          },
        })
      view = { ...session, client: wrap(session.client, []) as LinkSession["client"] }
      this.recoveryViews.set(session, view)
      this.recoverySources.set(view, session)
    }
    return view
  }

  private verifiedSession(runnerId: string, expected?: LinkSession): LinkSession | undefined {
    const record = this.options.records.find(runnerId)
    const live = this.live.get(runnerId)
    const connection = live?.connection
    const session = this.connectedSession(runnerId)
    if (
      record?.securePair !== true ||
      (record.removedAt !== undefined &&
        !this.retainedPeer(runnerId) &&
        !this.retiringPeer(runnerId)) ||
      connection === undefined ||
      session === undefined ||
      (expected !== undefined && expected !== session) ||
      session.channel !== connection.channel ||
      !connection.channel.open ||
      connection.incoming.closed ||
      !connection.incoming.authenticated ||
      this.greeted.get(connection.incoming.id) !== runnerId ||
      credentialId(record.reach) !== connection.keyId ||
      (record.reach.dials
        ? !connection.verifiedWss
        : !this.secureGreetings.has(connection.incoming.id))
    )
      return undefined
    const principal = connection.incoming.principal
    return principal !== undefined && "link" in principal && principal.link.runnerId === runnerId
      ? session
      : undefined
  }

  recoverySessionOn(session: Session): boolean {
    const principal = session.principal
    if (
      !session.authenticated ||
      session.closed ||
      principal === undefined ||
      !("link" in principal)
    )
      return false
    const id = principal.link.runnerId
    return (
      this.live.get(id)?.connection?.incoming === session && this.recoverySession(id) !== undefined
    )
  }

  /**
   * The other runner removed this one (`link.drop`): this one forgets the link too, the link's
   * connections ending once the answer has gone out.
   */
  dropped(session: Session, released = false): void {
    if (released && !this.recoverySessionOn(session))
      throw new DomainError(
        "FORBIDDEN",
        "A scoped departure needs its current verified connection.",
      )
    const principal = session.principal
    const runnerId = principal !== undefined && "link" in principal ? principal.link.runnerId : ""
    const record = this.options.records.find(runnerId)
    if (record === undefined) return
    if (!released && this.retainedPeer(runnerId))
      throw new DomainError("FORBIDDEN", "That credential is retained for pool recovery only.")
    this.retainedOnly.delete(runnerId)
    this.retiring.delete(runnerId)
    this.options.records.remove(runnerId)
    for (const [invite, kept] of this.invites)
      if (kept.runnerId === runnerId) this.invites.delete(invite)
    this.log.info("link.dropped", "A linked runner removed this one, which forgot it too.", {
      data: { runner: runnerId },
    })
    if (record.removedAt === undefined) this.attachment?.removed(runnerId)
    this.changed()
    setTimeout(() => {
      // Unless closed, or linked again, meanwhile.
      if (this.closed || this.options.records.find(runnerId) !== undefined) return
      this.stop(runnerId)
      this.sessions?.revokeLink(runnerId)
    }, revokeGraceMs)
  }

  /** A session ended: a link's way in, if its hello had passed. */
  ended(session: Session): void {
    this.secureGreetings.delete(session.id)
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
    const record = this.machine(runnerId)
    return record && { id: record.runnerId, name: record.name, word: record.word }
  }

  /** The linked runners' ids, oldest link first. */
  runners(): readonly string[] {
    return this.linked().map(({ runnerId }) => runnerId)
  }

  /** The runners removed here that are yet to be told, as revokes still go to them first. */
  untold(): readonly string[] {
    return this.options.records
      .all()
      .filter((record) => record.removedAt !== undefined && !this.retainedPeer(record.runnerId))
      .map(({ runnerId }) => runnerId)
  }

  /**
   * Calls `hook` with a removed machine's session before it is told to forget the link, as
   * what waits for it goes first; until the function it returns is called.
   */
  onDrop(hook: (runnerId: string, session: LinkSession) => Promise<void>): () => void {
    this.beforeDrop.add(hook)
    return () => this.beforeDrop.delete(hook)
  }

  /**
   * The other runner's session on the link's connection, once this runner's hello passed on
   * it; undefined while the link isn't up that way.
   */
  session(runnerId: string): LinkSession | undefined {
    return this.machine(runnerId) === undefined ? undefined : this.connectedSession(runnerId)
  }

  private connectedSession(runnerId: string): LinkSession | undefined {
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

  /**
   * Whether `runnerId` links to this runner and dials it: one removed here too, until it is told
   * or forgotten.
   */
  comes(runnerId: string): boolean {
    const record = this.options.records.find(runnerId)
    return (
      record !== undefined &&
      !record.reach.dials &&
      (record.removedAt === undefined || record.removedAt + removedMs > this.now())
    )
  }

  // Dials the link URL `url`: a socket to it, or a channel through the relay it names. Either is
  // told of as it opens, and whether phones may be shared over it: only the computer the address
  // names can read what it carries.
  private dial(
    url: string,
    options: Pick<DialOptions, "token" | "serve" | "server"> & {
      readonly opened: (verified: boolean) => void
      /** Why a relay's channel didn't open, to the person. */
      readonly failed?: (words: string) => void
    },
  ): Transport {
    const { relay, socket } = this.options
    const { opened, failed, ...rest } = options
    const address = readRelayLink(url)
    if (address === undefined)
      return dial(url, {
        ...guards,
        ...rest,
        opened: (dialled) => opened(socketVerifiedWss(dialled)),
        ...(socket !== undefined && { socket }),
      })
    return dialOver({
      ...rest,
      open: async (signal) => {
        if (relay === undefined)
          throw new WireError("DISCONNECTED", "This runner can't reach a relay.")
        const channel = await relay.open(address, options.token, signal).catch((error: Error) => {
          failed?.(error.message)
          throw error
        })
        // Only the holder of the address's key can have answered. Where the relay has one address
        // for all, the link hangs on the slot phones use: it can't carry the changes to that very
        // slot, so it is no link to share phones over.
        opened(new URL(address.origin).hostname.startsWith(`${address.slot}.`))
        return channel
      },
    })
  }

  private self(): RunnerRef {
    return { id: this.options.self.id, name: this.options.self.name }
  }

  // Keeps a link to `runner` reached as `reach`: a new one, or one paired again, which drops
  // the earlier credential and connection.
  private keep(runner: RunnerRef, reach: LinkReach, securePair = false): LinkRecord {
    const { records } = this.options
    if (this.retainedPeer(runner.id))
      throw new DomainError("CONFLICT", "That machine still has pool recovery work.")
    const earlier = records.find(runner.id)
    if (earlier === undefined) {
      if (this.linked().length >= maxMachines)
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
        ...(securePair && { securePair: true }),
      })
      // What still runs of an earlier link to it, forgotten moments ago (`dropped`), ends.
      if (this.live.has(runner.id)) {
        this.stop(runner.id)
        this.sessions?.revokeLink(runner.id)
      }
    } else {
      records.reach(runner.id, reach, securePair)
      if (earlier.name !== runner.name) records.named(runner.id, runner.name)
      // Removed here, the other runner not yet told: a machine again.
      if (earlier.removedAt !== undefined)
        records.relink(runner.id, wordFor(runner.name, records.words()))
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
    let arrive: ((half: Channel, session: Session) => void) | undefined
    const incoming = new WeakMap<Channel, Session>()
    let served: Session | undefined
    let verifiedWss = false
    if (record.reach.dials) {
      transport = this.dial(record.reach.url, {
        token: record.reach.outbound,
        server: runnerId,
        opened: (verified) => {
          verifiedWss = verified
        },
        // The other runner's calls come back on the socket this one opened: they are the link's.
        serve: (half) => {
          served = serveChannel(sessions, half, {
            verify: () => {
              const current = this.options.records.find(runnerId)
              return (
                current !== undefined &&
                credentialId(current.reach) === credentialId(record.reach) && {
                  link: { runnerId, name: current.name },
                }
              )
            },
            maxCalls: 32,
          })
        },
      })
    } else {
      const door = inbound()
      transport = door
      arrive = (half, session) => {
        incoming.set(half, session)
        door.arrive(half)
      }
    }
    const base = transport
    transport = {
      // Each channel's own, over a relay.
      get token() {
        return base.token
      },
      connect: async (signal) => {
        const channel = await base.connect(signal)
        // Refuse before the credential handshake, even if socket options followed a redirect.
        if (record.reach.dials && record.securePair === true && !verifiedWss) {
          channel.close()
          throw new WireError("FORBIDDEN", "A secure link requires verified TLS.")
        }
        return channel
      },
      opened: (channel, answer) => {
        void base.opened?.(channel, answer)
        const session = record.reach.dials ? served : incoming.get(channel)
        if (session === undefined) throw new WireError("DISCONNECTED", "No matching link socket.")
        live.connection = {
          channel,
          incoming: session,
          keyId: credentialId(record.reach),
          verifiedWss,
        }
      },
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
    clearTimeout(this.dropTimers.get(runnerId))
    this.dropTimers.delete(runnerId)
    this.tellAgain.delete(runnerId)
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
          const answer = await session.client.link.hello({
            runner: this.self(),
            ...(session.revision >= 50 &&
              this.options.records.find(runnerId)?.reach.dials === true && {
                verifiedWss: live.connection?.verifiedWss === true,
              }),
          })
          // A replaced socket's late greeting grants nothing to its successor.
          if (
            this.live.get(runnerId) !== live ||
            !session.channel.open ||
            wire.session() !== session
          )
            continue
          if (answer.runner.id !== runnerId)
            throw new WireError("UNAUTHORIZED", "Another runner answered.", {
              data: { reason: otherServer },
            })
          const record = this.options.records.find(runnerId)
          if (record !== undefined && record.name !== answer.runner.name)
            this.options.records.named(runnerId, answer.runner.name)
          live.hello = "passed"
          if (
            record?.removedAt !== undefined &&
            (!this.retainedPeer(runnerId) || this.retiringPeer(runnerId))
          )
            void this.tell(runnerId, live)
        } catch (error) {
          // A call's refusal comes as the client's own error, made a wire error here.
          const refused = normalize(error)
          live.hello =
            refused instanceof WireError ? refused : new WireError("DISCONNECTED", "Lost.")
          if (this.forgotThere(runnerId, live.hello)) return
          if (live.hello.code !== "DISCONNECTED")
            this.log.warn("link.unwelcome", "A linked runner refused this one's hello.", {
              data: { runner: runnerId, code: live.hello.code },
            })
        }
        this.changed()
        continue
      }
      if (status.state === "reconnecting") {
        if (this.forgotThere(runnerId, "error" in status ? status.error : undefined)) return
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

  // The links that are machines: every one but those removed here, yet to be told.
  private linked(): LinkRecord[] {
    return this.options.records
      .all()
      .filter((record) => record.removedAt === undefined && !this.retainedPeer(record.runnerId))
  }

  // The machine of runner id `runnerId`: undefined for one not linked, or removed here.
  private machine(runnerId: string): LinkRecord | undefined {
    const record = this.options.records.find(runnerId)
    return record?.removedAt === undefined && !this.retainedPeer(runnerId) ? record : undefined
  }

  // Tells a machine removed here to forget the link too, after what waits for it, over the
  // link's connection `live` once its hello passed; then forgets it here. What fails is tried
  // again on the next connection.
  private async tell(runnerId: string, live: Live): Promise<void> {
    if (this.retainedPeer(runnerId) && !this.retiringPeer(runnerId)) return
    if (this.telling.has(runnerId)) {
      if (this.retiringPeer(runnerId)) this.tellAgain.add(runnerId)
      return
    }
    clearTimeout(this.dropTimers.get(runnerId))
    this.dropTimers.delete(runnerId)
    this.telling.add(runnerId)
    try {
      const session = live.wire.session()
      const scoped = this.poolDrop?.(runnerId)
      if (this.retiringPeer(runnerId) && scoped === undefined) return
      if (scoped !== undefined) {
        if (session.revision < 52 || this.recoverySession(runnerId, session) === undefined) return
        await session.client.link.drop(scoped, { signal: AbortSignal.timeout(dropMs) })
        if (this.recoverySession(runnerId, session) === undefined) return
      } else {
        for (const hook of this.beforeDrop) {
          if (this.retainedPeer(runnerId)) return
          // eslint-disable-next-line no-await-in-loop -- Each goes before the drop, in turn.
          await hook(runnerId, session)
        }
        if (this.retainedPeer(runnerId)) return
        if (
          this.options.records.revokes(runnerId).length > 0 &&
          serves(contract, ["link", "device"], session.revision)
        )
          throw new Error("Revokes still wait for that runner.")
        if (serves(contract, ["link", "drop"], session.revision))
          await session.client.link.drop(undefined, { signal: AbortSignal.timeout(dropMs) })
      }
      // Closed, linked again meanwhile, or already forgotten.
      if (
        this.closed ||
        this.live.get(runnerId) !== live ||
        (this.retainedPeer(runnerId) && !this.retiringPeer(runnerId))
      )
        return
      if (this.options.records.find(runnerId)?.removedAt === undefined) return
      this.forget(runnerId)
      this.log.info("link.told", "A machine removed here was told to forget the link too.", {
        data: { runner: runnerId },
      })
    } catch (error) {
      this.log.info("link.drop-waits", "A machine removed here is yet to be told.", {
        data: { runner: runnerId },
        err: error,
      })
    } finally {
      this.telling.delete(runnerId)
      if (
        !this.closed &&
        this.retiringPeer(runnerId) &&
        this.options.records.find(runnerId) !== undefined
      ) {
        const again = this.tellAgain.delete(runnerId)
        const retry = () => {
          this.dropTimers.delete(runnerId)
          const current = this.live.get(runnerId)
          if (current?.hello === "passed") void this.tell(runnerId, current)
        }
        if (again) queueMicrotask(retry)
        else {
          const timer = setTimeout(retry, 15_000)
          timer.unref()
          this.dropTimers.set(runnerId, timer)
        }
      }
    }
  }

  // A machine removed here refused this runner's credential or hello: it forgot the link
  // already, as by its own remove, and this one forgets it too.
  private forgotThere(runnerId: string, error: WireError | undefined): boolean {
    if (this.closed || (this.retainedPeer(runnerId) && !this.retiringPeer(runnerId))) return false
    if (error?.code !== "UNAUTHORIZED" && error?.code !== "FORBIDDEN") return false
    // Another runner answering at its address says nothing of what it keeps.
    const data: unknown = error.data
    if (
      typeof data === "object" &&
      data !== null &&
      "reason" in data &&
      data.reason === otherServer
    )
      return false
    if (this.options.records.find(runnerId)?.removedAt === undefined) return false
    this.forget(runnerId)
    this.log.info("link.forgot-there", "A machine removed here had forgotten the link already.", {
      data: { runner: runnerId },
    })
    return true
  }

  // Forgets a removed link here for good.
  private forget(runnerId: string): void {
    if (this.retainedPeer(runnerId) && !this.retiringPeer(runnerId)) return
    this.retainedOnly.delete(runnerId)
    this.retiring.delete(runnerId)
    this.options.records.remove(runnerId)
    this.stop(runnerId)
    this.sessions?.revokeLink(runnerId)
  }

  /**
   * Waits, up to `toldMs`, for a machine removed here to be told; whether one is still untold.
   */
  private async told(runnerId: string, signal: AbortSignal): Promise<boolean> {
    const deadline = Date.now() + toldMs
    while (this.options.records.find(runnerId)?.removedAt !== undefined) {
      if (signal.aborted || Date.now() >= deadline) return true
      // eslint-disable-next-line no-await-in-loop -- Polls the store until it's gone.
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return false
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
      ...this.poolStatus?.(record.runnerId),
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
    // A link's last states, once the runner closed, go to no one: its store is closed too.
    if (this.closed) return
    this.fenceRetained()
    for (const record of this.options.records.all()) {
      const live = this.live.get(record.runnerId)
      if (
        record.removedAt !== undefined &&
        this.retiringPeer(record.runnerId) &&
        live?.hello === "passed" &&
        this.recoverySession(record.runnerId) !== undefined
      )
        void this.tell(record.runnerId, live)
    }
    this.poolChanged?.()
    this.options.relay?.changed()
    const shown = JSON.stringify(this.list())
    if (shown === this.shown) return
    this.shown = shown
    for (const listener of this.listeners) listener()
  }
  private shown = ""
}

export const credentialId = (reach: LinkReach): string =>
  reach.dials ? (readCredential(reach.outbound, linkCredential)?.id ?? "") : reach.keyId

const aborted = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) resolve()
    else signal.addEventListener("abort", () => resolve(), { once: true })
  })

// Why joining failed, as the person is told.
const unreachable = "That runner couldn't be reached at that address."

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
  return new DomainError("CONFLICT", unreachable)
}

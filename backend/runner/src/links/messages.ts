// What linked runners tell each other for their agents' messages (architecture/multi-runner.md,
// step 2), over the links: each runner's roster of agents and projects, which the other keeps
// (`link.roster`, `links.roster`); the posts of messages for the other's agents, one link's in
// order (`link.post`); where the posts it accepted stand (`link.follow`); and the person's
// release and stop of a thread the two share (`link.release`, `link.stop`). Messaging judges and
// keeps the messages (messaging/linked.ts); this part only carries them, and answers for the
// other runner's calls.
import type { Log } from "@novadeck/log"
import {
  maxFollowed,
  maxMachineProjects,
  type FollowChange,
  type LinkedAgent,
  type LinkPost,
  type LinkPostAnswer,
  type Machine,
  type Door,
  type ServerState,
  type RosterChange,
} from "@novadeck/protocol"
import { normalize, WireError } from "@novadeck/wire"
import type { Session } from "@novadeck/wire/server"

import { DomainError } from "../errors.js"
import { logs } from "../log.js"
import { projectWord, type Place } from "../messaging/addresses.js"
import type { Linked, ThreadAction } from "../messaging/linked.js"
import type { Messaging } from "../messaging/messaging.js"
import type { LinkedRunner, RemotePlace, Remotes } from "../messaging/remotes.js"
import type { Links, LinkSession } from "./links.js"
import type { LinkRecords } from "./records.js"

/** How often a served roster or follow is read again for changes. */
const pollMs = 1_000
/** How long after a change a kept roster is written, so a busy one writes seldom. */
const keepMs = 5_000

type RosterProject = Extract<RosterChange, { type: "project" }>

/**
 * A linked runner's agent, as its roster last said, and when this runner heard it (epoch ms, by
 * its own clock): its durations count from then.
 */
export type Heard = { readonly agent: LinkedAgent; readonly at: number }

/** A linked runner's roster, as this runner keeps it; its door only while its link is up. */
type Kept = {
  readonly agents: Map<string, Heard>
  readonly projects: Map<string, RosterProject>
  door?: Door
  // Its updates as it last told, kept while the link is down: null where it isn't a server
  // install; undefined where it told none (before 49).
  server?: ServerState | null
}

/** A roster's agent with its durations counted on to `now` from when it was heard. */
export const aged = ({ agent, at }: Heard, now: number): LinkedAgent => {
  const more = Math.max(0, (now - at) / 1000)
  return {
    ...agent,
    for: agent.for === null ? null : agent.for + more,
    ...(agent.reused && {
      reused: { ...agent.reused, given: agent.reused.given + more, ago: agent.reused.ago + more },
    }),
  }
}

/**
 * What tells a roster's change from the last one sent: its durations as the instants they count
 * from, to the second, so one that only grew older isn't sent again.
 */
export const rosterKey = (change: RosterChange, now: number): string => {
  if (change.type !== "agent") return JSON.stringify(change)
  const since = (seconds: number) => Math.round(now / 1000 - seconds)
  const { agent } = change
  return JSON.stringify({
    ...agent,
    for: agent.for === null ? null : since(agent.for),
    ...(agent.reused && {
      reused: { ...agent.reused, given: since(agent.reused.given), ago: since(agent.reused.ago) },
    }),
  })
}

/** What a link runs while it is up: the calls this runner keeps open on it. */
type Running = { readonly epoch: string; readonly stop: AbortController }

export type LinkMessagesOptions = {
  readonly links: Links
  readonly records: LinkRecords
  readonly messaging: Messaging
  /** This runner's agents, as its roster lists them, durations as of `now`. */
  readonly roster: (now: number) => readonly LinkedAgent[]
  /** This runner's projects. */
  readonly projects: () => readonly Place[]
  /** This runner's id, which its projects' home claims name. */
  readonly self: string
  /** Where a phone or browser comes in through this runner, as its roster tells (since 39). */
  readonly door?: () => Door
  /** This runner's updates, where it is a server install, as its roster tells (since 49). */
  readonly server?: () => ServerState | null
  readonly pollMs?: number
  readonly log?: Log
  readonly now?: () => number
}

const empty = (): Kept => ({ agents: new Map(), projects: new Map() })

/** Whether an error says only that the link went down, so the work resumes on the next. */
const lost = (error: unknown): boolean => {
  const normalized = normalize(error)
  return (
    !(normalized instanceof WireError) ||
    normalized.code === "DISCONNECTED" ||
    normalized.code === "CLOSED" ||
    normalized.code === "TIMEOUT"
  )
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener("abort", done, { once: true })
  })

// A follow change's key, as `Linked.everything` keys them.
const followKey = (change: FollowChange) =>
  change.type === "message" ? `m:${change.id}` : change.type === "thread" ? `t:${change.id}` : ""

/**
 * A follow's change as compared, at `now`: its durations as the instants they count from, to
 * the second, so one that only grew older isn't sent again.
 */
export const followShown = (change: FollowChange, now: number): string => {
  if (change.type !== "message") return JSON.stringify(change)
  const since = (seconds: number) => Math.round(now / 1000 - seconds)
  return JSON.stringify({
    ...change,
    deliveredAgo: change.deliveredAgo === null ? null : since(change.deliveredAgo),
    ...(change.waits && { waits: { ...change.waits, for: since(change.waits.for) } }),
  })
}

// Each change as compared, by key.
const shownOf = (all: ReadonlyMap<string, FollowChange>, now: number) =>
  new Map([...all].map(([key, change]) => [key, followShown(change, now)]))

// The most agents a linked runner's roster is kept with.
const maxRosterAgents = 4096

/** The messages linked runners' agents and this runner's send each other, over the links. */
export class LinkMessages implements Remotes {
  private readonly kept = new Map<string, Kept>()
  private readonly running = new Map<string, Running>()
  // The links whose post queue runs, and those asked to run again once it has.
  private readonly pumping = new Set<string>()
  private readonly again = new Set<string>()
  // Sends waiting on their posts' answers, each told after every answer.
  private readonly waiters = new Set<() => void>()
  private readonly keeping = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly unsubscribe: () => void
  private readonly log: Log
  private readonly pollMs: number
  private closed = false

  constructor(private readonly options: LinkMessagesOptions) {
    this.log = options.log ?? logs.for("links")
    this.pollMs = options.pollMs ?? pollMs
    for (const runnerId of options.links.runners()) this.kept.set(runnerId, this.restore(runnerId))
    options.links.attach({
      removed: (runnerId) => this.removed(runnerId),
      machine: (runnerId) => this.machine(runnerId),
    })
    this.unsubscribe = options.links.subscribe(() => this.follow())
    options.messaging.remote.connect(this)
    this.follow()
  }

  private now(): number {
    return (this.options.now ?? Date.now)()
  }

  private get linked(): Linked {
    return this.options.messaging.remote.linked
  }

  /** Stops every call this runner keeps open on the links, and writes what it kept. */
  close(): void {
    this.closed = true
    this.unsubscribe()
    for (const { stop } of this.running.values()) stop.abort()
    this.running.clear()
    for (const [runnerId, timer] of this.keeping) {
      clearTimeout(timer)
      this.keep(runnerId)
    }
    this.keeping.clear()
    for (const waiter of this.waiters) waiter()
  }

  // ---- Remotes: what messaging asks of the links ----------------------------------------------

  places(): readonly RemotePlace[] {
    return this.options.links.runners().flatMap((runnerId) => {
      const runner = this.options.links.runner(runnerId)
      const kept = this.kept.get(runnerId)
      if (!runner || !kept) return []
      return [...kept.projects.values()].map(({ id, name }) => ({ id, name, runner }))
    })
  }

  agentsIn(runnerId: string, projectId: string): readonly LinkedAgent[] {
    const heard = [...(this.kept.get(runnerId)?.agents.values() ?? [])]
    const now = this.now()
    return heard.filter(({ agent }) => agent.projectId === projectId).map((each) => aged(each, now))
  }

  runner(runnerId: string): LinkedRunner | undefined {
    return this.options.links.runner(runnerId)
  }

  listed(terminalId: string): boolean {
    for (const kept of this.kept.values()) if (kept.agents.has(terminalId)) return true
    return false
  }

  reachable(runnerId: string): boolean {
    return this.options.links.session(runnerId) !== undefined
  }

  post(messageId: string): void {
    const runnerId = this.options.messaging.remote.runnerOf(messageId)
    if (runnerId === undefined) return
    this.options.links.refresh()
    void this.pump(runnerId)
  }

  pass(threadId: string): void {
    const runnerId = this.options.messaging.remote.threadRunner(threadId)
    if (runnerId !== undefined) void this.pump(runnerId)
  }

  resume(): void {
    for (const runnerId of this.options.links.runners()) void this.pump(runnerId)
  }

  async settle(ids: readonly string[], ms: number): Promise<void> {
    const waiting = () =>
      ids.some((id) => {
        const runnerId = this.options.messaging.remote.runnerOf(id)
        return (
          runnerId !== undefined &&
          this.reachable(runnerId) &&
          this.options.messaging.remote.unaccepted(id)
        )
      })
    if (!waiting()) return
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        this.waiters.delete(check)
        resolve()
      }
      const check = () => {
        if (this.closed || !waiting()) done()
      }
      const timer = setTimeout(done, ms)
      this.waiters.add(check)
    })
  }

  // ---- What a machine says, and a removal ---------------------------------------------------

  private machine(runnerId: string): Pick<Machine, "projects" | "waiting" | "door" | "server"> {
    const kept = this.kept.get(runnerId)
    const own = new Set(this.options.projects().map(({ id }) => id))
    const projects = [...(kept?.projects.values() ?? [])]
      .filter(({ id }) => !own.has(id))
      .slice(0, maxMachineProjects)
      .map(({ id, name }) => ({ id, name }))
    // Its door as it told it while the link is up; a runner before 39 tells none, and serves
    // no page.
    const door: Door =
      this.options.links.session(runnerId) === undefined
        ? { reason: "unreachable" }
        : (kept?.door ?? { reason: "no-page" })
    return {
      projects,
      waiting: this.linked.waitingFor(runnerId),
      door,
      ...(kept?.server !== undefined && { server: kept.server }),
    }
  }

  private removed(runnerId: string): void {
    this.running.get(runnerId)?.stop.abort()
    this.running.delete(runnerId)
    this.again.delete(runnerId)
    this.kept.delete(runnerId)
    clearTimeout(this.keeping.get(runnerId))
    this.keeping.delete(runnerId)
    this.linked.unlinked(runnerId)
    this.tell()
  }

  // ---- Following the links: what runs while each is up ------------------------------------

  /** Starts what runs on each link that came up, and ends what ran on one that went down. */
  private follow(): void {
    if (this.closed) return
    for (const runnerId of this.options.links.runners()) {
      if (!this.kept.has(runnerId)) this.kept.set(runnerId, this.restore(runnerId))
      const session = this.options.links.session(runnerId)
      const running = this.running.get(runnerId)
      if (running && running.epoch === session?.epoch) continue
      running?.stop.abort()
      this.running.delete(runnerId)
      if (!session) {
        // Down: the sends waiting on its answers stop waiting.
        this.tell()
        continue
      }
      const stop = new AbortController()
      this.running.set(runnerId, { epoch: session.epoch, stop })
      void this.followRoster(runnerId, session, stop.signal)
      void this.followPosts(runnerId, session, stop.signal)
      void this.pump(runnerId)
    }
  }

  /** Keeps the linked runner's roster, as it tells it: all of it, `synced`, then each change. */
  private async followRoster(
    runnerId: string,
    session: LinkSession,
    signal: AbortSignal,
  ): Promise<void> {
    let next = empty()
    let synced = false
    try {
      for await (const change of await session.client.link.roster(undefined, { signal })) {
        if (change.type === "synced") {
          synced = true
          this.kept.set(runnerId, next)
          this.changed(runnerId)
          continue
        }
        const kept = synced ? this.kept.get(runnerId)! : next
        // Up to as many as a roster may hold: a runner that told more is held to them.
        if (change.type === "agent") {
          const { terminalId } = change.agent
          if (kept.agents.has(terminalId) || kept.agents.size < maxRosterAgents)
            kept.agents.set(terminalId, { agent: change.agent, at: this.now() })
        } else if (change.type === "removed") kept.agents.delete(change.terminalId)
        else if (change.type === "project") {
          if (kept.projects.has(change.id) || kept.projects.size < maxMachineProjects)
            kept.projects.set(change.id, change)
        } else if (change.type === "forgot") kept.projects.delete(change.projectId)
        else if (change.type === "door") kept.door = change.door
        else if (change.type === "server") kept.server = change.server
        if (synced) this.changed(runnerId)
      }
    } catch (error) {
      if (!signal.aborted && !lost(error))
        this.log.warn("link.roster-failed", "A linked runner's roster stopped.", {
          data: { runner: runnerId },
          err: error,
        })
    } finally {
      next = empty()
    }
  }

  /** Follows where the posts the linked runner accepted stand, and the threads the two share. */
  private async followPosts(
    runnerId: string,
    session: LinkSession,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const open = this.linked.open(runnerId).slice(0, maxFollowed)
      for await (const change of await session.client.link.follow({ open }, { signal })) {
        this.linked.followed(runnerId, change)
        this.tell()
      }
    } catch (error) {
      if (!signal.aborted && !lost(error))
        this.log.warn("link.follow-failed", "Following a linked runner's messages stopped.", {
          data: { runner: runnerId },
          err: error,
        })
    }
  }

  /**
   * Posts what waits for the linked runner, in order, while the link is up: the person's
   * releases and stops of the threads the two share, then the messages it hasn't accepted,
   * oldest first. One runs at a time for each link; a call meanwhile runs it again after.
   */
  private async pump(runnerId: string): Promise<void> {
    if (this.pumping.has(runnerId)) {
      this.again.add(runnerId)
      return
    }
    this.pumping.add(runnerId)
    try {
      do {
        this.again.delete(runnerId)
        // eslint-disable-next-line no-await-in-loop -- Each round posts in order.
        await this.round(runnerId)
      } while (this.again.has(runnerId) && !this.closed)
    } finally {
      this.pumping.delete(runnerId)
    }
  }

  private async round(runnerId: string): Promise<void> {
    const { linked } = this
    for (const thread of linked.pending(runnerId)) {
      for (const action of thread.link!.pending) {
        const session = this.options.links.session(runnerId)
        if (!session || this.closed) return
        try {
          // eslint-disable-next-line no-await-in-loop -- In the order the person did them.
          await session.client.link[action]({ thread: thread.link!.thread })
        } catch (error) {
          if (lost(error)) return
          this.log.warn("link.pass-failed", "A linked runner refused a thread's release or stop.", {
            data: { runner: runnerId, action },
            err: error,
          })
        }
        linked.passed(thread.id, action)
      }
    }
    for (const message of linked.unaccepted(runnerId)) {
      const session = this.options.links.session(runnerId)
      if (!session || this.closed) return
      const post = linked.postOf(message.id)
      if (!post) continue
      // eslint-disable-next-line no-await-in-loop -- One link's posts go in order.
      const answered = await this.postOne(runnerId, session, post)
      if (!answered) return
    }
  }

  /** Posts one message; false when the link went down before it was answered. */
  private async postOne(runnerId: string, session: LinkSession, post: LinkPost): Promise<boolean> {
    try {
      const answer = await session.client.link.post(post)
      this.linked.answered(post.id, answer)
    } catch (error) {
      if (lost(error)) return false
      const code = normalize(error) instanceof WireError ? (normalize(error) as WireError).code : ""
      this.log.warn("link.post-failed", "A linked runner refused a message's post.", {
        data: { runner: runnerId, message: post.id, code },
        err: error,
      })
      const word = this.runner(runnerId)?.word ?? "that machine"
      this.linked.answered(
        post.id,
        { ok: false, reason: "closing" },
        code === "UNSUPPORTED" || code === "INCOMPATIBLE_PROTOCOL"
          ? `${word} runs a version of Novadeck too old to take messages from this one.`
          : `${word} couldn't take the message; send it again.`,
      )
    }
    this.tell()
    this.options.links.refresh()
    return true
  }

  /** Tells the sends waiting on answers to look again. */
  private tell(): void {
    for (const waiter of this.waiters) waiter()
  }

  // ---- The kept rosters ------------------------------------------------------------------

  private restore(runnerId: string): Kept {
    const kept = empty()
    try {
      const json = this.options.records.roster(runnerId)
      if (json === null) return kept
      const { agents, projects } = JSON.parse(json) as {
        agents: Heard[]
        projects: RosterProject[]
      }
      for (const heard of agents) kept.agents.set(heard.agent.terminalId, heard)
      for (const project of projects) kept.projects.set(project.id, project)
    } catch (error) {
      this.log.warn("link.roster-unread", "A linked runner's kept roster couldn't be read.", {
        data: { runner: runnerId },
        err: error,
      })
    }
    return kept
  }

  // A roster changed: the machines say its projects, and it is written a little later.
  private changed(runnerId: string): void {
    this.options.links.refresh()
    if (this.keeping.has(runnerId)) return
    const timer = setTimeout(() => {
      this.keeping.delete(runnerId)
      this.keep(runnerId)
    }, keepMs)
    timer.unref()
    this.keeping.set(runnerId, timer)
  }

  private keep(runnerId: string): void {
    const kept = this.kept.get(runnerId)
    if (!kept) return
    try {
      this.options.records.keepRoster(
        runnerId,
        JSON.stringify({
          agents: [...kept.agents.values()],
          projects: [...kept.projects.values()],
        }),
      )
    } catch (error) {
      this.log.warn("link.roster-unkept", "A linked runner's roster couldn't be kept.", {
        data: { runner: runnerId },
        err: error,
      })
    }
  }

  // ---- What this runner serves the linked runner ------------------------------------------

  /** The linked runner a session is, by the credential it proved; refused for any other. */
  private caller(session: Session): LinkedRunner {
    const principal = session.principal
    const runnerId = principal !== undefined && "link" in principal ? principal.link.runnerId : ""
    const runner = this.options.links.runner(runnerId)
    if (!runner) throw new DomainError("FORBIDDEN", "This runner isn't linked to that one.")
    return runner
  }

  /** This runner's roster, as one snapshot: its agents' and projects' changes, by key. */
  private snapshot(now: number): Map<string, RosterChange> {
    const all = new Map<string, RosterChange>()
    const agents = this.options.roster(now)
    for (const project of this.options.projects()) {
      const held = agents.filter((agent) => agent.projectId === project.id).map((a) => a.handle)
      all.set(`p:${project.id}`, {
        type: "project",
        id: project.id,
        name: project.name,
        word: projectWord(project.name),
        // Step 2 has no shared handles: every project's home is the runner that has it.
        home: this.options.self,
        generation: 0,
        held: held.slice(0, 4096),
        resting: [],
      })
    }
    for (const agent of agents) all.set(`a:${agent.terminalId}`, { type: "agent", agent })
    if (this.options.door !== undefined) all.set("d:", { type: "door", door: this.options.door() })
    if (this.options.server !== undefined) {
      all.set("s:", { type: "server", server: this.options.server() })
    }
    return all
  }

  /**
   * `link.roster`: every agent and project, `synced`, then each change as the roster is read
   * again each second, an agent's at most once a second. Polled while `machines` is
   * Experimental; told by events before it is stable.
   */
  async *roster(session: Session, signal: AbortSignal): AsyncGenerator<RosterChange> {
    this.caller(session)
    let last = new Map<string, string>()
    let first = true
    while (!signal.aborted && !this.closed) {
      const at = this.now()
      const now = this.snapshot(at)
      const shown = new Map([...now].map(([key, change]) => [key, rosterKey(change, at)]))
      for (const [key, json] of shown) if (last.get(key) !== json) yield now.get(key)!
      for (const key of last.keys()) {
        if (shown.has(key)) continue
        yield key.startsWith("a:")
          ? { type: "removed", terminalId: key.slice(2) }
          : { type: "forgot", projectId: key.slice(2) }
      }
      last = shown
      if (first) {
        first = false
        yield { type: "synced" }
      }
      // eslint-disable-next-line no-await-in-loop -- The roster is read again after a wait.
      await sleep(this.pollMs, signal)
    }
  }

  /** `link.post`: a message from the linked runner's agent for one of this runner's. */
  postFrom(session: Session, post: LinkPost): LinkPostAnswer {
    return this.linked.arrive(post, this.caller(session))
  }

  /**
   * `link.follow`: where each named post from the linked runner stands, the threads the two
   * share, `synced`, then each change of any post from it or thread, read again each second.
   */
  async *followFrom(
    session: Session,
    open: readonly string[],
    signal: AbortSignal,
  ): AsyncGenerator<FollowChange> {
    const runner = this.caller(session)
    let last = shownOf(this.linked.everything(runner.id), this.now())
    for (const change of this.linked.standing(runner.id, open)) {
      last.set(followKey(change), followShown(change, this.now()))
      yield change
    }
    yield { type: "synced" }
    while (!signal.aborted && !this.closed) {
      // eslint-disable-next-line no-await-in-loop -- Read again after a wait.
      await sleep(this.pollMs, signal)
      if (signal.aborted) return
      const now = this.linked.everything(runner.id)
      const shown = shownOf(now, this.now())
      for (const [k, json] of shown) if (last.get(k) !== json) yield now.get(k)!
      last = shown
    }
  }

  /** `link.release` and `link.stop`: the person did it to a shared thread on the linked runner. */
  passedOn(session: Session, thread: string, action: ThreadAction): void {
    this.linked.passedOn(this.caller(session).id, thread, action)
  }
}

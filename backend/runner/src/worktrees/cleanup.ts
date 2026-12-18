import { stat } from "node:fs/promises"

import { git } from "../checkouts/git.js"
import { currentBranch, targetOf, type Target } from "../checkouts/home.js"
import { logs } from "../log.js"
import { MainFetcher } from "./fetching.js"
import { landedWork } from "./landed-work.js"
import type { Presence } from "./occupied.js"
import type { WorktreeRecord } from "./records.js"
import { statusMs } from "./repo.js"
import type { Closed, Worktrees } from "./worktrees.js"

const log = logs.for("worktrees")

/** Where a worktree's owner is: running or kept asleep, closed into History, or nowhere. */
export type OwnerState = "open" | "history" | "gone"

/** A repository's origin as the fetches left it: see `Cleanup.originStatus`. */
export type OriginStatus = {
  readonly fetchedAt?: number
  readonly failed?: string
  readonly failingSince?: number
}

/** What cleanup needs of the runner. */
export type CleanupHost = {
  /** Where a terminal is. */
  readonly owner: (terminalId: string) => OwnerState
  /** Why a worktree must stay now (an agent works in it), or undefined. Read afresh each time. */
  readonly busy?: (row: WorktreeRecord) => Promise<string | undefined>
  /**
   * Who is in the worktrees now, read afresh each time it is asked; nobody when omitted. It rejects
   * where that can't be told, and no worktree goes then.
   */
  readonly occupied?: () => Promise<(row: WorktreeRecord) => Presence>
  /** Whether the worktree's branch has a pull request Novadeck knows to be open (or a draft). */
  readonly openPull?: (row: WorktreeRecord, branch: string | null) => boolean
  readonly now?: () => number
  /** How often the worktrees are looked at, in milliseconds (a minute when omitted). */
  readonly sweepMs?: number
  readonly fetcher?: MainFetcher
  /** Repositories beyond the tracked worktrees' that are kept fetched (compares of remote refs). */
  readonly repositories?: () => Promise<readonly string[]>
  /** Every repository of an open project, whose checkout follows its origin's main as a worktree's does. */
  readonly followed?: () => Promise<readonly string[]>
  /** Told when the runner moved a repository's checkout to its main: see `FetcherOptions.landed`. */
  readonly landed?: (commonDir: string, from: string, to: string, ref: boolean) => void
  /** Whether a fetch is followed by moving main (the person's "Keep main current"); always when omitted. */
  readonly keepMain?: () => boolean
  /** The runner's own folder for git's hooks to be pointed at while a checkout moves. */
  readonly hooksFolder?: string
}

/** A worktree a look found holding something stays unlooked-at, in the queue, this long unless it changes. */
const recheckMs = 15 * 60 * 1000

/**
 * How long a worktree whose work landed must have been left alone before it goes while its owner is
 * open: a day where it is the last place an agent worked, as the agent may go on there.
 */
const quietMs = 30 * 60 * 1000
const lastPlaceMs = 24 * 60 * 60 * 1000

const inUse = "Someone is in it."

/** A worktree that stays because someone is in it, which the log leaves unsaid. */
const staying = (reason: string): boolean =>
  reason.startsWith("An agent is working") || reason === "Its owner is open." || reason === inUse

/** A worktree as `Cleanup.seen` reads it. */
type Seen = {
  readonly head: string
  readonly branch: string | null
  readonly target: Target | undefined
  readonly holders: string
  readonly stamp: number
}

/**
 * Removes the worktrees nobody needs. One whose owner has closed or is gone goes once it holds
 * nothing the main branch lacks (`Worktrees.closeAt`'s own test without `force`). One whose owner is
 * open, as an agent that moves on to worktree after worktree stays, goes once its work landed
 * (`landedWork`) and it was left alone for a while (`leaveAlone`). Work that never landed stays until
 * the person closes it, whatever becomes of its owner. Looked at every minute, after the
 * repositories' origins are fetched, and whenever a terminal closes.
 */
export class Cleanup {
  private timer: ReturnType<typeof setInterval> | undefined
  private stopped = false
  private active: Promise<unknown> = Promise.resolve()
  private waiting = false
  private fetchWanted = false
  /** The removals a prune started, which a stop waits for. */
  private readonly pruning = new Set<Promise<void>>()
  /** What a refused worktree looked like when it was refused, and when. */
  private readonly refused = new Map<string, { readonly key: string; readonly at: number }>()
  /** The worktrees with an open owner whose work landed: how each looked, and since when. */
  private readonly quiet = new Map<string, { readonly key: string; readonly since: number }>()
  /** Whether a worktree's work landed, as last told, by what that was told from. */
  private readonly landed = new Map<string, { readonly key: string; readonly landed: boolean }>()
  /** When the timer last came: late, the computer slept, and nobody left anything alone meanwhile. */
  private ticked: number | undefined
  /** How many times the computer was found to have slept. */
  private sleeps = 0
  /** Where each worktree's index file is, found once. */
  private readonly indexes = new Map<string, string>()
  private readonly fetcher: MainFetcher

  constructor(
    private readonly service: Worktrees,
    private readonly host: CleanupHost,
  ) {
    this.fetcher =
      host.fetcher ??
      new MainFetcher({
        ...(host.now && { now: host.now }),
        ...(host.hooksFolder !== undefined && { hooksFolder: host.hooksFolder }),
        ...(host.landed && { landed: host.landed }),
        ...(host.keepMain && { follow: host.keepMain }),
      })
  }

  /** When the repository's origin was last fetched. */
  fetchedAt(commonDir: string): number | undefined {
    return this.fetcher.fetchedAt(commonDir)
  }

  /**
   * When the repository was last fetched, why its last fetch failed if it did, and since when
   * its fetches have been failing.
   */
  originStatus(commonDir: string): OriginStatus {
    const failed = this.fetcher.failure(commonDir)
    const fetchedAt = this.fetcher.fetchedAt(commonDir)
    const failingSince = this.fetcher.failingSince(commonDir)
    return {
      ...(fetchedAt !== undefined && { fetchedAt }),
      ...(failed !== undefined && { failed }),
      ...(failingSince !== undefined && { failingSince }),
    }
  }

  /** Fetches one repository's origin for a caller that can't wait: see `MainFetcher.fetchBriefly`. */
  fetchBriefly(commonDir: string, ms: number, follow = true): Promise<void> {
    return this.fetcher.fetchBriefly(commonDir, ms, follow)
  }

  /** Whether origin has the branch now: see `MainFetcher.remoteHas`. */
  remoteHas(commonDir: string, branch: string, ms: number): Promise<boolean | undefined> {
    return this.fetcher.remoteHas(commonDir, branch, ms)
  }

  /** How many times the repository's checkout was moved to its main: see `MainFetcher.moved`. */
  moved(commonDir: string): number {
    return this.fetcher.moved(commonDir)
  }

  /** Moves the repository's checkout to its main on the person's say: see `MainFetcher.update`. */
  update(commonDir: string): ReturnType<MainFetcher["update"]> {
    return this.fetcher.update(commonDir)
  }

  /** Fetches the repositories' origins now: see `MainFetcher.fetchNow`. */
  fetchNow(commonDirs: Iterable<string>, follow = true): Promise<void> {
    return this.fetcher.fetchNow(commonDirs, follow)
  }

  /**
   * Fetches a repository now where a pull request of it merged, and moves its checkout only where the
   * sweep would: it has a tracked worktree, or is in an open project.
   */
  async fetchMerged(commonDir: string): Promise<void> {
    const owned = this.service.all().some((row) => row.commonDir === commonDir)
    const followed =
      owned || ((await this.host.followed?.().catch(() => [])) ?? []).includes(commonDir)
    await this.fetcher.fetchNow([commonDir], followed)
  }

  /** Starts the periodic look, and takes the first now. */
  start(): void {
    if (this.timer || this.stopped) return
    const every = this.host.sweepMs ?? 60_000
    this.ticked = this.now
    this.timer = setInterval(() => {
      this.noticeSleep()
      this.ticked = this.now
      this.request(true)
    }, every)
    this.timer.unref()
    this.request(true)
  }

  /**
   * Starts every wait again where the timer is long overdue: the computer slept. Asked before
   * anything acts on a wait, as a terminal that closes may have the worktrees looked at before the
   * timer comes.
   */
  private noticeSleep(): void {
    if (this.ticked === undefined) return
    const now = this.now
    if (now - this.ticked <= 3 * (this.host.sweepMs ?? 60_000)) return
    this.ticked = now
    this.sleeps += 1
    this.quiet.clear()
  }

  /** Stops looking; resolves when a look under way has ended. */
  async stop(): Promise<void> {
    this.stopped = true
    clearInterval(this.timer)
    this.timer = undefined
    this.fetcher.abort()
    await Promise.allSettled([this.active, ...this.pruning])
  }

  /** A terminal closed: look at once, without fetching. */
  closed(): void {
    this.request(false)
  }

  /** Looks, then resolves; for tests and callers that must wait. */
  look(fetch = false): Promise<void> {
    this.request(fetch)
    return this.active.then(() => undefined)
  }

  private request(fetch: boolean): void {
    if (this.stopped) return
    if (fetch) this.fetchWanted = true
    if (this.waiting) return
    this.waiting = true
    this.active = this.active.then(async () => {
      this.waiting = false
      const wanted = this.fetchWanted
      this.fetchWanted = false
      try {
        await this.sweep(wanted)
      } catch (error) {
        log.error("worktrees.cleanup-failed", "Novadeck could not look at its worktrees", {
          err: error,
        })
      }
    })
  }

  private get now(): number {
    return (this.host.now ?? Date.now)()
  }

  /**
   * What a worktree looks like from outside the queue, cheaply: its HEAD, the main branch's
   * commit and its index file's time. A worktree that looked so when it was last found
   * holding something still holds it, unless fifteen minutes have passed (a file written
   * without touching the index shows no other way). Undefined where it can't be read.
   */
  private async seen(path: string): Promise<Seen | undefined> {
    const head = await git(path, ["rev-parse", "--verify", "-q", "HEAD"], { cap: 4096 })
    if (!head.ok) return undefined
    const branch = (await currentBranch(path)) ?? null
    const target = await targetOf(path, branch)
    let index = this.indexes.get(path)
    if (index === undefined) {
      const found = await git(
        path,
        ["rev-parse", "--path-format=absolute", "--git-path", "index"],
        {
          cap: 4096,
        },
      )
      if (!found.ok) return undefined
      index = found.out.trim()
      this.indexes.set(path, index)
    }
    const stamp = (await stat(index).catch(() => undefined))?.mtimeMs ?? 0
    const holders = target?.holders.map((each) => each.commit).join(",") ?? "-"
    return { head: head.out.trim(), branch, target, holders, stamp }
  }

  /** Whether the worktree's work landed, told again only once it or what it is measured by moved. */
  private async hasLanded(row: WorktreeRecord, now: Seen): Promise<boolean | undefined> {
    if (!now.target) return false
    const start = now.target.base ?? row.base
    const key = `${now.head} ${now.branch} ${start} ${now.holders}`
    const before = this.landed.get(row.path)
    if (before?.key === key) return before.landed
    const landed = await landedWork(row.path, {
      target: now.target,
      commonDir: row.commonDir,
      branch: now.branch,
      head: now.head,
      start,
    })
    if (landed !== undefined) this.landed.set(row.path, { key, landed })
    return landed
  }

  /**
   * Removes a worktree whose owner is open once its work landed and it was left alone: nothing
   * uncommitted, no open pull request, nobody in it, and all that unchanged for `quietMs`, or
   * `lastPlaceMs` where it is the last place an agent worked. Any change starts the wait again; it is
   * kept in memory, so a restart does too.
   */
  private async leaveAlone(
    row: WorktreeRecord,
    presence: (row: WorktreeRecord) => Presence,
  ): Promise<void> {
    const there = presence(row)
    if (there.who === "here") return void this.quiet.delete(row.path)
    const seen = await this.seen(row.path)
    const landed = seen && (await this.hasLanded(row, seen))
    // Git couldn't say: neither a change nor a reason to act.
    if (seen === undefined || landed === undefined) return
    if (!landed || this.host.openPull?.(row, seen.branch) === true)
      return void this.quiet.delete(row.path)
    const status = await git(
      row.path,
      ["status", "--porcelain=v1", "--untracked-files=normal", "-z"],
      { cap: 64 * 1024, ms: statusMs },
    )
    if (!status.ok || status.out !== "") return void this.quiet.delete(row.path)
    const key = `${row.terminalId} ${row.createdAt} ${seen.head} ${seen.branch} ${there.who} ${there.at}`
    this.noticeSleep()
    const { sleeps } = this
    const before = this.quiet.get(row.path)
    const now = this.now
    if (before?.key !== key || now < before.since)
      return void this.quiet.set(row.path, { key, since: now })
    const wait = there.who === "last" ? lastPlaceMs : quietMs
    if (now - before.since < wait) return
    const closed = await this.close(row, async (current) => {
      // Read again in the queue: all of it may have changed while this waited.
      if (current.terminalId !== row.terminalId || current.createdAt !== row.createdAt)
        return "Its owner changed."
      const busy = await this.host.busy?.(current)
      if (busy !== undefined) return busy
      const presenceNow = (await this.presence())?.(current)
      if (presenceNow?.who !== there.who || presenceNow?.at !== there.at) return inUse
      const again = await this.seen(row.path)
      if (again?.head !== seen.head || again.branch !== seen.branch) return "It changed."
      if (this.host.openPull?.(current, again.branch) === true) return "Its pull request is open."
      if ((await this.hasLanded(current, again)) !== true) return "Its work hasn't landed."
      this.noticeSleep()
      return this.sleeps === sleeps ? undefined : "The computer slept."
    })
    // Refused, it waits its time again rather than being asked every minute; from now, as the
    // computer may have slept since this look began.
    if (closed.ok) this.quiet.delete(row.path)
    else this.quiet.set(row.path, { key, since: this.now })
    this.report(
      row,
      closed,
      there.who === "last"
        ? "its work landed and nobody was in it for a day"
        : "its work landed and nobody was in it for 30 minutes",
    )
  }

  /** Who is in the worktrees now; undefined where that can't be told. */
  private async presence(): Promise<((row: WorktreeRecord) => Presence) | undefined> {
    if (!this.host.occupied) return () => ({ who: undefined })
    return this.host.occupied().catch((error: unknown) => {
      log.warn("worktrees.presence-failed", "Novadeck could not tell who is in its worktrees", {
        err: error,
      })
      return undefined
    })
  }

  /** Why a worktree whose owner is closed must stay now, or undefined: someone else may be in it. */
  private async used(row: WorktreeRecord): Promise<string | undefined> {
    const busy = await this.host.busy?.(row)
    if (busy !== undefined) return busy
    const presence = await this.presence()
    return presence === undefined || presence(row).who === "here" ? inUse : undefined
  }

  /** Closes a worktree for cleanup, unforced: its branch goes only where the main branch holds it. */
  private close(
    row: WorktreeRecord,
    guard: (row: WorktreeRecord) => Promise<string | undefined>,
  ): Promise<Closed> {
    return this.service
      .closeAt(row.path, false, guard, false, true)
      .catch((error: unknown): Closed => ({ ok: false, reason: String(error) }))
  }

  private async sweep(fetch: boolean): Promise<void> {
    if (fetch) {
      const more = (await this.host.repositories?.().catch(() => [])) ?? []
      const owned = new Set(this.service.all().map(({ commonDir }) => commonDir))
      const followed = (await this.host.followed?.().catch(() => [])) ?? []
      const follows = new Set([...owned, ...followed])
      // The checkout follows a fetch for a repository with a tracked worktree, or one in an open
      // project: one that is on the schedule for a compare's sake alone is left as the person has it.
      await this.fetcher.fetchDue([...follows, ...more], (commonDir) => follows.has(commonDir))
    }
    const rows = this.service.all()
    const tracked = new Set(rows.map(({ path }) => path))
    for (const known of [this.refused, this.quiet, this.landed, this.indexes])
      for (const path of known.keys()) if (!tracked.has(path)) known.delete(path)
    this.noticeSleep()
    let presence: Promise<((row: WorktreeRecord) => Presence) | undefined> | undefined
    for (const row of rows) {
      if (this.stopped) return
      const state = row.terminalId === null ? "gone" : this.host.owner(row.terminalId)
      if (state === "open") {
        // Closed while this look went on.
        if (!this.service.all().some(({ path }) => path === row.path)) continue
        // Read once a look, and again right before a removal.
        presence ??= this.presence()
        // eslint-disable-next-line no-await-in-loop -- One at a time.
        const known = await presence
        // eslint-disable-next-line no-await-in-loop -- As above.
        if (known) await this.leaveAlone(row, known)
        continue
      }
      this.quiet.delete(row.path)
      // eslint-disable-next-line no-await-in-loop -- One at a time.
      const seen = await this.seen(row.path)
      const key = seen && `${seen.head} ${seen.holders} ${seen.stamp}`
      const before = this.refused.get(row.path)
      if (key !== undefined && before?.key === key && this.now - before.at < recheckMs) continue
      // eslint-disable-next-line no-await-in-loop -- One removal at a time.
      const closed = await this.close(row, (now) =>
        // Read again in the queue: the owner may have been restored or the worktree taken.
        now.terminalId !== null && this.host.owner(now.terminalId) === "open"
          ? Promise.resolve("Its owner is open.")
          : this.used(now),
      )
      if (!closed.ok && key !== undefined && !staying(closed.reason))
        this.refused.set(row.path, { key, at: this.now })
      else this.refused.delete(row.path)
      this.report(row, closed, state === "history" ? "its owner closed" : "it has no owner")
    }
  }

  private report(row: WorktreeRecord, closed: Closed, why: string): void {
    if (closed.ok) {
      if (closed.already) return
      log.info("worktrees.cleaned", `Removed a merged worktree: ${why}`, {
        data: {
          path: row.path,
          branch: row.branch,
          branchDeleted: closed.branchDeleted,
          ...(closed.kept !== undefined && { kept: closed.kept }),
        },
      })
    } else if (!staying(closed.reason)) {
      // Holding work, or not merged: it stays, as every look will find.
      log.debug("worktrees.cleanup-kept", "A worktree stays", {
        data: { path: row.path, reason: closed.reason },
      })
    }
  }

  /**
   * Terminals left History for good (pruned): their worktrees go where the main branch holds all of
   * them, and stay with no owner otherwise, for the person to close.
   */
  async pruned(terminalIds: readonly string[]): Promise<void> {
    if (this.stopped) return
    await Promise.all(
      terminalIds.flatMap((terminalId) =>
        this.service.ownedRows(terminalId).map((row) => {
          const removal = this.prune(row, terminalId).finally(() => this.pruning.delete(removal))
          this.pruning.add(removal)
          return removal
        }),
      ),
    )
  }

  private async prune(row: WorktreeRecord, terminalId: string): Promise<void> {
    let moved = false
    const closed = await this.close(row, async (now) => {
      if (now.terminalId !== terminalId) {
        moved = true
        return "Its owner changed."
      }
      return this.used(now)
    })
    if (closed.ok) {
      if (closed.already) return
      log.info("worktrees.cleaned", "Removed a worktree: its owner left History", {
        data: {
          path: row.path,
          branch: row.branch,
          branchDeleted: closed.branchDeleted,
        },
      })
      return
    }
    if (moved) return
    await this.service.orphanIf(row.path, terminalId)
    log.info("worktrees.cleanup-stayed", "A worktree stays with no owner: its owner left History", {
      data: { path: row.path, branch: row.branch, reason: closed.reason },
    })
  }
}

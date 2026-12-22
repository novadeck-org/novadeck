import { existsSync } from "node:fs"

import type { WorkAnswer } from "@novadeck/protocol"

import { currentBranch } from "../checkouts/home.js"
import { logs } from "../log.js"
import { MainFetcher } from "./fetching.js"
import type { WorktreeRecord } from "./records.js"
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
   * Which worktrees someone is in now, read afresh each time it is asked; none when omitted. It
   * rejects where that can't be told, and no worktree goes then.
   */
  readonly occupied?: () => Promise<(row: WorktreeRecord) => boolean>
  /**
   * Whether nothing in the worktree lives only there, as the panel's Trash N counts it
   * (`Works.safeAt`), read afresh; never when omitted.
   */
  readonly safe?: (row: WorktreeRecord) => Promise<boolean>
  /** Looks the branch's pull request up now, waiting a few seconds at most. */
  readonly lookUp?: (row: WorktreeRecord, branch: string | null) => Promise<void>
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

/** How long a worktree is tried after its terminal closed, as someone may be in it at first. */
const tryMs = 10 * 60 * 1000
/** How long the person's answer stands for a close, which follows it at once or not at all. */
const answerMs = 60 * 1000

/** A worktree whose terminal just closed: whose it was, when, and whether the person said it goes. */
type Due = { readonly terminalId: string; readonly at: number; readonly force: boolean }

/** What the person said of a worktree for its terminal's close, and when. */
type Answer = { readonly terminalId: string; readonly at: number; readonly trash: boolean }

const inUse = "Someone is in it."

/** A worktree that stays because someone is in it, which the log leaves unsaid. */
const staying = (reason: string): boolean =>
  reason.startsWith("An agent is working") || reason === "Its owner is open." || reason === inUse

/**
 * Removes a terminal's worktrees as it closes: one that holds nothing the main branch lacks, one that
 * is safe to close as the panel's Trash N has it, and one the person said goes too, whatever it
 * holds. One the person was told of and left stays. What may go is settled then and at no other time:
 * any other worktree, and every one whose terminal is open, stays until the person closes it,
 * whatever lands later. It also has the repositories' origins fetched every minute.
 */
export class Cleanup {
  private timer: ReturnType<typeof setInterval> | undefined
  private stopped = false
  private active: Promise<unknown> = Promise.resolve()
  private waiting = false
  private fetchWanted = false
  /** What a prune started, which a stop waits for. */
  private readonly pruning = new Set<Promise<void>>()
  /** The worktrees whose terminals just closed, by path, until they went or were found to stay. */
  private readonly due = new Map<string, Due>()
  /** What the person said of worktrees whose terminals are about to close, by path. */
  private readonly answers = new Map<string, Answer>()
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
    this.timer = setInterval(() => this.request(true), every)
    this.timer.unref()
    this.request(true)
  }

  /** Stops looking; resolves when a look under way has ended. */
  async stop(): Promise<void> {
    this.stopped = true
    clearInterval(this.timer)
    this.timer = undefined
    this.fetcher.abort()
    await Promise.allSettled([this.active, ...this.pruning])
  }

  /** A terminal closed: its worktrees are looked at now, without fetching. */
  closed(terminalId: string): void {
    for (const { path } of this.service.ownedRows(terminalId)) {
      const held = this.answers.get(path)
      this.answers.delete(path)
      const answer =
        held?.terminalId === terminalId && this.now - held.at <= answerMs ? held : undefined
      // The person was told it stays, so it does, though it could go by now.
      if (answer?.trash === false) this.due.delete(path)
      else this.due.set(path, { terminalId, at: this.now, force: answer !== undefined })
    }
    this.request(false)
  }

  /**
   * What the person said of these worktrees, closing the terminals that own them: one goes, what it
   * holds kept on refs as for a close with `force`, or it stays. It counts for that close alone, and
   * for nothing where another terminal has the worktree by now.
   */
  answered(answers: readonly WorkAnswer[]): void {
    for (const { root: path, terminalId, trash } of answers) {
      if (this.service.at(path)?.terminalId !== terminalId) continue
      if (this.host.owner(terminalId) === "open") {
        this.answers.set(path, { terminalId, at: this.now, trash })
        continue
      }
      // It closed before this came.
      if (trash) this.due.set(path, { terminalId, at: this.now, force: true })
      else this.due.delete(path)
    }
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

  /** Why a worktree whose owner is closed must stay now, or undefined: someone else may be in it. */
  private async used(row: WorktreeRecord): Promise<string | undefined> {
    const busy = await this.host.busy?.(row)
    if (busy !== undefined) return busy
    if (!this.host.occupied) return undefined
    const here = await this.host.occupied().catch((error: unknown) => {
      log.warn("worktrees.presence-failed", "Novadeck could not tell who is in its worktrees", {
        err: error,
      })
      return () => true
    })
    return here(row) ? inUse : undefined
  }

  /**
   * Closes a worktree whose terminal closed, its branch going only where the main branch holds it:
   * unforced, unless the person said it goes. One with an open pull request stays, though main has
   * its work, as Trash N leaves it. What it holds is told before whether someone is in it, so that one
   * holding work isn't tried again, and can't go for what lands after the close.
   */
  private async close(row: WorktreeRecord, due: Due): Promise<Closed> {
    const { terminalId, force } = due
    try {
      if (!force) await this.host.lookUp?.(row, (await currentBranch(row.path)) ?? null)
      const safe = !force && ((await this.host.safe?.(row)) ?? false)
      const holds = force || safe ? undefined : await this.service.holds(row.path)
      if (holds !== undefined) return { ok: false, holds, reason: `It holds ${holds}.` }
      return await this.service.closeAt(
        row.path,
        force,
        // Read again in the queue: the terminal may have been restored or the worktree taken.
        async (now) => {
          if (this.due.get(row.path) !== due) return "The person said it stays."
          if (now.terminalId !== null && now.terminalId !== terminalId) return "Its owner changed."
          if (this.host.owner(terminalId) === "open") return "Its owner is open."
          if (!force && this.host.openPull?.(now, (await currentBranch(now.path)) ?? null) === true)
            return "Its pull request is open."
          return this.used(now)
        },
        safe,
        true,
      )
    } catch (error) {
      return { ok: false, reason: String(error) }
    }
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
    // One whose folder someone else removed is only forgotten.
    for (const row of this.service.all()) {
      if (existsSync(row.path)) continue
      if (row.terminalId !== null && this.host.owner(row.terminalId) === "open") continue
      // eslint-disable-next-line no-await-in-loop -- One at a time.
      await this.service
        .closeAt(row.path, false, async (now) =>
          existsSync(now.path) ? "Its folder is back." : undefined,
        )
        .catch(() => {})
    }
    for (const [path, { at }] of this.answers)
      if (this.now - at > answerMs) this.answers.delete(path)
    for (const [path, due] of this.due) {
      if (this.stopped) return
      const row = this.service.at(path)
      const gone = !row || (row.terminalId !== null && row.terminalId !== due.terminalId)
      if (gone || this.now - due.at > tryMs) {
        this.done(path, due)
        continue
      }
      // eslint-disable-next-line no-await-in-loop -- One removal at a time.
      const closed = await this.close(row, due)
      // Someone is still in it: it is tried again. Anything else it stays for, it stays for good.
      if (closed.ok || !staying(closed.reason)) this.done(path, due)
      this.report(row, closed)
    }
  }

  /** Nothing more is tried for a worktree, unless its terminal closed again meanwhile. */
  private done(path: string, due: Due): void {
    if (this.due.get(path) === due) this.due.delete(path)
  }

  private report(row: WorktreeRecord, closed: Closed): void {
    if (closed.ok) {
      if (closed.already) return
      log.info("worktrees.cleaned", "Removed a worktree: its terminal closed", {
        data: {
          path: row.path,
          branch: row.branch,
          branchDeleted: closed.branchDeleted,
          ...(closed.kept !== undefined && { kept: closed.kept }),
        },
      })
    } else if (!staying(closed.reason)) {
      // Holding work, or not merged: it stays for the person to close.
      log.debug("worktrees.cleanup-kept", "A worktree stays", {
        data: { path: row.path, reason: closed.reason },
      })
    }
  }

  /** Terminals left History for good (pruned): their worktrees stay, with no owner. */
  async pruned(terminalIds: readonly string[]): Promise<void> {
    if (this.stopped) return
    await Promise.all(
      terminalIds.flatMap((terminalId) =>
        this.service.ownedRows(terminalId).map((row) => {
          const orphaning = this.service
            .orphanIf(row.path, terminalId)
            .finally(() => this.pruning.delete(orphaning))
          this.pruning.add(orphaning)
          return orphaning
        }),
      ),
    )
  }
}

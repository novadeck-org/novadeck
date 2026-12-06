// What the app that started the runner hands it and follows of it over the wire (`host.*`): the
// transcript key, the runner's end, whether its agents work, and what the app's launch check
// says of it. The desktop app's main process once heard and said these over its utility
// process's parent port alone; over the wire, an app that connects to a runner later (a
// runner that outlived a window, a server's) hears them as they stand.
import type { HostLaunch } from "@novadeck/protocol"

import { DomainError } from "./errors.js"
import { LatestFeed } from "./workspaces/settings-feed.js"

/** What the runner's host gives it to serve `host.*` with (`RunnerOptions.host`). */
export type HostOptions = {
  /**
   * Takes the transcript key the app hands over (`host.transcriptKey`); without it the runner
   * keeps a key of its own, and the call is a CONFLICT.
   */
  readonly transcriptKey?: (key: Uint8Array | null) => void
  /** Ends the runner, as its host's quit does (`host.close`); without it, a CONFLICT. */
  readonly close?: () => void
}

/**
 * The runner's side of `host.*`. What it follows starts with the first to ask: a watcher over
 * the wire, or a host that is told by callback (`RunnerOptions.working` and the like).
 */
export class Host {
  private working = false
  private launch: HostLaunch = { agentsFound: null, agentRan: false }
  private readonly workingFeed = new LatestFeed(() => Promise.resolve(this.working))
  private readonly launchFeed = new LatestFeed(() => Promise.resolve(this.launch))
  private started = false

  constructor(
    private readonly options: HostOptions & {
      /** Starts following whether agents work and what the launch check says, once. */
      readonly follow: () => void
    },
  ) {}

  /** Starts following, where nothing has yet. */
  follow(): void {
    if (this.started) return
    this.started = true
    this.options.follow()
  }

  /** Whether any agent is at work now, as `watchWorking` says. */
  workingChanged(working: boolean): void {
    this.working = working
    void this.workingFeed.changed()
  }

  /** Whether any agent Novadeck supports is installed here, as the start's look found. */
  found(agentsFound: boolean): void {
    this.launch = { ...this.launch, agentsFound }
    void this.launchFeed.changed()
  }

  /** An agent has run in one of the runner's terminals. */
  ran(): void {
    this.launch = { ...this.launch, agentRan: true }
    void this.launchFeed.changed()
  }

  /** `host.transcriptKey`: base64 of 32 bytes, or null. */
  transcriptKey(key: string | null): void {
    const take = this.options.transcriptKey
    if (take === undefined)
      throw new DomainError("CONFLICT", "This runner keeps its own transcript key.")
    take(key === null ? null : Buffer.from(key, "base64"))
  }

  /** `host.close`: the end begins, and the answer goes out meanwhile. */
  close(): void {
    const end = this.options.close
    if (end === undefined)
      throw new DomainError("CONFLICT", "This runner is ended by its system, not by an app.")
    end()
  }

  /** `host.working`: as it is now, then each time it changes, until `signal` aborts. */
  watchWorking(signal: AbortSignal): AsyncGenerator<boolean> {
    this.follow()
    return this.workingFeed.watch(signal)
  }

  /** `host.launch`: as it stands now, then each time it changes, until `signal` aborts. */
  watchLaunch(signal: AbortSignal): AsyncGenerator<HostLaunch> {
    this.follow()
    return this.launchFeed.watch(signal)
  }
}

/** A host whose runner follows nothing and takes nothing: no agent works, none is found. */
export const idleHost = (): Host => new Host({ follow: () => {} })

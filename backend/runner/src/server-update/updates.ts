import { spawn } from "node:child_process"
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import type { ServerState, ServerUpdateAnswer, ServerUpdateRefusal } from "@novadeck/protocol"

import {
  ended,
  failureWords,
  newer,
  readCheck,
  readStatus,
  writeStatus,
  type Status,
} from "./status.js"

/**
 * A packaged server install, as its `novadeck-server` command tells the runner it starts
 * (dev-docs/server.md, "Updating from a frontend").
 */
export type ServerInstall = {
  /** Where the install keeps its channel and an update's status (NOVADECK_SERVER_HOME). */
  readonly home: string
  /** Its `novadeck-server` command, through `current` (NOVADECK_SERVER_COMMAND). */
  readonly command: string
  /** Whether it runs as its systemd service, which an update restarts. */
  readonly service: boolean
  /** The release it runs (NOVADECK_VERSION). */
  readonly version: string
}

/** What a command run to its end gave. */
export type Ran = { readonly code: number | null; readonly stdout: string; readonly stderr: string }

/** Runs the install's command with `args`, its environment with `env` added, to its end. */
export type Run = (args: readonly string[], env: Readonly<Record<string, string>>) => Promise<Ran>

const hour = 3_600_000

/**
 * Runs a command to its end, with what it printed; a failure to start is its exit code -1. It
 * runs in a process group of its own, which goes whole past `timeoutMs`: a shell's curl holds
 * its output open past the shell.
 */
export const runCommand =
  (command: string, timeoutMs = 120_000): Run =>
  (args, env) =>
    new Promise((resolve) => {
      const child = spawn(command, args, {
        env: { ...process.env, ...env },
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      })
      const timer = setTimeout(() => {
        try {
          if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL")
        } catch {
          // Gone already.
        }
      }, timeoutMs)
      timer.unref()
      const out: Buffer[] = []
      const err: Buffer[] = []
      child.stdout.on("data", (chunk: Buffer) => out.push(chunk))
      child.stderr.on("data", (chunk: Buffer) => err.push(chunk))
      child.on("error", (error) => {
        clearTimeout(timer)
        resolve({ code: -1, stdout: "", stderr: error.message })
      })
      child.on("close", (code) => {
        clearTimeout(timer)
        resolve({
          code,
          stdout: Buffer.concat(out).toString("utf8"),
          stderr: Buffer.concat(err).toString("utf8"),
        })
      })
    })

type Update = ServerState["update"]
type Last = NonNullable<ServerState["last"]>

/**
 * A server install's updates (`server.*`, revision 49): the newest release on its channel,
 * checked at most hourly, and an update started for a frontend, followed through the status
 * file its scripts write, which the runner after the restart reads for how it ended.
 */
export class ServerUpdates {
  private readonly run: Run
  private readonly now: () => number
  private readonly checkEveryMs: number
  private readonly followMs: number
  /** How long a step may go without another before the update counts as stopped. */
  private readonly stalledMs: number
  private readonly statusFile: string
  private channel: ServerState["channel"]
  private newest: ServerState["newest"] = null
  private update: Update
  private last: Last | undefined
  private checking: Promise<void> | undefined
  private timer: NodeJS.Timeout | undefined
  private following: NodeJS.Timeout | undefined
  private readonly listeners = new Set<() => void>()
  private shown = ""
  private closed = false

  constructor(
    private readonly install: ServerInstall,
    options: {
      readonly run?: Run
      readonly now?: () => number
      readonly checkEveryMs?: number
      readonly followMs?: number
      readonly stalledMs?: number
    } = {},
  ) {
    this.run = options.run ?? runCommand(install.command)
    this.now = options.now ?? Date.now
    this.checkEveryMs = options.checkEveryMs ?? hour
    this.followMs = options.followMs ?? 500
    this.stalledMs = options.stalledMs ?? 10 * 60_000
    this.statusFile = join(install.home, "update")
    this.channel = this.readChannel()
    this.update = { phase: "idle", since: this.now() }
  }

  /** Reads how the last update went, follows one still going, and checks now and hourly. */
  start(): void {
    const status = this.readStatusFile()
    if (status !== undefined) {
      // How the one before ended is the last update's, not one going on now.
      if (ended(status.phase)) this.end(status, { live: false })
      else this.follow(status)
    }
    void this.check(false)
    this.timer = setInterval(() => void this.check(false), this.checkEveryMs)
    this.timer.unref()
  }

  close(): void {
    this.closed = true
    clearInterval(this.timer)
    clearTimeout(this.following)
    for (const listener of this.listeners) listener()
  }

  state(): ServerState {
    const available =
      this.newest?.version !== null &&
      this.newest?.version !== undefined &&
      newer(this.newest.version, this.install.version)
    return {
      version: this.install.version,
      channel: this.channel,
      blocked: this.install.service ? null : "no-service",
      newest: this.newest,
      available,
      update: this.update,
      ...(this.last !== undefined && { last: this.last }),
    }
  }

  /** The state, then again on each change, until `signal` aborts or the runner closes. */
  async *watch(signal: AbortSignal): AsyncGenerator<ServerState> {
    let wake: (() => void) | undefined
    let pending = false
    const listener = () => {
      pending = true
      wake?.()
    }
    const stop = () => wake?.()
    this.listeners.add(listener)
    signal.addEventListener("abort", stop)
    try {
      let last = ""
      while (!signal.aborted && !this.closed) {
        const state = this.state()
        const json = JSON.stringify(state)
        if (json !== last) {
          last = json
          yield state
        }
        if (!pending) {
          // eslint-disable-next-line no-await-in-loop -- Each change wakes the next look.
          await new Promise<void>((resolve) => (wake = resolve))
        }
        pending = false
        wake = undefined
      }
    } finally {
      this.listeners.delete(listener)
      signal.removeEventListener("abort", stop)
    }
  }

  /**
   * Checks for the newest release on the channel; `force` checks unless one ran in the last
   * minute, else only once the last is `checkEveryMs` old. One check runs at a time.
   */
  async check(force: boolean): Promise<ServerState> {
    const age = this.newest === null ? Infinity : this.now() - this.newest.checkedAt
    // A timer's tick an hour on finds the last check a little younger than that, as it's stamped
    // when it ended: a minute's slack keeps it hourly.
    if (age < (force ? 60_000 : this.checkEveryMs - 60_000)) return this.state()
    this.checking ??= this.run(["update", "--check"], {})
      .then((result) => {
        const found = readCheck(result, this.now())
        this.newest = found.newest
        this.channel = found.channel ?? this.readChannel()
        this.changed()
      })
      .finally(() => (this.checking = undefined))
    await this.checking
    return this.state()
  }

  /** Starts `novadeck-server update` in a unit of its own; answers once it has started. */
  async startUpdate(): Promise<ServerUpdateAnswer> {
    if (!this.install.service) {
      return this.refuse(
        "no-service",
        "This server wasn't started as its service, so it can't restart itself. Run novadeck-server update there.",
      )
    }
    if (this.busy()) return this.refuse("updating", "An update is already running.")
    // A decision on a look at most five minutes old.
    if (this.newest === null || this.now() - this.newest.checkedAt > 5 * 60_000) {
      await this.check(true)
    }
    if (this.busy()) return this.refuse("updating", "An update is already running.")
    const newest = this.newest
    if (newest?.failed !== undefined) return this.refuse(newest.failed.reason, newest.failed.words)
    if (!this.state().available) {
      return this.refuse(
        "up-to-date",
        `${this.install.version} is the newest on the ${this.channel} channel.`,
      )
    }
    // One started apart that this runner stopped following, as after it counted one stalled.
    if ((await this.run(["update", "--running"], {})).code === 0) return this.stillRunning()
    const before = this.readStatusText()
    const begun: Status = {
      phase: "starting",
      at: this.now(),
      from: this.install.version,
      ...(newest?.version ? { to: newest.version } : {}),
    }
    this.writeStatusFile(begun)
    this.follow(begun)
    const result = await this.run(["update", "--detached"], {
      NOVADECK_UPDATE_STATUS: this.statusFile,
      NOVADECK_UPDATE_FROM: this.install.version,
    })
    if (result.code === 0) return { ok: true }
    // It never started: the status file and the last update stay as they were.
    clearTimeout(this.following)
    this.following = undefined
    this.restoreStatusText(before)
    this.update = { phase: "idle", since: this.now() }
    this.changed()
    if (/already (loaded|exists|running|active)/i.test(result.stderr)) return this.stillRunning()
    const words = failureWords(result.stderr) ?? "The update didn't start."
    if (result.code === 3) return this.refuse("no-service", words)
    return this.refuse("other", words)
  }

  /** An update that runs apart already: followed again, and this one refused. */
  private stillRunning(): ServerUpdateAnswer {
    const status = this.readStatusFile()
    if (status !== undefined && !ended(status.phase) && this.following === undefined) {
      this.follow({ ...status, at: this.now() })
    }
    return this.refuse("updating", "An update is already running.")
  }

  private busy(): boolean {
    return this.update.phase !== "idle" && this.update.phase !== "failed"
  }

  private refuse(refused: ServerUpdateRefusal, words: string): ServerUpdateAnswer {
    return { ok: false, refused, words }
  }

  /**
   * Follows the status file from `status` on, a look every `followMs`, until it ends. A step
   * with no other for `stalledMs` counts as stopped once its unit no longer runs: a slow
   * download or lookup is still going.
   */
  private follow(status: Status): void {
    this.show(status)
    clearTimeout(this.following)
    let since = status.at
    let seen = writeStatus(status)
    const again = () => {
      if (this.closed) return
      this.following = setTimeout(() => void look(), this.followMs)
      this.following.unref()
    }
    const look = async () => {
      if (this.closed) return
      const now = this.readStatusFile() ?? status
      if (ended(now.phase)) {
        this.following = undefined
        this.end(now, { live: true })
        return
      }
      const text = writeStatus(now)
      if (text !== seen) {
        seen = text
        since = Math.max(now.at, since)
      }
      if (this.now() - since > this.stalledMs) {
        if ((await this.run(["update", "--running"], {})).code === 0) {
          since = this.now()
        } else {
          this.following = undefined
          // The release it went to runs: only its last word, after the restart, never came.
          if (now.to === this.install.version) {
            this.end({ ...now, phase: "done", at: this.now() }, { live: true })
            return
          }
          this.end(
            {
              ...now,
              phase: "failed",
              at: this.now(),
              words: `The update stopped while ${now.phase}. See journalctl --user -u novadeck-server-update.`,
            },
            { live: true },
          )
          return
        }
      }
      this.show(now)
      again()
    }
    again()
  }

  /** A step still going, as the update's phase. */
  private show(status: Status): void {
    const phase = status.phase === "done" || status.phase === "current" ? "idle" : status.phase
    if (this.update.phase !== phase || this.update.to !== status.to) {
      this.update = {
        phase,
        since: this.now(),
        ...(status.to !== undefined && { to: status.to }),
      }
      this.changed()
    }
  }

  /**
   * An update that ended: the last update says how. One followed here (`live`) leaves the
   * update failed where it failed; one that ended before this runner started leaves it idle.
   */
  private end(status: Status, { live }: { readonly live: boolean }): void {
    const ok = status.phase !== "failed"
    const from = status.from ?? this.install.version
    const to = status.phase === "current" ? from : (status.to ?? null)
    this.last = {
      at: status.at,
      from,
      to,
      ok,
      ...(!ok && { words: status.words ?? "The update failed." }),
    }
    this.update =
      ok || !live
        ? { phase: "idle", since: this.now() }
        : {
            phase: "failed",
            since: this.now(),
            ...(status.to !== undefined && { to: status.to }),
            words: status.words ?? "The update failed.",
          }
    this.changed()
  }

  private changed(): void {
    const json = JSON.stringify(this.state())
    if (json === this.shown) return
    this.shown = json
    for (const listener of this.listeners) listener()
  }

  private readChannel(): ServerState["channel"] {
    try {
      return readFileSync(join(this.install.home, "channel"), "utf8").trim() === "prerelease"
        ? "prerelease"
        : "stable"
    } catch {
      return "stable"
    }
  }

  private readStatusFile(): Status | undefined {
    const text = this.readStatusText()
    return text === undefined ? undefined : readStatus(text)
  }

  private readStatusText(): string | undefined {
    try {
      return readFileSync(this.statusFile, "utf8")
    } catch {
      return undefined
    }
  }

  /** The status file as it was: `text`, or none. */
  private restoreStatusText(text: string | undefined): void {
    if (text === undefined) {
      rmSync(this.statusFile, { force: true })
      return
    }
    const temporary = `${this.statusFile}.${process.pid}`
    writeFileSync(temporary, text)
    renameSync(temporary, this.statusFile)
  }

  private writeStatusFile(status: Status): void {
    const temporary = `${this.statusFile}.${process.pid}`
    writeFileSync(temporary, writeStatus(status))
    renameSync(temporary, this.statusFile)
  }
}

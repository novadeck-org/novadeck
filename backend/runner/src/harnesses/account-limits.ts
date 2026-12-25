import { stat } from "node:fs/promises"

import type { AccountAnswer, AccountReading, Install } from "@novadeck/harness-core/harness"
import { agentNames, telemetryLimits, type AccountLimits, type AgentName } from "@novadeck/protocol"

import { logs } from "../log.js"
import { askProgram, environment, type ProgramAsk } from "./limits-reading.js"
import { harnesses } from "./registry.js"
import { locate } from "./service.js"

const log = logs.for("harnesses")

/** Asks a program as `askProgram` does: its answer, or null where it gave none. */
export type AskAccount = <T>(
  program: string,
  reading: ProgramAsk<T>,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  timeoutMs: number,
  signal?: AbortSignal,
) => Promise<T | null>

export type AccountReadingsOptions = {
  readonly ask?: AskAccount
  /** Where the agent's program is, by its absolute path; undefined where it isn't. */
  readonly program?: (agent: AgentName, install: Install) => Promise<string | undefined>
  /** What tells one release of a program from the next at its path; "" where it can't be read. */
  readonly stamp?: (program: string) => Promise<string>
  /** How long after one ask an account is asked again, while a client follows. */
  readonly everyMs?: number
  readonly timeoutMs?: number
  readonly now?: () => number
}

// A release's number in what a program prints for `--version`, as "1.6.3" or "codex-cli 0.179.0".
const versionAsk: ProgramAsk<string> = {
  args: ["--version"],
  input: "",
  read: (line) => /\d+(?:\.\d+)+/.exec(line)?.[0],
}

const parts = (version: string): number[] => version.split(".").map(Number)

/** Whether `version` is `least` or a later release, part by part as numbers. */
export const atLeast = (version: string, least: string): boolean => {
  const [have, want] = [parts(version), parts(least)]
  for (let index = 0; index < Math.max(have.length, want.length); index += 1) {
    const difference = (have[index] ?? 0) - (want[index] ?? 0)
    if (difference !== 0) return difference > 0
  }
  return true
}

// Whether a window is a model's or a quota's own, not the whole account's.
const own = ({ scope }: AccountLimits["limits"][number]): boolean => scope !== undefined

const fileStamp = (program: string): Promise<string> =>
  stat(program).then(
    (file) => `${file.mtimeMs}/${file.size}`,
    () => "",
  )

/**
 * Each agent's own account, as its program answers when asked (`Harness.accountReading`),
 * with no terminal of it needed: Claude Code's, Codex's and Antigravity's. Asked only while
 * a client follows them, each at once if its last ask is older than `everyMs`, then
 * `everyMs` after each ask, whichever clients come and go meanwhile, so nothing runs for a
 * runner nobody looks at. An answer with windows is kept, with when it was read; one that
 * says the account has none, as when the person isn't signed in, drops what was kept; no
 * answer, or one that couldn't say, leaves it as it was, so a client sees how old it is. A
 * model's or a quota's own window a partial answer says nothing of, as Claude Code's when it
 * answers from what it remembers, stays as last read until it resets; any other answer is the
 * whole account, so a window it leaves out is gone, as after signing in to another. An agent
 * that isn't
 * installed, or whose release is older than its ask, isn't asked. The account is the one
 * the person's login environment names.
 */
export class AccountReadings {
  private readonly held = new Map<AgentName, AccountLimits>()
  private readonly askedAt = new Map<AgentName, number>()
  private readonly asking = new Set<AgentName>()
  // Whether the release at a program's path has the ask, by its path and stamp.
  private readonly recent = new Map<string, boolean>()
  private readonly listeners = new Set<() => void>()
  private followers = 0
  // Set for when the next account is due, while a client follows.
  private timer: NodeJS.Timeout | undefined
  // Ends the asks under way as the runner stops.
  private readonly closing = new AbortController()
  private readonly ask: AskAccount
  private readonly program: (agent: AgentName, install: Install) => Promise<string | undefined>
  private readonly stamp: (program: string) => Promise<string>
  private readonly everyMs: number
  private readonly timeoutMs: number
  private readonly now: () => number

  constructor(
    private readonly install: (agent: AgentName) => Promise<Install | undefined>,
    options: AccountReadingsOptions = {},
  ) {
    this.ask = options.ask ?? askProgram
    this.program = options.program ?? ((agent, where) => locate(agent, harnesses[agent], where))
    this.stamp = options.stamp ?? fileStamp
    this.everyMs = options.everyMs ?? 10 * 60_000
    this.timeoutMs = options.timeoutMs ?? 30_000
    this.now = options.now ?? Date.now
  }

  /** What each account last told, in the harnesses' order. */
  list(): AccountLimits[] {
    return agentNames.flatMap((agent) => this.held.get(agent) ?? [])
  }

  /** Calls `listener` each time an account's reading changes; returns how to stop. */
  follow(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** A client follows the accounts until `signal` aborts: they are asked while any does. */
  followed(signal: AbortSignal): void {
    if (signal.aborted) return
    this.followers += 1
    signal.addEventListener(
      "abort",
      () => {
        this.followers -= 1
        if (this.followers === 0) this.stop()
      },
      { once: true },
    )
    this.refresh()
  }

  /** Asks no more until a client follows again; an ask under way ends by itself. */
  stop(): void {
    clearTimeout(this.timer)
    this.timer = undefined
  }

  /** Asks no more, and ends the asks under way with what they started: the runner stops. */
  close(): void {
    this.followers = 0
    this.stop()
    this.closing.abort()
  }

  // Asks each account whose wait is over, and sets the timer for the next one's. The wait
  // is measured from each account's own last ask, by the one clock, so a timer that rings
  // a little early only rings again, and a client that leaves and comes back moves nothing.
  private refresh(): void {
    this.stop()
    if (this.followers === 0 || this.closing.signal.aborted) return
    let next = Number.POSITIVE_INFINITY
    for (const agent of agentNames) {
      const reading = harnesses[agent].accountReading
      // One being asked sets the timer again as its ask ends.
      if (!reading || this.asking.has(agent)) continue
      const asked = this.askedAt.get(agent) ?? Number.NEGATIVE_INFINITY
      // A last ask ahead of the clock was made before the clock was set back: due now.
      const due = asked > this.now() ? Number.NEGATIVE_INFINITY : asked + this.everyMs
      if (due > this.now()) {
        next = Math.min(next, due)
        continue
      }
      this.asking.add(agent)
      this.askedAt.set(agent, this.now())
      void this.read(agent, reading)
        .catch((error: unknown) =>
          log.warn("harnesses.account-failed", `Novadeck could not ask ${agent} for its account`, {
            data: { agent },
            err: error,
          }),
        )
        .finally(() => {
          this.asking.delete(agent)
          this.refresh()
        })
    }
    if (next === Number.POSITIVE_INFINITY) return
    this.timer = setTimeout(() => this.refresh(), Math.max(0, next - this.now()))
    this.timer.unref()
  }

  private async read(agent: AgentName, reading: AccountReading): Promise<void> {
    const install = await this.install(agent)
    const program = install && (await this.program(agent, install))
    // An agent that is gone has no account to show.
    if (!install || !program) return this.keep(agent, "none")
    const env = environment(install.env, reading.env(install))
    if (reading.since && !(await this.has(program, reading.since, env, install.platform))) return
    const answer = await this.ask(
      program,
      reading,
      env,
      install.platform,
      this.timeoutMs,
      this.closing.signal,
    )
    if (answer !== null) this.keep(agent, answer)
  }

  // Whether the release at `program` is `since` or later, asked once for each release there.
  private async has(
    program: string,
    since: string,
    env: NodeJS.ProcessEnv,
    platform: NodeJS.Platform,
  ): Promise<boolean> {
    const stamp = await this.stamp(program)
    const key = `${program}\n${stamp}`
    const known = this.recent.get(key)
    if (known !== undefined) return known
    const version = await this.ask(
      program,
      versionAsk,
      env,
      platform,
      this.timeoutMs,
      this.closing.signal,
    )
    const has = version !== null && atLeast(version, since)
    // One whose file can't be read, or that gave no version, is asked again next time.
    if (stamp !== "" && version !== null) this.recent.set(key, has)
    return has
  }

  private keep(agent: AgentName, answer: AccountAnswer): void {
    if (answer === "failed") return
    if (answer === "none" || answer.limits.length === 0) {
      if (!this.held.delete(agent)) return
    } else {
      const at = this.now()
      // A partial answer says nothing of the models' and quotas' own windows last read,
      // which stand until they reset. A whole one that leaves them out has none.
      const left = answer.partial
        ? (this.held.get(agent)?.limits ?? []).filter(
            (limit) => own(limit) && (limit.resetsAt === null || limit.resetsAt > at),
          )
        : []
      const limits = [...answer.limits, ...left].slice(0, telemetryLimits.windows)
      this.held.set(agent, { agent, limits, at })
    }
    for (const listener of this.listeners) listener()
  }
}

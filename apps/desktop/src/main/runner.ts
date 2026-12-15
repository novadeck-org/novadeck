import type { Logger } from "@novadeck/log"
import { connectRunner } from "@novadeck/runner-client"
import { messagePort, type Transport } from "@novadeck/wire/client"
import { mainPort } from "@novadeck/wire/electron"
import {
  MessageChannelMain,
  utilityProcess,
  type ForkOptions,
  type MessagePortMain,
  type UtilityProcess,
} from "electron"

import {
  databaseArgumentPrefix,
  murmurEngineArgumentPrefix,
  graphicsArgumentPrefix,
  mainBeatMs,
  logArgumentPrefix,
  murmurSourceArgumentPrefix,
  relayArgumentPrefix,
  tourArgumentPrefix,
  versionArgumentPrefix,
  voiceEngineArgumentPrefix,
  voiceSourceArgumentPrefix,
  webArgumentPrefix,
  type RunnerCommand,
  type RunnerReport,
} from "../bridge.js"
import { eachLine, logRunnerOutput } from "./logs/runner-output.js"
import { followHost, type Control, type HostConnection, type HostRunner } from "./runner-host.js"

export type RunnerProcess = {
  /**
   * Hands the runner a fresh port to serve, starting the runner again if it stopped; false
   * once it closes, as `brokerPorts` takes it.
   */
  deliver(port: MessagePortMain): boolean
  /**
   * Ends the runner's shells, then the process; forcibly after `timeoutMs`, and settles
   * `exitGraceMs` after that even if the process never exits, so a quit can't hang on it.
   * Says how it ended. Final: later ports aren't delivered.
   */
  close(timeoutMs?: number, exitGraceMs?: number): Promise<RunnerEnd>
  /** Saves every terminal's restore state now, as when the system session is ending. */
  persist(): void
}

const send = (worker: UtilityProcess, command: RunnerCommand, ports: MessagePortMain[] = []) =>
  worker.postMessage(command, ports)

/**
 * How the runner ended as the app closed it: by itself (or it wasn't running), only once it
 * was killed, or not at all, past its kill, so the process may still be there.
 */
export type RunnerEnd = "closed" | "killed" | "abandoned"

/** What the app hears of each start of the runner, numbered from 1 within the launch. */
export type RunnerEvents = {
  /** The runner started, its process forked. */
  readonly spawned?: (run: number) => void
  /** It can serve, `ms` after it was forked. */
  readonly ready?: (run: number, ms: number) => void
  /**
   * Whether any of its agents is at work, each time that changes; false once its process
   * exits, however it ends, where it last said true.
   */
  readonly working?: (working: boolean) => void
  /** Whether any agent Novadeck supports is installed here, once per start. */
  readonly agentsFound?: (found: boolean) => void
  /** An agent ran in one of its terminals; once per start at most. */
  readonly agentRan?: () => void
  /**
   * Its process exited with `code`: `expected` when the app was closing it and it ended by
   * itself, cleanly. A crash, a kill or the system's OOM killer says more through
   * `child-process-gone`.
   */
  readonly exited?: (run: number, code: number, expected: boolean) => void
  /**
   * V8 had to end it (`type` is `FatalError`), at `location`. Its exit follows. The
   * diagnostic report Electron gives with it is not passed on: it holds the process's
   * stack, heap and environment.
   */
  readonly fatal?: (run: number, type: string, location: string) => void
  /** It didn't end within `ms` of being asked to close, so it was killed. */
  readonly killed?: (run: number, ms: number) => void
  /** It didn't exit even `ms` after it was killed: the close settles without it. */
  readonly abandoned?: (run: number, ms: number) => void
  /** The main process's own connection to it failed, or a call over it did. */
  readonly hostWarning?: (run: number, message: string, error: unknown) => void
  /** A line it wrote to its stdout or stderr, as V8 and native code write a fatal error. */
  readonly output?: (run: number, stream: "stdout" | "stderr", line: string) => void
  /** Its stdout or stderr ended, as it does once the process is gone. */
  readonly outputEnded?: (run: number, stream: "stdout" | "stderr") => void
}

/**
 * What the app logs of the runner's starts, ends and output, in its own log. A development
 * run, `echo`, also passes the runner's output on to its own.
 */
export const logRunnerEvents = (logger: Logger, echo: boolean): RunnerEvents => {
  const runnerLog = logger.for("runner")
  const output = logRunnerOutput(runnerLog)
  return {
    spawned: (start) =>
      runnerLog.info("runner.spawn", "The runner was started.", { data: { run: start } }),
    ready: (start, ms) =>
      runnerLog.info("runner.ready", "The runner answered.", { data: { run: start, ms } }),
    exited: (start, code, expected) => {
      if (expected) {
        runnerLog.info("runner.exit", "The runner exited.", {
          data: { run: start, code, expected },
        })
        return
      }
      runnerLog.error("runner.exit", "The runner exited unexpectedly.", {
        data: { run: start, code, expected },
      })
      // Still said where it always was, as the system's journal keeps a desktop app's output.
      console.error(`Novadeck runner exited unexpectedly (code ${code})`)
    },
    fatal: (start, type, location) =>
      runnerLog.error("runner.fatal", "The runner hit an error V8 could not go on from.", {
        data: { run: start, type, location },
      }),
    killed: (start, ms) =>
      runnerLog.warn("runner.close-timeout", "The runner did not close in time and was killed.", {
        data: { run: start, ms },
      }),
    abandoned: (start, ms) =>
      runnerLog.error("runner.exit-timeout", "The runner did not exit after it was killed.", {
        data: { run: start, ms },
      }),
    hostWarning: (start, message, error) =>
      runnerLog.warn("runner.host", message, { data: { run: start }, err: error }),
    outputEnded: (start, stream) => output.end(start, stream),
    output: (start, stream, line) => {
      output.line(start, stream, line)
      if (echo) (stream === "stderr" ? process.stderr : process.stdout).write(`${line}\n`)
    },
  }
}

/** Starts the runner in a utility process and hands out one MessagePort per connection. */
export const startRunner = (options: {
  computer?: Control | undefined
  entry: string
  database: string
  relay: string
  /** Where the tour's seed project and libraries are (`tourAssets`), as JSON. */
  tour: string
  /** The page the runner serves to other devices, once the person lets them in (`webFolder`). */
  web?: string
  /** The voice engine's manifest and where its archive is downloaded from. */
  engine: string
  source: string
  /** The same for murmur's engine. */
  murmurEngine: string
  murmurSource: string
  /** The app saw only software rendering, so murmur can't run and voice input installs its small model. */
  softwareGraphics?: boolean
  /** The app's version, which the runner's `runner.json` names. */
  version?: string
  /**
   * The key saved transcripts are encrypted with, base64, or null where none can be kept
   * safe. Sent to each runner once known; the launch doesn't wait for it, as a keyring's
   * unlock may wait on the person.
   */
  transcriptKey: Promise<string | null>
  /** How start `run` writes its log: the argument after `logArgumentPrefix`, if it keeps one. */
  log?: (run: number) => string
  events?: RunnerEvents
  /** How the process is started: Electron's `utilityProcess.fork`, or a test's stand-in. */
  fork?: (entry: string, args: string[], options: ForkOptions) => UtilityProcess
  /** The channel the main process's own connection to each start goes over; a test's stand-in. */
  channel?: () => Pick<MessageChannelMain, "port1" | "port2">
  /** How that connection is made: `connectRunner`, or a test's stand-in. */
  connect?: (transport: Transport, options: { timeoutMs: number }) => Promise<HostRunner>
}): RunnerProcess => {
  const {
    events = {},
    fork = (entry, args, forkOptions) => utilityProcess.fork(entry, args, forkOptions),
    channel = () => new MessageChannelMain(),
    connect = connectRunner,
  } = options
  let child: UtilityProcess | undefined
  // The main process's own connection to the running start, as `followHost` keeps it.
  let host: HostConnection | undefined
  let closing: Promise<RunnerEnd> | undefined
  // Whether closing had to kill the runner, which then didn't end as asked.
  let killed = false
  let runs = 0
  const spawn = () => {
    runs += 1
    const run = runs
    const forkedAt = performance.now()
    const worker = fork(
      options.entry,
      [
        `${databaseArgumentPrefix}${options.database}`,
        `${relayArgumentPrefix}${options.relay}`,
        `${tourArgumentPrefix}${options.tour}`,
        ...(options.web !== undefined ? [`${webArgumentPrefix}${options.web}`] : []),
        `${voiceEngineArgumentPrefix}${options.engine}`,
        `${voiceSourceArgumentPrefix}${options.source}`,
        `${murmurEngineArgumentPrefix}${options.murmurEngine}`,
        `${murmurSourceArgumentPrefix}${options.murmurSource}`,
        ...(options.softwareGraphics ? [`${graphicsArgumentPrefix}software`] : []),
        ...(options.version ? [`${versionArgumentPrefix}${options.version}`] : []),
        ...(options.log ? [`${logArgumentPrefix}${options.log(run)}`] : []),
      ],
      // Its output is piped, so what only reaches stderr, as V8's out-of-memory report,
      // lands in the app's log.
      { serviceName: "Novadeck Runner", stdio: "pipe" },
    )
    events.spawned?.(run)
    // Whether its agents work, as it last said.
    let working = false
    // The main process's own connection to this start, over a port it hands it first (`host.*`):
    // the transcript key, given to a runner started again after a crash too (one that never
    // hears of it saves no transcripts), whether its agents work, and its launch facts.
    const { port1, port2 } = channel()
    send(worker, { type: "connect" }, [port1])
    const connection = followHost({
      computer: options.computer,
      transport: messagePort(mainPort(port2)),
      connect,
      transcriptKey: options.transcriptKey,
      working: (now) => {
        if (child !== worker) return
        working = now
        events.working?.(now)
      },
      agentsFound: (found) => {
        if (child === worker) events.agentsFound?.(found)
      },
      agentRan: () => {
        if (child === worker) events.agentRan?.()
      },
      warn: (message, error) => events.hostWarning?.(run, message, error),
    })
    host = connection
    for (const stream of ["stdout", "stderr"] as const)
      eachLine(
        worker[stream],
        (line) => events.output?.(run, stream, line),
        () => events.outputEnded?.(run, stream),
      )
    // Electron emits it when V8 ends the process; with no listener, the emitter would throw
    // it in the main process, which shows Electron's error dialog over the app.
    worker.on("error", (type, location) => events.fatal?.(run, type, location))
    worker.on("message", (report: RunnerReport) => {
      if (report?.type === "ready") events.ready?.(run, Math.round(performance.now() - forkedAt))
    })
    worker.once("exit", (code) => {
      connection.end()
      if (host === connection) host = undefined
      if (child === worker) child = undefined
      // A runner that crashed mid-turn told no end of it.
      if (working) events.working?.(false)
      // The next connection request starts a new runner.
      events.exited?.(run, code, closing !== undefined && !killed && code === 0)
    })
    child = worker
    return worker
  }
  spawn()
  // The runner logs the main process as stalled when these stop; see ../runner/main-watch.ts.
  const beats = setInterval(() => {
    if (child && !closing) send(child, { type: "beat" })
  }, mainBeatMs)
  return {
    deliver(port) {
      if (closing) return false
      send(child ?? spawn(), { type: "connect" }, [port])
      return true
    },
    persist() {
      if (child && !closing) send(child, { type: "persist" })
    },
    close(timeoutMs = 5_000, exitGraceMs = 2_000) {
      clearInterval(beats)
      closing ??= new Promise<RunnerEnd>((resolve) => {
        const worker = child
        if (!worker) {
          resolve("closed")
          return
        }
        const run = runs
        let abandon: ReturnType<typeof setTimeout> | undefined
        const timer = setTimeout(() => {
          killed = true
          events.killed?.(run, timeoutMs)
          worker.kill()
          // A process stuck past its kill, as in a write to a drive that stopped answering,
          // must not hold the quit for ever.
          abandon = setTimeout(() => {
            events.abandoned?.(run, exitGraceMs)
            resolve("abandoned")
          }, exitGraceMs)
        }, timeoutMs)
        worker.once("exit", () => {
          clearTimeout(timer)
          clearTimeout(abandon)
          resolve(killed ? "killed" : "closed")
        })
        // Over its own connection where that is up; over the parent port where it isn't, or
        // where the call fails.
        const byPort = () => {
          if (child === worker) send(worker, { type: "close" })
        }
        if (!host?.close(byPort)) byPort()
      })
      return closing
    },
  }
}

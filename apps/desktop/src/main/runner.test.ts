import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"

import type { HostLaunch } from "@novadeck/protocol"
import type { ForkOptions, MessagePortMain, UtilityProcess } from "electron"
import { afterEach, beforeEach, vi } from "vitest"

import { mainBeatMs, type RunnerCommand } from "../bridge.js"
import { context, describe, expect, it } from "../test"
import { appLog } from "./logs/logs.test-support"
import { logRunnerEvents, startRunner, type RunnerEnd, type RunnerEvents } from "./runner"
import type { HostRunner } from "./runner-host"

/** A stream a test pushes to, as a runner's `host.working` or `host.launch` answers. */
const pushed = <T>() => {
  const items: T[] = []
  let wake: (() => void) | undefined
  let ended = false
  const iterate = async function* (): AsyncGenerator<T, undefined> {
    for (;;) {
      if (items.length > 0) yield items.shift() as T
      else if (ended) return undefined
      // eslint-disable-next-line no-await-in-loop -- Waits for the next push.
      else await new Promise<void>((resolve) => (wake = resolve))
    }
  }
  return {
    iterator: iterate(),
    push(item: T) {
      items.push(item)
      wake?.()
    },
    end() {
      ended = true
      wake?.()
    },
  }
}

/** The runner as the main process's own connection to one start sees it, driven by the test. */
class FakeHost {
  readonly working = pushed<boolean>()
  readonly launch = pushed<HostLaunch>()
  readonly keys: (string | null)[] = []
  closes = 0
  closed = 0
  refuseClose = false
  readonly runner: HostRunner = {
    computer: {
      watch: () => {
        throw new Error("No desktop")
      },
      stop: async () => {},
    },
    host: {
      computer: async () => {
        throw new Error("No desktop")
      },
      computerReply: async () => {},
      transcriptKey: (key) => {
        this.keys.push(key)
        return Promise.resolve()
      },
      close: () => {
        this.closes += 1
        return this.refuseClose
          ? Promise.reject(Object.assign(new Error("No."), { code: "CONFLICT" }))
          : Promise.resolve()
      },
      working: () => this.working.iterator,
      launch: () => this.launch.iterator,
    },
    close: () => {
      this.closed += 1
      this.working.end()
      this.launch.end()
      return Promise.resolve()
    },
  }
}

/** A utility process as the runner's host sees one: what it was sent, and whether it was killed. */
class FakeWorker extends EventEmitter {
  readonly sent: { command: RunnerCommand; ports: number }[] = []
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  kills = 0
  constructor(
    readonly entry: string,
    readonly args: string[],
    readonly options: ForkOptions,
  ) {
    super()
  }
  postMessage(command: RunnerCommand, ports: MessagePortMain[] = []): void {
    this.sent.push({ command, ports: ports.length })
  }
  kill(): boolean {
    this.kills += 1
    return true
  }
  /** What it was sent, by type. */
  commands(): string[] {
    return this.sent.map(({ command }) => command.type)
  }
  exit(code: number): void {
    this.stdout.end()
    this.stderr.end()
    this.emit("exit", code)
  }
}

const port = {} as MessagePortMain

/**
 * Starts the runner on fake processes, with every event it reports recorded in order. Each
 * start's own connection connects at once, unless `connects` is false.
 */
const start = (options: { transcriptKey?: Promise<string | null>; connects?: boolean } = {}) => {
  const workers: FakeWorker[] = []
  const hosts: FakeHost[] = []
  const heard: unknown[][] = []
  const record =
    (name: keyof RunnerEvents) =>
    (...args: unknown[]) =>
      heard.push([name, ...args])
  const runner = startRunner({
    entry: "/app/out/main/runner.js",
    database: "/data/workspace.sqlite",
    relay: "/app/relay",
    tour: '{"seed":"/app/tour/seed"}',
    engine: "/app/voice/engine.json",
    source: "https://example.test/voice",
    murmurEngine: "/app/murmur/engine.json",
    murmurSource: "https://example.test/murmur",
    version: "1.2.3",
    transcriptKey: options.transcriptKey ?? Promise.resolve("a2V5"),
    log: (run) => `log-${run}`,
    events: {
      spawned: record("spawned"),
      ready: record("ready"),
      working: record("working"),
      agentsFound: record("agentsFound"),
      agentRan: record("agentRan"),
      exited: record("exited"),
      fatal: record("fatal"),
      killed: record("killed"),
      abandoned: record("abandoned"),
    },
    fork: (entry, args, forkOptions) => {
      const worker = new FakeWorker(entry, args, forkOptions)
      workers.push(worker)
      return worker as unknown as UtilityProcess
    },
    channel: () => ({ port1: port, port2: port }),
    connect: () => {
      const host = new FakeHost()
      hosts.push(host)
      return options.connects === false ? new Promise(() => {}) : Promise.resolve(host.runner)
    },
  })
  return {
    runner,
    workers,
    hosts,
    heard,
    current: () => workers.at(-1)!,
    host: () => hosts.at(-1)!,
  }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe("the runner's process", () => {
  context("as the app starts it", () => {
    it("forks the runner's entry with the app's paths and its log, its output piped", () => {
      const { workers, heard } = start()
      expect(workers).toHaveLength(1)
      const [worker] = workers
      expect(worker?.entry).toBe("/app/out/main/runner.js")
      expect(worker?.args).toEqual([
        "--novadeck-database=/data/workspace.sqlite",
        expect.stringContaining("/app/relay"),
        expect.stringContaining("/app/tour/seed"),
        expect.stringContaining("/app/voice/engine.json"),
        expect.stringContaining("https://example.test/voice"),
        expect.stringContaining("/app/murmur/engine.json"),
        expect.stringContaining("https://example.test/murmur"),
        "--novadeck-version=1.2.3",
        "--novadeck-log=log-1",
      ])
      expect(worker?.options).toEqual({ serviceName: "Novadeck Runner", stdio: "pipe" })
      expect(heard).toEqual([["spawned", 1]])
    })

    it("hands it its own port first, then each port to the running runner", () => {
      const { runner, workers, hosts, current } = start()
      expect(runner.deliver(port)).toBe(true)
      expect(runner.deliver(port)).toBe(true)
      expect(workers).toHaveLength(1)
      expect(hosts).toHaveLength(1)
      expect(current().sent.filter(({ command }) => command.type === "connect")).toEqual([
        { command: { type: "connect" }, ports: 1 },
        { command: { type: "connect" }, ports: 1 },
        { command: { type: "connect" }, ports: 1 },
      ])
    })

    it("says whether its agents work, as its own connection hears", async () => {
      const { host, heard } = start()
      await vi.advanceTimersByTimeAsync(0)
      host().working.push(false)
      host().working.push(true)
      host().working.push(false)
      await vi.advanceTimersByTimeAsync(0)
      expect(heard.filter(([event]) => event === "working")).toEqual([
        ["working", false],
        ["working", true],
        ["working", false],
      ])
    })

    it("says whether agents are installed and that one ran, once each per start", async () => {
      const { host, heard } = start()
      await vi.advanceTimersByTimeAsync(0)
      host().launch.push({ agentsFound: null, agentRan: false })
      host().launch.push({ agentsFound: true, agentRan: false })
      host().launch.push({ agentsFound: true, agentRan: true })
      host().launch.push({ agentsFound: false, agentRan: true })
      await vi.advanceTimersByTimeAsync(0)
      expect(heard.filter(([event]) => event === "agentsFound" || event === "agentRan")).toEqual([
        ["agentsFound", true],
        ["agentRan"],
      ])
    })

    it("sends nothing it once sent over the parent port", () => {
      const { current } = start()
      expect(current().commands()).not.toContain("transcriptKey")
    })

    it("says when it is ready, and how long it took", () => {
      const { current, heard } = start()
      vi.advanceTimersByTime(40)
      current().emit("message", { type: "ready" })
      expect(heard.at(-1)).toEqual(["ready", 1, expect.any(Number)])
    })

    it("beats to it while it runs", () => {
      const { current } = start()
      vi.advanceTimersByTime(mainBeatMs * 3)
      expect(
        current()
          .commands()
          .filter((type) => type === "beat"),
      ).toHaveLength(3)
    })
  })

  context("when it exits on its own", () => {
    it("says it was unexpected, and the next port starts it again with its own log", async () => {
      const { runner, workers, hosts, heard } = start()
      await vi.advanceTimersByTimeAsync(0)
      hosts[0]?.working.push(true)
      await vi.advanceTimersByTimeAsync(0)
      workers[0]?.exit(1)
      // Its connection is dropped with it.
      expect(hosts[0]?.closed).toBe(1)
      // A runner that crashed mid-turn told no end of it: its agents count as stopped.
      expect(heard.slice(-2)).toEqual([
        ["working", false],
        ["exited", 1, 1, false],
      ])
      expect(runner.deliver(port)).toBe(true)
      expect(workers).toHaveLength(2)
      expect(workers[1]?.args.at(-1)).toBe("--novadeck-log=log-2")
      expect(workers[1]?.commands()).toContain("connect")
      expect(hosts).toHaveLength(2)
      expect(heard.at(-1)).toEqual(["spawned", 2])
    })

    it("hears nothing more of a start that is gone", async () => {
      const { runner, workers, hosts, heard } = start({ connects: true })
      await vi.advanceTimersByTimeAsync(0)
      workers[0]?.exit(1)
      runner.deliver(port)
      hosts[0]?.working.push(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(heard.filter(([event]) => event === "working")).toEqual([])
    })

    it("beats to none while none runs", () => {
      const { workers } = start()
      workers[0]?.exit(1)
      const before = workers[0]?.sent.length
      vi.advanceTimersByTime(mainBeatMs * 3)
      expect(workers[0]?.sent).toHaveLength(before ?? 0)
    })
  })

  context("given the transcript key", () => {
    it("hands it to the runner over its own connection once the key is known", async () => {
      let give: (key: string | null) => void = () => {}
      const { host } = start({ transcriptKey: new Promise((resolve) => (give = resolve)) })
      await vi.advanceTimersByTimeAsync(0)
      expect(host().keys).toEqual([])
      give("a2V5")
      await vi.advanceTimersByTimeAsync(0)
      expect(host().keys).toEqual(["a2V5"])
    })

    it("hands it to a runner started again, and never to one that is gone", async () => {
      let give: (key: string | null) => void = () => {}
      const { runner, workers, hosts } = start({
        transcriptKey: new Promise((resolve) => (give = resolve)),
      })
      await vi.advanceTimersByTimeAsync(0)
      workers[0]?.exit(1)
      runner.deliver(port)
      give(null)
      await vi.advanceTimersByTimeAsync(0)
      expect(hosts[0]?.keys).toEqual([])
      expect(hosts[1]?.keys).toEqual([null])
      workers[1]?.exit(1)
      runner.deliver(port)
      await vi.advanceTimersByTimeAsync(0)
      expect(hosts[2]?.keys).toEqual([null])
    })
  })

  context("when V8 ends it with a fatal error", () => {
    it("reports it, throws nothing into the main process, and still hears the exit", () => {
      const { current, heard } = start()
      const worker = current()
      expect(() =>
        worker.emit("error", "FatalError", "v8::internal::Heap", "{ the whole report }"),
      ).not.toThrow()
      worker.exit(134)
      expect(heard.slice(-2)).toEqual([
        ["fatal", 1, "FatalError", "v8::internal::Heap"],
        ["exited", 1, 134, false],
      ])
    })
  })

  context("as the app closes it", () => {
    it("asks it to close over its own connection, and settles once it exits by itself, as expected", async () => {
      const { runner, current, host, heard } = start()
      await vi.advanceTimersByTimeAsync(0)
      const closed = vi.fn<(end: RunnerEnd) => void>()
      void runner.close().then(closed)
      expect(host().closes).toBe(1)
      expect(current().commands()).not.toContain("close")
      await vi.advanceTimersByTimeAsync(0)
      expect(closed).not.toHaveBeenCalled()
      current().exit(0)
      await vi.advanceTimersByTimeAsync(0)
      expect(closed).toHaveBeenCalledWith("closed")
      expect(current().kills).toBe(0)
      expect(heard.at(-1)).toEqual(["exited", 1, 0, true])
    })

    it("asks over the parent port where its own connection isn't up", () => {
      const { runner, current } = start({ connects: false })
      void runner.close()
      expect(current().commands().at(-1)).toBe("close")
    })

    it("asks over the parent port where its own connection's close fails", async () => {
      const { runner, current, host } = start()
      await vi.advanceTimersByTimeAsync(0)
      host().refuseClose = true
      void runner.close()
      await vi.advanceTimersByTimeAsync(0)
      expect(host().closes).toBe(1)
      expect(current().commands().at(-1)).toBe("close")
    })

    it("is final: no port is delivered, no runner started, no beat or save sent", async () => {
      const { runner, workers, current } = start()
      const closing = runner.close()
      expect(runner.close()).toBe(closing)
      current().exit(0)
      await closing
      const sent = current().sent.length
      expect(runner.deliver(port)).toBe(false)
      runner.persist()
      vi.advanceTimersByTime(mainBeatMs * 3)
      expect(workers).toHaveLength(1)
      expect(current().sent).toHaveLength(sent)
    })

    it("settles at once when no runner is running", async () => {
      const { runner, current } = start()
      current().exit(1)
      await expect(runner.close()).resolves.toBe("closed")
    })

    it("counts a crash while it closes as unexpected", async () => {
      const { runner, current, heard } = start()
      const closing = runner.close()
      current().exit(1)
      await expect(closing).resolves.toBe("closed")
      expect(heard.at(-1)).toEqual(["exited", 1, 1, false])
    })

    it("kills it when it doesn't exit in time, and says so", async () => {
      const { runner, current, heard } = start()
      const closed = vi.fn<(end: RunnerEnd) => void>()
      void runner.close(5_000).then(closed)
      await vi.advanceTimersByTimeAsync(4_999)
      expect(current().kills).toBe(0)
      await vi.advanceTimersByTimeAsync(1)
      expect(current().kills).toBe(1)
      expect(heard.at(-1)).toEqual(["killed", 1, 5_000])
      expect(closed).not.toHaveBeenCalled()
      current().exit(0)
      await vi.advanceTimersByTimeAsync(0)
      expect(closed).toHaveBeenCalledWith("killed")
      expect(heard.at(-1)).toEqual(["exited", 1, 0, false])
      // It exited after all: it isn't given up on later.
      await vi.advanceTimersByTimeAsync(10_000)
      expect(heard.map(([name]) => name)).not.toContain("abandoned")
    })

    it("doesn't kill it once it has exited", async () => {
      const { runner, current } = start()
      const closing = runner.close(5_000)
      current().exit(0)
      await closing
      await vi.advanceTimersByTimeAsync(10_000)
      expect(current().kills).toBe(0)
    })

    it("settles without it when it doesn't exit even after the kill", async () => {
      const { runner, current, heard } = start()
      const closed = vi.fn<(end: RunnerEnd) => void>()
      void runner.close(5_000, 2_000).then(closed)
      await vi.advanceTimersByTimeAsync(5_000 + 1_999)
      expect(closed).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(closed).toHaveBeenCalledWith("abandoned")
      expect(current().kills).toBe(1)
      expect(heard.slice(-2)).toEqual([
        ["killed", 1, 5_000],
        ["abandoned", 1, 2_000],
      ])
    })
  })
})

describe("what the app logs of the runner", () => {
  it("logs a fatal error without its report, and a kill and a stuck exit as faults", () => {
    const { logger, lines } = appLog()
    const events = logRunnerEvents(logger, false)
    events.fatal?.(3, "FatalError", "v8::internal::Heap")
    events.killed?.(3, 5_000)
    events.abandoned?.(3, 2_000)
    logger.close()
    expect(lines().map((line) => [line.evt, line.level, line.data])).toEqual([
      ["runner.fatal", "error", { run: 3, type: "FatalError", location: "v8::internal::Heap" }],
      ["runner.close-timeout", "warn", { run: 3, ms: 5_000 }],
      ["runner.exit-timeout", "error", { run: 3, ms: 2_000 }],
    ])
  })
})

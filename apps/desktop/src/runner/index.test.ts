import { spawn, type ChildProcess } from "node:child_process"
import { createDecipheriv, randomBytes } from "node:crypto"
import { on, once } from "node:events"
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { pathToFileURL } from "node:url"

import { relayName, relayPath } from "@novadeck/relay"
import { connectRunner } from "@novadeck/runner-client"
import type { MessagePortLike } from "@novadeck/wire"
import { messagePort } from "@novadeck/wire/client"
import { vi } from "vitest"

import {
  databaseArgumentPrefix,
  graphicsArgumentPrefix,
  logArgumentPrefix,
  relayArgumentPrefix,
  versionArgumentPrefix,
} from "../bridge"
import type { LogSetup } from "../logging"
import { context, describe, expect, it } from "../test"

const entry = pathToFileURL(join(process.cwd(), "out", "main", "runner.js")).href

// Stands in for Electron's utility process, a process of its own as that is: `process.parentPort`
// relays this process's IPC, and the ports the main process hands over are relayed on it too,
// each by its number. Like a utility process, it ends once the main process is gone. A worker
// thread stood in until #1501's Node 24 showed what that misses: a runner exits as soon as it
// has closed, while node-pty is still ending its terminals (each one's output worker and exit
// watch), and a worker's exit tears those down inside the test's process. On a loaded Windows
// machine, after the test of 33 shells, that killed it with a fast-fail (0xC0000409): 28 of 40
// runs on Node 24 and 6 of 40 on 26, none with the exit 3 s later or with the runner a process
// of its own, which exited 0 every time. The runner listens once it has started, and the test
// hears of it, so the time it takes to start, long on a busy Windows machine, isn't charged to
// the connection's handshake.
const utility = `
const ports = new Map()
const portOf = (id) => {
  const port = { listeners: { message: [], close: [] }, queued: [], started: false }
  ports.set(id, port)
  const deliver = (data) => {
    for (const listener of port.listeners.message) listener({ data })
  }
  port.receive = (data) => (port.started ? deliver(data) : port.queued.push(data))
  port.end = () => {
    ports.delete(id)
    for (const listener of port.listeners.close) listener()
  }
  // Electron's MessagePortMain, as the runner uses it: messages wait for start().
  return {
    on: (type, listener) => port.listeners[type]?.push(listener),
    start: () => {
      if (port.started) return
      port.started = true
      for (const data of port.queued.splice(0)) deliver(data)
    },
    postMessage: (data) => process.connected && process.send({ port: id, data }, () => {}),
    close: () => {
      if (!ports.has(id)) return
      if (process.connected) process.send({ port: id, closed: true }, () => {})
      port.end()
    },
  }
}
process.on("message", (message) => {
  if (message?.port === undefined) return
  const port = ports.get(message.port)
  if (message.closed) port?.end()
  else port?.receive(message.data)
})
process.on("disconnect", () => process.exit(1))
process.parentPort = {
  on: (_type, listener) => {
    process.on("message", (message) => {
      if (message?.port !== undefined) return
      listener({ data: message.data, ports: message.connect === undefined ? [] : [portOf(message.connect)] })
    })
    process.send("listening")
  },
  postMessage: (message) => process.send(message, () => {}),
}
import(process.env.NOVADECK_TEST_RUNNER_ENTRY)
`

// The test's end of a port handed to the runner, by its number, over the runner's IPC.
const portTo = (host: ChildProcess, id: number): MessagePortLike => {
  const listeners = {
    message: new Set<(event: { data: unknown }) => void>(),
    close: new Set<() => void>(),
  }
  let open = true
  const end = () => {
    if (!open) return
    open = false
    host.off("message", receive)
    host.off("exit", end)
    for (const listener of listeners.close) listener()
  }
  const receive = (message: { port?: number; data?: unknown; closed?: boolean }) => {
    if (message?.port !== id) return
    if (message.closed) end()
    else for (const listener of listeners.message) listener({ data: message.data })
  }
  host.on("message", receive)
  host.on("exit", end)
  // A runner already gone closes it at once, rather than leave the handshake to time out.
  if (!host.connected) end()
  const send = (message: object) => {
    if (open && host.connected) host.send(message, () => {})
  }
  return {
    postMessage: (data) => send({ port: id, data }),
    close: () => {
      send({ port: id, closed: true })
      end()
    },
    addEventListener: ((type: "message" | "close", listener: never) => {
      listeners[type].add(listener)
    }) as MessagePortLike["addEventListener"],
  }
}

// A title a terminal program sets (OSC 0, 1 or 2), which the screen never draws; one
// still arriving runs to the end of what came so far.
// eslint-disable-next-line no-control-regex -- Terminal escape sequences.
const title = /\u001b\][012];[^\u0007\u001b]*(?:\u0007|\u001b\\|\u001b?$)/g

// A sealed transcript's text, as the runner seals it: `v1.` and the base64 of a 12-byte
// nonce, the 16-byte tag and the AES-256-GCM ciphertext, with the terminal's id bound in;
// the ciphertext holds the time it was saved (8 bytes) and then the text.
const opened = (value: string, key: Buffer, terminalId: string): string => {
  if (!value.startsWith("v1.")) return ""
  const bytes = Buffer.from(value.slice(3), "base64")
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12))
  decipher.setAAD(Buffer.from(terminalId))
  decipher.setAuthTag(bytes.subarray(12, 28))
  const plain = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()])
  return plain.subarray(8).toString("utf8")
}

const start = (database: string, extra: readonly string[] = []) => {
  const host = spawn(
    process.execPath,
    [
      "-e",
      utility,
      "--",
      `${databaseArgumentPrefix}${database}`,
      `${relayArgumentPrefix}${relayPath}`,
      ...extra,
    ],
    {
      env: { ...process.env, NOVADECK_TEST_RUNNER_ENTRY: entry },
      serialization: "advanced",
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    },
  )
  // How it exited: a runner that ends as asked exits with 0, as the main process expects of its
  // utility process, so a crash on the way out fails the test rather than going unseen.
  const exited = once(host, "exit").then(([code, signal]) => ({ code, signal }))
  // Rejects if the runner fails to start, rather than leaving the handshake to time out. It
  // says it is ready first, as the main process hears, then listens.
  const listening = (async () => {
    for await (const [message] of on(host, "message", { close: ["exit"] }))
      if (message === "listening") return
    throw new Error("The runner exited before it listened.")
  })()
  // Awaited by the first connection; a runner that never listens fails that, not the run.
  listening.catch(() => {})
  // Nothing reaches a runner that has exited, and that is no error of its own: its exit, and
  // the port that closes with it, tell the test.
  const tell = (message: object) => {
    if (host.connected) host.send(message, () => {})
  }
  let ports = 0
  const connect = async () => {
    await listening
    ports += 1
    tell({ data: { type: "connect" }, connect: ports })
    return connectRunner(messagePort(portTo(host, ports)), { timeoutMs: 10_000 })
  }
  const persist = () => tell({ data: { type: "persist" } })
  // The transcripts' key, as the main process hands it over once the keychain gave it, over
  // its own connection.
  const key = async (bytes: Buffer | null) => {
    const client = await connect()
    try {
      await client.host.transcriptKey(bytes?.toString("base64") ?? null)
    } finally {
      await client.close()
    }
  }
  const close = async () => {
    tell({ data: { type: "close" } })
    // Soft, as it is often checked in a `finally`: a test that failed first keeps its own error.
    expect.soft(await exited).toEqual({ code: 0, signal: null })
  }
  return { host, exited, connect, persist, key, close }
}

describe("compiled desktop runner", () => {
  context("in a utility process given a port by the main process", () => {
    it("serves shells and stores metadata in the given database", async () => {
      const directory = await mkdtemp(join(tmpdir(), "novadeck-runner-"))
      const database = join(directory, "workspace.sqlite")
      const runner = start(database)
      const transcriptKey = randomBytes(32)
      await runner.key(transcriptKey)
      try {
        const client = await runner.connect()
        const project = await client.projects.create({
          id: crypto.randomUUID(),
          name: "Desktop",
          cwd: directory,
        })
        const session = await client.sessions.create({
          id: crypto.randomUUID(),
          projectId: project.id,
          name: "Shell",
        })
        const created = await client.terminals.create({
          id: crypto.randomUUID(),
          sessionId: session.id,
          cols: 80,
          rows: 24,
        })
        const terminal = await client.terminals.attach(created.id)
        let text = ""
        const reading = (async () => {
          for await (const event of terminal) {
            if (event.type === "snapshot") text = event.data
            if (event.type === "output") text += event.data
            if (text.replaceAll(title, "").includes("DESKTOP_42")) return
          }
        })()
        // The typed echo differs from the output, so only the shell's answer matches. On
        // Windows, cmd's title likely names the running command as it parses it, which
        // ConPTY may send ahead of the drawn output; only drawn output counts.
        await terminal.write(
          process.platform === "win32" ? "echo DESKTOP_4^2\r" : 'echo DESKTOP_4""2\r',
        )
        await reading
        // Asked to before the system session ends, it saves the terminal's screen, as it
        // stands then, sealed with the key the main process gave; asked again each time, the latest
        // ask counts.
        const saved = new DatabaseSync(database, { readOnly: true })
        try {
          await expect
            .poll(
              () => {
                runner.persist()
                const row = saved
                  .prepare("SELECT transcript FROM terminals WHERE id = ?")
                  .get(created.id) as { transcript: string | null } | undefined
                return opened(row?.transcript ?? "", transcriptKey, created.id)
              },
              { timeout: 15_000, interval: 200 },
            )
            .toContain("DESKTOP_42")
        } finally {
          saved.close()
        }
        await client.close()
        expect((await stat(database)).isFile()).toBe(true)
        // Its shell integration, and the plugins agents install from, live beside the
        // database, in the app's own directory.
        expect((await readdir(join(directory, "shell", "plugins"))).toSorted()).toEqual([
          "agy",
          "claude",
          "codex",
          "opencode",
          "pi",
        ])
        // With its own copy of the relay the main process gave it, which agents start.
        expect(await readFile(join(directory, "shell", relayName))).toEqual(
          await readFile(relayPath),
        )
      } finally {
        await runner.close()
        await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
      }
    }, 30_000)

    // Starting 33 shells is real work: on Windows each is a ConPTY with its own console
    // host and output worker. Under 1s on Linux and about 2s on macOS, it takes 3-6s on
    // Windows CI, and took 19s there in a run that slowed every test in this file about
    // sixfold, which left the 20s it had no room.
    it("has no terminal limit, unlike a standalone runner", async () => {
      const directory = await mkdtemp(join(tmpdir(), "novadeck-runner-"))
      const runner = start(join(directory, "workspace.sqlite"))
      try {
        const client = await runner.connect()
        const project = await client.projects.create({
          id: crypto.randomUUID(),
          name: "Many",
          cwd: directory,
        })
        const session = await client.sessions.create({
          id: crypto.randomUUID(),
          projectId: project.id,
          name: "Many",
        })
        // All at once: the desktop MessagePort connection allows 1,024 calls in flight.
        const created = await Promise.all(
          Array.from({ length: 33 }, () =>
            client.terminals.create({
              id: crypto.randomUUID(),
              sessionId: session.id,
              cols: 80,
              rows: 24,
            }),
          ),
        )
        expect(created.filter((terminal) => terminal.exit === null)).toHaveLength(33)
        await client.close()
      } finally {
        await runner.close()
        await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
      }
    }, 60_000)

    it("is followed and ended over the main process's own connection", async () => {
      const directory = await mkdtemp(join(tmpdir(), "novadeck-runner-"))
      try {
        const runner = start(join(directory, "workspace.sqlite"))
        const client = await runner.connect()
        const working = client.host.working()
        await expect(working.next()).resolves.toEqual({ value: false, done: false })
        const launch = client.host.launch()
        await expect(launch.next()).resolves.toMatchObject({ value: { agentRan: false } })
        await client.host.close()
        await expect(runner.exited).resolves.toEqual({ code: 0, signal: null })
        await client.close()
      } finally {
        await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
      }
    }, 20_000)

    it("keeps metadata when the main process starts a new runner", async () => {
      const directory = await mkdtemp(join(tmpdir(), "novadeck-runner-"))
      const database = join(directory, "workspace.sqlite")
      try {
        const first = start(database)
        const client = await first.connect()
        await client.projects.create({ id: crypto.randomUUID(), name: "Persisted", cwd: directory })
        await client.close()
        await first.close()

        const second = start(database)
        const again = await second.connect()
        await expect(again.projects.list()).resolves.toEqual([
          expect.objectContaining({ name: "Persisted" }),
        ])
        await again.close()
        await second.close()
      } finally {
        // The relay copied in for agents may be held a moment after it was written, as an
        // antivirus scans a fresh copy: retried for up to about 5.5 s, Node backing off linearly.
        await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
      }
    }, 20_000)

    it("holds its data folder, named with the app's version, until it closes", async () => {
      const directory = await mkdtemp(join(tmpdir(), "novadeck-runner-"))
      try {
        const runner = start(join(directory, "workspace.sqlite"), [`${versionArgumentPrefix}1.2.3`])
        const client = await runner.connect()
        // Written again once the `novadeck` command's socket listens, which it then names.
        await vi.waitFor(
          async () => {
            const text = await readFile(join(directory, "runner.json"), "utf8")
            expect(JSON.parse(text)).toEqual({
              pid: runner.host.pid,
              port: null,
              version: "1.2.3",
              revision: expect.any(Number),
              id: expect.any(String),
              commands: expect.any(String),
            })
          },
          { timeout: 10_000, interval: 20 },
        )
        await client.close()
        await runner.close()
        await expect(stat(join(directory, "runner.json"))).rejects.toMatchObject({
          code: "ENOENT",
        })
      } finally {
        await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
      }
    }, 20_000)

    it("tells murmur and voice input the main process saw only software rendering", async () => {
      const directory = await mkdtemp(join(tmpdir(), "novadeck-runner-"))
      try {
        const states: (string | null)[] = []
        const aims: string[] = []
        for (const extra of [[`${graphicsArgumentPrefix}software`], []]) {
          const runner = start(join(directory, "workspace.sqlite"), extra)
          // eslint-disable-next-line no-await-in-loop -- One runner at a time on the one database.
          const client = await runner.connect()
          // eslint-disable-next-line no-await-in-loop -- As above.
          for await (const state of client.murmur.watch()) {
            states.push(state.unsupported?.reason ?? null)
            break
          }
          // eslint-disable-next-line no-await-in-loop -- As above.
          for await (const state of client.voice.watch()) {
            aims.push(state.aim)
            break
          }
          // eslint-disable-next-line no-await-in-loop -- As above.
          await client.close()
          // eslint-disable-next-line no-await-in-loop -- As above.
          await runner.close()
        }
        expect(states[0]).toEqual(expect.stringContaining("software"))
        expect(states[1]).toBeNull()
        // Voice input installs its small model straight away only where the main process said so.
        expect(aims).toEqual(["small", "turbo"])
      } finally {
        await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
      }
    }, 30_000)

    it("writes its own log, numbered as the main process started it, and leaves the launch's marker alone", async () => {
      const directory = await mkdtemp(join(tmpdir(), "novadeck-runner-"))
      const logs = join(directory, "logs")
      const setup: LogSetup = {
        folder: logs,
        sid: "launch-1",
        run: 3,
        verbose: false,
        places: { userData: directory, logs },
        saltFile: join(directory, "log-salt"),
      }
      try {
        const runner = start(join(directory, "workspace.sqlite"), [
          `${logArgumentPrefix}${JSON.stringify(setup)}`,
        ])
        const client = await runner.connect()
        await client.projects.list()
        await client.close()
        await runner.close()
        const lines = (await readFile(join(logs, "runner.log"), "utf8"))
          .trim()
          .split("\n")
          .map(
            (line) => JSON.parse(line) as { evt: string; sid: string; run: number; proc: string },
          )
        expect(lines.map((line) => line.evt)).toEqual(
          expect.arrayContaining([
            "runner.start",
            "runner.ready",
            "client.connected",
            "runner.end",
          ]),
        )
        expect(lines.every((line) => line.sid === "launch-1" && line.run === 3)).toBe(true)
        expect(lines.every((line) => line.proc === "runner")).toBe(true)
        // The launch's marker is the main process's: the runner never writes it.
        await expect(stat(join(logs, "session.json"))).rejects.toThrow()
      } finally {
        await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
      }
    }, 30_000)
  })
})

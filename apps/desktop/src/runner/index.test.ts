import { createDecipheriv, randomBytes } from "node:crypto"
import { on, once } from "node:events"
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { pathToFileURL } from "node:url"
import { MessageChannel, Worker } from "node:worker_threads"

import { relayName, relayPath } from "@novadeck/relay"
import { connectRunner } from "@novadeck/runner-client"
import { messagePort } from "@novadeck/wire/client"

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

// Stands in for Electron's utility process: `process.parentPort` relays worker messages.
// The runner listens once it has started, and the test hears of it, so the time it takes
// to start, long on a busy Windows machine, isn't charged to the connection's handshake.
const utility = `
const { parentPort, workerData } = require("node:worker_threads")
process.parentPort = {
  on: (_type, listener) => {
    parentPort.on("message", ({ data, ports }) => listener({ data, ports }))
    parentPort.postMessage("listening")
  },
  postMessage: (message) => parentPort.postMessage(message),
}
import(workerData.entry)
`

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
  const worker = new Worker(utility, {
    eval: true,
    argv: [`${databaseArgumentPrefix}${database}`, `${relayArgumentPrefix}${relayPath}`, ...extra],
    workerData: { entry },
  })
  // Rejects if the runner fails to start, rather than leaving the handshake to time out. It
  // says it is ready first, as the main process hears, then listens.
  const listening = (async () => {
    for await (const [message] of on(worker, "message")) if (message === "listening") return
  })()
  const connect = async () => {
    await listening
    const { port1, port2 } = new MessageChannel()
    // eslint-disable-next-line unicorn/require-post-message-target-origin -- A Node worker, not a window.
    worker.postMessage({ data: { type: "connect" }, ports: [port1] }, [port1])
    return connectRunner(messagePort(port2), { timeoutMs: 10_000 })
  }
  const persist = () =>
    // eslint-disable-next-line unicorn/require-post-message-target-origin -- A Node worker, not a window.
    worker.postMessage({ data: { type: "persist" }, ports: [] })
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
    const exited = once(worker, "exit")
    // eslint-disable-next-line unicorn/require-post-message-target-origin -- A Node worker, not a window.
    worker.postMessage({ data: { type: "close" }, ports: [] })
    await exited
  }
  return { worker, connect, persist, key, close }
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
        const exited = once(runner.worker, "exit")
        await client.host.close()
        await exited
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
        const facts = JSON.parse(await readFile(join(directory, "runner.json"), "utf8")) as unknown
        expect(facts).toEqual({
          pid: process.pid,
          port: null,
          version: "1.2.3",
          revision: expect.any(Number),
          id: expect.any(String),
        })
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

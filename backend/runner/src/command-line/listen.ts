// Where the `novadeck` command reaches the runner of this computer's app: a Unix socket in a
// folder only its owner may open, or a named pipe on Windows, whose name is random and which only
// its owner, administrators and the system may write to. `runner.json` names it (runner-lock.ts), in the person's
// own data folder, so the command needs no port and no token. The relay is the other end
// (backend/relay/src/command.rs): it sends one line, `{ "command": 1, "args": [...] }`, and gets
// `{ "out": "<line>" }` for each line to print, then `{ "exit": <code> }`.
import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { z } from "zod"

import { logs } from "../log.js"

const log = logs.for("command-line")

// A command's line: an invite code is a few hundred characters.
const maxBytes = 64 * 1024

const request = z.object({ command: z.literal(1), args: z.array(z.string()).max(64) })

/** Runs a command's `args`, writing each line to `out`; resolves the exit code. */
export type RunCommand = (args: readonly string[], out: (line: string) => void) => Promise<number>

export type CommandListener = { readonly endpoint: string; close(): Promise<void> }

/** Serves `run` to the command until closed. It holds no process open. */
export const listenForCommands = async (
  run: RunCommand,
  options: { readonly platform?: NodeJS.Platform; readonly readMs?: number } = {},
): Promise<CommandListener> => {
  const { platform = process.platform, readMs = 2_000 } = options
  const directory =
    platform === "win32" ? undefined : await mkdtemp(join(tmpdir(), "novadeck-command-"))
  const endpoint =
    directory === undefined
      ? `\\\\.\\pipe\\novadeck-command-${randomUUID()}`
      : join(directory, "command.sock")
  const sockets = new Set<Socket>()

  const serve = async (socket: Socket, line: string): Promise<void> => {
    const say = (answer: object) => {
      if (socket.writable) socket.write(`${JSON.stringify(answer)}\n`)
    }
    const out = (text: string) => say({ out: text })
    let asked: z.infer<typeof request> | undefined
    try {
      asked = request.parse(JSON.parse(line))
    } catch {
      out("This command and the Novadeck that's running don't match. Restart Novadeck.")
      say({ exit: 1 })
      socket.end()
      return
    }
    try {
      say({ exit: await run(asked.args, out) })
    } catch (error) {
      // The command's name alone: what follows it may be an invite code.
      log.error("command.failed", "A command failed.", {
        data: { command: asked.args[0] ?? null },
        err: error,
      })
      out("Something went wrong. Novadeck's logs say more.")
      say({ exit: 1 })
    }
    socket.end()
  }

  const server = createServer({ allowHalfOpen: true }, (socket) => {
    let text = ""
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
    socket.on("error", () => socket.destroy())
    socket.setEncoding("utf8")
    socket.setTimeout(readMs, () => socket.destroy())
    const read = (chunk: string) => {
      text += chunk
      if (text.length > maxBytes) return void socket.destroy()
      const end = text.indexOf("\n")
      if (end < 0) return
      socket.off("data", read)
      // Joining waits on another computer, for as long as the join itself allows.
      socket.setTimeout(0)
      socket.resume()
      void serve(socket, text.slice(0, end))
    }
    socket.on("data", read)
    // Ended without a whole line: nothing to run.
    socket.on("end", () => {
      if (!text.includes("\n")) socket.end()
    })
  })
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(endpoint, () => {
        server.off("error", reject)
        resolve()
      })
    })
  } catch (error) {
    if (directory !== undefined) await rm(directory, { recursive: true, force: true })
    throw error
  }
  server.on("error", (error) =>
    log.warn("command.socket", "The command's socket failed.", { err: error }),
  )
  server.unref()
  return {
    endpoint,
    async close() {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()))
      for (const socket of sockets) socket.destroy()
      await closed
      if (directory !== undefined) await rm(directory, { recursive: true, force: true })
    },
  }
}

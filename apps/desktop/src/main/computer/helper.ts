import { spawn, type ChildProcessByStdio } from "node:child_process"
import type { Readable, Writable } from "node:stream"

import {
  computerDiagnostics,
  type ComputerAction,
  type ComputerDiagnostics,
  type ScreenshotLongest,
} from "@novadeck/protocol"

type Child = ChildProcessByStdio<Writable, Readable, null>
type Reply = Record<string, unknown>
type Pending = { resolve: (reply: Reply) => void; reject: (error: Error) => void }
const lost = "The desktop helper stopped."
const invalid = "The desktop helper sent an unreadable answer."

// Optional measurements must never turn delivered input into a failed action.
const readDiagnostics = (reply: Reply) => computerDiagnostics.safeParse(reply).data ?? {}

export class ActionError extends Error {
  constructor(
    message: string,
    readonly diagnostics: ComputerDiagnostics,
  ) {
    super(message)
  }
}

/** One helper per desktop connection. Only the helper knows how to restore a share. */
export class Helper {
  readonly exited: Promise<void>
  private readonly child: Child
  private next = 0
  private pending: Pending | undefined
  private closed = false
  private closing: Promise<void> | undefined
  private buffer = ""

  constructor(
    path: string,
    private readonly stopped: (reason: string, revoked: boolean, reusable: boolean) => void,
    args: string[] = [],
  ) {
    const child = spawn(path, args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true })
    this.child = child
    this.exited = new Promise((resolve) => child.once("close", () => resolve()))
    const gone = () => this.failed(lost)
    child.on("error", gone)
    child.on("close", gone)
    child.stdin.on("error", gone)
    child.stdout.on("error", gone)
    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (data: string) => this.read(data))
  }

  private read(data: string) {
    this.buffer += data
    if (this.buffer.length > 14 * 1024 * 1024) return this.failed(invalid)
    let end
    while (!this.closed && (end = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, end)
      this.buffer = this.buffer.slice(end + 1)
      let reply: Reply
      try {
        reply = JSON.parse(line)
      } catch {
        return this.failed(invalid)
      }
      if (reply?.event === "stopped") {
        const reason =
          typeof reply.reason === "string" && reply.reason
            ? reply.reason.slice(0, 1024)
            : "Desktop sharing ended."
        if (reply.by === "user") return this.failed(reason, true)
        // The helper has already released the session. This event also replaces
        // the answer to any request in flight.
        this.pending?.reject(new Error(reason))
        this.pending = undefined
        this.stopped(reason, false, true)
        continue
      }
      if (!this.pending || reply?.id !== this.next || typeof reply.ok !== "boolean")
        return this.failed(invalid)
      const pending = this.pending
      this.pending = undefined
      if (reply.ok) pending.resolve(reply)
      else
        pending.reject(
          new ActionError(
            typeof reply.message === "string" && reply.message
              ? reply.message
              : "The desktop action failed.",
            readDiagnostics(reply),
          ),
        )
    }
  }

  private failed(reason: string, revoked = false) {
    if (this.closed) return
    this.close()
    this.stopped(reason, revoked, false)
  }

  private send(request: Reply): Promise<Reply> {
    if (this.closed || this.pending) return Promise.reject(new Error(lost))
    return new Promise((resolve, reject) => {
      this.pending = { resolve, reject }
      this.child.stdin.write(JSON.stringify({ ...request, id: ++this.next }) + "\n")
    })
  }

  async open() {
    await this.closing
    await this.send({ op: "open" })
  }

  release() {
    // Don't queue a close behind input, an open picker or another slow close.
    // EOF interrupts them and a later hold starts a fresh process.
    if (this.pending) return this.failed(lost)
    const timeout = setTimeout(() => this.failed(lost), 1000)
    this.closing = this.send({ op: "close" }).then(
      () => clearTimeout(timeout),
      () => {
        clearTimeout(timeout)
        this.failed(lost)
        return this.exited
      },
    )
  }

  async screenshot(longest: ScreenshotLongest = 1536): Promise<{
    png: string
    mime: "image/png" | "image/jpeg"
    screen: { width: number; height: number; still: boolean }
    diagnostics: ComputerDiagnostics
  }> {
    const reply = await this.send({ op: "screenshot", longest })
    const { png, mime = "image/png", width, height, still } = reply
    if (
      typeof png !== "string" ||
      (mime !== "image/png" && mime !== "image/jpeg") ||
      !png.startsWith(mime === "image/png" ? "iVBORw0KGgo" : "/9j/") ||
      typeof width !== "number" ||
      typeof height !== "number" ||
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width < 1 ||
      height < 1 ||
      width > longest ||
      height > longest ||
      typeof still !== "boolean"
    )
      throw new Error(invalid)
    return { png, mime, screen: { width, height, still }, diagnostics: readDiagnostics(reply) }
  }

  async input(
    input: Exclude<ComputerAction, { action: "screenshot" | "wait" }>,
    remainingMs: number,
  ) {
    const { action, ...fields } = input
    const defaults =
      action === "click"
        ? { button: "left", count: 1 }
        : action === "scroll"
          ? { down: 0, right: 0 }
          : {}
    return readDiagnostics(await this.send({ op: action, ...defaults, ...fields, remainingMs }))
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.pending?.reject(new Error(lost))
    this.pending = undefined
    const child = this.child
    // EOF sets the helper's stop flag even mid-type. It releases held input on exit.
    child.stdin.end()
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) return
    const timer = setTimeout(() => child.kill("SIGKILL"), 500)
    timer.unref()
    child.once("exit", () => clearTimeout(timer))
  }
}

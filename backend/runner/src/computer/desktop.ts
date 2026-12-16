import { randomUUID } from "node:crypto"

import {
  computerDiagnostics,
  type ComputerAction,
  type ComputerDiagnostics,
  type ComputerReply,
  type ComputerRequest,
} from "@novadeck/protocol"

import { DomainError } from "../errors.js"
import { Follower } from "../terminals/followers.js"

export type Act = Pick<
  Extract<ComputerRequest, { type: "act" }>,
  "action" | "deadline" | "screenshotLongest"
>

export type Answer = {
  diagnostics?: ComputerDiagnostics
  error?: string
  picture?: { data: string; mimeType: string }
  screen?: { width: number; height: number; still: boolean }
}

type Pending = {
  id: string
  parts: string[]
  size: number
  finish: (answer: Answer) => void
}

const unavailable = "Novadeck lost its connection to the desktop."
const late = "The action ran out of time. It may have started."

/** The sole desktop connection, and the one action awaiting its reply. */
export class Desktop {
  private stream?: Follower<ComputerRequest> | undefined
  private pending?: Pending | undefined

  constructor(
    private readonly events: {
      shortcut(lease: string, stopKey: string): void
      connected(): void
      disconnected(): void
      ready(lease: string): void
      stopped(lease: string, reason: string, revoked: boolean, keepHelper: boolean): void
    },
  ) {}

  get available() {
    return this.stream?.open === true
  }

  async *follow(owner: string, signal?: AbortSignal): AsyncGenerator<ComputerRequest> {
    if (this.stream) throw new DomainError("CONFLICT")
    const stream = new Follower<ComputerRequest>(owner)
    this.stream = stream
    const end = () => this.disconnect(owner)
    signal?.addEventListener("abort", end, { once: true })
    try {
      if (signal?.aborted) return
      this.events.connected()
      while (stream.open) {
        // eslint-disable-next-line no-await-in-loop -- Requests go to the app in order.
        const request = await stream.next()
        if (request) yield request
      }
    } finally {
      signal?.removeEventListener("abort", end)
      if (this.stream === stream) end()
    }
  }

  disconnect(owner?: string) {
    if (!this.stream || (owner !== undefined && owner !== this.stream.owner)) return
    this.stream.finish()
    this.stream = undefined
    this.pending?.finish({ error: unavailable })
    this.events.disconnected()
  }

  open(lease: string) {
    this.stream?.push({ type: "open", lease })
  }

  stop(lease: string | null, error: string, keepHelper: boolean) {
    this.stream?.push({ type: "stop", lease, keepHelper })
    this.pending?.finish({ error })
  }

  act(lease: string, request: Act): Promise<Answer> {
    const { deadline } = request
    const stream = this.stream
    if (!stream || this.pending) return Promise.resolve({ error: unavailable })
    if (deadline <= Date.now()) {
      this.events.stopped(lease, late, false, false)
      return Promise.resolve({ error: late })
    }
    return new Promise((resolve) => {
      const requestId = randomUUID()
      const timer = setTimeout(
        () => this.events.stopped(lease, late, false, false),
        deadline - Date.now(),
      )
      this.pending = {
        id: requestId,
        parts: [],
        size: 0,
        finish: (answer) => {
          clearTimeout(timer)
          this.pending = undefined
          resolve(answer)
        },
      }
      stream.push({ type: "act", requestId, lease, ...request })
    })
  }

  reply(owner: string, reply: ComputerReply) {
    if (owner !== this.stream?.owner) throw new DomainError("FORBIDDEN")
    if (reply.type === "shortcut") return this.events.shortcut(reply.lease, reply.stopKey)
    if (reply.type === "ready") return this.events.ready(reply.lease)
    if (reply.type === "stopped")
      return this.events.stopped(reply.lease, reply.reason, reply.revoked, reply.reusable === true)
    const pending = this.pending
    if (!pending || pending.id !== reply.requestId) return
    if (reply.type === "part") {
      // Even a square 1536px RGBA frame fits in 13 MiB of base64.
      pending.size += reply.data.length
      if (pending.size > 13 * 1024 * 1024 || pending.parts.length >= 100)
        pending.finish({ error: "The screenshot was too large." })
      else pending.parts.push(reply.data)
      return
    }
    const diagnostics = computerDiagnostics.parse(reply)
    if (reply.error) pending.finish({ error: reply.error, diagnostics })
    else if (!reply.screen) pending.finish({ diagnostics })
    else if (!pending.size) pending.finish({ error: "The desktop sent no picture.", diagnostics })
    else
      pending.finish({
        diagnostics,
        screen: reply.screen,
        picture: { data: pending.parts.join(""), mimeType: reply.mime ?? "image/png" },
      })
  }
}

import type { LinkTunnelAnswer, LinkTunnelPayload, PoolRoster } from "@novadeck/protocol"

import type { LinkSession } from "../links/links.js"
import type { PoolCapabilities } from "./capabilities.js"
import { poolNonce } from "./state.js"

type Report = LinkTunnelPayload<"host">
type Hosting = Report["hosting"]
type Options = {
  here: string
  paths: PoolCapabilities
  session: (id: string) => LinkSession | undefined
  send: (id: string, input: Report) => Promise<LinkTunnelAnswer>
  changed: () => void
}
type Sent = { session: LinkSession; hosting: Hosting; pending: boolean }

/** Ephemeral readiness follows the tree rooted at the reporting host. A report
 * can suggest an issuer. Only a separate live check can confirm it. */
export class PoolReports {
  private version: string | undefined
  private readonly received = new Map<string, { session: LinkSession; hosting: Hosting }>()
  private readonly sent = new Map<string, Sent>()
  private timer: NodeJS.Timeout | undefined
  private closed = false
  constructor(private readonly options: Options) {}

  private select(roster: PoolRoster) {
    if (this.version !== roster.version) {
      this.received.clear()
      this.sent.clear()
      this.version = roster.version
    }
  }

  receive(roster: PoolRoster, from: string, input: Report): LinkTunnelAnswer {
    const member = roster.members.find((m) => m.runnerId === input.runnerId)
    const session = this.options.session(from)
    if (
      this.closed ||
      !session ||
      input.version !== roster.version ||
      input.slot !== roster.head?.slot ||
      member?.member !== input.member ||
      member.hostKey !== input.hostKey ||
      this.options.paths.branch(roster, input.runnerId).parent !== from
    )
      return { result: "stale" }
    this.select(roster)
    if (this.get(roster, input.runnerId) !== input.hosting) {
      this.received.set(input.runnerId, { session, hosting: input.hosting })
      this.options.changed()
    }
    return { result: "kept" }
  }

  get(roster: PoolRoster, id: string): Hosting | undefined {
    if (this.closed || this.version !== roster.version) return undefined
    const saved = this.received.get(id)
    if (!saved) return undefined
    const from = this.options.paths.branch(roster, id).parent
    if (from && this.options.session(from) === saved.session) return saved.hosting
    this.received.delete(id)
    return undefined
  }

  sync(roster: PoolRoster, own: Hosting): void {
    if (this.closed || !roster.head) return
    this.select(roster)
    for (const { runnerId, member, hostKey } of roster.members) {
      if (!hostKey) continue
      const hosting =
        runnerId === this.options.here ? own : (this.get(roster, runnerId) ?? "pending")
      for (const to of this.options.paths.branch(roster, runnerId).children) {
        const session = this.options.session(to)
        const key = runnerId + to
        const held = this.sent.get(key)
        if (!session) {
          this.sent.delete(key)
          continue
        }
        if (held?.session === session && (held.pending || held.hosting === hosting)) continue
        const sent = { session, hosting, pending: true }
        this.sent.set(key, sent)
        const input: Report = {
          kind: "host",
          tx: poolNonce(),
          slot: roster.head.slot,
          version: roster.version,
          runnerId,
          member,
          hostKey,
          hosting,
        }
        void this.options.send(to, input).then((answer) => {
          if (this.closed || this.sent.get(key) !== sent) return
          if (answer.result === "kept") {
            sent.pending = false
            this.options.changed()
          } else {
            this.sent.delete(key)
            this.timer ??= setTimeout(() => {
              this.timer = undefined
              if (!this.closed) this.options.changed()
            }, 15_000).unref()
          }
        })
      }
    }
  }

  close(): void {
    this.closed = true
    clearTimeout(this.timer)
    this.received.clear()
    this.sent.clear()
  }
}

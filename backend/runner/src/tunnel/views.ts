import type { PoolView } from "@novadeck/protocol"
import type { Session } from "@novadeck/wire/server"
import { ORPCError } from "@orpc/server"

import { DomainError } from "../errors.js"

type Watcher = { session: Session; wake: () => void; ended: boolean }

/** Wake only. Read a full replacement under the subscription, on demand, so a
 * slow phone never builds up a queue of rosters or stale approval prompts. */
export class PoolViews {
  private readonly watchers = new Set<Watcher>()
  private readonly replacements = new WeakMap<Session, number>()
  private closed = false

  constructor(
    private readonly eligible: (session: Session) => boolean,
    private readonly snapshot: (owner: boolean, revision: number) => PoolView,
  ) {}

  private authorize(session: Session) {
    if (this.closed || !session.principal || !this.eligible(session))
      throw new DomainError(
        "FORBIDDEN",
        "Only this computer or a directly signed-in device can read the pool.",
      )
    return session.principal
  }

  read(session: Session): PoolView {
    return this.snapshot("owner" in this.authorize(session), session.callerRevision ?? 0)
  }

  watch(session: Session, signal?: AbortSignal): AsyncGenerator<PoolView> {
    // Capture authority at the call, before even the first asynchronous read.
    return this.follow(
      session,
      this.authorize(session),
      this.replacements.get(session) ?? 0,
      signal,
    )
  }

  private async *follow(
    session: Session,
    principal: NonNullable<Session["principal"]>,
    replacement: number,
    signal?: AbortSignal,
  ): AsyncGenerator<PoolView> {
    let wake: (() => void) | undefined
    let dirty = true
    let previous: string | undefined
    let finished: string | undefined
    const watcher = {
      session,
      ended: false,
      wake: () => {
        dirty = true
        wake?.()
      },
    }
    this.watchers.add(watcher)
    signal?.addEventListener("abort", watcher.wake)
    try {
      while (true) {
        if (this.closed || watcher.ended || signal?.aborted || session.closed) return
        if (
          session.principal !== principal ||
          (this.replacements.get(session) ?? 0) !== replacement ||
          !this.eligible(session)
        )
          throw new ORPCError("UNAUTHORIZED", {
            message: "This session can no longer read the pool.",
          })
        if (!dirty) {
          // eslint-disable-next-line no-await-in-loop -- Wait for the next committed change.
          await new Promise<void>((resolve) => {
            wake = resolve
          })
          wake = undefined
          continue
        }
        dirty = false
        const view = this.snapshot("owner" in principal, session.callerRevision ?? 0)
        const text = JSON.stringify(view)
        if (previous === text) continue
        // A terminal decision belongs to this watch only if it finished after
        // subscription. Refresh again after yielding it, even without a new wake.
        if (
          previous !== undefined &&
          view.lastChange &&
          view.lastChange.tx !== finished &&
          (view.change === null || view.change.tx === view.lastChange.tx)
        ) {
          finished = view.lastChange.tx
          dirty = true
          yield { ...view, change: view.lastChange }
          continue
        }
        finished = view.lastChange?.tx
        previous = text
        yield view
      }
    } finally {
      this.watchers.delete(watcher)
      signal?.removeEventListener("abort", watcher.wake)
    }
  }

  changed(): void {
    for (const watcher of this.watchers) watcher.wake()
  }

  /** A replacement handshake may prove a different principal on the same socket. */
  end(session: Session, reason: "replaced" | "closed" = "replaced"): void {
    if (reason === "replaced")
      this.replacements.set(session, (this.replacements.get(session) ?? 0) + 1)
    for (const watcher of this.watchers)
      if (watcher.session === session) {
        watcher.ended = reason === "closed"
        watcher.wake()
      }
  }

  close(): void {
    this.closed = true
    this.changed()
  }
}

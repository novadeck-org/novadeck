import type { PoolView } from "@novadeck/protocol"
import type { Session } from "@novadeck/wire/server"

import { DomainError } from "../errors.js"

type Watcher = { session: Session; wake: () => void; ended: boolean }

/** Wake only. Read a full replacement under the subscription, on demand, so a
 * slow phone never builds up a queue of rosters or stale approval prompts. */
export class PoolViews {
  private readonly watchers = new Set<Watcher>()
  private closed = false

  constructor(
    private readonly eligible: (session: Session) => boolean,
    private readonly snapshot: (owner: boolean) => PoolView,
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
    return this.snapshot("owner" in this.authorize(session))
  }

  watch(session: Session, signal?: AbortSignal): AsyncGenerator<PoolView> {
    // Capture authority at the call, before even the first asynchronous read.
    return this.follow(session, this.authorize(session), signal)
  }

  private async *follow(
    session: Session,
    principal: NonNullable<Session["principal"]>,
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
    const active = () =>
      !this.closed &&
      !watcher.ended &&
      !signal?.aborted &&
      session.principal === principal &&
      this.eligible(session)
    this.watchers.add(watcher)
    signal?.addEventListener("abort", watcher.wake)
    try {
      while (active()) {
        if (!dirty) {
          // eslint-disable-next-line no-await-in-loop -- Wait for the next committed change.
          await new Promise<void>((resolve) => {
            wake = resolve
          })
          wake = undefined
          continue
        }
        dirty = false
        const view = this.snapshot("owner" in principal)
        const text = JSON.stringify(view)
        if (previous === text) continue
        // A terminal decision belongs to this watch only if it finished after
        // subscription. Refresh again after yielding it, even without a new wake.
        if (previous !== undefined && view.lastChange && view.lastChange.tx !== finished) {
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
  end(session: Session): void {
    for (const watcher of this.watchers)
      if (watcher.session === session) {
        watcher.ended = true
        watcher.wake()
      }
  }

  close(): void {
    this.closed = true
    this.changed()
  }
}

import type { OwedWake, OwedWakes } from "@novadeck/core/port"
import { createStore } from "@novadeck/core/store"
import type { Runner } from "@novadeck/runner-client"

import { consume, reportCaught } from "../streams"

type WakesRunner = {
  readonly supports?: Runner["supports"]
  readonly terminals: Partial<Pick<Runner["terminals"], "wakes" | "answerWakes">>
}

// The agents the runner's last stop cut short, which the person is asked whether to wake. A
// runner from before it asked wakes them by itself, and has none here.
export const createRunnerWakes = (
  runner: WakesRunner,
  host: {
    readonly track: <T>(work: Promise<T>) => Promise<T>
    // Some are no longer asked about.
    readonly settled: () => void
  },
): {
  readonly wakes: OwedWakes
  readonly asked: (terminalId: string) => boolean
  // Follows the runner's list until the returned stop.
  readonly follow: () => () => void
} => {
  const pending = createStore<readonly OwedWake[]>([])
  const show = (next: readonly OwedWake[]): void => {
    const fewer = pending
      .getSnapshot()
      .some(({ terminalId }) => !next.some((each) => each.terminalId === terminalId))
    pending.update(() => next)
    if (fewer) host.settled()
  }
  return {
    asked: (terminalId) => pending.getSnapshot().some((each) => each.terminalId === terminalId),
    wakes: {
      pending,
      answer: (terminalIds, wake) => {
        const before = pending.getSnapshot()
        const named = new Set(terminalIds)
        if (!before.some((each) => named.has(each.terminalId))) return
        const answered = runner.terminals.answerWakes?.({ terminalIds: [...named], wake })
        show(before.filter((each) => !named.has(each.terminalId)))
        if (answered) void host.track(answered).catch(reportCaught)
      },
    },
    follow: () => {
      if (runner.supports?.("terminals.wakes") === false || !runner.terminals.wakes) return () => {}
      const lists = runner.terminals.wakes()
      let live = true
      void consume(lists, (list) => {
        if (live) show(list.map(({ terminalId, why }) => ({ terminalId, why })))
      })
      return () => {
        live = false
        void lists.return?.()
        pending.update(() => [])
      }
    },
  }
}

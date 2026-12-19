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
    // Sends a call until the runner answers it, and fails once it is refused for good.
    readonly send: (call: () => Promise<void>) => Promise<unknown>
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
  // The runner's list, and those the person answered whose answer is still on its way.
  let listed: readonly OwedWake[] = []
  const answering = new Set<string>()
  const show = (): void => {
    const before = pending.getSnapshot()
    const next = listed.filter((each) => !answering.has(each.terminalId))
    pending.update(() => next)
    if (before.some((each) => !next.some((one) => one.terminalId === each.terminalId)))
      host.settled()
  }
  return {
    asked: (terminalId) => pending.getSnapshot().some((each) => each.terminalId === terminalId),
    wakes: {
      pending,
      answer: (terminalIds, wake) => {
        const { answerWakes } = runner.terminals
        const named = pending
          .getSnapshot()
          .map(({ terminalId }) => terminalId)
          .filter((id) => terminalIds.includes(id))
        if (!answerWakes || named.length === 0) return
        for (const id of named) answering.add(id)
        show()
        const over = (): void => named.forEach((id) => answering.delete(id))
        void host
          .send(() => answerWakes({ terminalIds: named, wake }))
          .then(() => {
            listed = listed.filter((each) => !named.includes(each.terminalId))
            over()
          })
          .catch((error: unknown) => {
            // Refused, and still waiting on the person: it is theirs to answer again.
            over()
            show()
            reportCaught(error)
          })
      },
    },
    follow: () => {
      if (runner.supports?.("terminals.wakes") === false || !runner.terminals.wakes) return () => {}
      const lists = runner.terminals.wakes()
      let live = true
      void consume(lists, (list) => {
        if (!live) return
        listed = list.map(({ terminalId, why }) => ({ terminalId, why }))
        show()
      })
      return () => {
        live = false
        void lists.return?.()
        listed = []
        pending.update(() => [])
      }
    },
  }
}

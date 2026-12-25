import type { AccountReading } from "@novadeck/core/agents/account-usage"
import { createStore, type Store } from "@novadeck/core/store"
import { newer, type AccountLimits } from "@novadeck/protocol"
import type { Runner } from "@novadeck/runner-client"

import { consume } from "./streams"

// Each agent's account limits as the runner reads them from the agent's own program
// (`agents.limits`), where it can.

export type RunnerAccounts = {
  readonly readings: Store<readonly AccountReading[]>
  // Follows the runner's list until `stop`; the runner asks the agents only meanwhile.
  readonly follow: () => void
  readonly stop: () => void
}

// An agent this UI doesn't know (`newer`) has no pill here.
const known = (list: readonly AccountLimits[]): readonly AccountReading[] =>
  list.flatMap(({ agent, limits, at }) =>
    agent === newer
      ? []
      : [
          {
            program: agent,
            limits: limits.map(({ scope, ...rest }) =>
              scope === undefined ? rest : { ...rest, scope },
            ),
            at,
          },
        ],
  )

export const createRunnerAccounts = (
  runner: Pick<Runner, "agents" | "supports">,
): RunnerAccounts => {
  const readings = createStore<readonly AccountReading[]>([])
  let stream: AsyncIterableIterator<AccountLimits[]> | undefined
  return {
    readings,
    follow: () => {
      if (stream || typeof runner.supports !== "function" || !runner.supports("agents.limits"))
        return
      const changes = runner.agents.limits()
      stream = changes
      void consume(changes, (list) => {
        if (stream === changes) readings.update(() => known(list))
      })
    },
    stop: () => {
      const ended = stream
      stream = undefined
      void ended?.return?.()?.catch(() => {})
    },
  }
}

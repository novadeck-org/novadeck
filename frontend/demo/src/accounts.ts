import { staleAfter, type AccountReading } from "@novadeck/core/agents/account-usage"
import type { Backend } from "@novadeck/core/port"
import { createStore } from "@novadeck/core/store"

// The accounts' limits as a runner reads them from each agent's program, with no terminal
// needed: none as the demo opens, unless the debug panel says otherwise.

/**
 * What the runner read of the accounts: just now; long enough ago to be stale; almost that
 * long ago, so it turns stale in a few seconds; nothing used; or nothing at all.
 */
export type AccountsScenario = "fresh" | "older" | "turning" | "unused" | "none"

export type DemoAccounts = NonNullable<Backend["accountLimits"]> & {
  readonly scenario: (scenario: AccountsScenario) => void
}

export const isDemoAccounts = (accounts: Backend["accountLimits"]): accounts is DemoAccounts =>
  accounts !== undefined && "scenario" in accounts

const minute = 60_000
// How long before it turns stale a `turning` reading is.
export const turnsIn = 5_000

const ages: Readonly<Record<Exclude<AccountsScenario, "none">, number>> = {
  fresh: 0,
  older: 40 * minute,
  turning: staleAfter - turnsIn,
  unused: 0,
}

const readings = (scenario: AccountsScenario, now: number): readonly AccountReading[] => {
  if (scenario === "none") return []
  const at = now - ages[scenario]
  const window = (minutes: number, used: number, left: number, scope?: string) => ({
    minutes,
    used: scenario === "unused" ? 0 : used,
    resetsAt: now + left * minute,
    ...(scope !== undefined && { scope }),
  })
  return [
    { program: "claude", at, limits: [window(300, 0.31, 180), window(10_080, 0.22, 4_300)] },
    { program: "codex", at, limits: [window(300, 0.57, 95), window(10_080, 0.64, 2_900)] },
    { program: "agy", at, limits: [window(10_080, 0.09, 8_000, "Gemini")] },
  ]
}

export const createDemoAccounts = (): DemoAccounts => {
  const held = createStore<readonly AccountReading[]>([])
  return {
    getSnapshot: held.getSnapshot,
    subscribe: held.subscribe,
    scenario: (scenario) => held.update(() => readings(scenario, Date.now())),
  }
}

import { runningSeats } from "@novadeck/core/agents/account-usage"
import type { Backend } from "@novadeck/core/port"
import { isDemoAccounts, type AccountsScenario } from "@novadeck/demo/accounts"

import type { DemoAction, DemoActionGroup } from "./types"

const quota: Readonly<Record<string, string>> = {
  claude: "Claude Code",
  codex: "Codex",
  agy: "Antigravity",
}

// The panel's group for the accounts' limits the runner reads with no terminal needed: a pill
// for each agent with no terminal running, current or stale. Nothing for a backend whose
// readings aren't the demo's.
export const accountGroups = (
  backend: Pick<Backend, "accountLimits">,
): readonly DemoActionGroup[] => {
  const accounts = isDemoAccounts(backend.accountLimits) ? backend.accountLimits : undefined
  if (!accounts) return []
  const read = (label: string, hint: string, scenario: AccountsScenario): DemoAction => ({
    label,
    hint,
    run: ({ workspace, note }) => {
      accounts.scenario(scenario)
      const held = workspace()
      const running = new Set(held && runningSeats(held).map((seat) => seat.program))
      if (scenario !== "none" && Object.keys(quota).every((program) => running.has(program)))
        note(
          "Each of these agents has a terminal running, so its pill stays current. Close or sleep one.",
        )
    },
  })
  return [
    {
      section: "Agents",
      title: "Account limits",
      actions: [
        read("Read just now", "Footer: a pill for each agent with no terminal running", "fresh"),
        read(
          "Read 40 min ago",
          "Those pills dimmed; each popover says how old its reading is",
          "older",
        ),
        read("Turns stale", "Those pills dim by themselves after 5 s", "turning"),
        read("Nothing used", "No pill for an agent with no terminal running", "unused"),
        read("Forget readings", "Only the running agents' pills are left", "none"),
      ],
    },
  ]
}

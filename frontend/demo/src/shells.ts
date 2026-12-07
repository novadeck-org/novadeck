import type { Backend } from "@novadeck/core/port"
import type { TerminalShell, TerminalShells } from "@novadeck/core/shells"
import { createStore } from "@novadeck/core/store"

// The shell for new terminals as the demo offers it: a runner on Linux or macOS, whose system
// shell is zsh, with bash, zsh, fish and PowerShell 7 installed, unless the debug panel moves it.

/** Where the demo's shells stand: the system's and those installed, on each kind of computer. */
export type ShellsScenario = "posix" | "windows" | "system-only"

const scenarios: Readonly<Record<ShellsScenario, TerminalShells>> = {
  posix: { system: "zsh", offered: ["bash", "zsh", "fish", "pwsh"] },
  windows: { system: "cmd", offered: ["cmd", "powershell", "pwsh"] },
  "system-only": { system: "bash", offered: ["bash"] },
}

export type DemoShells = NonNullable<Backend["terminalShell"]> & {
  // The shells installed move to a scenario's, the pick kept, so one gone shows as missing.
  readonly scenario: (scenario: ShellsScenario) => void
  // The pick changes as it would in Preferences.
  readonly pick: (shell: TerminalShell) => void
}

export const isDemoShells = (shells: Backend["terminalShell"]): shells is DemoShells =>
  shells !== undefined && "scenario" in shells

export const createDemoShells = (): DemoShells => {
  const shell = createStore<TerminalShell>("system")
  const shells = createStore(scenarios.posix)
  const set = (next: TerminalShell) => shell.update(() => next)
  return {
    shell,
    shells,
    set,
    pick: set,
    scenario: (scenario) => shells.update(() => scenarios[scenario]),
  }
}

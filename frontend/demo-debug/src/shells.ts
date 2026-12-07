import type { Backend } from "@novadeck/core/port"
import { isDemoShells } from "@novadeck/demo/shells"

import type { DemoActionGroup } from "./types"

const where = "Preferences > Terminal > Shell"

// The panel's group for the shell new terminals start in: each list of shells a runner may
// offer, and a picked shell that is no longer installed. Nothing for a backend whose shells
// aren't the demo's.
export const shellsGroups = (
  backend: Pick<Backend, "terminalShell">,
): readonly DemoActionGroup[] => {
  const shells = isDemoShells(backend.terminalShell) ? backend.terminalShell : undefined
  if (!shells) return []
  return [
    {
      section: "App",
      title: "Shell for new terminals",
      actions: [
        {
          label: "Linux and macOS shells",
          hint: `${where}: System shell (zsh), bash, zsh, fish and PowerShell 7, as the demo starts`,
          run: () => shells.scenario("posix"),
        },
        {
          label: "Windows shells",
          hint: `${where}: System shell (Command Prompt), Command Prompt, Windows PowerShell and PowerShell 7`,
          run: () => shells.scenario("windows"),
        },
        {
          label: "Only the system shell",
          hint: `${where}: System shell (bash) and bash, as on a computer with nothing else installed`,
          run: () => shells.scenario("system-only"),
        },
        {
          label: "Picked shell not installed",
          hint: `${where}: fish (not installed) is picked, and the row says new terminals start the system shell until you install it or pick another`,
          run: () => {
            shells.scenario("system-only")
            shells.pick("fish")
          },
        },
      ],
    },
  ]
}

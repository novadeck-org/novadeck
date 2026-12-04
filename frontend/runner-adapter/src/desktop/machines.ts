import { desktopApp } from "@novadeck/protocol/bridge"
import { desktopMachine } from "@novadeck/runner-client"

import type { MachinesOptions } from "../index"

// How the desktop app's page follows other machines: each over a port the app's main process
// relays to it with the credential main keeps (architecture/multi-runner-frontend.md, 1 and 4).
// Undefined from an app that can't, as one from before it: that page follows none.
export const desktopMachines = (follow: () => Promise<boolean>): MachinesOptions | undefined => {
  const app = desktopApp()
  if (!app?.requestMachine) return undefined
  const { watchMachineAccess, signInMachine } = app
  return {
    transport: desktopMachine,
    follow,
    ...(watchMachineAccess && { access: (listener) => watchMachineAccess(listener) }),
    ...(signInMachine && { signIn: (machine) => signInMachine(machine) }),
  }
}

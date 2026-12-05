import type { MachineCredential } from "@novadeck/protocol"
import type { MachineAccess } from "@novadeck/protocol/bridge"

// How the page reaches the other machines it follows (architecture/multi-runner-frontend.md,
// "Step 3b"): it keeps no key for them. Each time it dials one, it asks its own runner for a
// ticket there (`machines.credential`), good for that one handshake within about two minutes,
// and holds it only until then. A machine that signed this browser out stays signed out here
// until the person signs in again; other refusals just ask for a new ticket on the next try.

// What asking the own runner for a ticket answers: the ticket, or null with why.
export type Ticket = Pick<MachineCredential, "credential" | "refused">

// Asks the own runner for a ticket on `machine`; `asked` says the person asked to sign in again,
// which a machine that signed this browser out needs. Rejects where the own runner couldn't:
// NOT_FOUND for a machine it doesn't link.
export type AskTicket = (machine: string, asked: boolean) => Promise<Ticket>

export type MachineKeeper = {
  // A ticket to dial `machine` with now, asked for afresh. Undefined where none can be had:
  // signed out there (never asked again unprompted), not linked, or the own runner unreachable.
  readonly ticket: (machine: string) => Promise<string | undefined>
  // A handshake there was refused: `revoked` means the machine signed this browser out, which
  // stays until the person signs in again. Any other refusal (a spent or late ticket) needs
  // nothing: the next try asks for a new one.
  readonly refused: (machine: string, reason: string | undefined) => void
  // Asks as the person asked; resolves whether it got a ticket, held for the next dial there.
  readonly signIn: (machine: string) => Promise<boolean>
  // Forgets every machine's sign-out and any ticket held: the page signed in anew, as another
  // device, which no machine has signed out.
  readonly forget: () => void
  // Each machine's `MachineAccess` that has one, and each change of it.
  readonly access: () => Readonly<Record<string, MachineAccess>>
  readonly watch: (
    listener: (access: Readonly<Record<string, MachineAccess>>) => void,
  ) => () => void
  readonly close: () => void
}

const notLinked = (error: unknown): boolean =>
  (error as { code?: unknown } | null)?.code === "NOT_FOUND"

export const machineKeeper = (options: { readonly ask: AskTicket }): MachineKeeper => {
  const { ask } = options
  const access = new Map<string, MachineAccess>()
  const listeners = new Set<(access: Readonly<Record<string, MachineAccess>>) => void>()
  const snapshot = (): Readonly<Record<string, MachineAccess>> => Object.fromEntries(access)
  const setAccess = (machine: string, next: MachineAccess | undefined): void => {
    if (access.get(machine) === next) return
    if (next === undefined) access.delete(machine)
    else access.set(machine, next)
    for (const listener of listeners) listener(snapshot())
  }
  // A ticket the person's sign-in got, until the dial it was asked for takes it, or it is too old
  // to be worth trying (a ticket is good for two minutes).
  const held = new Map<string, { readonly ticket: string; readonly at: number }>()
  const heldMs = 60_000
  const run = async (
    machine: string,
    asked: boolean,
    hold = false,
  ): Promise<string | undefined> => {
    try {
      const { credential, refused = "signed-out" } = await ask(machine, asked)
      if (credential === null) {
        setAccess(machine, refused)
        return undefined
      }
      // Held before the access changes: the dial that change starts takes this ticket.
      if (hold) held.set(machine, { ticket: credential, at: Date.now() })
      setAccess(machine, undefined)
      return credential
    } catch (error) {
      setAccess(machine, notLinked(error) ? undefined : "unreachable")
      return undefined
    }
  }
  return {
    ticket: async (machine) => {
      const kept = held.get(machine)
      held.delete(machine)
      if (kept !== undefined && Date.now() - kept.at < heldMs) return kept.ticket
      return access.get(machine) === "signed-out" ? undefined : run(machine, false)
    },
    refused: (machine, reason) => {
      if (reason === "revoked") setAccess(machine, "signed-out")
    },
    signIn: async (machine) => (await run(machine, true, true)) !== undefined,
    forget: () => {
      held.clear()
      for (const machine of access.keys()) setAccess(machine, undefined)
    },
    access: snapshot,
    watch: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    close: () => {
      held.clear()
      listeners.clear()
    },
  }
}

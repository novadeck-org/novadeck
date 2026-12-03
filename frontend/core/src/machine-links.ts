import type { Store } from "./store"

// The runners this backend's runner is linked to, as the person manages them in Preferences >
// Machines (Experimental): an invite for another runner to join with, a field to join one with,
// and each linked runner with how its link stands. Apart from machines.ts, the other machines a
// terminal can run on, which links don't give yet.

// How a link stands, as the runner sees it: connected both ways, one way only, before its first
// connection, out of reach, refused by the other side (linking again mends it), or too far
// apart in versions.
export type MachineLinkState =
  | "connecting"
  | "connected"
  | "partly-linked"
  | "unreachable"
  | "refused"
  | "incompatible"

// A linked runner: its id, the name it gives itself, the word it goes by here, where this runner
// dials it (null where it dials here), how the link stands, since when it is linked (ms), and how
// many of this runner's agents' messages wait for it to accept them (a runner from revision 36).
export type MachineLink = {
  readonly id: string
  readonly name: string
  readonly word: string
  readonly url: string | null
  readonly state: MachineLinkState
  readonly since: number
  readonly waiting?: number
}

// What a link's waiting messages say to the person; nothing where none wait.
export const machineLinkWaitingText = (waiting: number | undefined): string | null =>
  !waiting ? null : waiting === 1 ? "1 message waiting" : `${waiting} messages waiting`

// An invite another runner joins with, as one line to copy there; good once, until `expiresAt`.
export type MachineInvite = {
  readonly code: string
  readonly runnerName: string
  readonly expiresAt: number
}

export type MachineLinks = {
  // The linked runners, oldest link first, as they change.
  readonly list: Store<readonly MachineLink[]>
  // An invite for another runner; rejects with what to tell the person, as where this runner
  // has no address others reach it at.
  readonly invite: () => Promise<MachineInvite>
  // Links this runner to the one whose invite `code` is; rejects with what to tell the person.
  readonly join: (code: string) => Promise<MachineLink>
  readonly remove: (id: string) => Promise<void>
  readonly rename: (id: string, word: string) => Promise<MachineLink>
}

// What a link's state says to the person.
export const machineLinkStateText: Readonly<Record<MachineLinkState, string>> = {
  connecting: "Connecting",
  connected: "Connected",
  "partly-linked": "Connected one way",
  unreachable: "Can't be reached",
  refused: "Refused: link it again",
  incompatible: "Needs an update",
}

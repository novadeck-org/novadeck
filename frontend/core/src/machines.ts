import type { Store } from "./store"

// Machines: the computers whose runners this frontend follows, so a project's terminals can run
// on any of them while the person works from here (architecture/multi-runner-frontend.md, 5).
// Each is keyed by its runner's id. The desktop app follows them behind the Experimental `machines`
// switch; the demo lists them from its debug panel. Until a backend lists more than this one,
// nothing of this shows.

// How a machine stands for this frontend: dialled and answering; before its first answer; out of
// reach; linked to only some of the machines here; refusing this frontend; too far apart in
// versions (`update` says which side is behind); signed out here, where the person signed this
// device out on that machine; or never dialled from here, as a desktop seen from a phone.
export type MachineState =
  | "connected"
  | "connecting"
  | "unreachable"
  | "partly-linked"
  | "refused"
  | "incompatible"
  | "signed-out"
  | "not-from-here"

export type Machine = {
  // Its runner's id: the key everywhere, as a terminal's `machine`.
  readonly id: string
  // The word other runners hold for it, which their agents print ("on vps"): its label.
  readonly word: string
  // The name its runner gives itself, for the tooltip.
  readonly name: string
  readonly state: MachineState
  // With `incompatible`: which side needs an update, this app or Novadeck there.
  readonly update?: "app" | "there"
  // How many messages wait for it to accept them.
  readonly waiting?: number
}

export type Machines = {
  // The own runner's id: the machine this frontend starts from.
  readonly here: string
  // Every machine followed, this one among them, in the order the backend lists them; empty
  // while there are none but this one.
  readonly list: Store<readonly Machine[]>
  // Turns following the other machines on or off, as the Experimental `machines` switch is: off,
  // the backend reaches none and lists none. Absent where the backend follows none.
  readonly follow?: (on: boolean) => void
  // Signs this app in again on a machine that signed it out (`signed-out`), as the person asked;
  // resolves whether it could. Absent where the backend can't.
  readonly signIn?: (id: string) => Promise<boolean>
}

// Whether a machine's terminals take input and new ones can open there.
export const reachable = (machine: Machine): boolean => machine.state === "connected"

// The machines other than this one, where a backend lists any.
export const otherMachines = (machines: readonly Machine[], here: string): readonly Machine[] =>
  machines.filter((machine) => machine.id !== here)

// Where a new terminal opens unless the person picks a machine: beside the selected one, on its
// machine, while that machine is connected; else the project's own machine, `home` (undefined
// for this one).
export const defaultMachine = (
  list: readonly Machine[],
  selected: string | undefined,
  home?: string,
): string | undefined =>
  list.some((machine) => machine.id === selected && reachable(machine)) ? selected : home

// The machine a terminal runs on, by its runner's id, as the backend lists it; undefined for one
// that runs here. One the backend no longer lists reads as unreachable: its terminal still says
// it runs elsewhere.
export const machineOf = (
  list: readonly Machine[],
  id: string | undefined,
  here?: string,
): Machine | undefined =>
  id === undefined || id === here
    ? undefined
    : (list.find((machine) => machine.id === id) ?? {
        id,
        word: "another machine",
        name: "another machine",
        state: "unreachable",
      })

// What the "+ Terminal" menu says beside a machine no new terminal can open on.
export const machineStateNote: Readonly<Record<Exclude<MachineState, "connected">, string>> = {
  connecting: "connecting",
  unreachable: "can't reach",
  "partly-linked": "partly linked",
  refused: "refused",
  incompatible: "needs an update",
  "signed-out": "signed out",
  "not-from-here": "open it there",
}

// What a terminal's header says of the machine it runs on, in full.
export const machineStateText = (machine: Machine): string => {
  const on = `Runs on ${machine.word}`
  switch (machine.state) {
    case "connected":
      return on
    case "connecting":
      return `${on}. Novadeck is connecting to it.`
    case "partly-linked":
      return `${on}, which isn't linked to every machine here yet.`
    case "refused":
      return `${on}, which refused this computer. Link it again to reach it.`
    case "incompatible":
      return machine.update === "app"
        ? `${on}, which is newer than this app. Update this app to reach it.`
        : `${on}, which needs an update. Update Novadeck on ${machine.word}.`
    case "signed-out":
      return `${on}, where this computer was signed out. Sign in to it again to reach it.`
    case "not-from-here":
      return `${on}, which can't be reached from here. Open it there.`
    case "unreachable":
      return `${on}, which can't be reached. It keeps running there, and Novadeck reconnects on its own.`
  }
}

// A project on a machine that can't be reached, as this runner's kept roster of that machine
// lists it: not a WorkspaceProject, so it is never committed, never created here, and has no
// sessions or terminals. The real project replaces it once its machine lists it.
export type AwayProject = {
  readonly id: string
  readonly name: string
  // The runner id of the machine it is on.
  readonly machine: string
}

// What the project switcher says beside a project on a machine that can't be reached, as
// "on vps · can't be reached"; a machine this frontend never dials says to open it there.
export const awayNote = (machine: Machine | undefined): string => {
  const word = machine?.word ?? "another machine"
  switch (machine?.state) {
    case "not-from-here":
      return `on ${word} · open it there`
    case "incompatible":
      return `on ${word} · needs an update`
    case "signed-out":
      return `on ${word} · signed out here`
    case "connecting":
      return `on ${word} · connecting`
    default:
      return `on ${word} · can't be reached`
  }
}

// Whether `url` is served on its machine's own loopback (localhost, 127.x, ::1, 0.0.0.0), which
// only that machine opens: a page another machine's agent shows there can't load here.
export const isLoopback = (url: string): boolean => {
  let host: string
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    return false
  }
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    /^127(?:\.\d{1,3}){3}$/.test(host) ||
    host === "[::1]" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host === "[::]"
  )
}

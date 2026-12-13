import type { Browsers } from "./page"
import type { Backend } from "./port"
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
  // Linking the machines followed to each other, from Preferences > Machines. Absent where the
  // backend follows none.
  readonly linking?: MachineLinking
  // Putting things on a machine: a new project, and its harness installs. Absent where the
  // backend follows none.
  readonly placing?: MachinePlacing
  // The browsers signed in through the machines, their doors and sign-in links
  // (architecture/multi-runner-3b-ui.md). Absent where the backend follows none.
  readonly browsers?: Browsers
}

// What linking a machine to the others came to: its word, the words of those it was linked to,
// and each it couldn't be linked to, with why; `unreached` where this frontend doesn't reach it
// yet, so none was tried.
export type LinkingResult = {
  readonly word: string
  readonly linked: readonly string[]
  readonly failed: readonly { readonly word: string; readonly why: string }[]
  readonly unreached?: true
}

// Linking every machine followed to every other (architecture/multi-runner-frontend.md,
// "Linking from the frontend"): one hop from this frontend reaches them all only while each two
// are linked directly. A pair links by an invite on one and a join on the other.
export type MachineLinking = {
  // For each machine followed, by id, the others followed it isn't linked to: a pair to finish.
  readonly unlinked: Store<Readonly<Record<string, readonly string[]>>>
  // Adds the machine whose invite `code` is: this frontend's own runner joins it, then, once
  // this frontend reaches it, it is linked to every other machine followed. Rejects where the
  // own runner couldn't join, with what to tell the person. onLinked receives the redeemed
  // runner's id before waiting for the other links, so the page can review phone sign-outs.
  readonly add: (code: string, onLinked?: (id: string) => void) => Promise<LinkingResult>
  // Links the machine to each machine followed it isn't linked to.
  readonly finish: (id: string) => Promise<LinkingResult>
  // Renames it on every runner followed that holds a word for it; rejects where one couldn't,
  // with what to tell the person.
  readonly rename: (id: string, word: string) => Promise<void>
}

// Putting things on a machine (architecture/multi-runner-frontend.md, 5, "Putting things on a
// machine"): before a project can live on several, it lives on the one the person picked.
export type MachinePlacing = {
  // The machine a project lives on, by its runner's id; undefined for this one's, or for one no
  // machine reported.
  readonly projectOf: (projectId: string) => string | undefined
  // Makes the project, which the page is about to add, on the machine, in its folder there, and
  // makes it the machine's. Rejects, with what to tell the person, where this frontend doesn't
  // reach the machine now or it has no such folder: then nothing is made, and the page adds
  // nothing.
  readonly place: (
    project: { readonly id: string; readonly name: string; readonly directory: string },
    machine: string,
  ) => Promise<void>
  // The machine's harnesses as `Backend["agents"]` is this one's: what is installed and
  // connected there, and connecting them. Undefined where this frontend doesn't reach it now.
  readonly agents: (machine: string) => Backend["agents"]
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

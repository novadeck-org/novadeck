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
  readonly pool?: MachinePoolState
  readonly blocking?: PoolRunnerRef
}

export type PoolRunnerRef = { readonly id: string; readonly name: string }
export type MachinePoolState =
  | "pending"
  | "ready"
  | "outdated"
  | "insecure-link"
  | "merge-required"
  | "update-relay"
  | "slot-full"
  | "link-again"
  | "sharing-settings"
  | "machines-off"
  | "member-limit"
  | "admission-full"
  | "conflict"
// The Machines page combines these committed members with the direct link
// list. A confirmation summary can open a review but cannot authorize it.
export type MachinePoolView = {
  readonly self: PoolRunnerRef
  // Optional hardware information, keyed by runner id. Names and link roles do not imply a kind.
  readonly kinds?: Readonly<Record<string, "server" | "laptop" | "desktop">>
  readonly members: readonly {
    readonly runner: PoolRunnerRef
    readonly direct: boolean
    readonly through?: string
    readonly away?: true
    readonly pool: MachinePoolState
    readonly blocking?: PoolRunnerRef
  }[]
  readonly confirmations: readonly {
    readonly peer: string
    readonly joining: string
    readonly tx: string
    readonly phones: number
  }[]
}

export type PoolLinkPlan = {
  readonly request: {
    readonly tx: string
    readonly digest: string
    readonly issuer: string
    readonly joining: PoolRunnerRef
    readonly roster: readonly PoolRunnerRef[]
  }
  readonly phones: number
}

export type PoolRemovePlan = {
  readonly keep?: readonly PoolRunnerRef[]
  readonly phones?: number
  readonly tx: string
  readonly cut: readonly PoolRunnerRef[]
  readonly away: readonly PoolRunnerRef[]
}
export type PoolForgetPlan = {
  readonly tx: string
  readonly keep: readonly PoolRunnerRef[]
  readonly away: readonly PoolRunnerRef[]
  readonly excluded: readonly PoolRunnerRef[]
}
export type PoolJoinPlan = {
  readonly tx: string
  readonly slot: string
  readonly roster: readonly PoolRunnerRef[]
  readonly phones: number
}
export type PoolAdmission = {
  readonly tx: string
  readonly digest: string
  readonly sponsor: PoolRunnerRef
  readonly joining: PoolRunnerRef
  readonly slot: string
  readonly roster: readonly PoolRunnerRef[]
}
export type PoolRemoval = {
  readonly tx: string
  readonly pending: readonly PoolRunnerRef[]
  readonly cut: readonly PoolRunnerRef[]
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

// Preferences keeps inactive tabs mounted for search. Only the visible Machines
// page and active reviews need the runner's stream. Local stores need no follow.
type MachinePool = Store<MachinePoolView | null> & {
  readonly follow?: () => () => void
}

export type MachineLinks = {
  readonly pool?: MachinePool
  readonly linkPlan?: (id: string) => Promise<PoolLinkPlan>
  readonly confirmLink?: (tx: string, digest: string) => Promise<void>
  // The linked runners, oldest link first, as they change.
  readonly list: Store<readonly MachineLink[]>
  // An invite for another runner; rejects with what to tell the person, as where this runner
  // has no address others reach it at.
  readonly invite: () => Promise<MachineInvite>
  // Links this runner to the one whose invite `code` is; rejects with what to tell the person.
  readonly join: (code: string) => Promise<MachineLink>
  readonly remove: (id: string) => Promise<void>
  readonly rename: (id: string, word: string) => Promise<MachineLink>
  // Revision 52 previews never confirm themselves. A confirmation names this session's plan.
  readonly removePlan?: (id: string) => Promise<PoolRemovePlan>
  readonly removePool?: (id: string, tx: string) => Promise<void>
  readonly joinPlan?: (id: string) => Promise<PoolJoinPlan>
  readonly joinPool?: (tx: string) => Promise<void>
  readonly admissions?: () => Promise<readonly PoolAdmission[]>
  readonly approve?: (tx: string, digest: string, allow: boolean) => Promise<void>
  // This computer's listener for other devices, where its runner has one to set (a desktop
  // app's, from revision 40); absent otherwise.
  readonly listener?: MachineListener
  // The tunnel, a phone reaching this computer from anywhere through a relay, where the runner
  // knows of it (revision 46); absent otherwise.
  readonly tunnel?: MachineTunnel
}

// Where the person lets other devices reach this computer: the address they open (https through
// Tailscale or a proxy, or http on this computer), and the port on 127.0.0.1 Novadeck listens on.
export type ListenerSettings = {
  readonly url: string
  readonly port: number
}

// How this computer's listener stands: whether this app may set it (only a desktop app, on its
// own computer), what the person set (null for none), and whether it listens now, or failed to
// (`failure` says why).
export type ListenerView = {
  readonly settable: boolean
  readonly settings: ListenerSettings | null
  readonly state: "off" | "on" | "failed"
  readonly failure?: string
}

export type MachineListener = {
  // How it stands, as last read; null until it is.
  readonly view: Store<ListenerView | null>
  // Reads it again, as when its setting comes into view; one that fails leaves the last read.
  readonly refresh: () => void
  // Turns it on at `settings`, or off for null, and answers how it then stands; rejects with
  // what to tell the person, as an address it won't take.
  readonly set: (settings: ListenerSettings | null) => Promise<ListenerView>
}

// Why the tunnel isn't connected, or what it lacks, as the runner tells it (revision 47; none
// from a runner at 46, which only says `problem`): Machines off here; no channel library in this
// build; a relay address it can't use; the relay unreached, or reconnecting; this computer's
// clock off from the relay's; an owner-mode relay not set up, or not taking the secret (yet); the
// relay paused (no new phones) or taking no new computers; a one-computer relay serving another
// computer, or another copy of this computer holding its place; no channel version shared, where
// this build or the relay needs the update; the relay's limits too tight; any other refusal (and
// a kind this UI doesn't know).
export type TunnelReason =
  | "machines-off"
  | "no-library"
  | "bad-address"
  | "unreachable"
  | "reconnecting"
  | "clock"
  | "unconfigured"
  | "secret"
  | "paused"
  | "full"
  | "slot-full"
  | "other-computer"
  | "replaced"
  | "update-novadeck"
  | "update-relay"
  | "limits"
  | "refused"

// How the tunnel stands, and what the person set: on or off (as set); their relay's https origin
// (null for Novadeck's), and the address of the relay in use either way, to name it by; whether
// an owner-mode secret is kept (never the secret); whether the relay admits this computer now;
// the relay's state and mode; whom a one-computer relay serves (null for a relay that serves
// many, or not read yet); whether this build can open the tunnel at all (unknown from a runner at
// 46); why it isn't connected, or what it lacks while it is, as a kind and in the runner's words;
// the phones paired on this slot (the number a relay change signs out); and the slot's origin,
// which picks the tunnel's phones out of the device list (null before it was first on).
export type TunnelView = {
  readonly enabled: boolean
  readonly relay: string | null
  readonly relayAddress: string
  readonly secret: boolean
  readonly connected: boolean
  readonly relayState: "ok" | "paused" | "unconfigured" | "unknown"
  // Absent on older runners or before discovery; a later protocol can't pair here.
  readonly relayProtocol?: "r1" | "r2" | "unknown"
  readonly mode: "open" | "owner" | null
  readonly binding: "this" | "other" | "none" | null
  readonly library: "present" | "missing" | "unknown"
  readonly reason?: TunnelReason
  readonly problem?: string
  readonly phones: number
  readonly origin: string | null
  readonly recovery?: "change-secret" | "unknown"
  readonly removal?: PoolRemoval
}

// A change the person makes: each left out stays. A secret of null forgets it; `rebind` takes a
// one-computer relay over from the computer it serves.
export type TunnelChange = {
  readonly enabled?: boolean
  readonly relay?: string | null
  readonly secret?: string | null
  readonly rebind?: true
}

export type MachineTunnel = {
  readonly pool?: MachinePool
  // How it stands: null until first read, `none` where there's no tunnel to show (a runner
  // without one answers CONFLICT, a connection not its owner's FORBIDDEN), live while followed.
  readonly view: Store<TunnelView | "none" | null>
  // Follows it while the answer isn't called (`tunnel.watch`; a runner at 46 is read every 2 s).
  // Several may follow at once; it stops with the last.
  readonly follow: () => () => void
  // Each rejects with the words to show the person.
  readonly set: (change: TunnelChange) => Promise<void>
  // A pairing link for a phone: one use, until `expiresAt` (ten minutes).
  readonly invite: () => Promise<{ readonly url: string; readonly expiresAt: number }>
  // "Forget every phone": answers how many were signed out.
  readonly forget: () => Promise<{ readonly phones: number; readonly shared?: true }>
  readonly forgetPlan?: (exclude: readonly string[]) => Promise<PoolForgetPlan>
  readonly forgetPool?: (tx: string) => Promise<{ readonly phones: number }>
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

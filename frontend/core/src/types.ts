import type { AwakeFor } from "./desktop/keep-awake"
import type { AgentName } from "./harnesses"
import type { Item, ItemId } from "./items"
import type { Bar } from "./items/companion-bar"
import type { AwayProject } from "./machines"
import type { NoticeSound } from "./sounds"

// What the person chose for the page: a scheme, or whatever the system uses.
export type SchemePreference = "system" | "light" | "dark"
export type ViewMode = "focus" | "grid" | "canvas"
// The sidebar's panels, each with a toggle on the rail.
export const sidebarPanels = [
  "terminals",
  "inbox",
  "sessions",
  "worktrees",
  "files",
  "history",
] as const
export type SidebarPanel = (typeof sidebarPanels)[number]
// The ids panels had before they were renamed, which a person's stored rail order or a saved
// URL may still hold.
const formerPanels: Readonly<Record<string, SidebarPanel>> = {
  source: "files",
  changes: "worktrees",
}
// The panel a stored or linked name means, under its own id or a former one; undefined for
// any other name.
export const panelNamed = (name: string): SidebarPanel | undefined =>
  sidebarPanels.find((panel) => panel === name) ??
  (Object.hasOwn(formerPanels, name) ? formerPanels[name] : undefined)
export type WindowedView = Exclude<ViewMode, "focus">
// The scales of the whole app the person may choose, as a percent of its normal size.
export const appScales = [80, 90, 100, 110, 125, 150, 175, 200] as const
export type AppScale = (typeof appScales)[number]

// When terminals keep their text for a screen reader; see `PreferencesValue.screenReader`.
export const screenReaderPreferences = ["auto", "on", "off"] as const
export type ScreenReaderPreference = (typeof screenReaderPreferences)[number]

// The most columns a terminal draws that the person may choose, wider frames leaving the rest of
// their width empty; "fill" draws as many as the frame holds.
export const terminalColumnChoices = [80, 100, 120, 160, 200, "fill"] as const
export type TerminalColumns = (typeof terminalColumnChoices)[number]
// The width terminals draw at until the person picks one: as wide as the frame.
export const defaultTerminalColumns: TerminalColumns = "fill"

export type PreferencesValue = {
  fontSize: number
  // The terminal's font family, in front of the theme's monospace chain; "" (or unset) is the
  // bundled one. Any family name the person's computer lists, installed or not: one that is
  // gone draws as the rest of the chain does.
  fontFamily?: string
  // The most columns a terminal draws, set only once the person picks one; unset is
  // `defaultTerminalColumns`. Saved apart from the default so a later default reaches everyone
  // who never picked (the first build saved its default, 120, as `terminalColumns`).
  terminalWidth?: TerminalColumns
  enabledViews: ViewMode[]
  // The theme and the scheme chosen for it; the theme is a plain id the app may not know.
  // See dev-docs/theming.md.
  appearance: { readonly theme: string; readonly scheme: SchemePreference }
  // Whether the desktop app notifies the person when an agent needs them (an Inbox entry that
  // waits on them) while Novadeck is in the background.
  notifyNeeds: boolean
  // Whether it notifies them when an agent finishes while Novadeck is in the background.
  notifyFinished: boolean
  // Whether Novadeck plays its own sound whenever it rings the person, a toast or a desktop
  // notification, and how loud, from 0 to 1.
  sound: boolean
  soundVolume: number
  // Which sound it plays: "theme" for the current theme's own, the default, or the id of
  // one of the app's sounds to ring with whatever the theme.
  soundChoice: "theme" | NoticeSound
  // Whether monospace text joins pairs such as => and != into one glyph. Off by default:
  // a terminal shows what a program printed.
  ligatures: boolean
  // When a terminal in focus keeps its text for a screen reader: "auto" while the app says one
  // runs (always where nothing can tell, as in a browser), "on" always, "off" never. Keeping
  // it costs a layout of every row the terminal draws.
  screenReader: ScreenReaderPreference
  // Whether a terminal an agent runs in shows its conversation rather than its screen, on
  // a backend that reads conversations.
  chatView: boolean
  // Whether a terminal's tab and window header show its handle's critter, the avatar the
  // Messages pane draws, in its program's place.
  agentAvatars: boolean
  // Whether a click on a toast goes to its terminal's tab, in its project and session, and opens
  // the entry's sheet beside it, rather than showing the Inbox for it. On by default, and where
  // unset; a phone's toast opens the Inbox whatever this says.
  toastBeside?: boolean
  // Whether Preferences shows its Machines page, an Experimental switch this device keeps: off
  // by default, and where unset.
  machines?: boolean
  // Whether the desktop app keeps this computer from sleeping on its own while an agent works.
  // Off by default. Saved before as `keepAwake`, which defaulted on (preferences-storage.ts).
  stayAwake: boolean
  // How long the footer's coffee cup keeps it awake, whatever agents do: null for "While agents
  // work". Kept only while `stayAwake` is on, and an `until` already past reads as null.
  stayAwakeFor: AwakeFor | null
  // How large the whole app is drawn, as a percent of its normal size: its text, terminals and
  // dialogs together. The desktop app scales its windows by it; a browser has its own zoom.
  appScale: AppScale
}
export type Project = { id: string; name: string; directory: string }

// What the agent running in a terminal says it is doing: working on a turn or waiting
// for the next prompt, whether it plans rather than acts, how many of its requests wait
// on the person, by the kind of the oldest: permission for a tool, a question, or a plan
// to review, and the subagents it runs, oldest first.
export type AgentStatus = {
  // Working on its turn, or after it while subagents it started run on (`background`).
  readonly working: boolean
  // What its ended turn left running that wakes it once done, counted: subagents, and
  // other tasks such as commands. Both zero where its harness says only that work runs.
  // While its turn runs, the subagents its harness counts running, where it does.
  readonly background?: { readonly agents: number; readonly tasks: number }
  readonly planning?: true
  readonly attention?: {
    readonly kind: "permission" | "question" | "plan"
    readonly count: number
    // Every one of them asks without waiting, as Codex's async questions: the agent works
    // on, and nothing stops it.
    readonly detached?: true
  }
  readonly subagents?: readonly { readonly id: string; readonly type: string | null }[]
  // What its ended turn waits on, which wakes it with no word from anyone (see
  // `AgentWaiting`); absent while it works or waits on nothing.
  readonly waiting?: AgentWaiting
  // The background shells it started that run on, and the last few that ended (see
  // `AgentShell`), oldest first; absent while it has none.
  readonly shells?: readonly AgentShell[]
  // The absolute path its running turn's edit tools wrote last, root or a subagent, as it is
  // written; absent once the turn ends and until it writes something.
  readonly wrote?: string
  // When its running turn last had it write words (epoch milliseconds, as its transcript dates
  // them): an assistant text, no thinking or tool call. Absent once the turn ends, and until it
  // writes some.
  readonly wordsAt?: number
  // How its latest turn ended, once none runs, with the start of its last reply where its
  // harness tells it (see `AgentTurnEnd`).
  readonly lastTurn?: AgentTurnEnd
  // Its `done` report still stands: nothing the person prompted or a message delivered to it
  // came after. Looking at the terminal does not end it, so its done mark stays until then.
  readonly reported?: true
  // How many of the shipping gate's permits stand for it, where any does: the Inbox follows its
  // detail, which lists them, only then.
  readonly permits?: number
  // What holds it for the person before Novadeck can reach it: one of its own screens, as a
  // folder-trust screen (`startup`); its sign-in screen, or its prompt saying it isn't signed
  // in (`sign-in`); Novadeck's hooks not on for it, untrusted or off in the person's settings
  // (`hooks`). No request stands behind it, so no Inbox entry does either.
  readonly startup?: "startup" | "sign-in" | "hooks"
  // A command the person runs in the agent's shell mode (`!sleep 15`) that still runs: what
  // they typed and when they ran it. It busies the terminal but is no turn: `working` and
  // the turn's outcome are unchanged by it.
  readonly shellCommand?: { readonly command: string; readonly since: number }
}

// What an idle agent waits on: jobs it left running and picks up once they finish, each in
// the agent's own words where it gave them (`description`, else only the `command`), with
// when it started and, where its harness gives up on it, when that is (`until`); and a
// wake-up it set itself, with when (`at`) and why. All times are epoch milliseconds.
export type AgentWaiting = {
  readonly jobs: readonly {
    readonly id: string
    readonly description: string | null
    readonly command: string
    readonly since: number
    readonly until: number | null
  }[]
  readonly wake: { readonly at: number; readonly reason: string | null } | null
}

// A background shell an agent started, the same for every harness: the id its harness names
// it by, its command, and when it started (epoch milliseconds). `exit` is null while it runs;
// else when it ended and its exit code, null where its harness gives none (a shell stopped).
// `output` is the absolute path, on the runner's machine, of the file its output is written
// to as it runs, where one is known.
export type AgentShell = {
  readonly id: string
  readonly command: string
  readonly since: number
  readonly exit: { readonly at: number; readonly code: number | null } | null
  readonly output?: string | undefined
}

// How an agent's turn ended: `completed` or `failed` on its own, `interrupted` by the
// person (Escape, or a request they refused), or `unknown` when it only went idle, as an
// Escape shows in Antigravity. `reply` is the start of its last reply, one line of plain
// text; `at` tells this end from any other. `error` is a failed turn's error as its harness said it. `limit` is the
// usage-limit window the end ran into, with its length in minutes where known, when it
// resets, in epoch milliseconds, and the models it covers where not all of them.
// `limited` is set where the end ran into a usage limit, whether or not the window is known.
// `files` are the absolute paths its edit tools wrote in the turn, first written first.
export type AgentTurnEnd = {
  readonly outcome: "completed" | "failed" | "interrupted" | "unknown"
  readonly reply?: string
  readonly error?: string
  readonly limit?: {
    readonly minutes: number | null
    readonly resetsAt: number
    readonly scope?: string
  }
  readonly limited?: true
  readonly files?: readonly string[]
  readonly at: number
}

// What an agent's own records say of its tokens and quotas: how many tokens its context
// holds, of how many where known, and each rate-limit window's used fraction with when it
// resets, in epoch milliseconds, and the models it covers where not all of them ("Fable").
export type AgentUsage = {
  readonly context: { readonly occupied: number; readonly capacity: number | null } | null
  readonly limits: readonly {
    readonly minutes: number | null
    readonly used: number
    readonly resetsAt: number | null
    readonly scope?: string
  }[]
  // The model it runs and the reasoning effort it was set to, where its harness says.
  readonly model: string | null
  readonly effort: string | null
}

// What a terminal's process is doing. Exit and failure details replace each other.
// An exited process reports its code, or the signal that killed it, and the cause where
// the platform said, as being killed for memory. A running agent that reports through
// its hooks adds what it is doing.
export type TerminalStatus =
  | { readonly state: "starting" | "idle" | "finished" }
  // `expecting`: the agent it was opened or woken to run, still starting, before its own prompt
  // shows, a session binds or one of its screens holds it for the person (`agent`'s `startup`).
  | { readonly state: "running"; readonly agent?: AgentStatus; readonly expecting?: AgentName }
  // A saved agent session with no process: the runner starts it again when someone needs it.
  // `reported`: its agent's `done` still stands. `failed`: its agent rests on a turn that
  // failed, which stands the same way. `endedAt`: when its agent's last turn ended,
  // where the runner kept it, so its tab can say how long ago.
  // `newer`: an agent of a harness a newer Novadeck integrates, which this one never wakes.
  | {
      readonly state: "sleeping"
      readonly agent: AgentName | "newer"
      readonly reported?: true
      readonly failed?: true
      readonly endedAt?: number
    }
  | {
      readonly state: "exited"
      readonly exitCode: number | null
      readonly signal: string | null
      readonly cause?: "out-of-memory"
    }
  | { readonly state: "failed"; readonly message: string }

// Who a terminal's name is from: the person, an agent (by its terminal's handle), the
// murmur, or the backend's default.
export type TitleSource =
  | { readonly kind: "person" }
  | { readonly kind: "agent"; readonly by: string }
  | { readonly kind: "murmur" }
  | { readonly kind: "default" }

// A terminal as its backend reports it. The backend owns all of it: which terminals a
// session has, their names and directories, what they run and ran. The UI shows it and
// saves none of it; it keeps only how it shows them (`TerminalLayout`, sidebar order,
// the view), by terminal id.
export type TerminalMetadata = {
  id: string
  name: string
  directory: string
  command: string
  // The foreground program's name, as `programName` resolves it.
  process: string
  // The foreground process's command line, where the platform tells it: the program, then its
  // arguments. Absent where it can't, and while no program but the shell runs.
  argv?: readonly string[]
  // The program to resume in the terminal's next shell: one that was running when its
  // shell was lost or ended, or when the app last closed. Present only while the
  // terminal has no live shell.
  restoredProcess?: string
  // The handle agents message it by, such as `moth`, where its backend has one.
  handle?: string
  // When it was given that handle, in epoch milliseconds; absent where that was long ago or is
  // not known. Words written before this time that name the handle meant an earlier terminal.
  handleGivenAt?: number
  // The id of the terminal whose agent leads it, as its backend last said; null once that
  // ended. Whether the lead runs is the roster's to say.
  ledBy?: string | null
  // The id of the terminal whose agent opened it, for an agent, a command or a plain shell
  // (closed since, perhaps); null where the person opened it.
  openedBy?: string | null
  // Whether an agent has run in it since it opened, running now or since exited.
  agentRan?: boolean
  // Whether its agent (or the one resting there) is Nova: still the agent
  // `pi`, shown as Nova. Absent reads as false, as for a runner before it says (see `agentLook`).
  nova?: boolean
  // Whether closing it can be undone from History: the backend can bring it back as it
  // is. Absent reads as false, and where the backend says nothing of History.
  restorable?: boolean
  // Whether a program runs in its shell besides the prompt, known on every OS. Absent
  // reads as false.
  busy?: boolean
  // Who its name is from, where its backend tells.
  titleSource?: TitleSource
  // The machine it runs on, by its runner's id, as `machines` lists it (machines.ts); absent, or
  // the own runner's id, for one that runs here.
  machine?: string
  // Never present: a window has one, which tells tiles apart (see `isWindow`).
  itemId?: never
} & TerminalStatus

export type CanvasLayout = {
  geometry: Record<
    string,
    {
      position: { x: number; y: number }
      measured?: { width?: number; height?: number }
      dragging?: boolean
      resizing?: boolean
      width?: number
      height?: number
    }
  >
}
// A window holding one item, as its backend keeps it: which item it shows, and
// its name, the person's or the backend's default. It is an item undocked from a bar, or
// the session's project window, the one the person opens files in, which never docks
// (`home`). It sits in the session beside the terminals, so the sidebar and every view
// treat it as one, but it runs nothing.
export type CompanionWindowMeta = {
  readonly id: string
  readonly home: "undocked" | "project"
  readonly itemId: ItemId
  readonly name: string
  readonly titleSource: Extract<TitleSource, { readonly kind: "person" | "default" }>
}

// Anything laid out by its id.
export type Placed = { readonly id: string }

// What the sidebar and views lay out: a terminal, or a window undocked from a bar.
export type Tile = TerminalMetadata | CompanionWindowMeta

// The session's terminals and windows, as the backend reports them, and their sidebar
// order, which holds both.
export type TerminalRoster = {
  readonly terminals: TerminalMetadata[]
  readonly windows: readonly CompanionWindowMeta[]
  readonly order: string[]
}
// How many of Grid's cells a tile spans, across and down; a tile the person never sized spans
// one of each, and has none saved.
export type GridSpan = { readonly columns: number; readonly rows: number }

// What each view keeps of where a terminal sits. Grid keeps only how many cells a tile spans:
// where it goes follows from the sidebar's order.
export type TerminalLayout = {
  readonly canvas: CanvasLayout
  readonly hidden: Record<string, boolean>
  readonly spans: Record<string, GridSpan>
}
export type WorkspaceState = {
  readonly roster: TerminalRoster
  readonly layout: TerminalLayout
  // Navigation memory mirrored from the URL, which stays authoritative.
  readonly view: ViewMode
  readonly windowedView: WindowedView
  readonly selected: string
  // What agents showed and the person attached, as the backend reports them.
  readonly items: readonly Item[]
  // Each terminal's bar as the person arranged it, by terminal id.
  readonly bars: Readonly<Record<string, Bar>>
  // Items shown again or anew since the person last looked; never saved.
  readonly fresh: Readonly<Record<ItemId, true>>
  // The items an agent asked to open on a terminal that wasn't selected, in the order they
  // came: each opens when that terminal is selected. Never saved.
  readonly waiting: readonly ItemId[]
}
export type WorkspaceSession = {
  id: string
  name: string
  // When the person last had it open; null until they first do.
  visitedAt: number | null
  state: WorkspaceState
}
export type WorkspaceProject = Project & { activeSessionId: string; history: WorkspaceSession[] }
export type Workspace = {
  projects: WorkspaceProject[]
  activeProjectId: string
  // Projects on machines that can't be reached, from the own runner's kept roster of them
  // (machines.ts): listed greyed, never committed. Absent while there are none.
  away?: readonly AwayProject[]
}
export type WorkspaceTarget = { projectId: string; workspaceSessionId: string }

// A terminal in a workspace session: what a backend and the UI name one by.
export type TerminalKey = WorkspaceTarget & { readonly terminalId: string }

// A terminal's key as one string, `project/session/terminal`: what the items and messages
// a backend keeps by terminal are filed under.
export const terminalKeyPath = ({
  projectId,
  workspaceSessionId,
  terminalId,
}: TerminalKey): string => `${projectId}/${workspaceSessionId}/${terminalId}`

// The terminal a `terminalKeyPath` names. Its ids hold no slashes.
export const terminalKeyOfPath = (id: string): TerminalKey => {
  const [projectId = "", workspaceSessionId = "", terminalId = ""] = id.split("/")
  return { projectId, workspaceSessionId, terminalId }
}

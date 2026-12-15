import { z } from "zod"

import { openEnum } from "./open.js"
import { stamp } from "./preferences.js"

// How many of the Inbox's entries, and how long an entry's key (`<id>@<at>`), the person's order
// of them and their snoozes keep.
export const maxInboxOrder = 200
export const maxInboxEntryIdLength = 200
// How many resolved rows the Inbox lists, the latest, and how long one of them, as the runner
// keeps it for the app (`inboxHistory`), runs at most.
export const maxInboxResolved = 10
export const maxInboxHistoryLength = 65_536
// How many rows `inboxHistory` holds: the resolved ones and, beside them, the open ones the app
// had, for it to find what ended while it was closed.
export const maxInboxHistoryRows = maxInboxResolved + 50

// The longest an idle agent may wait before it is stopped, in minutes: a week.
export const maxHibernateMinutes = 7 * 24 * 60
// How long an idle agent waits before it is stopped, in minutes, until the person chooses.
export const defaultHibernateMinutes = 60

// How agents work with the other agents on this machine, which Novadeck's tool texts say:
// in Herd they work things out with each other when their work meets; in Solo they keep to
// their own work, tell the person what they notice, and act with other agents only when asked;
// in Swarm they organise themselves (open and close agents, form, join and leave teams, pass the
// lead) and Novadeck asks the person to confirm none of it but closing a terminal they opened.
// Teams (a lead and the agents it leads) work the same in Solo and Herd.
export const agentMode = z.enum(["herd", "solo", "swarm"])
export const defaultAgentMode = "herd"

// The shell new terminals start in: the system's (`$SHELL` on Linux and macOS, `%COMSPEC%` on
// Windows), or one the person picked of those Novadeck's shell integration starts commands in,
// so agents start and resume in it. bash, zsh and fish are offered on Linux and macOS, cmd and
// Windows PowerShell on Windows, and PowerShell 7 on every system; each only where it's installed.
export const terminalShell = z.enum(["system", "bash", "zsh", "fish", "pwsh", "powershell", "cmd"])
export const defaultTerminalShell = "system"

// The shells a runner offers for new terminals: the name of its system shell, as "zsh" or "cmd"
// (its program's, without a folder or `.exe`), and the others installed where it runs, in the
// order Preferences lists them.
export const terminalShells = z.strictObject({
  system: z.string().min(1).max(64),
  offered: z.array(terminalShell.exclude(["system"])).max(8),
})

// Runner-wide settings a client can change.
export const runnerSettings = z.strictObject({
  // Whether each terminal's screen is kept on disk, to show again when it restores.
  transcripts: z.boolean(),
  // Whether the person has seen the first-run choice of agents to connect.
  welcomed: z.boolean(),
  // The Inbox's entries that ask, each by its id and when it began (`<id>@<at>`), in the order
  // the person dragged them into; empty until they do.
  inboxOrder: z.array(z.string().min(1).max(maxInboxEntryIdLength)).max(maxInboxOrder),
  // The Inbox's entries the person snoozed, each by its id and when it began (`<id>@<at>`), the
  // latest last; empty until they snooze one.
  inboxSnoozed: z.array(z.string().min(1).max(maxInboxEntryIdLength)).max(maxInboxOrder),
  // The Inbox's entries the app derives itself, as JSON, trimmed, the latest last: those it made
  // resolved (a dialog answered, a held message released, a usage limit over), at most ten, and
  // the open ones it had, which the runner can't tell the end of; kept so they come back after a
  // restart. Empty until there are any.
  inboxHistory: z.array(z.string().min(1).max(maxInboxHistoryLength)).max(maxInboxHistoryRows),
  // After how many idle minutes a terminal's agent is stopped, its session resting until a
  // message or a look wakes it. Stopping them can't be turned off: null, which older builds sent
  // and reported for never, now means the default wait, and a runner reports it no more.
  hibernateAfterMinutes: z.number().int().min(1).max(maxHibernateMinutes).nullable(),
  // Whether agents may open git worktrees through Novadeck's tools, which tracks and cleans
  // them up; on until the person turns it off (off until turned on while it was Experimental).
  worktrees: z.boolean(),
  // Whether the runner keeps main current in every git repository of an open project after each
  // fetch (moves the checkout, or the local main branch where the checkout is on another branch,
  // to origin's main where that is safe); on until the person turns it off. Off, it still
  // fetches and moves nothing by itself, and the person's Update still works. From revision 24: a
  // runner before it drops the key, and a UI offers the switch only where the runner's settings
  // report it.
  keepMain: z.boolean().optional(),
  // Always true from revision 31, when every mode left Experimental: UIs before it read it as
  // their "Agent modes" switch, which held Solo and Swarm back while off. A runner from 31 ignores
  // a `set` of it.
  agentModes: z.boolean(),
  // How agents work with each other (see `agentMode`); Herd until the person picks another.
  agentMode,
  // Whether the shipping gate is on, an Experimental feature, off until the person turns it
  // on: Claude Code's and Codex's shell commands that ship work (push to another branch, land,
  // open or merge a PR) then need a permit, and while it is off nothing changes.
  shippingGate: z.boolean(),
  // Always true from revision 33, when Nova, Novadeck's own agent, left Experimental: the runner
  // fetches it once something asks for it (its launcher, the tour) and starts it for everyone. UIs
  // from 26 to 32 read it as their Nova switch, which held Nova and the tour back while off; a
  // runner from 33 saves no `set` of it, and starts Nova's download for one to true, as those
  // UIs' tour waits for it. From revision 26: a runner before it drops the key.
  nova: z.boolean().optional(),
  // Whether the footer shows the Help menu, whose Take the tour offers the tour again: an
  // Experimental feature, off until the person turns it on (on for whoever had Nova's switch on
  // before revision 33, which held it). From revision 33: a runner before it drops the key, and a
  // UI offers the switch, and the tour right after the welcome dialog, only where the runner's
  // settings report it.
  tourHelp: z.boolean().optional(),
  // Whether Murmur may run, an Experimental feature, off until the person turns it on (on for
  // whoever turned Murmur on before it was one): off, the runner names no terminal with it,
  // installs and updates nothing, and keeps what is installed. From revision 20: a runner before
  // it drops the key, and a UI hides Murmur only where the runner's settings report the switch.
  murmur: z.boolean().optional(),
  // Local to this machine. Off until chosen, and absent on a runner before 58.
  computerUse: z.boolean().optional(),
  // The shell new terminals start in (see `terminalShell`); the system's until the person picks
  // another. Open terminals keep theirs; restored ones take this. One no longer installed starts
  // the system shell. From revision 44: a runner before it drops the key, and a UI offers the
  // picker only where the runner's settings report it.
  shell: terminalShell.optional(),
  // Since 52: the pool's public tunnel switch. Only the owner edits it through tunnel.set.
  // Generic settings.set rejects this key; frontends never write it back across runners.
  fromAnywhere: z.boolean().optional(),
})

// Where the fetch of Nova stands: `off` while nothing has asked for it yet (from revision 33;
// before it, while its switch was off), `downloading` with the bytes so far of `size`, `ready`
// once it is in place, `failed` with why (`tour.fetch` tries again; before 33, turning the switch
// on again). A state a UI doesn't know reads as `off`.
export const novaFetch = z.strictObject({
  state: openEnum(["off", "downloading", "ready", "failed"], {
    since: 16,
    unknown: { fallback: "off" },
  }),
  received: z.number().int().nonnegative().optional(),
  size: z.number().int().positive().optional(),
  error: z.string().max(500).optional(),
})

// The runner settings that are the person's, not the machine's: a frontend following several
// runners writes them to each, and the newest wins key by key, as preferences do (revision 37).
export const personSettings = [
  "welcomed",
  "inboxOrder",
  "worktrees",
  "agentMode",
  "shippingGate",
] as const

// When each of the person's settings was set (see `stamp` in preferences.ts); 0 for one set
// before revision 37. One never set has none: its value is the runner's default, which a value
// the person chose on another runner, however old, wins over.
export const personSettingsStamps = z.strictObject({
  welcomed: stamp.optional(),
  inboxOrder: stamp.optional(),
  worktrees: stamp.optional(),
  agentMode: stamp.optional(),
  shippingGate: stamp.optional(),
  fromAnywhere: stamp.optional(),
})

// A change of the settings (`settings.set`): those given, and, from revision 37, when the
// person made it (`at`) and whether it is one carried from another runner (`carried`), both
// for the person's settings alone. A carried value older than the runner's is dropped; a
// person's own change is kept, stamped newer than what the runner held.
export const runnerSettingsChange = runnerSettings.partial().extend({
  at: stamp.optional(),
  carried: z.boolean().optional(),
})

// The settings as the runner reports them, with what it can do whatever they say.
export const runnerSettingsState = runnerSettings.extend({
  // Whether transcripts can be kept here at all: they are kept only encrypted, so not where
  // nothing protects their key, as a Linux desktop with no keyring or a runner on its own.
  transcriptsAvailable: z.boolean(),
  // Where the fetch of Nova stands; absent from a runner before 26.
  novaFetch: novaFetch.optional(),
  // When each of the person's settings was set; absent from a runner before 37.
  at: personSettingsStamps.optional(),
  // The shells this runner can start new terminals in; absent from a runner before 44.
  shells: terminalShells.optional(),
})

export type AgentMode = z.infer<typeof agentMode>
export type TerminalShell = z.infer<typeof terminalShell>
export type TerminalShells = z.infer<typeof terminalShells>
export type RunnerSettings = z.infer<typeof runnerSettings>
export type RunnerSettingsState = z.infer<typeof runnerSettingsState>
export type RunnerSettingsChange = z.infer<typeof runnerSettingsChange>
export type PersonSetting = (typeof personSettings)[number]
export type PersonSettingsStamps = z.infer<typeof personSettingsStamps>
export type NovaFetch = z.infer<typeof novaFetch>

import { harnesses, type AgentName } from "@novadeck/core/harnesses"
import type { Backend, TerminalRequest } from "@novadeck/core/port"
import { activeProject } from "@novadeck/core/state"
import type { Store } from "@novadeck/core/store"
import type { Workspace, WorkspaceProject } from "@novadeck/core/types"

// An agent's installer running in a terminal of its own: the terminal, and whether it was seen
// working, which is what tells its end from its start (a new terminal reads idle until its
// startup command is under way).
export type PendingInstall = {
  readonly agent: AgentName
  readonly terminalId: string
  readonly ran: boolean
  // Once it is installed and connected, the agent isn't started for the person to sign in: they
  // asked for it for something else (the tour's), which needs no sign-in.
  readonly quiet?: true
  // The machine it installs on, by its runner's id, and its word; absent for this computer.
  readonly machine?: string
  readonly word?: string
}

// An install's key among those under way: the agent, and the machine where it isn't this one.
export const installKey = (agent: AgentName, machine?: string): string =>
  machine === undefined ? agent : `${agent}@${machine}`

// The project an install runs its terminal in, on its machine (undefined for this computer):
// before a project lives on several machines, its terminals run on its own. The one on screen
// where it is that machine's, else the first there; undefined where it has none. `projectOf`
// says where each lives.
export const installProject = (
  workspace: Workspace,
  machine: string | undefined,
  projectOf: (projectId: string) => string | undefined,
): WorkspaceProject | undefined => {
  const there = (project: WorkspaceProject) => projectOf(project.id) === machine
  const shown = activeProject(workspace)
  return shown && there(shown) ? shown : workspace.projects.find(there)
}

// How long an install waits for its project to come on screen before it gives up.
const shownMs = 5_000

// Shows the project, then resolves once the workspace has it on screen: true, or false after
// `shownMs`. A switch may take a moment, as one read from the runner first is (another window
// may have changed it); resolves at once where it is on screen already.
export const showProject = (
  workspace: Pick<Store<Workspace>, "getSnapshot" | "subscribe">,
  project: WorkspaceProject,
  switchProject: (project: WorkspaceProject) => void,
): Promise<boolean> =>
  new Promise((resolve) => {
    if (workspace.getSnapshot().activeProjectId === project.id) {
      resolve(true)
      return
    }
    const done = (shown: boolean) => {
      clearTimeout(timer)
      unsubscribe()
      resolve(shown)
    }
    const unsubscribe = workspace.subscribe(() => {
      if (workspace.getSnapshot().activeProjectId === project.id) done(true)
    })
    const timer = setTimeout(() => done(false), shownMs)
    switchProject(project)
  })

// What a pending install's terminal is, as the workspace shows it; undefined once it is gone.
export type InstallTerminal = { readonly busy: boolean; readonly directory: string }

// Where a pending install stands: still under way (`install` as it is now), ended with its
// program done (`finished`), or ended because its terminal closed first (`gone`).
export type InstallStep<T extends { readonly ran: boolean } = PendingInstall> =
  | { readonly step: "running"; readonly install: T }
  | { readonly step: "finished" | "gone" }

// The installer ends when its terminal stops being busy after having been; one closed
// meanwhile ends it unfinished, with nothing to look for.
// (Forge installs and sign-ins follow their terminals the same way.)
export const stepInstall = <T extends { readonly ran: boolean }>(
  install: T,
  terminal: InstallTerminal | undefined,
): InstallStep<T> => {
  if (!terminal) return { step: "gone" }
  if (terminal.busy)
    return { step: "running", install: install.ran ? install : { ...install, ran: true } }
  return install.ran ? { step: "finished" } : { step: "running", install }
}

// How an install that ended turned out for the agent: it is not installed after all (its
// installer failed, which its terminal shows), or installed but not connected (the switch
// shows why), or installed and connected, ready to start.
export type InstallResult = "ready" | "missing" | "unconnected"

type Agents = NonNullable<Backend["agents"]>

// Looks again at the agents, and where `agent` is installed now connects Novadeck's plugin
// into it, as its switch would, waiting for the backend's answer to each.
export const connectInstalled = async (
  agents: Agents,
  agent: AgentName,
): Promise<InstallResult> => {
  const entry = () => agents.state.getSnapshot().find((each) => each.agent === agent)
  await agents.refresh({ fresh: true })
  if (!entry()?.available) return "missing"
  if (!entry()?.connected) {
    agents.set(agent, true)
    await new Promise<void>((resolve) => {
      const check = (): void => {
        if (entry()?.busy) return
        unsubscribe()
        resolve()
      }
      const unsubscribe = agents.state.subscribe(check)
      check()
    })
  }
  return entry()?.connected ? "ready" : "unconnected"
}

// Where the installs under way are kept, in this window's session storage: a reload or a
// remount while an installer runs finds them again, as its terminal survives it.
const storageKey = "novadeck.installs"

const isPending = (value: unknown): value is PendingInstall => {
  if (typeof value !== "object" || value === null) return false
  const { agent, terminalId, ran, quiet, machine, word } = value as Record<string, unknown>
  return (
    (quiet === undefined || quiet === true) &&
    (machine === undefined || typeof machine === "string") &&
    (word === undefined || typeof word === "string") &&
    typeof agent === "string" &&
    harnesses.some(({ id }) => id === agent) &&
    typeof terminalId === "string" &&
    typeof ran === "boolean"
  )
}

export const readInstalls = (): readonly PendingInstall[] => {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(storageKey) ?? "[]")
    return Array.isArray(stored) ? stored.filter(isPending) : []
  } catch {
    return []
  }
}

export const writeInstalls = (installs: readonly PendingInstall[]): void => {
  try {
    if (installs.length === 0) sessionStorage.removeItem(storageKey)
    else sessionStorage.setItem(storageKey, JSON.stringify(installs))
  } catch {
    // Without storage, an install under way is not found again after a reload.
  }
}

type Starting = {
  readonly openRequested: (request: TerminalRequest) => void
  readonly add: (options?: { readonly command?: string }) => unknown
}

// Starts the agent for the person to sign in: beside the installer's terminal, in its folder.
// Where that terminal closed meanwhile, in a terminal of the project on screen instead.
export const startInstalled = (
  commands: Starting,
  install: PendingInstall,
  directory: string,
): void => {
  commands.openRequested({
    from: install.terminalId,
    directory,
    command: install.agent,
    focus: true,
    answer: (result) => {
      if ("reason" in result) commands.add({ command: install.agent })
    },
  })
}

import type { ForgeConnection, ForgeName } from "@novadeck/core/forges"
import type { AgentConnection, AgentMode, Backend, NovaFetchState } from "@novadeck/core/port"
import type { TerminalShell, TerminalShells } from "@novadeck/core/shells"
import { createStore, type Store } from "@novadeck/core/store"
import {
  defaultHibernateMinutes,
  newer,
  type AgentIntegration,
  type RunnerSettingsState,
} from "@novadeck/protocol"
import type { Runner } from "@novadeck/runner-client"

import type { RunnerBackendOptions } from "./backend"
import { consume } from "./streams"

// Harnesses and forges a newer Novadeck's runner integrates that this build doesn't know
// aren't switched from here: they're left out of its lists, their settings kept on the runner.
const knownAgents = <T extends { readonly agent: string }>(
  list: readonly T[],
): (T & { readonly agent: AgentConnection["agent"] })[] =>
  list.filter(
    (each): each is T & { readonly agent: AgentConnection["agent"] } => each.agent !== newer,
  )
// A reason the runner gives for an agent's limit that this UI doesn't know (`newer`): nothing it
// could tell the person, so none.
const knownLimit = <T extends { readonly limited?: string | undefined }>(
  each: T,
): Omit<T, "limited"> & { readonly limited?: Exclude<T["limited"], typeof newer> } => {
  const { limited, ...rest } = each
  return limited === undefined || limited === newer
    ? rest
    : { ...rest, limited: limited as Exclude<T["limited"], typeof newer> }
}
const knownForges = <T extends { readonly forge: string }>(
  list: readonly T[],
): (T & { readonly forge: ForgeName })[] =>
  list.filter((each): each is T & { readonly forge: ForgeName } => each.forge !== newer)

// Where the download of Nova stands, as this UI reads it: a state a newer runner
// added, or none, reads as off.
const knownFetch = (fetch: RunnerSettingsState["novaFetch"]): NovaFetchState => {
  const states: readonly string[] = ["off", "downloading", "ready", "failed"]
  return fetch && states.includes(fetch.state) ? (fetch as NovaFetchState) : { state: "off" }
}

// The switches in Preferences the runner keeps: whether it keeps transcripts, how long it lets
// idle agents run, how agents work with each other, whether agents get worktrees, whether Murmur may run, whether main is kept current, which agents it connects, and whether the person has seen the first-run choice. Each shows a change at once;
// one the runner doesn't take goes back to what it still does.

type RunnerSwitchCalls = {
  readonly agents: Pick<Runner["agents"], "set" | "list"> &
    // Where the runner tells of each agent's connection as it changes (`agents.watch`).
    Partial<Pick<Runner["agents"], "watch">>
  readonly supports?: Runner["supports"]
  readonly settings: Pick<Runner["settings"], "set">
  // Not every runner has forges (see `RunnerApi`).
  readonly forges?: Pick<Runner["forges"], "set" | "list"> | undefined
}

export const runnerSwitches = (
  runner: RunnerSwitchCalls,
  // What the runner said at startup. Transcripts, or agents, it said nothing of aren't offered.
  {
    transcripts: kept,
    transcriptsAvailable,
    agents: integrations,
    forges: forgeStates,
    welcomed,
    hibernateAfterMinutes,
    agentMode: howAgentsWork,
    shippingGate: gated,
    computerUse: computerOn,
    worktrees: allowed,
    nova: novaOn,
    novaFetch: piFetch,
    tourHelp: helpOn,
    murmur: murmurOn,
    keepMain: keepOn,
    shell: picked,
    shells: installed,
  }: Pick<
    RunnerBackendOptions,
    | "transcripts"
    | "transcriptsAvailable"
    | "agents"
    | "forges"
    | "welcomed"
    | "hibernateAfterMinutes"
    | "agentMode"
    | "shippingGate"
    | "computerUse"
    | "worktrees"
    | "nova"
    | "novaFetch"
    | "tourHelp"
    | "murmur"
    | "keepMain"
    | "shell"
    | "shells"
  >,
  track: <T>(work: Promise<T>) => Promise<T>,
): Pick<
  Backend,
  | "transcripts"
  | "hibernation"
  | "agentMode"
  | "shippingGate"
  | "computerUse"
  | "worktrees"
  | "nova"
  | "tourHelp"
  | "murmurSwitch"
  | "keepMain"
  | "terminalShell"
  | "agents"
  | "forges"
> & {
  /**
   * Shows the settings as another client changed them (`settings.watch`), each switch the
   * runner said something of at startup; a change of this client's own under way shows its
   * own until the runner's answer, as before.
   */
  readonly take: (settings: RunnerSettingsState) => void
  /**
   * Follows the agents' connections (`agents.watch`) where the runner tells of them, until
   * `stopAgents`: a change outside Novadeck, or in another client, shows here.
   */
  readonly followAgents: () => void
  readonly stopAgents: () => void
  /**
   * Where the download of Nova stands, as the runner tells it, which the tour's
   * agent is; it follows the runner's settings whether or not the Experimental switch is on.
   */
  readonly novaDownload: Store<NovaFetchState>
} => {
  const transcripts = createStore(kept ?? true)
  // An older runner's off (null) shows as the default wait: there is no off to choose.
  const hibernateAfter = createStore(hibernateAfterMinutes ?? defaultHibernateMinutes)
  const agentMode = createStore<AgentMode>(howAgentsWork ?? "herd")
  const computerUse = createStore(computerOn ?? false)
  const shippingGate = createStore(gated ?? false)
  const worktrees = createStore(allowed ?? false)
  const nova = createStore(novaOn ?? false)
  const novaFetch = createStore(knownFetch(piFetch))
  const tourHelp = createStore(helpOn ?? false)
  const murmurSwitch = createStore(murmurOn ?? false)
  const keepMain = createStore(keepOn ?? true)
  const shell = createStore<TerminalShell>(picked ?? "system")
  const shells = createStore<TerminalShells>(installed ?? { system: "", offered: [] })
  const agents = createStore<readonly AgentConnection[]>(
    knownAgents(integrations ?? []).map((agent) => ({ ...knownLimit(agent), busy: false })),
  )
  const forges = createStore<readonly ForgeConnection[]>(
    knownForges(forgeStates ?? []).map((forge) => ({ ...forge, busy: false })),
  )
  const welcome = createStore(welcomed === false)
  const updateForge = (forge: ForgeName, next: (current: ForgeConnection) => ForgeConnection) =>
    forges.update((list) => list.map((item) => (item.forge === forge ? next(item) : item)))
  // How many switches each forge has had, so a list asked before one never undoes it.
  const forgeSwitched = new Map<ForgeName, number>()
  const switchForge = (forge: ForgeName, enabled: boolean): void => {
    const calls = runner.forges
    if (!calls) return
    forgeSwitched.set(forge, (forgeSwitched.get(forge) ?? 0) + 1)
    updateForge(forge, (current) => ({
      ...current,
      busy: true,
      error: undefined,
    }))
    void track(calls.set(forge, enabled)).then(
      (result) => updateForge(forge, () => ({ ...result, forge, busy: false })),
      (error: unknown) =>
        updateForge(forge, (current) => ({
          ...current,
          busy: false,
          error: error instanceof Error ? error.message : String(error),
        })),
    )
  }
  const refreshForges = (options?: { readonly fresh?: boolean }): Promise<void> => {
    const calls = runner.forges
    if (!calls) return Promise.resolve()
    const asked = new Map(forgeSwitched)
    return track(calls.list(options?.fresh ? { fresh: true } : undefined)).then(
      (list) => {
        forges.update((current) =>
          knownForges(list).map((found) => {
            const shown = current.find((item) => item.forge === found.forge)
            // A change under way, or one made since the list was asked, reports its own result.
            const since = forgeSwitched.get(found.forge) !== asked.get(found.forge)
            return shown && (shown.busy || since) ? shown : { ...found, busy: false }
          }),
        )
      },
      () => {},
    )
  }
  // Replaces one agent's entry, keeping the others.
  const updateAgent = (
    agent: AgentConnection["agent"],
    next: (current: AgentConnection) => AgentConnection,
  ) => agents.update((list) => list.map((item) => (item.agent === agent ? next(item) : item)))
  const connectAgent = (agent: AgentConnection["agent"], connected: boolean): void => {
    updateAgent(agent, ({ available, connected: was, lost }) => ({
      agent,
      available,
      connected: was,
      busy: true,
      ...(lost ? { lost } : {}),
    }))
    void track(runner.agents.set(agent, connected)).then(
      (result) => updateAgent(agent, () => ({ ...knownLimit(result), agent, busy: false })),
      (error: unknown) =>
        updateAgent(agent, ({ available, connected: was, lost }) => ({
          agent,
          available,
          connected: was,
          busy: false,
          ...(lost ? { lost } : {}),
          error: error instanceof Error ? error.message : String(error),
        })),
    )
  }
  const takeAgents = (list: readonly AgentIntegration[]): void => {
    agents.update((current) =>
      knownAgents(list).map((found) => {
        const shown = current.find((item) => item.agent === found.agent)
        // A change under way reports its own result.
        return shown?.busy ? shown : { ...knownLimit(found), busy: false }
      }),
    )
  }
  const refreshAgents = (options?: { readonly fresh?: boolean }): Promise<void> =>
    track(runner.agents.list(options?.fresh ? { fresh: true } : undefined)).then(
      takeAgents,
      () => {},
    )
  let agentsStream: AsyncIterableIterator<AgentIntegration[]> | undefined
  const followAgents = (): void => {
    if (agentsStream || typeof runner.supports !== "function" || !runner.supports("agents.watch"))
      return
    const changes = runner.agents.watch?.()
    if (!changes) return
    agentsStream = changes
    void consume(changes, (list) => {
      if (agentsStream === changes) takeAgents(list)
    })
  }
  const stopAgents = (): void => {
    const ended = agentsStream
    agentsStream = undefined
    void ended?.return?.()?.catch(() => {})
  }
  // Switches changed here whose answer hasn't come: what another client says of them waits.
  const pending = new Set<string>()
  const pendingWhile = <T>(name: string, work: Promise<T>): Promise<T> => {
    pending.add(name)
    return work.finally(() => pending.delete(name))
  }
  const takes = <T>(
    name: string,
    offered: unknown,
    store: { update: (next: () => T) => void },
    value: T,
  ) => {
    if (offered !== undefined && !pending.has(name)) store.update(() => value)
  }
  const take = (settings: RunnerSettingsState): void => {
    takes("transcripts", kept, transcripts, settings.transcripts)
    takes(
      "hibernateAfterMinutes",
      hibernateAfterMinutes,
      hibernateAfter,
      settings.hibernateAfterMinutes ?? defaultHibernateMinutes,
    )
    takes("agentMode", howAgentsWork, agentMode, settings.agentMode)
    takes("computerUse", computerOn, computerUse, settings.computerUse === true)
    takes("shippingGate", gated, shippingGate, settings.shippingGate)
    takes("worktrees", allowed, worktrees, settings.worktrees)
    takes("nova", novaOn, nova, settings.nova === true)
    takes("tourHelp", helpOn, tourHelp, settings.tourHelp === true)
    // Where its download stands is the runner's alone to tell, whatever this client switched.
    novaFetch.update(() => knownFetch(settings.novaFetch))
    takes("murmur", murmurOn, murmurSwitch, settings.murmur === true)
    takes("keepMain", keepOn, keepMain, settings.keepMain !== false)
    takes("shell", picked, shell, settings.shell ?? "system")
    // Which shells are installed is the runner's alone to tell, whatever this client picked.
    if (installed !== undefined && settings.shells !== undefined)
      shells.update(() => settings.shells!)
    // Welcomed on another device: the first-run choice is made.
    if (welcomed !== undefined && settings.welcomed) welcome.update(() => false)
  }
  return {
    take,
    followAgents,
    stopAgents,
    novaDownload: novaFetch,
    ...(kept !== undefined
      ? {
          transcripts: {
            enabled: transcripts,
            available: transcriptsAvailable ?? true,
            set: (enabled) => {
              const before = transcripts.getSnapshot()
              transcripts.update(() => enabled)
              // Unsaved, the switch shows what the runner still does.
              void track(
                pendingWhile("transcripts", runner.settings.set({ transcripts: enabled })),
              ).catch(() => transcripts.update(() => before))
            },
          },
        }
      : {}),
    ...(hibernateAfterMinutes !== undefined
      ? {
          hibernation: {
            after: hibernateAfter,
            set: (minutes) => {
              const before = hibernateAfter.getSnapshot()
              hibernateAfter.update(() => minutes)
              // Unsaved, the choice shows what the runner still does.
              void track(
                pendingWhile(
                  "hibernateAfterMinutes",
                  runner.settings.set({ hibernateAfterMinutes: minutes }),
                ),
              ).catch(() => hibernateAfter.update(() => before))
            },
          },
        }
      : {}),
    ...(computerOn !== undefined && {
      computerUse: {
        enabled: computerUse,
        set: (enabled) => {
          const before = computerUse.getSnapshot()
          computerUse.update(() => enabled)
          void track(
            pendingWhile("computerUse", runner.settings.set({ computerUse: enabled })),
          ).catch(() => computerUse.update(() => before))
        },
      },
    }),
    ...(gated !== undefined
      ? {
          shippingGate: {
            enabled: shippingGate,
            set: (enabled) => {
              const before = shippingGate.getSnapshot()
              shippingGate.update(() => enabled)
              // Unsaved, the switch shows what the runner still does.
              void track(
                pendingWhile("shippingGate", runner.settings.set({ shippingGate: enabled })),
              ).catch(() => shippingGate.update(() => before))
            },
          },
        }
      : {}),
    ...(howAgentsWork !== undefined
      ? {
          agentMode: {
            mode: agentMode,
            set: (mode) => {
              const before = agentMode.getSnapshot()
              agentMode.update(() => mode)
              // Unsaved, the choice shows what the runner still does.
              void track(pendingWhile("agentMode", runner.settings.set({ agentMode: mode }))).catch(
                () => agentMode.update(() => before),
              )
            },
          },
        }
      : {}),
    ...(allowed !== undefined
      ? {
          worktrees: {
            enabled: worktrees,
            set: (enabled) => {
              const before = worktrees.getSnapshot()
              worktrees.update(() => enabled)
              // Unsaved, the switch shows what the runner still does.
              void track(
                pendingWhile("worktrees", runner.settings.set({ worktrees: enabled })),
              ).catch(() => worktrees.update(() => before))
            },
          },
        }
      : {}),
    ...(novaOn !== undefined
      ? {
          nova: {
            enabled: nova,
            fetch: novaFetch,
            set: (enabled) => {
              const before = nova.getSnapshot()
              nova.update(() => enabled)
              // Unsaved, the switch shows what the runner still does.
              void track(pendingWhile("nova", runner.settings.set({ nova: enabled }))).catch(() =>
                nova.update(() => before),
              )
            },
          },
        }
      : {}),
    ...(helpOn !== undefined
      ? {
          tourHelp: {
            enabled: tourHelp,
            set: (enabled) => {
              const before = tourHelp.getSnapshot()
              tourHelp.update(() => enabled)
              // Unsaved, the switch shows what the runner still does.
              void track(
                pendingWhile("tourHelp", runner.settings.set({ tourHelp: enabled })),
              ).catch(() => tourHelp.update(() => before))
            },
          },
        }
      : {}),
    ...(keepOn !== undefined
      ? {
          keepMain: {
            enabled: keepMain,
            set: (enabled) => {
              const before = keepMain.getSnapshot()
              keepMain.update(() => enabled)
              // Unsaved, the switch shows what the runner still does.
              void track(
                pendingWhile("keepMain", runner.settings.set({ keepMain: enabled })),
              ).catch(() => keepMain.update(() => before))
            },
          },
        }
      : {}),
    ...(picked !== undefined && installed !== undefined
      ? {
          terminalShell: {
            shell,
            shells,
            set: (next) => {
              const before = shell.getSnapshot()
              shell.update(() => next)
              // Unsaved, the choice shows what the runner still starts.
              void track(pendingWhile("shell", runner.settings.set({ shell: next }))).catch(() =>
                shell.update(() => before),
              )
            },
          },
        }
      : {}),
    ...(murmurOn !== undefined
      ? {
          murmurSwitch: {
            enabled: murmurSwitch,
            set: (enabled) => {
              const before = murmurSwitch.getSnapshot()
              murmurSwitch.update(() => enabled)
              // Unsaved, the switch shows what the runner still does.
              void track(pendingWhile("murmur", runner.settings.set({ murmur: enabled }))).catch(
                () => murmurSwitch.update(() => before),
              )
            },
          },
        }
      : {}),
    ...(forgeStates !== undefined && runner.forges
      ? { forges: { state: forges, set: switchForge, refresh: refreshForges } }
      : {}),
    ...(integrations !== undefined
      ? {
          agents: {
            state: agents,
            set: connectAgent,
            refresh: refreshAgents,
            welcome,
            finishWelcome: () => {
              welcome.update(() => false)
              void track(runner.settings.set({ welcomed: true })).catch(() => {})
            },
          },
        }
      : {}),
  }
}

import type { Conversations } from "@novadeck/core/conversation"
import { entryKey, type Inbox, type InboxBinding } from "@novadeck/core/inbox"
import type { Companions } from "@novadeck/core/items"
import type { Messages } from "@novadeck/core/messages"
import type { Backend, BackendAction, BackendSink } from "@novadeck/core/port"
import type { ProjectSeed, WorkspaceSeed } from "@novadeck/core/seed"
import type { Store } from "@novadeck/core/store"
import type {
  TerminalMetadata,
  Workspace,
  WorkspaceSession,
  WorkspaceTarget,
} from "@novadeck/core/types"
import type { Works } from "@novadeck/core/works"

import { trimmed, type RunnerBackend } from "../backend"
import type { ProjectArrangement } from "../sessions/projects-feed"
import {
  mergeApprovals,
  mergeBoot,
  mergeBusy,
  mergeFiles,
  mergeHistory,
  mergeInbox,
  mergeMade,
  mergeMessages,
  mergeOrder,
  mergeSeeds,
  mergeStores,
  mergeTelemetry,
  mergeTurns,
  mergeWorks,
  mergedStore,
  sum,
  worstConnection,
} from "./merge"
import {
  decodeArrangement,
  encodeArrangement,
  personOrder,
  preferencesFanOut,
  projectsOrderKey,
  settingsFanOut,
} from "./person"
import { actionProject, projectArrangement, projectWorkspace, type Owns } from "./projection"
import { createRoute } from "./routes"

// One backend over several runners' backends (slices), as architecture/multi-runner-frontend.md
// lays out (2, "Where each call goes"): a call goes to the runner that owns what it names, by
// the project, the terminal's project, or the runner that reported the id; a merged view is the
// union of the slices' own, the own runner's first. What belongs to the whole app (settings,
// preferences, the desktop's own services) is the own runner's. Over one slice every call
// reaches that slice and every store is its own: production ships so.

export type RunnerSlice = {
  // The runner's id: its terminals' machine (TerminalMetadata.machine), where it isn't this one.
  readonly id: string
  // What the log calls it.
  readonly name: string
  readonly runner: RunnerBackend
}

type Fn = (...args: never[]) => unknown

// The slice's terminals, each saying it runs on the slice's machine. The own runner's run here:
// they say nothing.
const onMachine = (terminal: TerminalMetadata, machine: string | undefined): TerminalMetadata =>
  machine === undefined || terminal.machine !== undefined ? terminal : { ...terminal, machine }

const projectSeedOnMachine = (project: ProjectSeed, machine: string): ProjectSeed => ({
  ...project,
  sessions: project.sessions.map((session) => ({
    ...session,
    terminals: session.terminals.map((terminal) => onMachine(terminal, machine)),
  })),
})

const seedOnMachine = (seed: WorkspaceSeed, machine: string | undefined): WorkspaceSeed =>
  machine === undefined
    ? seed
    : { ...seed, projects: seed.projects.map((project) => projectSeedOnMachine(project, machine)) }

const sessionOnMachine = (session: WorkspaceSession, machine: string): WorkspaceSession => ({
  ...session,
  state: {
    ...session.state,
    roster: {
      ...session.state.roster,
      terminals: session.state.roster.terminals.map((terminal) => onMachine(terminal, machine)),
    },
  },
})

// What a slice reports, its terminals on its machine: those it adds or moves, and those of a
// session or project it lays in whole.
const actionOnMachine = (action: BackendAction, machine: string | undefined): BackendAction => {
  if (machine === undefined) return action
  switch (action.type) {
    case "terminal/add":
    case "terminal/move":
      return { ...action, terminal: onMachine(action.terminal, machine) }
    case "session/arrived":
      return { ...action, session: sessionOnMachine(action.session, machine) }
    case "project/sync":
      return {
        ...action,
        project: {
          ...action.project,
          history: action.project.history.map((session) => sessionOnMachine(session, machine)),
        },
      }
    default:
      return action
  }
}

// A workspace store as a slice sees it: its own projects alone, worked out again as the
// workspace, or which runner owns which project (`version`), changes.
const projectedStore = (
  workspace: Store<Workspace>,
  owns: Owns,
  version: () => number,
): Store<Workspace> => {
  let seen: Workspace | undefined
  let seenVersion = -1
  let projected: Workspace
  return {
    getSnapshot: () => {
      const snapshot = workspace.getSnapshot()
      if (snapshot !== seen || version() !== seenVersion) {
        seen = snapshot
        seenVersion = version()
        projected = projectWorkspace(snapshot, [], owns).workspace
      }
      return projected
    },
    subscribe: workspace.subscribe,
  }
}

// A member every slice has the same way, from the own runner's, each call sent where `to` says
// by its first argument; the `keep` members, and values, stay the own runner's. A call some
// runner lacks (one older than the rest) is left out, as a backend without it leaves it out.
const routed =
  <First>(to: (first: First) => Backend, backends: readonly Backend[]) =>
  <T extends object>(
    ownMember: T,
    member: (backend: Backend) => T | undefined,
    keep: readonly string[] = [],
  ): T =>
    Object.fromEntries(
      Object.entries(ownMember)
        .filter(
          ([name, value]) =>
            typeof value !== "function" ||
            keep.includes(name) ||
            backends.every((backend) => typeof member(backend)?.[name as keyof T] === "function"),
        )
        .map(([name, value]) =>
          typeof value !== "function" || keep.includes(name)
            ? [name, value]
            : [
                name,
                (first: First, ...rest: never[]) =>
                  (member(to(first))?.[name as keyof T] as Fn | undefined)?.(
                    first as never,
                    ...rest,
                  ),
              ],
        ),
    ) as T

// Each backend with the ids it holds, for a call that takes several.
const split = <Id>(ids: readonly Id[], of: (id: Id) => Backend): Map<Backend, Id[]> => {
  const by = new Map<Backend, Id[]>()
  for (const id of ids) {
    const backend = of(id)
    by.set(backend, [...(by.get(backend) ?? []), id])
  }
  return by
}

// Whether a backend's Inbox lists the entry.
const holdsEntry =
  (id: string) =>
  (backend: Backend): boolean =>
    backend.inbox?.state.getSnapshot().items.some((entry) => entry.id === id) === true

// The entry an Inbox order's key (`entryKey`, `id@at`) is of.
const entryOf = (key: string): string => key.slice(0, key.lastIndexOf("@"))

export const compositeBackend = (
  slices: readonly [RunnerSlice, ...RunnerSlice[]],
): RunnerBackend => {
  const [own] = slices
  const alone = slices.length === 1
  const backends = slices.map((slice) => slice.runner.backend)
  const ownBackend = own.runner.backend
  const projects = createRoute<RunnerSlice>("project", own, (slice) => slice.name)
  for (const slice of slices)
    for (const project of slice.runner.backend.seed.projects) projects.note(project.id, slice)
  // The slice whose project it is; one no slice reported (a project the person just made) is
  // the own runner's.
  const owner = (projectId: string): RunnerSlice => projects.of(projectId) ?? own
  const ownerOf = (target: WorkspaceTarget): Backend => owner(target.projectId).runner.backend
  const owns =
    (slice: RunnerSlice): Owns =>
    (projectId) =>
      owner(projectId) === slice
  // The machine a slice's terminals run on: none for the own runner's.
  const machineOf = (slice: RunnerSlice): string | undefined =>
    slice === own ? undefined : slice.id
  // The first slice, the own runner's first, whose `holds` says it has the id; the own runner's
  // where none does.
  const holder = (holds: (backend: Backend) => boolean): Backend =>
    backends.find((backend) => holds(backend)) ?? ownBackend
  // The slices that have a member, with it.
  const having = <M>(member: (backend: Backend) => M | undefined): M[] =>
    backends.map(member).filter((each): each is NonNullable<M> => each !== undefined)

  // The person's preferences and settings, the same on every runner (runners/person.ts).
  const person = alone ? undefined : preferencesFanOut(slices.map((slice) => slice.runner.person))
  // They listen to what each slice's own streams tell, and live as long as the slices do.
  if (!alone) {
    settingsFanOut(slices.map((slice) => slice.runner.person))
    for (const slice of slices) slice.runner.person?.stamp?.()
  }
  // Each runner's own `set` for a change of the person's: every runner keeps it as theirs.
  const everyRunner =
    <T>(member: (backend: Backend) => ((value: T) => void) | undefined) =>
    (value: T): void => {
      for (const each of backends) member(each)?.(value)
    }

  const seed = alone
    ? ownBackend.seed
    : mergeSeeds(slices.map((slice) => seedOnMachine(slice.runner.backend.seed, machineOf(slice))))

  const commit: Backend["commit"] = (workspace, actions) => {
    for (const slice of slices) {
      const part = projectWorkspace(workspace, actions, owns(slice))
      slice.runner.backend.commit(part.workspace, part.actions)
    }
    for (const action of actions)
      if (action.type === "project/remove" && owner(action.projectId) !== own)
        projects.forget(action.projectId)
  }

  const start = (sink: BackendSink): (() => void) => {
    const stops = slices.map((slice) =>
      slice.runner.backend.start?.({
        dispatch: (actions) => {
          for (const action of actions)
            if (action.type === "project/sync") projects.note(action.project.id, slice)
          const told = actions
            // A slice tells only of its own projects; another's word on them is dropped, as a
            // project another runner lists too whose own runner's copy stands.
            .filter((action) => {
              const projectId = actionProject(action)
              return projectId === undefined || owner(projectId) === slice
            })
            .map((action) => actionOnMachine(action, machineOf(slice)))
          const same =
            told.length === actions.length &&
            told.every((action, index) => action === actions[index])
          if (same) sink.dispatch(actions)
          else if (told.length) sink.dispatch(told)
          for (const action of actions)
            if (
              action.type === "project/gone" &&
              owner(action.projectId) === slice &&
              slice !== own
            )
              projects.forget(action.projectId)
        },
        open: sink.open,
      }),
    )
    // A runner that comes back, or later, pauses as the person last asked.
    const rejoins = alone
      ? []
      : backends.map((backend) => {
          let was = backend.connection?.getSnapshot()
          return backend.connection?.subscribe(() => {
            const state = backend.connection!.getSnapshot()
            const back = state === "connected" && was !== "connected"
            was = state
            if (!back || wantedPause === undefined) return
            if (backend.messages?.state.getSnapshot().paused !== wantedPause)
              backend.messages?.pause(wantedPause)
          })
        })
    return () => {
      for (const stop of stops) stop?.()
      for (const stop of rejoins) stop?.()
    }
  }

  const telemetry: Backend["telemetry"] = alone
    ? ownBackend.telemetry
    : {
        ...mergedStore(
          backends.map((backend) => backend.telemetry),
          mergeTelemetry,
        ),
        entry: (key) => {
          const projectId = key.context.split("/")[0] ?? ""
          return owner(projectId).runner.backend.telemetry.entry(key)
        },
      }

  // Calls whose first argument is a target or terminal key, or a project's id.
  const byTarget = routed<WorkspaceTarget>(ownerOf, backends)
  const byProject = routed<string>((projectId) => owner(projectId).runner.backend, backends)

  const companions: Companions | undefined =
    ownBackend.companions &&
    // A page's picture, phone frame and zoom are the desktop's, not a runner's.
    byTarget(ownBackend.companions, (backend) => backend.companions, ["picture", "phone", "zoom"])

  const conversations: Conversations | undefined =
    ownBackend.conversations &&
    byTarget(ownBackend.conversations, (backend) => backend.conversations, ["refused"])

  const messagesOf = (thread: string): Messages | undefined =>
    holder((backend) => {
      const state = backend.messages?.state.getSnapshot()
      return (
        state !== undefined &&
        (thread in state.releasing ||
          thread in state.failed ||
          Object.values(state.terminals).some((terminal) =>
            terminal.threads.some((each) => each.id === thread),
          ))
      )
    }).messages
  // Whether the person last paused messages: every runner keeps it, one that comes back
  // differing takes it again (`start`).
  let wantedPause: boolean | undefined
  const messages: Messages | undefined = ownBackend.messages && {
    ...ownBackend.messages,
    state: mergeStores(
      having((backend) => backend.messages?.state),
      mergeMessages,
    ),
    pause: (paused) => {
      wantedPause = paused
      for (const each of having((backend) => backend.messages)) each.pause(paused)
    },
    release: (thread) => messagesOf(thread)?.release(thread),
    stop: (thread) => messagesOf(thread)?.stop(thread),
    ...(ownBackend.messages.waits && {
      waits: (key, waits) => ownerOf(key).messages?.waits?.(key, waits) ?? false,
    }),
  }

  const inboxOf = (id: string): Inbox | undefined => holder(holdsEntry(id)).inbox
  const ownInbox = ownBackend.inbox
  const inbox: Inbox | undefined = ownInbox && {
    ...ownInbox,
    state: mergeStores(
      having((backend) => backend.inbox?.state),
      mergeInbox,
    ),
    ...(ownInbox.bind && {
      bind: (binding: InboxBinding) => {
        const stops = slices.map((slice) =>
          slice.runner.backend.inbox?.bind?.(
            alone
              ? binding
              : { workspace: projectedStore(binding.workspace, owns(slice), projects.version) },
          ),
        )
        return () => {
          for (const stop of stops) stop?.()
        }
      },
    }),
    answer: (id, answer) => inboxOf(id)?.answer(id, answer),
    see: (id) => inboxOf(id)?.see(id),
    ...(ownInbox.read && {
      read: (ids) => {
        for (const [backend, mine] of split(ids, (id) => holder(holdsEntry(id))))
          backend.inbox?.read?.(mine)
      },
    }),
    ...(ownInbox.dismiss && { dismiss: (id) => inboxOf(id)?.dismiss?.(id) }),
    ...(ownInbox.snooze && { snooze: (id, on) => inboxOf(id)?.snooze?.(id, on) }),
    // The order is the person's, kept whole by every runner as their other settings are
    // (`settingsFanOut`): the own runner's copy is it.
    ...(ownInbox.order && { order: ownInbox.order }),
    ...(ownInbox.arrange && {
      arrange: (keys) => {
        if (alone) return ownInbox.arrange!(keys)
        const listed = new Set(
          backends.flatMap(
            (backend) => backend.inbox?.state.getSnapshot().items.map(entryKey) ?? [],
          ),
        )
        const kept = trimmed(keys, listed)
        for (const slice of slices)
          if (slice.runner.person?.arrangeInbox) slice.runner.person.arrangeInbox(kept)
          else
            // A runner without it keeps its own entries' order alone.
            slice.runner.backend.inbox?.arrange?.(
              kept.filter((key) => holdsEntry(entryOf(key))(slice.runner.backend)),
            )
      },
    }),
    ...(ownInbox.turns && {
      turns: mergeStores(
        having((backend) => backend.inbox?.turns),
        mergeTurns,
      ),
    }),
    ...(ownInbox.readFinishes && {
      readFinishes: (finishes) => {
        for (const [backend, mine] of split(finishes, ({ context }) =>
          ownerOf({ projectId: context.split("/")[0] ?? "", workspaceSessionId: "" }),
        ))
          backend.inbox?.readFinishes?.(mine)
      },
    }),
  }

  const history: Backend["history"] = ownBackend.history && {
    ...ownBackend.history,
    state: mergeStores(
      having((backend) => backend.history?.state),
      mergeHistory,
    ),
    list: (projectId) =>
      (owner(projectId).runner.backend.history ?? ownBackend.history!).list(projectId),
  }

  const historyRow = (id: string): Backend =>
    holder(
      (backend) => backend.history?.state.getSnapshot().rows.some((row) => row.id === id) === true,
    )

  const newTerminal: Backend["newTerminal"] = (input) => {
    // A History row restores on the runner that kept it; anything else opens in its project's.
    const slice =
      input.closed === undefined
        ? owner(input.target.projectId)
        : (slices.find((each) => each.runner.backend === historyRow(input.closed!)) ?? own)
    return onMachine(slice.runner.backend.newTerminal(input), machineOf(slice))
  }

  const approvals: Backend["approvals"] = ownBackend.approvals && {
    pending: mergeStores(
      having((backend) => backend.approvals?.pending),
      mergeApprovals,
    ),
    answer: (requestId, approved) =>
      holder(
        (backend) =>
          backend.approvals?.pending
            .getSnapshot()
            .some((approval) => approval.requestId === requestId) === true,
      ).approvals?.answer(requestId, approved),
  }

  const files: Backend["files"] = ownBackend.files && {
    ...byProject(ownBackend.files, (backend) => backend.files),
    state: mergeStores(
      having((backend) => backend.files?.state),
      mergeFiles,
    ),
  }

  const worksOf = (root: string): Works | undefined =>
    holder(
      (backend) =>
        backend.works?.state.getSnapshot().works.some((work) => work.root === root) === true,
    ).works
  const ownWorks = ownBackend.works
  const works: Works | undefined = ownWorks && {
    state: mergeStores(
      having((backend) => backend.works?.state),
      mergeWorks,
    ),
    ...(ownWorks.made && {
      made: mergeStores(
        having((backend) => backend.works?.made),
        mergeMade,
      ),
    }),
    watch: () => {
      const releases = having((backend) => backend.works).map((each) => each.watch())
      return () => {
        for (const release of releases) release()
      }
    },
    look: (root) => worksOf(root)?.look(root),
    show: (root, terminalId) => worksOf(root)?.show(root, terminalId) ?? Promise.resolve(null),
    close: (root, force) => (worksOf(root) ?? ownWorks).close(root, force),
    ...(ownWorks.fetch && {
      fetch: (projectId) =>
        owner(projectId).runner.backend.works?.fetch?.(projectId) ?? Promise.resolve(),
    }),
    ...(ownWorks.origins && {
      origins: (projectId) =>
        owner(projectId).runner.backend.works?.origins?.(projectId) ?? Promise.resolve([]),
    }),
    preview: (projectId, path) =>
      (owner(projectId).runner.backend.works ?? ownWorks).preview(projectId, path),
  }

  const arrangedBy: Backend["arranged"] =
    ownBackend.arranged &&
    (alone
      ? ownBackend.arranged
      : (listener) => {
          const told = new Map<number, ProjectArrangement>()
          // The runners' orders, merged, under the person's (`projects-order`) where kept.
          const tell = (): void => {
            if (told.size === 0) return
            const each = [...told.entries()].toSorted(([a], [b]) => a - b).map(([, at]) => at)
            listener(
              personOrder(decodeArrangement(person?.value(projectsOrderKey)), {
                order: mergeOrder(each.map((at) => at.order)),
                pinned: mergeOrder(each.map((at) => at.pinned)),
              }),
            )
          }
          let kept = person?.value(projectsOrderKey)
          const stopPerson = person?.onChange(() => {
            const now = person.value(projectsOrderKey)
            if (now === kept) return
            kept = now
            tell()
          })
          const stops = backends.map((backend, index) =>
            backend.arranged?.((arrangement) => {
              told.set(index, arrangement)
              tell()
            }),
          )
          return () => {
            stopPerson?.()
            for (const stop of stops) stop?.()
          }
        })

  const arrange: Backend["arrange"] =
    ownBackend.arrange &&
    (alone
      ? ownBackend.arrange
      : async (arrangement) => {
          person?.preferences.set(projectsOrderKey, encodeArrangement(arrangement))
          await Promise.all(
            slices.map((slice) =>
              slice.runner.backend.arrange?.(projectArrangement(arrangement, owns(slice))),
            ),
          )
        })

  const busyTerminals: Backend["busyTerminals"] =
    ownBackend.busyTerminals &&
    (async (options) =>
      mergeBusy(
        await Promise.all(
          backends.map((backend) => backend.busyTerminals?.(options) ?? Promise.resolve(undefined)),
        ),
      ))

  const backend: Backend = {
    // The whole app's: settings, preferences, the desktop's services, voice, the tour.
    ...ownBackend,
    seed,
    newTerminal,
    commit,
    mountTerminal: (element, key, props) => ownerOf(key).mountTerminal(element, key, props),
    setFont: (font) => {
      for (const each of backends) each.setFont(font)
    },
    telemetry,
    ...(ownBackend.typeInto && {
      typeInto: (key, text) => ownerOf(key).typeInto?.(key, text) ?? false,
    }),
    ...(ownBackend.observing && {
      observing: (key) => ownerOf(key).observing?.(key) ?? false,
    }),
    ...(ownBackend.takeControl && {
      takeControl: (key, options) => ownerOf(key).takeControl?.(key, options) ?? Promise.resolve(),
    }),
    // Every runner learns which terminal and project the person uses here: one not its own is
    // not an error (the contract), and tells it this client was used last.
    ...(ownBackend.activeTerminal && {
      activeTerminal: (terminalId, again) => {
        for (const each of backends) each.activeTerminal?.(terminalId, again)
      },
    }),
    ...(ownBackend.showingProject && {
      showingProject: (projectId, others) => {
        for (const each of backends) each.showingProject?.(projectId, others)
      },
    }),
    ...(ownBackend.syncProject && {
      syncProject: async (projectId) => {
        const slice = owner(projectId)
        const project = await slice.runner.backend.syncProject?.(projectId)
        const machine = machineOf(slice)
        return project && machine !== undefined ? projectSeedOnMachine(project, machine) : project
      },
    }),
    start,
    ...(companions && { companions }),
    ...(messages && { messages }),
    ...(conversations && { conversations }),
    ...(inbox && { inbox }),
    ...(arrangedBy && { arranged: arrangedBy }),
    ...(arrange && { arrange }),
    ...(approvals && { approvals }),
    ...(ownBackend.releaseLead && {
      releaseLead: (key) => ownerOf(key).releaseLead?.(key),
    }),
    ...(files && { files }),
    ...(history && { history }),
    ...(ownBackend.moveTerminal && {
      // Within one runner only: a terminal moves between its own project's sessions.
      moveTerminal: (key, sessionId, undo) => ownerOf(key).moveTerminal!(key, sessionId, undo),
    }),
    ...(works && { works }),
    ...(ownBackend.resetTitle && {
      resetTitle: (key) => ownerOf(key).resetTitle?.(key),
    }),
    ...(busyTerminals && { busyTerminals }),
    ...(ownBackend.connection && {
      connection: mergeStores(
        having((each) => each.connection),
        worstConnection,
      ),
    }),
    ...(ownBackend.crashLoop && {
      crashLoop: {
        crashes: mergeStores(
          having((each) => each.crashLoop?.crashes),
          sum,
        ),
        retry: () => {
          for (const each of having((slice) => slice.crashLoop)) each.retry()
        },
      },
    }),
    ...(ownBackend.boot && {
      boot: mergeStores(
        having((each) => each.boot),
        mergeBoot,
      ),
    }),
    // The person's settings: every runner keeps each change as theirs, and their copies are
    // kept the same (runners/person.ts); the own runner's shows.
    ...(person && { preferences: person.preferences }),
    ...(!alone &&
      ownBackend.agentMode && {
        agentMode: {
          ...ownBackend.agentMode,
          set: everyRunner((each) => each.agentMode?.set),
        },
      }),
    ...(!alone &&
      ownBackend.shippingGate && {
        shippingGate: {
          ...ownBackend.shippingGate,
          set: everyRunner((each) => each.shippingGate?.set),
        },
      }),
    ...(!alone &&
      ownBackend.worktrees && {
        worktrees: {
          ...ownBackend.worktrees,
          set: everyRunner((each) => each.worktrees?.set),
        },
      }),
    ...(!alone &&
      ownBackend.agents && {
        agents: {
          ...ownBackend.agents,
          finishWelcome: () => {
            for (const each of backends) each.agents?.finishWelcome()
          },
        },
      }),
  }

  const runnerOf = (projectId: string): RunnerBackend => owner(projectId).runner
  return {
    backend,
    holds: (key) => runnerOf(key.projectId).holds(key),
    restart: (key) => runnerOf(key.projectId).restart(key),
    seen: (key) => runnerOf(key.projectId).seen(key),
    idle: async () => {
      await Promise.all(slices.map((slice) => slice.runner.idle()))
    },
  }
}

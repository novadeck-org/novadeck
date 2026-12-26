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
  growingStore,
  mergeApprovals,
  mergeWakes,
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

// A composite whose slices change after it is made: a machine the desktop app follows joins once
// reached (its slice made `late`) and leaves once the person unlinks it or it ends for good.
export type GrowingBackend = RunnerBackend & {
  // Adds a runner's slice, started at once where the composite has started. One already there by
  // its id is replaced.
  readonly add: (slice: RunnerSlice) => void
  // Removes the slice of runner `id` and stops it; its projects leave the workspace.
  readonly remove: (id: string) => void
  // The slices' runner ids now, the own runner's first.
  readonly ids: () => readonly string[]
  // Tells the page what the backend learned beside its slices, as a machine that can't be
  // reached: at once where started, else once it starts.
  readonly tell: (actions: readonly BackendAction[]) => void
  // The runner whose project it is, by id: undefined for the own runner's.
  readonly projectOf: (projectId: string) => string | undefined
  // Makes the project with this id, about to be added, runner `id`'s: false where there is no
  // slice of it, or its link isn't up (a machine that dropped keeps its slice until it is back,
  // which would then lose the project).
  readonly place: (projectId: string, id: string) => boolean
  // Runner `id`'s backend, where there is a slice of it.
  readonly backendOf: (id: string) => Backend | undefined
}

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

export function compositeBackend(slices: readonly [RunnerSlice, ...RunnerSlice[]]): RunnerBackend
export function compositeBackend(
  slices: readonly [RunnerSlice, ...RunnerSlice[]],
  options: { readonly growing: true; readonly now?: () => number },
): GrowingBackend
export function compositeBackend(
  initial: readonly [RunnerSlice, ...RunnerSlice[]],
  how: { readonly growing?: boolean; readonly now?: () => number } = {},
): RunnerBackend | GrowingBackend {
  const [own] = initial
  const growing = how.growing === true
  const now = how.now ?? Date.now
  // The slices now, the own runner's first; only a growing composite's change.
  const slices: RunnerSlice[] = [...initial]
  // Over one slice that never grows every call reaches it and every store is its own.
  const alone = !growing && slices.length === 1
  const current = (): Backend[] => slices.map((slice) => slice.runner.backend)
  const ownBackend = own.runner.backend
  const projects = createRoute<RunnerSlice>("project", own, (slice) => slice.name)
  for (const slice of slices)
    for (const project of slice.runner.backend.seed.projects) projects.note(project.id, slice)
  // Who hears that the slices changed: the merged stores, which follow the new set.
  const grown = new Set<() => void>()
  const changes = (listener: () => void): (() => void) => {
    grown.add(listener)
    return () => grown.delete(listener)
  }
  const regrown = (): void => {
    for (const listener of Array.from(grown)) listener()
  }
  // A store merged over each slice's `member`, the slices as they are now.
  const merging = <V>(
    member: (backend: Backend) => Store<V> | undefined,
    combine: (values: readonly V[]) => V,
  ): Store<V> =>
    alone
      ? mergeStores(having(member), combine)
      : growingStore(() => having(member), combine, changes)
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
    current().find((backend) => holds(backend)) ?? ownBackend
  // The slices that have a member, with it.
  const having = <M>(member: (backend: Backend) => M | undefined): M[] =>
    current()
      .map(member)
      .filter((each): each is NonNullable<M> => each !== undefined)

  // The person's preferences and settings, the same on every runner (runners/person.ts), the
  // slices' as they join and leave. They listen to what each slice's own streams tell.
  const person = alone ? undefined : preferencesFanOut(slices.map((slice) => slice.runner.person))
  const settings = alone ? undefined : settingsFanOut(slices.map((slice) => slice.runner.person))
  if (!alone) for (const slice of slices) slice.runner.person?.stamp?.()
  // Each runner's own `set` for a change of the person's: every runner keeps it as theirs.
  const everyRunner =
    <T>(member: (backend: Backend) => ((value: T) => void) | undefined) =>
    (value: T): void => {
      for (const each of current()) member(each)?.(value)
    }

  const seed =
    slices.length === 1
      ? ownBackend.seed
      : mergeSeeds(
          slices.map((slice) => seedOnMachine(slice.runner.backend.seed, machineOf(slice))),
        )

  // The page's workspace as last committed, which a slice that joins later is handed first.
  let committed: Workspace | undefined
  const commit: Backend["commit"] = (workspace, actions) => {
    committed = workspace
    for (const slice of slices) {
      const part = projectWorkspace(workspace, actions, owns(slice))
      slice.runner.backend.commit(part.workspace, part.actions)
    }
    for (const action of actions)
      if (action.type === "project/remove" && owner(action.projectId) !== own)
        projects.forget(action.projectId)
  }

  // The page's sink once started, and what stops each slice's start; a slice that joins later
  // starts with the same sink.
  let started: BackendSink | undefined
  const stops = new Map<RunnerSlice, (() => void) | undefined>()
  // Whether the person last paused messages: every runner keeps it, one that comes back, or
  // joins, differing takes it again.
  let wantedPause: boolean | undefined
  const pauseAsAsked = (backend: Backend): void => {
    if (wantedPause === undefined) return
    if (backend.messages?.state.getSnapshot().paused !== wantedPause)
      backend.messages?.pause(wantedPause)
  }
  // A runner that comes back pauses as the person last asked.
  const rejoins = (backend: Backend): (() => void) | undefined => {
    if (alone) return undefined
    let was = backend.connection?.getSnapshot()
    return backend.connection?.subscribe(() => {
      const state = backend.connection!.getSnapshot()
      const back = state === "connected" && was !== "connected"
      was = state
      if (back) pauseAsAsked(backend)
    })
  }
  const startSlice = (slice: RunnerSlice, sink: BackendSink): void => {
    const rejoined = rejoins(slice.runner.backend)
    const stopped = slice.runner.backend.start?.({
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
          told.length === actions.length && told.every((action, index) => action === actions[index])
        if (same) sink.dispatch(actions)
        else if (told.length) sink.dispatch(told)
        for (const action of actions)
          if (action.type === "project/gone" && owner(action.projectId) === slice && slice !== own)
            projects.forget(action.projectId)
      },
      open: sink.open,
    })
    stops.set(slice, () => {
      stopped?.()
      rejoined?.()
    })
  }
  // What the backend told before the page started, which it hears as it starts.
  let told: BackendAction[] = []
  const tell = (actions: readonly BackendAction[]): void => {
    if (started) started.dispatch([...actions])
    else told.push(...actions)
  }
  const start = (sink: BackendSink): (() => void) => {
    started = sink
    for (const slice of slices) startSlice(slice, sink)
    if (told.length) {
      const early = told
      told = []
      sink.dispatch(early)
    }
    return () => {
      started = undefined
      for (const stop of stops.values()) stop?.()
      stops.clear()
    }
  }

  const telemetry: Backend["telemetry"] = alone
    ? ownBackend.telemetry
    : {
        ...merging((backend) => backend.telemetry, mergeTelemetry),
        entry: (key) => {
          const projectId = key.context.split("/")[0] ?? ""
          return owner(projectId).runner.backend.telemetry.entry(key)
        },
      }

  // Each machine's account limits say which machine's they are, as its terminals do.
  const readingsOn = new WeakMap<RunnerSlice, NonNullable<Backend["accountLimits"]>>()
  const readingsOf = (slice: RunnerSlice): Backend["accountLimits"] => {
    const readings = slice.runner.backend.accountLimits
    const machine = machineOf(slice)
    if (!readings || machine === undefined) return readings
    const held = readingsOn.get(slice)
    if (held) return held
    let seen: ReturnType<typeof readings.getSnapshot> | undefined
    let tagged: ReturnType<typeof readings.getSnapshot> = []
    const store = {
      getSnapshot: () => {
        const snapshot = readings.getSnapshot()
        if (snapshot !== seen) {
          seen = snapshot
          tagged = snapshot.map((reading) => ({ ...reading, machine }))
        }
        return tagged
      },
      subscribe: readings.subscribe,
    }
    readingsOn.set(slice, store)
    return store
  }
  const accountLimits: Backend["accountLimits"] = alone
    ? ownBackend.accountLimits
    : growingStore(
        () => slices.flatMap((slice) => readingsOf(slice) ?? []),
        (lists) => lists.flat(),
        changes,
      )

  // Calls whose first argument is a target or terminal key, or a project's id.
  const byTarget = routed<WorkspaceTarget>(ownerOf, current())
  const byProject = routed<string>((projectId) => owner(projectId).runner.backend, current())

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
  const messages: Messages | undefined = ownBackend.messages && {
    ...ownBackend.messages,
    state: merging((backend) => backend.messages?.state, mergeMessages),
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
  // The Inbox's bindings, each slice bound to each with its own part of the workspace.
  const bindings = new Set<InboxBinding>()
  const bound = new Map<RunnerSlice, Map<InboxBinding, (() => void) | undefined>>()
  const bindSlice = (slice: RunnerSlice, binding: InboxBinding): void => {
    const stop = slice.runner.backend.inbox?.bind?.(
      alone
        ? binding
        : { workspace: projectedStore(binding.workspace, owns(slice), projects.version) },
    )
    bound.set(slice, (bound.get(slice) ?? new Map()).set(binding, stop))
  }
  const unbindSlice = (slice: RunnerSlice, binding: InboxBinding): void => {
    const each = bound.get(slice)
    each?.get(binding)?.()
    each?.delete(binding)
  }
  const ownInbox = ownBackend.inbox
  const inbox: Inbox | undefined = ownInbox && {
    ...ownInbox,
    state: merging((backend) => backend.inbox?.state, mergeInbox),
    ...(ownInbox.bind && {
      bind: (binding: InboxBinding) => {
        bindings.add(binding)
        for (const slice of slices) bindSlice(slice, binding)
        return () => {
          bindings.delete(binding)
          for (const slice of slices) unbindSlice(slice, binding)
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
          current().flatMap(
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
      turns: merging((backend) => backend.inbox?.turns, mergeTurns),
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
    state: merging((backend) => backend.history?.state, mergeHistory),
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
    pending: merging((backend) => backend.approvals?.pending, mergeApprovals),
    answer: (requestId, approved) =>
      holder(
        (backend) =>
          backend.approvals?.pending
            .getSnapshot()
            .some((approval) => approval.requestId === requestId) === true,
      ).approvals?.answer(requestId, approved),
  }

  const wakes: Backend["wakes"] = ownBackend.wakes && {
    pending: merging((backend) => backend.wakes?.pending, mergeWakes),
    // Each machine is told of its own agents, and ignores the rest.
    answer: (terminalIds, wake) => {
      for (const each of having((slice) => slice.wakes)) each.answer(terminalIds, wake)
    },
  }

  const files: Backend["files"] = ownBackend.files && {
    ...byProject(ownBackend.files, (backend) => backend.files),
    state: merging((backend) => backend.files?.state, mergeFiles),
  }

  const worksOf = (root: string): Works | undefined =>
    holder(
      (backend) =>
        backend.works?.state.getSnapshot().works.some((work) => work.root === root) === true,
    ).works
  const ownWorks = ownBackend.works
  // Each watch of the works, with what each slice's watch releases.
  const watching = new Set<Map<RunnerSlice, () => void>>()
  const works: Works | undefined = ownWorks && {
    state: merging((backend) => backend.works?.state, mergeWorks),
    ...(ownWorks.made && {
      made: merging((backend) => backend.works?.made, mergeMade),
    }),
    watch: () => {
      const watch = new Map<RunnerSlice, () => void>()
      for (const slice of slices) {
        const release = slice.runner.backend.works?.watch()
        if (release) watch.set(slice, release)
      }
      watching.add(watch)
      return () => {
        watching.delete(watch)
        for (const release of watch.values()) release()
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
    // Only the project's runner has its terminals, so no other machine holds a close up.
    ...(ownWorks.leaving && {
      leaving: (projectId, terminalIds) =>
        owner(projectId).runner.backend.works?.leaving?.(projectId, terminalIds) ??
        Promise.resolve([]),
    }),
    ...(ownWorks.answerLeaving && {
      answerLeaving: (projectId, left, trash) =>
        owner(projectId).runner.backend.works?.answerLeaving?.(projectId, left, trash) ??
        Promise.resolve(),
    }),
    preview: (projectId, path) =>
      (owner(projectId).runner.backend.works ?? ownWorks).preview(projectId, path),
  }

  // Who follows the projects' arrangement, to follow a slice that joins or stop one that leaves.
  const arrangers = new Set<{
    readonly add: (slice: RunnerSlice) => void
    readonly remove: (slice: RunnerSlice) => void
  }>()
  const arrangedBy: Backend["arranged"] =
    ownBackend.arranged &&
    (alone
      ? ownBackend.arranged
      : (listener) => {
          const arrangements = new Map<RunnerSlice, ProjectArrangement>()
          // The runners' orders, merged, under the person's (`projects-order`) where kept.
          const merged = (): void => {
            const each = slices
              .map((slice) => arrangements.get(slice))
              .filter((at) => at !== undefined)
            if (each.length === 0) return
            listener(
              personOrder(decodeArrangement(person?.value(projectsOrderKey)), {
                order: mergeOrder(each.map((at) => at.order)),
                pinned: mergeOrder(each.map((at) => at.pinned)),
              }),
            )
          }
          let kept = person?.value(projectsOrderKey)
          const stopPerson = person?.onChange(() => {
            const order = person.value(projectsOrderKey)
            if (order === kept) return
            kept = order
            merged()
          })
          const follow = (slice: RunnerSlice): (() => void) | undefined =>
            slice.runner.backend.arranged?.((arrangement) => {
              arrangements.set(slice, arrangement)
              merged()
            })
          const follows = new Map(slices.map((slice) => [slice, follow(slice)]))
          const follower = {
            add: (slice: RunnerSlice) => follows.set(slice, follow(slice)),
            remove: (slice: RunnerSlice) => {
              follows.get(slice)?.()
              follows.delete(slice)
              if (arrangements.delete(slice)) merged()
            },
          }
          arrangers.add(follower)
          return () => {
            stopPerson?.()
            arrangers.delete(follower)
            for (const stop of follows.values()) stop?.()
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
    (async (asked) =>
      mergeBusy(
        await Promise.all(
          current().map((backend) => backend.busyTerminals?.(asked) ?? Promise.resolve(undefined)),
        ),
      ))

  // The font the page set last, which a slice that joins later is given too.
  let lastFont: Parameters<Backend["setFont"]>[0] | undefined
  const backend: Backend = {
    // The whole app's: settings, preferences, the desktop's services, voice, the tour.
    ...ownBackend,
    seed,
    newTerminal,
    commit,
    mountTerminal: (element, key, props) => ownerOf(key).mountTerminal(element, key, props),
    setFont: (font) => {
      lastFont = font
      for (const each of current()) each.setFont(font)
    },
    telemetry,
    ...(accountLimits && { accountLimits }),
    ...(ownBackend.typeInto && {
      typeInto: (key, text) => ownerOf(key).typeInto?.(key, text) ?? false,
    }),
    ...(ownBackend.observing && {
      observing: (key) => ownerOf(key).observing?.(key) ?? false,
    }),
    ...(ownBackend.takeControl && {
      takeControl: (key, control) => ownerOf(key).takeControl?.(key, control) ?? Promise.resolve(),
    }),
    // Every runner learns which terminal and project the person uses here: one not its own is
    // not an error (the contract), and tells it this client was used last.
    ...(ownBackend.activeTerminal && {
      activeTerminal: (terminalId, again) => {
        for (const each of current()) each.activeTerminal?.(terminalId, again)
      },
    }),
    ...(ownBackend.showingProject && {
      showingProject: (projectId, others) => {
        for (const each of current()) each.showingProject?.(projectId, others)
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
    ...(wakes && { wakes }),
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
      connection: merging((each) => each.connection, worstConnection),
    }),
    ...(ownBackend.crashLoop && {
      crashLoop: {
        crashes: merging((each) => each.crashLoop?.crashes, sum),
        retry: () => {
          for (const each of having((slice) => slice.crashLoop)) each.retry()
        },
      },
    }),
    ...(ownBackend.boot && {
      boot: merging((each) => each.boot, mergeBoot),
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
            for (const each of current()) each.agents?.finishWelcome()
          },
        },
      }),
  }

  const runnerOf = (projectId: string): RunnerBackend => owner(projectId).runner
  // Ends a slice's part in the page: its start, Inbox bindings, works watches and arrangement.
  const detach = (slice: RunnerSlice): void => {
    person?.leave(slice.runner.person)
    settings?.leave(slice.runner.person)
    stops.get(slice)?.()
    stops.delete(slice)
    for (const binding of bindings) unbindSlice(slice, binding)
    bound.delete(slice)
    for (const watch of watching) {
      watch.get(slice)?.()
      watch.delete(slice)
    }
    for (const arranger of arrangers) arranger.remove(slice)
  }
  const remove = (id: string): void => {
    const slice = slices.find((each) => each.id === id)
    if (!slice || slice === own) return
    detach(slice)
    slices.splice(slices.indexOf(slice), 1)
    // Its projects leave with it, said as on its machine.
    const gone = projects.held(slice)
    for (const projectId of gone) projects.forget(projectId)
    if (started && gone.length)
      started.dispatch(
        gone.map((projectId) => ({ type: "project/gone", projectId, now: now(), on: slice.name })),
      )
    regrown()
  }
  const add = (slice: RunnerSlice): void => {
    if (slice.id === own.id) return
    const before = slices.find((each) => each.id === slice.id)
    // A machine reached again over a new connection takes its slice's place quietly: only the
    // projects it no longer has go.
    const kept = new Set(slice.runner.backend.seed.projects.map((project) => project.id))
    const dropped = before ? projects.held(before).filter((id) => !kept.has(id)) : []
    if (before) {
      detach(before)
      slices.splice(slices.indexOf(before), 1)
      for (const projectId of projects.held(before)) projects.forget(projectId)
    }
    slices.push(slice)
    for (const project of slice.runner.backend.seed.projects) projects.note(project.id, slice)
    // The person's settings reach it too, and it pauses as they last asked.
    person?.join(slice.runner.person)
    settings?.join(slice.runner.person)
    slice.runner.person?.stamp?.()
    pauseAsAsked(slice.runner.backend)
    if (started && dropped.length)
      started.dispatch(
        dropped.map((projectId) => ({
          type: "project/gone",
          projectId,
          now: now(),
          on: slice.name,
        })),
      )
    if (lastFont !== undefined) slice.runner.backend.setFont(lastFont)
    for (const binding of bindings) bindSlice(slice, binding)
    for (const watch of watching) {
      const release = slice.runner.backend.works?.watch()
      if (release) watch.set(slice, release)
    }
    for (const arranger of arrangers) arranger.add(slice)
    // It joins knowing the page: its part of the workspace, then the page's sink.
    if (committed)
      slice.runner.backend.commit(projectWorkspace(committed, [], owns(slice)).workspace, [])
    if (started) startSlice(slice, started)
    regrown()
  }
  const composite: RunnerBackend = {
    backend,
    holds: (key) => runnerOf(key.projectId).holds(key),
    restart: (key) => runnerOf(key.projectId).restart(key),
    seen: (key) => runnerOf(key.projectId).seen(key),
    idle: async () => {
      await Promise.all(slices.map((slice) => slice.runner.idle()))
    },
  }
  return growing
    ? {
        ...composite,
        add,
        remove,
        tell,
        ids: () => slices.map((slice) => slice.id),
        projectOf: (projectId: string) => machineOf(owner(projectId)),
        place: (projectId: string, id: string) => {
          const slice = slices.find((each) => each.id === id)
          if (slice === undefined) return false
          const link = slice.runner.backend.connection?.getSnapshot()
          if (link !== undefined && link !== "connected") return false
          if (slice !== own) projects.note(projectId, slice)
          return true
        },
        backendOf: (id: string) => slices.find((slice) => slice.id === id)?.runner.backend,
      }
    : composite
}

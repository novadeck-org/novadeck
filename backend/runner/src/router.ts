import { homedir } from "node:os"

import {
  contract,
  poolLinkSince,
  errors as contractErrors,
  type AgentName,
  type HistoryChange,
  type WorkChange,
  type WorkMade,
  type ItemContent,
  type TerminalShells,
  maxClientStateLength,
} from "@novadeck/protocol"
import { poolDeviceInput } from "@novadeck/protocol"
import { TerminalError } from "@novadeck/terminal"
import { TourError } from "@novadeck/tour-runner/errors"
import type { Tour } from "@novadeck/tour-runner/tour"
import { dropUnknownKeys, type SessionContext } from "@novadeck/wire/server"
import { implement, ORPCError, type Router } from "@orpc/server"

import { savePlan } from "./companions/content.js"
import type { CompanionItems } from "./companions/items.js"
import { planSaveFolders } from "./companions/plan-folders.js"
import type { Computer } from "./computer/computer.js"
import type { Devices } from "./devices/devices.js"
import { DomainError } from "./errors.js"
import type { Forges } from "./forges/service.js"
import type { AccountReadings } from "./harnesses/account-limits.js"
import type { Nova } from "./harnesses/nova.js"
import type { Harnesses } from "./harnesses/service.js"
import type { History } from "./history.js"
import type { Host } from "./host.js"
import { idleHost } from "./host.js"
import type { LinkDevices } from "./links/devices.js"
import type { Links } from "./links/links.js"
import type { LinkMessages } from "./links/messages.js"
import type { Listening } from "./listening/listening.js"
import { logs } from "./log.js"
import type { Feedback } from "./messaging/feedback.js"
import type { Murmur } from "./murmur/service.js"
import { noServer, type ServerCalls } from "./server-update/calls.js"
import type { ServerUpdates } from "./server-update/updates.js"
import type { Shipping } from "./shipping/service.js"
import type { ActiveTerminals } from "./terminals/active.js"
import type { ClientWindows } from "./terminals/client-windows.js"
import type { Terminals } from "./terminals/index.js"
import type { SeenTerminals } from "./terminals/seen.js"
import type { Uploads } from "./terminals/uploads.js"
import { noTunnel } from "./tunnel/calls.js"
import type { Pool } from "./tunnel/pool.js"
import type { Tunnel } from "./tunnel/tunnel.js"
import type { Voice } from "./voice/service.js"
import type { Works } from "./works/works.js"
import { listFolder } from "./workspaces/folder.js"
import { keptPreferences } from "./workspaces/preferences.js"
import type { Preferences } from "./workspaces/preferences.js"
import type { Projects } from "./workspaces/projects.js"
import { LatestFeed, SettingsFeed } from "./workspaces/settings-feed.js"
import type { WorkspaceStore } from "./workspaces/store.js"
import type { MainCheckouts } from "./worktrees/main-checkout.js"
import type { MainSync } from "./worktrees/main-sync.js"

const log = logs.for("router")

// Each unknown key told of once per procedure: a newer client sends it on every call.
const told = new Set<string>()

// The wire serves its own handshake; the runner serves the rest of the contract. A newer UI
// may send a field this runner doesn't know: it is dropped before the handler runs, so the
// field must be one an older runner may ignore (dev-docs/backend-api.md, "Versions"). The
// contract's own schemas, which the runner also parses agents' tool arguments with, stay strict.
const { wire: _, ...contracted } = contract
const served = dropUnknownKeys(contracted, (procedure, keys) => {
  const path = procedure.join(".")
  const fresh = keys.filter((key) => !told.has(`${path}:${key}`))
  if (fresh.length === 0) return
  for (const key of fresh) told.add(`${path}:${key}`)
  log.info("rpc.dropped", "A client sent fields this runner doesn't know; they were dropped.", {
    data: { path, keys: fresh.join(",") },
  })
})

/** The runner's failures as the contract's errors, which its clients see. */
export const apiError = (error: unknown): unknown => {
  if (error instanceof DomainError)
    return new ORPCError(error.code, {
      status: contractErrors[error.code].status,
      message: error.message,
      data: error.data ?? (error.reason ? { reason: error.reason } : undefined),
    })
  // The terminal library's codes, and the tour's, are the contract's own, under the same names.
  if (error instanceof TerminalError || error instanceof TourError)
    return new ORPCError(error.code, {
      status: contractErrors[error.code].status,
      message: error.message,
    })
  return error
}

// What `history.watch` reports without a History: nothing is kept, and the stream waits.
const noHistory = {
  list: (_projectId: string) => [],
  watch: (_sessionId: string, signal?: AbortSignal) => noHistoryStream(signal),
}

const noHistoryStream = async function* (signal?: AbortSignal): AsyncGenerator<HistoryChange> {
  yield { type: "synced" }
  if (signal?.aborted) return
  await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve()))
}

const noWorksStream = async function* (signal?: AbortSignal): AsyncGenerator<WorkChange> {
  yield { type: "synced" }
  if (signal?.aborted) return
  await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve()))
}

const noWorksMade = async function* (signal?: AbortSignal): AsyncGenerator<WorkMade> {
  if (signal?.aborted) return
  await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve()))
  yield* [] as WorkMade[]
}

// What the forges report without them: none is offered, and none can be switched on.
const noForges = {
  list: () => Promise.resolve([]),
  set: () => Promise.reject(new DomainError("NOT_FOUND", "No forge is offered.")),
}

// What `works.watch` reports without Works: nothing, and the stream waits.
const noWorks = {
  watch: (_ownerId: string, signal?: AbortSignal) => noWorksStream(signal),
  made: (_ownerId: string, signal?: AbortSignal) => noWorksMade(signal),
  look: () => Promise.reject(new DomainError("NOT_FOUND")),
  show: () => Promise.reject(new DomainError("NOT_FOUND")),
  closeWork: () => Promise.reject(new DomainError("NOT_FOUND")),
  preview: () => Promise.resolve({ main: null, works: [], renames: [] }),
  fetch: () => Promise.resolve(),
  origins: () => [],
  leaving: () => Promise.resolve([]),
  answerLeaving: () => {},
}

// What the Files panel's checkout state is without a worktrees service: nothing to say or move.
const noCheckouts = {
  read: () => Promise.resolve({ behind: null, moved: 0, head: null }),
  update: () => Promise.resolve({ ok: false as const, said: "There is nothing to update." }),
}

// What the Files panel's repositories are without a worktrees service: none to tell of or move.
const noSync = {
  sync: () => Promise.resolve({ repos: [] }),
  seen: () => Promise.resolve(),
  update: () => Promise.resolve({ ok: false as const, said: "There is nothing to update." }),
}

const noTour: Pick<Tour, "prepare" | "brief" | "nudge" | "artist" | "keep"> = {
  prepare: () => Promise.reject(new DomainError("CONFLICT", "No tour is offered.")),
  brief: () => {
    throw new DomainError("CONFLICT", "No tour is offered.")
  },
  nudge: () => {
    throw new DomainError("CONFLICT", "No tour is offered.")
  },
  artist: () => {
    throw new DomainError("CONFLICT", "No tour is offered.")
  },
  keep: () => Promise.reject(new DomainError("CONFLICT", "No tour is offered.")),
}

// What a router without links answers: none, and none can be made.
const noLinks: Pick<
  Links,
  | "list"
  | "watch"
  | "invite"
  | "join"
  | "remove"
  | "rename"
  | "pair"
  | "hello"
  | "dropped"
  | "poolSessionOn"
> = {
  poolSessionOn: () => false,
  list: () => [],
  watch: async function* (signal) {
    yield []
    await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()))
  },
  invite: () => {
    throw new DomainError("CONFLICT", "This runner keeps no links.")
  },
  join: () => Promise.reject(new DomainError("CONFLICT", "This runner keeps no links.")),
  remove: () => {
    throw new DomainError("NOT_FOUND", "This runner isn't linked to that machine.")
  },
  rename: () => {
    throw new DomainError("NOT_FOUND", "This runner isn't linked to that machine.")
  },
  pair: () => {
    throw new DomainError("FORBIDDEN", "This runner keeps no links.")
  },
  hello: () => {
    throw new DomainError("FORBIDDEN", "This runner keeps no links.")
  },
  dropped: () => {
    throw new DomainError("FORBIDDEN", "This runner keeps no links.")
  },
}

// What a router without links' messaging answers: nothing to a runner it can't be linked to.
const noLinkMessages: Pick<LinkMessages, "roster" | "postFrom" | "followFrom" | "passedOn"> = {
  // eslint-disable-next-line require-yield -- Refused before anything is told.
  roster: async function* () {
    throw new DomainError("FORBIDDEN", "This runner keeps no links.")
  },
  postFrom: () => {
    throw new DomainError("FORBIDDEN", "This runner keeps no links.")
  },
  // eslint-disable-next-line require-yield -- Refused before anything is told.
  followFrom: async function* () {
    throw new DomainError("FORBIDDEN", "This runner keeps no links.")
  },
  passedOn: () => {
    throw new DomainError("FORBIDDEN", "This runner keeps no links.")
  },
}

// What a router without links answers of the person's frontends: no machine to follow.
const noLinkDevices: Pick<LinkDevices, "credential" | "device" | "names"> = {
  credential: () => Promise.reject(new DomainError("NOT_FOUND", "This runner keeps no links.")),
  device: () => {
    throw new DomainError("FORBIDDEN", "This runner keeps no links.")
  },
  names: () => {
    throw new DomainError("FORBIDDEN", "This runner keeps no links.")
  },
}

// A runner whose listener isn't set from here, as a server's: told as off, and never set.
const serverListener = { settable: false, settings: null, state: "off" } as const
const serverListenerSet =
  "This runner's listener is set where it runs: NOVADECK_PUBLIC_URL, HOST and PORT."

// What a router without devices answers: none, and none can be added.
type RoutedDevices = Pick<
  Devices,
  "mint" | "list" | "revoke" | "invite" | "rename" | "me" | "door" | "watchSignIns" | "readSignIns"
>
const noDevices: RoutedDevices = {
  mint: () => {
    throw new DomainError("CONFLICT", "This runner keeps no devices.")
  },
  list: () => [],
  revoke: () => {
    throw new DomainError("NOT_FOUND", "The runner has no such device.")
  },
  invite: () => {
    throw new DomainError("CONFLICT", "This runner keeps no devices.")
  },
  rename: () => {
    throw new DomainError("NOT_FOUND", "The runner has no such device.")
  },
  me: () => null,
  door: () => ({ reason: "desktop" }),
  watchSignIns: async function* () {
    yield []
  },
  readSignIns: () => {},
}

/**
 * The runner's procedures. Its sessions serve them (`createSessions`): only to authenticated
 * sessions, and mapping their failures with `apiError`.
 */
export const createRouter = (options: {
  store: WorkspaceStore
  terminals: Terminals
  computer: Computer
  feedback: Feedback
  projects: Projects
  /** Where a project made without a folder opens; the person's home folder when omitted. */
  home?: string
  items: CompanionItems
  /** Closed terminals; without it History is empty. */
  history?: History
  /** Each terminal's work against main; without it the Worktrees panel is empty. */
  works?: Works
  /** The projects' own checkouts against their remote's main. */
  checkouts?: Pick<MainCheckouts, "read" | "update">
  /** Every repository of the projects against its origin's main; without it none is told of. */
  mainSync?: Pick<MainSync, "sync" | "seen" | "update">
  agents: Harnesses
  /** Each agent's own account, as its program tells it when asked; without it none is told. */
  accounts?: AccountReadings
  /** The forges pull requests come from; without it none is offered. */
  forges?: Forges
  uploads: Uploads
  voice: Voice
  murmur: Murmur
  /** Whether transcripts can be kept: not once it is known there is no key to seal them with. */
  transcriptsAvailable: () => Promise<boolean>
  /** The shells new terminals can start in here; without it none is told of, and none offered. */
  shells?: () => TerminalShells
  /** Whether the runner is shutting down. */
  closing: () => boolean
  /** Which terminals the people at the clients use; without it, reports of them are ignored. */
  activity?: Pick<ActiveTerminals, "report">
  /** Which project each client shows; without it, reports of it are ignored. */
  clients?: Pick<ClientWindows, "report" | "touch" | "active">
  /** Which terminals the clients have in sight; without it, reports of them are ignored. */
  seen?: Pick<SeenTerminals, "report">
  /** The runner settings were saved. */
  settingsSaved?: () => void
  /** The shipping gate was switched on or off by a settings change. */
  shippingSwitched?: () => void
  /** Nova: where its fetch stands, which settings report, and the tour's offer starts it. */
  nova?: Pick<Nova, "state" | "download" | "follow">
  /** The shipping gate, whose standing permits the person takes back; without it, none stand. */
  shipping?: Pick<Shipping, "takeBack">
  /** Novadeck's tour; without it, starting one is a CONFLICT. */
  tour?: Tour
  /** Whether Nova's free model, which the tour runs on, is there to offer; without it, it is. */
  freeModel?: () => Promise<boolean>
  /** The person's preferences; without it, kept in `store`'s settings. */
  preferences?: Preferences
  /** The devices with credentials of their own; without it there are none, and none can be added. */
  devices?: Devices
  /** The runners this one is linked to; without it there are none, and none can be made. */
  pool?: Pool
  links?: Links
  /** The messages linked runners' agents send each other; without it, none. */
  linkMessages?: Pick<LinkMessages, "roster" | "postFrom" | "followFrom" | "passedOn">
  /** The person's frontends as devices of linked runners; without it, none. */
  linkDevices?: Pick<LinkDevices, "credential" | "device" | "names">
  /**
   * A desktop app's listener for other devices, which its app sets; without it, as a server's,
   * the listener is set where the runner runs and told as off.
   */
  listening?: Listening
  /** The tunnel (`tunnel.*`, revision 46); without it, every call is a CONFLICT (`noTunnel`). */
  tunnel?: Tunnel
  /** A server install's updates (`server.*`, revision 49); without it, none (`noServer`). */
  server?: ServerUpdates
  /**
   * What the app that started the runner hands it and follows of it (`host.*`); without it,
   * no agent ever works, nothing is found, and neither a key nor an end is taken.
   */
  desktop?: boolean
  host?: Host
}): Router<Omit<typeof contract, "wire">, SessionContext> => {
  const { store, terminals, computer, feedback, projects, items, agents, uploads, voice, murmur } =
    options
  const history = options.history ?? noHistory
  const works = options.works ?? noWorks
  const checkouts = options.checkouts ?? noCheckouts
  const mainSync = options.mainSync ?? noSync
  const forges = options.forges ?? noForges
  const tour: Pick<Tour, "prepare" | "brief" | "nudge" | "artist" | "keep"> = options.tour ?? noTour
  const devices: RoutedDevices = options.devices ?? noDevices
  const pool = () => {
    if (!options.pool) throw new DomainError("CONFLICT", "This runner has no shared tunnel.")
    return options.pool
  }
  const links = options.links ?? noLinks
  const tunnel = options.tunnel ?? noTunnel
  const server: ServerCalls = options.server ?? noServer
  const linkMessages = options.linkMessages ?? noLinkMessages
  const host = options.host ?? idleHost()
  const linkDevices = options.linkDevices ?? noLinkDevices
  // A plan's content says whether Novadeck's plugin is installed into its agent, which the
  // companions can't know: it is looked up as the content leaves.
  const withSkill = async (content: ItemContent, agent: AgentName | undefined) =>
    content.state === "ready" && content.content.kind === "plan" && agent !== undefined
      ? { ...content, content: { ...content.content, skill: await agents.connected(agent) } }
      : content
  // The save of each plan under way, which the next waits for.
  const saving = new Map<string, Promise<void>>()
  const api = implement(served).$context<SessionContext>()
  // The projects' and sessions' changes, for clients that share them.
  const { projectFeed, sessionFeed } = projects
  // The person's settings and preferences as they change, for every device they use.
  // Nova's switch only where this runner can fetch it (it has the shell files): a
  // UI offers the row only where the settings report the switch.
  const runnerSettings = async () => {
    const { nova, ...settings } = store.settings.runner()
    const reach = store.tunnel.get()
    const stamp = store.tunnel.metadata()?.enabledAt
    return {
      ...settings,
      transcriptsAvailable: await options.transcriptsAvailable(),
      ...(options.shells && { shells: options.shells() }),
      ...(options.nova && { nova, novaFetch: options.nova.state() }),
      ...(reach && { fromAnywhere: reach.enabled }),
      at: { ...store.settings.personStamps(), ...(stamp !== undefined && { fromAnywhere: stamp }) },
    }
  }
  const settingsFeed = new SettingsFeed(runnerSettings)
  // Tells clients the settings as they are now; a client already told them hears nothing.
  const tellSettings = () =>
    settingsFeed.changed().catch((error: unknown) =>
      log.error("settings.feed-failed", "Novadeck could not tell clients of a change.", {
        err: error,
      }),
    )
  // Where Nova's fetch stands, told as it moves.
  options.nova?.follow(() => void tellSettings())
  store.tunnel.onSettings(() => void tellSettings())
  // Each agent's account limits, told again as its program answers the runner's ask.
  const limitsFeed = new LatestFeed(async () => options.accounts?.list() ?? [])
  options.accounts?.follow(
    () =>
      void limitsFeed.changed().catch((error: unknown) =>
        log.error("agents.limits-feed-failed", "Novadeck could not tell clients of an account.", {
          err: error,
        }),
      ),
  )
  // Where each agent stands, told again as one's connection changes, however it did.
  const agentsFeed = new LatestFeed(() => agents.list())
  agents.follow(
    () =>
      void agentsFeed.changed().catch((error: unknown) =>
        log.error("agents.feed-failed", "Novadeck could not tell clients of an agent's change.", {
          err: error,
        }),
      ),
  )
  const preferences = options.preferences ?? keptPreferences(store.settings)
  const { listening } = options

  return api.router({
    projects: {
      list: api.projects.list.handler(() => projects.list()),
      create: api.projects.create.handler(async ({ input }) => {
        const made = await store.createProject({
          ...input,
          cwd: input.cwd ?? options.home ?? homedir(),
        })
        projectFeed.changed()
        return made
      }),
      rename: api.projects.rename.handler(({ input }) => {
        const renamed = store.renameProject(input)
        projectFeed.changed()
        return renamed
      }),
      arrange: api.projects.arrange.handler(({ input }) =>
        projects.arrange(input.order, input.pinned),
      ),
      remove: api.projects.remove.handler(({ input }) => projects.remove(input.projectId)),
      folder: api.projects.folder.handler(({ input }) => {
        projects.ensureNotRemoving(input.projectId)
        return listFolder(store.project(input.projectId).cwd, input.folder)
      }),
      watch: api.projects.watch.handler(({ signal }) =>
        projectFeed.watch(signal ?? new AbortController().signal),
      ),
      checkout: api.projects.checkout.handler(({ input }) =>
        checkouts.read(store.project(input.projectId).cwd),
      ),
      updateCheckout: api.projects.updateCheckout.handler(({ input }) =>
        options.mainSync || input.path !== undefined
          ? mainSync.update(store.project(input.projectId).cwd, input.path)
          : checkouts.update(store.project(input.projectId).cwd),
      ),
      sync: api.projects.sync.handler(({ input }) =>
        mainSync.sync(store.project(input.projectId).cwd),
      ),
      syncSeen: api.projects.syncSeen.handler(({ input }) =>
        mainSync.seen(store.project(input.projectId).cwd, input.path, input.to),
      ),
    },
    sessions: {
      list: api.sessions.list.handler(({ input }) => projects.sessions(input.projectId)),
      create: api.sessions.create.handler(({ input }) => {
        projects.ensureNotRemoving(input.projectId)
        const made = store.createSession(input)
        sessionFeed.changed(made.id)
        return made
      }),
      rename: api.sessions.rename.handler(({ input }) => {
        const renamed = store.renameSession(input)
        sessionFeed.changed(renamed.id)
        return renamed
      }),
      arrange: api.sessions.arrange.handler(({ input }) => {
        projects.arrangeSessions(input.projectId, input.order)
      }),
      remove: api.sessions.remove.handler(async ({ input }) => {
        await projects.removeSession(input.sessionId)
      }),
      save: api.sessions.save.handler(({ input }) => {
        // Shells exiting during shutdown would otherwise overwrite the last state saved
        // before it with one where nothing runs.
        if (options.closing()) throw new DomainError("CLOSING")
        store.saveSession(input)
        sessionFeed.changed(input.sessionId)
      }),
      change: api.sessions.change.handler(({ input }) => {
        if (options.closing()) throw new DomainError("CLOSING")
        const revision = store.changeSession({
          sessionId: input.sessionId,
          patch: input.patch,
          visitedAt: input.visitedAt,
          maxLength: maxClientStateLength,
        })
        sessionFeed.changed(input.sessionId, { writer: input.writer, base: input.base })
        return { revision }
      }),
      watch: api.sessions.watch.handler(({ signal }) =>
        sessionFeed.watch(signal ?? new AbortController().signal),
      ),
    },
    terminals: {
      list: api.terminals.list.handler(({ input }) => {
        store.session(input.sessionId)
        return terminals.list(input.sessionId)
      }),
      create: api.terminals.create.handler(async ({ input, context }) => {
        const session = store.session(input.sessionId)
        const project = store.project(session.projectId)
        const created = await projects.creatingIn(project.id, session.id, () =>
          terminals.create({ ...input, cwd: input.cwd ?? project.cwd }, context.session.id),
        )
        // The shells installed are read again as one starts, so a picked shell removed meanwhile
        // shows as not installed, and one installed is offered; unchanged settings tell no one.
        if (options.shells) void tellSettings()
        return created
      }),
      requests: api.terminals.requests.handler(({ context, signal }) =>
        terminals.requests(context.session.id, signal),
      ),
      answerRequest: api.terminals.answerRequest.handler(({ input, context }) =>
        terminals.answerRequest(input, context.session.id),
      ),
      approvals: api.terminals.approvals.handler(({ context, signal }) =>
        terminals.approvals(context.session.id, signal),
      ),
      answerApproval: api.terminals.answerApproval.handler(({ input, context }) =>
        terminals.answerApproval(input, context.session.id),
      ),
      wakes: api.terminals.wakes.handler(({ signal }) => terminals.wakes.watch(signal)),
      answerWakes: api.terminals.answerWakes.handler(({ input }) =>
        terminals.wakes.answer(input.terminalIds, input.wake),
      ),
      release: api.terminals.release.handler(({ input }) =>
        terminals.releaseLead(input.terminalId),
      ),
      busy: api.terminals.busy.handler(({ input }) => terminals.busyShells(input?.fresh === true)),
      watch: api.terminals.watch.handler(({ context, signal }) =>
        terminals.watch(context.session.id, signal),
      ),
      attach: api.terminals.attach.handler(({ input, context, signal }) =>
        terminals.attach(
          {
            terminalId: input.terminalId,
            ...(input.afterSequence !== undefined && { afterSequence: input.afterSequence }),
            ...(input.mode !== undefined && { mode: input.mode }),
          },
          context.session.id,
          signal,
        ),
      ),
      take: api.terminals.take.handler(({ input, context }) =>
        terminals.controls.take(input, context.session.id),
      ),
      controls: api.terminals.controls.handler(({ context, signal }) =>
        terminals.controls.follow(context.session.id, signal),
      ),
      active: api.terminals.active.handler(({ input, context }) => {
        options.clients?.active(context.session.id, input.terminalId)
        options.activity?.report(context.session.id, input.terminalId)
      }),
      showing: api.terminals.showing.handler(({ input, context }) =>
        options.clients?.report(context.session.id, input.projectId),
      ),
      seen: api.terminals.seen.handler(({ input, context }) =>
        options.seen?.report(context.session.id, input.terminalIds),
      ),
      write: api.terminals.write.handler(({ input, context }) =>
        terminals.write(input, context.session.id),
      ),
      resize: api.terminals.resize.handler(({ input, context }) =>
        terminals.resize(input, context.session.id),
      ),
      ack: api.terminals.ack.handler(({ input, context }) =>
        terminals.ack(input, context.session.id),
      ),
      upload: api.terminals.upload.handler(async ({ input }) => {
        if (!terminals.place(input.terminalId)) throw new DomainError("TERMINAL_NOT_FOUND")
        return { path: await uploads.save(input) }
      }),
      restart: api.terminals.restart.handler(async ({ input, context }) =>
        terminals.restart(input, context.session.id),
      ),
      move: api.terminals.move.handler(({ input }) => projects.moveTerminal(input)),
      close: api.terminals.close.handler(({ input }) => terminals.close(input)),
      rename: api.terminals.rename.handler(({ input }) => terminals.rename(input)),
      resetTitle: api.terminals.resetTitle.handler(({ input }) => terminals.resetTitle(input)),
    },
    agents: {
      list: api.agents.list.handler(({ input }) => agents.list(input)),
      watch: api.agents.watch.handler(({ signal }) =>
        agentsFeed.watch(signal ?? new AbortController().signal),
      ),
      limits: api.agents.limits.handler(({ signal }) => {
        const until = signal ?? new AbortController().signal
        // The accounts are asked while a client follows them, and by nobody else.
        options.accounts?.followed(until)
        return limitsFeed.watch(until)
      }),
      detail: api.agents.detail.handler(({ input, signal }) =>
        terminals.detail(input.terminalId, signal),
      ),
      slice: api.agents.slice.handler(({ input, signal }) =>
        terminals.slice(input.terminalId, signal, input.screen),
      ),
      transcript: api.agents.transcript.handler(({ input, signal }) =>
        terminals.transcript(input.terminalId, input.actor, signal),
      ),
      transcriptImage: api.agents.transcriptImage.handler(({ input }) =>
        terminals.transcriptImage(input.terminalId, input, (path) => uploads.savedImage(path)),
      ),
      prompt: api.agents.prompt.handler(async ({ input }) => {
        // Only images this runner saved are pasted into an agent's box.
        if (!input.images) return terminals.prompt(input)
        const images = await uploads.checkImages(input.images)
        return terminals.prompt({ ...input, images, files: input.images })
      }),
      keys: api.agents.keys.handler(({ input }) => terminals.keys(input)),
      takeBox: api.agents.takeBox.handler(({ input }) => terminals.takeBox(input.terminalId)),
      putBox: api.agents.putBox.handler(({ input }) => terminals.putBox(input)),
      clearBox: api.agents.clearBox.handler(({ input }) => terminals.clearBox(input)),
      answer: api.agents.answer.handler(({ input, context }) =>
        terminals.answer(input, context.session.id),
      ),
      saveDialog: api.agents.saveDialog.handler(({ input }) => terminals.saveDialog(input)),
      takeBack: api.agents.takeBack.handler(({ input, context }) => {
        if (!options.shipping) return { ended: false }
        const ended = options.shipping.takeBack(input.terminalId, input.permit, context.session.id)
        if (ended === undefined) throw new DomainError("NOT_FOUND", "That terminal isn't open.")
        return { ended }
      }),
      interrupt: api.agents.interrupt.handler(({ input }) => terminals.interrupt(input)),
      set: api.agents.set.handler(async ({ input }) => {
        const result = await agents.set(input.agent, input.connected)
        if (!result.connected) terminals.forgetAgent(input.agent)
        return result
      }),
    },
    forges: {
      list: api.forges.list.handler(({ input }) => forges.list(input)),
      set: api.forges.set.handler(({ input }) => forges.set(input.forge, input.enabled)),
    },
    history: {
      list: api.history.list.handler(({ input }) => history.list(input.projectId)),
      watch: api.history.watch.handler(({ context, signal }) =>
        history.watch(context.session.id, signal),
      ),
    },
    works: {
      watch: api.works.watch.handler(({ context, signal }) =>
        works.watch(context.session.id, signal),
      ),
      made: api.works.made.handler(({ context, signal }) => works.made(context.session.id, signal)),
      look: api.works.look.handler(({ input }) => works.look(input.root)),
      show: api.works.show.handler(({ input }) => works.show(input.root, input.terminalId)),
      preview: api.works.preview.handler(({ input }) => works.preview(input.projectId, input.path)),
      close: api.works.close.handler(({ input }) =>
        works.closeWork(input.root, input.force === true),
      ),
      fetch: api.works.fetch.handler(({ input }) => works.fetch(input.projectId)),
      origins: api.works.origins.handler(({ input }) => works.origins(input.projectId)),
      leaving: api.works.leaving.handler(({ input }) => works.leaving(input.terminalIds)),
      answerLeaving: api.works.answerLeaving.handler(({ input }) =>
        works.answerLeaving(input.answers),
      ),
    },
    companions: {
      list: api.companions.list.handler(({ input }) => {
        store.session(input.sessionId)
        return items.list(input.sessionId)
      }),
      watch: api.companions.watch.handler(({ context, signal }) =>
        items.watch(context.session.id, signal),
      ),
      looks: api.companions.looks.handler(({ context, signal }) =>
        items.followLooks(context.session.id, signal),
      ),
      answerLook: api.companions.answerLook.handler(({ input, context }) =>
        items.answerLook(input, context.session.id),
      ),
      content: api.companions.content.handler(async function* ({ input, signal }) {
        for await (const content of items.content(input.itemId, input.reveal, signal, input.within))
          yield await withSkill(content, store.item(input.itemId)?.plan?.agent)
      }),
      changeFile: api.companions.changeFile.handler(({ input }) => items.changeFile(input)),
      changeRange: api.companions.changeRange.handler(({ input }) => items.changeRange(input)),
      changeRead: api.companions.changeRead.handler(({ input }) => items.changeRead(input)),
      part: api.companions.part.handler(({ input }) => items.part(input)),
      save: api.companions.save.handler(async ({ input }) => {
        const item = store.item(input.itemId)
        if (!item) throw new DomainError("NOT_FOUND", "Item not found")
        // One save of a plan at a time, each judged by the file the one before left.
        const run = async () => {
          const folders = await planSaveFolders(item, {
            projectFolder: (sessionId) => store.project(store.session(sessionId).projectId).cwd,
            place: (terminalId) => terminals.place(terminalId),
            planFolders: (agent) => agents.planFolders(agent),
          })
          const result = await savePlan(item, input.text, input.basedOn, folders)
          if (result.saved) return result
          const skill = item.plan ? await agents.connected(item.plan.agent) : false
          return { ...result, current: { ...result.current, skill } }
        }
        const answer = (saving.get(item.id) ?? Promise.resolve()).then(run, run)
        const turn = answer.then(
          () => {},
          () => {},
        )
        saving.set(item.id, turn)
        void turn.then(() => {
          if (saving.get(item.id) === turn) saving.delete(item.id)
        })
        try {
          return await answer
        } catch (error) {
          // A plan that can't be written is told to the client; anything else is only seen here.
          if (!(error instanceof DomainError))
            log.error("companions.plan-save-failed", "Novadeck could not save a plan", {
              data: { path: item.path ?? null },
              err: error,
            })
          throw error
        }
      }),
      attach: api.companions.attach.handler(({ input }) => items.attach(input)),
      folders: api.companions.folders.handler(({ input }) => items.folders(input)),
      wroteTo: api.companions.wroteTo.handler(({ input }) => items.wroteTo(input)),
      repoint: api.companions.repoint.handler(({ input }) => items.repoint(input)),
      openInProject: api.companions.openInProject.handler(({ input }) =>
        items.openInProject(input),
      ),
      move: api.companions.move.handler(({ input }) => items.move(input.itemId, input.terminalId)),
      undock: api.companions.undock.handler(({ input }) =>
        items.undock(input.itemId, input.windowId),
      ),
      close: api.companions.close.handler(({ input }) => items.close(input.itemId)),
      pageTrouble: api.companions.pageTrouble.handler(({ input }) => items.pageTrouble(input)),
      renameWindow: api.companions.renameWindow.handler(({ input }) =>
        items.renameWindow(input.windowId, input.title),
      ),
      resetWindowTitle: api.companions.resetWindowTitle.handler(({ input }) =>
        items.renameWindow(input.windowId, null),
      ),
    },
    inbox: {
      list: api.inbox.list.handler(() => terminals.inboxEntries()),
      watch: api.inbox.watch.handler(({ signal }) => terminals.watchInbox(signal)),
      answer: api.inbox.answer.handler(({ input }) => terminals.answerAsk(input.id, input.answer)),
      answerQuestions: api.inbox.answerQuestions.handler(({ input }) =>
        terminals.answerAsk(input.id, { type: "questions", answers: input.answers }),
      ),
      read: api.inbox.read.handler(({ input }) => terminals.readTells(input.ids)),
      dismiss: api.inbox.dismiss.handler(({ input }) => terminals.dismissAsk(input.id)),
    },
    feedback: {
      watch: api.feedback.watch.handler(({ signal }) => feedback.watch(signal)),
      settle: api.feedback.settle.handler(({ input }) => feedback.settle(input.id)),
      ask: api.feedback.ask.handler(({ input }) => feedback.ask(input.terminalId, input.hint)),
    },
    messages: {
      list: api.messages.list.handler(({ input }) => terminals.messages(input.terminalId)),
      rings: api.messages.rings.handler(({ input }) =>
        terminals.rings(input.terminalId, input.since),
      ),
      watch: api.messages.watch.handler(({ input, signal }) =>
        terminals.watchMessages(input.terminalId, signal),
      ),
      pause: api.messages.pause.handler(({ input }) => terminals.pauseMessages(input.paused)),
      release: api.messages.release.handler(({ input }) => terminals.releaseThread(input.thread)),
      stop: api.messages.stop.handler(({ input }) => terminals.stopThread(input.thread)),
    },
    voice: {
      watch: api.voice.watch.handler(({ context, signal }) =>
        voice.watch(context.session.id, signal),
      ),
      install: api.voice.install.handler(() => voice.install()),
      cancel: api.voice.cancel.handler(() => voice.cancel()),
      uninstall: api.voice.uninstall.handler(() => voice.uninstall()),
      set: api.voice.set.handler(({ input }) => voice.set(input)),
      record: api.voice.record.handler(({ input, context }) =>
        voice.record(context.session.id, input.clipId, input.offset, input.data),
      ),
      transcribe: api.voice.transcribe.handler(({ input, context }) =>
        voice.transcribe(context.session.id, input.clipId, input.terminalId),
      ),
      discard: api.voice.discard.handler(({ input, context }) =>
        voice.discard(context.session.id, input.clipId),
      ),
    },
    murmur: {
      watch: api.murmur.watch.handler(({ context, signal }) =>
        murmur.watch(context.session.id, signal),
      ),
      install: api.murmur.install.handler(() => murmur.install()),
      cancel: api.murmur.cancel.handler(() => murmur.cancel()),
      uninstall: api.murmur.uninstall.handler(() => murmur.uninstall()),
      set: api.murmur.set.handler(({ input }) => murmur.set(input)),
      noteOffered: api.murmur.noteOffered.handler(() => murmur.noteOffered()),
    },
    // The store keeps the settings; the terminals apply the transcript switch.
    settings: {
      get: api.settings.get.handler(() => runnerSettings()),
      set: api.settings.set.handler(({ input }) => {
        if (options.closing()) throw new DomainError("CLOSING")
        // Nova has no switch since revision 33: a UI before it may still set one, which is
        // dropped, as `nova` reads as always on. Its switch turned on still starts Nova's download,
        // as that UI's tour waits for it and never asks with `tour.fetch`.
        // The person's settings are stamped (revision 37): a carried one older than what is
        // held is dropped, so only what was saved is acted on.
        if (input.fromAnywhere !== undefined)
          throw new DomainError(
            "FORBIDDEN",
            "Only the owner can change access from anywhere through the tunnel settings.",
          )
        const { nova, at, carried, ...change } = input
        const saved = store.settings.saveRunner(change, { at, carried, now: Date.now() })
        options.settingsSaved?.()
        if (nova === true) options.nova?.download()
        if (saved.shippingGate !== undefined) options.shippingSwitched?.()
        if (saved.computerUse !== undefined) computer.switched(saved.computerUse)
        if (saved.murmur !== undefined) murmur.switched()
        if (saved.transcripts !== undefined) terminals.keepTranscripts(saved.transcripts)
        void tellSettings()
      }),
      watch: api.settings.watch.handler(({ signal }) =>
        settingsFeed.watch(signal ?? new AbortController().signal),
      ),
    },
    preferences: {
      get: api.preferences.get.handler(() => preferences.get()),
      set: api.preferences.set.handler(({ input }) => {
        if (options.closing()) throw new DomainError("CLOSING")
        return preferences.set(input)
      }),
      watch: api.preferences.watch.handler(({ signal }) =>
        preferences.watch(signal ?? new AbortController().signal),
      ),
    },
    devices: {
      mint: api.devices.mint.handler(({ input, context }) =>
        devices.mint(input.name, context.session),
      ),
      list: api.devices.list.handler(() => devices.list()),
      revoke: api.devices.revoke.handler(({ input, context }) =>
        devices.revoke(input.id, context.session),
      ),
      // Signing in a phone or browser by a link (revision 39): devices/sign-in.ts, and the
      // listener's POST /sign-in (account.ts).
      invite: api.devices.invite.handler(({ context }) => devices.invite(context.session)),
      rename: api.devices.rename.handler(({ input, context }) =>
        devices.rename(input.id, input.name, context.session),
      ),
      me: api.devices.me.handler(({ context }) => devices.me(context.session)),
      door: api.devices.door.handler(() => devices.door()),
      signIns: api.devices.signIns.handler(({ signal }) =>
        devices.watchSignIns(signal ?? new AbortController().signal),
      ),
      readSignIns: api.devices.readSignIns.handler(({ input }) => devices.readSignIns(input.ids)),
    },
    // A desktop app's listener for other devices (revision 42): listening/listening.ts. Only
    // its app (the owner) sets it: `listener.set` is the owner's alone (permits.ts).
    listener: {
      get: api.listener.get.handler(({ context }) =>
        listening === undefined
          ? serverListener
          : listening.state(
              context.session.principal !== undefined && "owner" in context.session.principal,
            ),
      ),
      set: api.listener.set.handler(async ({ input }) => {
        if (listening === undefined) throw new DomainError("FORBIDDEN", serverListenerSet)
        if (options.closing()) throw new DomainError("CLOSING")
        await listening.set(input.settings)
        return listening.state(true)
      }),
    },
    // The tunnel (revision 46). The owner's alone (permits.ts, by scope).
    tunnel: {
      pairing: api.tunnel.pairing.handler(({ input, context }) => {
        if (options.closing()) throw new DomainError("CLOSING")
        if (!tunnel.pairing)
          throw new DomainError("CONFLICT", "This runner has no automatic pairing.")
        tunnel.pairing(context.session, input.active)
      }),
      get: api.tunnel.get.handler(() => tunnel.settings()),
      set: api.tunnel.set.handler(({ input }) => {
        if (options.closing()) throw new DomainError("CLOSING")
        return tunnel.set(input)
      }),
      invite: api.tunnel.invite.handler(({ context }) => tunnel.invite(context.session)),
      forget: api.tunnel.forget.handler(async ({ context }) =>
        options.pool ? options.pool.forget(context.session) : { phones: await tunnel.forget() },
      ),
      forgetPlan: api.tunnel.forgetPlan.handler(({ input, context }) =>
        pool().removals.forgetPlan(pool().session(context.session), input.exclude),
      ),
      forgetPool: api.tunnel.forgetPool.handler(async ({ input, context }) => {
        const { removals } = pool()
        const session = pool().session(context.session)
        if ((context.session.callerRevision ?? 0) >= poolLinkSince)
          await removals.prepareConfirmed(session, input.tx)
        return removals.forgetPool(session, input.tx)
      }),
      status: api.tunnel.status.handler(() => tunnel.status()),
      watch: api.tunnel.watch.handler(({ signal }) =>
        tunnel.watch(signal ?? new AbortController().signal),
      ),
    },
    // A server install's updates (revision 49): the owner's and a device's.
    server: {
      state: api.server.state.handler(() => server.state()),
      watch: api.server.watch.handler(({ signal }) =>
        server.watch(signal ?? new AbortController().signal),
      ),
      check: api.server.check.handler(() => server.check(true)),
      update: api.server.update.handler(() => {
        if (options.closing()) throw new DomainError("CLOSING")
        return server.startUpdate()
      }),
    },
    machines: {
      list: api.machines.list.handler(() => links.list()),
      watch: api.machines.watch.handler(({ signal }) =>
        links.watch(signal ?? new AbortController().signal),
      ),
      invite: api.machines.invite.handler(() => links.invite()),
      join: api.machines.join.handler(({ input }) => links.join(input.url, input.invite)),
      remove: api.machines.remove.handler(({ input, context }) =>
        options.pool
          ? options.pool.legacyRemove(context.session, input.id)
          : links.remove(input.id),
      ),
      removePlan: api.machines.removePlan.handler(({ context, input }) =>
        pool().removals.removePlan(
          pool().session(context.session),
          input.id,
          (context.session.callerRevision ?? 0) >= poolLinkSince,
        ),
      ),
      removePool: api.machines.removePool.handler(async ({ context, input }) => {
        const { removals } = pool()
        const session = pool().session(context.session)
        if ((context.session.callerRevision ?? 0) >= poolLinkSince)
          await removals.prepareConfirmed(session, input.tx, input.id)
        return removals.removePool(session, input.id, input.tx)
      }),
      linkPlan: api.machines.linkPlan.handler(({ input, context }) =>
        pool().joining().linkPlan(pool().session(context.session), input.id),
      ),
      confirmLink: api.machines.confirmLink.handler(({ input, context }) =>
        pool().joining().confirmLink(pool().session(context.session), input.tx, input.digest),
      ),
      joinPlan: api.machines.joinPlan.handler(({ context, input }) =>
        pool().joining().joinPlan(pool().session(context.session), input.id),
      ),
      joinPool: api.machines.joinPool.handler(({ context, input }) =>
        pool().joining().joinPool(pool().session(context.session), input.tx),
      ),
      pool: api.machines.pool.handler(({ context }) => pool().views.read(context.session)),
      watchPool: api.machines.watchPool.handler(({ context, signal }) =>
        pool().views.watch(context.session, signal),
      ),
      admissions: api.machines.admissions.handler(({ context }) =>
        pool().admissions.admissions(pool().session(context.session)),
      ),
      approve: api.machines.approve.handler(({ context, input }) =>
        pool().joining().approve(pool().session(context.session), input),
      ),
      rename: api.machines.rename.handler(({ input, context }) =>
        options.pool
          ? options.pool.rename(context.session, input.id, input.word)
          : links.rename(input.id, input.word),
      ),
      // A credential on that machine for the frontend asking (revision 37): links/devices.ts.
      credential: api.machines.credential.handler(({ input, context }) =>
        linkDevices.credential(input.id, input.asked === true, context.session),
      ),
    },
    link: {
      pair: api.link.pair.handler(({ input, context }) =>
        links.pair(input.runner, context.session, input.verifiedWss),
      ),
      hello: api.link.hello.handler(({ input, context }) =>
        links.hello(input.runner, context.session, input.verifiedWss),
      ),
      tunnel: api.link.tunnel.handler(({ context, input }) =>
        options.pool
          ? options.pool.receive(context.session, input)
          : { result: "insecure-link" as const },
      ),
      drop: api.link.drop.handler(({ context, input }) =>
        options.pool ? options.pool.drop(context.session, input) : links.dropped(context.session),
      ),
      // Messages between the two runners' agents (revision 36): links/messages.ts.
      roster: api.link.roster.handler(({ context, signal }) =>
        linkMessages.roster(context.session, signal ?? new AbortController().signal),
      ),
      post: api.link.post.handler(({ input, context }) =>
        linkMessages.postFrom(context.session, input),
      ),
      follow: api.link.follow.handler(({ input, context, signal }) =>
        linkMessages.followFrom(
          context.session,
          input.open,
          signal ?? new AbortController().signal,
        ),
      ),
      release: api.link.release.handler(({ input, context }) =>
        linkMessages.passedOn(context.session, input.thread, "release"),
      ),
      stop: api.link.stop.handler(({ input, context }) =>
        linkMessages.passedOn(context.session, input.thread, "stop"),
      ),
      // The person's frontends as devices here (revision 37): links/devices.ts.
      device: api.link.device.handler(({ input, context }) =>
        input.key === undefined
          ? linkDevices.device(input, context.session)
          : pool().key(context.session, poolDeviceInput.parse(input)),
      ),
      // The names its own devices go by now (revision 40): links/devices.ts.
      names: api.link.names.handler(({ input, context }) =>
        linkDevices.names(input.devices, context.session),
      ),
    },
    tour: {
      prepare: api.tour.prepare.handler(() => tour.prepare()),
      // Starts Nova's download in the background as the tour is offered (revision 33).
      fetch: api.tour.fetch.handler(() => options.nova?.download()),
      available: api.tour.available.handler(async () => (await options.freeModel?.()) ?? true),
      brief: api.tour.brief.handler(({ input }) => tour.brief(input.terminalId)),
      nudge: api.tour.nudge.handler(({ input }) => tour.nudge(input.terminalId)),
      artist: api.tour.artist.handler(({ input }) => tour.artist(input.terminalId)),
      keep: api.tour.keep.handler(() => tour.keep()),
    },
    computer: {
      watch: api.computer.watch.handler(({ signal }) =>
        computer.state.watch(signal ?? new AbortController().signal),
      ),
      stop: api.computer.stop.handler(() => computer.stop()),
    },
    host: {
      computer: api.host.computer.handler(({ context, signal }) => {
        if (!options.desktop) throw new DomainError("CONFLICT")
        return computer.desktop.follow(context.session.id, signal)
      }),
      computerReply: api.host.computerReply.handler(({ input, context }) =>
        computer.desktop.reply(context.session.id, input),
      ),
      transcriptKey: api.host.transcriptKey.handler(({ input }) => host.transcriptKey(input.key)),
      close: api.host.close.handler(() => host.close()),
      working: api.host.working.handler(({ signal }) =>
        host.watchWorking(signal ?? new AbortController().signal),
      ),
      launch: api.host.launch.handler(({ signal }) =>
        host.watchLaunch(signal ?? new AbortController().signal),
      ),
    },
  })
}

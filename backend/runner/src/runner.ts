import { randomUUID } from "node:crypto"
import { unwatchFile, watchFile } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { noFreeModel, NovaTickets } from "@novadeck/harness-nova/ticket"
import { compatibility, errors, forgeName, type MachineInvite } from "@novadeck/protocol"
import { relayPath } from "@novadeck/relay"
import { TerminalError } from "@novadeck/terminal"
import { taggedScopes, terminalPriorities, userScopes, windowsJobs } from "@novadeck/terminal/pty"
import { TourError } from "@novadeck/tour-runner/errors"
import { TourRecords } from "@novadeck/tour-runner/records"
import type { TourAssets } from "@novadeck/tour-runner/seed"
import { Tour } from "@novadeck/tour-runner/tour"
import {
  createSessions,
  type Session,
  type Sessions,
  type Upgrade,
  type Verdict,
} from "@novadeck/wire/server"
import { ORPCError } from "@orpc/server"

import { git } from "./checkouts/git.js"
import { Snapshots } from "./checkouts/snapshots.js"
import { runCommand, type InviteWay } from "./command-line/commands.js"
import { listenForCommands, type CommandListener } from "./command-line/listen.js"
import { CompanionItems } from "./companions/items.js"
import { secrets } from "./companions/secrets.js"
import { Devices } from "./devices/devices.js"
import { DomainError } from "./errors.js"
import { repositoriesOf } from "./forges/repositories.js"
import { Forges } from "./forges/service.js"
import { AccountReadings, type AccountReadingsOptions } from "./harnesses/account-limits.js"
import { Nova } from "./harnesses/nova.js"
import { createHarnesses, type HarnessesOptions } from "./harnesses/service.js"
import { Host, type HostOptions } from "./host.js"
import { runnerIdentity } from "./identity.js"
import { LinkDevices } from "./links/devices.js"
import { Links, type LinksOptions } from "./links/links.js"
import { LinkMessages } from "./links/messages.js"
import { listenerHost, Listening } from "./listening/listening.js"
import { logs } from "./log.js"
import { Murmur } from "./murmur/service.js"
import { pageIn } from "./page.js"
import { permits } from "./permits.js"
import { findProgram } from "./programs.js"
import { apiError, createRouter } from "./router.js"
import { takeRunnerLock, type RunnerLock } from "./runner-lock.js"
import { ServerUpdates, type ServerInstall } from "./server-update/updates.js"
import { systemShell, terminalShells } from "./shell/choices.js"
import { codexConfig, installShellFiles } from "./shell/install.js"
import { Shipping } from "./shipping/service.js"
import { ActiveTerminals } from "./terminals/active.js"
import { watchAgentRan } from "./terminals/agent-ran.js"
import { ClientWindows } from "./terminals/client-windows.js"
import { checkoutsOf } from "./terminals/companion.js"
import { Terminals, type TerminalOptions } from "./terminals/index.js"
import { createTranscriptSealer, transcriptsAvailable } from "./terminals/sealing.js"
import { SeenTerminals } from "./terminals/seen.js"
import { Uploads } from "./terminals/uploads.js"
import { watchWorking } from "./terminals/working.js"
import { PoolJournal } from "./tunnel/journal.js"
import { LinkRelays } from "./tunnel/link-relays.js"
import { loadLink, type Link } from "./tunnel/link.js"
import { relayDialler } from "./tunnel/peer.js"
import { Pool } from "./tunnel/pool.js"
import { Tunnel } from "./tunnel/tunnel.js"
import { Voice } from "./voice/service.js"
import { Works } from "./works/works.js"
import { keptPreferences } from "./workspaces/preferences.js"
import { Projects } from "./workspaces/projects.js"
import {
  EarlierWorkspaceError,
  setAsideWorkspace,
  WorkspaceStore,
  WorkspaceTooNewError,
} from "./workspaces/store.js"
import { keepWorktreeChanges } from "./worktrees/changes-shown.js"
import { MainCheckouts } from "./worktrees/main-checkout.js"
import { mainNotice, terminalsToTell } from "./worktrees/main-notice.js"
import { MainSync } from "./worktrees/main-sync.js"
import { occupancy, programFolders } from "./worktrees/occupied.js"
import { repositoryKnown } from "./worktrees/repo.js"
import { RootFolder } from "./worktrees/root-folder.js"
import { Worktrees } from "./worktrees/worktrees.js"

const log = logs.for("runner")

// The owner `RunnerOptions.working`'s watch of the terminals is under: no client's session,
// so none releases it; it ends as the runner closes.
const workingWatcher = "runner:working"
// The owner of `RunnerOptions.agentRan`'s watch, likewise; it ends once an agent has run.
const agentRanWatcher = "runner:agent-ran"

export type RunnerOptions = {
  /** SQLite file for project and session metadata; in memory when omitted. */
  database?: string
  /**
   * The name the runner's handshake gives clients, as `NOVADECK_RUNNER_NAME` sets it; its
   * machine's (the host name) when omitted. Made one line of at most 64 characters.
   */
  name?: string
  /**
   * Where other runners reach this one, as `NOVADECK_PUBLIC_URL` sets it: an invite to link
   * names it. Without it the runner can join others but makes no invite.
   */
  publicUrl?: string
  /** How linked runners are dialled, for tests: the sockets' own host lookup. */
  linkSocket?: LinksOptions["socket"]
  /**
   * The listener phones and browsers reach this runner on, as the standalone server's, and
   * whether it has a page to serve there (`devices.door`); none for the desktop app's runner.
   */
  listener?: { readonly pageBuilt: () => boolean }
  /**
   * A desktop app's listener for other devices, off until the person turns it on in Preferences
   * > Machines (`listener.set`), with its page the web build in `web`. None for a server, whose
   * listener is set where it runs (`listener`, `publicUrl`).
   */
  listen?: { readonly web?: string | undefined }
  /**
   * The tunnel (tunnel/): the relay used where the person names none (`relay`; Novadeck's by
   * default), another built copy of the channel library (`link`) in place of the package, and the web
   * build phones load over it (`web`; `listen.web` by default). It stays off until its owner
   * turns it on (`tunnel.set`).
   */
  tunnel?: {
    readonly relay?: string
    readonly link?: string
    readonly web?: string
    /** Pool admission follows the Machines switch unless explicitly disabled. */
    readonly adoption?: boolean
  }
  /**
   * The 32-byte key saved transcripts are encrypted with, or null where none can be kept
   * safe, as the desktop app's main process unwraps it from the system's keychain and a
   * standalone runner reads its key file (`loadTranscriptKeyFile`). Without
   * one no transcript is saved or shown again.
   */
  transcriptKey?: Promise<Uint8Array | null>
  /** Terminal limits; the number of terminals is unlimited unless `maxTerminals` is set. */
  terminals?: TerminalOptions
  /**
   * Where the shell integration, hook and agent plugins are written, such as a `shell`
   * folder beside the database. Without it shells start without the integration.
   */
  shell?: string
  /**
   * Where agents' worktrees live, which the harness shims pass on as `--add-dir` while it
   * exists; `~/.novadeck/worktrees` of the runner's own home when omitted. The e2e deck gives
   * its sandbox's, so no agent there is given a folder of the developer's.
   */
  worktreesRoot?: string
  /**
   * The folder a project made without one opens in, as the first run's Home does; the person's
   * home folder when omitted. A test gives its own, so nothing searches the developer's.
   */
  home?: string
  /**
   * Where files pasted into terminals are saved, such as an `uploads` folder beside the
   * database; a fresh temporary folder when omitted.
   */
  uploads?: string
  /**
   * Where "Save for debugging" writes a dialog Novadeck could not read (`agents.saveDialog`):
   * a `dialogs` folder beside the logs in the desktop app, beside the database in a standalone
   * runner; a fresh temporary folder when omitted.
   */
  dialogs?: string
  /**
   * The relay agents start for Novadeck's MCP server and hooks, copied in beside the shell files;
   * the one `@novadeck/relay` built by default. The desktop app passes the one it ships.
   */
  relay?: string
  /**
   * Where the tour's seed project and the libraries it runs on are (`TourAssets`); the repository's
   * own files and `node_modules` by default. The desktop app passes the ones it ships.
   */
  tour?: TourAssets
  /**
   * Voice input's speech engine: `engine` is the path to its manifest (`engine.json`),
   * `source` where its archive is, an https URL ending in `/` or a folder, and `directory`
   * where it and the models install, a `voice` folder beside the database by default.
   * Without an engine voice input is unavailable.
   */
  voice?: {
    readonly engine?: string
    readonly source?: string
    readonly directory?: string
  }
  /**
   * Murmur's engine, which writes terminals' titles: `engine` is the path to
   * its manifest (`engine.json`), `source` where its archive is, an https URL ending in `/`
   * or a folder, and `directory` where it and the model install, a `murmur` folder beside
   * the database by default. Without an engine murmur is unavailable and nothing is described.
   */
  murmur?: {
    readonly engine?: string
    readonly source?: string
    readonly directory?: string
  }
  /**
   * The app saw only software rendering: murmur is not available on this computer, and
   * voice input installs its small model without trying turbo.
   */
  softwareGraphics?: boolean
  /** Where agents are looked for and how their plugin commands run; for tests. */
  agents?: HarnessesOptions
  /** How each agent's account is asked of its program, and how often; for tests. */
  accounts?: AccountReadingsOptions
  /**
   * Told whether any agent is at work (`watchWorking`), each time that changes: nothing until
   * one is, and false once the runner closes. The desktop app keeps the computer awake while
   * one is.
   */
  working?: (working: boolean) => void
  /**
   * Told once, after the start's look at the person's login environment, whether any agent
   * Novadeck supports is installed here (`Harnesses.anyInstalled`). The desktop app says it
   * in its launch's update check.
   */
  agentsFound?: (found: boolean) => void
  /**
   * Told once an agent has run in one of its terminals, other than the tour's
   * (`watchAgentRan`): at once where a terminal kept from before, or one in History, had one.
   * The desktop app keeps it, for its launch's update check.
   */
  agentRan?: () => void
  /**
   * Its build's version, which its `runner.json` names, as the desktop app's version or the
   * server's `NOVADECK_VERSION`; none in a build without one, as a test's or a dev run's.
   */
  version?: string
  /**
   * A packaged server install, which can update itself for a frontend (`server.*`, revision
   * 49; server-update/), as its `novadeck-server` command says; none for a desktop app or a dev
   * run.
   */
  server?: ServerInstall
  /**
   * How long a runner over a `database` file waits for another that holds its folder to let go
   * (`takeRunnerLock`), in ms; 10 s by default.
   */
  lockWaitMs?: number
  /**
   * What the app that started the runner hands it over the wire (`host.*`): the transcript key
   * and the runner's end. Without them a runner keeps its own key and its end is its system's.
   */
  host?: HostOptions
}

// Whom a session is, for its log lines: the device's id, the linked runner's, or neither for
// the owner; never a credential.
const principalData = (session: Session) => {
  const principal = session.principal
  return {
    device: session.device?.id ?? null,
    ...(principal !== undefined && "link" in principal && { link: principal.link.runnerId }),
    ...(principal !== undefined && "invite" in principal && { invite: principal.invite.id }),
  }
}

export type Runner = {
  /**
   * Its clients' sessions, for a transport to serve (`serveWebSocket`, `servePort`). Their
   * epoch is this runner's lifetime: terminal cursors are only valid within it. A session
   * that ends releases its attachments and terminal control; its shells keep running.
   */
  readonly sessions: Sessions
  /**
   * What a handshake proves of one of the runner's devices (`Devices.verify`): by its token (a
   * credential or a ticket) or a page's cookie, from the browser origin its upgrade came from,
   * or `undefined` for nothing that is a device's, for a transport to check beside the owner's
   * token.
   */
  device(token: string | undefined, upgrade?: Partial<Upgrade>): Verdict | undefined
  /**
   * Signing a page in and out on the listener (`POST /sign-in`, `/sign-out`), by the cookie it
   * is then proved by: `Devices`' part of it.
   */
  readonly account: Pick<Devices, "signIn" | "signOut" | "cookie" | "clearCookie" | "signsIn">
  /**
   * Whether a browser page at `origin` may connect: the runner's own page, or one of its
   * devices' (`Devices.allows`), for a transport to let in beside the origins it is told of.
   */
  allows(origin: string): boolean
  /**
   * Whether the person's Machines switch is on here, read now: the runner's own
   * page is served, and a phone or browser signs in, only while it is.
   */
  machines(): boolean
  /**
   * The runners this one is linked to: what a token on the link path proves (`verify`), and
   * whom a dialler that proved itself there is (`arrived`), for the listener to hand over; and
   * an invite to link made or taken (`invite`, `join`), for the `novadeck` command.
   */
  readonly links: Pick<Links, "verify" | "arrived" | "invite" | "join">
  /**
   * An invite to link, for the `novadeck` command: at this runner's own address where it has one,
   * else at its place on the relay, or as `way` says.
   */
  invite(way?: InviteWay): Promise<MachineInvite>
  /** The largest initial snapshot, which transports allow for in their send buffers. */
  readonly snapshotBytes: number
  /** Saves every terminal's restore state now, as when the system is shutting down. */
  persist(): void
  /**
   * Saves every terminal, then refuses further saves of sessions and terminals, ends
   * every shell and closes the metadata store.
   */
  close(): Promise<void>
  /**
   * The id its handshake names it by (`runnerIdentity`), kept with its workspace; null for one
   * that refuses every client.
   */
  readonly id: string | null
  /** Told the port its listener took, which its `runner.json` then names (`runner-lock.ts`). */
  listening(port: number): void
}

/**
 * The workspace store at `database`, carried forward from an earlier build's in place. One
 * it can't carry (older than the first migration, whose step doesn't fit it, or whose
 * tables differ from its version's) is set aside and a new one started, so an update never
 * leaves the runner unable to start; the old file stays beside it.
 */
const openStore = (database: string | undefined): WorkspaceStore => {
  try {
    return new WorkspaceStore(database)
  } catch (error) {
    if (!(error instanceof EarlierWorkspaceError) || database === undefined) throw error
    const aside = setAsideWorkspace(database)
    log.warn(
      "workspace.set-aside",
      `${error.message} It was set aside as ${aside}, and a new one started.`,
    )
    return new WorkspaceStore(database)
  }
}

/**
 * The runner's parts, wired together: its metadata store, the shell files it writes once,
 * the agents that install Novadeck's plugin, the terminals, which keep their records and
 * messages in the store, and the items shown beside them. `createRunner` serves them; the end-to-end deck drives them
 * in process, so both run the same wiring. Internal: not exported from the package.
 */
export const wire = (options: RunnerOptions) => {
  const store = openStore(options.database)
  const started: Started[] = []
  try {
    return assemble(store, options, started)
  } catch (error) {
    // A part that can't be built, such as terminals given a limit of 0: what already started
    // ends, then the store, as voice and murmur read settings while they load.
    void Promise.allSettled(started.map((part) => part.close())).finally(() => store.close())
    throw error
  }
}

// A part of the runner that began work as it was built, which must end if the rest can't be.
type Started = { close(): Promise<void> }

/** How often the person's Codex config is looked at for a change. */
const codexConfigPollMs = 3_000

// How often the runner keeps that it runs, in milliseconds: what a crash may add to the time
// Novadeck counts as gone.
const aliveMs = 60_000

/**
 * How long Novadeck was gone before this runner, and the marks that tell the next one. The first
 * runner to mark goes by when a terminal was last saved; null where nothing was.
 */
const keepAlive = (store: WorkspaceStore) => {
  const now = Date.now()
  const saved = store.terminals().map(({ savedAt }) => savedAt)
  const last = store.settings.aliveAt() ?? (saved.length > 0 ? Math.max(...saved) : null)
  // A mark that can't be kept only makes the gap read longer.
  const mark = () => {
    try {
      store.settings.markAlive(Date.now())
    } catch (error) {
      log.warn("alive.failed", "Novadeck could not keep that it runs.", { err: error })
    }
  }
  mark()
  const timer = setInterval(mark, aliveMs)
  timer.unref()
  return {
    away: last === null ? null : Math.max(0, now - last),
    close: async () => {
      clearInterval(timer)
      mark()
    },
  }
}

// The runner's parts over its store (see `wire`); each that starts work joins `started`.
const assemble = (store: WorkspaceStore, options: RunnerOptions, started: Started[]) => {
  // Written once, for the shells and for the agents that install Novadeck's plugin.
  const shellFiles =
    options.shell === undefined
      ? Promise.resolve(undefined)
      : installShellFiles(options.shell, {
          ...(options.relay !== undefined && { relay: options.relay }),
          ...(options.worktreesRoot !== undefined && {
            worktrees: options.worktreesRoot,
          }),
          gate: store.settings.runner().shippingGate,
          // Whether Codex is connected is known only once these are written (see below).
          pwsh: "kept",
          fresh: true,
        }).catch((error: unknown) => {
          log.error("shell.integration-unavailable", "Novadeck shell integration is unavailable", {
            err: error,
          })
          return undefined
        })
  // Writes the shell files again, changing only what differs, once Codex is connected or
  // disconnected: on Windows its commands capture through Novadeck's PowerShell, which is
  // installed only while it is connected. Resolves once they are written; fails if they can't be.
  // One writing at a time, as two would share their files' temporary names.
  let rewriting = Promise.resolve()
  const rewriteShellFiles = (): Promise<void> => {
    const shell = options.shell
    if (shell === undefined) return Promise.resolve()
    const write = async () => {
      await installShellFiles(shell, {
        ...(options.relay !== undefined && { relay: options.relay }),
        ...(options.worktreesRoot !== undefined && {
          worktrees: options.worktreesRoot,
        }),
        gate: store.settings.runner().shippingGate,
        pwsh: process.platform === "win32" && (await agents.connected("codex")),
      })
    }
    const done = rewriting.then(write, write)
    rewriting = done.catch(() => {})
    return done
  }
  // The runner's own calls of the relay use the build's, never the copy for agents.
  const relay = options.relay === undefined ? {} : { relay: options.relay }
  const agents = createHarnesses(() => shellFiles, {
    ...relay,
    ...options.agents,
  })
  started.push(agents)
  // Each agent's own account, asked of its program while a client follows them.
  const accounts = new AccountReadings((agent) => agents.installAsPerson(agent), options.accounts)
  started.push({ close: async () => accounts.close() })
  // Codex's commands on Windows capture once it is found connected, or connected later.
  const setAgent = agents.set
  agents.set = async (agent, connected) => {
    const after = await setAgent(agent, connected)
    if (agent === "codex" && process.platform === "win32") await codexShells()
    return after
  }
  const codexShells = () =>
    shellFiles
      .then(() => rewriteShellFiles())
      .catch((error: unknown) =>
        log.error("shell.codex-failed", "Novadeck could not write Codex's capture", { err: error }),
      )
  if (process.platform === "win32") void codexShells()
  // Codex's shim passes the person's own writable roots with the worktrees' folder, as its
  // config holds them at each launch: an edit to it is written in at once, not at the next
  // start. Its time is looked at every few seconds (`watchFile` stats it, so a config made
  // later or replaced whole counts too).
  if (options.shell !== undefined) {
    const config = codexConfig()
    const changed = () => void codexShells()
    watchFile(config, { interval: codexConfigPollMs, persistent: false }, changed)
    started.push({ close: async () => unwatchFile(config, changed) })
  }
  // A connected agent that keeps its own copy of the plugin gets the files just written,
  // where they differ from that copy (see `Harness.installed`).
  void shellFiles
    .then((written) => (written ? agents.refresh(store.settings.runner().shippingGate) : []))
    .catch((error: unknown) =>
      log.error("harnesses.refresh-failed", "Novadeck could not refresh its plugins", {
        err: error,
      }),
    )
  // What Works remembers of works (first sights, last looks, files read), beside the database,
  // as voice and murmur keep theirs; kept only for a runner that keeps a database.
  const memory =
    options.database === undefined ? undefined : join(dirname(options.database), "works.json")
  // The checkouts' working trees as trees, for the Worktrees panel and the changes items alike;
  // the object folders live beside the memory, which names trees in them.
  const snapshots = new Snapshots({
    held: () => secrets(agents.environment()),
    ...(memory !== undefined && {
      home: join(dirname(memory), "works-objects"),
    }),
  })
  // What agents show and the person attaches beside terminals, kept in the store; it
  // asks the terminals where each one is.
  // Which project each client shows, which agents' requests to a client go by.
  const clients = new ClientWindows((sessionId) => store.session(sessionId).projectId)
  const items = new CompanionItems({
    clients,
    records: store,
    terminal: (terminalId) => terminals.place(terminalId),
    harnessBookkeeping: () => agents.bookkeeping(),
    terminals: (sessionId) =>
      terminals
        .list()
        .filter((terminal) => terminal.sessionId === sessionId)
        .flatMap(({ id }) => terminals.place(id) ?? []),
    project: (sessionId) => {
      try {
        return store.project(store.session(sessionId).projectId).cwd
      } catch (error) {
        // Only a session or project gone from the store is no folder to show from.
        if (error instanceof DomainError && error.code === "NOT_FOUND") return undefined
        throw error
      }
    },
    livePlan: (item) => terminals.livePlan(item),
    // Where the person's tools keep their logins, as their login shell says.
    environment: () => agents.environment(),
    snapshots,
    // Compares of remote refs make them current, and keep their repository fetched.
    origin: {
      // Fetched for a compare, not a worktree: the person's checkout is not moved by it.
      fetchBriefly: (commonDir, ms) => worktrees.fetchBriefly(commonDir, ms, false),
      status: (commonDir) => worktrees.originStatus(commonDir),
    },
    // The files of a change the person read, kept with the works.
    reads: {
      marks: (root) => works.marks(root),
      mark: (root, path, blob) => works.markRead(root, path, blob),
    },
  })
  const voice = new Voice(store.settings, {
    ...(options.softwareGraphics !== undefined && {
      softwareGraphics: options.softwareGraphics,
    }),
    engine: options.voice?.engine,
    source: options.voice?.source,
    directory:
      options.voice?.directory ??
      (options.database === undefined
        ? join(tmpdir(), `novadeck-voice-${randomUUID()}`)
        : join(dirname(options.database), "voice")),
    // A terminal's facts, with its project's name, for the hint of a clip dictated into it;
    // a project gone from the store takes only its name from the hint.
    hint: async (terminalId) => {
      const place = terminals.place(terminalId)
      const facts = await terminals.hintFacts(terminalId)
      if (!place || !facts) return undefined
      let project: string | null = null
      try {
        project = store.project(store.session(place.sessionId).projectId).name
      } catch {
        // Gone, as when the project closed while the clip was recorded.
      }
      return { ...facts, project }
    },
  })
  // Not awaited: the runner starts at once, and the first voice call waits for the load.
  voice.start()
  started.push(voice)
  const murmurDirectory =
    options.murmur?.directory ??
    (options.database === undefined
      ? join(tmpdir(), `novadeck-murmur-${randomUUID()}`)
      : join(dirname(options.database), "murmur"))
  // Murmur is Experimental: it installs only while its switch is on. One already on disk keeps
  // working, and keeps its Uninstall, with the switch off.
  const murmur = new Murmur(store.settings, {
    switchedOn: () => store.settings.runner().murmur === true,
    engine: options.murmur?.engine,
    source: options.murmur?.source,
    directory: murmurDirectory,
    ...(options.softwareGraphics !== undefined && {
      softwareGraphics: options.softwareGraphics,
    }),
    // Voice input has priority over the GPU.
    voice: voice.activity,
  })
  murmur.start()
  started.push(murmur)
  // On Linux each shell runs in a systemd scope of its own, so one killed for memory
  // takes down its terminal, not the app. On Windows each runs in a job object of its own,
  // kept by the runner's own relay. On macOS a terminal's processes are those that started
  // with it named in their environment, as every shell starts (`launching.ts`), read through
  // the relay. On all three, what an agent left there ends with the terminal.
  const jobs = windowsJobs(async () => options.relay ?? relayPath)
  if (jobs) started.push({ close: async () => jobs.close() })
  const scopes =
    userScopes() ??
    jobs ??
    taggedScopes(() => Promise.resolve(options.relay ?? relayPath), "NOVADECK_TERMINAL_ID")
  // On macOS and Windows each shell and what it starts run below the window's priority.
  const priority = terminalPriorities()
  // The terminal the person uses in each window keeps the normal share of both.
  const activity = new ActiveTerminals()
  // The terminals in sight at each window, which the runner never moves the view of.
  const seen = new SeenTerminals()
  started.push({ close: async () => activity.stop() })
  // Without a key from the app no transcript is saved or shown.
  const sealer = createTranscriptSealer(options.transcriptKey)
  // Whether an agent works in the worktree now, read afresh each time it is asked: a turn may
  // have started since. A shell command or agent whose current checkout is the worktree counts,
  // whoever's it is. (A command run elsewhere with `git -C` into it can't be seen.)
  const workingIn = async (row: { readonly path: string }): Promise<string | undefined> =>
    (await terminals.whereabouts()).some((each) => each.root === row.path && each.working)
      ? "An agent is working in that worktree right now: wait for its turn to end."
      : undefined
  // What owns a worktree is a terminal, live or closed but still in History.
  const worktrees = new Worktrees(store, {
    busy: workingIn,
    occupied: async () => {
      const [places, programs] = await Promise.all([terminals.whereabouts(), programFolders()])
      return occupancy(places, programs)
    },
    // Read afresh as the panel's Trash N does, whether or not the panel is watched.
    safe: ({ path }) => works.safeAt(path),
    lookUp: async ({ commonDir }, branch) => {
      if (branch !== null) await forges.lookNow([{ commonDir, branch }], 10_000)
    },
    // As just looked up; one no forge told of holds nothing back.
    openPull: ({ commonDir }, branch) => {
      const state = branch === null ? undefined : forges.pullRequest(commonDir, branch)?.state
      return state === "open" || state === "draft"
    },
    owner: (terminalId) =>
      terminals.place(terminalId) !== undefined
        ? "open"
        : store.closedExists(terminalId)
          ? "history"
          : "gone",
    projectFolder: (projectId) => {
      try {
        return store.project(projectId).cwd
      } catch {
        return undefined
      }
    },
    exists: (terminalId) =>
      terminals.place(terminalId) !== undefined || store.terminalExists(terminalId),
    ...(options.worktreesRoot !== undefined && { root: options.worktreesRoot }),
    repositories: () => items.remoteRepositories(),
    // Every repository of an open project follows its origin's main, as a worktree's does.
    followed: () => mainSync.followed(),
    landed: (commonDir, from, to, ref) => void mainSync.landed(commonDir, from, to, ref),
    // The person's "Keep main current": off, fetches still run but move no checkout and no main.
    keepMain: () => keepMainOn(),
    // Beside the database, owner-only: where a repository's hooks are pointed away to.
    ...(options.database !== undefined &&
      options.database !== ":memory:" && {
        hooksFolder: join(dirname(options.database), "no-hooks"),
      }),
  })
  // On unless the person turned them off, carried on once for everyone as they left Experimental.
  store.settings.carryWorktreesSwitch()
  // On unless the person turned it off, whatever the worktrees switch says.
  const keepMainOn = (): boolean => store.settings.runner().keepMain !== false
  // The person's setting, except that the tour's terminals have worktrees whatever it says.
  const worktreesOn = (terminalId?: string): boolean =>
    store.settings.runner().worktrees || (terminalId !== undefined && tour.isTours(terminalId))
  const rootFolder = new RootFolder({
    enabled: () => store.settings.runner().worktrees,
    ...(options.worktreesRoot !== undefined && { path: options.worktreesRoot }),
  })
  rootFolder.ensure()
  // The shipping gate (Experimental): read live, so the switch counts at once.
  const shipping = new Shipping({
    enabled: () => store.settings.runner().shippingGate,
    owned: {
      ofTerminal: (id) => worktrees.ownedRows(id),
      all: () => worktrees.all(),
    },
    notify: (terminalId, text) =>
      shippingTerminals().messaging.notice(terminalId, text, { always: true }),
  })
  // The terminals below are made with the gate, which asks them only once it is answering.
  const shippingTerminals = (): Terminals => terminals
  // The ticket the runner's Novas share (`NovaTickets`), the tour's too, for the runner's life.
  const novaTickets = new NovaTickets()
  // Nova, fetched into the data folder beside the shell files once something asks for it: its
  // launcher, or the tour. It is on for everyone since it left Experimental (revision 33); only
  // with the shell files, which hold its launcher.
  const nova =
    options.shell === undefined
      ? undefined
      : new Nova({
          data: dirname(options.shell),
          enabled: () => true,
          // What `nova` in Novadeck's terminals reads to start it.
          on: join(options.shell, "nova", "on"),
          // Every Nova runs on Nova's model service with the ticket the runner's Novas share.
          service: async (progress) => {
            const given = await novaTickets.service()
            if (given.ok) return given.env
            progress(`${noFreeModel} ${given.reason}`)
            return undefined
          },
        })
  void nova?.begin()
  const alive = keepAlive(store)
  started.push(alive)
  const terminals = new Terminals({
    shipping,
    away: alive.away,
    ...(nova && { nova }),
    records: store,
    closed: store,
    projects: () => store.projects().map(({ id }) => id),
    worktrees: {
      service: worktrees,
      enabled: (terminalId) => worktreesOn(terminalId),
      ready: (startedAt, relists, terminalId) =>
        rootFolder.ready(startedAt, relists, terminalId !== undefined && tour.isTours(terminalId)),
      inRepository: repositoryKnown,
      // Read only by MCP calls, which come once the forges below are made.
      pullRequest: (commonDir, branch) => forges.pullRequest(commonDir, branch),
    },
    sealer,
    shellFiles,
    ...relay,
    // Codex runs through Novadeck's shim while it is connected; see `posixCodexShim`.
    shims: () => agents.shims(),
    connected: (agent) => agents.connected(agent),
    stopBackground: (agent, job) => agents.stopBackground(agent, job),
    connections: agents,
    // Where each harness lives, which says how it may start with a task.
    install: (agent) => agents.install(agent),
    models: (agent) => agents.models(agent),
    // The tour's teammates may not open agents, and its lead's open in the teammates' folder.
    openPolicy: (terminalId) => tour.openPolicy(terminalId),
    // The tour's steps point at the dialog: its agents ask there at once.
    asksAtOnce: (terminalId) => tour.isTours(terminalId),
    transcripts: store.settings.runner().transcripts,
    // Read each time idle agents are looked at, so a change in Preferences counts at once.
    hibernateAfterMinutes: () => store.settings.runner().hibernateAfterMinutes,
    agentMode: () => store.settings.runner().agentMode,
    // Read as each terminal starts, so a pick in Preferences counts for the next one.
    shellChoice: () => store.settings.runner().shell,
    shellSearch: () => ({ env: agents.environment() }),
    projectFolder: (sessionId) => store.project(store.session(sessionId).projectId).cwd,
    // Agents message each other within a project, and their messages are kept with it.
    messages: store,
    inbox: store,
    projectOf: (sessionId) => store.session(sessionId).projectId,
    // A terminal the runner makes for an agent with no client, guarded as a client's create is.
    creatingIn: (sessionId, work) =>
      projects.creatingIn(store.session(sessionId).projectId, sessionId, work),
    clients,
    items,
    // Without an engine nothing is described, so terminals have nothing to wait for.
    ...(options.murmur?.engine !== undefined && { describer: murmur }),
    ...((scopes || priority) && {
      pty: {
        ...(scopes && { scopes }),
        ...(priority && { priority }),
        activity,
      },
    }),
    ...options.terminals,
    // Whatever a test says of the answers, the dialogs still see which terminals are in sight.
    answers: {
      ...(options.dialogs !== undefined && { saves: options.dialogs }),
      ...options.terminals?.answers,
      seen,
    },
  })
  terminals.computer.switched(store.settings.runner().computerUse === true)
  const projects = new Projects(store, terminals, items, worktrees)
  // In the person's home, where the agents are looked for too.
  const tour = new Tour({
    git,
    findProgram,
    // A teammate still writing as the story ended: keeping waits for its files to go quiet.
    settle: { quietMs: 8_000, mostMs: 60_000 },
    // Each run's lead, beside the database, so a lead resumed in a runner started again still
    // opens its teammates.
    ...(options.database !== undefined &&
      options.database !== ":memory:" && {
        records: new TourRecords(join(dirname(options.database), "tour-runs.json")),
      }),
    ...(options.tour !== undefined && { assets: options.tour }),
    ...(options.agents?.home !== undefined && { home: options.agents.home }),
    // Where the game's server command is looked for: the person's terminal's PATH.
    environment: () => agents.environment(),
    // Nova, which the tour's agents run, once in place.
    ...(nova && { nova: () => nova.ready() }),
    // A new tour's ticket of Nova's model service for each run, which the runner's Novas then
    // share, whatever is kept: a run starts on a full ticket.
    service: () => novaTickets.service({ tour: true }),
    // Every project, those being removed too, whose removal the tour waits for.
    projects: {
      list: () => store.projects(),
      // Through a promise, as the store refuses a missing project at once.
      remove: (id) =>
        Promise.resolve()
          .then(() => projects.remove(id))
          .catch((error: unknown) => {
            // Removed meanwhile, as from another window.
            if (!(error instanceof DomainError && error.code === "NOT_FOUND")) throw error
          }),
    },
    notice: (terminalId, text) => terminals.messaging.notice(terminalId, text, { always: true }),
    cwdOf: (terminalId) => terminals.get(terminalId).cwd,
    leadOf: (terminalId) => terminals.messaging.leadOf(terminalId)?.terminalId,
    handleOf: (terminalId) => terminals.get(terminalId).handle,
    worktreesFolder: () => rootFolder.make(),
  })
  // Not awaited: the runner starts at once, and a failure only leaves rows for the next start.
  void worktrees
    .reconcile()
    .catch((error: unknown) =>
      log.error("worktrees.reconcile-failed", "Novadeck could not check its worktrees", {
        err: error,
      }),
    )
    // After it: the owners it found gone leave their merged worktrees to cleanup.
    .finally(() => worktrees.start())
  // Pull requests of the works' branches, from every forge whose tool is there, while the works
  // are watched. There are no switches: a `forges.set` from a client before them saves nothing
  // and leaves the forge on.
  const forges = new Forges({
    // A pull request of a watched branch merged: its origin's main is fetched now, and followed where the sweep would.
    merged: (commonDir) => void worktrees.fetchMerged(commonDir),
    enabled: () => forgeName.options,
    save: () => {},
    // The branches the works' checkouts are on now, not those they were opened on.
    repositories: () =>
      repositoriesOf(works.branches(), (commonDir) => worktrees.fetchedAt(commonDir)),
    watching: () => works.watched(),
    environment: () => agents.environment(),
    // Listing the agents afresh reads the person's login environment again.
    refreshEnvironment: async () => {
      await agents.list({ fresh: true })
    },
  })
  forges.start()
  started.push(forges)
  keepWorktreeChanges({
    onMade: (listener) => worktrees.onMade(listener),
    onChanged: (listener) => worktrees.onChanged(listener),
    enabled: (terminalId) => worktreesOn(terminalId),
    owner: (root) => worktrees.all().find((row) => row.path === root)?.terminalId,
    place: (terminalId) => terminals.place(terminalId),
    show: (place, root) => items.showChangesUnlessShown(place, root),
    closeOn: (terminalId, root) => items.closeChangesOn(terminalId, root),
    closeAll: (root) => items.closeChangesAt(root),
  })
  const works = new Works({
    pullRequest: (commonDir, branch) => forges.pullRequest(commonDir, branch),
    tracked: () =>
      worktrees
        .all()
        .map(({ path, projectId, terminalId, createdAt, commonDir, base, adopted }) => ({
          commonDir,
          root: path,
          projectId,
          terminalId,
          createdAt,
          adopted,
          base,
          fetchedAt: worktrees.fetchedAt(commonDir),
        })),
    presences: async () =>
      checkoutsOf(await terminals.whereabouts()).map(({ terminalId, root, working }) => ({
        terminalId,
        root,
        working,
      })),
    show: async (terminalId, root) => {
      const place = terminals.place(terminalId)
      if (!place) throw new DomainError("TERMINAL_NOT_FOUND")
      // The person asked, so it opens, as an agent's show does when told the person asked.
      const shown = await items.show(place, {
        changes: { path: root },
        open: true,
      })
      if (!shown.ok) throw new DomainError("NOT_FOUND", shown.reason)
      return shown.id
    },
    // The person is the actor: whoever owns the worktree, it closes on their say, in the
    // service's own queue, so it can't race an agent's take, give or close.
    remove: (root, force, safe) => worktrees.closeAt(root, force, workingIn, safe),
    answerLeaving: (answers) => worktrees.answerLeaving(answers),
    // The person waits for the answer.
    lookUp: (asked) => forges.lookNow(asked, 1_500),
    holds: (root) => worktrees.holds(root),
    onMade: (listener) => worktrees.onMade(listener),
    onClosed: (listener) =>
      worktrees.onChanged((change) => {
        if (change.type === "removed") listener(change.root)
      }),
    fetch: (commonDirs) => worktrees.fetchNow(commonDirs),
    origin: (commonDir) => worktrees.originStatus(commonDir),
    projectFolder: (projectId) => {
      try {
        return store.project(projectId).cwd
      } catch {
        return undefined
      }
    },
    snapshots,
    held: () => secrets(agents.environment()),
    ...(memory !== undefined && { memory }),
  })
  const checkouts = new MainCheckouts({
    moved: (commonDir) => worktrees.moved(commonDir),
    update: (commonDir) => worktrees.update(commonDir),
  })
  // The handle of an agent's terminal, none where it has gone.
  const handleOfOrNone = (terminalId: string): string | undefined => {
    try {
      return terminals.get(terminalId).handle ?? undefined
    } catch {
      return undefined
    }
  }
  // Every repository of every project against its origin's main: what a move of main brought, and
  // who is told of it (agents working in the repository's own checkout).
  const mainSync = new MainSync({
    projects: () => store.projects().map(({ id, cwd }) => ({ id, cwd })),
    keepMain: () => keepMainOn(),
    moved: (commonDir) => worktrees.moved(commonDir),
    update: (commonDir) => worktrees.update(commonDir),
    // The pull requests of the worktrees agents hold in a repository, as the forge knows them.
    own: (commonDir) =>
      worktrees.all().flatMap((row) => {
        const pull =
          row.commonDir === commonDir ? forges.pullRequest(commonDir, row.branch) : undefined
        if (!pull) return []
        const handle = row.terminalId === null ? undefined : handleOfOrNone(row.terminalId)
        return [{ number: pull.number, title: pull.title, handle }]
      }),
    landed: ({ home, name, landing, ref }) => {
      // Agents on another branch see no file change when only the local main branch moved: no notice.
      if (ref) return
      const text = mainNotice(name, landing)
      void terminals
        .whereabouts()
        .then((all) => {
          for (const terminalId of terminalsToTell(checkoutsOf(all), home))
            terminals.messaging.notice(terminalId, text)
        })
        .catch((error: unknown) =>
          log.warn("worktrees.main-notice-failed", "Novadeck could not tell agents main moved", {
            err: error,
          }),
        )
    },
  })
  const uploads = new Uploads(options.uploads)
  void uploads.sweepOld()
  return {
    store,
    shellFiles,
    rewriteShellFiles,
    agents,
    accounts,
    alive,
    terminals,
    shipping,
    nova,
    novaTickets,
    items,
    projects,
    works,
    checkouts,
    mainSync,
    forges,
    worktrees,
    snapshots,
    uploads,
    voice,
    murmur,
    jobs,
    sealer,
    rootFolder,
    tour,
    activity,
    clients,
    seen,
  }
}

const tooNew = (): DomainError =>
  new DomainError("CONFLICT", "A newer Novadeck wrote this workspace. Update Novadeck to open it.")

/**
 * What stands in for a runner whose workspace a newer Novadeck wrote: it owns nothing, and
 * tells every client that proves itself why (`WORKSPACE_TOO_NEW`).
 */
const refusingRunner = (): Runner => ({
  // A client that proves itself is told why, and nothing else is served. The runner stays
  // up, so a client that retries is told again instead of finding a process that crashed.
  sessions: createSessions({
    revision: compatibility.revision,
    oldestClient: compatibility.oldestClient,
    router: {},
    admit: () => {
      throw new ORPCError("WORKSPACE_TOO_NEW", {
        status: errors.WORKSPACE_TOO_NEW.status,
      })
    },
  }),
  // Its devices are in the workspace it can't open: only the owner is told why.
  links: {
    verify: () => false,
    arrived: () => {},
    invite: () => {
      throw tooNew()
    },
    join: () => Promise.reject(tooNew()),
  },
  invite: () => Promise.reject(tooNew()),
  device: () => undefined,
  allows: () => false,
  machines: () => false,
  account: {
    signIn: () => ({ refused: "off" }),
    signOut: () => false,
    cookie: () => "",
    clearCookie: () => "",
    signsIn: () => false,
  },
  snapshotBytes: 0,
  persist: () => {},
  close: () => Promise.resolve(),
  id: null,
  listening: () => {},
})

/**
 * Owns shells and workspace metadata, independent of how clients reach it. Over a workspace
 * database a newer runner wrote, it refuses every client instead (see `refusingRunner`).
 */
export const createRunner = (options: RunnerOptions = {}): Runner => {
  // A runner over a database file holds its folder, before it opens anything there.
  const lock =
    options.database === undefined || options.database === ":memory:"
      ? undefined
      : takeRunnerLock(dirname(options.database), {
          ...(options.lockWaitMs !== undefined && { waitMs: options.lockWaitMs }),
        })
  let runner: Runner
  try {
    runner = startRunner(options)
  } catch (error) {
    if (!(error instanceof WorkspaceTooNewError)) {
      lock?.release()
      throw error
    }
    log.error("workspace.too-new", "A newer Novadeck wrote the workspace database", {
      err: error,
    })
    runner = refusingRunner()
  }
  return lock === undefined ? runner : holding(runner, lock, options.version ?? null)
}

// `runner` as the holder of its folder's lock: its `runner.json` says who it is, and goes
// with the lock once it has closed.
const holding = (runner: Runner, lock: RunnerLock, version: string | null): Runner => {
  let port: number | null = null
  let commands: CommandListener | undefined
  let closing: Promise<void> | undefined
  // A file that can't be written (a full disk) leaves the runner running, unnamed there.
  const announce = () => {
    if (closing) return
    try {
      lock.announce({
        pid: process.pid,
        port,
        version,
        revision: compatibility.revision,
        id: runner.id,
        ...(commands !== undefined && { commands: commands.endpoint }),
      })
    } catch (error) {
      log.warn("runner-file.failed", "Novadeck could not write the runner's file.", {
        data: { folder: lock.folder },
        err: error,
      })
    }
  }
  announce()
  // The `novadeck` command finds it by that file. Without it, the runner runs all the same.
  // A runner refusing every client has Machines off, but its links say the real reason.
  const commanded = {
    machines: () => runner.id === null || runner.machines(),
    links: {
      invite: (way?: InviteWay) => runner.invite(way),
      join: (address: string, invite: string) => runner.links.join(address, invite),
    },
  }
  const listened = listenForCommands((args, out) => runCommand(args, commanded, out)).then(
    (listener) => {
      commands = listener
      announce()
    },
    (error: unknown) =>
      log.warn("command.unavailable", "The novadeck command can't reach this runner.", {
        err: error,
      }),
  )
  return {
    ...runner,
    listening(taken) {
      runner.listening(taken)
      port = taken
      announce()
    },
    close() {
      closing ??= (async () => {
        // The runner at once, as it saves every terminal before anything else.
        const ended = runner.close()
        // A failure is thrown below, once the command's listener has closed.
        ended.catch(() => {})
        try {
          await listened
          await commands?.close().catch(() => {})
        } finally {
          await ended.finally(() => lock.release())
        }
      })()
      return closing
    },
  }
}

/**
 * Logs a failure a client was answered with: one the contract names, by its code alone, as
 * the client is told, at info, as a page asking for what just went is routine; any other,
 * which the client sees as an internal error, as an error with its stack.
 */
const logFailure = (path: readonly string[], error: unknown): void => {
  const code: unknown = (error as { code?: unknown } | undefined)?.code
  const procedure = path.join(".")
  if (
    error instanceof DomainError ||
    error instanceof TerminalError ||
    error instanceof TourError ||
    error instanceof ORPCError
  )
    log.info("rpc.failed", "A call failed as the contract says.", {
      data: { path: procedure, code: typeof code === "string" ? code : null },
    })
  else
    log.error("rpc.failed", "A call failed unexpectedly.", {
      data: { path: procedure, code: null },
      err: error,
    })
}

const startRunner = (options: RunnerOptions): Runner => serveWired(options, wire(options))

/**
 * The runner's parts (`wire`) served: its router, the sessions clients and linked runners
 * call it through, its devices and its links. `createRunner` serves the parts it wires; the
 * end-to-end deck serves its own, so two decks link as two runners do. Internal: not exported
 * from the package.
 */
export const serveWired = (options: RunnerOptions, parts: ReturnType<typeof wire>): Runner => {
  const {
    store,
    shellFiles,
    rewriteShellFiles,
    alive,
    terminals,
    shipping,
    nova,
    novaTickets,
    items,
    agents,
    accounts,
    projects,
    works,
    checkouts,
    mainSync,
    forges,
    worktrees,
    snapshots,
    uploads,
    voice,
    murmur,
    jobs,
    sealer,
    rootFolder,
    tour,
    activity,
    clients,
    seen,
  } = parts
  let closing: Promise<void> | undefined
  // What its host follows (`host.*`, and the callbacks below): whether agents work, whether
  // any is installed and whether one ran, followed from the first to ask.
  const host: Host = new Host({
    ...options.host,
    follow: () => {
      watchWorking(
        terminals.watch(workingWatcher),
        (working) => {
          host.workingChanged(working)
          options.working?.(working)
        },
        (id) => terminals.scheduledUntil(id),
      ).catch((error: unknown) =>
        log.error("working.failed", "Novadeck stopped following whether agents work", {
          err: error,
        }),
      )
      agents.anyInstalled().then(
        (found) => {
          host.found(found)
          options.agentsFound?.(found)
        },
        (error: unknown) =>
          log.error(
            "harnesses.found-failed",
            "Novadeck could not tell whether agents are installed",
            { err: error },
          ),
      )
      watchAgentRan(
        terminals.watch(agentRanWatcher),
        () => {
          host.ran()
          options.agentRan?.()
        },
        {
          skipped: (folder) => tour.inToursPlace(folder),
          closedAgentFolders: () => store.closedAgentFolders(),
        },
      ).catch((error: unknown) =>
        log.error("agent-ran.failed", "Novadeck stopped following whether an agent ran", {
          err: error,
        }),
      )
    },
  })
  // A runner an app started (`host`), or told by callback, follows from its start, so an agent
  // that runs before the app's connection asks is counted; any other from the first to ask.
  if (options.host || options.working || options.agentsFound || options.agentRan) host.follow()
  // Signing in a phone or browser, and the runner's own page, wait for the person's
  // Machines switch, a preference every frontend of theirs carries here (the UI's
  // `machines`), read at each call.
  const machinesOn = (): boolean => store.settings.preferences().values.machines === "true"
  const identity = runnerIdentity(store.settings.runnerId(), options.name)
  const preferences = keptPreferences(store.settings)
  // A desktop app's listener for other devices: its address is the runner's public one while
  // it listens, and its page is served then. It serves the runner once there is one (`served`).
  let served: Runner | undefined
  const listen = options.listen
  const listening =
    listen === undefined
      ? undefined
      : new Listening({
          store: store.settings,
          machines: machinesOn,
          open: async (port) => {
            const { openRunner } = await import("./server.js")
            if (served === undefined) throw new Error("The runner isn't made yet.")
            return openRunner(served, {
              hostname: listenerHost,
              port,
              // Its own page and its devices' pages only.
              origins: [],
              ...(listen.web !== undefined && { web: listen.web }),
            })
          },
        })
  const listenerPage = { pageBuilt: () => pageIn(listen?.web) }
  const address = listening ? () => listening.address() : options.publicUrl
  const noAddress = listening
    ? 'Set up "Direct access to this computer" in Preferences > Machines > Advanced.'
    : undefined
  const journal = new PoolJournal(store.queries)
  let pool: Pool | undefined
  const devices = new Devices(store.devices, {
    pool: {
      current: () => pool?.state.devicePool(),
      recordRevoke: (item) => pool?.handoffs.record(item),
      afterCommit: (effect) => journal.afterCommit(effect),
      changed: (id) => {
        tunnel.refreshPins(id)
        links.refreshPool()
        void pool?.delivery.flush()
      },
    },
    publicUrl: address,
    machines: machinesOn,
    // Runners on one host share its cookies: each has its own.
    cookie: `novadeck-device-${identity.id}`,
    ...(listening !== undefined
      ? { listener: () => (listening.on() ? listenerPage : undefined) }
      : options.listener !== undefined && { listener: options.listener }),
    ...(noAddress !== undefined && { noAddress }),
  })
  // The tunnel: a phone reaches this computer through a relay. A desktop app's waits for the
  // person's Machines switch; a server's runs as its owner set it.
  let linkLoaded: Promise<Link | undefined> | undefined
  const tunnel = new Tunnel({
    runnerId: identity.id.toLowerCase(),
    records: store.tunnel,
    devices,
    sessions: () => served?.sessions,
    link: () => (linkLoaded ??= loadLink(options.tunnel?.link)),
    ...(options.tunnel?.relay !== undefined && { defaultRelay: options.tunnel.relay }),
    ...((options.tunnel?.web ?? listen?.web) !== undefined && {
      web: (options.tunnel?.web ?? listen?.web)!,
    }),
    snapshotBytes: options.terminals?.snapshotBytes ?? 32 * 1024 * 1024,
    ...(listen !== undefined && { allowed: machinesOn }),
    links: () => relays.onMain(),
  })
  const relays: LinkRelays = new LinkRelays({
    queries: store.queries,
    main: tunnel,
    links: () => links,
    tunnel: {
      runnerId: identity.id.toLowerCase(),
      devices: { verify: (credential) => devices.verify(credential) },
      sessions: () => served?.sessions,
      link: () => (linkLoaded ??= loadLink(options.tunnel?.link)),
      snapshotBytes: options.terminals?.snapshotBytes ?? 32 * 1024 * 1024,
    },
    ...(listen !== undefined && { allowed: machinesOn }),
  })
  const links: Links = new Links({
    records: store.links,
    self: identity,
    ...(address !== undefined && { publicUrl: address }),
    ...(noAddress !== undefined && { noAddress }),
    ...(options.linkSocket !== undefined && { socket: options.linkSocket }),
    relay: {
      open: relayDialler(options.tunnel?.link),
      paired: (id, session) => relays.paired(id, session),
      changed: () => relays.settle(),
    },
  })
  pool = new Pool({
    self: identity,
    links,
    devices,
    tunnel,
    store,
    journal,
    ...(options.tunnel?.relay && { relay: options.tunnel.relay }),
    adoption: options.tunnel?.adoption !== false,
    enabled: machinesOn,
  })
  // A server install's updates: the newest release on its channel, and an update a frontend
  // starts, followed across the restart that ends this runner.
  const serverUpdates = options.server === undefined ? undefined : new ServerUpdates(options.server)
  // Messages between this runner's agents and linked runners', over the links.
  const linkMessages = new LinkMessages({
    links,
    records: store.links,
    messaging: terminals.messaging,
    roster: (now) => terminals.peers.roster(now),
    projects: () => store.projects().map(({ id, name }) => ({ id, name })),
    self: identity.id,
    door: () => devices.door(),
    server: () => serverUpdates?.state() ?? null,
  })
  // The person's frontends as devices of linked runners, and the revokes that follow them.
  const linkDevices = new LinkDevices({
    links,
    records: store.links,
    devices,
    deviceRecords: store.devices,
    appId: () => store.settings.appId(),
    poolKey: (id) => pool?.isPoolKey(id) ?? false,
  })
  const sessions = createSessions({
    revision: compatibility.revision,
    oldestClient: compatibility.oldestClient,
    server: identity,
    router: createRouter({
      desktop: options.host !== undefined,
      computer: terminals.computer,
      host,
      store,
      terminals,
      accounts,
      feedback: terminals.feedback,
      history: terminals.history,
      works,
      checkouts,
      mainSync,
      forges,
      projects,
      ...(options.home !== undefined && { home: options.home }),
      items,
      agents,
      uploads,
      voice,
      murmur,
      transcriptsAvailable: () => transcriptsAvailable(sealer),
      // Looked for each time they're asked, so a shell installed meanwhile is offered, on the
      // person's login PATH, where the terminals look for the picked one too.
      shells: () =>
        terminalShells(
          options.terminals?.shell ?? systemShell(),
          (options.terminals?.shellSearch ?? (() => ({ env: agents.environment() })))(),
        ),
      closing: () => closing !== undefined,
      settingsSaved: () => rootFolder.ensure(),
      // The shipping gate's switch: Claude's per-launch settings and Codex's plugin carry its
      // hooks, so they are written again, and a Codex copy that differs is installed again.
      shipping,
      ...(nova && { nova }),
      // Whether the tour is worth offering: Nova's free model has money left for it.
      freeModel: () => novaTickets.open(),
      shippingSwitched: () => {
        // Switched off, its open cards and permits end, and the terminals' summaries say so.
        shipping.switched()
        void shellFiles
          .then(() => rewriteShellFiles())
          .then(() => agents.refresh(true))
          .catch((error: unknown) =>
            log.error("shipping.rewrite-failed", "Novadeck could not write the gate's hooks", {
              err: error,
            }),
          )
      },
      tour,
      activity,
      clients,
      seen,
      devices,
      links,
      linkMessages,
      linkDevices,
      pool,
      preferences,
      ...(listening !== undefined && { listening }),
      tunnel,
      ...(serverUpdates !== undefined && { server: serverUpdates }),
    }),
    // What each principal may call: the owner everything, a device all but adding one, a
    // linked runner only what links call, once its hello passed, and an invite only pairing.
    permits: (session, path) => {
      if (
        links.restricted(session) &&
        !["link.hello", "link.tunnel", "link.device", "link.drop"].includes(path.join("."))
      )
        return false
      return permits(session, path, (greeting) => links.greetedOn(greeting))
    },
    error: apiError,
    failed: logFailure,
    // Each line names the device a session proved itself as, by its id: null for the owner.
    admit: (session) => {
      log.info("client.connected", "A client connected.", {
        data: { session: session.id, ...principalData(session) },
      })
      // A second handshake can replace the principal without closing the socket.
      if (session.authenticated) pool?.endSession(session, "replaced")
    },
    // Whatever a client held through a session it lost or replaced: its shells keep running.
    closed: (session) => {
      log.info("client.closed", "A client's session ended.", {
        data: { session: session.id, ...principalData(session) },
      })
      pool?.endSession(session, "closed")
      links.ended(session)
      activity.release(session.id)
      clients.release(session.id)
      tunnel.release(session)
      seen.release(session.id)
      terminals.release(session.id)
      works.release(session.id)
      voice.release(session.id)
      murmur.release(session.id)
      // Last, and never failing the rest: a store that can't write (a full disk) only misses
      // when the device was last seen.
      if (!closing)
        try {
          devices.ended(session)
        } catch (error) {
          log.warn("device.unseen", "Novadeck could not note when a device was last seen.", {
            err: error,
          })
        }
    },
  })
  devices.serve(sessions)
  links.serve(sessions)
  // Existing verified links must reconsider admission when Machines changes, even without
  // a desktop listener or a new connection. A desktop listener and tunnel follow it too.
  preferences.onChange((key) => {
    if (key !== "machines") return
    links.refreshPool()
    if (listening !== undefined) {
      void listening.sync().catch(() => {})
      if (machinesOn()) tunnel.start()
      else tunnel.suspend()
      relays.settle()
    }
  })
  served = {
    sessions,
    id: identity.id,
    listening: () => {},
    device: (token, upgrade) => devices.verify(token, upgrade),
    account: devices,
    allows: (origin) => devices.allows(origin),
    machines: machinesOn,
    links,
    invite: async (way) =>
      (way ?? (links.direct() ? "direct" : "relay")) === "direct"
        ? links.invite()
        : links.invite(await relays.address()),
    snapshotBytes: options.terminals?.snapshotBytes ?? 32 * 1024 * 1024,
    persist: () => {
      if (!closing) terminals.persist()
    },
    close() {
      closing ??= (async () => {
        // No other device comes in once the runner closes. A listener slow to close (a phone's
        // request in flight) holds back no terminal's last save: it is waited for 2 s at most.
        if (listening !== undefined)
          await Promise.race([
            listening.close(),
            new Promise((resolve) => setTimeout(resolve, 2_000).unref()),
          ])
        pool?.close()
        relays.close()
        tunnel.close()
        serverUpdates?.close()
        linkMessages.close()
        linkDevices.close()
        links.close()
        await alive.close()
        // No new removal starts once the runner closes; one under way ends before the store.
        const tidying = worktrees.stop()
        try {
          await terminals.shutdown()
        } finally {
          // After the terminals, whose leftovers it lists and ends as they close.
          jobs?.close()
          await forges.close()
          await works.close()
          await tidying
          // After both that take snapshots: the items ended with the terminals.
          await snapshots.close()
          // Downloads and the engine use no records, but end before the store they ask;
          // the store closes even if they fail to.
          try {
            await voice.close()
          } finally {
            try {
              await murmur.close()
            } finally {
              store.close()
            }
          }
        }
      })()
      return closing
    },
  }
  // Listens where the person last set it, once there is a runner to serve.
  if (listening !== undefined) void listening.sync().catch(() => {})
  // The tunnel comes up where the person left it on.
  tunnel.start()
  relays.start()
  serverUpdates?.start()
  return served
}

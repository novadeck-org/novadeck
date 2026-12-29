import { transcript as transcriptOf } from "@novadeck/emulator/headless"
import type { Install, Model } from "@novadeck/harness-core/harness"
import { hookShellSlackMs } from "@novadeck/harness-core/hook-command"
import { defaultAgentMode, type InboxEntry } from "@novadeck/protocol"
import type {
  AgentDetail,
  SliceChange,
  AgentName,
  InterruptResult,
  Approval,
  ApprovalAnswer,
  TerminalAttached,
  TerminalChange,
  TerminalEvent,
  TerminalMessages,
  TerminalRings,
  TerminalMove,
  TerminalMoved,
  TerminalRequest,
  RequestAnswer,
  TerminalRequestAnswer,
  TerminalSummary,
  TranscriptChange,
} from "@novadeck/protocol"
import { relayPath } from "@novadeck/relay"
import { createTerminalHost, type Terminal, type TerminalHost } from "@novadeck/terminal/host"
import { Trees, type ProcessTrees, type Pty, type PtyOptions } from "@novadeck/terminal/pty"
import { afterKeys, emptyLine, startsCommands, withLocale } from "@novadeck/terminal/shell"
import { keysOf } from "@novadeck/tui-input"

import type { PlanText } from "../companions/content.js"
import type { CompanionItems, TerminalPlace } from "../companions/items.js"
import type { ItemRecord } from "../companions/records.js"
import { DomainError } from "../errors.js"
import { blocking } from "../harnesses/activity.js"
import { holderOf } from "../harnesses/bindings.js"
import { deliveredKeys, harnesses } from "../harnesses/registry.js"
import { Feedback } from "../messaging/feedback.js"
import { Inbox, type AskAnswer } from "../messaging/inbox.js"
import { Messaging } from "../messaging/messaging.js"
import type { AgentsAnswer, SendAnswer, TeamAnswer } from "../messaging/sending.js"
import { systemShell } from "../shell/choices.js"
import { stripInherited } from "../shell/inherited.js"
import { type Ack, type Call } from "../shell/reports.js"
import { answeredCard } from "../shipping/held.js"
import type { Shipping } from "../shipping/service.js"
import type { HintFacts } from "../voice/hint.js"
import { ownedWorktrees, worktreeHost, type WorktreesWiring } from "../worktrees/calls.js"
import { Approvals } from "./approvals.js"
import { Bindings } from "./binding/facts.js"
import { resumeOf } from "./binding/moved-resume.js"
import { Moved } from "./binding/moved.js"
import { Reports, type ReportsHost } from "./binding/reports.js"
import { Shown } from "./binding/shown.js"
import { savedSession } from "./binding/standing.js"
import { callerOf } from "./callers.js"
import { Calls } from "./calls.js"
import type { ClientWindows } from "./client-windows.js"
import { type CloseAnswer } from "./closes.js"
import { coalesced } from "./coalesce.js"
import { expectedAgent } from "./commands.js"
import { Companion, type Whereabouts } from "./companion.js"
import { carriedBy } from "./context-notice.js"
import { Controls } from "./controls.js"
import { conversationDetail } from "./conversation.js"
import { Murmur } from "./descriptions.js"
import { agentWorking } from "./doorbell-host.js"
import { EarlyReports } from "./early-reports.js"
import {
  closing,
  shutdownTreeGraceMs,
  shutdownTreesMs,
  stopBeforeClose,
  stopBeforeQuit,
  treeGraceMs,
} from "./ending.js"
import { failed } from "./failures.js"
import { Hibernation } from "./hibernation.js"
import { historyHost } from "./history-host.js"
import { ClosedTerminals, type Plan } from "./history.js"
import { HostWatch } from "./host-watch.js"
import { restored } from "./interrupted.js"
import { Launcher, startedIn, startFailed } from "./launching.js"
import { listTerminals } from "./listing.js"
import { Moves, type MoveSessions } from "./moves.js"
import { forgetPrompts, markPrompt, murmurHost } from "./murmur-host.js"
import { Names } from "./names.js"
import { noNudges } from "./nudges.js"
import { openAlone } from "./open-alone.js"
import { OpenRequests } from "./opens.js"
import { safeFolder, type TerminalOptions } from "./options.js"
import { TerminalPeers } from "./peers-host.js"
import { PendingOwners } from "./pending-owners.js"
import { positive } from "./positive.js"
import { QueueNotices, queueEntries } from "./queue-notices.js"
import type { Record } from "./record.js"
import { createTranscriptRedactor } from "./redaction.js"
import { reportKeeps } from "./report-keeps.js"
import { showRestored } from "./restored.js"
import {
  cancelResume,
  Claims,
  endExpecting,
  restartedTask,
  resumeFolder,
  resumeNote,
  sessionHeldElsewhere,
} from "./resumes.js"
import { alive, busyReader, markBusy, Sampler, shellProcess } from "./sampling.js"
import { hasRun, keptState, type TerminalRecords } from "./saved-terminals.js"
import { Saves } from "./saving.js"
import { scheduledUntil } from "./schedules.js"
import { ShellCommands } from "./shell-commands.js"
import { Sleepers } from "./sleepers.js"
import { slicingOf } from "./slices.js"
import { StartupWatch, startupDelayMs } from "./startup-watch.js"
import { Streams } from "./streams.js"
import { noAgent, summaryOf, type AgentSummary } from "./summary.js"
import { openedWith, renamed as renamedTo, summaryTitle, unnamed, type Naming } from "./titles.js"
import { transcriptImage, type ImageAsk, type OwnImage } from "./transcript-images.js"
import { followTranscript } from "./transcripts.js"
import { Typing, type InterruptInput, type Prompted, type PromptInput } from "./typing.js"
import type { WakeAsks } from "./wake-asks.js"

type Create = {
  id: string
  sessionId: string
  cwd: string
  cols: number
  rows: number
  restore?: boolean | undefined
  resume?: AgentName | undefined
  /** Runs once at the shell's first prompt; never with `restore` or `resume`. */
  command?: string | undefined
  /** Its title; a restored one keeps its saved title, and a new one takes its session's next default. */
  title?: string | undefined
  /** The agent's request it answers, whose opener it is opened for, with the title asked for. */
  requestId?: string | undefined
  /** The person is looking at it: a wake that can't resume its agent starts a plain shell. */
  seen?: boolean | undefined
  /** The History row it restores (see `ClosedTerminals.restore`); with nothing else but the session and size. */
  closed?: string | undefined
}
type Size = { cols: number; rows: number }
type Attach = { terminalId: string; afterSequence?: number; mode?: "control" | "observe" }

/**
 * Owns PTYs for one runner lifetime. Exited, unattached records are retained up to a
 * bound, and evicted oldest first beyond it or when a capped runner needs room.
 */
export class Terminals {
  private readonly records = new Map<string, Record>()
  private readonly busyRead = busyReader(
    () => this.records.values(),
    () => this.trees,
  )
  private readonly pendingOwners = new PendingOwners()
  /** Who controls each terminal, and how control moves between clients. */
  readonly controls = new Controls({
    terminals: () => [...this.records].map(([id, { terminal }]) => [id, terminal] as const),
    terminal: (id) => this.record(id).terminal,
    clients: () => this.options.clients,
  })
  /** Agents' requests for a new terminal, on their way to the client, or made here with none. */
  private readonly opens = new OpenRequests(
    () => this.options.clients,
    (request, owner) => openAlone(this, this.options.creatingIn, request, owner),
  )
  /** Agents' requests to close a terminal, on their way to the client that asks the person. */
  private readonly confirms = new Approvals(() => this.options)
  /** Samples running terminals' foreground processes. */
  private readonly sampler: Sampler<Record>
  /** The host's CPU and memory and who uses them, for agents' listings and strain notices. */
  private readonly load = new HostWatch({
    stopping: () => this.stopping,
    records: () => this.records.values(),
    trees: () => this.trees,
    messaging: () => this.messaging,
  })
  /** Tells terminals of a long queue for a runner kind others in their session hold. */
  private readonly queueNotices = new QueueNotices({
    entries: () =>
      queueEntries(this.records.values(), (id) => ownedWorktrees(this.options.worktrees, id)),
    notice: (id, text) => this.messaging.notice(id, text),
    stopping: () => this.stopping,
  })
  /** The commands run in an agent's own shell mode, shown while a process of theirs lives. */
  private readonly shellCommands = new ShellCommands<Record>({
    profile: (record) => this.typing.boxOf(record),
    announce: (record) => this.announce(record),
    trees: () => this.trees,
    stopping: () => this.stopping,
  })
  private readonly startups: StartupWatch<Record>
  private readonly early = new EarlyReports(() => startupDelayMs(this.options.platform))
  /** Moves terminals between the sessions of their project. */
  private readonly moves: Moves
  /** Who reads the terminals: their watchers, and each one's detail and messages readers. */
  private readonly streams: Streams<Record>
  /** Names terminals: their handles, and the titles people give them. */
  private readonly names: Names<Record>
  /** What agents show beside their terminals, and the plans they keep there. */
  private readonly companion: Companion
  /** The agent bound to each terminal: its facts, its sources, and the ends of its binding. */
  private readonly bindings: Bindings
  /** An agent's own prompt as its harness shows it, and whether its hooks run there. */
  private readonly shown: Shown
  /** The hooks' reports and asks of each terminal's agents, taken in the order they came. */
  private readonly reporting: Reports
  private readonly moved: Moved
  /**
   * Everything that types into terminals' agents, through one input queue per terminal:
   * the doorbell, prompts, interrupts and answers, with the dialogs it reads.
   */
  private readonly typing: Typing
  /** The tool calls agents make through Novadeck's MCP server. */
  private readonly calls: Calls
  readonly computer: Calls["computer"]
  /** How terminals' shells start, and the runner's shell integration. */
  private readonly launcher: Launcher
  /** Sessions given out to resume, and the terminal each went to. */
  private readonly claims: Claims
  /** Terminals whose agents sleep, saved with no shell until someone needs them. */
  private readonly sleepers: Sleepers
  /** Stops idle agents to rest as sleepers. */
  private readonly hibernation: Hibernation
  private readonly options: Required<
    Omit<
      TerminalOptions,
      | "env"
      | "baseEnv"
      | "shellArgs"
      | "shellFiles"
      | "nova"
      | "records"
      | "closed"
      | "projects"
      | "worktrees"
      | "historyTimes"
      | "handleOrder"
      | "handleCooldown"
      | "shims"
      | "connected"
      | "transcripts"
      | "transcriptMs"
      | "transcriptShutdownMs"
      | "redactor"
      | "sealer"
      | "transcriptKeyMs"
      | "clients"
      | "projectFolder"
      | "messages"
      | "inbox"
      | "projectOf"
      | "doorbell"
      | "prompts"
      | "interrupts"
      | "answers"
      | "install"
      | "models"
      | "hooksTrusted"
      | "items"
      | "describer"
      | "murmurTimes"
      | "pty"
      | "hibernateAfterMinutes"
      | "away"
      | "agentMode"
      | "shipping"
      | "hibernation"
      | "connections"
    >
  > & {
    env: NodeJS.ProcessEnv
    shellArgs: readonly string[] | undefined
    records: TerminalRecords | undefined
    clients: ClientWindows | undefined
    projectFolder: ((sessionId: string) => string | undefined) | undefined
    projectOf: ((sessionId: string) => string | undefined) | undefined
    worktrees: WorktreesWiring | undefined
    shipping: Shipping | undefined
    shims: () => Promise<readonly AgentName[]>
    connected: (agent: AgentName) => Promise<boolean>
    install: (agent: AgentName) => Promise<Install | undefined>
    models: (agent: AgentName) => Promise<readonly Model[]>
    hooksTrusted: ((agent: AgentName, cwd: string) => Promise<boolean | undefined>) | undefined
    items: CompanionItems | undefined
  }
  /** Windows' process trees, which a closed terminal's programs are ended by. */
  private readonly trees: ProcessTrees
  /** The terminals' hosting: their limits, close, eviction and shutdown. */
  private readonly host: TerminalHost
  /** How terminals' ptys start, the platform their ending follows, and their scopes. */
  private readonly pty: PtyOptions
  /** Saves terminals for restoring, and reads them back. */
  private readonly saves: Saves
  /** Agents' messages to each other, and how each terminal's agent takes them. */
  readonly messaging: Messaging
  private readonly inbox: Inbox
  /** Agents' feedback drafts, held in memory for the app's feedback card. */
  readonly feedback: Feedback
  /** What agents messaging each other, and the runner API about their messages, are answered. */
  readonly peers: TerminalPeers
  /** Describes terminals with murmur; undefined without a describer. */
  private readonly murmur: Murmur | undefined
  /** The terminals closed in the last 7 days, which History lists and restores. */
  readonly history: ClosedTerminals
  /** Terminals closed in this runner's lifetime, which no create brings back. */
  private readonly closedIds = new Set<string>()
  private readonly closingRecords = new WeakMap<Record, Promise<void>>()
  /** Sessions going or gone, in which no terminal starts again; History keeps a lone one's. */
  private readonly closingSessions = new Map<string, "project" | "session">()
  private stopping = false
  /** The runner has stopped: its records may be closed, and nothing reads or forgets them. */
  private stopped = false
  private shutdownPromise: Promise<void> | undefined

  constructor(options: TerminalOptions = {}) {
    this.options = {
      shell: options.shell ?? systemShell(),
      shellArgs: options.shellArgs,
      shellChoice: options.shellChoice ?? (() => undefined),
      shellSearch: options.shellSearch ?? (() => ({ env: this.options.env })),
      env: withLocale({
        ...(options.baseEnv ?? process.env),
        ...options.env,
        TERM: "xterm-256color",
      }),
      freshPath: options.freshPath ?? options.baseEnv === undefined,
      maxTerminals:
        options.maxTerminals === undefined
          ? Number.POSITIVE_INFINITY
          : positive(options.maxTerminals, 1),
      maxRetained: positive(options.maxRetained, 32),
      historyBytes: positive(options.historyBytes, 1024 * 1024),
      subscriberBytes: positive(options.subscriberBytes, 4 * 1024 * 1024),
      snapshotBytes: positive(options.snapshotBytes, 32 * 1024 * 1024),
      ackWindowBytes: positive(options.ackWindowBytes, 256 * 1024),
      processPollMs: positive(options.processPollMs, 1000),
      records: options.records,
      shims: options.shims ?? (() => Promise.resolve([])),
      connected: options.connected ?? (() => Promise.resolve(true)),
      saveMs: positive(options.saveMs, 5000),
      transcriptChars: positive(options.transcriptChars, 256 * 1024),
      clients: options.clients,
      creatingIn: options.creatingIn ?? ((_sessionId, work) => work()),
      projectFolder: options.projectFolder,
      projectOf: options.projectOf,
      worktrees: options.worktrees,
      shipping: options.shipping,
      openMs: positive(options.openMs, 6_000),
      install: options.install ?? (() => Promise.resolve(undefined)),
      models: options.models ?? (() => Promise.resolve([])),
      openPolicy: options.openPolicy ?? (() => ({})),
      asksAtOnce: options.asksAtOnce ?? (() => false),
      hooksTrusted: options.hooksTrusted,
      items: options.items,
      platform: options.platform ?? process.platform,
      relay: options.relay ?? relayPath,
    }
    // Child programs do not need the runner's network capability, nor the identity of a
    // Novadeck terminal the runner itself was started from.
    stripInherited(this.options.env, options.pty?.platform)
    this.trees = options.pty?.trees ?? new Trees(async () => this.options.relay)
    this.pty = {
      ...options.pty,
      trees: this.trees,
      platform: options.pty?.platform ?? process.platform,
    }
    this.host = createTerminalHost({
      // Each event as the wire sends it, in its envelope.
      eventBytes: (event, terminalId) =>
        Buffer.byteLength(JSON.stringify({ ...event, terminalId })),
      limits: this.options,
      scrollback: 1000,
      kill: { graceMs: 1000, treeGraceMs, shutdownTreesMs, shutdownTreeGraceMs },
      trees: this.trees,
      ...closing(this.records),
      pty: this.pty,
      failed: failed.terminal,
    })
    this.host.on("evicted", (id, terminal) => this.evicted(id, terminal))
    this.launcher = new Launcher(this.options, {
      stopping: () => this.stopping,
      scopes: this.pty.scopes,
      handlers: {
        report: (report) => this.moved.report(report),
        ask: (report, deadline, gate) => this.moved.ask(report, deadline, gate),
        gating: (agent, event) => options.shipping?.gating(agent, event) ?? false,
        ack: (ack) => this.moved.ack(ack, (own) => this.acknowledge(own)),
        call: (call) => this.moved.call(call, (own) => this.calls.call(own)),
        serves: (from, gone) => this.moved.serves(from, gone),
        tools: (from, session, listed) => {
          if (!from.background && callerOf(this.records, from))
            this.typing.mcpSession(from.terminalId, session, listed)
        },
      },
    })
    this.claims = new Claims({
      boundElsewhere: (terminalId, agent, session) =>
        sessionHeldElsewhere(this.records.values(), terminalId, agent, session),
      ...(options.nova && { nova: options.nova }),
    })
    // Read once now, so the first terminal doesn't wait for it; see `Launcher.environment`.
    // After the deletes, as the relay, or PowerShell, that reads it gets this environment.
    if (this.options.freshPath) void this.launcher.environment()
    const redactor = this.options.records
      ? (options.redactor ?? createTranscriptRedactor())
      : undefined
    this.saves = new Saves(
      {
        records: this.options.records,
        saveMs: this.options.saveMs,
        transcriptMs: positive(options.transcriptMs, 30_000),
        shutdownMs: positive(options.transcriptShutdownMs, 1_000),
        transcriptChars: this.options.transcriptChars,
        transcripts: options.transcripts ?? true,
        redactor,
        sealer: options.sealer,
        keyMs: positive(options.transcriptKeyMs, 5_000),
      },
      {
        stopping: () => this.stopping,
        stopped: () => this.stopped,
        records: () => this.records.values(),
      },
    )
    this.sampler = new Sampler<Record>(this.options.processPollMs, {
      stopping: () => this.stopping,
      records: () => this.records.values(),
      sampled: (record) => {
        this.announce(record)
        this.murmur?.sampled(record.summary.id)
      },
    })
    this.load.start()
    this.startups = new StartupWatch<Record>({
      stopping: () => this.stopping,
      records: () => this.records.values(),
      messaging: () => this.messaging,
      shown: () => this.shown,
      screen: (terminalId) => this.typing.screenOf(terminalId),
      changed: (record) => this.announce(record),
    })
    this.streams = new Streams<Record>({
      stopping: () => this.stopping,
      holds: (terminalId) => this.records.has(terminalId) || !!this.sleepers.resting(terminalId),
      detail: (record) =>
        conversationDetail(
          record,
          this.typing.dialogs.view(record.summary.id),
          this.typing.dialogs.answered(record.summary.id),
          this.typing.receipts.view(record.summary.id),
          this.typing.boxes.view(record.summary.id),
          this.options.shipping?.held(record.summary.id),
        ),
      detailOpened: (terminalId) => this.typing.boxes.changed(terminalId),
      messages: (terminalId) => this.messages(terminalId),
      saved: (row) => this.sleepers.summaryOf(row),
      slicing: (terminalId) =>
        slicingOf(
          this.records.get(terminalId),
          this.typing.dialogs.view(terminalId),
          this.messaging.shownAgent(terminalId),
        ),
    })
    // An action card opened, answered or withdrawn changes what the terminal's agent asks.
    this.options.shipping?.attach(this.records, (record) => this.bindings.publishGate(record))
    this.names = new Names<Record>(options, this.saves, this.streams, {
      stopping: () => this.stopping,
      records: () => this.records.values(),
      record: (terminalId) => this.records.get(terminalId),
      projectOf: (sessionId) => this.projectOf(sessionId),
      announce: (record) => this.announce(record),
    })
    this.history = new ClosedTerminals(
      historyHost({
        records: this.records,
        saves: this.saves,
        claims: this.claims,
        kept: options.records,
        closed: options.closed,
        projects: options.projects,
        closingSessions: this.closingSessions,
        stopping: () => this.stopping,
        projectOf: (sessionId) => this.projectOf(sessionId),
        install: (agent) => this.options.install(agent),
        connected: (agent) => this.launcher.connected(agent),
        names: this.names,
        resting: (agent, sessionId) => this.sleepers.holder(agent, sessionId),
        announce: (record) => this.announce(record),
        worktrees: options.worktrees?.service,
      }),
      options.historyTimes,
    )
    this.bindings = new Bindings({
      stopping: () => this.stopping,
      messaging: () => this.messaging,
      typing: () => this.typing,
      companion: () => this.companion,
      install: (agent) => this.options.install(agent),
      announce: (record) => this.announce(record),
      save: (record) => this.saves.save(record, false),
      detailed: (record) => this.streams.detailed(record),
      cards: (id) => this.options.shipping?.cardsOf(id).length ?? 0,
      permits: (id) => this.options.shipping?.held(id).permits.length ?? 0,
      isNova: (agent, transcript) => this.claims.isNova(agent, transcript),
      trackRoot: (record, events, statusLine) =>
        this.reporting.trackRoot(record, events, statusLine),
      rebound: (record) => this.reporting.rebound(record),
      turns: () => ({ inbox: this.inbox, redactor }),
      looked: (record) => this.hibernation.look(record),
      agentMode: () => options.agentMode?.() ?? defaultAgentMode,
      carried: (id) => {
        const sessionId = this.records.get(id)?.summary.sessionId
        const running = [...this.records.values()].filter((each) => each.terminal.exit === null)
        const asleep = sessionId === undefined ? [] : this.sleepers.sleepersOf(sessionId)
        const owned = ownedWorktrees(this.options.worktrees, id)
        return carriedBy(id, [...running, ...asleep], owned, this.inbox.openAsks(id))
      },
      alive,
      pollMs: this.options.processPollMs,
    })
    this.shown = new Shown({
      messaging: () => this.messaging,
      bindings: () => this.bindings,
      typing: () => this.typing,
      queue: (terminalId, work, fallback) => this.reporting.queue(terminalId, work, fallback),
      connected: (agent) => this.launcher.connected(agent),
      install: (agent) => this.options.install(agent),
      env: () => this.options.env,
      options: () => this.options,
      alive,
    })
    const reported: ReportsHost = {
      records: () => this.records,
      messaging: () => this.messaging,
      inbox: () => this.inbox,
      peers: () => this.peers,
      murmur: () => this.murmur,
      bindings: () => this.bindings,
      shown: () => this.shown,
      typing: () => this.typing,
      companion: () => this.companion,
      save: (record) => this.saves.save(record, false),
      connected: (agent) => this.launcher.connected(agent),
      trees: () => this.trees,
      platform: () => this.options.platform,
      worktrees: () => this.options.worktrees,
      shipping: () => this.options.shipping,
    }
    this.reporting = new Reports(reported)
    this.moved = new Moved({ ...reported, token: () => this.launcher.background }, this.reporting)
    this.companion = new Companion(this.options.items, {
      records: () => this.records,
      saved: (terminalId) => this.saves.saved(terminalId),
      projectFolder: safeFolder(this.options.projectFolder),
      peers: () => this.peers,
      stopping: () => this.stopping,
    })
    this.messaging = new Messaging({
      ...(options.messages && { records: options.messages }),
      platform: this.options.platform,
      // A message is kept while either of its terminals is, running or saved.
      exists: (id) => this.records.has(id) || this.saves.identity(id) !== undefined,
      busy: (id) => agentWorking(this.messaging, id, this.live(id)?.bound),
      stopped: (id) => {
        const record = this.records.get(id)
        if (record) this.typing.watchQueue(record)
      },
      held: (id, root, held) => this.reporting.held(id, root, held),
      ...(options.agentMode && { mode: options.agentMode }),
      gated: (agent) => this.options.shipping?.covers(agent) ?? false,
      onWake: (id) => this.sleepers.ask(id),
    })
    this.inbox = new Inbox(
      {
        owner: (id) => this.messaging.inboxOwner(id),
        reply: (id, ask, subject, text, commit, choice) =>
          this.messaging.personReply(id, ask, subject, text, commit, choice),
        replyState: (id) => this.messaging.inboxReply(id),
        forgetReplies: (ids) => this.messaging.forgetResponses(ids),
        changed: (id) => {
          this.streams.messagesChanged(id)
          const record = this.records.get(id)
          if (record) this.bindings.publishReported(record)
          else this.sleepers.publish(id)
        },
        exists: (id) =>
          !this.closedIds.has(id) &&
          (this.records.has(id) || this.saves.identity(id) !== undefined),
        keeps: (rows) => reportKeeps(rows, this.records, this.saves, this.history, this.closedIds),
      },
      options.inbox,
    )
    this.sleepers = new Sleepers({
      messaging: () => this.messaging,
      saves: () => this.saves,
      inbox: () => this.inbox,
      claims: () => this.claims,
      connected: (agent) => this.launcher.connected(agent),
      ...(options.connections !== undefined && { connections: options.connections }),
      resumes: () =>
        this.options.shellArgs === undefined &&
        options.shellFiles !== undefined &&
        startsCommands(this.launcher.startingShell()),
      projectOf: (sessionId) => {
        try {
          return options.projectOf?.(sessionId) ?? sessionId
        } catch {
          return undefined
        }
      },
      held: (id) => this.records.has(id),
      closed: (id) => this.closedIds.has(id),
      record: (id) => this.records.get(id),
      stopping: () => this.stopping,
      away: () => options.away ?? null,
      create: async (row, resume) => {
        const owner = `wake:${row.id}`
        const { id, sessionId, cwd } = row
        try {
          await this.create(
            { id, sessionId, cwd, cols: 80, rows: 24, restore: true, resume },
            owner,
          )
        } finally {
          this.release(owner)
        }
      },
      restorable: (agent, sessionId, settled) => this.history.restorable(agent, sessionId, settled),
      changed: (row) => this.streams.savedChanged(row),
      ended: (id) => this.streams.end(id),
    })
    this.hibernation = new Hibernation(
      {
        stopping: () => this.stopping,
        records: () => this.records.values(),
        minutes: () => options.hibernateAfterMinutes?.() ?? null,
        messaging: () => this.messaging,
        inbox: () => this.inbox,
        approvals: () => this.confirms,
        opens: () => this.opens,
        sleepers: () => this.sleepers,
        detailWatched: (id) => this.streams.detailWatched(id),
        cards: (id) => this.options.shipping?.cardsOf(id).length ?? 0,
        trees: () => this.trees,
        boxHolds: (record) => this.typing.boxHolds(record.summary.id),
        save: (record) => this.saves.saveNow(record),
        end: (record) => this.terminate(record),
        // The shell of an agent stopped to rest has ended: its record is let go at once, not
        // drained as a close's or retained as an exit's, and its terminal rests as a sleeper.
        rested: (record) => {
          const id = record.summary.id
          this.host.discard(id)
          this.records.delete(id)
          this.streams.end(id, false)
          const saved = this.saves.saved(id)
          const resting = saved && this.sleepers.rest(saved)
          // Nothing to rest on after all: it is an exited terminal, as an evicted one.
          if (!resting) {
            this.messaging.unregister(id)
            this.inbox.reconcile(id)
          }
          if (saved) this.streams.savedChanged(saved)
          else this.streams.removed(record.summary)
        },
      },
      options.hibernation,
    )
    this.feedback = new Feedback({
      owner: (id) => this.messaging.inboxOwner(id),
      exists: (id) =>
        !this.closedIds.has(id) && (this.records.has(id) || !!this.sleepers.resting(id)),
      replyState: (id) => this.messaging.inboxReply(id),
      request: (id, request, hint) => this.messaging.personFeedbackRequest(id, request, hint),
    })
    // A lapsed continuation ends its turn; a late prompt may leave only box doubt to settle.
    // Subscribed before typing's doorbell, which subscribes as it is made.
    this.messaging.subscribe((change) => {
      if (change.kind !== "terminal") return
      const record = this.records.get(change.terminalId)
      if (record) {
        this.reporting.lapsed(record)
        this.typing.settleBox(record)
        this.typing.watchQueue(record)
        this.bindings.publishReported(record)
        this.startups.noticed(record) // a hooks mark is shown by the startup watch
      }
    })
    this.typing = new Typing(
      {
        platform: this.options.platform,
        env: this.options.env,
        doorbell: options.doorbell,
        prompts: options.prompts,
        interrupts: {
          // The queued turn shows working only once its hook comes, which its shell holds back.
          queuedTurnMs: 3_000 + hookShellSlackMs(this.options.platform) / 4,
          ...options.interrupts,
        },
        answers: options.answers,
      },
      {
        stopping: () => this.stopping,
        record: (terminalId) => this.record(terminalId),
        held: (terminalId) => this.records.get(terminalId),
        live: (terminalId) => this.live(terminalId),
        running: (record) => this.running(record),
        keyed: (record, data) => this.keyed(record, data),
        applyFact: (record, fact) => this.bindings.applyFact(record, fact),
        publishAgent: (record, moved) => this.bindings.publishAgent(record, moved),
        detailed: (record) => this.streams.detailed(record),
        detailWatched: (terminalId) => this.streams.detailWatched(terminalId),
        endExited: (record) => this.bindings.endExited(record),
        unheard: (record, nonce) => void this.moved.unheard(record, nonce),
        queued: (terminalId, work) =>
          void this.reporting.queue(terminalId, () => Promise.resolve(work()), undefined),
        alive,
        messaging: () => this.messaging,
        shipping: () => this.options.shipping,
      },
    )
    // The pause shows in every terminal's listing; anything else only in the terminal's.
    // A burst of changes makes one listing, once this tick.
    const messagesChanged = coalesced(
      (terminalId) => this.streams.messagesChanged(terminalId),
      "Novadeck could not tell its message watches:",
      "messaging.watch-failed",
    )
    this.messaging.subscribe((change) => {
      if (change.kind === "terminal") messagesChanged(change.terminalId)
      else for (const terminalId of this.streams.messagesWatched()) messagesChanged(terminalId)
    })
    this.peers = new TerminalPeers({
      messaging: this.messaging,
      caller: (terminalId, token) => callerOf(this.records, { terminalId, token }),
      terminal: (terminalId) => this.records.get(terminalId) ?? this.sleepers.peer(terminalId),
      running: (sessionId) => [
        ...[...this.records.values()].filter(
          (record) => record.summary.sessionId === sessionId && record.terminal.exit === null,
        ),
        ...this.sleepers.sleepersOf(sessionId),
      ],
      projectFolder: safeFolder(this.options.projectFolder),
      happenings: (id, full) => this.inbox.happenings(id, savedSession(this.records.get(id)), full),
      bar: (id) => this.options.items?.bar(id) ?? [],
      worktrees: (id) => ownedWorktrees(this.options.worktrees, id),
      stopping: () => this.stopping,
      save: (record) => this.saves.save(record as Record, false),
      former: (sessionId, handle, before) =>
        this.history.lastHolder(this.projectOf(sessionId), handle, before),
      hostLoad: this.load.listing,
      cards: (id) => this.options.shipping?.cardsOf(id) ?? [],
    })
    this.murmur = options.describer
      ? new Murmur(
          options.describer,
          murmurHost({
            live: (terminalId) => this.live(terminalId),
            records: () => this.records.values(),
            holds: (terminalId) => this.records.has(terminalId),
            projectFolder: safeFolder(this.options.projectFolder),
            names: () => this.names,
            saves: () => this.saves,
            streams: () => this.streams,
          }),
          options.murmurTimes,
        )
      : undefined
    this.calls = new Calls(this.options.openMs, {
      records: () => this.records,
      stopping: () => this.stopping,
      messaging: () => this.messaging,
      inbox: () => this.inbox,
      feedback: () => this.feedback,
      shipping: () => this.options.shipping,
      peers: () => this.peers,
      opens: () => this.opens,
      approvals: () => this.confirms,
      bindings: () => this.bindings,
      companion: () => this.companion,
      launcher: () => this.launcher,
      trees: () => this.trees,
      claims: () => this.claims,
      sleepers: () => this.sleepers,
      rows: () => [...this.records.values(), ...this.saves.terminals()],
      closedRows: () => this.history.all(),
      close: (terminalId, closedBy) => this.close({ terminalId }, closedBy),
      install: (agent) => this.options.install(agent),
      models: (agent) => this.options.models(agent),
      openPolicy: (terminalId) => this.options.openPolicy(terminalId),
      closingNow: (terminalId) => this.host.closing(terminalId),
      save: (record) => this.saves.save(record, false),
      retitle: (record) => this.names.retitle(record),
      summarized: (terminalId) => this.murmur?.summarized(terminalId),
      send: (call) => this.send(call),
      agents: (call) => this.agents(call),
      team: (call) => this.peers.team(call),
      agentMode: () => options.agentMode?.() ?? defaultAgentMode,
      ...worktreeHost(this.options.worktrees, (sessionId) => this.projectOf(sessionId)),
    })
    this.computer = this.calls.computer
    this.moves = new Moves({
      stopping: () => this.stopping,
      records: () => this.records,
      closed: (id) => this.closedIds.has(id),
      closingNow: (id) => this.host.closing(id),
      closingSession: (sessionId) => this.closingSessions.has(sessionId),
      saves: () => this.saves,
      sleepers: () => this.sleepers,
      messaging: () => this.messaging,
      inbox: () => this.inbox,
      feedback: () => this.feedback,
      approvals: () => this.confirms,
      opens: () => this.opens,
      items: () => this.options.items,
      announce: (record) => this.announce(record),
      savedChanged: (row) => this.streams.savedChanged(row),
      names: () => this.names,
    })
    this.launcher.integrate(options.shellFiles, options.nova)
    this.sleepers.start()
    this.hibernation.start()
    this.queueNotices.start()
    void this.launcher.integrated().then((found) => !found && this.sleepers.integrationFailed())
  }

  /**
   * Starts a terminal. With `restore`, it continues the saved terminal of that id: in its
   * last directory (resuming, its session's: `resumeFolder`), with its saved agent sessions,
   * and its transcript shown first unless the shell resumes the session `resume` last
   * reported there (see `claim`). With `command`, the shell runs it at its first prompt; a
   * shell that can't, as without the integration, does not start.
   */
  async create(input: Create, ownerId: string, plan?: Plan): Promise<TerminalSummary> {
    // A closed terminal is brought back from its History row (see `ClosedTerminals.restore`).
    if (input.closed !== undefined && !plan)
      return this.history.restore(input, (made, got) =>
        this.create({ ...got, ...(made.resume && { resume: made.resume }) }, ownerId, made),
      )
    if (this.stopping) throw new DomainError("CLOSING")
    // An agent being stopped to rest is a sleeper once it has ended: this create wakes it.
    const settling = this.hibernation.settling(input.id)
    if (settling) {
      await settling
      if (this.stopping) throw new DomainError("CLOSING")
    }
    // A closed terminal stays closed, even while its shell is still ending.
    if (this.closedIds.has(input.id)) throw new DomainError("TERMINAL_NOT_FOUND")
    const woken = this.sleepers.metAlone(input.id)
    if (woken) return summaryOf(woken)
    // Checked before eviction, so a retained exited record keeps its id taken.
    this.available(input.id)
    const place = this.host.reserve(input.id)
    const created = this.sleepers.creates(input.id)
    const pending = this.pendingOwners.add(ownerId)
    // An agent's request this answers: read now, as it may stop waiting meanwhile.
    const opener =
      input.requestId === undefined
        ? undefined
        : this.opens.opener(input.requestId, ownerId, input.sessionId)
    try {
      // A new terminal's handle is drawn as it is asked for, before anything waits, so
      // terminals asked for together are named, and listed, in the order they were.
      const drawn = input.restore || plan ? undefined : this.names.next(input.sessionId)
      const saved =
        plan?.saved ?? (input.restore ? this.saves.saved(input.id, input.sessionId) : undefined)
      // Read beside the waits below, which it outlasts on Windows; see `Launcher.environment`.
      const environment = this.launcher.environment()
      const origin = await this.launcher.directory(input.cwd)
      // A saved directory that is gone falls back to the one asked for; one resuming its
      // agent starts where that session bound, while it is there (`resumeFolder`).
      const own = resumeFolder(saved, input, this.options.worktrees?.service.root)
      const last = () => (saved ? this.launcher.directory(saved.cwd).catch(() => origin) : origin)
      const cwd = own ? await this.launcher.directory(own).catch(last) : await last()
      const shell = await this.launcher.executable(cwd, environment)
      const integration = await this.launcher.shellIntegration()
      const connected = await this.launcher.connected(input.resume)
      const goes = await resumeOf(input.resume, saved?.agents, this.options.platform)
      const env = await environment
      const opened = saved ? await this.saves.open(saved) : null
      if (this.stopping) throw new DomainError("CLOSING")
      // Closed, even while it was being restored, as from another window, or its project is
      // going: it stays closed, and none starts there.
      if (this.closedIds.has(input.id) || this.closingSessions.has(input.sessionId))
        throw new DomainError("TERMINAL_NOT_FOUND")
      // A concurrent creation may have taken the id meanwhile.
      this.available(input.id)
      // Read again after every wait above: a rename meanwhile, as from another window, stands.
      // Nothing waits between this and saving it, and a terminal that can't be given a handle fails
      // before its shell starts. Only one saved for this session counts: another's handle and
      // opener mean nothing here, and must never give a terminal there a lead.
      const kept = plan
        ? plan.identity(input.sessionId)
        : saved
          ? this.saves.identity(input.id)
          : undefined
      // Every new terminal draws its session's next handle, even one given its own title.
      const handle = kept?.handle ?? drawn ?? this.names.next(input.sessionId)
      // A title it is created with is the person's, as the client's; the one an agent
      // asked for, as it requested the terminal, is that agent's.
      let naming: Naming = kept?.naming ?? unnamed
      if (input.title !== undefined) naming = renamedTo(naming, input.title)
      if (opener) naming = openedWith(naming, opener.title, opener.handle)
      const openedBy = kept?.openedBy ?? opener?.by ?? null
      const ledBy = kept ? kept.ledBy : opener?.leads ? opener.by : null
      const work = saved?.work ?? null
      const command = input.command ?? saved?.command ?? null
      const titled = summaryTitle(naming, { handle, command })
      const judged = this.claims.judge(input, saved, connected, goes)
      const resume = judged?.ok ? judged : undefined
      // Its agent sleeps: this create is its wake, and a plain shell it ends in keeps its lead.
      // Unseen, a wake that can't resume leaves it asleep, as it was.
      const asleep = this.sleepers.resting(input.id) !== undefined
      if (asleep && !resume && !input.seen)
        throw new DomainError(
          "SPAWN_FAILED",
          resumeNote(judged, input.resume, false) ?? "No resume.",
        )
      // The session an agent asked to resume, judged again: another terminal may have taken it.
      const asked = this.claims.recheck(input.id, opener?.resume)
      // A worker lost before its agent's first session starts that agent again, still led.
      const task = resume ? undefined : restartedTask(saved, kept?.ledBy)
      const startup =
        input.command !== undefined
          ? { command: input.command, required: true }
          : (resume && { command: resume.line }) || task
      const { spec, started } = this.launcher.launch(
        shell,
        cwd,
        input,
        integration,
        env,
        startup || undefined,
      )
      // A shell that can't take the resume leaves an unseen wake asleep, not a plain shell.
      if (asleep && !input.seen && !started.resumes)
        throw new DomainError("SPAWN_FAILED", "This terminal's shell can't resume an agent.")
      const terminal = startedIn(started, () =>
        place.open(spec, pending.released ? undefined : ownerId),
      )
      this.controls.watch(input.id, terminal)
      // Claimed once its shell runs, so a shell that didn't start holds no session.
      const claim = resume ? resume.key : asked
      if (claim && started.resumes) {
        this.claims.claim(claim, input.id)
        started.resumeClaim = claim
      }
      const agents = restored(
        saved?.agents,
        resume && started.resumes && input.resume,
        started,
        asleep,
      )
      const record: Record = {
        summary: {
          id: input.id,
          sessionId: input.sessionId,
          ...titled,
          handle,
          handleGivenAt: this.names.givenAt(input.sessionId, handle),
          ledBy,
          openedBy,
          agentRan: hasRun(saved?.agents ?? {}),
          started: true,
          command,
          lastProgram: saved?.lastProgram ?? null,
          restorable: false,
          busy: false,
          cwd,
          process: shellProcess(shell),
          ...noAgent,
        },
        ...started,
        terminal,
        closed: false,
        foreground: undefined,
        origin,
        agents,
        bound: null,
        suspended: null,
        watching: null,
        actorWatches: new Map(),
        transcript: null,
        sourceReaders: new Set(),
        ...keptState(saved),
        prompts: [],
        line: emptyLine,
        lineEntered: started.resumes,
        changed: !!saved && agents !== saved.agents,
        screenChanged: false,
        savedAt: 0,
        ran: saved
          ? plan
            ? true
            : (this.options.records?.terminalRan?.(input.id) ?? true)
          : input.command !== undefined || started.resumes,
        submitted: started.resumes,
        startupRuns: started.resumes,
        readyEntered: false,
        naming,
        root: null,
        work,
        openedBy,
        openerCommand: opener?.command ?? null,
        ...(task?.nonce && { startedWith: task.nonce }),
        // Only a session the opener's command started, running an agent, is the opener's.
        awaitsOpened:
          opener !== undefined && !kept && expectedAgent(opener.command, undefined) !== null,
        seenEntry: undefined,
        shellName: shellProcess(shell)?.name,
        nudges: noNudges,
        expecting: null,
      }
      this.records.set(record.summary.id, record)
      // Restored as a shell that resumes nothing, there is no agent left to lead.
      const unled = record.summary.ledBy !== null && !started.resumes && !asleep
      if (unled) record.summary = { ...record.summary, ledBy: null }
      const expected = expectedAgent(input.command ?? task?.command, input.resume)
      this.register(record, started.resumes ? expected : null)
      if (unled) this.messaging.endLead(record.summary.id)
      if (asleep) {
        const woke = resume && started.resumes ? input.resume : undefined
        this.sleepers.started(record, woke, resumeNote(judged, input.resume, false) ?? "no resume")
      }
      // The resumed agent shows its own history; a shell that resumes none, the transcript.
      const note = resumeNote(judged, input.resume, started.resumes)
      let shown = Promise.resolve()
      if (!started.resumes && (opened || note)) {
        const [text, at] = [opened?.text ?? "", opened && new Date(opened.at)]
        shown = showRestored(record.terminal, text, at, input.id, note)
      }
      this.listen(record)
      this.moved.attached(record, input.resume, goes)
      this.announce(record)
      this.sampler.start()
      this.saves.save(record, false)
      this.saves.start()
      plan?.started(record, started.resumes, opened !== null, shown)
      if (opener) this.opens.created(input.requestId, record.summary.id)
      return summaryOf(record)
    } catch (error) {
      // A wake that failed before any shell stays asleep, its messages gone.
      if (!this.records.has(input.id))
        this.sleepers.failedStart(input.id, error instanceof Error ? error.message : "start failed")
      throw error
    } finally {
      if (opener) this.opens.created(input.requestId, null)
      place.done()
      created()
      this.pendingOwners.complete(ownerId, pending)
    }
  }

  /** Every terminal of a session, or of all: running, and kept only as saved (see `listTerminals`). */
  list(sessionId?: string): TerminalSummary[] {
    const delivered = this.sleepers.deliveries()
    return listTerminals(
      {
        records: () => this.records.values(),
        kept: (id) => this.saves.terminals(id),
        draining: (id) => this.host.draining(id),
        saved: (row) => this.sleepers.summaryOf(row, delivered),
        order: (id, handle) => this.names.order(id, handle),
      },
      sessionId,
    )
  }

  /**
   * Lets the terminal's agent message, and be messaged by, the others of its project and
   * session, expecting `agent` there, as the one it was opened or restarted to run.
   */
  private register(record: Record, agent: AgentName | null): void {
    const { id, sessionId, handle } = record.summary
    // Its lead is the agent in the terminal that opened it to lead it, until the agent it
    // leads exits.
    this.messaging.register(
      id,
      { projectId: this.projectOf(sessionId), sessionId },
      handle,
      record.summary.ledBy,
    )
    this.messaging.expect(id, agent)
    record.expecting = agent
    record.summary = { ...record.summary, expecting: this.startups.starting(record) }
    if (agent) this.startups.start()
  }

  /**
   * Renames a terminal, running or saved, and tells every watcher; one the runner keeps
   * nothing of is TERMINAL_NOT_FOUND.
   */
  rename(input: { terminalId: string; title: string }): void {
    if (this.stopping) throw new DomainError("CLOSING")
    this.names.name(input.terminalId, input.title)
  }

  /**
   * Takes away the title the person gave a terminal, running or saved, so its title is
   * automatic again (see `titleOf`), and tells every watcher; as `rename` otherwise.
   */
  resetTitle(input: { terminalId: string }): void {
    if (this.stopping) throw new DomainError("CLOSING")
    this.names.name(input.terminalId, null)
    // A summary written while the person's title showed names the terminal now.
    this.murmur?.summarized(input.terminalId)
  }

  get(terminalId: string): TerminalSummary {
    return summaryOf(this.record(terminalId))
  }

  write(input: { terminalId: string; data: string }, ownerId: string): void {
    const record = this.control(input.terminalId, ownerId)
    this.running(record)
    this.controls.wrote(record.terminal, ownerId)
    // A woken shell has yet to read its resume command: keys would take its place.
    if (this.sleepers.holdsKeys(record)) return
    // While the doorbell's test paste, or an answer's keys, are on screen, the person's
    // keys wait their turn (see `keyed`, which they reach when they count).
    record.terminal.input(input.data)
  }

  /**
   * Gives the terminal's agent a prompt as the person would paste and submit it (see
   * `Prompts`), once those before it in the terminal's input queue are done.
   */
  prompt(input: PromptInput): Promise<Prompted> {
    return this.typing.given(input)
  }

  /** Writes keys as the person's, as a chat passes them on (see `Typing.keys`). */
  keys(input: { terminalId: string; keys: string }): void {
    this.typing.keys(input.terminalId, input.keys)
  }

  /** Saves a raw request's dialog for a bug report (see `Typing.saveDialog`). */
  saveDialog(input: { terminalId: string; request: string }): Promise<{ path: string }> {
    return this.typing.saveDialog(input.terminalId, input.request)
  }

  /** Takes what the agent's box holds, for the client's draft (see `Typing.takeBox`). */
  takeBox(terminalId: string): Promise<{ returned: string | null; images?: string[] }> {
    return this.typing.takeBox(terminalId)
  }

  /** Empties the agent's box of what the person was shown (see `Typing.clearBox`). */
  clearBox(input: { terminalId: string; seen: string }): Promise<{ cleared: boolean }> {
    return this.typing.clearBox(input.terminalId, input.seen)
  }

  /** Puts a client's draft in the agent's box, with no Enter (see `Typing.putBox`). */
  putBox(input: { terminalId: string; text: string }): Promise<{ placed: boolean }> {
    return this.typing.putBox(input.terminalId, input.text)
  }

  /**
   * Answers a request waiting on the person through its dialog in the agent's TUI, as the
   * person would with its keys (see `Answers`). No message of the person's, nor a doorbell
   * ring, comes between the answer and the words that follow it.
   */
  answer(
    input: { terminalId: string; request: string; answer: RequestAnswer },
    client?: string,
  ): Promise<void> {
    const { terminalId, request, answer } = input
    const held = answeredCard(
      this.options.shipping,
      this.records.get(terminalId),
      request,
      answer,
      client,
    )
    return held ?? this.typing.answer(terminalId, request, answer)
  }

  /**
   * Presses Escape in the terminal's agent as the person would, which stops its turn, and
   * leaves its box as it was before: where the harness put the turn's prompt back in it
   * (Claude Code, before any reply), it is cleared, only when the box holds exactly it and
   * nothing else, read by the harness's box adapter; where messages the person queued
   * behind the turn came back into the box (Antigravity's Escape; Claude Code's second
   * one, the first having sent them as the next turn), they are taken out again and
   * given back as `returned`, for the chat to put in the person's draft. Codex sends them
   * as a steer, which its second Escape stops, and returns none. A box left holding text
   * that could not be cleared with certainty is `BOX_NOT_CLEARED`.
   *
   * Presses it only while the agent's turn is working, once the person's input is no
   * longer held for a prompt's paste or a ring: at an idle prompt Escape does nothing
   * the chat wants, and two of them open Claude Code's rewind picker. Otherwise it
   * resolves having sent nothing, as the turn it was asked to stop is already over. It
   * takes its turn in the terminal's input queue, so its Escape never cuts into a
   * prompt's paste, an answer's keys or a ring's; those of one terminal are each given
   * their settle wait (`InterruptOptions`) after the last to show its turn ended before
   * the next looks.
   */
  interrupt(input: InterruptInput): Promise<InterruptResult> {
    return this.typing.interrupt(input.terminalId, input.setAside)
  }

  /**
   * What the person's keys do beyond reaching the terminal, for what watches them: whether
   * a request waits on them, and what they did to the agent's box, which messaging's
   * delivery decides. The terminal's own reports, such as a focus report or, while the TUI
   * asked for them, the mouse's scroll, are no keys.
   */
  private keyed(record: Record, data: string): void {
    const agent = record.bound?.binding.agent
    const queueKey = agent && harnesses[agent].messaging.queueKey
    const keys = keysOf(data, queueKey, record.terminal.reporting())
    if (keys.length === 0) return
    // A prompt whose trust is still being checked is no longer known empty after a key.
    record.titles = (record.titles ?? 0) + 1
    // Typing before the shell resumes its agent cancels the resume, so the shell gets
    // what was typed. A cancelled resume leaves its session free for another terminal.
    const claim = record.resumeClaim
    if (!this.sleepers.holdsKeys(record) && cancelResume(record)) {
      record.startupRuns = false
      record.woken = undefined
      endExpecting(record, this.messaging, this.murmur)
      this.bindings.unwatch(record)
      this.streams.detailed(record)
      // The person took the terminal over before its agent ever ran: nothing to lead.
      this.bindings.endLead(record)
      this.claims.cancel(claim, record.summary.id)
      // A restore whose startup the person cancelled did not happen.
      this.history.cancelled(record)
    }
    if (/[\r\n]/.test(data)) record.submitted = true
    // A line with something on it is a command; Enter on an empty prompt is not.
    const line = afterKeys(record.line, data)
    record.line = line.line
    if (line.entered) {
      record.lineEntered = true
      record.woken = undefined
      record.ran = record.changed = true
    }
    if (markBusy(record)) this.announce(record)
    if (keys.some(({ kind }) => kind === "enter") && this.bindings.readyOf(record))
      this.bindings.readyEnter(record)
    if (keys.some(({ kind }) => kind === "enter")) this.shellCommands.entered(record)
    const waiting = blocking(record.bound?.activity.pending)
    this.messaging.keys(record.summary.id, deliveredKeys(agent, waiting, keys), waiting.length > 0)
    this.bindings.keyed(record, data, waiting.length === 0 ? keys : [])
    if (this.messaging.untrustedAgent(record.summary.id)) this.shown.recheckTrust(record)
  }

  /** The record of a terminal that is running, if it is. */
  private live(terminalId: string): Record | undefined {
    const record = this.records.get(terminalId)
    // One being stopped to rest takes no ring: its messages wait for the wake.
    return record &&
      !record.hibernating &&
      !record.terminal.exiting &&
      record.terminal.exit === null
      ? record
      : undefined
  }

  resize(input: { terminalId: string; cols: number; rows: number }, ownerId: string): void {
    const record = this.control(input.terminalId, ownerId)
    this.running(record)
    record.terminal.resize(input.cols, input.rows, ownerId)
  }

  /**
   * Starts a fresh shell in an exited terminal, keeping its id, session and directory
   * (resuming, its session's: `resumeFolder`). The caller gains control, and needs it unless
   * nobody holds it. Viewers attach again for the new screen. A failed start leaves it exited.
   */
  async restart(
    input: { terminalId: string; resume?: AgentName | undefined } & Size,
    ownerId: string,
  ): Promise<TerminalSummary> {
    if (this.stopping) throw new DomainError("CLOSING")
    const record = this.record(input.terminalId)
    // Closed, even meanwhile, or its project is closing: no shell starts in it again.
    const check = () => {
      if (
        record.closed ||
        this.records.get(input.terminalId) !== record ||
        this.closingSessions.has(record.summary.sessionId) ||
        record.hibernating
      )
        throw new DomainError("TERMINAL_NOT_FOUND")
    }
    const pending = this.pendingOwners.add(ownerId)
    try {
      return await this.host.restart(input.terminalId, ownerId, {
        check,
        prepare: async () => {
          const environment = this.launcher.environment()
          // The last directory, or where the terminal started once that is gone; one resuming
          // its agent starts where that session bound, while it is there (`resumeFolder`).
          const own = resumeFolder(record, input, this.options.worktrees?.service.root)
          const last = () =>
            this.launcher
              .directory(record.summary.cwd)
              .catch(() => this.launcher.directory(record.origin))
          const cwd = own ? await this.launcher.directory(own).catch(last) : await last()
          const shell = await this.launcher.executable(cwd, environment, record.shell, input.resume)
          const integration = await this.launcher.shellIntegration()
          const connected = await this.launcher.connected(input.resume)
          const goes = await resumeOf(input.resume, record.agents, this.options.platform)
          const env = await environment
          return (restart) => {
            const judged = this.claims.judge(
              { id: record.summary.id, ...input },
              record,
              connected,
              goes,
            )
            const resume = judged?.ok ? judged : undefined
            const { spec, started } = this.launcher.launch(
              shell,
              cwd,
              input,
              integration,
              env,
              resume ? { command: resume.line } : undefined,
            )
            const earlier =
              this.saves.transcripts && !started.resumes
                ? transcriptOf(record.terminal.screen, this.options.transcriptChars)
                : null
            let shown = Promise.resolve()
            try {
              // Earlier attachments ended at the exit; any still draining are dropped, and any
              // earlier cursor gets a fresh snapshot.
              restart(spec, pending.released ? undefined : ownerId, () => {
                if (resume && started.resumes) {
                  this.claims.claim(resume.key, record.summary.id)
                  started.resumeClaim = resume.key
                }
                forgetPrompts(record)
                Object.assign(record, started, {
                  summary: {
                    ...record.summary,
                    cwd,
                    process: shellProcess(shell),
                    busy: false,
                    ...noAgent,
                  } satisfies AgentSummary,
                  foreground: undefined,
                  ...this.bindings.restarted(),
                  shellName: shellProcess(shell)?.name,
                  submitted: started.resumes,
                  startupRuns: started.resumes,
                  readyEntered: false,
                  // Delivery epochs start over with the new shell's registration.
                  boxDoubtEpoch: undefined,
                  prompts: [],
                  line: emptyLine,
                  lineEntered: started.resumes,
                })
                // The earlier shell's screen shows above the new one's.
                const note = resumeNote(judged, input.resume, started.resumes)
                if (earlier || note)
                  shown = showRestored(
                    record.terminal,
                    earlier ?? "",
                    null,
                    record.summary.id,
                    note,
                  )
                // Restarted to resume the worker's agent session, it stays led; restarted as a plain
                // shell, there is no agent left to lead.
                if (!started.resumes) this.bindings.endLead(record)
                // The earlier shell's job and what murmur kept of it are not the new one's.
                this.murmur?.gone(record.summary.id)
                this.register(record, started.resumes ? (input.resume ?? null) : null)
              })
            } catch (error) {
              throw startFailed(started, error)
            }
            this.moved.attached(record, input.resume, goes)
            this.announce(record)
            this.sampler.start()
            // Saved at once, once the earlier screen is on it.
            void shown.then(() => this.saves.save(record, true))
            return summaryOf(record)
          }
        },
      })
    } finally {
      this.pendingOwners.complete(ownerId, pending)
    }
  }

  /**
   * Forgets the terminal, then ends its shell. A close is for good: it goes whatever
   * window controls it, and what restores it goes first, so a runner that stops before
   * the shell has ended, as the app quits, keeps nothing of it to bring back.
   */
  async close(input: { terminalId: string }, closedBy: string | null = null): Promise<void> {
    if (this.stopped) throw new DomainError("CLOSING")
    this.closedIds.add(input.terminalId)
    const record = this.records.get(input.terminalId)
    if (!record) {
      // A terminal kept only as saved closes by forgetting it.
      const saved = this.saves.saved(input.terminalId)
      if (saved)
        this.history.closingSaved(saved, closedBy, this.sleepers.resting(input.terminalId)?.agent)
      this.forget(input.terminalId, { closes: saved !== undefined })
      if (!saved) throw new DomainError("TERMINAL_NOT_FOUND")
      this.streams.removed(saved)
      this.streams.end(input.terminalId)
      return
    }
    await this.closeRunning(record, closedBy)
  }

  /**
   * Closes a running terminal once, so overlapping closes wait for the same Stop and hangup.
   * What restores it is forgotten at once, but its session claims last until its shell ends.
   */
  private closeRunning(record: Record, closedBy: string | null = null): Promise<void> {
    const underway = this.closingRecords.get(record)
    if (underway) return underway
    const id = record.summary.id
    this.history.closing(record, closedBy)
    record.closed = true
    this.closedIds.add(id)
    this.streams.removed(record.summary)
    this.forget(id, { claims: false })
    const done = stopBeforeClose(record, this.typing).then(async () => {
      await this.terminate(record)
      this.remove(record)
      this.forget(id)
    })
    this.closingRecords.set(record, done)
    return done
  }

  /**
   * Closes every terminal of a project's sessions, running or kept only as saved, as
   * `close` does but whoever controls them, then forgets its agents' messages: the
   * project is going. Its records are the caller's to delete. With `onlySessions` just those
   * go, each terminal kept in History, and the project keeps its messages.
   */
  async closeProject(
    projectId: string,
    sessionIds: readonly string[],
    onlySessions = false,
  ): Promise<void> {
    if (this.stopping) throw new DomainError("CLOSING")
    const sessions = new Set(sessionIds)
    // Marked first, so a restart or create under way can't start a shell behind the close,
    // and left marked once closed: the project and its sessions are going for good.
    for (const sessionId of sessions)
      this.closingSessions.set(sessionId, onlySessions ? "session" : "project")
    try {
      await this.closeSessions(sessions)
    } catch (error) {
      for (const sessionId of sessions) this.closingSessions.delete(sessionId)
      throw error
    }
    // Shutting down meanwhile: the project, and what of its terminals was only saved, stay
    // for the next runner to remove.
    if (this.stopping) throw new DomainError("CLOSING")
    if (onlySessions) return
    this.inbox.forgetProject(projectId)
    this.feedback.forgetProject(projectId)
    this.messaging.forgetProject(projectId)
    this.names.forgetProject(projectId)
  }

  /** The project or session stays after all, as its removal failed: terminals start in it again. */
  projectKept(sessionIds: readonly string[]): void {
    for (const sessionId of sessionIds) this.closingSessions.delete(sessionId)
  }

  /** Closes every terminal of the sessions, running or kept, whoever controls them. */
  private async closeSessions(sessions: ReadonlySet<string>): Promise<void> {
    const running = [...this.records.values()].filter(({ summary }) =>
      sessions.has(summary.sessionId),
    )
    await Promise.all(running.map((record) => this.closeRunning(record)))
    for (const sessionId of sessions) {
      for (const terminal of this.saves.terminals(sessionId)) {
        this.closedIds.add(terminal.id)
        const saved = this.saves.saved(terminal.id)
        if (saved) this.history.closingSaved(saved, null, this.sleepers.resting(terminal.id)?.agent)
        this.forget(terminal.id)
        this.streams.removed(terminal)
        this.streams.end(terminal.id)
      }
    }
  }

  /** Forgets what restores it, and the sessions it claimed; one closed before `closes` no more. */
  private forget(terminalId: string, { claims = true, closes = true } = {}): void {
    // Its items go first, so watchers hear of each before its record cascades them away.
    this.companion.closed(terminalId)
    this.messaging.unregister(terminalId, true)
    this.sleepers.forget(terminalId)
    this.inbox.reconcile(terminalId)
    this.typing.forget(terminalId)
    this.options.shipping?.closed(terminalId)
    this.bindings.forgetCaptures(terminalId)
    this.murmur?.gone(terminalId)
    if (claims) {
      this.claims.release(terminalId)
      // Its row, if History kept one, no longer reads as held by it.
      this.history.released(terminalId)
      if (closes) this.options.worktrees?.service.ownerClosed(terminalId)
    }
    this.calls.forgetOpener(terminalId)
    // Forgotten while the runner stops too, as a close then still stands.
    this.saves.remove(terminalId)
  }

  /**
   * Where a terminal kept by the runner is, running or saved, as items shown in it or
   * placed on it need: its session, handle, directory and project folder.
   */
  place(terminalId: string): TerminalPlace | undefined {
    return this.companion.place(terminalId)
  }

  /** Where each open terminal and its agent are, for the Worktrees panel and cleanup (`checkoutsOf`). */
  whereabouts(): Promise<Whereabouts[]> {
    return this.companion.whereabouts(this.list())
  }

  /**
   * What a running terminal's dictation hint is made of (see `dictationHint`), but its
   * project's name, with the files shown in its bar. Undefined for a terminal not running
   * here.
   */
  hintFacts(terminalId: string): Promise<Omit<HintFacts, "project"> | undefined> {
    return this.companion.hintFacts(terminalId)
  }

  /**
   * A plan presented as text, as the terminal it came from has it live while it still
   * runs the plan's session: the latest its actor presented, and when.
   */
  livePlan(item: ItemRecord): PlanText | undefined {
    return this.companion.livePlan(item)
  }

  /** The session `agent` last reported in the terminal, live or saved; null when none. */
  reportedSession(terminalId: string, agent: AgentName): string | null {
    const live = this.records.get(terminalId)
    return (live ?? this.saves.saved(terminalId))?.agents[agent]?.sessionId ?? null
  }

  /** Forgets every session `agent` reported, as once it is disconnected. */
  forgetAgent(agent: AgentName): void {
    this.reporting.disconnected(agent)
    this.bindings.forgetAgent(this.records.values(), agent)
    for (const record of this.records.values()) this.history.judge(record, true)
    this.claims.forgetAgent(agent)
    this.sleepers.forgetAgent(agent, () => this.saves.forgetAgent(agent))
  }

  /** Turning transcripts off forgets every saved one; turning them on saves each anew. */
  keepTranscripts(enabled: boolean): void {
    if (this.stopping) throw new DomainError("CLOSING")
    this.saves.keep(enabled)
  }

  /** Saves every terminal's changes now, as before the system shuts down. */
  persist(): void {
    this.saves.persist()
  }

  /** Streams an `attached` marker once established, then snapshot or replay and live events. */
  async *attach(
    input: Attach,
    ownerId: string,
    signal?: AbortSignal,
  ): AsyncGenerator<TerminalAttached | TerminalEvent> {
    const record = this.record(input.terminalId)
    // An agent being stopped to rest is not attached to: it is a sleeper in a moment.
    if (record.hibernating) throw new DomainError("TERMINAL_NOT_FOUND")
    const pending = this.pendingOwners.add(ownerId)
    const { terminalId } = input
    record.attachedAt = Date.now()
    try {
      for await (const event of this.host.attach(
        terminalId,
        ownerId,
        { after: input.afterSequence, mode: input.mode ?? "control" },
        {
          ...(signal && { signal }),
          released: () => pending.released,
          // Closed, or closing, while this attachment waited its turn.
          check: () => {
            if (record.closed || record.hibernating || this.records.get(terminalId) !== record)
              throw new DomainError("TERMINAL_NOT_FOUND")
          },
        },
      )) {
        if (event.type === "attached") this.controls.attached(terminalId, record.terminal, ownerId)
        yield event.type === "attached"
          ? { type: "attached", terminalId, mode: event.mode }
          : { ...event, terminalId }
      }
    } finally {
      record.attachedAt = Date.now()
      this.pendingOwners.complete(ownerId, pending)
    }
  }

  /**
   * Streams a `changed` for every terminal, `synced`, then later changes, until the
   * signal aborts, the owner is released, or the runner shuts down.
   */
  async *watch(ownerId: string, signal?: AbortSignal): AsyncGenerator<TerminalChange> {
    if (this.stopping) throw new DomainError("CLOSING")
    yield* this.streams.watch(ownerId, () => this.list(), signal)
  }

  /**
   * What the agent in a terminal does, in detail: a snapshot, then another on each change,
   * until the terminal is closed or `signal` aborts.
   */
  async *detail(terminalId: string, signal?: AbortSignal): AsyncGenerator<AgentDetail> {
    if (this.stopping) throw new DomainError("CLOSING")
    const record = this.record(terminalId)
    yield* this.streams.watchDetail(record, signal)
  }

  /** The terminal's live slice, then another on each change (see `slices.ts`). */
  async *slice(id: string, signal?: AbortSignal, screen?: boolean): AsyncGenerator<SliceChange> {
    if (this.stopping) throw new DomainError("CLOSING")
    yield* this.streams.watchSlice(this.record(id).summary.id, signal, screen)
  }

  /** When the last schedule held by a terminal's agent expires, or null while one repeats. */
  scheduledUntil(id: string): number | null | undefined {
    const record = this.records.get(id)
    if (record) return scheduledUntil(record, record.bound?.binding.sessionId)
  }

  /** The terminals whose shell holds work a restart would end, read now (see `busyTerminals`). */
  busyShells(fresh = false) {
    if (this.stopping) throw new DomainError("CLOSING")
    return fresh ? this.busyRead.fresh() : this.busyRead.read()
  }

  /** Closes another terminal of the caller's project and session (see `Calls.closePeer`). */
  closePeer(call: Call): Promise<CloseAnswer> {
    return this.calls.closePeer(call)
  }

  /** Sends another terminal's agent a message, as an agent asked through Novadeck's MCP server. */
  send(call: Call): Promise<SendAnswer | TeamAnswer> {
    return this.peers.send(call)
  }

  /** The other terminals in the caller's project and session, described, as an agent asked. */
  agents(call: Call): Promise<AgentsAnswer> {
    return this.peers.agents(call)
  }

  /** A hook printed what a lease delivered. */
  private acknowledge(ack: Ack): void {
    this.peers.acknowledge(ack)
    this.options.shipping?.acknowledged(ack.terminalId, ack.leaseId)
  }

  inboxEntries(): InboxEntry[] {
    return this.inbox.list()
  }
  watchInbox(signal?: AbortSignal): AsyncGenerator<InboxEntry[]> {
    return this.inbox.watch(signal)
  }
  answerAsk(id: string, answer: AskAnswer): void {
    const { terminalId, text } = this.inbox.answer(id, answer)
    this.reporting.quotedReply(terminalId, text)
  }
  readTells(ids: readonly string[]): void {
    this.inbox.read(ids)
  }
  dismissAsk(id: string): void {
    this.inbox.dismiss(id)
  }

  /** A terminal's threads and messages with their states. */
  messages(terminalId: string): TerminalMessages {
    return this.inbox.history(terminalId, this.peers.messages(terminalId))
  }

  /** What a terminal's rings and deliveries say after sequence `since`. */
  rings(terminalId: string, since: number): TerminalRings {
    return this.peers.rings(terminalId, since)
  }

  /**
   * A terminal's threads and messages, as `messages` lists them, then again on each change
   * to them, to its delivery state or to the pause, until the terminal is gone or `signal`
   * aborts.
   */
  async *watchMessages(terminalId: string, signal?: AbortSignal): AsyncGenerator<TerminalMessages> {
    if (this.stopping) throw new DomainError("CLOSING")
    // Only for a terminal the runner holds, or whose agent sleeps: closing it ends the stream.
    if (!this.sleepers.resting(terminalId)) this.record(terminalId)
    yield* this.streams.watchMessages(terminalId, signal)
  }

  /** Pauses messaging across the whole runner, or resumes it. */
  pauseMessages(paused: boolean): void {
    this.peers.pause(paused)
  }

  /** Releases a held thread, and its pair's other held threads. */
  releaseThread(thread: string): void {
    this.peers.release(thread)
  }

  /** Stops a thread: its messages not yet delivered are gone, and nothing continues it. */
  stopThread(thread: string): void {
    this.peers.stop(thread)
  }

  /** The project a session belongs to, or the session itself when that cannot be told. */
  private projectOf(sessionId: string): string {
    try {
      return this.options.projectOf?.(sessionId) ?? sessionId
    } catch {
      return sessionId
    }
  }

  /**
   * Agents' requests for a new terminal, for the client to open where it lays terminals
   * out: each request goes to the newest of these streams, until `signal` aborts, the
   * owner is released, or the runner shuts down.
   */
  requests(ownerId: string, signal?: AbortSignal): AsyncGenerator<TerminalRequest> {
    if (this.stopping) throw new DomainError("CLOSING")
    return this.opens.follow(ownerId, signal)
  }

  /** The client's answer to a request; NOT_FOUND once nothing waits for it. */
  answerRequest(answer: TerminalRequestAnswer, ownerId: string): void {
    this.opens.answer(answer, ownerId)
  }

  /** Agents' requests to close a terminal or lead one, for the client to approve with the person. */
  approvals(ownerId: string, signal?: AbortSignal): AsyncGenerator<Approval> {
    if (this.stopping) throw new DomainError("CLOSING")
    return this.confirms.follow(ownerId, signal)
  }

  /** The person's answer to an approval; NOT_FOUND once nothing waits for it. */
  answerApproval(answer: ApprovalAnswer, ownerId: string): void {
    this.confirms.answer(answer, ownerId)
  }

  /** The agents the last stop cut short, which the person is asked about (see `WakeAsks`). */
  get wakes(): WakeAsks {
    return this.sleepers.asks
  }

  /** The person ends a terminal's lead (see `Leads.releaseByPerson`). */
  releaseLead(terminalId: string): void {
    this.calls.leads.releaseByPerson(terminalId)
  }

  /** The person moves a terminal and its team to another session (see `Moves.move`). */
  move(input: TerminalMove, sessions: MoveSessions): TerminalMoved {
    return this.moves.move(input, sessions)
  }

  /**
   * An actor's conversation, as its harness recorded it: every item so far, then each
   * later one, until the terminal's agent leaves the session it belongs to or `signal`
   * aborts. An actor the bound session does not have, or whose harness keeps no
   * transcript Novadeck reads, is NOT_FOUND.
   */
  async *transcript(
    terminalId: string,
    actor: string,
    signal?: AbortSignal,
  ): AsyncGenerator<TranscriptChange> {
    if (this.stopping) throw new DomainError("CLOSING")
    yield* followTranscript(this.record(terminalId), actor, signal)
  }

  /** A prompt image of the terminal's session, found in its transcript (see `transcript-images.ts`). */
  transcriptImage(terminalId: string, image: ImageAsk, ownImage?: OwnImage) {
    if (this.stopping) throw new DomainError("CLOSING")
    return transcriptImage(this.record(terminalId), image, ownImage)
  }

  ack(input: { terminalId: string; sequence: number }, ownerId: string): void {
    // A closed terminal's viewers still acknowledge the events they drain.
    const terminal = this.host.terminal(input.terminalId)
    if (!terminal) throw new DomainError("TERMINAL_NOT_FOUND")
    // A final ACK can arrive after natural stream completion or cancellation.
    terminal.ack(ownerId, input.sequence)
  }

  release(ownerId: string): void {
    this.controls.release(ownerId) // first: the client that let go is no one's successor
    this.pendingOwners.release(ownerId)
    this.host.release(ownerId)
    this.streams.release(ownerId)
    this.opens.release(ownerId)
    this.computer.desktop.disconnect(ownerId)
    this.confirms.release(ownerId)
    this.companion.release(ownerId)
    this.history.release(ownerId)
  }

  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise
    // The last save happens while every shell still runs; ending them saves nothing, so
    // what they print on the way out cannot replace it. Transcripts get a short pass (`Saves.finish`).
    const last = this.saves.shutdown()
    this.stopping = true
    this.controls.finish()
    this.sleepers.stop()
    this.hibernation.stop()
    this.queueNotices.stop()
    this.sampler.stop()
    this.load.stop()
    this.shellCommands.stop()
    this.startups.stop()
    this.saves.stop()
    this.history.close()
    this.streams.finishWatchers()
    this.opens.finish()
    this.computer.desktop.disconnect()
    this.confirms.finish()
    const layers = this.companion.shutdown()
    this.streams.finishReaders()
    for (const record of this.records.values()) this.bindings.unwatch(record)
    this.typing.close()
    this.inbox.close()
    this.feedback.close()
    this.messaging.close()
    this.shutdownPromise = Promise.all([last, this.stop(), layers]).then(() => undefined)
    return this.shutdownPromise
  }

  private async stop(): Promise<void> {
    this.murmur?.stop()
    await stopBeforeQuit(this.records.values())
    await this.host.shutdown()
    this.records.clear()
    this.pendingOwners.clear()
    this.stopped = true
    await (await this.launcher.integrated())?.reports.close()
  }

  private record(id: string): Record {
    const record = this.records.get(id)
    if (!record) throw new DomainError("TERMINAL_NOT_FOUND")
    return record
  }

  private available(id: string): void {
    // A closed terminal's id stays taken while its record drains to attached viewers.
    if (this.records.has(id) || this.host.draining(id)) {
      throw new DomainError("CONFLICT", "Terminal id is already taken.")
    }
  }

  /** Reports the record's current summary to every watcher. */
  private announce(record: Record): void {
    markBusy(record)
    this.computer.changed(record)
    this.shellCommands.changed(record)
    this.startups.noticed(record)
    // A closed terminal's watchers already heard it is gone; its exit must not add it back.
    // One stopped to rest is told once it has, as a sleeper (see `Hibernation`).
    if (!record.closed && !record.hibernating) this.streams.changed(() => summaryOf(record))
    this.streams.detailed(record)
    if (!record.closed) {
      this.history.judge(record)
      this.history.observe(record)
    }
  }

  private control(id: string, ownerId: string): Record {
    if (this.stopping) throw new DomainError("CLOSING")
    const record = this.record(id)
    if (record.terminal.controller !== ownerId) throw new DomainError("CONTROL_REQUIRED")
    return record
  }

  private running(record: Record): void {
    if (
      record.terminal.exit !== null ||
      record.terminal.exiting ||
      this.host.closing(record.summary.id)
    )
      throw new DomainError("TERMINAL_EXITED")
  }

  /** Reacts to the terminal: what it draws, its exit, its size, title and prompts. */
  private listen(record: Record): void {
    const { terminal } = record
    terminal.on("drawn", () => {
      this.typing.doorbellChanged(record.summary.id)
      this.typing.dialogsChanged(record.summary.id)
      this.streams.drawn(record.summary.id)
      // Once on the screen: a save while it was drawing may have taken the screen before.
      record.screenChanged = true
    })
    terminal.on("exit", () => this.exited(record))
    // Its summary's size is the terminal's own, drawn now.
    terminal.on("resized", () => this.announce(record))
    // A harness may tell by the title it sets that its prompt shows.
    terminal.on("title", (title, child) => {
      record.title = title
      this.shown.screenTitled(record, child, title)
    })
    terminal.on("cwd", (cwd, child, taken) => this.prompted(record, child, cwd, taken))
    terminal.on("marked", (code) => this.moved.seen(record, code))
    terminal.on("launched", (launch, child) => this.startups.launched(record, child, launch))
    // No marker keeps a line that is no longer the one it marked.
    terminal.on("reset", () => forgetPrompts(record))
    // What the person's keys did, once they count.
    terminal.on("keys", (keys) => this.keyed(record, keys))
  }

  /**
   * The shell showed its prompt in `cwd`: its agent is no longer in the foreground. A
   * shell resuming an agent reports its first prompt once the agent exits, so a resume
   * command still waiting by now was never taken.
   */
  private prompted(record: Record, child: Pty, cwd: string, taken: boolean): void {
    // The shell that is left of an agent stopped to rest has no program to forget.
    if (record.terminal.pty !== child || record.hibernating) return
    if (!taken && this.early.hold(record, () => this.prompted(record, child, cwd, true))) return
    record.promptedAt = Date.now()
    // A restore still to be confirmed has failed once the shell's prompt is back.
    this.history.prompted(record)
    // Whether a non-empty line was entered since the last prompt: a command may have run.
    const entered = record.lineEntered
    record.lineEntered = false
    record.line = emptyLine
    record.submitted = false
    markPrompt(record, entered)
    record.readyEntered = false
    this.shellCommands.end(record)
    // Whether the startup command (an agent opened or resumed there) ran, so this prompt
    // is the first after it ended.
    const cancelled = record.startupRuns && cancelResume(record)
    const ran = record.startupRuns && !cancelled
    record.startupRuns = false
    if (markBusy(record)) this.announce(record)
    record.changed = true
    const moved = cwd !== record.summary.cwd
    const binding = record.bound?.binding ?? null
    const holder = binding && holderOf(binding)
    // The agent it was started to run left without ever binding a session (a failed
    // login, Ctrl-C at startup, a declined trust): the lead it had ends with it. One bound
    // ends the lead only once its process is gone; suspended with Ctrl+Z it still runs,
    // and comes back with `fg`. A process Novadeck can't name can't be told suspended.
    if (binding === null) {
      // A woken agent that failed leaves the row resumable and its lead standing (`Record.woken`).
      if (record.woken !== undefined) this.sleepers.failed(record, "its agent did not start")
      // Or the agent a Ctrl+Z left suspended, found gone with no session bound since.
      else if (ran || (record.suspended !== null && !alive(record.suspended)))
        this.bindings.endLeadGone(record)
    } else if (holder && alive(holder)) {
      record.suspended = holder
    } else this.bindings.endLeadGone(record)
    // Nothing came of the agent the shell was opened to run: it is a plain shell now.
    if (binding === null && (ran || cancelled)) endExpecting(record, this.messaging, this.murmur)
    // An agent whose prompt showed, with no session bound, left with it: first, so the
    // binding's end never shows its prompt ready again.
    this.messaging.unshown(record.summary.id)
    this.bindings.endBinding(record)
    this.sampler.prompted(record)
    if (moved) {
      record.summary = { ...record.summary, cwd }
      this.announce(record)
      this.saves.save(record, false)
    }
    // Every return to the prompt names the shell again (murmur skips one that shows what it
    // last described), but not one an agent just left: that is its agent's, till the next.
    if (binding === null || moved) this.murmur?.prompted(record.summary.id, entered || moved)
  }

  /** The shell exited: the agent layer lets go of it, before its viewers read the exit. */
  private exited(record: Record): void {
    this.shellCommands.end(record, false)
    this.bindings.exited(record)
    forgetPrompts(record)
    // An exited terminal takes no messages; its agent's are gone until it runs again. One
    // stopped to rest keeps them, and its Inbox: it is no exit (see `Hibernation`).
    if (!record.hibernating) {
      this.messaging.unregister(record.summary.id)
      this.inbox.reconcile(record.summary.id)
    }
    this.typing.forget(record.summary.id)
    record.summary = {
      ...record.summary,
      process: null,
      busy: false,
      ...noAgent,
    }
    cancelResume(record)
    this.history.cancelled(record)
    // Its screen is let go with it, so only what restores it is saved now.
    this.saves.save(record, !record.hibernating)
    this.announce(record)
  }

  /** Ends a terminal's shell and what it started (see the host's `terminate`). */
  private terminate(record: Record): Promise<void> {
    return this.host.terminate(record.summary.id)
  }

  /** The host let an exited terminal go: its record goes, but it's kept saved until closed. */
  private evicted(id: string, terminal: Terminal): void {
    const record = this.records.get(id)
    if (record?.terminal !== terminal) return
    this.records.delete(id)
    this.messaging.unregister(id)
    this.inbox.reconcile(id)
    this.typing.forget(id)
    // Its record is let go, but the terminal is kept, saved, until it is closed.
    const saved = this.saves.saved(id)
    if (saved) {
      this.sleepers.rest(saved)
      this.streams.savedChanged(saved)
    } else this.streams.removed(record.summary)
    this.streams.end(id)
    // Which chain it belongs to, as `forget` drops it on close; the chain's own times stay
    // until they pass out of the window.
    this.calls.forgetOpener(id, { closed: false })
  }

  /** Forgets an exited terminal; its screen lasts until its viewers finish reading. */
  private remove(record: Record): void {
    const id = record.summary.id
    if (this.records.get(id) !== record) return
    record.closed = true
    this.records.delete(id)
    this.names.release(record.summary.sessionId, record.summary.handle, id)
    this.streams.removed(record.summary)
    this.streams.end(id)
    this.host.remove(id)
  }
}

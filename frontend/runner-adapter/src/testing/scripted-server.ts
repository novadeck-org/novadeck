import type { ThemeSource } from "@novadeck/core/port"
import type { CanvasLayout } from "@novadeck/core/types"
import {
  contract,
  compatibility,
  type AgentName,
  type Approval,
  type ApprovalAnswer,
  type Machine,
  type TerminalChange,
  type TerminalEvent,
  type TerminalSummary,
} from "@novadeck/protocol"
import { messagePort } from "@novadeck/wire/client"
import { memoryPorts } from "@novadeck/wire/testing"
import { implement, ORPCError } from "@orpc/server"
import { RPCHandler } from "@orpc/server/message-port"

import { connectRunnerBackend, type MachinesOptions } from "../index"
import { encodeSession } from "../sessions/state"
import { channel } from "./channel"
import { id, keptSummary, savedSession } from "./scripted"

// Test support: a runner the whole app boots over, at the wire, for the counter run. Browser
// code: unlike `runner.ts`, it imports nothing Node-only.

// Waits for the next value of a channel, or undefined once the call is cancelled.
const nextOrAbort = async <T>(
  next: Promise<IteratorResult<T, undefined>>,
  signal: AbortSignal | undefined,
): Promise<IteratorResult<T, undefined> | undefined> => {
  if (signal?.aborted) return undefined
  let stop: (() => void) | undefined
  const aborted = new Promise<undefined>((resolve) => {
    stop = () => resolve(undefined)
    signal?.addEventListener("abort", stop, { once: true })
  })
  try {
    return await Promise.race([next, aborted])
  } finally {
    if (stop) signal?.removeEventListener("abort", stop)
  }
}

// A stream that yields nothing until the client lets go of it.
// eslint-disable-next-line require-yield -- It never has anything to yield.
const idle = async function* ({ signal }: { signal?: AbortSignal }) {
  await nextOrAbort(new Promise<never>(() => {}), signal)
}

// How many rows of each terminal's output its runner screen keeps for a snapshot.
const screenRows = 24
const handles = "moth fox owl crow kite raven wren lark finch heron swift robin hawk".split(" ")
const encoder = new TextEncoder()

// A runner the whole app boots over, at the wire: the whole contract served over an
// in-memory port, under the real client and the real adapter, so a procedure the contract
// adds or changes fails to compile here. It holds one project whose shown session holds
// `terminals` Claude Code agents, every one running, laid out in Grid. The test reports
// changes to a terminal through the runner's watch and writes output into its attached
// streams; the runner counts the bytes those streams send the UI and the streams open at
// once. A procedure the script doesn't play fails, and is noted in `unscripted`.
export const scriptedRunner = ({
  terminals: count,
  canvas,
  server,
  ids = 0,
  project = "Agents",
  agents,
  machines,
  revision = compatibility.revision,
}: {
  readonly terminals: number
  readonly revision?: number
  // Opens the session in Canvas, laid out so.
  readonly canvas?: CanvasLayout
  // Who the runner says it is in its handshake; none says nothing, as before revision 30.
  readonly server?: { readonly id: string; readonly name: string }
  // Where its ids start, so two runners' projects, sessions and terminals differ.
  readonly ids?: number
  // Its project's name.
  readonly project?: string
  // The agent in each terminal, by its place; Claude Code in each where absent.
  readonly agents?: readonly AgentName[]
  // The machines it links to, as `machines.watch` tells them, and grants each a credential.
  readonly machines?: readonly Machine[]
}) => {
  const projectId = id(ids + 98)
  const sessionId = id(ids + 100)
  const terminalIds = Array.from({ length: count }, (_, index) => id(ids + index + 1))
  const agentAt = (index: number): AgentName => agents?.[index] ?? "claude"
  const summaries = new Map(
    terminalIds.map((terminalId, index) => [
      terminalId,
      keptSummary(terminalId, sessionId, {
        title: `Agent ${index + 1}`,
        handle: handles[index] ?? `moth${index + 1}`,
        started: true,
        run: 1,
        agentRan: true,
        restorable: false,
        busy: false,
        process: { name: agentAt(index), argv: null },
        agent: agentAt(index),
        activity: {
          state: "working",
          background: null,
          waiting: null,
          attention: { pending: 0, kind: null },
          planning: false,
          subagents: [],
          lastTurn: null,
        },
        telemetry: {
          context: { occupied: 0, capacity: 200_000 },
          limits: [],
          model: "Opus",
          effort: null,
        },
      }),
    ]),
  )
  // Each terminal's screen: the rows of output it keeps for a snapshot.
  const screens = new Map(terminalIds.map((terminalId) => [terminalId, [] as string[]]))
  // Each attached stream's queue, by terminal.
  const streams = new Map<string, Set<ReturnType<typeof channel<TerminalEvent>>>>()
  const approvals = channel<Approval>()
  const answers: ApprovalAnswer[] = []
  let stopped = 0
  const watchers = new Set<ReturnType<typeof channel<TerminalChange>>>()
  const unscripted: string[] = []
  let bytes = 0
  let written = 0
  let streaming = 0
  let attaches = 0
  let sequence = 0
  const session = {
    id: sessionId,
    projectId,
    name: project,
    visitedAt: 5,
    state: encodeSession(
      savedSession(
        terminalIds.map((terminalId, index) => ({ id: terminalId, lastProcess: agentAt(index) })),
        5,
        sessionId,
        canvas,
      ),
    ),
  }
  // Tells every watcher of a change, as the runner announces one.
  const announce = (change: TerminalChange): void => {
    for (const watcher of watchers) watcher.push(change)
  }
  const toStreams = (terminalId: string, event: TerminalEvent): void => {
    for (const events of streams.get(terminalId) ?? []) events.push(event)
  }
  // The terminal goes: its streams end, and watchers hear of it.
  const remove = (terminalId: string): void => {
    summaries.delete(terminalId)
    for (const events of streams.get(terminalId) ?? []) events.end()
    announce({ type: "removed", terminalId, sessionId })
  }
  // Counts what a stream sends the UI.
  const sent = (event: TerminalEvent): TerminalEvent => {
    if (event.type === "snapshot" || event.type === "output")
      bytes += encoder.encode(event.data).length
    return event
  }
  const api = implement(contract)
  // A procedure the script doesn't play: noted, and failed.
  const unplayed = (name: string) => (): never => {
    unscripted.push(name)
    throw new Error(`The counter run doesn't script ${name}`)
  }
  const router = api.router({
    wire: {
      handshake: api.wire.handshake.handler(() => ({
        epoch: id(ids + 99),
        protocolVersion: revision,
        ...(server && { server }),
      })),
    },
    projects: {
      list: api.projects.list.handler(() => [
        { id: projectId, name: project, cwd: "/tmp", pinned: false },
      ]),
      create: api.projects.create.handler(unplayed("projects.create")),
      rename: api.projects.rename.handler(unplayed("projects.rename")),
      arrange: api.projects.arrange.handler(() => {}),
      watch: api.projects.watch.handler(idle),
      remove: api.projects.remove.handler(unplayed("projects.remove")),
      folder: api.projects.folder.handler(unplayed("projects.folder")),
      checkout: api.projects.checkout.handler(() => ({ behind: null, moved: 0, head: null })),
      updateCheckout: api.projects.updateCheckout.handler(unplayed("projects.updateCheckout")),
      sync: api.projects.sync.handler(() => ({ repos: [] })),
      syncSeen: api.projects.syncSeen.handler(() => {}),
    },
    sessions: {
      list: api.sessions.list.handler(() => [session]),
      create: api.sessions.create.handler(unplayed("sessions.create")),
      rename: api.sessions.rename.handler(unplayed("sessions.rename")),
      arrange: api.sessions.arrange.handler(() => {}),
      remove: api.sessions.remove.handler(unplayed("sessions.remove")),
      save: api.sessions.save.handler(() => {}),
      change: api.sessions.change.handler(() => ({ revision: 1 })),
      watch: api.sessions.watch.handler(idle),
    },
    terminals: {
      list: api.terminals.list.handler(() => [...summaries.values()]),
      create: api.terminals.create.handler(unplayed("terminals.create")),
      requests: api.terminals.requests.handler(idle),
      answerRequest: api.terminals.answerRequest.handler(unplayed("terminals.answerRequest")),
      approvals: api.terminals.approvals.handler(async function* ({ signal }) {
        for (;;) {
          // eslint-disable-next-line no-await-in-loop -- Requests arrive in order.
          const next = await nextOrAbort(approvals.iterator.next(), signal)
          if (!next || next.done) return
          yield next.value
        }
      }),
      answerApproval: api.terminals.answerApproval.handler(({ input }) => {
        answers.push(input)
      }),
      release: api.terminals.release.handler(unplayed("terminals.release")),
      move: api.terminals.move.handler(unplayed("terminals.move")),
      active: api.terminals.active.handler(() => {}),
      showing: api.terminals.showing.handler(() => {}),
      seen: api.terminals.seen.handler(() => {}),
      watch: api.terminals.watch.handler(async function* ({ signal }) {
        const changes = channel<TerminalChange>()
        watchers.add(changes)
        try {
          for (const terminal of summaries.values()) yield { type: "changed" as const, terminal }
          yield { type: "synced" as const }
          for (;;) {
            // eslint-disable-next-line no-await-in-loop -- Changes go out in order.
            const result = await nextOrAbort(changes.iterator.next(), signal)
            if (!result || result.done) return
            yield result.value
          }
        } finally {
          watchers.delete(changes)
        }
      }),
      attach: api.terminals.attach.handler(async function* ({ input, signal }) {
        const { terminalId } = input
        const summary = summaries.get(terminalId)
        if (!summary) throw new ORPCError("TERMINAL_NOT_FOUND", { status: 404 })
        const events = channel<TerminalEvent>()
        const held = streams.get(terminalId) ?? new Set()
        streams.set(terminalId, held.add(events))
        streaming += 1
        attaches += 1
        try {
          yield { terminalId, type: "attached" as const, mode: input.mode ?? "control" }
          // The screen as it is, at the size it is.
          yield sent({
            terminalId,
            sequence: (sequence += 1),
            type: "snapshot",
            data: (screens.get(terminalId) ?? []).join(""),
            cols: summary.cols,
            rows: summary.rows,
            exit: null,
          })
          for (;;) {
            // eslint-disable-next-line no-await-in-loop -- Output goes out in order.
            const result = await nextOrAbort(events.iterator.next(), signal)
            if (!result || result.done) return
            yield sent(result.value)
          }
        } finally {
          held.delete(events)
          streaming -= 1
        }
      }),
      write: api.terminals.write.handler(({ input: { terminalId, data, by } }) => {
        typed.push({ terminalId, data, ...(by && { by }) })
      }),
      // As the runner does: the terminal takes the size, the watch announces it, then its
      // streams hear of it, the same size included.
      resize: api.terminals.resize.handler(({ input: { terminalId, cols, rows } }) => {
        const current = summaries.get(terminalId)
        if (!current) throw new ORPCError("TERMINAL_NOT_FOUND", { status: 404 })
        const terminal = { ...current, cols, rows }
        summaries.set(terminalId, terminal)
        announce({ type: "changed", terminal })
        toStreams(terminalId, {
          terminalId,
          sequence: (sequence += 1),
          type: "resized",
          cols,
          rows,
        })
      }),
      ack: api.terminals.ack.handler(() => {}),
      // No other client attaches in a script: it controls every terminal it attaches to, and
      // hears no news of control.
      take: api.terminals.take.handler(() => {}),
      controls: api.terminals.controls.handler(async function* ({ signal }) {
        await nextOrAbort(new Promise<never>(() => {}), signal)
        yield* []
      }),
      // As the runner does: a terminal it has goes, and watchers hear of it; one it doesn't
      // is not found.
      close: api.terminals.close.handler(({ input: { terminalId } }) => {
        if (!summaries.has(terminalId)) throw new ORPCError("TERMINAL_NOT_FOUND", { status: 404 })
        remove(terminalId)
      }),
      rename: api.terminals.rename.handler(unplayed("terminals.rename")),
      resetTitle: api.terminals.resetTitle.handler(unplayed("terminals.resetTitle")),
      busy: api.terminals.busy.handler(() => ({ busy: [], unknown: [] })),
      // As the runner does: a file starts by its name, in a folder of its own, and its later
      // parts add to it; the script keeps only the names.
      upload: api.terminals.upload.handler(({ input: { terminalId, name, path } }) => {
        if (path !== undefined) return { path }
        const saved = `/uploads/${(uploads.length + 1).toString()}/${name!}`
        uploads.push({ terminalId, path: saved })
        return { path: saved }
      }),
      restart: api.terminals.restart.handler(unplayed("terminals.restart")),
    },
    agents: {
      list: api.agents.list.handler(() =>
        [...new Set(terminalIds.map((_, index) => agentAt(index)))].map((agent) => ({
          agent,
          available: true,
          connected: true,
        })),
      ),
      watch: api.agents.watch.handler(idle),
      detail: api.agents.detail.handler(idle),
      slice: api.agents.slice.handler(idle),
      transcript: api.agents.transcript.handler(idle),
      transcriptImage: api.agents.transcriptImage.handler(unplayed("agents.transcriptImage")),
      prompt: api.agents.prompt.handler(unplayed("agents.prompt")),
      answer: api.agents.answer.handler(unplayed("agents.answer")),
      saveDialog: api.agents.saveDialog.handler(unplayed("agents.saveDialog")),
      takeBack: api.agents.takeBack.handler(unplayed("agents.takeBack")),
      interrupt: api.agents.interrupt.handler(unplayed("agents.interrupt")),
      keys: api.agents.keys.handler(unplayed("agents.keys")),
      takeBox: api.agents.takeBox.handler(unplayed("agents.takeBox")),
      putBox: api.agents.putBox.handler(unplayed("agents.putBox")),
      clearBox: api.agents.clearBox.handler(unplayed("agents.clearBox")),
      set: api.agents.set.handler(unplayed("agents.set")),
    },
    forges: {
      list: api.forges.list.handler(() => []),
      set: api.forges.set.handler(unplayed("forges.set")),
    },
    history: {
      list: api.history.list.handler(() => []),
      watch: api.history.watch.handler(idle),
    },
    works: {
      watch: api.works.watch.handler(idle),
      made: api.works.made.handler(idle),
      look: api.works.look.handler(unplayed("works.look")),
      show: api.works.show.handler(unplayed("works.show")),
      close: api.works.close.handler(unplayed("works.close")),
      preview: api.works.preview.handler(unplayed("works.preview")),
      fetch: api.works.fetch.handler(unplayed("works.fetch")),
      origins: api.works.origins.handler(unplayed("works.origins")),
    },
    companions: {
      list: api.companions.list.handler(() => ({ items: [], windows: [] })),
      watch: api.companions.watch.handler(idle),
      content: api.companions.content.handler(unplayed("companions.content")),
      changeFile: api.companions.changeFile.handler(unplayed("companions.changeFile")),
      changeRange: api.companions.changeRange.handler(unplayed("companions.changeRange")),
      changeRead: api.companions.changeRead.handler(unplayed("companions.changeRead")),
      save: api.companions.save.handler(unplayed("companions.save")),
      attach: api.companions.attach.handler(unplayed("companions.attach")),
      folders: api.companions.folders.handler(unplayed("companions.folders")),
      wroteTo: api.companions.wroteTo.handler(unplayed("companions.wroteTo")),
      repoint: api.companions.repoint.handler(unplayed("companions.repoint")),
      openInProject: api.companions.openInProject.handler(unplayed("companions.openInProject")),
      pageTrouble: api.companions.pageTrouble.handler(unplayed("companions.pageTrouble")),
      part: api.companions.part.handler(unplayed("companions.part")),
      looks: api.companions.looks.handler(idle),
      answerLook: api.companions.answerLook.handler(unplayed("companions.answerLook")),
      move: api.companions.move.handler(unplayed("companions.move")),
      undock: api.companions.undock.handler(unplayed("companions.undock")),
      close: api.companions.close.handler(unplayed("companions.close")),
      renameWindow: api.companions.renameWindow.handler(unplayed("companions.renameWindow")),
      resetWindowTitle: api.companions.resetWindowTitle.handler(
        unplayed("companions.resetWindowTitle"),
      ),
    },
    inbox: {
      list: api.inbox.list.handler(unplayed("inbox.list")),
      watch: api.inbox.watch.handler(idle),
      answer: api.inbox.answer.handler(unplayed("inbox.answer")),
      answerQuestions: api.inbox.answerQuestions.handler(unplayed("inbox.answerQuestions")),
      read: api.inbox.read.handler(unplayed("inbox.read")),
      dismiss: api.inbox.dismiss.handler(unplayed("inbox.dismiss")),
    },
    feedback: {
      watch: api.feedback.watch.handler(idle),
      settle: api.feedback.settle.handler(unplayed("feedback.settle")),
      ask: api.feedback.ask.handler(unplayed("feedback.ask")),
    },
    messages: {
      list: api.messages.list.handler(unplayed("messages.list")),
      rings: api.messages.rings.handler(unplayed("messages.rings")),
      watch: api.messages.watch.handler(idle),
      pause: api.messages.pause.handler(unplayed("messages.pause")),
      release: api.messages.release.handler(unplayed("messages.release")),
      stop: api.messages.stop.handler(unplayed("messages.stop")),
    },
    voice: {
      watch: api.voice.watch.handler(idle),
      install: api.voice.install.handler(unplayed("voice.install")),
      cancel: api.voice.cancel.handler(unplayed("voice.cancel")),
      uninstall: api.voice.uninstall.handler(unplayed("voice.uninstall")),
      set: api.voice.set.handler(unplayed("voice.set")),
      record: api.voice.record.handler(unplayed("voice.record")),
      transcribe: api.voice.transcribe.handler(unplayed("voice.transcribe")),
      discard: api.voice.discard.handler(unplayed("voice.discard")),
    },
    murmur: {
      watch: api.murmur.watch.handler(idle),
      install: api.murmur.install.handler(unplayed("murmur.install")),
      cancel: api.murmur.cancel.handler(unplayed("murmur.cancel")),
      uninstall: api.murmur.uninstall.handler(unplayed("murmur.uninstall")),
      set: api.murmur.set.handler(unplayed("murmur.set")),
      noteOffered: api.murmur.noteOffered.handler(unplayed("murmur.noteOffered")),
    },
    devices: {
      mint: api.devices.mint.handler(unplayed("devices.mint")),
      list: api.devices.list.handler(() => []),
      revoke: api.devices.revoke.handler(unplayed("devices.revoke")),
      invite: api.devices.invite.handler(unplayed("devices.invite")),
      rename: api.devices.rename.handler(unplayed("devices.rename")),
      me: api.devices.me.handler(unplayed("devices.me")),
      door: api.devices.door.handler(unplayed("devices.door")),
      signIns: api.devices.signIns.handler(unplayed("devices.signIns")),
      readSignIns: api.devices.readSignIns.handler(unplayed("devices.readSignIns")),
    },
    tunnel: {
      get: api.tunnel.get.handler(unplayed("tunnel.get")),
      set: api.tunnel.set.handler(unplayed("tunnel.set")),
      invite: api.tunnel.invite.handler(unplayed("tunnel.invite")),
      forget: api.tunnel.forget.handler(unplayed("tunnel.forget")),
      forgetPlan: api.tunnel.forgetPlan.handler(unplayed("tunnel.forgetPlan")),
      forgetPool: api.tunnel.forgetPool.handler(unplayed("tunnel.forgetPool")),
      status: api.tunnel.status.handler(unplayed("tunnel.status")),
      watch: api.tunnel.watch.handler(unplayed("tunnel.watch")),
    },
    server: {
      // As a desktop app's or a dev run's: not a server install.
      state: api.server.state.handler(() => null),
      // Null, then open till the app lets go, as `noServer` answers.
      watch: api.server.watch.handler(async function* ({ signal }) {
        yield null
        if (signal === undefined || signal.aborted) return
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        )
      }),
      check: api.server.check.handler(() => null),
      update: api.server.update.handler(unplayed("server.update")),
    },
    listener: {
      // As a server's: set where it runs, so no app offers to.
      get: api.listener.get.handler(() => ({ settable: false, settings: null, state: "off" })),
      set: api.listener.set.handler(unplayed("listener.set")),
    },
    machines: {
      list: api.machines.list.handler(() => [...(machines ?? [])]),
      watch: api.machines.watch.handler(async function* ({ signal }) {
        yield [...(machines ?? [])]
        await nextOrAbort(new Promise<never>(() => {}), signal)
      }),
      credential: api.machines.credential.handler(({ input }) => ({
        credential: `ndd_${input.id.slice(0, 8)}_scripted`,
      })),
      invite: api.machines.invite.handler(unplayed("machines.invite")),
      join: api.machines.join.handler(unplayed("machines.join")),
      remove: api.machines.remove.handler(unplayed("machines.remove")),
      removePlan: api.machines.removePlan.handler(unplayed("machines.removePlan")),
      removePool: api.machines.removePool.handler(unplayed("machines.removePool")),
      linkPlan: api.machines.linkPlan.handler(unplayed("machines.linkPlan")),
      confirmLink: api.machines.confirmLink.handler(unplayed("machines.confirmLink")),
      joinPlan: api.machines.joinPlan.handler(unplayed("machines.joinPlan")),
      joinPool: api.machines.joinPool.handler(unplayed("machines.joinPool")),
      pool: api.machines.pool.handler(unplayed("machines.pool")),
      watchPool: api.machines.watchPool.handler(unplayed("machines.watchPool")),
      admissions: api.machines.admissions.handler(unplayed("machines.admissions")),
      approve: api.machines.approve.handler(unplayed("machines.approve")),
      rename: api.machines.rename.handler(unplayed("machines.rename")),
    },
    link: {
      pair: api.link.pair.handler(unplayed("link.pair")),
      hello: api.link.hello.handler(unplayed("link.hello")),
      tunnel: api.link.tunnel.handler(unplayed("link.tunnel")),
      roster: api.link.roster.handler(unplayed("link.roster")),
      post: api.link.post.handler(unplayed("link.post")),
      follow: api.link.follow.handler(unplayed("link.follow")),
      release: api.link.release.handler(unplayed("link.release")),
      stop: api.link.stop.handler(unplayed("link.stop")),
      device: api.link.device.handler(unplayed("link.device")),
      drop: api.link.drop.handler(unplayed("link.drop")),
      names: api.link.names.handler(unplayed("link.names")),
    },
    tour: {
      prepare: api.tour.prepare.handler(unplayed("tour.prepare")),
      fetch: api.tour.fetch.handler(unplayed("tour.fetch")),
      available: api.tour.available.handler(() => true),
      brief: api.tour.brief.handler(unplayed("tour.brief")),
      nudge: api.tour.nudge.handler(unplayed("tour.nudge")),
      artist: api.tour.artist.handler(unplayed("tour.artist")),
      keep: api.tour.keep.handler(unplayed("tour.keep")),
    },
    computer: {
      watch: api.computer.watch.handler(async function* ({ signal }) {
        yield { available: false, holder: null }
        await nextOrAbort(new Promise<never>(() => {}), signal)
      }),
      stop: api.computer.stop.handler(() => {
        stopped += 1
      }),
    },
    host: {
      computer: api.host.computer.handler(unplayed("host.computer")),
      computerReply: api.host.computerReply.handler(unplayed("host.computerReply")),
      transcriptKey: api.host.transcriptKey.handler(unplayed("host.transcriptKey")),
      close: api.host.close.handler(unplayed("host.close")),
      working: api.host.working.handler(unplayed("host.working")),
      launch: api.host.launch.handler(unplayed("host.launch")),
    },
    settings: {
      get: api.settings.get.handler(() => ({
        transcripts: true,
        transcriptsAvailable: true,
        welcomed: true,
        inboxOrder: [],
        inboxSnoozed: [],
        inboxHistory: [],
        hibernateAfterMinutes: 60,
        agentModes: true,
        agentMode: "herd",
        shippingGate: false,
        // Off, unlike a runner's default: the counter run measures busy terminals, and its
        // script has no works to answer the Worktrees panel with.
        worktrees: false,
      })),
      set: api.settings.set.handler(() => {}),
      watch: api.settings.watch.handler(idle),
    },
    preferences: {
      get: api.preferences.get.handler(() => ({ values: {}, revision: 0, writer: null })),
      set: api.preferences.set.handler(unplayed("preferences.set")),
      watch: api.preferences.watch.handler(idle),
    },
  })
  // What the app typed into the terminals.
  const typed: { terminalId: string; data: string; by?: "agent" }[] = []
  // The files the app saved on the runner, in order, and where.
  const uploads: { terminalId: string; path: string }[] = []
  let connections = 0
  // A fresh port to the runner, served at once.
  const port = () => {
    const [served, client] = memoryPorts()
    connections += 1
    served.addEventListener("close", () => (connections -= 1))
    new RPCHandler(router).upgrade(served, { context: {} })
    return client
  }
  const connect = (signal: AbortSignal, theme: ThemeSource, following?: MachinesOptions) => {
    const client = port()
    return connectRunnerBackend(signal, () => {}, {
      transport: () => messagePort(client),
      theme,
      ...(following && { machines: following }),
    })
  }
  return {
    terminalIds,
    // Connects the app to the runner, as the desktop app does to its own; with `following`, it
    // follows the machines this runner links to.
    connect,
    // Reaches the runner afresh on each connection, as another machine is reached.
    transport: () => messagePort(async () => port()),
    projectId,
    // Changes a terminal as the runner reports it, as a status-line tick does.
    report: (
      terminalId: string,
      change: (summary: TerminalSummary) => Partial<TerminalSummary>,
    ) => {
      const current = summaries.get(terminalId)!
      const terminal = { ...current, ...change(current) }
      summaries.set(terminalId, terminal)
      announce({ type: "changed", terminal })
    },
    // Closes every terminal, as another window closing them would: the app lets go of
    // their screens and streams.
    closeAll: () => [...summaries.keys()].forEach(remove),
    // Writes output to the terminal's screen and every stream attached to it.
    write: (terminalId: string, data: string) => {
      written += encoder.encode(data).length
      screens.set(terminalId, [...(screens.get(terminalId) ?? []), data].slice(-screenRows))
      toStreams(terminalId, { terminalId, sequence: (sequence += 1), type: "output", data })
    },
    // The bytes the terminals' streams have sent the UI, snapshots included.
    bytes: () => bytes,
    // The bytes written to the terminals' screens, whoever streams them.
    written: () => written,
    // What the app typed into the terminals, in order.
    typed: (): readonly {
      readonly terminalId: string
      readonly data: string
      readonly by?: "agent"
    }[] => typed,
    ask: (stage: "ask" | "confirm") => {
      const from = terminalIds[0]!
      approvals.push({
        type: "request",
        requestId: id(ids + 90),
        from,
        terminalId: from,
        sessionId,
        stage,
        action: { type: "computer" },
      })
    },
    answers: () => answers,
    stopped: () => stopped,
    // The files the app saved on the runner, in order, and where.
    uploads: (): readonly { readonly terminalId: string; readonly path: string }[] => uploads,
    // How many terminals' streams are attached now.
    streaming: () => streaming,
    // How many streams have attached, over the runner's life.
    attaches: () => attaches,
    // Whether a connection is open.
    connected: () => connections > 0,
    // The procedures the app called that the script doesn't play.
    unscripted: (): readonly string[] => unscripted,
  }
}

import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer, type Server, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import type { Background, Report } from "@novadeck/harness-core/report"
import type { AgentName } from "@novadeck/protocol"

import { logs } from "../log.js"
import { relayHook, type GateCall } from "./hook.js"
import { object, type Fields } from "./json.js"
import { mcpAnswer, type McpCall } from "./mcp.js"

const log = logs.for("reports")

/**
 * What a Stop or prompt-time hook hears back as it asks (see dev-docs/agent-messaging.md):
 * what it prints, exactly as its agent expects, and the lease it acknowledges once it has
 * printed it. A null `stdout` leaves the hook to print what it does without Novadeck.
 */
export type HookAnswer = { readonly leaseId: string | null; readonly stdout: string | null }

/** The answer to an ask that failed, took too long, or could not be read. */
export const unheard: HookAnswer = { leaseId: null, stdout: null }

/**
 * Who a relay speaks for: a terminal and its token, as the environment it runs in names them. In
 * a `background` session that terminal is only the one its service was started from, and the
 * token may be the runner's own for such sessions (see `terminals/binding/moved.ts`).
 */
export type Sender = {
  readonly terminalId: string
  readonly token: string
  readonly background?: Background
}

/** A hook's word that it printed what a lease delivers. */
export type Ack = Sender & { readonly leaseId: string }

/**
 * What Novadeck's MCP server forwards: a tool call an agent made in a terminal, which
 * waits for its answer. `show` shows something beside it, `showing` lists what is
 * there, `look` pictures a page there and `closeShown` closes what it showed (see `companions/items.ts`), `open` opens a new terminal beside it (see
 * `terminals/opens.ts`), `close` closes another terminal of its project and session (see
 * `terminals/closes.ts`), `lead` asks the person to let it lead another terminal's agent and
 * `release` ends such a lead (see `terminals/leads.ts`), `join`, `leave` and `handLead` change a team from inside, as a member or a lead (see `terminals/teams.ts`), `worktrees` (whether the person turned them on, which the tools' listing asks), `mode` (how
 * agents work with each other, Herd, Solo or Swarm, which the handshake and the listing ask), `openWorktree`, `takeWorktree`,
 * `closeWorktree` and `giveWorktree` make, claim, remove and hand on the git worktrees agents
 * work in (see `worktrees/calls.ts`), and `send`, `agents` and `team` message other terminals' agents and
 * describe them (see `messaging/sending.ts`), and `describe` names and says what the caller's own
 * terminal works on (see `terminals/describe-request.ts`); the runner reads `request`, and nothing
 * here does.
 */
export type Call = Sender & {
  readonly type: CallType
  readonly request: { readonly [key: string]: unknown }
}

const callTypes = [
  "show",
  "showing",
  "look",
  "computer",
  "closeShown",
  "open",
  "close",
  "lead",
  "release",
  "join",
  "leave",
  "handLead",
  "worktrees",
  "permit",
  "mode",
  "openWorktree",
  "takeWorktree",
  "closeWorktree",
  "giveWorktree",
  "send",
  "agents",
  "team",
  "describe",
  "models",
  "ask",
  "tell",
  "done",
  "feedback",
] as const
export type CallType = (typeof callTypes)[number]

/** The answer to a call that failed, took too long, or could not be read. */
export const unanswered = { ok: false, reason: "Novadeck couldn't show it." } as const

/** The same, for each type of call. */
export const unansweredCalls = {
  show: unanswered,
  showing: { ok: false, reason: "Novadeck couldn't list what is showing beside you." },
  computer: { ok: false, reason: "Novadeck couldn't reach the desktop." },
  look: { ok: false, reason: "Novadeck couldn't picture the page." },
  closeShown: { ok: false, reason: "Novadeck couldn't close it." },
  open: { ok: false, reason: "Novadeck couldn't open the terminal." },
  close: { ok: false, reason: "Novadeck couldn't close the terminal." },
  lead: { ok: false, reason: "Novadeck couldn't ask the user to let you lead the terminal." },
  release: { ok: false, reason: "Novadeck couldn't release the terminal." },
  join: { ok: false, reason: "Novadeck couldn't join the terminal's team." },
  leave: { ok: false, reason: "Novadeck couldn't leave the team." },
  handLead: { ok: false, reason: "Novadeck couldn't hand your team over." },
  worktrees: { ok: false, reason: "Novadeck couldn't tell whether worktrees are on." },
  permit: { ok: false, reason: "Novadeck couldn't declare it." },
  mode: { ok: false, reason: "Novadeck couldn't tell how agents work together." },
  openWorktree: { ok: false, reason: "Novadeck couldn't open the worktree." },
  takeWorktree: { ok: false, reason: "Novadeck couldn't take the worktree." },
  closeWorktree: { ok: false, reason: "Novadeck couldn't close the worktree." },
  giveWorktree: { ok: false, reason: "Novadeck couldn't give the worktree." },
  send: { ok: false, reason: "Novadeck couldn't send the message." },
  agents: { ok: false, reason: "Novadeck couldn't list the terminals." },
  team: { ok: false, reason: "Novadeck couldn't list your team." },
  ask: { ok: false, reason: "Novadeck couldn't save the ask." },
  tell: { ok: false, reason: "Novadeck couldn't save the update." },
  done: { ok: false, reason: "Novadeck couldn't save the report." },
  feedback: { ok: false, reason: "Novadeck couldn't save the feedback draft." },
  describe: { ok: false, reason: "Novadeck couldn't describe the terminal." },
  models: { ok: false, reason: "Novadeck couldn't list the models." },
} as const satisfies { readonly [type in CallType]: { ok: false; reason: string } }

/** Who sent a message: a terminal, and a token that could be the runner's. */
const sender = (value: Fields): Sender | undefined => {
  const { terminalId, token } = value
  if (typeof terminalId !== "string" || terminalId.length > 64) return undefined
  // The runner's tokens are 48 hex digits; anything else cannot match one.
  if (typeof token !== "string" || !/^[0-9a-f]{48}$/.test(token)) return undefined
  const { job, outside: said } = object(value.background) ? value.background : {}
  const outside = said === true
  // As long as a path may be: a longer one names no folder.
  return typeof job === "string" && job !== "" && job.length <= 4_096
    ? { terminalId, token, background: { job, ...(outside && { outside }) } }
    : { terminalId, token }
}

// A relay's first line, but for a hook's, and its acknowledgement are short: a terminal,
// a token and a few words, well within this.
const maxBytes = 65_536

/** What a relay sends once its agent closed its side: answer what's under way, then close. */
const relayEnd = JSON.stringify({ relay: "eof" })

// A relay's hook: its agent's payload, up to a million characters, escaped as JSON text,
// which may double it, with room for the rest.
const maxRelayHook = 2_100_000

/** How a relay's first line starts, naming the version of what it carries. */
const relayStart = '{"relay":'

/**
 * The versions of the relay protocol the runner speaks (see dev-docs/backend-api.md, "Relay
 * protocol"). An agent's plugin starts whichever relay the install that connected it
 * last copied in, so a runner can meet a relay older or newer than its own: when the
 * protocol changes, the runner keeps taking the version before it for a release. A
 * relay the runner doesn't take answers by itself, with no tools.
 */
const relayVersions: ReadonlySet<number> = new Set([2])

// What the endpoint turned away, said once each, so a mismatch shows in the runner's log
// without filling it.
const refused = new Set<string>()
const refuse = (value: unknown): void => {
  const relay =
    typeof value === "object" && value !== null && "relay" in value ? value.relay : undefined
  const why =
    relay === undefined
      ? "a connection that isn't a relay's"
      : typeof relay === "number"
        ? `a relay speaking version ${relay} of its protocol`
        : "a relay speaking a version it doesn't name as a number"
  if (refused.has(why)) return
  refused.add(why)
  log.error("reports.refused", `Novadeck's report endpoint turned away ${why}.`)
}

// One line of an agent's MCP session may hold more than a hook's report, as a message's
// text, but not without end.
const maxSessionLine = 1_048_576

// How much of a line too long to take is kept, at each end, to find its id.
const idWindow = 4096

/**
 * The answer to a line too long to take, with the id it was sent with, so the call it was
 * gets an answer and the session goes on. A client writes the id first or last: last when
 * it closes the line, as the MCP SDK writes it, or else the first the line's start names.
 */
const tooLong = (head: string, tail: string): string => {
  const value = '(-?\\d+|"(?:[^"\\\\]|\\\\.)*")'
  const named =
    new RegExp(`"id"\\s*:\\s*${value}\\s*}\\s*$`).exec(tail)?.[1] ??
    new RegExp(`"id"\\s*:\\s*${value}`).exec(head)?.[1]
  let id: unknown = null
  try {
    id = named === undefined ? null : JSON.parse(named)
  } catch {
    // Unreadable: answered without one.
  }
  const message =
    "The request is over 1 MiB, more than Novadeck takes; put long content in a file and pass its path."
  return JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32600, message } })
}

/**
 * Serves one agent's MCP session over a relay's connection, from `rest`, what came after
 * the relay's first line, once it has told the relay it takes the session, in the
 * relay's own version: each line the agent sent is answered with a line, as it is
 * done, so a slow call holds up no other. Once the relay sends its end, the session
 * answers what is under way and closes. Calls carry the terminal and token the relay
 * named; outside a terminal it named, the server offers no tools. `tools` is told once
 * the session answered its first listing of them, and once it closes after that.
 */
const serveSession = (
  socket: Socket,
  rest: string,
  call: McpCall | undefined,
  version: number,
  tools?: (listed: boolean) => void,
): void => {
  // The session is taken: the relay carries the agent's lines from here on.
  socket.write(`${JSON.stringify({ relay: version, ok: true })}\n`)
  let buffer = ""
  let pending = 0
  let ended = false
  // Whether the agent has had the tools' listing, so it holds Novadeck's tools.
  let listed = false
  socket.on("close", () => {
    if (listed) tools?.(false)
  })
  const settle = () => {
    if (ended && pending === 0) socket.end()
  }
  const take = (line: string) => {
    if (line === relayEnd) {
      ended = true
      settle()
      return
    }
    pending += 1
    let listing = false
    mcpAnswer(line, call, () => (listing = true))
      .then((reply) => {
        if (reply === undefined || !socket.writable) return
        socket.write(`${reply}\n`)
        if (listing && !listed) {
          listed = true
          tools?.(true)
        }
      })
      .catch(() => {})
      .finally(() => {
        pending -= 1
        settle()
      })
  }
  // Whether the line under way was too long to take, and what is left of it goes unread.
  // Its start and, as it goes, its end: answered once it ends.
  let skipping: { head: string; tail: string } | undefined
  const read = (chunk: string) => {
    buffer += chunk
    let end
    while ((end = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, end)
      buffer = buffer.slice(end + 1)
      if (ended) return
      // However it arrived, whole or in pieces, a line over the limit isn't taken.
      if (!skipping && line.length <= maxSessionLine) {
        take(line.trim())
        continue
      }
      const head = skipping?.head ?? line.slice(0, idWindow)
      const tail = ((skipping?.tail ?? "") + line).slice(-idWindow)
      if (socket.writable) socket.write(`${tooLong(head, tail.trimEnd())}\n`)
      skipping = undefined
    }
    if (!skipping && buffer.length > maxSessionLine) {
      skipping = { head: buffer.slice(0, idWindow), tail: "" }
    }
    if (skipping) {
      skipping.tail = (skipping.tail + buffer).slice(-idWindow)
      buffer = ""
    }
  }
  socket.on("data", read)
  // A relay that went away without its end has nothing more to answer.
  socket.on("end", () => {
    ended = true
    settle()
  })
  read(rest)
}

/** An answer, or `failed` once it fails or `ms` pass. */
const within = async <T>(
  answer: Promise<T>,
  ms: number,
  failed: T,
  late: T = failed,
): Promise<T> => {
  const timeout = new AbortController()
  const result = await Promise.race([
    answer.catch(() => failed),
    sleep(Math.max(0, ms), late, { signal: timeout.signal }).catch(() => failed),
  ])
  timeout.abort()
  return result
}

export type ReportsOptions = {
  readonly platform?: NodeJS.Platform
  /** How long a sender has to send its line, in milliseconds. */
  readonly readMs?: number
  /**
   * How long a call waits for its answer before it gets its type's `unansweredCalls`, in
   * milliseconds: by default 8 s.
   */
  readonly answerMs?: number
  /**
   * The same for opening a terminal, which waits for Novadeck's window to make it, slow to
   * start a shell on some Windows machines: by default `openCallMs`.
   */
  readonly openMs?: number
  /**
   * The same for a look, which waits for the client to picture the page, a fresh load
   * included: by default 24 s, past the runner's 20 s wait for the client.
   */
  readonly lookMs?: number
  /**
   * The same for a worktree call, and a describe that titles a worktree, which wait their turn
   * in the runner's queue: by default `worktreeCallMs`.
   */
  readonly worktreeMs?: number
}

/** What the endpoint hands on, each to the runner, which checks its token. */
export type ReportHandlers = {
  /** A hook's report; its relay hears `unheard` back. */
  readonly report: (report: Report) => void
  /**
   * A hook's ask, answered by `deadline` or as `unheard`; `gate` is the shell command the
   * shipping gate answers, which the hook was sent for it alone or beside an ask of its own.
   */
  readonly ask: (report: Report, deadline: number, gate?: GateCall) => Promise<HookAnswer>
  /** Whether the shipping gate answers `agent`'s `event`: only while it is on. */
  readonly gating?: (agent: AgentName, event: string) => boolean
  /** A hook's acknowledgement of a lease, which gets no answer. */
  readonly ack: (ack: Ack) => void
  /** A tool call, answered within `answerMs` or as unanswered. */
  readonly call: (call: Call) => Promise<unknown>
  /**
   * An agent's MCP session in a terminal had its first listing of the tools answered
   * (`listed`), or closed after that (not): `from` is the terminal and token its relay
   * named, `session` the connection's own id, the same for both.
   */
  readonly tools: (from: Sender, session: string, listed: boolean) => void
  /**
   * Told once an agent in a session started outside Novadeck is a terminal's, and so offered its
   * tools: true then, and false should it have `gone` before.
   */
  readonly serves?: (from: Sender, gone: AbortSignal) => Promise<boolean>
  /**
   * A launcher's fetch of Novadeck's own copy of an agent, by `name` (`nova`), in the terminal
   * its relay named: settles once it is in place, with the variables the agent is given where
   * there are any (its model service's), telling its `progress` in lines a person reads, or fails
   * with a reason a person reads. Absent, every fetch fails.
   */
  readonly fetch?: (
    name: string,
    progress: (line: string) => void,
    terminalId: string,
  ) => Promise<Readonly<Record<string, string>> | void>
}

export type Reports = {
  /** Where hooks and calls connect: a socket in a private directory, or a named pipe. */
  readonly endpoint: string
  close(): Promise<void>
}

/**
 * Listens for Novadeck's relays (see backend/relay), which speak only the relay
 * protocol (dev-docs/backend-api.md, "Relay protocol"). Each connection's first line names
 * the relay's version and what it carries: an agent's hook, a report or an ask, answered
 * with one line, a `HookAnswer`, and then perhaps acknowledged (see `serveHook`); or an
 * agent's MCP session, which stays open for as long as the agent runs, its tool calls
 * handed on as calls (see `serveSession`). A connection whose first line is anything
 * else is ended without an answer. None is checked against the terminal's own token
 * here; the handlers do.
 */
/**
 * How long an open call (`open_terminal`, `open_agent`) waits for its answer by default, as a
 * look does: the runner answers it within that, past the window's deadline (see
 * `OpenRequests.request`). Claude Code's MCP tool timeout is counted in hours, Codex's
 * `tool_timeout_sec` defaults to 60 s, and Antigravity and opencode take a 24 s look.
 */
export const openCallMs = 24_000

/**
 * How long a worktree call (`open_worktree`, `take_worktree`, `give_worktree`,
 * `close_worktree`) waits for its answer by default, as long as an open call's. The runner does
 * them one at a time (`serial` in worktrees/worktrees.ts), each a few git commands, so one waits
 * for those already asked: on a loaded Windows runner two builders opening theirs at once took
 * 5.7 s and over 8 s, past the 8 s other calls get, and the second was told Novadeck couldn't
 * open the worktree it then went on to make (#1449's run 47390514931). A call queued behind
 * longer work (a Trash of large worktrees, a slow fetch before an open) can still run past it:
 * an open is then told it may yet open (`lateCalls`).
 */
export const worktreeCallMs = openCallMs

/**
 * What a call the runner goes on with after its answer's time ran out is told: not that it
 * failed, as the runner may yet do it. Called again, `open_worktree` names the worktree's folder
 * if it opened meanwhile (it refuses a second one in its group, saying where the first is).
 */
const lateCalls: Partial<Record<Call["type"], { ok: false; reason: string }>> = {
  openWorktree: {
    ok: false,
    reason:
      "Novadeck is still opening the worktree, slower than its answer could wait, so it may yet " +
      "open. Call open_worktree again with the same branch in a moment: if it opened, the answer " +
      "says where.",
  },
  closeWorktree: {
    ok: false,
    reason:
      "Novadeck is still closing the worktree, slower than its answer could wait, so it may yet " +
      "close. Call close_worktree again with the same path in a moment: if it closed, the answer " +
      "says so.",
  },
}

/** The most of an error's message an answer carries. */
const saidAtMost = 300

/**
 * What a call that failed on an error is told. A close may have done part of its work by then (git
 * forgets a worktree before its branch goes), so it says what went wrong rather than only that it did.
 */
const brokenCall = (type: CallType, error: unknown): { ok: false; reason: string } => {
  const { reason } = unansweredCalls[type]
  const said = (error instanceof Error ? error.message : String(error))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, saidAtMost)
  if (type !== "closeWorktree" || said === "") return { ok: false, reason }
  return { ok: false, reason: `${reason.replace(/\.$/, "")}: ${said.replace(/\.$/, "")}.` }
}

export const listenForReports = async (
  handlers: ReportHandlers,
  options: ReportsOptions = {},
): Promise<Reports> => {
  const {
    platform = process.platform,
    readMs = 2_000,
    answerMs = 8_000,
    lookMs = 24_000,
    openMs = openCallMs,
    worktreeMs = worktreeCallMs,
  } = options
  const callMs = {
    look: lookMs,
    computer: openMs,
    open: openMs,
    openWorktree: worktreeMs,
    takeWorktree: worktreeMs,
    giveWorktree: worktreeMs,
    closeWorktree: worktreeMs,
    // Titling a worktree waits in the same queue (`retitle`).
    describe: worktreeMs,
  } as Partial<Record<Call["type"], number>>
  const directory =
    platform === "win32" ? undefined : await mkdtemp(join(tmpdir(), "novadeck-reports-"))
  const endpoint =
    directory === undefined
      ? `\\\\.\\pipe\\novadeck-reports-${randomUUID()}`
      : join(directory, "reports.sock")
  // A relay's call: the terminal and token it named, answered within `answerMs`.
  const relayCall =
    (from: Sender): McpCall =>
    (type, request) =>
      within(
        handlers.call({ type, ...from, request }).catch((error: unknown) => {
          log.error("reports.call-failed", "A tool call failed", { err: error, data: { type } })
          return { ...brokenCall(type, error), unexplained: true }
        }),
        callMs[type] ?? answerMs,
        { ...unansweredCalls[type], unexplained: true },
        lateCalls[type] ?? { ...unansweredCalls[type], unexplained: true },
      )
  /**
   * Answers a relay's hook with one line, a `HookAnswer`: a report at once, an ask by
   * its deadline or as `unheard`. The relay then prints what it delivers and, holding a
   * lease, acknowledges it with one more line, `{ ack }`, on the same connection.
   */
  const serveHook = async (socket: Socket, value: Fields, rest: string) => {
    // What the relay sends after its hook, read from the start: its acknowledgement,
    // which counts once its answer named the lease it acknowledges.
    let text = rest
    let lease: string | undefined
    // Whether the acknowledgement was taken, or none can come; nothing more is read.
    let done = false
    const take = (from: Sender) => {
      if (lease === undefined) return
      const end = text.indexOf("\n")
      if (end < 0) return
      done = true
      socket.end()
      let ack: unknown
      try {
        ack = JSON.parse(text.slice(0, end))
      } catch {
        return
      }
      if (object(ack) && ack.ack === lease) handlers.ack({ ...from, leaseId: lease })
      lease = undefined
    }
    const from = sender(value)
    socket.on("data", (chunk: string) => {
      if (done) return
      text += chunk
      // An acknowledgement is one short line.
      if (text.length > maxBytes) return socket.destroy()
      if (from) take(from)
    })
    const hook = from && relayHook(value, undefined, handlers.gating)
    let answer = unheard
    // A hook that heard its ask late or not at all says so once, in the runner's log: the
    // lease of an answer nobody printed is never acknowledged, and only this line tells.
    let said = false
    const lost = (given: { readonly [key: string]: number | boolean }) => {
      if (said || !from || !hook) return
      said = true
      log.warn("reports.hook-late", "Novadeck's answer to a hook wasn't printed", {
        data: {
          terminalId: from.terminalId,
          agent: hook.report.agent,
          event: hook.report.event,
          ...given,
        },
      })
    }
    let asked = false
    if (from && hook) {
      const report = { ...from, ...hook.report }
      if (hook.deadline === undefined) {
        handlers.report(report)
      } else {
        asked = true
        const ms = Math.min(answerMs, hook.deadline - Date.now())
        const cutoff = Date.now() + Math.max(0, ms)
        // Set once the wait is over: an answer after it is the late one the line is for.
        let over = false
        const raced = handlers.ask(report, hook.deadline, hook.gate).then((late) => {
          if (over) lost({ lateMs: Date.now() - cutoff, leased: late.leaseId !== null })
          return late
        })
        answer = await within(raced, ms, unheard)
        over = true
      }
    }
    if (!socket.writable) {
      if (asked) lost({ gone: true, leased: answer.leaseId !== null })
      return
    }
    socket.write(`${JSON.stringify(answer)}\n`)
    if (!from || answer.leaseId === null) {
      done = true
      socket.end()
      return
    }
    // The relay acknowledges the lease once it has printed what it delivers.
    lease = answer.leaseId
    socket.setTimeout(readMs, () => socket.destroy())
    take(from)
  }
  /**
   * Answers a relay's fetch (`novadeck-relay fetch <name>`, which a launcher of Nova
   * runs where its program isn't in place) with a line for each step of its progress,
   * `{ progress }`, then `{ ready: true }` or `{ error }`, and ends. A download takes as long as it
   * takes; the fetch itself gives up on one that stalls.
   */
  const serveFetch = async (socket: Socket, value: Fields): Promise<void> => {
    const say = (line: object) => {
      if (socket.writable) socket.write(`${JSON.stringify(line)}\n`)
    }
    const { name } = value
    const from = sender(value)
    try {
      if (!from || typeof name !== "string" || !handlers.fetch)
        throw new Error("Novadeck has nothing to fetch by that name.")
      const env = await handlers.fetch(name, (progress) => say({ progress }), from.terminalId)
      say({ ready: true, ...(env && Object.keys(env).length > 0 && { env }) })
    } catch (error) {
      say({ error: error instanceof Error ? error.message : String(error) })
    }
    socket.end()
  }
  // Every connection, so closing ends the sessions that stay open.
  const sockets = new Set<Socket>()
  // Half open: a relay that ends its side after its hook still reads the answer, where the
  // platform keeps a half-closed connection. Windows' named pipes don't, so a relay keeps
  // its side open until the answer everywhere.
  const server: Server = createServer({ allowHalfOpen: true }, (socket: Socket) => {
    let text = ""
    let taken = false
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
    socket.setEncoding("utf8")
    socket.setTimeout(readMs, () => socket.destroy())
    socket.on("error", () => socket.destroy())
    // Ended without a whole line: nothing to take or answer.
    socket.on("end", () => {
      if (!taken) socket.end()
    })
    const first = (chunk: string) => {
      if (taken) return
      text += chunk
      // A relay's hook carries its agent's payload whole, which the runner prunes; the
      // relay names itself first.
      if (text.length > (text.startsWith(relayStart) ? maxRelayHook : maxBytes)) {
        return socket.destroy()
      }
      const end = text.indexOf("\n")
      if (end < 0) return
      taken = true
      let value: unknown
      try {
        value = JSON.parse(text.slice(0, end))
      } catch {
        value = undefined
      }
      const version =
        object(value) && typeof value.relay === "number" && relayVersions.has(value.relay)
          ? value.relay
          : undefined
      if (object(value) && version !== undefined && value.kind === "hook") {
        // The ask's own deadline bounds the wait.
        socket.setTimeout(0)
        socket.off("data", first)
        serveHook(socket, value, text.slice(end + 1)).catch(() => socket.destroy())
        return
      }
      if (object(value) && version !== undefined && value.kind === "fetch") {
        // A download's own wait, which holds no runner open.
        socket.setTimeout(0)
        socket.unref()
        socket.off("data", first)
        serveFetch(socket, value).catch(() => socket.destroy())
        return
      }
      if (object(value) && version !== undefined && value.kind === "mcp") {
        // An agent's MCP session lasts as long as the agent, and holds no runner open.
        socket.setTimeout(0)
        socket.unref()
        socket.off("data", first)
        const from = sender(value)
        // Its own id, so a close tells which of a terminal's sessions ended.
        const session = randomUUID()
        const rest = text.slice(end + 1)
        const serve = () =>
          serveSession(
            socket,
            rest,
            from && relayCall(from),
            version,
            from && ((listed) => handlers.tools(from, session, listed)),
          )
        if (!from?.background?.outside) return serve()
        // It may have nothing to do with Novadeck: its relay answers the agent itself until it is
        // taken, and sends nothing before.
        const gone = new AbortController()
        const leave = () => gone.abort()
        socket.once("end", leave).once("close", leave).resume()
        const served = handlers.serves?.(from, gone.signal) ?? Promise.resolve(false)
        served.then(
          (ok) => {
            socket.off("end", leave).off("close", leave)
            if (ok) serve()
            else socket.destroy()
          },
          () => socket.destroy(),
        )
        return
      }
      // Not a relay's this runner speaks with: nothing to take or answer.
      refuse(value)
      socket.end()
    }
    socket.on("data", first)
  })
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(endpoint, () => {
        server.off("error", reject)
        resolve()
      })
    })
  } catch (error) {
    if (directory) await rm(directory, { recursive: true, force: true })
    throw error
  }
  server.unref()
  return {
    endpoint,
    close: async () => {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()))
      for (const socket of sockets) socket.destroy()
      await closed
      if (directory) await rm(directory, { recursive: true, force: true })
    },
  }
}

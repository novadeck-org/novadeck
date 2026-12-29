import { connect } from "node:net"

import { type Report } from "@novadeck/harness-core/report"
import { vi } from "vitest"

import { logs, useLogger } from "../log.js"
import { describe, expect, it } from "../test.js"
import { askMs } from "./hook.js"
import {
  listenForReports,
  unanswered,
  unansweredCalls,
  unheard,
  type Ack,
  type Call,
  type ReportHandlers,
} from "./reports.js"

/** Handlers that ignore what a test does not look at. */
const handlers = (given: Partial<ReportHandlers>): ReportHandlers => ({
  report: () => {},
  ask: () => Promise.resolve(unheard),
  ack: () => {},
  call: () => Promise.resolve(unanswered),
  tools: () => {},
  ...given,
})

/**
 * Sends `line` and resolves to what came back: ending its side at once, or, with `end`
 * false, once the endpoint ends its own.
 */
const send = (endpoint: string, line: string, { end = true } = {}) =>
  new Promise<string>((resolve) => {
    const socket = connect(endpoint)
    let received = ""
    socket.setEncoding("utf8")
    socket.on("data", (chunk: string) => (received += chunk))
    socket.on("error", () => resolve(received))
    socket.on("close", () => resolve(received))
    if (end) socket.end(`${line}\n`)
    else socket.write(`${line}\n`, () => socket.once("end", () => socket.end()))
  })

const token = "0123456789abcdef".repeat(3)
const call = { type: "show", terminalId: "t", token, request: { file: { path: "a.md" } } }

// A relay's connection: its first line, then the lines it carries; resolves to every
// line that came back by the time the endpoint closed it, or `waitMs` passed.
const relay = (
  endpoint: string,
  lines: readonly string[],
  { waitMs = 5_000 }: { readonly waitMs?: number } = {},
) =>
  new Promise<unknown[]>((resolve) => {
    const socket = connect(endpoint)
    let received = ""
    const done = () => {
      clearTimeout(timer)
      socket.destroy()
      resolve(
        received
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as unknown),
      )
    }
    const timer = setTimeout(done, waitMs)
    socket.setEncoding("utf8")
    socket.on("data", (chunk: string) => (received += chunk))
    socket.on("error", done)
    socket.on("close", done)
    socket.write(lines.map((line) => `${line}\n`).join(""))
  })
// An agent's MCP session through a relay: what the runner answered after taking it,
// which it says first, in the relay's own version.
const session = async (
  endpoint: string,
  lines: readonly string[],
  options?: { readonly waitMs?: number },
) => {
  const [taken, ...answers] = await relay(endpoint, lines, options)
  expect(taken).toEqual({ relay: 2, ok: true })
  return answers
}
const hello = (given: object = {}) =>
  JSON.stringify({ relay: 2, kind: "mcp", terminalId: "t", token, ...given })
const end = JSON.stringify({ relay: "eof" })
const rpc = (message: object) => JSON.stringify({ jsonrpc: "2.0", ...message })

// What a tool call told the agent, as the answer to request `id`.
const told = (id: number, text: string, isError: boolean) => ({
  jsonrpc: "2.0",
  id,
  result: { content: [{ type: "text", text }], isError },
})

// A call to the tool `name`, as request `id`.
const tool = (id: number, name: string, args: object) =>
  rpc({ id, method: "tools/call", params: { name, arguments: args } })

// The answer to request `id`, over 1 MiB.
const refused = (id: number) => ({
  jsonrpc: "2.0",
  id,
  error: { code: -32600, message: expect.stringContaining("over 1 MiB") },
})

describe("relay sessions", () => {
  it("offers a session started outside Novadeck its tools only where the runner knows it", async ({
    resources,
  }) => {
    const known = "/home/me/.claude/jobs/1f9a65d2"
    let left = false
    const reports = await listenForReports(
      handlers({
        serves: async ({ background }, gone) => {
          if (background?.job === known) return true
          await new Promise((resolve) => gone.addEventListener("abort", resolve))
          left = true
          return false
        },
      }),
    )
    resources.defer(() => reports.close())
    const { endpoint } = reports
    const from = (job: string) => hello({ terminalId: "", background: { job, outside: true } })
    const ping = rpc({ id: 1, method: "ping" })
    // One that isn't is told nothing, for as long as its agent runs.
    const other = connect(endpoint).setEncoding("utf8")
    let heard = ""
    other.on("data", (chunk: string) => (heard += chunk))
    other.write(`${from("/other/jobs/0")}\n`)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect([heard, left]).toEqual(["", false])
    other.end()
    await expect.poll(() => left).toBe(true)
    await expect(relay(endpoint, [from(known), ping, end])).resolves.toEqual([
      { relay: 2, ok: true },
      { jsonrpc: "2.0", id: 1, result: {} },
    ])
  })

  it("answers an agent's session over one connection, with the terminal's token", async ({
    resources,
  }) => {
    const calls: Call[] = []
    const reports = await listenForReports(
      handlers({
        call: async (asked) => {
          calls.push(asked)
          return { ok: true, id: "abc", kind: "file", name: "a.md" }
        },
      }),
    )
    resources.defer(() => reports.close())
    const answers = await session(reports.endpoint, [
      hello(),
      rpc({ id: 1, method: "tools/list" }),
      rpc({
        id: 2,
        method: "tools/call",
        params: { name: "show", arguments: { file: { path: "a.md" } } },
      }),
      end,
    ])
    expect(answers).toHaveLength(2)
    expect(answers).toContainEqual(
      expect.objectContaining({ id: 2, result: expect.objectContaining({ isError: false }) }),
    )
    // Listing the tools asks whether worktrees are on, how agents work together (which the
    // messaging tools' texts follow), and for the models open_agent offers.
    expect(calls).toEqual([
      expect.objectContaining({ type: "worktrees" }),
      expect.objectContaining({ type: "mode" }),
      expect.objectContaining({ type: "models" }),
      call,
    ])
  })

  // Windows' named pipes close whole once the caller ends its side.
  const halfOpen = process.platform !== "win32"

  it("answers a session whether or not the relay ended its side", async ({ resources }) => {
    const calls: Call[] = []
    const reports = await listenForReports(
      handlers({
        call: async (asked) => (calls.push(asked), { ok: true, name: "a.md", opened: true }),
      }),
    )
    resources.defer(() => reports.close())
    // Taken first, then answered.
    const answer = [
      JSON.stringify({ relay: 2, ok: true }),
      JSON.stringify(told(1, "Showing a.md to the user in Novadeck.", false)),
      "",
    ].join("\n")
    const lines = [hello(), tool(1, "show", { file: { path: "a.md" } })].join("\n")
    if (halfOpen) await expect(send(reports.endpoint, lines)).resolves.toBe(answer)
    await expect(send(reports.endpoint, `${lines}\n${end}`, { end: false })).resolves.toBe(answer)
    expect(calls).toEqual(halfOpen ? [call, call] : [call])
  })

  it("gives a look longer than other calls to be answered, as the client pictures the page", async ({
    resources,
  }) => {
    const slow = (type: string) => async (asked: Call) => {
      await new Promise((resolve) => setTimeout(resolve, 150))
      return asked.type === type
        ? { ok: true, text: "Looked.", picture: { data: "AA==", mimeType: "image/jpeg" } }
        : { ok: true, text: "Listed." }
    }
    const reports = await listenForReports(handlers({ call: slow("look") }), {
      answerMs: 50,
      lookMs: 2_000,
    })
    resources.defer(() => reports.close())
    const answers = await session(reports.endpoint, [
      hello(),
      tool(1, "look", {}),
      tool(2, "showing", {}),
      end,
    ])
    expect(answers).toContainEqual(
      expect.objectContaining({
        id: 1,
        result: expect.objectContaining({
          isError: false,
          content: [
            { type: "text", text: "Looked." },
            { type: "image", data: "AA==", mimeType: "image/jpeg" },
          ],
        }),
      }),
    )
    // Any other call still gives up at `answerMs`.
    expect(answers).toContainEqual(
      expect.objectContaining({
        id: 2,
        result: expect.objectContaining({ isError: true }),
      }),
    )
  })

  it("gives an open longer than other calls too, as the window makes its terminal", async ({
    resources,
  }) => {
    const slow = async (asked: Call) => {
      await new Promise((resolve) => setTimeout(resolve, 150))
      return asked.type === "open"
        ? { ok: false, reason: "Answered late." }
        : { ok: true, text: "Listed." }
    }
    const reports = await listenForReports(handlers({ call: slow }), {
      answerMs: 50,
      openMs: 2_000,
    })
    resources.defer(() => reports.close())
    const answers = await session(reports.endpoint, [
      hello(),
      tool(1, "open_agent", { agent: "claude" }),
      tool(2, "showing", {}),
      end,
    ])
    // The runner's own answer, not the one for a call it didn't answer in time.
    expect(JSON.stringify(answers)).toContain("Answered late.")
    expect(answers).toContainEqual(
      expect.objectContaining({ id: 2, result: expect.objectContaining({ isError: true }) }),
    )
  })

  it("gives a worktree call longer than other calls too, as it waits its turn in the runner's queue", async ({
    resources,
  }) => {
    const slow = async (asked: Call) => {
      await new Promise((resolve) => setTimeout(resolve, 150))
      return asked.type === "openWorktree"
        ? { ok: false, reason: "Answered late." }
        : { ok: true, text: "Listed." }
    }
    const reports = await listenForReports(handlers({ call: slow }), {
      answerMs: 50,
      worktreeMs: 2_000,
    })
    resources.defer(() => reports.close())
    const answers = await session(reports.endpoint, [
      hello(),
      tool(1, "open_worktree", { branch: "world", title: "World" }),
      tool(2, "showing", {}),
      end,
    ])
    expect(JSON.stringify(answers)).toContain("Answered late.")
    expect(answers).toContainEqual(
      expect.objectContaining({ id: 2, result: expect.objectContaining({ isError: true }) }),
    )
  })

  it("tells an open_worktree it waited out that the worktree may yet open, and one that failed that it failed", async ({
    resources,
  }) => {
    const reports = await listenForReports(
      handlers({
        call: (asked) =>
          asked.request.branch === "broken"
            ? Promise.reject(new Error("broken"))
            : new Promise(() => {}),
      }),
      { answerMs: 50, worktreeMs: 50 },
    )
    resources.defer(() => reports.close())
    const answers = await session(reports.endpoint, [
      hello(),
      tool(1, "open_worktree", { branch: "slow", title: "Slow" }),
      tool(2, "open_worktree", { branch: "broken", title: "Broken" }),
      end,
    ])
    const text = (id: number) =>
      JSON.stringify(answers.find((answer) => (answer as { id?: number }).id === id))
    expect(text(1)).toContain("Novadeck is still opening the worktree")
    expect(text(1)).not.toContain("couldn't open")
    expect(text(2)).toContain("Novadeck couldn't open the worktree.")
  })

  it("tells a close_worktree it waited out that it may yet close, and one that broke what went wrong", async ({
    resources,
  }) => {
    const reports = await listenForReports(
      handlers({
        call: (asked) =>
          asked.request.path === "/broken"
            ? Promise.reject(new Error("git worktree list:\n  timed out"))
            : new Promise(() => {}),
      }),
      { answerMs: 50, worktreeMs: 50 },
    )
    resources.defer(() => reports.close())
    const answers = await session(reports.endpoint, [
      hello(),
      tool(1, "close_worktree", { path: "/slow" }),
      tool(2, "close_worktree", { path: "/broken" }),
      end,
    ])
    const text = (id: number) =>
      JSON.stringify(answers.find((answer) => (answer as { id?: number }).id === id))
    expect(text(1)).toContain("Novadeck is still closing the worktree")
    expect(text(1)).not.toContain("couldn't close")
    expect(text(2)).toContain("Novadeck couldn't close the worktree: git worktree list: timed out.")
  })

  // What a failure of Novadeck's own adds to its tool's words.
  const nudge =
    "\nIf this looks like a bug in Novadeck, you can draft feedback with the feedback tool."

  it("tells each call the runner fails or doesn't answer in time in its tool's own words", async ({
    resources,
  }) => {
    const calls: Call[] = []
    const reports = await listenForReports(
      handlers({
        call: (asked) => {
          calls.push(asked)
          if (asked.type === "show") return Promise.reject(new Error("broken"))
          return asked.type === "open" && asked.request.command === "claude"
            ? Promise.resolve({ ok: true, terminalId: "u", cwd: "/work" })
            : new Promise(() => {})
        },
      }),
      { answerMs: 50, openMs: 50 },
    )
    resources.defer(() => reports.close())
    const answers = await session(reports.endpoint, [
      hello(),
      tool(1, "open_terminal", { command: "claude" }),
      tool(2, "open_terminal", { command: "slow" }),
      tool(3, "close_terminal", { to: "fox" }),
      tool(4, "show", { file: { path: "a.md" } }),
      end,
    ])
    expect(answers).toHaveLength(4)
    expect(answers).toEqual(
      expect.arrayContaining([
        told(1, "Opened a new terminal in /work.", false),
        told(2, unansweredCalls.open.reason + nudge, true),
        told(3, "Novadeck couldn't close the terminal." + nudge, true),
        told(4, unansweredCalls.show.reason + nudge, true),
      ]),
    )
    const from = { terminalId: "t", token }
    expect(calls).toEqual(
      expect.arrayContaining([
        { type: "open", ...from, request: { command: "claude" } },
        { type: "open", ...from, request: { command: "slow" } },
        { type: "close", ...from, request: { to: "fox" } },
        call,
      ]),
    )
  })

  it("refuses a call it cannot read, without asking", async ({ resources }) => {
    const calls: Call[] = []
    const reports = await listenForReports(
      handlers({ call: async (asked) => (calls.push(asked), { ok: true }) }),
    )
    resources.defer(() => reports.close())
    // A tool it doesn't have, and a terminal no runner names.
    await expect(
      session(reports.endpoint, [hello(), tool(1, "unknown", {}), end]),
    ).resolves.toEqual([
      { jsonrpc: "2.0", id: 1, error: { code: -32602, message: "Unknown tool: unknown" } },
    ])
    await expect(
      session(reports.endpoint, [
        hello({ terminalId: "t".repeat(65) }),
        tool(1, "show", { file: { path: "a.md" } }),
        end,
      ]),
    ).resolves.toEqual([
      { jsonrpc: "2.0", id: 1, error: { code: -32602, message: "Unknown tool: show" } },
    ])
    expect(calls).toEqual([])
  })

  it("tells the runner once a terminal's session listed the tools to its agent, and once it closed after that", async ({
    resources,
  }) => {
    const heard: [{ terminalId: string; token: string }, string, boolean][] = []
    const reports = await listenForReports(
      handlers({ tools: (from, id, listed) => heard.push([from, id, listed]) }),
    )
    resources.defer(() => reports.close())
    // A session that never lists the tools has nothing to tell, open or closed.
    await session(reports.endpoint, [hello(), rpc({ id: 1, method: "ping" }), end])
    // One outside any terminal lists none.
    await session(reports.endpoint, [
      hello({ token: "not a token" }),
      rpc({ id: 1, method: "tools/list" }),
      end,
    ])
    expect(heard).toEqual([])
    const answers = await session(reports.endpoint, [
      hello(),
      rpc({ id: 1, method: "tools/list" }),
      rpc({ id: 2, method: "tools/list" }),
      end,
    ])
    expect(answers).toHaveLength(2)
    await vi.waitFor(() =>
      expect(heard).toEqual([
        [{ terminalId: "t", token }, expect.any(String), true],
        [{ terminalId: "t", token }, expect.any(String), false],
      ]),
    )
    // Both name the same session, and another connection is another session.
    expect(heard[0]![1]).toBe(heard[1]![1])
    await session(reports.endpoint, [hello(), rpc({ id: 1, method: "tools/list" }), end])
    await vi.waitFor(() => expect(heard).toHaveLength(4))
    expect(heard[2]![1]).not.toBe(heard[0]![1])
  })

  it("offers no tools to a relay that names no terminal's token", async ({ resources }) => {
    const calls: Call[] = []
    const reports = await listenForReports(
      handlers({ call: async (asked) => (calls.push(asked), { ok: true }) }),
    )
    resources.defer(() => reports.close())
    const answers = await session(reports.endpoint, [
      hello({ token: "not a token" }),
      rpc({ id: 1, method: "tools/list" }),
      rpc({
        id: 2,
        method: "tools/call",
        params: { name: "show", arguments: { file: { path: "a.md" } } },
      }),
      end,
    ])
    expect(answers).toEqual([
      { jsonrpc: "2.0", id: 1, result: { tools: [] } },
      { jsonrpc: "2.0", id: 2, error: { code: -32602, message: "Unknown tool: show" } },
    ])
    expect(calls).toEqual([])
  })

  it("answers the calls under way after the relay's end, then closes", async ({ resources }) => {
    const reports = await listenForReports(
      handlers({
        call: async () => {
          await new Promise((resolve) => setTimeout(resolve, 200))
          return { ok: true, id: "abc", kind: "file", name: "a.md" }
        },
      }),
    )
    resources.defer(() => reports.close())
    const began = Date.now()
    const answers = await session(reports.endpoint, [
      hello(),
      rpc({
        id: 2,
        method: "tools/call",
        params: { name: "show", arguments: { file: { path: "a.md" } } },
      }),
      end,
    ])
    expect(answers).toEqual([expect.objectContaining({ id: 2 })])
    // Closed by the endpoint, not by the test's wait.
    expect(Date.now() - began).toBeLessThan(5_000)
  })

  it("answers a line too long to take as an error, and goes on", async ({ resources }) => {
    const calls: Call[] = []
    const reports = await listenForReports(
      handlers({ call: async (asked) => (calls.push(asked), { ok: true }) }),
    )
    resources.defer(() => reports.close())
    const huge = rpc({
      id: 9,
      method: "tools/call",
      params: { name: "send", arguments: { to: "fox", text: "x".repeat(1_100_000) } },
    })
    // As the MCP SDK writes a request: its id last, after params that may hold an "id".
    const last = JSON.stringify({
      method: "tools/call",
      params: { name: "send", arguments: { id: 3, to: "fox", text: "x".repeat(1_100_000) } },
      jsonrpc: "2.0",
      id: 11,
    })
    const answers = await session(reports.endpoint, [
      hello(),
      huge,
      rpc({ id: 10, method: "ping" }),
      last,
      rpc({ id: 12, method: "ping" }),
      end,
    ])
    expect(answers).toEqual([
      refused(9),
      { jsonrpc: "2.0", id: 10, result: {} },
      refused(11),
      { jsonrpc: "2.0", id: 12, result: {} },
    ])
    expect(calls).toEqual([])
  })

  it("turns away a relay of a version it doesn't speak, saying so once", async ({ resources }) => {
    const reports = await listenForReports(handlers({}))
    resources.defer(() => reports.close())
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    const newer = hello({ relay: 99 })
    await expect(relay(reports.endpoint, [newer, rpc({ id: 1, method: "ping" })])).resolves.toEqual(
      [],
    )
    await relay(reports.endpoint, [newer])
    expect(logged.mock.calls.filter(([said]) => String(said).includes("version 99"))).toHaveLength(
      1,
    )
  })

  it("ends the sessions still open when it closes", async () => {
    const reports = await listenForReports(handlers({}))
    const open = session(reports.endpoint, [hello(), rpc({ id: 1, method: "ping" })], {
      waitMs: 10_000,
    })
    await new Promise((resolve) => setTimeout(resolve, 100))
    const began = Date.now()
    await reports.close()
    await expect(open).resolves.toEqual([{ jsonrpc: "2.0", id: 1, result: {} }])
    expect(Date.now() - began).toBeLessThan(5_000)
  })
})

describe("relay hooks", () => {
  const lease = "abcdefghijklmnopqrstuvwx"
  const hook = (given: object = {}) =>
    JSON.stringify({
      relay: 2,
      kind: "hook",
      terminalId: "t",
      token,
      agent: "claude",
      event: "Stop",
      seq: Date.now(),
      ancestors: [
        { pid: 7, name: "sh" },
        { pid: 42, name: "claude" },
      ],
      env: { cursor: false },
      payload: JSON.stringify({ hook_event_name: "Stop", session_id: "a" }),
      ...given,
    })

  it("answers an ask, and takes the acknowledgement of the lease it gave, not another", async ({
    resources,
  }) => {
    const acks: Ack[] = []
    const asked: Report[] = []
    const reports = await listenForReports(
      handlers({
        ask: async (taken) => {
          asked.push(taken)
          return { leaseId: lease, stdout: "printed" }
        },
        ack: (ack) => acks.push(ack),
      }),
    )
    resources.defer(() => reports.close())
    const answers = await relay(reports.endpoint, [hook(), JSON.stringify({ ack: lease })])
    expect(answers).toEqual([{ leaseId: lease, stdout: "printed" }])
    await expect.poll(() => acks).toEqual([{ terminalId: "t", token, leaseId: lease }])
    expect(asked).toMatchObject([{ event: "Stop", instance: "42", payload: { session_id: "a" } }])
    await relay(reports.endpoint, [hook(), JSON.stringify({ ack: "zyxwvutsrqponmlkjihgfedc" })])
    expect(acks).toHaveLength(1)
  })

  it("says which background session a hook, its acknowledgement and a call come from", async ({
    resources,
  }) => {
    const acks: Ack[] = []
    const asked: Report[] = []
    const reports = await listenForReports(
      handlers({
        ask: async (taken) => {
          asked.push(taken)
          return { leaseId: lease, stdout: "printed" }
        },
        ack: (ack) => acks.push(ack),
      }),
    )
    resources.defer(() => reports.close())
    const background = { job: "/home/me/.claude/jobs/ea447efb" }
    await relay(reports.endpoint, [hook({ background }), JSON.stringify({ ack: lease })])
    await expect.poll(() => acks).toEqual([{ terminalId: "t", token, background, leaseId: lease }])
    expect(asked).toMatchObject([{ background }])
    // One that names none, as every ordinary session's, or nothing a folder may be, has none.
    for (const given of [{}, { background: null }, { background: { job: 7 } }, { background: "x" }])
      // eslint-disable-next-line no-await-in-loop -- In turn, so each is read where it was asked.
      await relay(reports.endpoint, [hook(given)])
    expect(asked).toHaveLength(5)
    for (const taken of asked.slice(1)) expect(taken).not.toHaveProperty("background")
  })

  it("answers a hook with no runner token, reporting nothing", async ({ resources }) => {
    const received: Report[] = []
    const reports = await listenForReports(
      handlers({
        report: (taken) => received.push(taken),
        ask: async (taken) => (received.push(taken), { leaseId: lease, stdout: "x" }),
      }),
    )
    resources.defer(() => reports.close())
    const answers = await relay(reports.endpoint, [
      hook({ token: "not a token" }),
      hook({ token: "not a token", event: "SessionStart" }),
    ])
    expect(answers).toEqual([unheard])
    await expect(relay(reports.endpoint, [hook({ payload: "not json" })])).resolves.toEqual([
      unheard,
    ])
    expect(received).toEqual([])
  })

  it("takes only well-formed hooks carrying a runner token, reporting the rest as nothing", async ({
    resources,
  }) => {
    const received: Report[] = []
    const calls: Call[] = []
    const reports = await listenForReports(
      handlers({
        report: (taken) => received.push(taken),
        call: async (asked) => (calls.push(asked), { ok: true }),
      }),
    )
    resources.defer(() => reports.close())
    const started = (given: object = {}) =>
      hook({
        event: "SessionStart",
        seq: 1,
        payload: JSON.stringify({ session_id: "a" }),
        ...given,
      })
    // A token as long as a runner's, in characters but not in bytes, and others.
    const bad = ["ż".repeat(48), "short", token.toUpperCase(), 42]
    const answers = await Promise.all(
      bad.map((wrong) => relay(reports.endpoint, [started({ token: wrong })])),
    )
    // A payload that is not an object, or not the agent's JSON text, and an unknown agent.
    answers.push(await relay(reports.endpoint, [started({ payload: JSON.stringify("x") })]))
    answers.push(await relay(reports.endpoint, [started({ payload: { session_id: "a" } })]))
    answers.push(await relay(reports.endpoint, [started({ agent: "gemini" })]))
    answers.push(await relay(reports.endpoint, [started()]))
    expect(received).toEqual([
      {
        terminalId: "t",
        token,
        agent: "claude",
        event: "SessionStart",
        seq: 1,
        instance: "42",
        env: { cursor: false },
        payload: { session_id: "a" },
      },
    ])
    expect(answers).toEqual(answers.map(() => [unheard]))
    expect(calls).toEqual([])
  })

  it("answers an ask with one line, or as unheard once the hook's deadline passes", async ({
    resources,
  }) => {
    const asked: { report: Report; deadline: number }[] = []
    const answer = { leaseId: lease, stdout: '{"decision":"block"}\n' }
    const reports = await listenForReports(
      handlers({
        ask: (received, deadline) => {
          asked.push({ report: received, deadline })
          return asked.length === 1 ? Promise.resolve(answer) : new Promise(() => {})
        },
      }),
      // A call's own wait, longer than the relay below listens for.
      { answerMs: 8_000 },
    )
    resources.defer(() => reports.close())
    const seq = Date.now()
    await expect(
      relay(reports.endpoint, [hook({ seq }), JSON.stringify({ ack: lease })]),
    ).resolves.toEqual([answer])
    // A runner too slow for the hook answers it as unheard, by the hook's own deadline,
    // which an ask's start leaves only moments before. The relay listens for 4 s, less than
    // the 8 s a call is given (`answerMs`): only the deadline can answer it in that time.
    const late = Date.now() - 3_400
    await expect(
      relay(reports.endpoint, [hook({ seq: late })], { waitMs: 4_000 }),
    ).resolves.toEqual([unheard])
    // An ask it can't read is unheard at once, without asking.
    await expect(relay(reports.endpoint, [hook({ seq: "soon" })])).resolves.toEqual([unheard])
    const report = {
      terminalId: "t",
      token,
      agent: "claude",
      event: "Stop",
      instance: "42",
      env: { cursor: false },
      payload: { hook_event_name: "Stop", session_id: "a" },
    }
    expect(asked).toEqual([
      { report: { ...report, seq }, deadline: expect.any(Number) },
      { report: { ...report, seq: expect.any(Number) }, deadline: expect.any(Number) },
    ])
    // Its deadline is the hook's own, after it started: the relay gives up `askMs` after the
    // hook began, and the runner leaves it half a second to print the answer.
    expect(asked[0]!.deadline).toBe(seq + askMs - 500)
    expect(asked[1]!.deadline).toBe(late + askMs - 500)
  })

  it("logs an answer that came after the wait, and never acknowledges it", async ({
    resources,
  }) => {
    const lines: { evt: string; data?: unknown }[] = []
    const before = logs.current()
    const note = (evt: string, _msg?: string, detail?: { data?: unknown }) => {
      lines.push({ evt, data: detail?.data })
    }
    useLogger({
      for: () => ({ debug: note, info: note, warn: note, error: note, fatal: note }),
      flush: () => {},
      close: () => {},
    })
    resources.defer(() => useLogger(before))
    const acked: Ack[] = []
    const answer = { leaseId: lease, stdout: "a notice\n" }
    const reports = await listenForReports(
      handlers({
        ask: () => new Promise((resolve) => setTimeout(() => resolve(answer), 300)),
        ack: (ack) => acked.push(ack),
      }),
      { answerMs: 100 },
    )
    resources.defer(() => reports.close())
    // The relay's acknowledgement of a lease it never heard is ignored.
    await expect(
      relay(reports.endpoint, [hook({ seq: Date.now() }), JSON.stringify({ ack: lease })]),
    ).resolves.toEqual([unheard])
    await vi.waitFor(() => expect(lines.map(({ evt }) => evt)).toEqual(["reports.hook-late"]))
    expect(lines[0]!.data).toEqual({
      terminalId: "t",
      agent: "claude",
      event: "Stop",
      lateMs: expect.any(Number),
      leased: true,
    })
    expect(acked).toEqual([])
  })

  it("keeps the connection for the acknowledgement of a lease that holds only a notice", async ({
    resources,
  }) => {
    const acked: Ack[] = []
    // A lease with no messages in it: its notice alone is what the hook prints.
    const notice = { leaseId: lease, stdout: '{"additionalContext":"a notice"}\n' }
    const reports = await listenForReports(
      handlers({ ask: () => Promise.resolve(notice), ack: (ack) => acked.push(ack) }),
    )
    resources.defer(() => reports.close())
    await expect(
      relay(reports.endpoint, [hook({ seq: Date.now() }), JSON.stringify({ ack: lease })]),
    ).resolves.toEqual([notice])
    expect(acked).toEqual([{ terminalId: "t", token, leaseId: lease }])
  })
})

describe("relay fetches", () => {
  const fetchLine = (given: Record<string, unknown> = {}) =>
    JSON.stringify({ relay: 2, kind: "fetch", terminalId: "t", token, name: "nova", ...given })

  it("tells a fetch's progress, then that it is ready", async ({ resources }) => {
    const asked: string[] = []
    const reports = await listenForReports(
      handlers({
        fetch: async (name, progress) => {
          asked.push(name)
          progress("Downloading pi 1.6.0: 1.0 of 2.0 MB (50%)")
          await new Promise((resolve) => setTimeout(resolve, 20))
          progress("Unpacking pi 1.6.0")
        },
      }),
    )
    resources.defer(() => reports.close())

    expect(await relay(reports.endpoint, [fetchLine()])).toEqual([
      { progress: "Downloading pi 1.6.0: 1.0 of 2.0 MB (50%)" },
      { progress: "Unpacking pi 1.6.0" },
      { ready: true },
    ])
    expect(asked).toEqual(["nova"])
  })

  it("gives the agent's variables with its ready, where the fetch gives any", async ({
    resources,
  }) => {
    const env = { NOVADECK_NOVA_BASE_URL: "https://novadeck.dev/nova/v1", NOVADECK_NOVA_KEY: "T1" }
    const reports = await listenForReports(handlers({ fetch: () => Promise.resolve(env) }))
    resources.defer(() => reports.close())

    expect(await relay(reports.endpoint, [fetchLine()])).toEqual([{ ready: true, env }])
  })

  it("waits past the read limit for a fetch that takes long", async ({ resources }) => {
    const reports = await listenForReports(
      handlers({ fetch: () => new Promise((resolve) => setTimeout(resolve, 150)) }),
      { readMs: 50 },
    )
    resources.defer(() => reports.close())

    expect(await relay(reports.endpoint, [fetchLine()])).toEqual([{ ready: true }])
  })

  it("says why a fetch failed", async ({ resources }) => {
    const reports = await listenForReports(
      handlers({ fetch: () => Promise.reject(new Error("Could not reach github.com.")) }),
    )
    resources.defer(() => reports.close())

    expect(await relay(reports.endpoint, [fetchLine()])).toEqual([
      { error: "Could not reach github.com." },
    ])
  })

  it("fetches nothing for a line without a terminal, a name or anyone to fetch it", async ({
    resources,
  }) => {
    const fetched: string[] = []
    const reports = await listenForReports(
      handlers({ fetch: (name) => Promise.resolve(void fetched.push(name)) }),
    )
    resources.defer(() => reports.close())
    const none = { error: "Novadeck has nothing to fetch by that name." }

    expect(await relay(reports.endpoint, [fetchLine({ token: "nope" })])).toEqual([none])
    expect(await relay(reports.endpoint, [fetchLine({ name: 1 })])).toEqual([none])
    expect(fetched).toEqual([])
    const without = await listenForReports(handlers({}))
    resources.defer(() => without.close())
    expect(await relay(without.endpoint, [fetchLine()])).toEqual([none])
  })
})

describe("what isn't a relay's", () => {
  it("ends a first line that isn't a relay's without an answer, taking nothing", async ({
    resources,
  }) => {
    const taken: unknown[] = []
    const reports = await listenForReports({
      report: (report) => taken.push(report),
      ask: async (report) => (taken.push(report), { leaseId: null, stdout: "x" }),
      ack: (ack) => taken.push(ack),
      call: async (asked) => (taken.push(asked), { ok: true }),
      tools: (from) => taken.push(from),
    })
    resources.defer(() => reports.close())
    const report = {
      terminalId: "t",
      token,
      agent: "claude",
      event: "SessionStart",
      seq: 1,
      instance: "42",
      env: { cursor: false },
      payload: { session_id: "a" },
    }
    const lines = [
      "not json",
      // One-line reports, asks, acknowledgements and calls, as hooks once sent them.
      JSON.stringify(report),
      JSON.stringify({ ...report, deadline: Date.now() + 2_000 }),
      JSON.stringify({ ack: "abcdefghijklmnopqrstuvwx", terminalId: "t", token }),
      JSON.stringify(call),
      // Another version of the relay's, and a kind it doesn't carry.
      JSON.stringify({ relay: 1, kind: "hook", terminalId: "t", token }),
      hello({ kind: "other" }),
      // Too long to be a relay's first line, but for a hook's, and too long for a hook.
      JSON.stringify({ ...call, request: { file: { path: "a".repeat(70_000) } } }),
      hello({ kind: "hook", payload: "x".repeat(2_200_000) }),
    ]
    const answers = await Promise.all(lines.map((line) => send(reports.endpoint, line)))
    expect(answers).toEqual(lines.map(() => ""))
    expect(taken).toEqual([])
  })
})

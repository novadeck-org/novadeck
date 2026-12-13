import type { AgentMode, AgentName } from "@novadeck/protocol"
import { afterEach, beforeEach, onTestFinished, vi } from "vitest"

import type { Messaging } from "../messaging/messaging.js"
import type { PeerAnswer } from "../messaging/sending.js"
import { describe, expect, it } from "../test.js"
import { Approvals, sameAskMs } from "./approvals.js"
import { Calls, type CallsHost } from "./calls.js"
import { closeNotice, selfCloseMs, spentRefusal, waitingRefusal } from "./closes.js"
import type { Record } from "./record.js"

const token = "t".repeat(48)

// A terminal as far as a close reads it.
const terminal = (
  id: string,
  handle: string,
  title = "Terminal",
  openedBy: string | null = null,
): Record =>
  ({
    openedBy,
    summary: { id, handle, title, sessionId: "session" },
    terminal: { exiting: false, pty: { pid: undefined } },
    prompts: [],
    token,
    closed: false,
  }) as unknown as Record

// Calls over a runner of fakes: the terminals by handle, who runs which agent, who leads
// whom, and what the close steps and notices did.
const setup = (
  runs: { readonly [handle: string]: AgentName | null },
  leads: { readonly [handle: string]: string } = {},
  asleep: readonly string[] = [],
) => {
  const ids = Object.keys(runs)
  const records = new Map(
    ids
      .filter((handle) => !asleep.includes(handle))
      .map((handle) => [`id-${handle}`, terminal(`id-${handle}`, handle)]),
  )
  const approvals = new Approvals()
  let mode: AgentMode = "herd"
  const steps: string[] = []
  const notices: { to: string; text: string; always?: true }[] = []
  // Messages on their way, by sender and recipient terminal: "id-fox>id-moth".
  const coming = new Map<string, { id: string; sentAt: number; held: boolean }[]>()
  let stopping = false
  const find = (id: string) => [...records.values()].find((record) => record.summary.id === id)
  // The sleepers: no record, only a row, which a close forgets.
  const sleeping = new Set(asleep.map((handle) => `id-${handle}`))
  const rows = new Map(asleep.map((handle) => [`id-${handle}`, terminal(`id-${handle}`, handle)]))
  const host = {
    agentMode: () => mode,
    records: () => records,
    stopping: () => stopping,
    messaging: () =>
      ({
        leadOf: (id: string) => {
          const lead = leads[(find(id) ?? rows.get(id))?.summary.handle ?? ""]
          return lead === undefined ? undefined : { terminalId: `id-${lead}`, handle: lead }
        },
        waitingFor: () => 0,
        onTheWay: (from: string, to: string) => coming.get(`${from}>${to}`) ?? [],
        goneFrom: () => [],
        notice: (to: string, text: string, options?: { always?: boolean }) => {
          notices.push({ to, text, ...(options?.always && { always: true }) })
          return true
        },
      }) as unknown as Messaging,
    peers: () => ({
      target: async (_caller: unknown, to: string): Promise<PeerAnswer> => {
        const record = [...records.values(), ...rows.values()].find(
          (each) => each.summary.handle === to,
        )
        return record
          ? { ok: true, terminalId: record.summary.id, handle: to, agent: runs[to] ?? null }
          : { ok: false, reason: `"${to}" is no terminal's handle here.` }
      },
    }),
    approvals: () => approvals,
    sleepers: () => ({
      peer: (id: string) =>
        sleeping.has(id)
          ? { summary: rows.get(id)!.summary, openedBy: rows.get(id)!.openedBy }
          : undefined,
      resting: (id: string) => (sleeping.has(id) ? { agent: "claude" } : undefined),
    }),
    close: async (id: string) => {
      const record = records.get(id)
      if (!record) {
        sleeping.delete(id)
        steps.push(`closed the row of ${id}`)
        return
      }
      record.closed = true
      steps.push(
        `closing ${record.summary.handle}`,
        `stopped ${record.summary.handle}`,
        `ended ${record.summary.handle}`,
      )
      records.delete(id)
      steps.push(`removed ${record.summary.handle}`, `forgot ${id}`)
      calls.forgetOpener(id)
    },
    trees: () => ({ read: async () => undefined }),
    closingNow: () => false,
  } as unknown as CallsHost
  const calls = new Calls(1_000, host)
  const close = (from: string, to: string, why?: string) =>
    calls.closePeer({
      type: "close",
      terminalId: `id-${from}`,
      token,
      request: { to, ...(why !== undefined && { why }) },
    })
  return {
    calls,
    approvals,
    close,
    steps,
    notices,
    records,
    rows,
    coming,
    stop: () => (stopping = true),
    mode: (next: AgentMode) => (mode = next),
  }
}

// The client following the approvals, collecting what it is sent.
const person = (approvals: Approvals, owner = "person", signal?: AbortSignal) => {
  const items: { type: string; requestId: string; stage?: string; why?: string }[] = []
  void (async () => {
    for await (const item of approvals.follow(owner, signal))
      items.push(item as (typeof items)[number])
  })()
  return items
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

const settle = () => vi.advanceTimersByTimeAsync(0)

// Each reading of the clock comes `sameAskMs` after the one before, so a call made again is the
// person's yes rather than the same ask made twice.
const askLater = () => {
  let now = Date.now()
  const clock = vi.spyOn(Date, "now").mockImplementation(() => (now += sameAskMs))
  onTestFinished(() => void clock.mockRestore())
}

describe("an agent closing its own terminal", () => {
  it("is answered first, then closes the terminal a moment later", async () => {
    const run = setup({ moth: "claude", fox: "codex" })
    await expect(run.close("moth", "moth")).resolves.toEqual({
      ok: true,
      self: true,
      handle: "moth",
      title: "Terminal",
    })
    expect(run.steps).toEqual([])
    await vi.advanceTimersByTimeAsync(selfCloseMs - 1)
    expect(run.steps).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(run.steps).toEqual([
      "closing moth",
      "stopped moth",
      "ended moth",
      "removed moth",
      "forgot id-moth",
    ])
    expect(run.records.has("id-fox")).toBe(true)
  })

  it("closes once, though it asks again meanwhile", async () => {
    const run = setup({ moth: "claude" })
    await run.close("moth", "moth")
    await expect(run.close("moth", "moth")).resolves.toEqual({
      ok: false,
      reason: "@moth is already closing.",
    })
    await vi.advanceTimersByTimeAsync(selfCloseMs)
    expect(run.steps.filter((step) => step === "closing moth")).toHaveLength(1)
  })

  it("closes nothing once the terminal is closed or replaced by then, or the runner stops", async () => {
    const closed = setup({ moth: "claude" })
    await closed.close("moth", "moth")
    closed.records.get("id-moth")!.closed = true
    await vi.advanceTimersByTimeAsync(selfCloseMs)
    expect(closed.steps).toEqual([])

    const replaced = setup({ moth: "claude" })
    await replaced.close("moth", "moth")
    replaced.records.set("id-moth", terminal("id-moth", "moth"))
    await vi.advanceTimersByTimeAsync(selfCloseMs)
    expect(replaced.steps).toEqual([])

    const stopped = setup({ moth: "claude" })
    await stopped.close("moth", "moth")
    stopped.stop()
    await vi.advanceTimersByTimeAsync(selfCloseMs)
    expect(stopped.steps).toEqual([])
  })

  it("is charged to no close budget", async () => {
    const run = setup({ moth: "claude", fox: null })
    // Five other closes would exhaust a chain's budget; its own close still goes.
    for (let index = 0; index < 5; index += 1) {
      run.records.set(`id-x${index}`, terminal(`id-x${index}`, `x${index}`))
      // eslint-disable-next-line no-await-in-loop -- In turn.
      await run.close("moth", `x${index}`)
    }
    await expect(run.close("moth", "moth")).resolves.toMatchObject({ ok: true, self: true })
  })
})

describe("an agent closing a teammate it leads, or a terminal with no agent", () => {
  it("closes a teammate it leads at once, with no ask", async () => {
    const run = setup({ moth: "claude", fox: "codex" }, { fox: "moth" })
    const requested = person(run.approvals)
    await expect(run.close("moth", "fox")).resolves.toMatchObject({
      ok: true,
      handle: "fox",
      ran: "Codex",
    })
    expect(requested).toEqual([])
    expect(run.steps).toContain("removed fox")
  })

  it("calls a Nova teammate Nova, as its summary says", async () => {
    const run = setup({ moth: "claude", fox: "pi" }, { fox: "moth" })
    const fox = run.records.get("id-fox")!
    fox.summary = { ...fox.summary, nova: true }
    await expect(run.close("moth", "fox")).resolves.toMatchObject({ ok: true, ran: "Nova" })
  })

  it("names the teammate's messages to it still on the way, which arrive after", async () => {
    const run = setup({ moth: "claude", fox: "codex" }, { fox: "moth" })
    const at = new Date(2026, 9, 31, 1, 48).getTime()
    run.coming.set("id-fox>id-moth", [
      { id: "m-7", sentAt: at, held: false },
      { id: "m-8", sentAt: at, held: true },
    ])
    await expect(run.close("moth", "fox")).resolves.toMatchObject({
      ok: true,
      handle: "fox",
      coming: [
        { id: "m-7", sent: "01:48" },
        { id: "m-8", sent: "01:48", held: true },
      ],
    })
    // None on the way: nothing said.
    const quiet = setup({ moth: "claude", fox: "codex" }, { fox: "moth" })
    expect(await quiet.close("moth", "fox")).not.toHaveProperty("coming")
  })

  it("lets a lead close fifteen teammates a minute, from a budget that keeps other closes to five", async () => {
    const team = Object.fromEntries(
      Array.from({ length: 16 }, (_, index) => [`t${index}`, "codex" as const]),
    )
    const run = setup(
      { moth: "claude", ...team, x0: null, x1: null },
      Object.fromEntries(Object.keys(team).map((handle) => [handle, "moth"])),
    )
    for (let index = 0; index < 5; index += 1)
      // eslint-disable-next-line no-await-in-loop -- In turn.
      await expect(run.close("moth", `t${index}`)).resolves.toMatchObject({ ok: true })
    // Five spent: no other close goes, while teammates still do.
    await expect(run.close("moth", "x0")).resolves.toEqual({ ok: false, reason: spentRefusal })
    for (let index = 5; index < 15; index += 1)
      // eslint-disable-next-line no-await-in-loop -- In turn.
      await expect(run.close("moth", `t${index}`)).resolves.toMatchObject({ ok: true })
    await expect(run.close("moth", "t15")).resolves.toEqual({ ok: false, reason: spentRefusal })
    // A minute on, the budget is back.
    await vi.advanceTimersByTimeAsync(60_000)
    await expect(run.close("moth", "x1")).resolves.toMatchObject({ ok: true })
  })

  it("closes a terminal that runs no agent at once, though no client could be asked", async () => {
    const run = setup({ moth: "claude", fox: null })
    const answer = await run.close("moth", "fox")
    expect(answer).toMatchObject({ ok: true, handle: "fox" })
    expect(answer).not.toHaveProperty("ran")
    expect(run.steps).toContain("removed fox")
  })

  it("asks the person before closing a plain terminal that runs a program, and closes nothing yet", async () => {
    const run = setup({ moth: "claude", fox: null })
    const requested = person(run.approvals)
    const fox = run.records.get("id-fox")!
    // ssh holds the foreground; the shell is bash.
    Object.assign(fox, { shellName: "bash" })
    Object.assign(fox.summary, { process: { name: "ssh", argv: null } })
    await expect(run.close("moth", "fox")).resolves.toMatchObject({
      ok: true,
      asked: true,
      handle: "fox",
    })
    await settle()
    expect(requested).toMatchObject([{ type: "request", terminalId: "id-fox" }])
    expect(run.steps).toEqual([])
  })

  it("closes at once where the shell has no integration, however many lines were entered", async () => {
    const run = setup({ moth: "claude", fox: null })
    Object.assign(run.records.get("id-fox")!, { submitted: true, prompts: [] })
    await expect(run.close("moth", "fox")).resolves.toMatchObject({ ok: true, handle: "fox" })
    expect(run.steps).toContain("removed fox")
  })

  it("asks too where the platform names no program but a line was entered at the prompt", async () => {
    const run = setup({ moth: "claude", fox: null })
    const requested = person(run.approvals)
    // The shell's integration has reported a prompt (it reset `submitted` before).
    Object.assign(run.records.get("id-fox")!, { submitted: true, prompts: [{}] })
    await expect(run.close("moth", "fox")).resolves.toMatchObject({ ok: true, asked: true })
    await settle()
    expect(requested).toHaveLength(1)
    expect(run.steps).toEqual([])
  })
})

describe("an agent closing a terminal whose agent sleeps", () => {
  it("closes the row of a sleeper it leads at once, with no shell to end", async () => {
    const run = setup({ moth: "claude", fox: "codex" }, { fox: "moth" }, ["fox"])
    const requested = person(run.approvals)
    await expect(run.close("moth", "fox")).resolves.toMatchObject({
      ok: true,
      handle: "fox",
      ran: "Codex",
    })
    expect(requested).toEqual([])
    expect(run.steps).toEqual(["closed the row of id-fox"])
  })

  it("asks the person for any other sleeper, and closes its row once they confirm", async () => {
    const run = setup({ moth: "claude", fox: "codex" }, {}, ["fox"])
    const requested = person(run.approvals)
    await expect(run.close("moth", "fox")).resolves.toMatchObject({ ok: true, asked: true })
    await settle()
    expect(run.steps).toEqual([])
    run.approvals.answer({ requestId: requested[0]!.requestId, approved: true }, "person")
    await settle()
    expect(run.steps).toEqual(["closed the row of id-fox"])
    expect(run.notices).toEqual([
      { to: "id-moth", always: true, text: closeNotice.confirmed("fox", "Terminal", "Codex") },
    ])
  })
})

describe("an agent closing another agent's terminal", () => {
  it("asks the person and answers at once, closing nothing yet", async () => {
    const run = setup({ moth: "claude", fox: "codex" })
    const requested = person(run.approvals)
    await expect(run.close("moth", "fox")).resolves.toEqual({
      ok: true,
      asked: true,
      handle: "fox",
      title: "Terminal",
      ran: "Codex",
    })
    await settle()
    expect(requested).toEqual([
      {
        type: "request",
        requestId: expect.any(String),
        from: "id-moth",
        terminalId: "id-fox",
        sessionId: "session",
        action: { type: "close" },
        stage: "ask",
        at: expect.any(Number),
      },
    ])
    expect(run.steps).toEqual([])
  })

  it("gives the person the agent's why, and asks again to confirm without a second request", async () => {
    askLater()
    const run = setup({ moth: "claude", fox: "codex" })
    const requested = person(run.approvals)
    await run.close("moth", "fox", "its work is done")
    await settle()
    expect(requested).toMatchObject([{ stage: "ask", why: "its work is done" }])
    await expect(run.close("moth", "fox", "the user said yes")).resolves.toEqual({
      ok: true,
      asked: true,
      confirming: true,
      handle: "fox",
      title: "Terminal",
      ran: "Codex",
    })
    await settle()
    expect(requested).toHaveLength(2)
    expect(requested[1]).toMatchObject({
      type: "request",
      requestId: requested[0]!.requestId,
      stage: "confirm",
      why: "the user said yes",
    })
    // A third call changes nothing more, and the one answer settles it.
    await expect(run.close("moth", "fox")).resolves.toMatchObject({ asked: true, confirming: true })
    await settle()
    expect(requested).toHaveLength(2)
    run.approvals.answer({ requestId: requested[0]!.requestId, approved: true }, "person")
    await settle()
    expect(run.steps).toContain("closing fox")
    expect(run.notices).toHaveLength(1)
  })

  it("does not charge the close budget for asking again", async () => {
    // The person's yes comes after the same ask made twice would, inside the budget's minute.
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000)
    onTestFinished(() => void clock.mockRestore())
    const targets = ["a0", "a1", "a2", "a3", "a4", "a5"]
    const run = setup({
      moth: "claude",
      ...Object.fromEntries(targets.map((each) => [each, "codex"])),
    })
    person(run.approvals)
    await run.close("moth", "a0")
    clock.mockReturnValue(1_000_000 + sameAskMs)
    for (let again = 0; again < 6; again++)
      // eslint-disable-next-line no-await-in-loop -- Asked in turn.
      await expect(run.close("moth", "a0")).resolves.toMatchObject({ confirming: true })
    for (const each of targets.slice(1, 5))
      // eslint-disable-next-line no-await-in-loop -- Asked in turn.
      await expect(run.close("moth", each)).resolves.toMatchObject({ ok: true, asked: true })
    await expect(run.close("moth", "a5")).resolves.toMatchObject({ ok: false })
  })

  it("refuses a why that is too long, and asks with none for one left blank", async () => {
    const run = setup({ moth: "claude", fox: "codex" })
    const asked = person(run.approvals)
    await expect(run.close("moth", "fox", "x".repeat(1025))).resolves.toMatchObject({
      ok: false,
      reason: expect.stringContaining("`why`"),
    })
    await expect(run.close("moth", "fox", "")).resolves.toMatchObject({ ok: true, asked: true })
    await settle()
    expect(asked).toHaveLength(1)
    expect(asked[0]!.why).toBeUndefined()
  })

  it("closes it once the person confirms, and tells the agent that asked", async () => {
    const run = setup({ moth: "claude", fox: "codex" })
    const requested = person(run.approvals)
    await run.close("moth", "fox")
    await settle()
    run.approvals.answer({ requestId: requested[0]!.requestId, approved: true }, "person")
    await settle()
    expect(run.steps).toEqual([
      "closing fox",
      "stopped fox",
      "ended fox",
      "removed fox",
      "forgot id-fox",
    ])
    expect(run.notices).toEqual([
      { to: "id-moth", always: true, text: closeNotice.confirmed("fox", "Terminal", "Codex") },
    ])
  })

  it("names, once the person confirms, its messages to the agent that asked still on the way", async () => {
    const run = setup({ moth: "claude", fox: "codex" })
    const requested = person(run.approvals)
    await run.close("moth", "fox")
    await settle()
    const at = new Date(2026, 9, 31, 1, 48).getTime()
    run.coming.set("id-fox>id-moth", [{ id: "m-7", sentAt: at, held: false }])
    run.approvals.answer({ requestId: requested[0]!.requestId, approved: true }, "person")
    await settle()
    const [notice] = run.notices
    expect(notice?.text).toBe(
      closeNotice.confirmed("fox", "Terminal", "Codex", [{ id: "m-7", sent: "01:48" }]),
    )
    expect(notice?.text).toMatch(
      /It is closed\. Messages waiting for it never arrive\. Its message m-7 \(sent 01:48\) to you had not reached you\. The message arrives marked as from a closed terminal/,
    )
  })

  it("keeps it open when the person declines, and tells the agent that asked", async () => {
    const run = setup({ moth: "claude", fox: "codex" })
    const requested = person(run.approvals)
    await run.close("moth", "fox")
    await settle()
    run.approvals.answer({ requestId: requested[0]!.requestId, approved: false }, "person")
    await settle()
    expect(run.steps).toEqual([])
    expect(run.notices).toEqual([
      { to: "id-moth", always: true, text: closeNotice.declined("fox", "Terminal") },
    ])
  })

  it("takes the request back when the target closes meanwhile, and tells the agent", async () => {
    const run = setup({ moth: "claude", fox: "codex" })
    const requested = person(run.approvals)
    await run.close("moth", "fox")
    await settle()
    run.calls.forgetOpener("id-fox")
    await settle()
    expect(requested.map((item) => item.type)).toEqual(["request", "withdrawn"])
    expect(run.notices).toEqual([
      { to: "id-moth", always: true, text: closeNotice.vanished("fox") },
    ])
    // A late yes closes nothing.
    expect(() =>
      run.approvals.answer({ requestId: requested[0]!.requestId, approved: true }, "person"),
    ).toThrow(expect.objectContaining({ code: "NOT_FOUND" }))
    expect(run.steps).toEqual([])
  })

  it("closes nothing when the person confirms after the target closed some other way", async () => {
    const run = setup({ moth: "claude", fox: "codex" })
    const requested = person(run.approvals)
    await run.close("moth", "fox")
    await settle()
    // Its record went without the ask hearing of it.
    run.records.get("id-fox")!.closed = true
    run.approvals.answer({ requestId: requested[0]!.requestId, approved: true }, "person")
    await settle()
    expect(run.steps).toEqual([])
    expect(run.notices).toEqual([
      { to: "id-moth", always: true, text: closeNotice.vanished("fox") },
    ])
  })

  it("takes the request back when the agent that asked closes, and says nothing to it", async () => {
    const run = setup({ moth: "claude", fox: "codex" })
    const requested = person(run.approvals)
    await run.close("moth", "fox")
    await settle()
    run.records.delete("id-moth")
    run.calls.forgetOpener("id-moth")
    await settle()
    expect(requested.map((item) => item.type)).toEqual(["request", "withdrawn"])
    expect(run.steps).toEqual([])
  })

  it("keeps the ask for the next client when its client goes away before the person answers", async () => {
    const run = setup({ moth: "claude", fox: "codex" })
    person(run.approvals)
    await run.close("moth", "fox")
    await settle()
    run.approvals.release("person")
    await settle()
    expect(run.steps).toEqual([])
    expect(run.notices).toEqual([])
    const next = person(run.approvals, "next")
    await settle()
    expect(next).toMatchObject([{ type: "request", terminalId: "id-fox", stage: "ask" }])
    run.approvals.answer({ requestId: next[0]!.requestId, approved: true }, "next")
    await settle()
    expect(run.steps).toContain("closing fox")
  })

  it("asks the person in the first window that opens, where none is open now", async () => {
    const run = setup({ moth: "claude", fox: "codex" })
    await expect(run.close("moth", "fox")).resolves.toMatchObject({ ok: true, asked: true })
    await settle()
    expect(run.steps).toEqual([])
    const requested = person(run.approvals)
    await settle()
    expect(requested).toMatchObject([{ type: "request", terminalId: "id-fox" }])
    run.approvals.answer({ requestId: requested[0]!.requestId, approved: true }, "person")
    await settle()
    expect(run.steps).toContain("closing fox")
  })

  // A request waits in the Inbox for as long as the person leaves it: another agent still asks
  // about the same terminal, and only the asker's own other request about it holds it back.
  it("lets another agent ask about a terminal that waits, and refuses the asker's other request", async () => {
    const run = setup({ moth: "claude", fox: "codex", owl: "claude" })
    const asked = person(run.approvals)
    await expect(run.close("moth", "fox")).resolves.toMatchObject({ ok: true, asked: true })
    await expect(run.close("owl", "fox")).resolves.toMatchObject({ ok: true, asked: true })
    run.approvals.request(
      {
        from: "id-owl",
        terminalId: "id-moth",
        sessionId: "session",
        action: { type: "lead" } as never,
      },
      () => undefined,
    )
    await expect(run.close("owl", "moth")).resolves.toEqual({
      ok: false,
      reason: waitingRefusal("moth"),
    })
    await settle()
    expect(asked).toMatchObject([{ from: "id-moth" }, { from: "id-owl" }, { from: "id-owl" }])
  })

  it("charges the close budget at ask time, so agents can't spam the person", async () => {
    const targets = ["a0", "a1", "a2", "a3", "a4", "a5"]
    const run = setup({
      moth: "claude",
      ...Object.fromEntries(targets.map((each) => [each, "codex"])),
    })
    person(run.approvals)
    for (const each of targets.slice(0, 5))
      // eslint-disable-next-line no-await-in-loop -- Asked in turn.
      await expect(run.close("moth", each)).resolves.toMatchObject({ ok: true, asked: true })
    await expect(run.close("moth", "a5")).resolves.toMatchObject({ ok: false })
  })
})

describe("an agent closing a terminal where agents decide for themselves", () => {
  // Another terminal's opener: the terminal `moth` opened has it recorded, the person's has none.
  const opened = (run: ReturnType<typeof setup>, handle: string, by: string | null) =>
    Object.assign(run.records.get(`id-${handle}`)!, { openedBy: by })

  it("closes at once an agent's terminal that another agent opened, with no ask", async () => {
    const run = setup({ moth: "claude", fox: "codex" })
    run.mode("swarm")
    opened(run, "fox", "id-ant")
    const requested = person(run.approvals)
    await expect(run.close("moth", "fox")).resolves.toMatchObject({
      ok: true,
      handle: "fox",
      ran: "Codex",
    })
    await settle()
    expect(requested).toEqual([])
    expect(run.steps).toEqual([
      "closing fox",
      "stopped fox",
      "ended fox",
      "removed fox",
      "forgot id-fox",
    ])
  })

  it("closes at once a busy terminal an agent opened, though no client could be asked", async () => {
    const run = setup({ moth: "claude", fox: null })
    run.mode("swarm")
    opened(run, "fox", "id-moth")
    const fox = run.records.get("id-fox")!
    Object.assign(fox, { shellName: "bash" })
    Object.assign(fox.summary, { process: { name: "ssh", argv: null } })
    await expect(run.close("moth", "fox")).resolves.toMatchObject({
      ok: true,
      handle: "fox",
    })
    expect(run.steps).toContain("closing fox")
  })

  it("still asks the person to close a terminal they opened, exactly as in Herd", async () => {
    const run = setup({ moth: "claude", fox: "codex" })
    run.mode("swarm")
    opened(run, "fox", null)
    const requested = person(run.approvals)
    await expect(run.close("moth", "fox")).resolves.toEqual({
      ok: true,
      asked: true,
      handle: "fox",
      title: "Terminal",
      ran: "Codex",
    })
    await settle()
    expect(requested).toMatchObject([
      { type: "request", terminalId: "id-fox", action: { type: "close" } },
    ])
    expect(run.steps).toEqual([])
  })

  it("reads the mode at each call: Herd asks again for the terminal an agent opened", async () => {
    const run = setup({ moth: "claude", fox: "codex", bee: "claude" })
    person(run.approvals)
    opened(run, "fox", "id-ant")
    opened(run, "bee", "id-ant")
    run.mode("swarm")
    await expect(run.close("moth", "fox")).resolves.toMatchObject({
      ok: true,
      handle: "fox",
    })
    run.mode("herd")
    await expect(run.close("moth", "bee")).resolves.toMatchObject({
      asked: true,
      handle: "bee",
    })
    run.mode("solo")
    expect(run.steps).not.toContain("closing bee")
  })

  it("closes at once a sleeper an agent opened", async () => {
    const run = setup({ moth: "claude", fox: "codex" }, {}, ["fox"])
    run.mode("swarm")
    Object.assign(run.rows.get("id-fox")!, { openedBy: "id-ant" })
    await expect(run.close("moth", "fox")).resolves.toMatchObject({
      ok: true,
      handle: "fox",
    })
    expect(run.steps).toEqual(["closed the row of id-fox"])
  })
})

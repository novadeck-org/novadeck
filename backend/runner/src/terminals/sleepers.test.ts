import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { AgentName } from "@novadeck/protocol"
import { afterEach, onTestFinished, vi } from "vitest"

import { describe, expect, it } from "../test.js"
import type { Record } from "./record.js"
import { Claims } from "./resumes.js"
import type { ListedTerminal } from "./saved-terminals.js"
import {
  aloneGapMs,
  aloneLimit,
  graceMs,
  keysHeldMs,
  Sleepers,
  type SleepersHost,
} from "./sleepers.js"

const row = (id: string, program: string | null, agents: ListedTerminal["agents"]) =>
  ({
    id,
    sessionId: "s",
    handle: id,
    handleGivenAt: 0,
    naming: { person: null, opener: null, murmur: null, own: null, summary: null },
    openedBy: null,
    ledBy: null,
    command: null,
    lastProgram: program,
    work: null,
    cwd: "/tmp",
    agents,
    promptedAt: null,
    savedAt: 0,
  }) satisfies ListedTerminal

const folder = (): string => {
  const path = mkdtempSync(join(tmpdir(), "novadeck-sleepers-"))
  onTestFinished(() => rmSync(path, { recursive: true, force: true }))
  return path
}

/** Starts them, and the person wakes every agent they are asked about. */
const begin = (sleepers: Sleepers): void => {
  sleepers.start()
  sleepers.asks.answer(
    sleepers.asks.list().map(({ terminalId }) => terminalId),
    true,
  )
}

type Calls = string[]

const setup = (
  rows: ListedTerminal[],
  options: {
    wanted?: Set<string>
    connected?: boolean
    /** The harnesses' connections as `Harnesses` follows them; none when omitted. */
    connections?: boolean
    /** Every session held by another terminal: a wake is refused as `in-use`. */
    taken?: boolean
    done?: boolean
    turnAt?: number
    /** How the session's logged turns ended, oldest first, by when (`Inbox.happenings`). */
    turns?: readonly { at: number; outcome: "completed" | "failed" }[]
    /** When a message was last delivered to each terminal. */
    delivered?: ReadonlyMap<string, number>
    restorable?: () => Promise<boolean>
    /** The transcript of a session that is Nova's (`Claims.isNova`). */
    own?: string
    create?: (row: ListedTerminal) => Promise<unknown>
    /** How long Novadeck was gone, in milliseconds; a moment when omitted. */
    away?: number | null
  } = {},
) => {
  const calls: Calls = []
  const resting = new Map<string, { agent: AgentName; sessionId: string }>()
  const held = new Set<string>()
  const wanted = options.wanted ?? new Set<string>()
  const quieted = new Set<string>()
  // Whether the harness is connected now, which a test changes; and who follows it.
  const harness = { connected: options.connected ?? true }
  const followers = new Set<
    (change: { agent: AgentName; connected: boolean; lost: boolean }) => void
  >()
  // Lost outside Novadeck unless `own`, the person's own switch.
  const connect = (connected: boolean, own = false) => {
    harness.connected = connected
    for (const follower of followers)
      follower({ agent: "claude", connected, lost: !connected && !own })
  }
  // Nova's switch, which a test turns, and who follows it.
  const nova = { on: true, followers: new Set<() => void>() }
  const switchNova = (on: boolean) => {
    nova.on = on
    for (const follower of nova.followers) follower()
  }
  const host = {
    messaging: () => ({
      rest: (id: string, _scope: unknown, _handle: string, _led: unknown, on: never) => {
        resting.set(id, on)
        calls.push(`rest ${id}`)
      },
      resting: (id: string) => resting.get(id),
      wakesWanted: () => new Set([...wanted].filter((id) => !quieted.has(id))),
      wakeWanted: (id: string) => wanted.has(id) && !quieted.has(id),
      quiet: (id: string) => void quieted.add(id),
      unquiet: (id: string) => void quieted.delete(id),
      wakeFailed: (id: string, why: string) => calls.push(`failed ${id}: ${why}`),
      stuck: (id: string, why: string | null) =>
        calls.push(why === null ? `unstuck ${id}` : `stuck ${id}: ${why}`),
      wakeEnded: (id: string, why: string) => calls.push(`ended ${id}: ${why}`),
      shownAgent: () => undefined,
      unregister: (id: string, _good: boolean, why?: string) => {
        calls.push(`unregister ${id}: ${why}`)
        resting.delete(id)
      },
      deliveredAt: () => {
        calls.push("deliveries")
        return options.delivered ?? new Map<string, number>()
      },
    }),
    saves: () => ({
      terminals: () => rows,
      saved: (id: string) => rows.find((each) => each.id === id),
      forgetTurns: (id: string) => void calls.push(`forget turns ${id}`),
      save: (record: { summary: { id: string } }) => void calls.push(`save ${record.summary.id}`),
    }),
    inbox: () => ({
      reports: () => ({ tell: null, done: options.done ? { subject: "x", at: 5 } : null }),
      lastTurnAt: () => options.turnAt ?? null,
      happenings: () =>
        (options.turns ?? []).map(({ at, outcome }) => ({
          kind: "turn" as const,
          at,
          from: null,
          outcome,
          text: null,
        })),
    }),
    claims: () =>
      new Claims({
        boundElsewhere: () => options.taken === true,
        nova: {
          owns: (agent: AgentName, transcript: string | undefined) =>
            agent === "pi" && transcript === options.own,
          starts: () => nova.on,
          followSwitch: (listener: () => void) => {
            nova.followers.add(listener)
            return () => nova.followers.delete(listener)
          },
        },
      }),
    connected: () => Promise.resolve(harness.connected),
    ...(options.connections && {
      connections: {
        disconnected: () => !harness.connected,
        strand: (agent: AgentName) => calls.push(`strand ${agent}`),
        follow: (
          listener: (change: { agent: AgentName; connected: boolean; lost: boolean }) => void,
        ) => {
          followers.add(listener)
          return () => followers.delete(listener)
        },
      },
    }),
    restorable: options.restorable ?? (() => Promise.resolve(true)),
    resumes: () => true,
    projectOf: () => "p",
    held: (id: string) => held.has(id),
    closed: () => false,
    record: () => undefined,
    stopping: () => false,
    away: () => (options.away === undefined ? 0 : options.away),
    create: (each: ListedTerminal) => {
      calls.push(`create ${each.id}`)
      return options.create?.(each) ?? Promise.resolve()
    },
    changed: (each: ListedTerminal) => calls.push(`changed ${each.id}`),
    ended: (id: string) => calls.push(`ended stream ${id}`),
  } as unknown as SleepersHost
  return {
    sleepers: new Sleepers(host),
    calls,
    resting,
    held,
    connect,
    followers,
    switchNova,
    nova,
  }
}

describe("sleepers", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it("rests a row whose last program is an agent with a session, and no other", () => {
    const { sleepers, resting } = setup([
      row("a", "claude", { claude: { sessionId: "one", seq: 1 } }),
      row("b", "bash", { claude: { sessionId: "two", seq: 1 } }),
      row("c", "claude", {}),
      row("d", "codex", { codex: { sessionId: "bad id!", seq: 1 } }),
    ])
    begin(sleepers)
    expect([...resting.keys()]).toEqual(["a"])
  })

  it("tells before a running agent stops whether it would rest, and on what", () => {
    const { sleepers } = setup([row("a", "claude", { claude: { sessionId: "one", seq: 1 } })])
    const running = (id: string, agents: ListedTerminal["agents"]) => ({
      summary: { id, sessionId: "s" },
      agents,
    })
    const one = { claude: { sessionId: "one", seq: 1 } }
    expect(sleepers.restable(running("a", one), "claude")).toBe(true)
    // No session reported, one a harness can't resume, or no row to keep it on.
    expect(sleepers.restable(running("a", {}), "claude")).toBe(false)
    expect(
      sleepers.restable(running("a", { claude: { sessionId: "bad id!", seq: 1 } }), "claude"),
    ).toBe(false)
    expect(sleepers.restable(running("z", one), "claude")).toBe(false)
  })

  it("forgets the flags of a wake whose agent never came, so the next goes bare", () => {
    const { sleepers, calls } = setup([
      row("a", "claude", { claude: { sessionId: "one", seq: 1 } }),
    ])
    const record = {
      summary: { id: "a" },
      resumeClaim: "claude:one",
      changed: false,
      agents: { claude: { sessionId: "one", seq: 1, launch: ["--dangerously-skip-permissions"] } },
    }
    sleepers.failed(record as never, "its agent did not start")
    expect(record.agents.claude).toEqual({ sessionId: "one", seq: 1 })
    expect(record.changed).toBe(true)
    expect(calls).toContain("save a")
    // A wake that carried none has nothing to forget, nor to save.
    calls.length = 0
    sleepers.failed({ ...record, changed: false } as never, "its agent did not start")
    expect(calls).not.toContain("save a")
  })

  it("leaves a terminal whose last program was node a plain one, whatever agents reported", () => {
    const { sleepers, resting } = setup([
      row("a", "node", { codex: { sessionId: "one", seq: 1 } }),
      row("b", "node", { codex: { sessionId: "two", seq: 1 }, claude: { sessionId: "x", seq: 2 } }),
    ])
    begin(sleepers)
    expect(resting.size).toBe(0)
  })

  it("wakes a turn the stop cut short, once its claim is judged", async () => {
    const { sleepers } = setup([
      row("a", "claude", { claude: { sessionId: "one", seq: 1, turn: "running" } }),
    ])
    begin(sleepers)
    expect(sleepers.asleep("a")).toBe(true)
    await vi.waitFor(() => expect(sleepers.asleep("a")).toBe(false))
  })

  const cut = (options: Parameters<typeof setup>[1]) =>
    setup([row("a", "claude", { claude: { sessionId: "one", seq: 1, turn: "running" } })], options)

  it("wakes nothing a short stop cut off until the person says so", async () => {
    const { sleepers, calls } = cut({ away: 45 * 60_000 })
    sleepers.start()
    await Promise.resolve()
    expect(sleepers.asks.list()).toEqual([{ terminalId: "a", agent: "claude", why: "running" }])
    expect(sleepers.asleep("a")).toBe(true)
    expect(calls).not.toContain("forget turns a")
    sleepers.asks.answer(["a"], true)
    await vi.waitFor(() => expect(sleepers.asleep("a")).toBe(false))
    expect(sleepers.asks.list()).toEqual([])
  })

  it.for([45 * 60_000 + 1, null])(
    "asks nothing and lets the turn go when Novadeck was gone longer, or for who knows how long (%s)",
    async (away) => {
      const { sleepers, calls } = cut({ away })
      sleepers.start()
      await Promise.resolve()
      expect(sleepers.asks.list()).toEqual([])
      expect(calls).toContain("forget turns a")
      expect(sleepers.asleep("a")).toBe(true)
    },
  )

  it("wakes no agent the person left asleep once its harness is connected again", async () => {
    const { sleepers, calls, connect } = cut({ connected: false, connections: true })
    sleepers.start()
    await vi.waitFor(() => expect(sleepers.stuckOn("a")).toBe(true))
    connect(true)
    await Promise.resolve()
    // Still asked about, so connecting it is no answer.
    expect(sleepers.asleep("a")).toBe(true)
    sleepers.asks.answer(["a"], false)
    expect(calls).toContain("forget turns a")
    expect(sleepers.asleep("a")).toBe(true)
  })

  it("asks about a sleeper only messages wait for, and not once it closed", () => {
    const { sleepers } = setup([row("a", "claude", { claude: { sessionId: "one", seq: 1 } })], {
      wanted: new Set(["a"]),
    })
    sleepers.start()
    expect(sleepers.asks.list()).toEqual([{ terminalId: "a", agent: "claude", why: "messages" }])
    sleepers.forget("a")
    expect(sleepers.asks.list()).toEqual([])
  })

  it("leaves a wake that can't resume asleep and fails the messages that asked for it", async () => {
    const { sleepers, calls } = setup(
      [row("a", "claude", { claude: { sessionId: "one", seq: 1 } })],
      { wanted: new Set(["a"]), taken: true },
    )
    begin(sleepers)
    await vi.waitFor(() => expect(calls.some((call) => call.startsWith("failed a"))).toBe(true))
    expect(sleepers.asleep("a")).toBe(true)
  })

  it("keeps the messages of a wake its harness isn't connected for, says why, and wakes it once it is", async () => {
    const { sleepers, calls, connect } = setup(
      [row("a", "claude", { claude: { sessionId: "one", seq: 1 } })],
      { wanted: new Set(["a"]), connected: false, connections: true },
    )
    begin(sleepers)
    await vi.waitFor(() => expect(sleepers.stuckOn("a")).toBe(true))
    expect(calls).toContain(
      "stuck a: Novadeck isn't connected to Claude Code (the user connects it again in Novadeck's Preferences, under Agents)",
    )
    // The person is told the harness is lost; nothing is gone, and it sleeps on.
    expect(calls).toContain("strand claude")
    expect(calls.some((call) => call.startsWith("failed a"))).toBe(false)
    expect(sleepers.asleep("a")).toBe(true)
    // Asked again while still disconnected, it is told once.
    const strands = calls.filter((call) => call === "strand claude").length
    sleepers.ask("a")
    await vi.waitFor(() =>
      expect(calls.filter((call) => call === "strand claude").length).toBeGreaterThan(strands),
    )
    expect(calls.filter((call) => call.startsWith("stuck a"))).toHaveLength(1)
    connect(true)
    await vi.waitFor(() => expect(sleepers.asleep("a")).toBe(false))
    expect(sleepers.stuckOn("a")).toBe(false)
    expect(calls).toContain("unstuck a")
    expect(calls.some((call) => call.startsWith("failed a"))).toBe(false)
  })

  it("wakes nothing once connected again for a stuck sleeper no message waits for any more", async () => {
    const wanted = new Set(["a"])
    const { sleepers, calls, connect } = setup(
      [row("a", "claude", { claude: { sessionId: "one", seq: 1 } })],
      { wanted, connected: false, connections: true },
    )
    begin(sleepers)
    await vi.waitFor(() => expect(sleepers.stuckOn("a")).toBe(true))
    wanted.clear()
    connect(true)
    expect(sleepers.stuckOn("a")).toBe(false)
    expect(calls).toContain("unstuck a")
    expect(sleepers.asleep("a")).toBe(true)
  })

  it("makes every sleeper of a harness lost outside Novadeck stuck at once, before any message", async () => {
    const { sleepers, calls, connect } = setup(
      [
        row("a", "claude", { claude: { sessionId: "one", seq: 1 } }),
        row("b", "codex", { codex: { sessionId: "two", seq: 1 } }),
      ],
      { connections: true },
    )
    begin(sleepers)
    await Promise.resolve()
    expect(sleepers.stuckOn("a")).toBe(false)
    connect(false)
    expect(sleepers.stuckOn("a")).toBe(true)
    expect(sleepers.stuckOn("b")).toBe(false)
    expect(calls).toContain("strand claude")
    expect(calls.some((call) => call.startsWith("failed"))).toBe(false)
  })

  it("leaves sleepers alone when the person disconnects their harness, which forgets them instead", async () => {
    const { sleepers, calls, connect } = setup(
      [row("a", "claude", { claude: { sessionId: "one", seq: 1 } })],
      { connections: true },
    )
    begin(sleepers)
    await Promise.resolve()
    connect(false, true)
    expect(sleepers.stuckOn("a")).toBe(false)
    expect(calls).not.toContain("strand claude")
  })

  it("makes the sleepers of a harness disconnected before the runner started stuck from the start", async () => {
    const { sleepers, calls } = setup(
      [row("a", "claude", { claude: { sessionId: "one", seq: 1 } })],
      { connected: false, connections: true },
    )
    begin(sleepers)
    await vi.waitFor(() => expect(sleepers.stuckOn("a")).toBe(true))
    expect(calls).toContain("strand claude")
  })

  it("puts no agent to sleep whose harness was last found disconnected", () => {
    const { sleepers, connect } = setup(
      [row("a", "claude", { claude: { sessionId: "one", seq: 1 } })],
      { connections: true },
    )
    const running = {
      summary: { id: "a", sessionId: "s" },
      agents: { claude: { sessionId: "one", seq: 1 } },
    }
    expect(sleepers.restable(running, "claude")).toBe(true)
    connect(false)
    expect(sleepers.restable(running, "claude")).toBe(false)
  })

  it("keeps Nova's sleepers wakeable and restable without the person's pi", async () => {
    const own = "/data/nova/agent/sessions/--t--/1_one.jsonl"
    const theirs = "/home/p/.pi/agent/sessions/--t--/1_two.jsonl"
    const { sleepers, calls } = setup(
      [
        row("a", "pi", { pi: { sessionId: "one", seq: 1, transcript: own } }),
        row("b", "pi", { pi: { sessionId: "two", seq: 1, transcript: theirs } }),
      ],
      { connected: false, connections: true, own, wanted: new Set(["a"]) },
    )
    begin(sleepers)
    // The person's pi's sleeper waits for their pi; Novadeck's own wakes.
    await vi.waitFor(() => expect(sleepers.stuckOn("b")).toBe(true))
    await vi.waitFor(() => expect(sleepers.asleep("a")).toBe(false))
    expect(sleepers.stuckOn("a")).toBe(false)
    expect(calls.some((call) => call.startsWith("stuck a") || call.startsWith("failed a"))).toBe(
      false,
    )
    const running = (transcript: string) => ({
      summary: { id: "a", sessionId: "s" },
      agents: { pi: { sessionId: "one", seq: 1, transcript } },
    })
    expect(sleepers.restable(running(own), "pi")).toBe(true)
    expect(sleepers.restable(running(theirs), "pi")).toBe(false)
  })

  it("keeps the messages of a sleeping Nova while Nova is off, and wakes it once it is on", async () => {
    const own = "/data/nova/agent/sessions/--t--/1_one.jsonl"
    const { sleepers, calls, switchNova, nova } = setup(
      [row("a", "pi", { pi: { sessionId: "one", seq: 1, transcript: own } })],
      { connected: false, connections: true, own, wanted: new Set(["a"]) },
    )
    nova.on = false
    begin(sleepers)
    // Its launcher would refuse: it sleeps on, its messages kept, and the person's pi isn't
    // said to be lost.
    await vi.waitFor(() => expect(sleepers.stuckOn("a")).toBe(true))
    expect(calls).toContain(
      "stuck a: Nova is switched off (the user turns it on in Novadeck's Preferences > Experimental)",
    )
    expect(calls).not.toContain("strand pi")
    expect(calls.some((call) => call.startsWith("failed a"))).toBe(false)
    expect(sleepers.asleep("a")).toBe(true)
    switchNova(true)
    await vi.waitFor(() => expect(sleepers.asleep("a")).toBe(false))
    expect(sleepers.stuckOn("a")).toBe(false)
    expect(calls).toContain("unstuck a")
  })

  it("puts no Nova to sleep while Nova is off, as it couldn't be woken", () => {
    const own = "/data/nova/agent/sessions/--t--/1_one.jsonl"
    const { sleepers, nova } = setup(
      [row("a", "pi", { pi: { sessionId: "one", seq: 1, transcript: own } })],
      { connected: false, connections: true, own },
    )
    const running = {
      summary: { id: "a", sessionId: "s" },
      agents: { pi: { sessionId: "one", seq: 1, transcript: own } },
    }
    expect(sleepers.restable(running, "pi")).toBe(true)
    nova.on = false
    expect(sleepers.restable(running, "pi")).toBe(false)
  })

  it("stops following Nova's switch once it stops", () => {
    const { sleepers, nova } = setup([])
    begin(sleepers)
    expect(nova.followers.size).toBe(1)
    sleepers.stop()
    expect(nova.followers.size).toBe(0)
  })

  it("stops following the harnesses' connections once it stops", () => {
    const { sleepers, followers } = setup([], { connections: true })
    begin(sleepers)
    expect(followers.size).toBe(1)
    sleepers.stop()
    expect(followers.size).toBe(0)
  })

  const waking = () =>
    setup([row("a", "claude", { claude: { sessionId: "one", seq: 1, turn: "waking" } })])

  it("creates the terminal itself after a grace, whether or not a client watches", async () => {
    vi.useFakeTimers()
    const { sleepers, calls } = waking()
    begin(sleepers)
    await vi.advanceTimersByTimeAsync(10)
    expect(calls).not.toContain("create a")
    await vi.advanceTimersByTimeAsync(graceMs)
    expect(calls).toContain("create a")
  })

  it("starts its own creates a few at a time with a gap, when a crowd wakes", async () => {
    vi.useFakeTimers()
    const ids = Array.from({ length: aloneLimit * 2 + 1 }, (_, i) => `t${i}`)
    const finish: (() => void)[] = []
    const { sleepers, calls } = setup(
      ids.map((id) => row(id, "claude", { claude: { sessionId: id, seq: 1, turn: "waking" } })),
      {
        create: () =>
          new Promise<void>((resolve) => {
            finish.push(resolve)
          }),
      },
    )
    begin(sleepers)
    await vi.advanceTimersByTimeAsync(graceMs)
    // The gap spaces the starts; the limit caps those under way.
    expect(calls.filter((call) => call.startsWith("create"))).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(aloneGapMs * 10)
    expect(calls.filter((call) => call.startsWith("create"))).toHaveLength(aloneLimit)
    finish.splice(0).forEach((resolve) => resolve())
    await vi.advanceTimersByTimeAsync(aloneGapMs * 10)
    expect(calls.filter((call) => call.startsWith("create"))).toHaveLength(aloneLimit * 2)
  })

  it("creates a terminal a client first listed as waking, which only the runner now starts", async () => {
    vi.useFakeTimers()
    const { sleepers, calls } = waking()
    begin(sleepers)
    await vi.advanceTimersByTimeAsync(10)
    // A client lists it now: waking, with the agent to resume.
    expect(sleepers.summaryOf(row("a", "claude", {}))).toMatchObject({
      sleeping: false,
      started: false,
      restingAgent: "claude",
    })
    await vi.advanceTimersByTimeAsync(graceMs)
    expect(calls.filter((call) => call === "create a")).toHaveLength(1)
  })

  it("starts no second create while one is under way, and again only if the wake still stands", async () => {
    vi.useFakeTimers()
    const { sleepers, calls } = waking()
    begin(sleepers)
    await vi.advanceTimersByTimeAsync(10)
    const done = sleepers.creates("a")
    await vi.advanceTimersByTimeAsync(graceMs * 3)
    expect(calls).not.toContain("create a")
    done()
    await vi.advanceTimersByTimeAsync(graceMs)
    expect(calls.filter((call) => call === "create a")).toHaveLength(1)
  })

  it("makes no create of its own once a client's has started the shell", async () => {
    vi.useFakeTimers()
    const { sleepers, calls, resting } = waking()
    begin(sleepers)
    await vi.advanceTimersByTimeAsync(10)
    const done = sleepers.creates("a")
    sleepers.started({ summary: { id: "a" } } as unknown as Record, "claude", "x")
    done()
    resting.delete("a")
    await vi.advanceTimersByTimeAsync(graceMs * 3)
    expect(calls).not.toContain("create a")
  })

  it("says when a sleeper's agent last ended a turn: its stored turn or its done, the later", () => {
    const sleeping = row("a", "claude", { claude: { sessionId: "one", seq: 1 } })
    const none = setup([sleeping])
    begin(none.sleepers)
    expect(none.sleepers.summaryOf(sleeping).lastTurnAt).toBeNull()
    const turn = setup([sleeping], { turnAt: 9 })
    begin(turn.sleepers)
    expect(turn.sleepers.summaryOf(sleeping).lastTurnAt).toBe(9)
    const both = setup([sleeping], { turnAt: 3, done: true })
    begin(both.sleepers)
    expect(both.sleepers.summaryOf(sleeping).lastTurnAt).toBe(5)
  })

  it("says a sleeper rests on a failed turn until a prompt, a message or a later turn", () => {
    const sleeping = row("a", "claude", { claude: { sessionId: "one", seq: 1 } })
    const failedAt = (
      turns: readonly { at: number; outcome: "completed" | "failed" }[],
      more: { personAt?: number; delivered?: number } = {},
    ) => {
      const kept = {
        ...sleeping,
        ...(more.personAt !== undefined && {
          work: {
            session: "claude:one",
            first: null,
            latest: null,
            personAt: more.personAt,
            folders: {},
            activeAt: null,
          },
        }),
      }
      const { sleepers } = setup([kept], {
        turns,
        ...(more.delivered !== undefined && { delivered: new Map([["a", more.delivered]]) }),
      })
      begin(sleepers)
      return sleepers.summaryOf(kept).lastTurnFailed
    }
    // Its latest turn failed: the error stands through its sleep, as a done report would.
    expect(failedAt([{ at: 9, outcome: "failed" }])).toBe(true)
    expect(failedAt([{ at: 9, outcome: "completed" }])).toBeUndefined()
    expect(failedAt([])).toBeUndefined()
    // A later turn that completed, the person's prompt or a delivered message ends it.
    expect(
      failedAt([
        { at: 5, outcome: "failed" },
        { at: 9, outcome: "completed" },
      ]),
    ).toBeUndefined()
    expect(failedAt([{ at: 9, outcome: "failed" }], { personAt: 10 })).toBeUndefined()
    expect(failedAt([{ at: 9, outcome: "failed" }], { delivered: 10 })).toBeUndefined()
    expect(failedAt([{ at: 9, outcome: "failed" }], { personAt: 8, delivered: 8 })).toBe(true)
  })

  it("keeps a sleeper's age once its turn is read, from the end its row kept", () => {
    const kept = row("a", "claude", { claude: { sessionId: "one", seq: 1, endedAt: 7 } })
    // The Inbox's stored turn is gone once read: the row's own end stands.
    const read = setup([kept])
    begin(read.sleepers)
    expect(read.sleepers.summaryOf(kept).lastTurnAt).toBe(7)
    // It is read first, before a stored turn, and the later of it and the done wins.
    const both = setup([kept], { turnAt: 3, done: true })
    begin(both.sleepers)
    expect(both.sleepers.summaryOf(kept).lastTurnAt).toBe(7)
    // Another session's end is no age of this one.
    const stale = row("b", "claude", { claude: { sessionId: "one", seq: 1, endedAt: 7 } })
    const other = setup([
      { ...stale, agents: { claude: { sessionId: "two", seq: 1, endedAt: 7 } } },
    ])
    begin(other.sleepers)
    expect(other.sleepers.summaryOf(stale).lastTurnAt).toBeNull()
  })

  it("says a sleeper is restorable only once History judged its session so, and tells watchers", async () => {
    const sleeping = row("a", "claude", { claude: { sessionId: "one", seq: 1 } })
    const answers = [false, true]
    const { sleepers, calls } = setup([sleeping], {
      restorable: () => Promise.resolve(answers.shift()!),
    })
    begin(sleepers)
    // Unknown counts as not restorable, so a close asks rather than loses the session.
    expect(sleepers.summaryOf(sleeping)).toMatchObject({ restorable: false, busy: false })
    await vi.waitFor(() => expect(calls).toContain("changed a"))
    sleepers.rest(sleeping)
    await vi.waitFor(() => expect(sleepers.summaryOf(sleeping).restorable).toBe(true))
  })

  it("reads the deliveries once for every sleeper with a done mark in a listing", () => {
    const rows = [
      row("a", "claude", { claude: { sessionId: "one", seq: 1 } }),
      row("b", "claude", { claude: { sessionId: "two", seq: 1 } }),
    ]
    const { sleepers, calls } = setup(rows, { done: true })
    begin(sleepers)
    const delivered = sleepers.deliveries()
    for (const each of rows) sleepers.summaryOf(each, delivered)
    expect(calls.filter((call) => call === "deliveries")).toHaveLength(1)
  })

  it("ends the message streams and says why when the integration fails", () => {
    const { sleepers, calls } = setup([
      row("a", "claude", { claude: { sessionId: "one", seq: 1 } }),
    ])
    begin(sleepers)
    sleepers.integrationFailed()
    expect(calls).toContain("ended stream a")
    expect(calls.find((call) => call.startsWith("unregister a"))).toMatch(/integration/)
  })

  it("ends the message streams and says why when its agent is disconnected", () => {
    const { sleepers, calls } = setup([
      row("a", "claude", { claude: { sessionId: "one", seq: 1 } }),
    ])
    begin(sleepers)
    sleepers.forgetAgent("claude", () => {})
    expect(calls).toContain("ended stream a")
    expect(calls.find((call) => call.startsWith("unregister a"))).toMatch(/disconnected/)
  })

  it("fires no grace or queued create once the runner stops", async () => {
    vi.useFakeTimers()
    // The grace of a wake no client's create came for.
    const grace = waking()
    begin(grace.sleepers)
    await vi.advanceTimersByTimeAsync(10)
    grace.sleepers.stop()
    await vi.advanceTimersByTimeAsync(graceMs * 2)
    expect(grace.calls).not.toContain("create a")
    // A crowd's creates, under way and waiting their turn.
    const ids = Array.from({ length: aloneLimit * 2 }, (_, i) => `t${i}`)
    const crowd = setup(
      ids.map((id) => row(id, "claude", { claude: { sessionId: id, seq: 1, turn: "waking" } })),
      { create: () => new Promise<void>(() => {}) },
    )
    begin(crowd.sleepers)
    await vi.advanceTimersByTimeAsync(graceMs + aloneGapMs * 2)
    const started = crowd.calls.filter((call) => call.startsWith("create")).length
    expect(started).toBeGreaterThan(0)
    crowd.sleepers.stop()
    await vi.advanceTimersByTimeAsync(graceMs + aloneGapMs * 20)
    expect(crowd.calls.filter((call) => call.startsWith("create"))).toHaveLength(started)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("ends a plain shell's wake at once, and keeps the row as woken", () => {
    const { sleepers, calls, resting } = setup([])
    resting.set("a", { agent: "claude", sessionId: "one" })
    const record = { summary: { id: "a" } } as unknown as Record
    sleepers.started(record, undefined, "no resume")
    expect(calls).toContain("ended a: no resume")
    expect(record.woken).toBeDefined()
  })

  it("drops the person's keys while the woken shell has not read its resume command", () => {
    const { sleepers } = setup([])
    const file = join(folder(), "resume")
    writeFileSync(file, "claude --resume one")
    const record = { woken: Date.now(), resumeFile: file }
    expect(sleepers.holdsKeys(record)).toBe(true)
    // Taken by the shell.
    rmSync(file)
    expect(sleepers.holdsKeys(record)).toBe(false)
  })

  it("lets keys through after the bound, and for a terminal no wake started", () => {
    const { sleepers } = setup([])
    const file = join(folder(), "resume")
    writeFileSync(file, "claude --resume one")
    expect(sleepers.holdsKeys({ woken: Date.now() - keysHeldMs - 1, resumeFile: file })).toBe(false)
    expect(sleepers.holdsKeys({ woken: undefined, resumeFile: file })).toBe(false)
  })

  it("holds no keys where the resume went as an argument, as on Windows cmd", () => {
    const { sleepers } = setup([])
    expect(sleepers.holdsKeys({ woken: Date.now(), resumeFile: undefined })).toBe(false)
  })
})

describe("Nova in a sleeper's summary", () => {
  it("is set for a pi sleeper under Nova's folder, and not for the person's pi or another agent", () => {
    const own = "/data/nova/agent/sessions/--t--/1_one.jsonl"
    const theirs = "/home/p/.pi/agent/sessions/--t--/1_two.jsonl"
    const rows = [
      row("a", "pi", { pi: { sessionId: "one", seq: 1, transcript: own } }),
      row("b", "pi", { pi: { sessionId: "two", seq: 1, transcript: theirs } }),
      row("c", "claude", { claude: { sessionId: "three", seq: 1, transcript: own } }),
    ]
    const { sleepers } = setup(rows, { own })
    begin(sleepers)
    expect(sleepers.summaryOf(rows[0]!)).toMatchObject({ restingAgent: "pi", nova: true })
    expect(sleepers.summaryOf(rows[1]!).nova).toBeUndefined()
    expect(sleepers.summaryOf(rows[2]!).nova).toBeUndefined()
  })
})

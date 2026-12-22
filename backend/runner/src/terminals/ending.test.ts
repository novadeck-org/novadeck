import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it, onTestFinished } from "vitest"

import {
  agentProcess,
  apartOf,
  savingMs,
  stopBeforeClose,
  stopBeforeQuit,
  stopsBeforeClose,
} from "./ending.js"

const bound = (instance: string | null) =>
  ({ bound: { binding: { instance } } }) as Parameters<typeof agentProcess>[0]

describe("the agent a terminal's end follows", () => {
  it("is the bound agent's process, as its hooks told it", () => {
    expect(agentProcess(bound("4242"))).toBe(4242)
  })

  it("is none with no agent bound, no record, or no pid told", () => {
    expect(agentProcess({ bound: null })).toBeUndefined()
    expect(agentProcess(undefined)).toBeUndefined()
    expect(agentProcess(bound(null))).toBeUndefined()
  })

  it("is none for what can't be a process of its own", () => {
    for (const instance of ["", "abc", "1", "0", "-5", "1.5"])
      expect(agentProcess(bound(instance))).toBeUndefined()
  })
})

describe("what a terminal's harnesses run apart from it", () => {
  // A Claude Code configuration folder whose background service's lock names pid 4242.
  const claudeHome = () => {
    const home = mkdtempSync(join(tmpdir(), "ending-apart-"))
    onTestFinished(() => rmSync(home, { recursive: true, force: true }))
    mkdirSync(join(home, "projects", "p"), { recursive: true })
    writeFileSync(join(home, "daemon.lock"), JSON.stringify({ pid: 4242, procStart: "777" }))
    return { transcript: join(home, "projects", "p", "s1.jsonl") }
  }

  it("is the bound session's harness's, found by its transcript", async () => {
    const { transcript } = claudeHome()
    const record = {
      bound: { binding: { agent: "claude", sessionId: "s1", instance: "41" } },
      agents: { claude: { sessionId: "s1", seq: 1, transcript } },
    } as unknown as Parameters<typeof apartOf>[0]
    expect(await apartOf(record)).toEqual([{ pid: 4242, start: "777" }])
  })

  it("is each harness's latest session's once its agent has left, as its service still runs", async () => {
    const { transcript } = claudeHome()
    const record = {
      bound: null,
      agents: {
        claude: { sessionId: "s1", seq: 1, transcript },
        codex: { sessionId: "c1", seq: 2 },
      },
    } as unknown as Parameters<typeof apartOf>[0]
    expect(await apartOf(record)).toEqual([{ pid: 4242, start: "777" }])
  })

  it("is nothing with no record or no session", async () => {
    expect(await apartOf(undefined)).toEqual([])
    expect(await apartOf({ bound: null, agents: {} })).toEqual([])
  })
})

describe("how long an agent is left running before its end", () => {
  const at = (agent: string, state: "idle" | "working", ended: number | null) =>
    ({
      bound: {
        binding: { agent },
        activity: { state, lastTurn: ended === null ? null : { at: ended } },
      },
    }) as unknown as Parameters<typeof savingMs>[0]

  it("is what Antigravity has left of the 2 s it needs after its latest turn's end", () => {
    expect(savingMs(at("agy", "idle", 10_000), 10_000)).toBe(2_000)
    expect(savingMs(at("agy", "idle", 10_000), 10_200)).toBe(1_800)
  })

  it("is none once it has had it, while it works, before any turn ended, for another harness, and with none bound", () => {
    expect(savingMs(at("agy", "idle", 10_000), 20_000)).toBe(0)
    expect(savingMs(at("agy", "working", 10_000), 10_000)).toBe(0)
    expect(savingMs(at("agy", "idle", null), 10_000)).toBe(0)
    expect(savingMs(at("claude", "idle", 10_000), 10_000)).toBe(0)
    expect(savingMs({ bound: null })).toBe(0)
    expect(savingMs(undefined)).toBe(0)
  })
})

describe("the stop before a close", () => {
  const working = (agent: string, state: string) =>
    ({
      summary: { id: "t1" },
      bound: { binding: { agent }, activity: { state } },
    }) as unknown as Parameters<typeof stopBeforeClose>[0]

  it("is for a working agent whose harness resumes interrupted conversations", () => {
    expect(stopsBeforeClose(working("agy", "working"))).toBe(true)
    expect(stopsBeforeClose(working("agy", "idle"))).toBe(false)
    expect(stopsBeforeClose(working("claude", "working"))).toBe(false)
    expect(stopsBeforeClose({ bound: null })).toBe(false)
    expect(stopsBeforeClose(undefined)).toBe(false)
  })

  const typed = (stop: () => Promise<unknown>) => ({ stopForClose: stop })

  it("presses the stop and returns once the turn has ended", async () => {
    const record = working("agy", "working")
    let pressed = 0
    await stopBeforeClose(
      record,
      typed(async () => {
        pressed += 1
        setTimeout(() => {
          ;(record.bound!.activity as { state: string }).state = "idle"
        }, 50)
      }),
    )
    expect(pressed).toBe(1)
    expect(record.bound!.activity.state).toBe("idle")
  })

  it("presses nothing where the harness doesn't resume", async () => {
    let pressed = 0
    await stopBeforeClose(
      working("codex", "working"),
      typed(async () => {
        pressed += 1
      }),
    )
    expect(pressed).toBe(0)
  })

  it("gives up at its limit on a turn that goes on, a stop that hangs, or one that fails", async () => {
    const started = Date.now()
    await stopBeforeClose(
      working("agy", "working"),
      typed(async () => {}),
      100,
    )
    await stopBeforeClose(
      working("agy", "working"),
      typed(() => new Promise(() => {})),
      100,
    )
    await expect(
      stopBeforeClose(
        working("agy", "working"),
        typed(() => Promise.reject(new Error("refused"))),
        100,
      ),
    ).resolves.toBeUndefined()
    expect(Date.now() - started).toBeLessThan(1_000)
  })
})

describe("the turns a quit stops", () => {
  const record = (agent: string, state: string, type: (data: string) => void) =>
    ({
      bound: { binding: { agent }, activity: { state } },
      terminal: { type },
    }) as unknown as Parameters<typeof stopBeforeQuit>[0] extends Iterable<infer R> ? R : never

  it("are those of working agents whose harness resumes them, with one Escape each", async () => {
    const keys: string[] = []
    const agy = record("agy", "working", (data) => {
      keys.push(`agy ${JSON.stringify(data)}`)
      setTimeout(() => ((agy.bound!.activity as { state: string }).state = "idle"), 30)
    })
    await stopBeforeQuit([
      agy,
      record("agy", "idle", () => keys.push("idle")),
      record("claude", "working", () => keys.push("claude")),
    ])
    expect(keys).toEqual([`agy ${JSON.stringify("\u001b")}`])
    expect(agy.bound!.activity.state).toBe("idle")
  })

  it("are waited for no longer than the limit, and one whose shell ended is passed over", async () => {
    const started = Date.now()
    await stopBeforeQuit(
      [
        record("agy", "working", () => {
          throw new Error("ended")
        }),
      ],
      60,
    )
    expect(Date.now() - started).toBeLessThan(1_000)
  })
})

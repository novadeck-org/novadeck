import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { Install } from "@novadeck/harness-core/harness"
import { afterEach } from "vitest"
import { describe, expect, it } from "vitest"

import { freshRoot } from "./side.js"
import { confirmingPrefix, startedSession, title, titleSetting, titleWorking } from "./title.js"

describe("Codex's terminal title", () => {
  it("shows its prompt once it says Ready, with the start of its thread's id", () => {
    expect(title("Ready | 01a0f932-a824-7c30-b713-b59ed...", 9)).toEqual({
      type: "prompt-shown",
      agent: "codex",
      instance: null,
      startedAt: 9,
      sessionPrefix: "01a0f932-a824-7c30-b713-b59ed",
    })
    // A whole id, which it doesn't cut short.
    expect(title("Ready | 01a0f932-a824-7c30-b713-b59ed562f00b", 9)).toMatchObject({
      sessionPrefix: "01a0f932-a824-7c30-b713-b59ed562f00b",
    })
  })

  it("reads the person's own title the same, whatever else it holds, in any order", () => {
    expect(title("codex | 01a0f932-a824... | myproject | Ready", 9)).toMatchObject({
      sessionPrefix: "01a0f932-a824",
    })
  })

  it("says nothing without exactly one state, Ready, and exactly one thread's id", () => {
    for (const text of [
      "Working | 01a0f932-a824-7c30-b713-b59ed...",
      "Starting | 01a0f932-a824",
      // Its state alone, as it first sets it, or with other words: no thread named.
      "Ready",
      "vim | Ready",
      "Ready | my-project",
      "w",
      "",
      // Two states, or two ids: nothing tells which is Codex's.
      "Ready | Working | 01a0f932-a824",
      "Ready | 01a0f932-a824... | 01a0f99f-0000...",
    ])
      expect(title(text, 9)).toBeUndefined()
  })

  it("is the title Novadeck's shim asks for: its state, then its thread's id", () => {
    expect(titleSetting).toBe("tui.terminal_title=['status','thread-id']")
  })
})

describe("a thread Codex just started", () => {
  const folders: string[] = []
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
  })
  const thread = "01a0f99f-0000-7000-8000-000000000000"
  // The start of its id the title shows, cut short as Codex cuts it.
  const shown = thread.slice(0, 29)
  // A Codex home whose writer locks are the threads given, each made at its time.
  const home = (threads: { readonly id: string; readonly at: number }[]): Install => {
    const folder = mkdtempSync(join(tmpdir(), "novadeck-codex-"))
    folders.push(folder)
    const locks = join(folder, "thread-writer-locks")
    mkdirSync(locks)
    for (const { id, at } of threads) {
      const file = join(locks, `${id}.lock`)
      writeFileSync(file, "")
      utimesSync(file, at / 1000, at / 1000)
    }
    return { env: { CODEX_HOME: folder }, home: folder, platform: process.platform, plugin: "" }
  }

  it("is one whose writer lock it made as the title came, held by its own process", async () => {
    const now = Date.now()
    const where = home([{ id: thread, at: now }])
    expect(await startedSession(where, shown, now, () => Promise.resolve(true), false, 0)).toBe(
      true,
    )
    // Where the platform can't tell who holds it, its time alone tells.
    expect(
      await startedSession(where, shown, now, () => Promise.resolve(undefined), false, 0),
    ).toBe(true)
    // A lock no process of the terminal's holds is another Codex's.
    expect(await startedSession(where, shown, now, () => Promise.resolve(false), false, 0)).toBe(
      false,
    )
  })

  it("is no thread without a lock, as a /side conversation, nor one locked long before, as an agent spawned earlier", async () => {
    const now = Date.now()
    expect(await startedSession(home([]), shown, now, undefined, false, 0)).toBe(false)
    expect(
      await startedSession(
        home([{ id: thread, at: now - 60_000 }]),
        shown,
        now,
        undefined,
        false,
        0,
      ),
    ).toBe(false)
  })

  it("may show its title seconds after its lock, as on a loaded machine, where an agent's rollout still tells it apart", async () => {
    const now = Date.now()
    const cleared = home([{ id: thread, at: now - 3_000 }])
    expect(await startedSession(cleared, shown, now, undefined, false, 0)).toBe(true)
    const spawned = home([{ id: thread, at: now - 3_000 }])
    rollout(spawned, { thread_source: "subagent" })
    expect(await startedSession(spawned, shown, now, undefined, false, 0)).toBe(false)
  })

  it("never confirms a start of an id too short to tell threads of one moment apart", async () => {
    const now = Date.now()
    const where = home([{ id: thread, at: now }])
    expect(
      await startedSession(where, thread.slice(0, confirmingPrefix - 1), now, undefined, false, 0),
    ).toBe(false)
    expect(
      await startedSession(where, thread.slice(0, confirmingPrefix), now, undefined, false, 0),
    ).toBe(true)
  })

  // A rollout of the thread, its first record as Codex 0.171.0 writes it (probed 2026-11-20).
  const rollout = (where: Install, meta: object) => {
    const made = new Date(Number.parseInt(thread.replaceAll("-", "").slice(0, 12), 16))
    const pad = (value: number) => String(value).padStart(2, "0")
    const day = join(
      where.home,
      "sessions",
      String(made.getFullYear()),
      pad(made.getMonth() + 1),
      pad(made.getDate()),
    )
    mkdirSync(day, { recursive: true })
    const record = { type: "session_meta", payload: { id: thread, source: "cli", ...meta } }
    const path = join(day, `rollout-2026-10-01T00-00-00-${thread}.jsonl`)
    writeFileSync(path, `${JSON.stringify(record)}\n`)
    return path
  }

  it("is no new root where its rollout says it is a /side conversation kept with the root", async () => {
    const now = Date.now()
    const side = home([{ id: thread, at: now }])
    rollout(side, {
      forked_from_id: "01a0f99e-0000-7000-8000-000000000000",
      attached_thread: true,
      thread_source: "tui_side_chat",
    })
    expect(await startedSession(side, shown, now, undefined, false, 0)).toBe(false)
    // A thread the person goes on in, as a /clear's or a /fork's, says its source is theirs.
    const forked = home([{ id: thread, at: now }])
    rollout(forked, {
      forked_from_id: "01a0f99e-0000-7000-8000-000000000000",
      thread_source: "user",
    })
    expect(await startedSession(forked, shown, now, undefined, false, 0)).toBe(true)
  })

  it("may be a new root while a turn runs, but not an agent that turn spawned", async () => {
    const now = Date.now()
    // `/new` from 0.180.0: a lock, and no rollout before its first prompt.
    const fresh = home([{ id: thread, at: now }])
    expect(await startedSession(fresh, shown, now, undefined, true, 0)).toBe(true)
    // An agent's rollout, a moment after its lock (probed 2026-12-23): any one field tells.
    for (const meta of [
      { parent_thread_id: "01a0f99e-0000-7000-8000-000000000000" },
      { thread_source: "subagent" },
      { source: { subagent: "review" } },
    ]) {
      const spawned = home([{ id: thread, at: now }])
      setTimeout(() => rollout(spawned, meta), 50)
      // eslint-disable-next-line no-await-in-loop -- Each case has its own folder and moment.
      expect(await startedSession(spawned, shown, now, undefined, true, 0)).toBe(false)
    }
  })

  it("looks again at a rollout with no first record yet while a turn runs", async () => {
    const now = Date.now()
    const where = home([{ id: thread, at: now }])
    const path = rollout(where, {})
    writeFileSync(path, "")
    setTimeout(() => rollout(where, { thread_source: "subagent" }), 50)
    expect(await startedSession(where, shown, now, undefined, true, 0)).toBe(false)
  })

  it("is a root its SessionStart may switch to only where its rollout says so", async () => {
    const start = (transcript?: string) =>
      freshRoot({
        type: "session-observed",
        agent: "codex",
        sessionId: thread,
        instance: "7",
        startedAt: 1,
        evidence: "startup",
        ...(transcript !== undefined && { transcript }),
      })
    const where = home([])
    expect(await start(rollout(where, { thread_source: "user" }))).toBe(true)
    expect(await start(rollout(where, { thread_source: "tui_side_chat" }))).toBe(false)
    const path = rollout(where, { source: { subagent: "review" } })
    expect(await start(path)).toBe(false)
    // Its first record comes a moment after the hook, or never.
    writeFileSync(path, "")
    setTimeout(() => rollout(where, { thread_source: "user" }), 50)
    expect(await start(path)).toBe(true)
    expect(await start(join(where.home, "none.jsonl"))).toBe(false)
    expect(await start()).toBe(false)
  })

  it("waits a moment for a lock made just after the title", async () => {
    const now = Date.now()
    const where = home([])
    setTimeout(
      () => writeFileSync(join(where.home, "thread-writer-locks", `${thread}.lock`), ""),
      150,
    )
    expect(await startedSession(where, shown, now, undefined, false, 2_000)).toBe(true)
  })
})

describe("Codex's title saying a turn runs", () => {
  it("tells a run state past Ready and Starting", () => {
    expect(titleWorking("Working | 01a0f932-a824...")).toBe(true)
    expect(titleWorking("Thinking | 01a0f932-a824...")).toBe(true)
    expect(titleWorking("Ready | 01a0f932-a824...")).toBe(false)
    expect(titleWorking("Starting | 01a0f932-a824...")).toBe(false)
    expect(titleWorking("my own title")).toBe(false)
  })
})

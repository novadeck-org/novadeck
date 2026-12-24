import type { SessionObserved, TelemetryObserved } from "@novadeck/harness-core/events"

import { describe, expect, it } from "../test.js"
import {
  observe,
  versionOf,
  withoutLaunch,
  withVersion,
  type Facts,
  type Sessions,
} from "./bindings.js"

const idle: Sessions = { sessions: {}, binding: null, cwd: "/home" }
const facts: Facts = {
  promptedAt: 1_000,
  shellInForeground: false,
  submitted: true,
  connected: true,
  platform: "linux",
}
const seen = (fields: Partial<SessionObserved> = {}): SessionObserved => ({
  type: "session-observed",
  agent: "claude",
  sessionId: "a",
  evidence: "startup",
  startedAt: 2_000,
  instance: null,
  ...fields,
})
const began = (since: number) => ({ since, shown: [] })
const running: Sessions = {
  sessions: { claude: { sessionId: "a", seq: 2_000, cwd: "/work" } },
  binding: { agent: "claude", sessionId: "a", instance: null },
  cwd: "/work",
}

describe("observing a harness session", () => {
  it("binds the session now holding the foreground, in its directory", () => {
    expect(observe(idle, seen({ cwd: "/work" }), facts)).toEqual({
      sessions: { claude: { sessionId: "a", seq: 2_000, cwd: "/work", knew: began(2_000) } },
      binding: { agent: "claude", sessionId: "a", instance: null },
      cwd: "/work",
    })
  })

  it("keeps a session from a hook started before the prompt without binding it", () => {
    expect(observe(idle, seen({ startedAt: 500, cwd: "/work" }), facts)).toEqual({
      sessions: { claude: { sessionId: "a", seq: 500, cwd: "/work", knew: began(500) } },
      binding: null,
      cwd: "/home",
    })
  })

  it("takes a fresh start for the bound session only as a root of the same process", () => {
    const codex: Sessions = {
      ...running,
      binding: { agent: "codex", sessionId: "a", instance: "7" },
    }
    const start = seen({ agent: "codex", sessionId: "b", instance: "7" })
    expect(observe(codex, start, facts)).toBeUndefined()
    expect(observe(codex, { ...start, root: true }, facts)?.binding?.sessionId).toBe("b")
    expect(observe(codex, { ...start, root: true, instance: "8" }, facts)).toBeUndefined()
    expect(observe(codex, { ...start, root: true, instance: null }, facts)).toBeUndefined()
  })

  it("refuses an observation older than the one it has", () => {
    const state = { ...idle, sessions: { claude: { sessionId: "b", seq: 3_000 } } }
    expect(observe(state, seen({ evidence: "native-switch" }), facts)).toBeUndefined()
  })

  it("refuses an observation while the shell itself holds the foreground", () => {
    expect(observe(idle, seen(), { ...facts, shellInForeground: true })).toBeUndefined()
  })

  it("refuses, on Windows, an observation before any line was entered since the prompt", () => {
    const windows = { ...facts, platform: "win32" as const, shellInForeground: undefined }
    expect(observe(idle, seen(), { ...windows, submitted: false })).toBeUndefined()
    expect(observe(idle, seen(), windows)?.binding).toEqual({
      agent: "claude",
      sessionId: "a",
      instance: null,
    })
  })

  it("ignores a disconnected harness, whose hook may still run", () => {
    expect(observe(idle, seen(), { ...facts, connected: false })).toBeUndefined()
  })

  it("refuses a nested fresh session while another holds the foreground", () => {
    const nested = { sessionId: "n", startedAt: 3_000 }
    expect(observe(running, seen(nested), facts)).toBeUndefined()
    expect(observe(running, seen({ ...nested, agent: "codex" }), facts)).toBeUndefined()
  })

  it("takes a switch the bound harness announced itself", () => {
    expect(
      observe(running, seen({ sessionId: "c", startedAt: 3_000, evidence: "native-switch" }), facts)
        ?.binding,
    ).toEqual({ agent: "claude", sessionId: "c", instance: null })
  })

  it("refuses a switch announced by another harness than the bound one", () => {
    const codex = { agent: "codex" as const, sessionId: "c", startedAt: 3_000 }
    expect(observe(running, seen({ ...codex, evidence: "native-switch" }), facts)).toBeUndefined()
    expect(
      observe(running, seen({ ...codex, evidence: "conversation-observed" }), facts),
    ).toBeUndefined()
  })

  it("takes the next conversation the bound harness observes, as Antigravity reports it", () => {
    const agy: Sessions = {
      sessions: { agy: { sessionId: "one", seq: 2_000 } },
      binding: { agent: "agy", sessionId: "one", instance: "40" },
      cwd: "/",
    }
    const next = seen({
      agent: "agy",
      sessionId: "two",
      startedAt: 3_000,
      evidence: "conversation-observed",
      instance: "40",
    })
    expect(observe(agy, next, facts)).toMatchObject({
      sessions: { agy: { sessionId: "two", seq: 3_000 } },
      binding: { agent: "agy", sessionId: "two", instance: "40" },
    })
    // Another Antigravity process, as one run from the agent in the foreground, does not.
    expect(observe(agy, { ...next, instance: "41" }, facts)).toBeUndefined()
    // Where the platform hides the process, its harness alone has to do.
    const hidden = { ...agy, binding: { agent: "agy" as const, sessionId: "one", instance: null } }
    expect(observe(hidden, { ...next, instance: null }, facts)?.binding?.sessionId).toBe("two")
  })

  it("takes another conversation for a subagent's while the bound agent is busy, unless named the root", () => {
    // Antigravity's subagent's hooks name its own conversation as the root's do (probed
    // 2026-10-04, 1.2.14), from the same process.
    const agy: Sessions = {
      sessions: { agy: { sessionId: "root", seq: 2_000 } },
      binding: { agent: "agy", sessionId: "root", instance: "40" },
      cwd: "/",
    }
    const subagent = seen({
      agent: "agy",
      sessionId: "child",
      startedAt: 3_000,
      evidence: "conversation-observed",
      instance: "40",
    })
    const busy = { ...facts, busy: true }
    expect(observe(agy, subagent, busy)).toBeUndefined()
    // Its status line naming another conversation the root, as after /clear, does switch.
    expect(observe(agy, { ...subagent, root: true }, busy)?.binding?.sessionId).toBe("child")
    // As does a switch announced, or the root's own conversation reporting.
    expect(observe(agy, { ...subagent, evidence: "native-switch" }, busy)).toBeDefined()
    expect(observe(agy, { ...subagent, sessionId: "root" }, busy)).toBeDefined()
  })

  it("switches to no other session on a report that can't tell its process, while the bound one is known", () => {
    // As a nested `agy -p`'s status line drawn as it exits, inside the root's turn: its hook
    // outlives it and finds no Antigravity above it. Unknown may be that nested run's.
    const agy: Sessions = {
      sessions: { agy: { sessionId: "root", seq: 2_000 } },
      binding: { agent: "agy", sessionId: "root", instance: "40" },
      cwd: "/",
    }
    const nested = seen({
      agent: "agy",
      sessionId: "nested",
      startedAt: 3_000,
      evidence: "conversation-observed",
      instance: null,
    })
    expect(observe(agy, nested, facts)).toBeUndefined()
  })

  it("refuses a switch announced by another process of the bound harness", () => {
    const bound = {
      ...running,
      binding: { agent: "claude" as const, sessionId: "a", instance: "7" },
    }
    const nested = seen({
      sessionId: "n",
      startedAt: 3_000,
      evidence: "native-switch",
      instance: "8",
    })
    expect(observe(bound, nested, facts)).toBeUndefined()
    expect(observe(bound, { ...nested, instance: "7" }, facts)?.binding).toEqual({
      agent: "claude",
      sessionId: "n",
      instance: "7",
    })
  })

  it("keeps the bound process when a report of its session can't tell which process made it", () => {
    // As Antigravity's status line drawn as it exits: its hook outlives it, and finds no
    // process of its name above it. Unknown is not another process, so the one known stays,
    // and its exit can still be told.
    const bound = { ...running, binding: { agent: "agy" as const, sessionId: "a", instance: "7" } }
    const late = seen({ agent: "agy", startedAt: 3_000, evidence: "conversation-observed" })
    expect(observe(bound, late, facts)?.binding).toEqual({
      agent: "agy",
      sessionId: "a",
      instance: "7",
    })
  })

  it("leaves a session's saved folder for its terminal's where it is the bare folder of agents' worktrees", () => {
    // As an Antigravity session's could be saved, before its decoder left that folder out.
    const root = "/home/a/.novadeck/worktrees"
    const saved: Sessions = {
      sessions: { agy: { sessionId: "a", seq: 2_000, cwd: root } },
      binding: null,
      cwd: "/work",
    }
    const again = seen({ agent: "agy", startedAt: 3_000, evidence: "conversation-observed" })
    const rooted = { ...facts, worktreesRoot: root }
    expect(observe(saved, again, rooted)?.sessions.agy?.cwd).toBe("/work")
    expect(observe(saved, { ...again, cwd: "/w/app" }, rooted)?.sessions.agy?.cwd).toBe("/w/app")
    // A folder below it, a worktree, is a session's own, as is any where no root is known.
    const below = {
      ...saved,
      sessions: { agy: { sessionId: "a", seq: 2_000, cwd: `${root}/p/g/app` } },
    }
    expect(observe(below, again, rooted)?.sessions.agy?.cwd).toBe(`${root}/p/g/app`)
    expect(observe(saved, again, facts)?.sessions.agy?.cwd).toBe(root)
  })

  it("refreshes the bound session's directory when it reports again", () => {
    expect(observe(running, seen({ startedAt: 3_000, cwd: "/elsewhere" }), facts)?.cwd).toBe(
      "/elsewhere",
    )
  })
})

describe("the launch flags a session keeps", () => {
  it("are those of the process that started it, and stay as it reports again without them", () => {
    const flags = ["--permission-mode", "plan"]
    const first = observe(idle, seen({ launch: flags }), facts)!
    expect(first.sessions.claude).toEqual({
      sessionId: "a",
      seq: 2_000,
      cwd: "/home",
      launch: flags,
      knew: began(2_000),
    })
    const later = observe(first, seen({ startedAt: 3_000 }), facts)!
    expect(later.sessions.claude).toEqual({
      sessionId: "a",
      seq: 3_000,
      cwd: "/home",
      launch: flags,
      knew: began(2_000),
    })
    // The same process reporting again says what it has.
    const changed = observe(
      first,
      seen({ startedAt: 3_000, launch: ["--permission-mode", "auto"] }),
      facts,
    )!
    expect(changed.sessions.claude?.launch).toEqual(["--permission-mode", "auto"])
  })

  it("keep what a resumed process, given back only the flags its harness forgets, doesn't tell", () => {
    const flags = ["--permission-mode", "plan", "--effort", "high", "-c", "a=1", "-c", "b=2"]
    const first = observe(idle, seen({ launch: flags }), facts)!
    const resumed = observe(
      first,
      seen({ startedAt: 3_000, launch: ["--effort", "low", "-c", "b=3"] }),
      facts,
    )!
    expect(resumed.sessions.claude?.launch).toEqual([
      "--permission-mode",
      "plan",
      "-c",
      "a=1",
      "-c",
      "b=3",
      "--effort",
      "low",
    ])
    // The flags the harness remembers stay with the session, those it forgets are gone
    // once the process doesn't tell them: it was resumed without on purpose.
    const bare = observe(first, seen({ startedAt: 3_000, launch: [] }), facts)!
    expect(bare.sessions.claude?.launch).toEqual([
      "--permission-mode",
      "plan",
      "-c",
      "a=1",
      "-c",
      "b=2",
    ])
  })

  it("lose a bypass the person resumed the session without", () => {
    const first = observe(
      idle,
      seen({
        launch: ["--dangerously-skip-permissions", "--permission-mode", "bypassPermissions"],
      }),
      facts,
    )!
    const bare = observe(first, seen({ startedAt: 3_000, launch: [] }), facts)!
    expect(bare.sessions.claude).toEqual({
      sessionId: "a",
      seq: 3_000,
      cwd: "/home",
      knew: began(2_000),
    })
    // A process that doesn't tell its flags at all leaves the session's.
    const silent = observe(first, seen({ startedAt: 3_000 }), facts)!
    expect(silent.sessions.claude?.launch).toEqual(first.sessions.claude?.launch)
  })

  it("can be forgotten for a session, so its next resume goes bare", () => {
    const first = observe(idle, seen({ launch: ["--effort", "high"] }), facts)!
    expect(withoutLaunch(first.sessions, "claude").claude).toEqual({
      sessionId: "a",
      seq: 2_000,
      cwd: "/home",
      knew: began(2_000),
    })
    expect(withoutLaunch(first.sessions, "codex")).toBe(first.sessions)
  })

  it("are none for a new session whose process didn't say, and none when it has no flags", () => {
    const first = observe(idle, seen({ launch: ["--model", "opus"] }), facts)!
    const next = observe(
      first,
      seen({ sessionId: "b", startedAt: 3_000, evidence: "native-switch" }),
      facts,
    )!
    expect(next.sessions.claude).toEqual({
      sessionId: "b",
      seq: 3_000,
      cwd: "/home",
      knew: began(3_000),
    })
    const bare = observe(idle, seen({ launch: [] }), facts)!
    expect(bare.sessions.claude).toEqual({
      sessionId: "a",
      seq: 2_000,
      cwd: "/home",
      knew: began(2_000),
    })
  })
})

describe("what a session was shown of its project's terminals", () => {
  it("begins when a session new to the terminal is first seen, and shows nothing yet", () => {
    const first = observe(idle, seen(), facts)!
    expect(first.sessions.claude?.knew).toEqual({ since: 2_000, shown: [] })
    // Another session, as after a /clear, begins on its own.
    const cleared = observe(
      first,
      seen({ sessionId: "b", startedAt: 5_000, evidence: "native-switch" }),
      facts,
    )!
    expect(cleared.sessions.claude?.knew).toEqual({ since: 5_000, shown: [] })
  })

  it("begins when a resumed session first reported, in this terminal or another", () => {
    // `/resume` back to a conversation the runner logged a report of at 800.
    const first = observe(idle, seen(), facts)!
    const resumed = observe(
      first,
      seen({ sessionId: "b", startedAt: 5_000, evidence: "native-switch" }),
      facts,
      800,
    )!
    expect(resumed.sessions.claude?.knew).toEqual({ since: 800, shown: [] })
    // A report logged after the hook that named it doesn't move its start later.
    expect(observe(idle, seen(), facts, 9_000)!.sessions.claude?.knew).toEqual({
      since: 2_000,
      shown: [],
    })
  })

  it("stays with the session as it reports again, shown terminals and all", () => {
    const shown = {
      sessions: { claude: { sessionId: "a", seq: 2_000, knew: { since: 1_000, shown: ["F"] } } },
      binding: null,
      cwd: "/work",
    }
    const later = observe(shown, seen({ startedAt: 3_000 }), facts)!
    expect(later.sessions.claude?.knew).toEqual({ since: 1_000, shown: ["F"] })
  })

  it("is not invented for a session saved without it, which began who knows when", () => {
    const old = { sessions: { claude: { sessionId: "a", seq: 2_000 } }, binding: null, cwd: "/w" }
    expect(observe(old, seen({ startedAt: 3_000 }), facts)!.sessions.claude).not.toHaveProperty(
      "knew",
    )
  })
})

describe("the harness version a binding carries", () => {
  const told = (fields: Partial<TelemetryObserved> = {}): TelemetryObserved => ({
    type: "telemetry-observed",
    agent: "claude",
    sessionId: "a",
    instance: null,
    startedAt: 2_500,
    version: "2.1.316",
    ...fields,
  })
  const binding = running.binding!

  it("is unknown until a record of the session names it", () => {
    expect(versionOf(binding)).toBeNull()
    expect(versionOf(null)).toBeNull()
    expect(versionOf(withVersion(binding, told()))).toBe("2.1.316")
  })

  it("changes when a newer release writes the session, and not when the record names none", () => {
    const known = withVersion(binding, told())
    expect(withVersion(known, told({ version: "2.1.320" })).version).toBe("2.1.320")
    const { version: _, ...silent } = told()
    expect(withVersion(known, silent)).toBe(known)
    expect(withVersion(known, told())).toBe(known)
  })

  it("is taken only from a record of the bound session, and of its process where both tell", () => {
    expect(withVersion(binding, told({ sessionId: "b" }))).toBe(binding)
    expect(withVersion(binding, told({ agent: "codex" }))).toBe(binding)
    const process = { ...binding, instance: "7" }
    expect(withVersion(process, told({ instance: "8" }))).toBe(process)
    expect(withVersion(process, told({ instance: "7" })).version).toBe("2.1.316")
    expect(withVersion(process, told({ instance: null })).version).toBe("2.1.316")
  })

  it("takes the running release over the one that created the session, which never replaces it", () => {
    const created = withVersion(binding, told({ version: "0.165.0", created: true }))
    expect(created).toMatchObject({ version: "0.165.0", created: true })
    const live = withVersion(created, told({ version: "0.166.0" }))
    expect(live.version).toBe("0.166.0")
    expect(live).not.toHaveProperty("created")
    expect(withVersion(live, told({ version: "0.165.0", created: true }))).toBe(live)
    expect(withVersion(created, told({ version: "0.164.0", created: true })).version).toBe(
      "0.164.0",
    )
  })

  it("stays as the same session reports again, and is unknown for another session", () => {
    const known = { ...running, binding: { ...binding, version: "2.1.316" } }
    expect(observe(known, seen({ startedAt: 3_000 }), facts)?.binding?.version).toBe("2.1.316")
    const next = observe(
      known,
      seen({ sessionId: "b", startedAt: 3_000, evidence: "native-switch" }),
      facts,
    )
    expect(next?.binding).toEqual({ agent: "claude", sessionId: "b", instance: null })
  })
})

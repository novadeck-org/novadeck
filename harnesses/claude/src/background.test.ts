import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { claudeBackground, parseParked } from "./background.js"

// As Claude Code 2.1.358 wrote it for a terminal's first process after ← (probed 2026-12-29),
// its paths shortened.
const recorded = {
  pid: 383172,
  sessionId: "587a904c-78a0-4d8d-bcaa-3f0244234092",
  cwd: "/work/project",
  startedAt: 1798546591218,
  procStart: "24311381",
  version: "2.1.358",
  peerProtocol: 1,
  peerFeatures: ["notify_idle", "reply_across_default_dirs", "artifact_yield"],
  kind: "interactive",
  entrypoint: "cli",
  pidDomain: "linux:6ec54479431c4dd794da5e02e1f76b3c:pid:[4026531836]",
  asksForConvertedSkills: null,
  name: "project-c2",
  nameSource: "derived",
  nameSince: 1798546591218,
  status: "idle",
  updatedAt: 1798546594309,
  statusUpdatedAt: 1798546593444,
  promptedAt: 1798546592703,
  parkedJobId: "ea447efb",
}
const next = "ea447efb-1f0a-4a55-9f3c-0f6a5b1c2d3e"
const session = { pid: "383172", sessionId: recorded.sessionId }

let home: string | undefined
afterEach(() => {
  if (home) rmSync(home, { recursive: true, force: true })
  home = undefined
})

/** A configuration folder with the process's session file, and the moved session's folder. */
const kept = (more: Record<string, unknown> = {}): string => {
  home = mkdtempSync(join(tmpdir(), "claude-home-"))
  mkdirSync(join(home, "sessions"))
  writeFileSync(join(home, "sessions", "383172.json"), JSON.stringify({ ...recorded, ...more }))
  return join(home, "jobs", "ea447efb")
}

describe("where Claude Code's ← moved a terminal's conversation", () => {
  it("is what its first process's session file names, by that process's pid and start", async () => {
    await expect(claudeBackground.parked(kept(), session, next)).resolves.toEqual({
      pid: 383172,
      start: "24311381",
    })
  })

  it("is told by no file of another process, session or job, nor one of another shape", async () => {
    for (const more of [
      { pid: 1 },
      { sessionId: "another" },
      { parkedJobId: "ffffffff" },
      { parkedJobId: undefined },
      { procStart: undefined },
    ])
      // eslint-disable-next-line no-await-in-loop -- Each one's folder is made anew.
      await expect(claudeBackground.parked(kept(more), session, next)).resolves.toBeUndefined()
    expect(parseParked("{")).toBeUndefined()
    expect(parseParked("null")).toBeUndefined()
  })

  it("is not asked for a run nested in the session, nor a job kept anywhere else", async () => {
    const job = kept()
    const { parked } = claudeBackground
    await expect(parked(job, session, recorded.sessionId)).resolves.toBeUndefined()
    await expect(parked(join(home!, "ea447efb"), session, next)).resolves.toBeUndefined()
    await expect(parked(job, { ...session, pid: "../383172" }, next)).resolves.toBeUndefined()
  })
})

describe("where a terminal's session went on", () => {
  it("is told by its own process's file, found from its transcript or a job's folder", async () => {
    const job = kept()
    const { parkedJobId } = recorded
    const transcript = join(home!, "projects", "-work", `${session.sessionId}.jsonl`)
    const { moved } = claudeBackground
    await expect(moved(transcript, session)).resolves.toBe(parkedJobId)
    await expect(moved(job, session)).resolves.toBe(parkedJobId)
    await expect(moved(transcript, { ...session, sessionId: "another" })).resolves.toBeUndefined()
    await expect(moved("/nowhere", session)).resolves.toBeUndefined()
  })
})

describe("a session Claude Code's service may still run", () => {
  it("is named by the session file of the process it runs as, by its job", async () => {
    const { running, attach } = claudeBackground
    const job = kept()
    await expect(running(job)).resolves.toBeUndefined()
    writeFileSync(
      join(home!, "sessions", "537919.json"),
      JSON.stringify({ pid: 537919, kind: "bg", jobId: "ea447efb", procStart: "24514902" }),
    )
    await expect(running(job)).resolves.toEqual({ pid: 537919, start: "24514902" })
    await expect(running(join(home!, "jobs", "ffffffff"))).resolves.toBeUndefined()
    await expect(running("/nowhere/jobs/ea447efb")).resolves.toBeUndefined()
    expect(attach(job)).toEqual(["claude", "attach", "ea447efb"])
  })
})

describe("a hook's answer that has Claude Code mark its terminal", () => {
  it("adds the sequence to what the hook says, and changes nothing else of it", () => {
    expect(JSON.parse(claudeBackground.showing("", "mark"))).toEqual({ terminalSequence: "mark" })
    const said = { hookSpecificOutput: { additionalContext: "Hello." } }
    expect(JSON.parse(claudeBackground.showing(JSON.stringify(said), "mark"))).toEqual({
      ...said,
      terminalSequence: "mark",
    })
    expect(claudeBackground.showing("plain words", "mark")).toBe("plain words")
  })
})

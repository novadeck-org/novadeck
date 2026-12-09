import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { ServerState } from "@novadeck/protocol"
import { afterEach, vi } from "vitest"

import { describe, expect, it } from "../test.js"
import { ServerUpdates, type Ran, type ServerInstall } from "./updates.js"

const folders: string[] = []
const updates: ServerUpdates[] = []
afterEach(() => {
  for (const each of updates.splice(0)) each.close()
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

type Call = { readonly args: readonly string[]; readonly env: Readonly<Record<string, string>> }

/**
 * A server install at 1.2.3 whose command answers as `answers` says: `--check` with the newest
 * release (or a failure), `--detached` with exit 0 (or as given). Every call is recorded.
 */
const rig = ({
  version = "1.2.3",
  service = true,
  check = { code: 0, stdout: "installed=1.2.3\nchannel=stable\nnewest=1.3.0\n", stderr: "" },
  detached = { code: 0, stdout: "", stderr: "" },
  running = { code: 3, stdout: "", stderr: "" },
}: {
  version?: string
  service?: boolean
  check?: Ran
  detached?: Ran
  running?: Ran
} = {}) => {
  const home = mkdtempSync(join(tmpdir(), "novadeck-server-update-"))
  folders.push(home)
  const install: ServerInstall = { home, command: "/nowhere/novadeck-server", service, version }
  const calls: Call[] = []
  let clock = 1_000_000_000_000
  const answers = { check, detached, running }
  const server = new ServerUpdates(install, {
    run: (args, env) => {
      calls.push({ args, env })
      return Promise.resolve(
        args.includes("--check")
          ? answers.check
          : args.includes("--running")
            ? answers.running
            : answers.detached,
      )
    },
    now: () => clock,
    followMs: 5,
    stalledMs: 60_000,
  })
  updates.push(server)
  return {
    home,
    server,
    calls,
    answers,
    status: join(home, "update"),
    later: (ms: number) => (clock += ms),
    at: () => clock,
    /** Writes the update's status file as the installer does, `at` in seconds. */
    report: (lines: Record<string, string>) =>
      writeFileSync(
        join(home, "update"),
        Object.entries({ at: String(Math.floor(clock / 1000)), ...lines })
          .map(([key, value]) => `${key}=${value}\n`)
          .join(""),
      ),
  }
}

/** The states `watch` yields, as they come. */
const watching = (server: ServerUpdates) => {
  const seen: ServerState[] = []
  const stop = new AbortController()
  void (async () => {
    for await (const state of server.watch(stop.signal)) seen.push(state)
  })()
  return { seen, stop: () => stop.abort() }
}

describe("ServerUpdates", () => {
  it("says what it runs and its channel, with no newest before the first check", () => {
    const { home, server } = rig()
    writeFileSync(join(home, "channel"), "prerelease\n")
    const fresh = new ServerUpdates({ home, command: "x", service: true, version: "1.2.3" })
    updates.push(fresh)

    expect(server.state()).toMatchObject({
      version: "1.2.3",
      channel: "stable",
      blocked: null,
      newest: null,
      available: false,
      update: { phase: "idle" },
    })
    expect(server.state().last).toBeUndefined()
    expect(fresh.state().channel).toBe("prerelease")
  })

  it("checks for the newest release when it starts, and says when one is newer", async () => {
    const { server, calls, at } = rig()

    server.start()
    await vi.waitFor(() => expect(server.state().newest).not.toBeNull())

    expect(calls[0]?.args).toEqual(["update", "--check"])
    expect(server.state()).toMatchObject({
      newest: { version: "1.3.0", checkedAt: at() },
      available: true,
    })
  })

  it("checks at most hourly, and a forced check at most once a minute", async () => {
    const { server, calls, later } = rig()

    await server.check(false)
    await server.check(false)
    await server.check(true)
    later(61_000)
    await server.check(true)
    later(3_600_000)
    await server.check(false)

    expect(calls.filter((call) => call.args.includes("--check"))).toHaveLength(3)
  })

  it("says why a check found nothing: GitHub out of reach, in the installer's words", async () => {
    const { server } = rig({
      check: {
        code: 1,
        stdout: "installed=1.2.3\nchannel=stable\nfailed=unreachable\n",
        stderr:
          "\n    \u001b[91m\u001b[1m✗ flatlined\u001b[0m — could not download https://github.com/x, so GitHub can't be reached; staying on 1.2.3.\n\n",
      },
    })

    const state = await server.check(true)

    expect(state.available).toBe(false)
    expect(state.newest).toMatchObject({
      version: null,
      failed: {
        reason: "unreachable",
        words:
          "Could not download https://github.com/x, so GitHub can't be reached; staying on 1.2.3.",
      },
    })
  })

  it("refuses an update where the server doesn't run as its service", async () => {
    const { server, calls } = rig({ service: false })

    expect(server.state().blocked).toBe("no-service")
    expect(await server.startUpdate()).toMatchObject({ ok: false, refused: "no-service" })
    expect(calls).toEqual([])
  })

  it("refuses an update when nothing is newer, on a fresh look", async () => {
    const { server, calls } = rig({
      check: { code: 0, stdout: "channel=stable\nnewest=1.2.3\n", stderr: "" },
    })

    expect(await server.startUpdate()).toEqual({
      ok: false,
      refused: "up-to-date",
      words: "1.2.3 is the newest on the stable channel.",
    })
    expect(calls.map((call) => call.args)).toEqual([["update", "--check"]])
  })

  it("refuses an update as its check failed: the channel's newest without the server", async () => {
    const { server } = rig({
      check: {
        code: 1,
        stdout: "failed=no-server\n",
        stderr:
          "✗ flatlined — the newest stable release shipped without the server; staying on 1.2.3.",
      },
    })

    expect(await server.startUpdate()).toMatchObject({
      ok: false,
      refused: "no-server",
      words: "The newest stable release shipped without the server; staying on 1.2.3.",
    })
  })

  it("starts the update apart from itself, naming its own version and the status file", async () => {
    const { server, calls, status } = rig()

    expect(await server.startUpdate()).toEqual({ ok: true })

    expect(calls.map((call) => call.args)).toEqual([
      ["update", "--check"],
      ["update", "--running"],
      ["update", "--detached"],
    ])
    const started = calls.find((call) => call.args.includes("--detached"))
    expect(started).toEqual({
      args: ["update", "--detached"],
      env: { NOVADECK_UPDATE_STATUS: status, NOVADECK_UPDATE_FROM: "1.2.3" },
    })
    expect(server.state().update).toMatchObject({ phase: "starting", to: "1.3.0" })
    // Written before the update starts, so an ending left from before isn't read as its own.
    expect(readFileSync(status, "utf8")).toContain("phase=starting\n")
  })

  it("follows an update's steps live, and a failure before the restart ends it in words", async () => {
    const { server, report } = rig()
    const { seen, stop } = watching(server)
    await server.startUpdate()

    report({ phase: "downloading", from: "1.2.3", to: "1.3.0" })
    await vi.waitFor(() => expect(server.state().update.phase).toBe("downloading"))
    report({ phase: "verifying", from: "1.2.3", to: "1.3.0" })
    await vi.waitFor(() => expect(server.state().update.phase).toBe("verifying"))
    report({
      phase: "failed",
      from: "1.2.3",
      to: "1.3.0",
      words: "novadeck-server-1.3.0-linux-x64.tar.gz does not match its checksum in SHA256SUMS",
    })
    await vi.waitFor(() => expect(server.state().update.phase).toBe("failed"))
    stop()

    expect(server.state().update.words).toContain("does not match its checksum")
    expect(server.state().last).toMatchObject({
      from: "1.2.3",
      to: "1.3.0",
      ok: false,
      words: "novadeck-server-1.3.0-linux-x64.tar.gz does not match its checksum in SHA256SUMS",
    })
    await vi.waitFor(() =>
      expect(
        // The check's answer is a change of its own, in the same phase.
        seen.map((state) => state.update.phase).filter((phase, at, all) => phase !== all[at - 1]),
      ).toEqual(["idle", "starting", "downloading", "verifying", "failed"]),
    )
  })

  it("refuses a second update while one runs", async () => {
    const { server } = rig()
    await server.startUpdate()

    expect(await server.startUpdate()).toMatchObject({ ok: false, refused: "updating" })
  })

  it("says an update that didn't start, and leaves the status file as it was", async () => {
    const { server, answers, report, status } = rig()
    report({ phase: "done", from: "1.2.0", to: "1.2.3" })
    const before = readFileSync(status, "utf8")
    answers.detached = { code: 1, stdout: "", stderr: "Failed to connect to bus: No medium found" }

    expect(await server.startUpdate()).toEqual({
      ok: false,
      refused: "other",
      words: "Failed to connect to bus: No medium found",
    })
    expect(server.state().update.phase).toBe("idle")
    expect(readFileSync(status, "utf8")).toBe(before)
  })

  it("leaves no status file of its own behind an update that didn't start", async () => {
    const { server, answers, status } = rig()
    answers.detached = {
      code: 3,
      stdout: "",
      stderr: "novadeck-server: an update needs systemd-run",
    }

    expect(await server.startUpdate()).toMatchObject({ ok: false, refused: "no-service" })
    expect(() => readFileSync(status)).toThrow()
  })

  it("refuses, and follows again, an update that runs apart already", async () => {
    const { server, answers, report, calls } = rig()
    report({ phase: "downloading", from: "1.2.3", to: "1.3.0" })
    answers.running = { code: 0, stdout: "", stderr: "" }

    expect(await server.startUpdate()).toMatchObject({ ok: false, refused: "updating" })
    expect(calls.some((call) => call.args.includes("--detached"))).toBe(false)
    await vi.waitFor(() => expect(server.state().update.phase).toBe("downloading"))
  })

  it("reads systemd's own words for a unit of that name already there as an update running", async () => {
    const { server, answers, report, status } = rig()
    answers.detached = {
      code: 1,
      stdout: "",
      stderr:
        "Failed to start transient service unit: Unit novadeck-server-update.service was already loaded or has a fragment file.",
    }
    report({ phase: "installing", from: "1.2.3", to: "1.3.0" })
    const live = readFileSync(status, "utf8")

    expect(await server.startUpdate()).toMatchObject({ ok: false, refused: "updating" })
    // The running one's status stays its own.
    expect(readFileSync(status, "utf8")).toBe(live)
  })

  it("after the restart, reads how the update ended from the runner before it", () => {
    const { home, report } = rig({ version: "1.3.0" })
    report({ phase: "done", from: "1.2.3", to: "1.3.0", words: "The server runs 1.3.0." })
    const after = new ServerUpdates(
      { home, command: "x", service: true, version: "1.3.0" },
      {
        run: () => Promise.resolve({ code: 0, stdout: "newest=1.3.0\n", stderr: "" }),
      },
    )
    updates.push(after)

    after.start()

    expect(after.state().update.phase).toBe("idle")
    expect(after.state().last).toMatchObject({ from: "1.2.3", to: "1.3.0", ok: true })
    expect(after.state().last?.words).toBeUndefined()
  })

  it("after a restart, keeps an earlier failure as the last update's, not as one going on", () => {
    const { home, report } = rig()
    report({ phase: "failed", from: "1.2.0", to: "1.2.3", words: "It broke." })
    const after = new ServerUpdates(
      { home, command: "x", service: true, version: "1.2.3" },
      { run: () => Promise.resolve({ code: 0, stdout: "newest=1.2.3\n", stderr: "" }) },
    )
    updates.push(after)

    after.start()

    expect(after.state().update.phase).toBe("idle")
    expect(after.state().last).toMatchObject({ ok: false, words: "It broke." })
  })

  it("checks hourly, though a check's time stamps it a little after its tick", async () => {
    const { server, calls, later } = rig()
    await server.check(false)
    later(3_600_000 - 2_000)

    await server.check(false)

    expect(calls.filter((call) => call.args.includes("--check"))).toHaveLength(2)
  })

  it("after the restart, follows the update to its last word", async () => {
    const { home, report } = rig({ version: "1.3.0" })
    report({ phase: "restarting", from: "1.2.3", to: "1.3.0" })
    const after = new ServerUpdates(
      { home, command: "x", service: true, version: "1.3.0" },
      {
        run: () => Promise.resolve({ code: 0, stdout: "newest=1.3.0\n", stderr: "" }),
        followMs: 5,
      },
    )
    updates.push(after)

    after.start()
    expect(after.state().update.phase).toBe("restarting")
    report({ phase: "done", from: "1.2.3", to: "1.3.0" })

    await vi.waitFor(() => expect(after.state().last).toMatchObject({ to: "1.3.0", ok: true }))
    expect(after.state().update.phase).toBe("idle")
  })

  it("keeps following a slow step while its unit still runs", async () => {
    const { server, report, later, answers } = rig()
    await server.startUpdate()
    report({ phase: "downloading", from: "1.2.3", to: "1.3.0" })
    answers.running = { code: 0, stdout: "", stderr: "" }
    later(61_000)
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(server.state().update.phase).toBe("downloading")
    report({ phase: "done", from: "1.2.3", to: "1.3.0" })
    await vi.waitFor(() => expect(server.state().last).toMatchObject({ ok: true }))
  })

  it("counts an update with no step for too long as stopped, unless its release runs", async () => {
    const { server, report, later } = rig()
    await server.startUpdate()
    report({ phase: "installing", from: "1.2.3", to: "1.3.0" })
    later(61_000)

    await vi.waitFor(() => expect(server.state().update.phase).toBe("failed"))
    expect(server.state().last).toMatchObject({ ok: false })
    expect(server.state().last?.words).toContain("stopped while installing")
  })

  it("counts an update with nothing found newer as ok, to the release it runs", async () => {
    const { server, report } = rig()
    await server.startUpdate()
    report({ phase: "current", from: "1.2.3", words: "1.2.3 is the newest on the stable channel." })

    await vi.waitFor(() => expect(server.state().last).toMatchObject({ to: "1.2.3", ok: true }))
  })
})

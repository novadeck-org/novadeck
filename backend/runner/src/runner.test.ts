import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { compatibility } from "@novadeck/protocol"
import { vi } from "vitest"

import { createRunner } from "./index.js"
import { Murmur } from "./murmur/service.js"
import { readRunnerFile, RunnerLockedError, runnerFileName, takeRunnerLock } from "./runner-lock.js"
import { listenRunner } from "./server.js"
import { describe, expect, it } from "./test.js"
import { ptyOptions } from "./testing/pty.js"
import { Voice } from "./voice/service.js"
import { WorkspaceStore } from "./workspaces/store.js"

describe("a runner that can't be built", () => {
  it("ends what it started and closes its store", async ({ resources }) => {
    const root = mkdtempSync(join(tmpdir(), "novadeck-runner-"))
    resources.defer(() => rmSync(root, { recursive: true, force: true }))
    const closes = [
      vi.spyOn(Voice.prototype, "close"),
      vi.spyOn(Murmur.prototype, "close"),
      vi.spyOn(WorkspaceStore.prototype, "close"),
    ]
    resources.defer(() => closes.forEach((spy) => spy.mockRestore()))
    expect(() =>
      createRunner({
        database: join(root, "workspace.sqlite"),
        terminals: { maxRetained: 0 },
        // No login shell, and no home but the scratch one.
        agents: { login: false, home: root, env: { PATH: process.env.PATH, HOME: root } },
      }),
    ).toThrow(RangeError)
    await vi.waitFor(() => {
      for (const spy of closes) expect(spy).toHaveBeenCalledOnce()
    })
    // Its folder is free again.
    takeRunnerLock(root, { waitMs: 0 }).release()
  })
})

describe("a runner over a database file", () => {
  it("holds its folder, says who it is there, and lets go once closed", async ({ resources }) => {
    const root = mkdtempSync(join(tmpdir(), "novadeck-runner-"))
    resources.defer(() => rmSync(root, { recursive: true, force: true }))
    const options = {
      database: join(root, "workspace.sqlite"),
      version: "1.2.3",
      lockWaitMs: 0,
      terminals: { ...ptyOptions },
      agents: { login: false, home: root, env: { PATH: process.env.PATH, HOME: root } },
    }
    const runner = createRunner(options)
    let closed = false
    resources.defer(async () => {
      if (!closed) await runner.close()
    })
    expect(runner.id).toEqual(expect.any(String))
    expect(readRunnerFile(root)).toEqual({
      pid: process.pid,
      port: null,
      version: "1.2.3",
      revision: compatibility.revision,
      id: runner.id,
    })

    // A second runner on the same folder, as a second app or server would start, is refused
    // before it opens the database.
    expect(() => createRunner({ ...options, database: join(root, "other.sqlite") })).toThrow(
      RunnerLockedError,
    )
    expect(existsSync(join(root, "other.sqlite"))).toBe(false)

    // Its listener's port, once it has one.
    const server = await listenRunner(runner, { port: 0, token: "a".repeat(32) })
    expect(readRunnerFile(root)?.port).toBe(Number(new URL(server.origin).port))

    await server.close()
    closed = true
    expect(existsSync(join(root, runnerFileName))).toBe(false)
    expect(readRunnerFile(root)).toBeUndefined()
    // The next start holds it.
    await createRunner(options).close()
  })
})

describe("a runner started on a workspace from before agent worktrees left Experimental", () => {
  it("turns them on once, and keeps an off the person chooses after", async ({ resources }) => {
    const root = mkdtempSync(join(tmpdir(), "novadeck-runner-"))
    resources.defer(() => rmSync(root, { recursive: true, force: true }))
    const database = join(root, "workspace.sqlite")
    const options = {
      database,
      terminals: { ...ptyOptions },
      // No login shell, and no home but the scratch one.
      agents: { login: false, home: root, env: { PATH: process.env.PATH, HOME: root } },
    }
    const saved = (): boolean => {
      const store = new WorkspaceStore(database)
      try {
        return store.settings.runner().worktrees
      } finally {
        store.close()
      }
    }
    // A stable launch saved them off.
    const earlier = new WorkspaceStore(database)
    earlier.settings.saveRunner({ worktrees: false })
    earlier.close()

    await createRunner(options).close()
    expect(saved()).toBe(true)

    const chosen = new WorkspaceStore(database)
    chosen.settings.saveRunner({ worktrees: false })
    chosen.close()
    await createRunner(options).close()
    expect(saved()).toBe(false)
  })
})

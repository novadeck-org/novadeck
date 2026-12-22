import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import { z } from "zod"

import { describe, expect, it } from "../test.js"
import { WorkspaceStore } from "./store.js"

describe("the agent worktrees switch", () => {
  it("reads on until the person turns it off", ({ resources }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    expect(store.settings.runner().worktrees).toBe(true)
    store.settings.saveRunner({ worktrees: false })
    expect(store.settings.runner().worktrees).toBe(false)
    store.settings.saveRunner({ worktrees: true })
    expect(store.settings.runner().worktrees).toBe(true)
  })

  it("is carried on once, as a stable build saved it off at every launch while Experimental", ({
    resources,
  }) => {
    const stable = new WorkspaceStore()
    resources.defer(() => stable.close())
    stable.settings.saveRunner({ worktrees: false })
    stable.settings.carryWorktreesSwitch()
    expect(stable.settings.runner().worktrees).toBe(true)

    const experimental = new WorkspaceStore()
    resources.defer(() => experimental.close())
    experimental.settings.saveRunner({ worktrees: true })
    experimental.settings.carryWorktreesSwitch()
    expect(experimental.settings.runner().worktrees).toBe(true)
  })

  it("keeps an off the person chooses after the carry, across launches", ({ resources }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    store.settings.carryWorktreesSwitch()
    store.settings.saveRunner({ worktrees: false })
    store.settings.carryWorktreesSwitch()
    expect(store.settings.runner().worktrees).toBe(false)
  })
})

describe("the keep main current switch", () => {
  it("reads on until the person turns it off, apart from the worktrees switch, and is kept across launches", ({
    resources,
  }) => {
    const directory = mkdtempSync(join(tmpdir(), "novadeck-keep-"))
    resources.defer(() => rmSync(directory, { recursive: true, force: true, maxRetries: 5 }))
    const path = join(directory, "keep.db")
    const store = new WorkspaceStore(path)
    resources.defer(() => store.close())
    expect(store.settings.runner()).toMatchObject({ keepMain: true, worktrees: true })
    store.settings.saveRunner({ keepMain: false })
    expect(store.settings.runner()).toMatchObject({ keepMain: false, worktrees: true })
    store.settings.saveRunner({ worktrees: false })
    store.settings.saveRunner({ keepMain: true })
    expect(store.settings.runner()).toMatchObject({ keepMain: true, worktrees: false })
    store.settings.saveRunner({ keepMain: false })
    store.close()
    const reopened = new WorkspaceStore(path)
    resources.defer(() => reopened.close())
    expect(reopened.settings.runner().keepMain).toBe(false)
  })
})

describe("the runner's id", () => {
  it("is minted once and kept, across launches of the same workspace", ({ resources }) => {
    const folder = mkdtempSync(join(tmpdir(), "novadeck-runner-id-"))
    resources.defer(() => rmSync(folder, { recursive: true, force: true }))
    const database = join(folder, "workspace.sqlite")
    const first = new WorkspaceStore(database)
    const id = first.settings.runnerId()
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(first.settings.runnerId()).toBe(id)
    first.close()
    const again = new WorkspaceStore(database)
    resources.defer(() => again.close())
    expect(again.settings.runnerId()).toBe(id)
  })

  it("is minted again where what is kept isn't a UUID the handshake takes", ({ resources }) => {
    const folder = mkdtempSync(join(tmpdir(), "novadeck-runner-id-"))
    resources.defer(() => rmSync(folder, { recursive: true, force: true }))
    const database = join(folder, "workspace.sqlite")
    new WorkspaceStore(database).close()
    // A version digit of 0, which a loose pattern takes and the handshake's `z.uuid()` doesn't.
    const kept = "123e4567-e89b-02d3-a456-426614174000"
    const raw = new DatabaseSync(database)
    raw.prepare("INSERT INTO settings (key, value) VALUES ('identity.id', ?)").run(kept)
    raw.close()
    const store = new WorkspaceStore(database)
    resources.defer(() => store.close())
    const id = store.settings.runnerId()
    expect(id).not.toBe(kept)
    expect(z.uuid().safeParse(id).success).toBe(true)
    expect(store.settings.runnerId()).toBe(id)
  })

  it("differs from another workspace's", ({ resources }) => {
    const one = new WorkspaceStore()
    const other = new WorkspaceStore()
    resources.defer(() => one.close())
    resources.defer(() => other.close())
    expect(one.settings.runnerId()).not.toBe(other.settings.runnerId())
  })

  it("stays out of the settings a UI reads", ({ resources }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    const before = store.settings.runner()
    const id = store.settings.runnerId()
    expect(store.settings.runner()).toEqual(before)
    expect(Object.values(store.settings.runner())).not.toContain(id)
  })
})

describe("when a runner last ran", () => {
  it("is unknown until one says, then the last time it said", ({ resources }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    expect(store.settings.aliveAt()).toBeNull()
    store.settings.markAlive(1_000)
    store.settings.markAlive(2_000)
    expect(store.settings.aliveAt()).toBe(2_000)
  })
})

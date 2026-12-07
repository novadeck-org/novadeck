import { existsSync, mkdtempSync, readdirSync, readlinkSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import { describe, expect, it } from "../test.js"
import { queries } from "./queries.js"
import { WorkspaceStore } from "./store.js"

/** The files under `folder` this process holds open, where Linux lists them. */
const heldUnder = (folder: string): string[] =>
  readdirSync("/proc/self/fd").flatMap((fd) => {
    try {
      const target = readlinkSync(`/proc/self/fd/${fd}`)
      return target.startsWith(folder) ? [target] : []
    } catch {
      return []
    }
  })

describe("the store's queries", () => {
  it("binds each value in its place, and runs one query again from what it kept", () => {
    const database = new DatabaseSync(":memory:")
    try {
      database.exec("CREATE TABLE t (k TEXT PRIMARY KEY, v INTEGER)")
      const sql = queries(database)
      const put = (k: string, v: number) => sql.run`INSERT INTO t (k, v) VALUES (${k}, ${v})`
      expect(put("a", 1).changes).toBe(1)
      expect(put("b", 2).changes).toBe(1)
      expect(sql.get`SELECT v FROM t WHERE k = ${"b"}`).toEqual({ v: 2 })
      expect(sql.get`SELECT v FROM t WHERE k = ${"c"}`).toBeUndefined()
      expect(sql.all`SELECT k FROM t WHERE v >= ${1} ORDER BY k`).toEqual([{ k: "a" }, { k: "b" }])
    } finally {
      database.close()
    }
  })

  // On Node 24, the Node the runner ships on, a node:sqlite tag store's statements kept the
  // database open after close: on Windows its files couldn't be removed.
  it("lets go of the database's files when the store closes", () => {
    const folder = mkdtempSync(join(tmpdir(), "novadeck-queries-"))
    try {
      const store = new WorkspaceStore(join(folder, "workspace.sqlite"))
      store.settings.saveRunner({ worktrees: false })
      expect(store.settings.runner().worktrees).toBe(false)
      store.projects()
      store.close()
      if (existsSync("/proc/self/fd")) expect(heldUnder(folder)).toEqual([])
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
})

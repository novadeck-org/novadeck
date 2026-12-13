import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import { describe, expect, it } from "../test.js"
import { PoolJournal } from "../tunnel/journal.js"
import { WorkspaceStore } from "./store.js"

const disk = () => {
  const folder = mkdtempSync(join(tmpdir(), "novadeck-durable-"))
  const path = join(folder, "workspace.sqlite")
  const store = new WorkspaceStore(path)
  const sql = store.queries
  const journal = new PoolJournal(sql)
  const mode = () => sql.get`PRAGMA synchronous`?.synchronous
  const put = (key: string) => sql.run`INSERT INTO settings (key, value) VALUES (${key}, ${key})`
  const has = (key: string) => sql.get`SELECT value FROM settings WHERE key = ${key}` !== undefined
  return {
    path,
    store,
    sql,
    journal,
    mode,
    put,
    has,
    close: () => {
      store.close()
      rmSync(folder, { recursive: true, force: true })
    },
  }
}

describe("durable pool commits on a real workspace", () => {
  it("syncs the outer commit before effects, preserving nested savepoints and NORMAL writes", () => {
    const db = disk()
    try {
      expect(db.sql.get`PRAGMA journal_mode`?.journal_mode).toBe("wal")
      expect(db.mode()).toBe(1)
      const effects: string[] = []
      expect(
        db.journal.atomic(() => {
          expect(db.mode()).toBe(2)
          db.put("outer")
          db.journal.afterCommit(() => {
            expect(db.mode()).toBe(1)
            const reader = new DatabaseSync(db.path, { readOnly: true })
            try {
              expect(
                reader.prepare("SELECT value FROM settings WHERE key = ?").get("inner"),
              ).toEqual({ value: "inner" })
            } finally {
              reader.close()
            }
            effects.push("outer")
          })
          db.journal.atomic(() => {
            expect(db.mode()).toBe(2)
            db.put("inner")
            db.journal.afterCommit(() => effects.push("inner"))
          })
          expect(effects).toEqual([])
          expect(db.mode()).toBe(2)
          return 42
        }),
      ).toBe(42)
      expect(effects).toEqual(["outer", "inner"])
      expect(db.mode()).toBe(1)
      db.put("normal")
      expect(db.has("normal")).toBe(true)
    } finally {
      db.close()
    }
  })

  it("rolls back a nested failure independently and restores NORMAL on outer rollback", () => {
    const db = disk()
    try {
      const effect = () => {
        throw new Error("rolled-back effects must not run")
      }
      db.journal.atomic(() => {
        db.put("kept")
        expect(() =>
          db.journal.atomic(() => {
            db.put("inner-failed")
            db.journal.afterCommit(effect)
            throw new Error("inner")
          }),
        ).toThrow("inner")
        expect(db.mode()).toBe(2)
      })
      expect(db.has("kept")).toBe(true)
      expect(db.has("inner-failed")).toBe(false)
      expect(() =>
        db.journal.atomic(() => {
          db.put("outer-failed")
          db.journal.afterCommit(effect)
          throw new Error("outer")
        }),
      ).toThrow("outer")
      expect(db.mode()).toBe(1)
      expect(db.has("outer-failed")).toBe(false)
      expect(() => db.journal.atomic(() => Promise.resolve())).toThrow("must be synchronous")
      expect(db.mode()).toBe(1)
    } finally {
      db.close()
    }
  })

  it("rejects external transactions before any write or effect can claim durability", () => {
    const db = disk()
    try {
      void db.sql.run`SAVEPOINT external`
      let ran = false
      expect(() =>
        db.journal.atomic(() => {
          ran = true
          db.put("unsafe")
        }),
      ).toThrow("must be the outer transaction")
      expect(ran).toBe(false)
      expect(db.mode()).toBe(1)
      void db.sql.run`RELEASE external`
      expect(db.has("unsafe")).toBe(false)
      db.journal.atomic(() => db.put("safe"))
      expect(db.has("safe")).toBe(true)
    } finally {
      db.close()
    }
  })

  it("preserves stronger sync settings and commits even when a post-commit effect throws", () => {
    const db = disk()
    try {
      void db.sql.run`PRAGMA synchronous = EXTRA`
      expect(() =>
        db.journal.atomic(() => {
          expect(db.mode()).toBe(3)
          db.put("committed")
          db.journal.afterCommit(() => {
            throw new Error("effect")
          })
        }),
      ).toThrow("Pool effects failed after commit")
      expect(db.mode()).toBe(3)
      expect(db.has("committed")).toBe(true)
      void db.sql.run`PRAGMA synchronous = NORMAL`
      db.journal.atomic(() => db.put("next"))
      expect(db.mode()).toBe(1)
    } finally {
      db.close()
    }
  })
})

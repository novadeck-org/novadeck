import { createHash, randomBytes, randomUUID } from "node:crypto"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import { vi } from "vitest"

import type { ItemRecord } from "../companions/records.js"
import { DomainError } from "../errors.js"
import { novadeckSender, personSender, type Message, type Thread } from "../messaging/messages.js"
import { handleCooldown, handleOrder, handleWords } from "../terminals/handles.js"
import { sealedShape } from "../terminals/sealing.js"
import { unnamed } from "../terminals/titles.js"
import { describe, expect, it as base } from "../test.js"
import { fakeClock } from "../testing/clock.js"
import { sealed as sealedText } from "../testing/sealing.js"
import type { ClosedRecord } from "./closed.js"
import {
  EarlierWorkspaceError,
  refusedByTable,
  setAsideWorkspace,
  WorkspaceStore,
  WorkspaceTooNewError,
} from "./store.js"

const it = base.extend<{
  directory: () => string
  store: (path?: string) => WorkspaceStore
  kept: (path?: string) => WorkspaceStore
}>({
  directory: async ({ resources }, use) => {
    await use(() => {
      const path = mkdtempSync(join(tmpdir(), "novadeck-workspaces-"))
      resources.defer(() => rmSync(path, { recursive: true, force: true }))
      return path
    })
  },
  store: async ({ resources }, use) => {
    await use((path) => {
      const workspace = new WorkspaceStore(path)
      resources.defer(() => workspace.close())
      return workspace
    })
  },
  // A store with the parents the rows below are written under: project p, and the sessions
  // s, session, other, elsewhere, odd and even (a row's project or session must exist).
  kept: async ({ resources }, use) => {
    await use((path) => {
      const workspace = new WorkspaceStore(path)
      resources.defer(() => workspace.close())
      const database = workspace["database"]
      database.exec("INSERT OR IGNORE INTO projects (id, name, cwd) VALUES ('p', 'Shop', '/shop')")
      for (const id of ["s", "session", "other", "elsewhere", "odd", "even"])
        database.exec(
          `INSERT OR IGNORE INTO sessions (id, project_id, name) VALUES ('${id}', 'p', 'Session')`,
        )
      return workspace
    })
  },
})

// Whether a file holds `text`, as a secret it should have forgotten.
const holds = (file: string, text: string) => existsSync(file) && readFileSync(file).includes(text)

// The workspace schema at version 6, as a long-lived database may hold it: its terminals'
// and messages have their columns in another order than a new one's, which a step that
// copied by position would carry wrongly.
const version6 = () => {
  const sql = readFileSync(new URL("schemas/6.sql", import.meta.url), "utf8")
  const reordered = sql
    .replace(
      "    handle TEXT NOT NULL,\n    -- The shell's last reported directory.\n    cwd TEXT NOT NULL,",
      "    cwd TEXT NOT NULL,\n    -- The shell's last reported directory.\n    handle TEXT NOT NULL,",
    )
    .replace(
      "    thread_id TEXT NOT NULL,\n    hop INTEGER NOT NULL,",
      "    hop INTEGER NOT NULL,\n    thread_id TEXT NOT NULL,",
    )
  expect(reordered.length).toBe(sql.length)
  expect(reordered).not.toBe(sql)
  return reordered
}

// Something in every table of a version 6 database, as that version's runner wrote it, and
// what the foreign keys of version 7 leave behind: rows without a parent, which version 6
// let a row have in every table but the items'. Rows get their rowids to show they are kept.
const heldByVersion6 = `
  INSERT INTO projects (rowid, id, name, cwd) VALUES (1, 'p', 'Shop', '/shop'),
    (4, 'q', 'Other', '/other');
  INSERT INTO sessions (position, id, project_id, name, state) VALUES
    (1, 's', 'p', 'Main', '{"version":1,"visitedAt":1000,"rank":0,"layout":{"a":1}}'),
    (2, 'tied', 'p', 'Tied', '{"version":1,"visitedAt":1000,"rank":1}'),
    (3, 'real', 'p', 'Real', '{"version":1,"visitedAt":1500.5,"rank":2}'),
    (5, 'notjson', 'p', 'Not JSON', 'not json'),
    (6, 'text', 'p', 'Text time', '{"version":1,"visitedAt":"1000","rank":0}'),
    (7, 'fresh', 'p', 'Fresh', NULL),
    (8, 'v2', 'q', 'Version 2', '{"version":2,"layout":[]}'),
    (9, 'norank', 'q', 'No rank', '{"version":1,"visitedAt":5}'),
    (10, 'array', 'q', 'Array', '[1,2]'),
    (11, 'orphan', 'gone', 'Orphan', NULL);
  INSERT INTO terminals (rowid, id, session_id, handle, cwd, agents, prompted_at, transcript,
    updated_at, person_title, agent_title, agent_titled_by, murmur_title, summary, opened_by,
    led_by, command, last_program, work) VALUES
    (5, 't', 's', 'moth', '/shop', '{"claude":{"sessionId":"cs","seq":1}}', 2, 'screen', 3,
      'Mine', 'Login', 'fox', 'Fixing login', 'Works on checkout', 'fox', 'fox', 'claude',
      'claude', '{"session":"claude:cs"}'),
    (7, 'u', 's', 'fox', '/shop', '{}', NULL, NULL, 4, NULL, 'Old', 'moth', NULL, NULL, NULL,
      NULL, NULL, NULL, NULL),
    (9, 'v', 'tied', 'owl', '/shop', '{}', NULL, NULL, 5, NULL, 'Other', 'owl', NULL, NULL,
      'fox', NULL, NULL, NULL, NULL),
    (11, 'x', 'gone', 'elk', '/shop', '{}', NULL, NULL, 6, NULL, NULL, NULL, NULL, NULL, NULL,
      NULL, NULL, NULL, NULL);
  INSERT INTO session_handles (rowid, session_id, handle) VALUES (3, 's', 'moth'),
    (6, 's', 'fox'), (8, 'gone', 'elk');
  INSERT INTO settings VALUES ('example', '1');
  INSERT INTO message_threads VALUES ('th', 'p', 't', 'u', 3, 2, 'loop', 10, NULL),
    ('thgone', 'gone', 't', 'u', 1, NULL, NULL, 10, NULL);
  INSERT INTO messages (id, project_id, thread_id, hop, from_terminal, from_handle, from_agent,
    from_session, to_terminal, to_handle, to_agent, to_session, text, sent_at, state,
    delivered_at, notified, stopped, from_lead, to_lead, response) VALUES
    ('m', 'p', 'th', 1, 't', 'moth', 'claude', 'cs', 'u', 'fox', 'codex', NULL, 'hello', 3,
      'delivered', 4, 1, 0, 0, 1, NULL),
    ('orphan-thread', 'p', 'nope', 1, 't', 'moth', NULL, NULL, 'u', 'fox', 'codex', NULL, 'x', 3,
      'queued', NULL, 0, 0, 0, 0, NULL),
    ('cross', 'q', 'th', 1, 't', 'moth', NULL, NULL, 'u', 'fox', 'codex', NULL, 'x', 3,
      'queued', NULL, 0, 0, 0, 0, NULL),
    ('answer', 'p', 't-a1b2', 2, 'you', 'you', NULL, NULL, 't', 'moth', 'claude', 'cs', 'Yes', 6,
      'queued', NULL, 1, 0, 0, 0, '{"askId":"a1-b2","subject":"Go?"}'),
    ('noask', 'p', 't-x', 2, 'you', 'you', NULL, NULL, 't', 'moth', 'claude', 'cs', 'No', 6,
      'queued', NULL, 1, 0, 0, 0, '{"subject":"Go?"}'),
    ('badjson', 'p', 't-y', 2, 'you', 'you', NULL, NULL, 't', 'moth', 'claude', 'cs', 'No', 6,
      'queued', NULL, 1, 0, 0, 0, 'not json'),
    ('numask', 'p', 't-z', 2, 'you', 'you', NULL, NULL, 't', 'moth', 'claude', 'cs', 'No', 6,
      'queued', NULL, 1, 0, 0, 0, '{"askId":5}'),
    ('noresponse', 'p', 't-w', 2, 'you', 'you', NULL, NULL, 't', 'moth', 'claude', 'cs', 'No', 6,
      'queued', NULL, 1, 0, 0, 0, NULL),
    ('notice', 'p', 't-notice-notice', 1, 'novadeck', 'novadeck', NULL, NULL, 't', 'moth',
      'claude', NULL, 'Note', 7, 'held', NULL, 1, 0, 0, 0, NULL),
    ('gone-notice', 'gone', 't-notice-gone-notice', 1, 'novadeck', 'novadeck', NULL, NULL, 't',
      'moth', 'claude', NULL, 'Note', 7, 'held', NULL, 1, 0, 0, 0, NULL),
    ('gone-answer', 'gone', 't-v', 2, 'you', 'you', NULL, NULL, 't', 'moth', 'claude', 'cs',
      'Yes', 6, 'queued', NULL, 1, 0, 0, 0, '{"askId":"v"}');
  INSERT INTO inbox VALUES ('a', 'p', 't', 5, '{}'), ('b', 'gone', 't', 6, '{}');
  INSERT INTO companion_windows (rowid, id, session_id, home, person_title, created_at) VALUES
    (1, 'w', 's', 'undocked', 'Mine', 6), (2, 'empty', 'tied', 'undocked', NULL, 6),
    (3, 'pw', 's', 'project', NULL, 7), (4, 'gw', 'gone', 'undocked', NULL, 7),
    (5, 'ow', 'tied', 'undocked', NULL, 7);
  INSERT INTO companion_items (rowid, id, session_id, terminal_id, window_id, pointer_key, kind,
    path, url, lines_from, lines_to, plan_agent, plan_session, plan_actor, plan_format, name,
    detail, held, shown_by, from_terminal, from_handle, version, asked, shown_at, observed_at)
  VALUES
    (2, 'bar', 's', 't', NULL, '/shop/a.ts', 'file', '/shop/a.ts', NULL, NULL, NULL, NULL, NULL,
      NULL, NULL, 'a.ts', '', 1, 'agent', 't', 'moth', 1, 0, 7, NULL),
    (3, 'undocked', 's', NULL, 'w', 'page:http://localhost/', 'page', NULL, 'http://localhost/',
      NULL, NULL, NULL, NULL, NULL, NULL, 'localhost', '', 0, 'person', 't', 'moth', 2, 1, 8,
      NULL),
    (4, 'plan', 's', 't', NULL, 'plan:claude:cs:', 'plan', '/shop/plan.jsonl', 'http://unused/',
      1, 2, 'claude', 'cs', '', 'text', 'Plan', 'Moth', 1, 'agent', 't', 'moth', 3, 1, 9, 9.25),
    (6, 'project', 's', NULL, 'pw', '/shop/b.ts', 'file', '/shop/b.ts', NULL, NULL, NULL, NULL,
      NULL, NULL, NULL, 'b.ts', '', 0, 'person', NULL, NULL, 1, 0, 11, NULL),
    (7, 'of-gone-terminal', 's', 'x', NULL, '/shop/c.ts', 'file', '/shop/c.ts', NULL, NULL, NULL,
      NULL, NULL, NULL, NULL, 'c.ts', '', 0, 'agent', 't', 'moth', 1, 0, 12, NULL),
    (8, 'of-gone-session', 'gone', NULL, 'gw', '/shop/d.ts', 'file', '/shop/d.ts', NULL, NULL,
      NULL, NULL, NULL, NULL, NULL, 'd.ts', '', 0, 'person', NULL, NULL, 1, 0, 13, NULL),
    (9, 'of-other-session', 'tied', 't', NULL, '/shop/e.ts', 'file', '/shop/e.ts', NULL, NULL,
      NULL, NULL, NULL, NULL, NULL, 'e.ts', '', 0, 'agent', 't', 'moth', 1, 0, 14, NULL),
    (10, 'of-other-window', 's', NULL, 'ow', '/shop/f.ts', 'file', '/shop/f.ts', NULL, NULL,
      NULL, NULL, NULL, NULL, NULL, 'f.ts', '', 0, 'person', NULL, NULL, 1, 0, 15, NULL);
`

// Every table and index, by its SQL without comments, and with white space as one, so what
// is the same but written apart compares equal.
const normalisedSchemaOf = (database: DatabaseSync) =>
  (
    database
      .prepare("SELECT type, name, sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name")
      .all() as { type: string; name: string; sql: string }[]
  ).map(({ type, name, sql }) => ({
    type,
    name,
    sql: sql
      .replace(/--[^\n]*/g, "")
      .replace(/\s+/g, " ")
      // ALTER TABLE ADD COLUMN leaves its column after a line break, as ` , rank INTEGER`.
      .replace(/ ,/g, ",")
      .replace(/\( /g, "(")
      .replace(/ \)/g, ")")
      .trim(),
  }))

// Every row of every table, each as JSON, sorted, so a table made again compares equal.
const rowsOf = (database: DatabaseSync) =>
  Object.fromEntries(
    (
      database.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all() as {
        name: string
      }[]
    ).map(({ name }) => [
      name,
      database
        .prepare(`SELECT * FROM "${name}"`)
        .all()
        .map((row) => JSON.stringify(row))
        .toSorted(),
    ]),
  )

// Every table and index, by its SQL with runs of white space as one.
const schemaOf = (database: DatabaseSync) =>
  (
    database.prepare("SELECT type, name, sql FROM sqlite_schema ORDER BY type, name").all() as {
      type: string
      name: string
      sql: string | null
    }[]
  ).map(({ type, name, sql }) => ({ type, name, sql: sql?.replace(/\s+/g, " ") ?? null }))

describe("workspace metadata", () => {
  it("persists project and session identities, renames, and order across database reopen", async ({
    directory,
    store,
  }) => {
    const cwd = directory()
    const path = join(cwd, "metadata", "workspace.sqlite")
    const original = store(path)
    const first = await original.createProject({ id: randomUUID(), name: "Zebra", cwd })
    const second = await original.createProject({ id: randomUUID(), name: "Alpha", cwd })
    const initial = original.createSession({ id: randomUUID(), projectId: first.id, name: "Zebra" })
    const next = original.createSession({ id: randomUUID(), projectId: first.id, name: "Alpha" })
    const other = original.createSession({
      id: randomUUID(),
      projectId: second.id,
      name: "Other project",
    })
    const renamed = original.renameProject({ projectId: first.id, name: "Renamed project" })
    const session = original.renameSession({ sessionId: initial.id, name: "Renamed session" })
    original.close()

    const reopened = store(path)
    expect(reopened.projects()).toEqual([renamed, second])
    expect(reopened.project(first.id)).toEqual(renamed)
    expect(reopened.sessions(first.id)).toEqual([next, session])
    expect(reopened.sessions(second.id)).toEqual([other])
    expect(reopened.session(initial.id)).toEqual(session)
    expect(new Set([first.id, second.id, initial.id, next.id, other.id]).size).toBe(5)
    expect(first.id).toMatch(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/)
    const database = new DatabaseSync(path)
    try {
      expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(36)
      expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([])
      expect(() =>
        database
          .prepare("INSERT INTO sessions (id, project_id, name) VALUES (?, ?, ?)")
          .run("orphan", "missing", "Orphan session"),
      ).toThrow(/FOREIGN KEY/)
    } finally {
      database.close()
    }
  })

  it("keeps the given ids and rejects taken ones as conflicts", async ({ directory, store }) => {
    const cwd = directory()
    const workspace = store()
    const projectId = randomUUID()
    const sessionId = randomUUID()
    const project = await workspace.createProject({
      id: projectId,
      name: "Chosen",
      cwd,
    })
    const session = workspace.createSession({
      id: sessionId,
      projectId,
      name: "Chosen",
    })
    expect(project.id).toBe(projectId)
    expect(session).toEqual({
      id: sessionId,
      projectId,
      name: "Chosen",
      state: null,
      visitedAt: null,
      revision: 0,
    })
    await expect(
      workspace.createProject({ id: projectId, name: "Again", cwd }),
    ).rejects.toMatchObject({ code: "CONFLICT" })
    expect(() => workspace.createSession({ id: sessionId, projectId, name: "Again" })).toThrow(
      expect.objectContaining({ code: "CONFLICT" }),
    )
    expect(workspace.projects()).toEqual([project])
    expect(workspace.sessions(projectId)).toEqual([session])
  })

  it("replaces a session's saved state and keeps it across reopen", async ({
    directory,
    store,
  }) => {
    const cwd = directory()
    const path = join(cwd, "workspace.sqlite")
    const original = store(path)
    const project = await original.createProject({ id: randomUUID(), name: "Project", cwd })
    const session = original.createSession({
      id: randomUUID(),
      projectId: project.id,
      name: "Session",
    })
    original.saveSession({ sessionId: session.id, state: '{"layout":1}', visitedAt: 10 })
    original.saveSession({ sessionId: session.id, state: '{"layout":2}', visitedAt: 20 })
    expect(() =>
      original.saveSession({ sessionId: randomUUID(), state: "{}", visitedAt: null }),
    ).toThrow(expect.objectContaining({ code: "NOT_FOUND" }))
    original.close()
    const reopened = store(path)
    const saved = { ...session, state: '{"layout":2}', visitedAt: 20, revision: 2 }
    expect(reopened.session(session.id)).toEqual(saved)
    expect(reopened.sessions(project.id)).toEqual([saved])
  })

  it("rejects missing projects and sessions without creating orphan records", ({ store }) => {
    const workspace = store()
    const operations = [
      () => workspace.project("missing"),
      () => workspace.sessions("missing"),
      () => workspace.createSession({ id: randomUUID(), projectId: "missing", name: "Orphan" }),
      () => workspace.renameProject({ projectId: "missing", name: "Renamed" }),
      () => workspace.session("missing"),
      () => workspace.renameSession({ sessionId: "missing", name: "Renamed" }),
      () => workspace.removeProject("missing"),
    ]
    for (const operation of operations) {
      expect(operation).toThrow(DomainError)
      expect(operation).toThrow(expect.objectContaining({ code: "NOT_FOUND" }))
    }
    expect(workspace.projects()).toEqual([])
  })

  it("removes a project with its sessions, kept terminals, given handles and messages", async ({
    directory,
    store,
  }) => {
    const cwd = directory()
    const workspace = store(join(cwd, "workspace.sqlite"))
    const removed = await workspace.createProject({ id: "p", name: "Removed", cwd })
    const kept = await workspace.createProject({ id: "q", name: "Kept", cwd })
    workspace.createSession({
      id: "s",
      projectId: removed.id,
      name: "Session",
    })
    const other = workspace.createSession({
      id: "o",
      projectId: kept.id,
      name: "Other",
    })
    workspace.saveTerminal(numbered("a", "moth"))
    workspace.saveTerminal({ ...numbered("b", "moth"), sessionId: other.id })
    workspace.giveHandle("s")
    const otherGiven = workspace.giveHandle(other.id)
    const thread: Thread = {
      id: "t-1",
      between: ["a", "b"],
      projects: [removed.id, removed.id],
      hops: 1,
      heldFrom: null,
      heldFor: null,
      lastAt: 1,
      stoppedAt: null,
    }
    workspace.saveThread(thread)
    workspace.saveThread({ ...thread, id: "t-2", projects: [kept.id, kept.id] })
    workspace.saveMessage(message("m-1", "queued"))
    workspace.saveMessage({ ...message("m-2", "queued"), projectId: kept.id, thread: "t-2" })
    // The person's and Novadeck's messages belong to their project, with no thread.
    const answer = (id: string, projectId: string): Message => ({
      ...message(id, "queued"),
      projectId,
      thread: `t-${id}`,
      from: personSender,
      response: { askId: id, subject: "Go?" },
    })
    workspace.saveMessage(answer("a-1", removed.id))
    workspace.saveMessage(answer("a-2", kept.id))
    const entry = (id: string, projectId: string) => ({
      id,
      terminalId: "a",
      projectId,
      workspaceSessionId: "s",
      agent: "claude" as const,
      sessionId: "cs",
      handle: "moth",
      at: 1,
      state: "open" as const,
      content: { kind: "tell" as const, subject: "Hi", body: "There" },
    })
    workspace.saveEntries([entry("e-1", removed.id), entry("e-2", kept.id)])
    const shown = item("s", "a", "/work/x")
    workspace.saveItem(shown)
    workspace.saveItem(item(other.id, "b", "/work/y"))
    workspace.addProjectItem(
      { id: "w-1", createdAt: 1 },
      { ...item("s", "a", "/p"), terminalId: null, windowId: "w-1", from: null },
    )

    workspace.removeProject(removed.id)
    expect(workspace.projects()).toEqual([kept])
    expect(() => workspace.session("s")).toThrow(expect.objectContaining({ code: "NOT_FOUND" }))
    expect(workspace.terminals().map(({ id }) => id)).toEqual(["b"])
    expect(workspace.threads().map(({ id }) => id)).toEqual(["t-2"])
    expect(workspace.messages().map(({ id }) => id)).toEqual(["m-2", "a-2"])
    expect(workspace.entries().map(({ id }) => id)).toEqual(["e-2"])
    // Its items and windows went with its sessions.
    expect(workspace.items().map(({ sessionId }) => sessionId)).toEqual([other.id])
    expect(workspace.windows()).toEqual([])
    // A session of the same id in a new project gives its words afresh: the project's pool went
    // with it. The other project's goes on.
    const again = await workspace.createProject({ id: "r", name: "Again", cwd })
    workspace.createSession({ id: "s", projectId: again.id, name: "Again" })
    expect(workspace.giveHandle("s")).toBe(handleOrder("s")[0])
    expect(workspace.giveHandle(other.id)).not.toBe(otherGiven)
    expect(() => workspace.removeProject(removed.id)).toThrow(
      expect.objectContaining({ code: "NOT_FOUND" }),
    )
  })

  it("stores the canonical directory rather than a symbolic link", async ({ directory, store }) => {
    const cwd = directory()
    const target = join(cwd, "project")
    const link = join(cwd, "link")
    mkdirSync(target)
    symlinkSync(target, link, "junction")
    const project = await store().createProject({ id: randomUUID(), name: "Project", cwd: link })
    // Match native canonicalization, including expansion of Windows 8.3 paths.
    expect(project.cwd).toBe(realpathSync.native(target))
  })

  it("rejects relative paths, missing paths, and regular files", async ({ directory, store }) => {
    const cwd = directory()
    const file = join(cwd, "file.txt")
    writeFileSync(file, "not a directory")
    const workspace = store()
    await Promise.all(
      ["relative", join(cwd, "missing"), file].map((path) =>
        expect(
          workspace.createProject({ id: randomUUID(), name: "Invalid", cwd: path }),
        ).rejects.toMatchObject({
          code: "INVALID_DIRECTORY",
        }),
      ),
    )
    expect(workspace.projects()).toEqual([])
  })

  it("rejects empty and oversized names at the storage boundary", async ({ directory, store }) => {
    const cwd = directory()
    const workspace = store()
    const project = await workspace.createProject({ id: randomUUID(), name: "Project", cwd })
    const session = workspace.createSession({
      id: randomUUID(),
      projectId: project.id,
      name: "Session",
    })
    const names = ["", "x".repeat(201)]
    await Promise.all(
      names.map((name) =>
        expect(workspace.createProject({ id: randomUUID(), name, cwd })).rejects.toThrow(/CHECK/),
      ),
    )
    for (const name of names) {
      expect(() =>
        workspace.createSession({ id: randomUUID(), projectId: project.id, name }),
      ).toThrow(/CHECK/)
      expect(() => workspace.renameProject({ projectId: project.id, name })).toThrow(/CHECK/)
      expect(() => workspace.renameSession({ sessionId: session.id, name })).toThrow(/CHECK/)
    }
    expect(workspace.projects()).toEqual([project])
    expect(workspace.sessions(project.id)).toEqual([session])
  })

  it("rejects newer database schemas without changing their version or contents", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const future = new DatabaseSync(path)
    future.exec(
      "CREATE TABLE future_data (value TEXT); INSERT INTO future_data VALUES ('saved'); PRAGMA user_version = 37",
    )
    future.close()
    expect(() => new WorkspaceStore(path)).toThrow(/newer/)
    const database = new DatabaseSync(path)
    try {
      expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(37)
      expect(database.prepare("SELECT value FROM future_data").get()?.value).toBe("saved")
    } finally {
      database.close()
    }
  })

  it("counts a database with columns this runner doesn't know as a newer build's, and leaves it as it is", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    new WorkspaceStore(path).close()
    const future = new DatabaseSync(path)
    future.exec("ALTER TABLE terminals ADD COLUMN future_note TEXT")
    future.close()
    expect(() => new WorkspaceStore(path)).toThrow(WorkspaceTooNewError)
    const database = new DatabaseSync(path)
    try {
      const columns = database.prepare("SELECT name FROM pragma_table_info('terminals')").all()
      expect(columns).toContainEqual({ name: "future_note" })
    } finally {
      database.close()
    }
  })

  it("counts a database as an earlier build's when any table lacks a column, though another has more", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    new WorkspaceStore(path).close()
    const old = new DatabaseSync(path)
    old.exec(
      "ALTER TABLE terminals DROP COLUMN murmur_title; ALTER TABLE companion_items ADD COLUMN legacy TEXT",
    )
    old.close()
    expect(() => new WorkspaceStore(path)).toThrow(/earlier build: .*expects murmur_title TEXT/)
  })

  it("carries a version 6 database forward in place, keeping what it can and leaving the rest", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path, { enableForeignKeyConstraints: false })
    old.exec(`${version6()}
      PRAGMA user_version = 6;
      ${heldByVersion6}`)
    const before = rowsOf(old)
    old.close()

    new WorkspaceStore(path).close()
    const database = new DatabaseSync(path)
    try {
      expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(36)
      expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([])
      // Every old table is gone, and so are the old names.
      expect(Object.keys(rowsOf(database)).toSorted()).toEqual(
        [
          "approvals",
          "closed_terminals",
          "companion_items",
          "companion_windows",
          "device_sign_ins",
          "devices",
          "inbox_entries",
          "links",
          "message_threads",
          "messages",
          "preferences",
          "project_handles",
          "projects",
          "report_log",
          "sessions",
          "settings",
          "terminals",
          "tunnel",
          "tunnel_pending",
          "tunnel_revokes",
          "tunnel_acks",
          "tunnel_retired",
          "tunnel_handoffs",
          "tunnel_handoff_pages",
          "tunnel_handoff_receipts",
          "tunnel_handoff_applied",
          "tunnel_routes",
          "tunnel_route_receipts",
          "tunnel_candidates",
          "tunnel_snapshots",
          "tunnel_current",
          "tunnel_drops",
          "tunnel_edges",
          "tunnel_lock",
          "tunnel_members",
          "tunnel_work",
          "worktrees",
        ].toSorted(),
      )
      const rows = (sql: string) =>
        database
          .prepare(sql)
          .all()
          .map((row) => ({ ...row }))

      expect(rows("SELECT position, id, name, cwd FROM projects ORDER BY position")).toEqual([
        { position: 1, id: "p", name: "Shop", cwd: "/shop" },
        { position: 4, id: "q", name: "Other", cwd: "/other" },
      ])
      // The old projects' rows are all there, but for what had no parent.
      expect(before.projects).toHaveLength(2)

      // Sessions: v1 states give their visit and lose it, the rest stay as they are.
      expect(
        rows(
          "SELECT position, id, project_id, name, client_state, visited_at FROM sessions ORDER BY position",
        ),
      ).toEqual([
        {
          position: 1,
          id: "s",
          project_id: "p",
          name: "Main",
          client_state: '{"version":2,"layout":{"a":1}}',
          visited_at: 1000,
        },
        {
          position: 2,
          id: "tied",
          project_id: "p",
          name: "Tied",
          client_state: '{"version":2}',
          visited_at: 1000 + 0.001,
        },
        {
          position: 3,
          id: "real",
          project_id: "p",
          name: "Real",
          client_state: '{"version":2}',
          visited_at: 1500.5 + 0.002,
        },
        {
          position: 5,
          id: "notjson",
          project_id: "p",
          name: "Not JSON",
          client_state: "not json",
          visited_at: null,
        },
        {
          position: 6,
          id: "text",
          project_id: "p",
          name: "Text time",
          client_state: '{"version":1,"visitedAt":"1000","rank":0}',
          visited_at: null,
        },
        {
          position: 7,
          id: "fresh",
          project_id: "p",
          name: "Fresh",
          client_state: null,
          visited_at: null,
        },
        {
          position: 8,
          id: "v2",
          project_id: "q",
          name: "Version 2",
          client_state: '{"version":2,"layout":[]}',
          visited_at: null,
        },
        {
          position: 9,
          id: "norank",
          project_id: "q",
          name: "No rank",
          client_state: '{"version":1,"visitedAt":5}',
          visited_at: null,
        },
        {
          position: 10,
          id: "array",
          project_id: "q",
          name: "Array",
          client_state: "[1,2]",
          visited_at: null,
        },
      ])

      // Terminals keep their order, and a title only its opener gave stays opener's.
      expect(
        rows(
          `SELECT rowid, id, session_id, handle, cwd, agent_reports, prompted_at, transcript,
            saved_at, person_title, opener_title, opener_handle, murmur_title, summary,
            opener_terminal, lead_terminal, command, last_program, work
            FROM terminals ORDER BY rowid`,
        ),
      ).toEqual([
        {
          rowid: 5,
          id: "t",
          session_id: "s",
          handle: "moth",
          cwd: "/shop",
          agent_reports: '{"claude":{"sessionId":"cs","seq":1}}',
          prompted_at: 2,
          transcript: "screen",
          saved_at: 3,
          person_title: "Mine",
          opener_title: "Login",
          opener_handle: "fox",
          murmur_title: "Fixing login",
          summary: "Works on checkout",
          // The handle fox is the terminal u in its session.
          opener_terminal: "u",
          lead_terminal: "u",
          command: "claude",
          last_program: "claude",
          work: '{"session":"claude:cs"}',
        },
        {
          rowid: 7,
          id: "u",
          session_id: "s",
          handle: "fox",
          cwd: "/shop",
          agent_reports: "{}",
          prompted_at: null,
          transcript: null,
          saved_at: 4,
          person_title: null,
          opener_title: null,
          opener_handle: null,
          murmur_title: null,
          summary: null,
          opener_terminal: null,
          lead_terminal: null,
          command: null,
          last_program: null,
          work: null,
        },
        {
          rowid: 9,
          id: "v",
          session_id: "tied",
          handle: "owl",
          cwd: "/shop",
          agent_reports: "{}",
          prompted_at: null,
          transcript: null,
          saved_at: 5,
          person_title: null,
          opener_title: null,
          opener_handle: "fox",
          murmur_title: null,
          summary: null,
          // Its opener is no terminal of its session now; opener_handle says an agent opened it.
          opener_terminal: null,
          lead_terminal: null,
          command: null,
          last_program: null,
          work: null,
        },
      ])
      // The handles of the project's terminals are held, in the order they were listed in; the
      // orphan session's is left behind with its terminal.
      expect(
        rows(
          `SELECT project_id, handle, given_seq, given_at, freed_at, freed_by
          FROM project_handles ORDER BY given_seq`,
        ),
      ).toEqual([
        {
          project_id: "p",
          handle: "moth",
          given_seq: 1,
          given_at: 0,
          freed_at: null,
          freed_by: null,
        },
        {
          project_id: "p",
          handle: "fox",
          given_seq: 2,
          given_at: 0,
          freed_at: null,
          freed_by: null,
        },
        {
          project_id: "p",
          handle: "owl",
          given_seq: 3,
          given_at: 0,
          freed_at: null,
          freed_by: null,
        },
      ])
      expect(rows("SELECT key, value FROM settings")).toEqual([{ key: "example", value: "1" }])
      expect(
        rows(
          `SELECT id, first_project, second_project, first_terminal, second_terminal, hops,
            held_from, held_for, last_at, stopped_at FROM message_threads`,
        ),
      ).toEqual([
        {
          id: "th",
          first_project: "p",
          second_project: "p",
          first_terminal: "t",
          second_terminal: "u",
          hops: 3,
          held_from: 2,
          held_for: "loop",
          last_at: 10,
          stopped_at: null,
        },
      ])

      // Messages: the person's and Novadeck's lose their fake terminal and thread; the
      // person's without the entry it answers, and an agent's without its thread, are left.
      expect(
        rows(
          `SELECT id, project_id, thread_id, hop, from_kind, from_terminal, from_handle,
            from_agent, from_agent_session, to_terminal, to_handle, to_agent, to_agent_session,
            text, sent_at, state, delivered_at, notified, stopped, from_lead, to_lead, response
          FROM messages ORDER BY rowid`,
        ),
      ).toEqual([
        {
          id: "m",
          project_id: "p",
          thread_id: "th",
          hop: 1,
          from_kind: "agent",
          from_terminal: "t",
          from_handle: "moth",
          from_agent: "claude",
          from_agent_session: "cs",
          to_terminal: "u",
          to_handle: "fox",
          to_agent: "codex",
          to_agent_session: null,
          text: "hello",
          sent_at: 3,
          state: "delivered",
          delivered_at: 4,
          notified: 1,
          stopped: 0,
          from_lead: 0,
          to_lead: 1,
          response: null,
        },
        {
          id: "answer",
          project_id: "p",
          thread_id: null,
          hop: 2,
          from_kind: "person",
          from_terminal: null,
          from_handle: null,
          from_agent: null,
          from_agent_session: null,
          to_terminal: "t",
          to_handle: "moth",
          to_agent: "claude",
          to_agent_session: "cs",
          text: "Yes",
          sent_at: 6,
          state: "queued",
          delivered_at: null,
          notified: 1,
          stopped: 0,
          from_lead: 0,
          to_lead: 0,
          response: '{"askId":"a1-b2","subject":"Go?"}',
        },
        {
          id: "notice",
          project_id: "p",
          thread_id: null,
          hop: 1,
          from_kind: "novadeck",
          from_terminal: null,
          from_handle: null,
          from_agent: null,
          from_agent_session: null,
          to_terminal: "t",
          to_handle: "moth",
          to_agent: "claude",
          to_agent_session: null,
          text: "Note",
          sent_at: 7,
          state: "held",
          delivered_at: null,
          notified: 1,
          stopped: 0,
          from_lead: 0,
          to_lead: 0,
          response: null,
        },
      ])
      expect(rows("SELECT id, project_id, terminal_id, at, record FROM inbox_entries")).toEqual([
        { id: "a", project_id: "p", terminal_id: "t", at: 5, record: "{}" },
      ])

      // Windows left with no item go, and items keep their holder, as the pair says.
      expect(
        rows(
          "SELECT rowid, id, session_id, home, person_title, created_at FROM companion_windows ORDER BY rowid",
        ),
      ).toEqual([
        {
          rowid: 1,
          id: "w",
          session_id: "s",
          home: "undocked",
          person_title: "Mine",
          created_at: 6,
        },
        { rowid: 3, id: "pw", session_id: "s", home: "project", person_title: null, created_at: 7 },
      ])
      expect(
        rows(
          `SELECT rowid, id, session_id, terminal_id, window_id, pointer_key, kind, path, url,
            lines_from, lines_to, plan_agent, plan_agent_session, plan_actor, plan_format, name,
            detail, secret, shown_by, from_terminal, from_handle, version, open_asked, shown_at,
            observed_at FROM companion_items ORDER BY rowid`,
        ),
      ).toEqual([
        {
          rowid: 2,
          id: "bar",
          session_id: "s",
          terminal_id: "t",
          window_id: null,
          pointer_key: "/shop/a.ts",
          kind: "file",
          path: "/shop/a.ts",
          url: null,
          lines_from: null,
          lines_to: null,
          plan_agent: null,
          plan_agent_session: null,
          plan_actor: null,
          plan_format: null,
          name: "a.ts",
          detail: "",
          secret: 1,
          shown_by: "agent",
          from_terminal: "t",
          from_handle: "moth",
          version: 1,
          open_asked: 0,
          shown_at: 7,
          observed_at: null,
        },
        {
          rowid: 3,
          id: "undocked",
          session_id: "s",
          terminal_id: null,
          window_id: "w",
          pointer_key: "page:http://localhost/",
          kind: "page",
          path: null,
          url: "http://localhost/",
          lines_from: null,
          lines_to: null,
          plan_agent: null,
          plan_agent_session: null,
          plan_actor: null,
          plan_format: null,
          name: "localhost",
          detail: "",
          secret: 0,
          shown_by: "person",
          from_terminal: "t",
          from_handle: "moth",
          version: 2,
          open_asked: 1,
          shown_at: 8,
          observed_at: null,
        },
        {
          rowid: 4,
          id: "plan",
          session_id: "s",
          terminal_id: "t",
          window_id: null,
          pointer_key: "plan:claude:cs:",
          kind: "plan",
          path: "/shop/plan.jsonl",
          url: "http://unused/",
          lines_from: 1,
          lines_to: 2,
          plan_agent: "claude",
          plan_agent_session: "cs",
          plan_actor: "",
          plan_format: "text",
          name: "Plan",
          detail: "Moth",
          secret: 1,
          shown_by: "agent",
          from_terminal: "t",
          from_handle: "moth",
          version: 3,
          open_asked: 1,
          shown_at: 9,
          observed_at: 9.25,
        },
        {
          rowid: 6,
          id: "project",
          session_id: "s",
          terminal_id: null,
          window_id: "pw",
          pointer_key: "/shop/b.ts",
          kind: "file",
          path: "/shop/b.ts",
          url: null,
          lines_from: null,
          lines_to: null,
          plan_agent: null,
          plan_agent_session: null,
          plan_actor: null,
          plan_format: null,
          name: "b.ts",
          detail: "",
          secret: 0,
          shown_by: "person",
          from_terminal: null,
          from_handle: null,
          version: 1,
          open_asked: 0,
          shown_at: 11,
          observed_at: null,
        },
      ])
    } finally {
      database.close()
    }
  })

  it("reads a migrated database as the runner wrote it, and writes it back", ({
    directory,
    store,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path, { enableForeignKeyConstraints: false })
    old.exec(`${version6()}
      PRAGMA user_version = 6;
      ${heldByVersion6}`)
    old.close()

    const workspace = store(path)
    // Ranked as the person saw them: the latest visit first.
    expect(workspace.sessions("p").map(({ id, visitedAt }) => [id, visitedAt])).toEqual([
      ["real", 1500.5 + 0.002],
      ["tied", 1000 + 0.001],
      ["s", 1000],
      ["notjson", null],
      ["text", null],
      ["fresh", null],
    ])
    expect(workspace.terminal("t")?.naming).toEqual({
      person: "Mine",
      opener: { title: "Login", by: "fox" },
      murmur: { title: "Fixing login" },
      own: null,
      summary: "Works on checkout",
    })
    expect(workspace.terminal("u")?.naming.opener).toBeNull()
    const messages = workspace.messages()
    expect(messages.map(({ id, thread, from }) => [id, thread, from.kind])).toEqual([
      ["m", "th", "agent"],
      ["answer", "t-a1b2", "person"],
      ["notice", "t-notice-notice", "novadeck"],
    ])
    expect(messages[1]!.from).toEqual(personSender)
    expect(messages[2]!.from).toEqual(novadeckSender)
    // What was read is written back as it was.
    for (const message of messages) workspace.saveMessage(message)
    expect(workspace.messages()).toEqual(messages)
    expect(workspace.items("s").map(({ id }) => id)).toEqual(["bar", "undocked", "plan", "project"])
    expect(workspace.items("s")[0]).toMatchObject({ secret: true, openAsked: false })
    expect(workspace.windows("s").map(({ id }) => id)).toEqual(["w", "pw"])
  })

  it("carries a version 6 database to the very tables a new one is made with", ({ directory }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path, { enableForeignKeyConstraints: false })
    old.exec(`${version6()} PRAGMA user_version = 6;`)
    old.close()
    new WorkspaceStore(path).close()
    const fresh = join(directory(), "workspace.sqlite")
    new WorkspaceStore(fresh).close()
    const [migrated, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    // `schemaDifference` compares only columns; this is every constraint, index and default.
    expect(migrated).toEqual(created)
    expect(created!.length).toBeGreaterThan(15)
  })

  it("carries a version 7 database to the very tables a new one is made with, its projects unarranged", async ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path)
    old.exec(`${readFileSync(new URL("schemas/7.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 7;
      INSERT INTO projects (position, id, name, cwd) VALUES (1, 'b', 'Second', '/b'),
        (2, 'a', 'First', '/a');`)
    old.close()
    const migrated = new WorkspaceStore(path)
    expect(migrated.projects()).toEqual([
      { id: "b", name: "Second", cwd: "/b", pinned: false },
      { id: "a", name: "First", cwd: "/a", pinned: false },
    ])
    migrated.close()
    const fresh = join(directory(), "workspace.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("carries a version 8 database to the very tables a new one is made with, its terminals uninterrupted", async ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path)
    old.exec(`${readFileSync(new URL("schemas/8.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 8;
      INSERT INTO projects (position, id, name, cwd) VALUES (1, 'p', 'P', '/p');
      INSERT INTO sessions (position, id, project_id, name) VALUES (1, 's', 'p', 'S');
      INSERT INTO terminals (id, session_id, handle, cwd, agent_reports, saved_at)
        VALUES ('t', 's', 'moth', '/p', '{"agy":{"sessionId":"g","seq":1}}', 1);`)
    old.close()
    const migrated = new WorkspaceStore(path)
    expect(migrated.terminal("t")).toMatchObject({
      handle: "moth",
      agents: { agy: { sessionId: "g", seq: 1 } },
      interruptions: [],
    })
    migrated.close()
    const fresh = join(directory(), "workspace.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("carries a version 9 database to the very tables a new one is made with, its titles and summaries kept", async ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path)
    old.exec(`${readFileSync(new URL("schemas/9.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 9;
      INSERT INTO projects (position, id, name, cwd) VALUES (1, 'p', 'P', '/p');
      INSERT INTO sessions (position, id, project_id, name) VALUES (1, 's', 'p', 'S');
      INSERT INTO terminals (id, session_id, handle, cwd, agent_reports, saved_at, person_title,
          murmur_title, summary, interruptions)
        VALUES ('t', 's', 'moth', '/p', '{"agy":{"sessionId":"g","seq":1}}', 1, 'Mine',
          'Fixing login', 'Fixes the login bug.', '[{"sessionId":"g","step":3,"at":9}]'),
        ('u', 's', 'fox', '/p', '{}', 2, NULL, NULL, NULL, NULL);`)
    old.close()
    const migrated = new WorkspaceStore(path)
    expect(migrated.terminal("t")).toMatchObject({
      handle: "moth",
      agents: { agy: { sessionId: "g", seq: 1 } },
      naming: {
        person: "Mine",
        opener: null,
        murmur: { title: "Fixing login" },
        own: null,
        summary: "Fixes the login bug.",
      },
      interruptions: [{ sessionId: "g", step: 3, at: 9 }],
    })
    expect(migrated.terminal("u")?.naming).toEqual({
      person: null,
      opener: null,
      murmur: null,
      own: null,
      summary: null,
    })
    // The carried database keeps the new layer.
    migrated.saveTerminal({
      ...numbered("t", "moth"),
      naming: { ...unnamed, own: { title: "Login bug" } },
    })
    expect(migrated.terminal("t")?.naming.own).toEqual({ title: "Login bug" })
    migrated.close()
    const fresh = join(directory(), "workspace.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("lists projects in the person's order, then the unarranged ones as added, and keeps their pins", async ({
    directory,
    store,
  }) => {
    const cwd = directory()
    const path = join(cwd, "workspace.sqlite")
    const workspace = store(path)
    for (const id of ["a", "b", "c", "d"]) {
      // eslint-disable-next-line no-await-in-loop -- Made one after another, so they list in that order.
      expect((await workspace.createProject({ id, name: id, cwd })).pinned).toBe(false)
    }
    expect(workspace.projects().map(({ id, pinned }) => [id, pinned])).toEqual([
      ["a", false],
      ["b", false],
      ["c", false],
      ["d", false],
    ])
    // Unknown ids and repeats are ignored; `d` is left out, and `b` named pinned but not ordered.
    workspace.arrangeProjects(["c", "gone", "a", "c"], ["a", "b", "gone"])
    expect(workspace.projects().map(({ id, pinned }) => [id, pinned])).toEqual([
      ["c", false],
      ["a", true],
      ["b", false],
      ["d", false],
    ])
    expect(workspace.renameProject({ projectId: "a", name: "A" }).pinned).toBe(true)
    workspace.close()
    expect(
      store(path)
        .projects()
        .map(({ id }) => id),
    ).toEqual(["c", "a", "b", "d"])
  })

  it("pins at most nine projects, the first nine in the person's order", async ({
    directory,
    store,
  }) => {
    const cwd = directory()
    const workspace = store(join(cwd, "workspace.sqlite"))
    const ids = Array.from({ length: 11 }, (_, index) => `p${index}`)
    // eslint-disable-next-line no-await-in-loop -- Made one after another, so they list in that order.
    for (const id of ids) await workspace.createProject({ id, name: id, cwd })
    const order = ids.toReversed()
    workspace.arrangeProjects(order, ids)
    expect(workspace.projects().map(({ id }) => id)).toEqual(order)
    expect(
      workspace
        .projects()
        .filter(({ pinned }) => pinned)
        .map(({ id }) => id),
    ).toEqual(order.slice(0, 9))
  })

  it("sets aside, unchanged, a version 6 database whose step forward fails", ({ directory }) => {
    const path = join(directory(), "workspace.sqlite")
    // A project whose name the new tables can't hold: no filter can leave it behind.
    const old = new DatabaseSync(path, { enableForeignKeyConstraints: false })
    old.exec(`${version6()}
      PRAGMA user_version = 6;
      PRAGMA ignore_check_constraints = ON;
      INSERT INTO projects (position, id, name, cwd) VALUES (1, 'p', '', '/shop');`)
    old.close()
    expect(() => new WorkspaceStore(path)).toThrow(
      /earlier build: carrying it from version 6 failed \(CHECK constraint failed/,
    )
    const database = new DatabaseSync(path)
    try {
      expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(6)
      expect(database.prepare("SELECT name FROM sqlite_schema WHERE name = 'inbox'").get()).toEqual(
        { name: "inbox" },
      )
      expect(database.prepare("SELECT count(*) AS count FROM projects").get()).toEqual({
        count: 1,
      })
    } finally {
      database.close()
    }
  })

  it("holds every row to its parent, and a message to who sent it", ({ directory, kept }) => {
    const path = join(directory(), "workspace.sqlite")
    const workspace = kept(path)
    workspace.saveTerminal(numbered("a", "moth"))
    workspace.saveThread({
      id: "th",
      between: ["a", "b"],
      projects: ["p", "p"],
      hops: 1,
      heldFrom: null,
      heldFor: null,
      lastAt: 1,
      stoppedAt: null,
    })
    const database = new DatabaseSync(path)
    const run = (sql: string) => () => database.exec(sql)
    const message = (fields: Record<string, string>) => {
      const row = {
        id: "'x'",
        project_id: "'p'",
        thread_id: "'th'",
        hop: "1",
        from_kind: "'agent'",
        from_terminal: "'a'",
        from_handle: "'moth'",
        to_terminal: "'b'",
        to_handle: "'fox'",
        to_agent: "'codex'",
        text: "'hi'",
        sent_at: "1",
        state: "'queued'",
        notified: "0",
        stopped: "0",
        from_lead: "0",
        to_lead: "0",
        response: "NULL",
        ...fields,
      }
      return `INSERT INTO messages (${Object.keys(row).join(", ")}) VALUES (${Object.values(row).join(", ")})`
    }
    const asked = { response: `'{"askId":"e"}'` }
    const person = {
      from_kind: "'person'",
      from_terminal: "NULL",
      from_handle: "NULL",
      thread_id: "NULL",
    }
    try {
      database.exec("BEGIN")
      database.exec(message({}))
      database.exec(message({ id: "'y'", ...person, ...asked }))
      database.exec(message({ id: "'z'", ...person, from_kind: "'novadeck'" }))
      database.exec("ROLLBACK")
      // A sender is its kind, its terminal and handle, and its thread, together or none.
      expect(run(message({ from_kind: "'robot'" }))).toThrow(/CHECK/)
      expect(run(message({ thread_id: "NULL" }))).toThrow(/CHECK/)
      expect(run(message({ from_terminal: "NULL" }))).toThrow(/CHECK/)
      expect(run(message({ from_handle: "NULL" }))).toThrow(/CHECK/)
      expect(run(message({ ...person, ...asked, from_terminal: "'a'" }))).toThrow(/CHECK/)
      expect(run(message({ ...person, ...asked, thread_id: "'th'" }))).toThrow(/CHECK/)
      // A person's message answers an entry, which its response names.
      expect(run(message({ ...person }))).toThrow(/CHECK/)
      expect(run(message({ ...person, response: "'{}'" }))).toThrow(/CHECK/)
      expect(run(message({ ...person, response: `'{"askId":5}'` }))).toThrow(/CHECK/)
      // The thread and project are known.
      expect(run(message({ thread_id: "'nope'" }))).toThrow(/FOREIGN KEY/)
      expect(run(message({ project_id: "'nope'" }))).toThrow(/FOREIGN KEY/)
      // An address across projects names both of them, and only an agent's message has one.
      const across = { id: "'w'", from_project_word: "'api'", to_project_word: "'web'" }
      expect(run(message({ ...across, from_project_word: "NULL" }))).toThrow(/CHECK/)
      expect(run(message({ ...across, to_project_word: "NULL" }))).toThrow(/CHECK/)
      expect(run(message({ ...across, ...person, ...asked }))).toThrow(/CHECK/)
      expect(run(message(across))).not.toThrow()
      // A message has a linked runner at one end at most: this runner is always the other.
      const runners = { id: "'v'", from_runner: "'r'", to_runner: "'s'" }
      expect(run(message(runners))).toThrow(/CHECK/)
      expect(run(message({ ...runners, from_runner: "NULL" }))).not.toThrow()
      // Nothing else without its parent.
      expect(run("INSERT INTO sessions (id, project_id, name) VALUES ('t', 'nope', 'S')")).toThrow(
        /FOREIGN KEY/,
      )
      expect(
        run(
          `INSERT INTO terminals (id, session_id, handle, cwd, agent_reports, saved_at)
           VALUES ('c', 'nope', 'owl', '/', '{}', 1)`,
        ),
      ).toThrow(/FOREIGN KEY/)
      expect(
        run(
          "INSERT INTO project_handles (project_id, handle, given_seq, given_at, taken_at) VALUES ('nope', 'owl', 1, 1, 1)",
        ),
      ).toThrow(/FOREIGN KEY/)
      expect(
        run(
          "INSERT INTO message_threads VALUES ('t2', 'a', 'b', 'nope', 'p', 1, NULL, NULL, 1, NULL, NULL, NULL, NULL, NULL, NULL)",
        ),
      ).toThrow(/FOREIGN KEY/)
      expect(
        run(
          "INSERT INTO message_threads VALUES ('t2', 'a', 'b', 'p', 'nope', 1, NULL, NULL, 1, NULL, NULL, NULL, NULL, NULL, NULL)",
        ),
      ).toThrow(/FOREIGN KEY/)
      expect(run("INSERT INTO inbox_entries VALUES ('e', 'nope', 'a', 1, '{}')")).toThrow(
        /FOREIGN KEY/,
      )
      expect(
        run("INSERT INTO companion_windows VALUES ('w', 'nope', 'undocked', NULL, 1)"),
      ).toThrow(/FOREIGN KEY/)
    } finally {
      database.close()
    }
  })

  it("holds an item to a terminal of its own session, and a session to one project window", ({
    directory,
    kept,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const workspace = kept(path)
    workspace.saveTerminal(numbered("a", "moth"))
    const database = new DatabaseSync(path)
    const projectItem = (id: string, window: string, from: string) => `
      INSERT INTO companion_windows (id, session_id, home, created_at)
        VALUES ('${window}', 's', 'project', 11);
      INSERT INTO companion_items (id, session_id, terminal_id, window_id, pointer_key, kind,
        path, name, detail, secret, shown_by, from_terminal, from_handle, version, open_asked,
        shown_at)
        VALUES ('${id}', 's', NULL, '${window}', '/shop/${id}', 'file', '/shop/${id}', '${id}',
          '', 0, 'person', ${from}, 1, 0, 12);`
    const attempt = (sql: string) => {
      database.exec("BEGIN")
      try {
        database.exec(sql)
        database.exec("COMMIT")
      } catch (error) {
        database.exec("ROLLBACK")
        throw error
      }
    }
    try {
      expect(() => attempt(projectItem("one", "p1", "NULL, 'moth'"))).toThrow(/CHECK/)
      attempt(projectItem("one", "p1", "NULL, NULL"))
      expect(() => attempt(projectItem("two", "p2", "NULL, NULL"))).toThrow(/UNIQUE/)
      // The refused ones left no window behind.
      expect(database.prepare("SELECT count(*) AS count FROM companion_windows").get()).toEqual({
        count: 1,
      })
      // A bar item is in its terminal's session, and in none other.
      const bar = (session: string) => `
        INSERT INTO companion_items (id, session_id, terminal_id, window_id, pointer_key, kind,
          name, detail, secret, shown_by, version, open_asked, shown_at)
          VALUES ('bar', '${session}', 'a', NULL, '/shop/bar', 'file', 'bar', '', 0, 'agent', 1,
          0, 12)`
      expect(() => database.exec(bar("other"))).toThrow(/FOREIGN KEY/)
      database.exec(bar("s"))
    } finally {
      database.close()
    }
  })

  it("moves a terminal's items with it when a save puts it in another session", ({ kept }) => {
    const workspace = kept()
    workspace.saveTerminal(numbered("a", "moth"))
    workspace.saveItem(item("s", "a", "/work/x"))
    workspace.saveTerminal({ ...numbered("a", "moth"), sessionId: "other" })
    expect(workspace.terminal("a")?.sessionId).toBe("other")
    expect(workspace.items("s")).toEqual([])
    expect(workspace.items("other")).toMatchObject([{ terminalId: "a", sessionId: "other" }])
    expect(workspace.barItems("a")).toHaveLength(1)
  })

  it("keeps a session unvisited until a save says when, whatever else it holds", ({
    directory,
    kept,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const workspace = kept(path)
    expect(workspace.sessions("p").map(({ id, visitedAt }) => [id, visitedAt])).toEqual(
      ["s", "session", "other", "elsewhere", "odd", "even"].map((id) => [id, null]),
    )
    // What a session keeps, and a state saved without a visit, don't make it visited.
    workspace.saveTerminal(numbered("a", "moth"))
    workspace.saveSession({ sessionId: "s", state: "{}", visitedAt: null })
    expect(workspace.session("s").visitedAt).toBeNull()
    workspace.saveSession({ sessionId: "s", state: "{}", visitedAt: 1_700_000_000_000.5 })
    workspace.saveTerminal({ ...numbered("a", "moth"), cwd: "/elsewhere" })
    workspace.close()
    expect(kept(path).session("s")).toMatchObject({ state: "{}", visitedAt: 1_700_000_000_000.5 })
  })

  it("carries a version 10 database to the very tables a new one is made with, its terminals counted as having run", async ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path)
    old.exec(`${readFileSync(new URL("schemas/10.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 10;
      INSERT INTO projects (position, id, name, cwd) VALUES (1, 'p', 'P', '/p');
      INSERT INTO sessions (position, id, project_id, name) VALUES (1, 's', 'p', 'S');
      INSERT INTO terminals (id, session_id, handle, cwd, agent_reports, saved_at, own_title)
        VALUES ('t', 's', 'moth', '/p', '{}', 1, 'Login bug');`)
    old.close()
    const migrated = new WorkspaceStore(path)
    expect(migrated.terminal("t")).toMatchObject({
      handle: "moth",
      naming: { own: { title: "Login bug" } },
    })
    // Every terminal it held has run; a new one has not, until a line is entered.
    expect(migrated.terminalRan("t")).toBe(true)
    migrated.saveTerminal({ ...numbered("u", "fox"), sessionId: "s" })
    expect(migrated.terminalRan("u")).toBe(false)
    // History starts empty and takes rows.
    expect(migrated.closed("p")).toEqual([])
    migrated.insertClosed(closedRecord("t"))
    expect(migrated.closed("p")).toHaveLength(1)
    migrated.close()
    const fresh = join(directory(), "workspace.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("carries a version 11 database to the very tables a new one is made with, ranking each project's sessions as they were shown", async ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path)
    old.exec(`${readFileSync(new URL("schemas/11.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 11;
      INSERT INTO projects (position, id, name, cwd) VALUES (1, 'p', 'P', '/p'), (2, 'q', 'Q', '/q');
      INSERT INTO sessions (position, id, project_id, name, visited_at) VALUES
        (1, 'old', 'p', 'Old', 100),
        (2, 'never-1', 'p', 'Never 1', NULL),
        (3, 'latest', 'p', 'Latest', 300),
        (4, 'never-2', 'p', 'Never 2', NULL),
        (5, 'middle', 'p', 'Middle', 200),
        (6, 'alone', 'q', 'Alone', NULL);`)
    old.close()
    const migrated = new WorkspaceStore(path)
    // The most recently visited first, those never visited after them as created.
    expect(migrated.sessions("p").map(({ id }) => id)).toEqual([
      "latest",
      "middle",
      "old",
      "never-1",
      "never-2",
    ])
    expect(migrated.sessions("q").map(({ id }) => id)).toEqual(["alone"])
    migrated.close()
    const fresh = join(directory(), "workspace.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("carries a version 12 database to the very tables a new one is made with, logging the Inbox's reports the runtime would keep", async ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const record = (id: string, fields: object, content: unknown) =>
      JSON.stringify({
        id,
        projectId: "p",
        terminalId: "t",
        workspaceSessionId: "w",
        agent: "claude",
        sessionId: "s1",
        handle: "moth",
        at: 5,
        state: "open",
        content,
        ...fields,
      })
    const ask = {
      kind: "ask",
      ask: {
        subject: "Which one?",
        body: "A or B",
        details: null,
        hardToUndo: null,
        shape: { type: "text" },
      },
    }
    const tell = { kind: "tell", subject: "PR up", body: "https://github.com/o/r/pull/3" }
    const turn = { kind: "turn", outcome: "odd", reply: null, error: "boom", files: [] }
    const rows: [string, string, string][] = [
      ["tell", "p", record("tell", { at: 1 }, tell)],
      [
        "done",
        "p",
        record(
          "done",
          { agent: "codex", at: 2 },
          { kind: "done", subject: "Shipped", body: "All of it" },
        ),
      ],
      ["ask", "p", record("ask", { at: 3 }, ask)],
      // A turn is clamped as the Inbox reads it: an odd outcome counts as failed.
      ["turn", "q", record("turn", { projectId: "q", at: 4 }, turn)],
      // What the runtime would drop, or can't read: none of it is logged, none stops the step.
      ["future", "p", record("future", { agent: "someday" }, tell)],
      ["empty", "p", record("empty", {}, { kind: "tell", subject: "", body: "" })],
      ["strange", "p", record("strange", {}, { kind: "feedback" })],
      ["at", "p", record("at", { at: "soon" }, tell)],
      ["json", "p", "not json at all"],
      ["null", "p", "null"],
    ]
    const old = new DatabaseSync(path)
    old.exec(`${readFileSync(new URL("schemas/12.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 12;
      INSERT INTO projects (position, id, name, cwd) VALUES (1, 'p', 'P', '/p'), (2, 'q', 'Q', '/q');`)
    const insert = old.prepare(
      "INSERT INTO inbox_entries (id, project_id, terminal_id, at, record) VALUES (?, ?, 't', 1, ?)",
    )
    for (const [id, project, text] of rows) insert.run(id, project, text)
    old.close()
    const migrated = new WorkspaceStore(path)
    const logged = migrated.reports()
    expect(logged.map(({ id }) => id).toSorted()).toEqual(["ask", "done", "tell", "turn"])
    expect(logged.find(({ id }) => id === "tell")).toMatchObject({
      projectId: "p",
      terminalId: "t",
      agent: "claude",
      sessionId: "s1",
      kind: "tell",
      subject: "PR up",
      pr: "https://github.com/o/r/pull/3",
    })
    expect(logged.find(({ id }) => id === "done")).toMatchObject({ agent: "codex", kind: "done" })
    expect(logged.find(({ id }) => id === "turn")).toMatchObject({
      projectId: "q",
      outcome: "failed",
      text: "boom",
      from: null,
    })
    expect(migrated.reportBodies(["tell", "done", "ask", "turn"])).toEqual(
      new Map([
        ["tell", "https://github.com/o/r/pull/3"],
        ["done", "All of it"],
        ["ask", "A or B"],
      ]),
    )
    // The Inbox's own rows are untouched; the one that is no JSON is skipped, as it always was.
    expect(migrated.entries()).toHaveLength(rows.length - 1)
    migrated.close()
    const fresh = join(directory(), "workspace.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("adds the worktrees table in the step from 13, keeping what was there", ({ directory }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path)
    old.exec(`${readFileSync(new URL("schemas/13.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 13;
      INSERT INTO projects (position, id, name, cwd) VALUES (1, 'p', 'P', '/p');`)
    old.close()
    const migrated = new WorkspaceStore(path)
    expect(migrated.worktrees()).toEqual([])
    const record = {
      path: "/w/p/g/repo",
      commonDir: "/p/.git",
      branch: "feat",
      base: "abc",
      projectId: "p",
      terminalId: "gone-terminal",
      adopted: false,
      branchMade: false,
      createdAt: 5,
    }
    migrated.insertWorktree(record)
    expect(migrated.worktree(record.path)).toEqual(record)
    expect(migrated.projects().map(({ id }) => id)).toEqual(["p"])
    migrated.close()
    const fresh = join(directory(), "workspace.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("names openers and leads by terminal id in the step from 14, within each session", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path)
    old.exec(`${readFileSync(new URL("schemas/14.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 14;
      INSERT INTO projects (position, id, name, cwd) VALUES (1, 'p', 'P', '/p');
      INSERT INTO sessions (position, id, project_id, name) VALUES (1, 's1', 'p', 'One'),
        (2, 's2', 'p', 'Two');
      INSERT INTO terminals (id, session_id, handle, cwd, agent_reports, saved_at, opener_title,
        opened_by, led_by) VALUES
        ('lead1', 's1', 'moth', '/p', '{}', 1, NULL, NULL, NULL),
        ('lead2', 's2', 'moth', '/p', '{}', 1, NULL, NULL, NULL),
        ('led1', 's1', 'fox', '/p', '{}', 2, 'Count', 'moth', 'moth'),
        ('led2', 's2', 'fox', '/p', '{}', 2, NULL, 'moth', 'moth'),
        ('left', 's1', 'owl', '/p', '{}', 3, 'Search', 'elk', 'elk'),
        ('plain', 's1', 'elk2', '/p', '{}', 4, NULL, NULL, NULL),
        ('untitled', 's1', 'jay', '/p', '{}', 5, NULL, 'elk', NULL);`)
    old.close()
    const migrated = new WorkspaceStore(path)
    // A handle names the terminal of its own session that has it.
    expect(migrated.terminal("led1")).toMatchObject({ openedBy: "lead1", ledBy: "lead1" })
    expect(migrated.terminal("led2")).toMatchObject({ openedBy: "lead2", ledBy: "lead2" })
    expect(migrated.terminal("led1")?.naming.opener).toEqual({ title: "Count", by: "moth" })
    // A lead or opener that has closed names none; the title still names the opener's handle.
    const left = migrated.terminal("left")!
    expect(left.ledBy).toBeNull()
    expect(left.openedBy).toBeNull()
    expect(left.naming.opener).toEqual({ title: "Search", by: "elk" })
    expect(migrated.terminal("plain")).toMatchObject({ openedBy: null, ledBy: null })
    // The opener's handle outlives the migration for a title-less opener too, and a save.
    const untitled = migrated.terminal("untitled")!
    expect(untitled.openedBy).toBeNull()
    expect(untitled.naming.opener).toEqual({ by: "elk" })
    migrated.saveTerminal({ ...untitled, ledBy: null })
    expect(migrated.terminal("untitled")?.naming.opener).toEqual({ by: "elk" })
    expect(migrated.terminal("lead1")?.naming.opener).toBeNull()
    // Saved again, the links stay ids.
    migrated.saveTerminal({ ...migrated.terminal("led1")!, ledBy: null })
    expect(migrated.terminal("led1")).toMatchObject({ openedBy: "lead1", ledBy: null })
    migrated.close()
    const fresh = join(directory(), "workspace.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("builds each project's pool of handles in the step from 15, keeping duplicates and releasing closed handles", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path)
    old.exec(`${readFileSync(new URL("schemas/15.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 15;
      INSERT INTO projects (position, id, name, cwd) VALUES (1, 'p', 'P', '/p'), (2, 'q', 'Q', '/q');
      INSERT INTO sessions (position, id, project_id, name) VALUES (1, 's1', 'p', 'One'),
        (2, 's2', 'p', 'Two'), (3, 's3', 'q', 'Three');
      -- The listing order follows the sessions' handles: fox was given first, then moth in two
      -- sessions, a terminal with no row of it last.
      INSERT INTO session_handles (rowid, session_id, handle) VALUES (1, 's1', 'fox'),
        (2, 's1', 'moth'), (3, 's2', 'moth'), (4, 's1', 'owl'), (5, 's1', 'elk'),
        (6, 's2', 'crow'), (7, 's3', 'moth');
      INSERT INTO terminals (id, session_id, handle, cwd, agent_reports, saved_at) VALUES
        ('mine', 's1', 'moth', '/p', '{}', 1),
        ('theirs', 's2', 'moth', '/p', '{}', 2),
        ('fox', 's1', 'fox', '/p', '{}', 3),
        ('unrecorded', 's2', 'lynx', '/p', '{}', 4);
      INSERT INTO closed_terminals (id, project_id, session_id, handle, cwd, agent_reports,
        closed_at) VALUES ('c1', 'p', 's1', 'owl', '/p', '{}', 5000),
        ('c2', 'p', 's2', 'owl', '/p', '{}', 9000), ('c3', 'q', 's3', 'moth', '/q', '{}', 7000),
        ('c4', 'p', 'deleted', 'wren', '/p', '{}', 3000),
        ('c5', 'p', 's1', 'newt', '/p', '{}', ${Date.now() - 1_000});`)
    old.close()
    const migrated = new WorkspaceStore(path)
    const pool = migrated["database"]
      .prepare(
        `SELECT project_id AS p, handle, given_seq AS seq, given_at AS at, freed_at AS freed,
          freed_by AS by FROM project_handles ORDER BY project_id, handle`,
      )
      .all()
    expect(pool).toEqual([
      { p: "p", handle: "crow", seq: 0, at: 0, freed: 0, by: null },
      { p: "p", handle: "elk", seq: 0, at: 0, freed: 0, by: null },
      { p: "p", handle: "fox", seq: 1, at: 0, freed: null, by: null },
      { p: "p", handle: "lynx", seq: 4, at: 0, freed: null, by: null },
      // Held, though two terminals of the project share moth: none is renamed.
      { p: "p", handle: "moth", seq: 2, at: 0, freed: null, by: null },
      // Released at its latest close in the project, which may take it back sooner, or long
      // ago where none is kept.
      { p: "p", handle: "newt", seq: 0, at: 0, freed: expect.any(Number), by: "c5" },
      { p: "p", handle: "owl", seq: 0, at: 0, freed: 9000, by: "c2" },
      { p: "p", handle: "wren", seq: 0, at: 0, freed: 3000, by: "c4" },
      { p: "q", handle: "moth", seq: 0, at: 0, freed: 7000, by: "c3" },
    ])
    // Terminals keep the order they were listed in; their handles were given long ago.
    expect(migrated.terminals().map(({ id, handleGivenAt }) => [id, handleGivenAt])).toEqual([
      ["fox", 0],
      ["mine", 0],
      ["theirs", 0],
      ["unrecorded", 0],
    ])
    expect(migrated.terminal("theirs")).toMatchObject({ sessionId: "s2", handle: "moth" })
    // A terminal closed moments before the upgrade may take its handle back; another may not.
    expect(migrated.claimHandle("s1", "newt", "other")).toBe(false)
    expect(migrated.claimHandle("s1", "newt", "c5")).toBe(true)
    // A word held anywhere in the project is not given, a never given one comes first, and
    // the released come back oldest first.
    const order = ["moth", "fox", "owl", "elk", "crow", "kite", "lynx"]
    const given = order.slice(0, 5).map(() => migrated.giveHandle("s1", order))
    expect(given).toEqual(["kite", "elk", "crow", "owl", "owlz"])
    // The other project is untouched by the first's: its moth was released, so fox, which it
    // never gave, comes first, then moth.
    expect(migrated.giveHandle("s3", order)).toBe("fox")
    expect(migrated.giveHandle("s3", order)).toBe("owl")
    migrated.close()
    const fresh = join(directory(), "workspace.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("keeps and moves worktree rows, and drops a project's with it", async ({
    directory,
    store: open,
  }) => {
    const store = open()
    const project = await store.createProject({ id: randomUUID(), name: "P", cwd: directory() })
    const make = (path: string, terminalId: string | null) => ({
      path,
      commonDir: "/p/.git",
      branch: path,
      base: "abc",
      projectId: project.id,
      terminalId,
      adopted: true,
      branchMade: false,
      createdAt: path === "/a" ? 1 : 2,
    })
    store.insertWorktree(make("/a", "t1"))
    store.insertWorktree(make("/b", null))
    expect(store.worktreesOfTerminal("t1").map(({ path }) => path)).toEqual(["/a"])
    expect(store.worktreesOfProject(project.id).map(({ path }) => path)).toEqual(["/a", "/b"])
    expect(store.setWorktreeOwner("/b", "t2")).toBe(true)
    expect(store.worktree("/b")?.terminalId).toBe("t2")
    expect(store.orphanWorktree("/a")).toBe(true)
    expect(store.worktree("/a")?.terminalId).toBeNull()
    expect(store.setWorktreeOwner("/none", "t2")).toBe(false)
    expect(store.removeWorktree("/a")).toBe(true)
    expect(store.removeWorktree("/a")).toBe(false)
    expect(() => store.insertWorktree({ ...make("/c", null), projectId: "nope" })).toThrow()
    // A path that is tracked is never taken over by another insert.
    expect(() => store.insertWorktree({ ...make("/b", "t9"), branch: "other" })).toThrow()
    expect(store.worktree("/b")).toMatchObject({ terminalId: "t2" })
    store.removeProject(project.id)
    expect(store.worktrees()).toEqual([])
  })

  it("skips only what the table refuses in the step from 12, and fails the step on any other error", () => {
    const sqlite = (errcode: number) => Object.assign(new Error("sqlite"), { errcode })
    // SQLITE_CONSTRAINT and its extended codes (a unique key, a check, a foreign key).
    for (const code of [19, 1555, 275, 787]) expect(refusedByTable(sqlite(code))).toBe(true)
    // Not a full disk (13), an I/O error (10), no memory (7), or a plain error.
    for (const code of [13, 10, 7, 1]) expect(refusedByTable(sqlite(code))).toBe(false)
    expect(refusedByTable(new Error("other"))).toBe(false)
    expect(refusedByTable("text")).toBe(false)
  })

  it("lets items be shells in the step from 16, keeping the items and their order", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path)
    old.exec(`${readFileSync(new URL("schemas/16.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 16;
      INSERT INTO projects (position, id, name, cwd) VALUES (1, 'p', 'P', '/p');
      INSERT INTO sessions (position, id, project_id, name) VALUES (1, 's', 'p', 'S');
      INSERT INTO terminals (rowid, id, session_id, handle, cwd, agent_reports, prompted_at,
        saved_at) VALUES (1, 't', 's', 'moth', '/p', '{}', 0, 0);
      INSERT INTO companion_items (rowid, id, session_id, terminal_id, window_id, pointer_key,
        kind, path, name, detail, secret, shown_by, from_terminal, from_handle, version,
        open_asked, shown_at)
        VALUES (7, 'plan', 's', 't', NULL, 'plan:x:', 'plan', '/p/plan.md', 'Plan', '', 0,
          'agent', 't', 'moth', 3, 0, 20),
          (5, 'file', 's', 't', NULL, '/p/a.ts', 'file', '/p/a.ts', 'a.ts', '', 0,
          'person', NULL, NULL, 1, 1, 20);`)
    old.close()
    const migrated = new WorkspaceStore(path)
    expect(migrated.barItems("t").map(({ id, kind, version }) => ({ id, kind, version }))).toEqual([
      { id: "file", kind: "file", version: 1 },
      { id: "plan", kind: "plan", version: 3 },
    ])
    const shells: ItemRecord = {
      id: "shells",
      sessionId: "s",
      terminalId: "t",
      windowId: null,
      pointerKey: "shells:t",
      kind: "shells",
      path: null,
      url: null,
      lines: null,
      plan: null,
      name: "Shells",
      detail: "1 running",
      secret: false,
      by: "agent",
      from: { terminalId: "t", handle: "moth" },
      version: 1,
      openAsked: false,
      shownAt: 30,
      observedAt: null,
    }
    migrated.saveItem(shells)
    expect(migrated.item("shells")).toEqual(shells)
    migrated.close()
    const fresh = join(directory(), "workspace.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("still takes the step from 16 where the items' indexes are already gone", ({ directory }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path)
    old.exec(`${readFileSync(new URL("schemas/16.sql", import.meta.url), "utf8")}
      DROP INDEX companion_items_bar;
      DROP INDEX companion_items_session;
      PRAGMA user_version = 16;`)
    old.close()
    const migrated = new WorkspaceStore(path)
    expect(migrated.barItems("t")).toEqual([])
    migrated.close()
  })

  it("keeps its schema as recorded for its version, so a change to it comes with a step", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    new WorkspaceStore(path).close()
    const database = new DatabaseSync(path)
    try {
      const version = database.prepare("PRAGMA user_version").get()?.user_version
      const digest = createHash("sha256")
        .update(JSON.stringify(schemaOf(database)))
        .digest("hex")
      // A change to a table's columns or constraints, or a new table, raises schemaVersion
      // and adds a step in store.ts's migrations, from schemas/<version before>.sql, which
      // is added for it. Then record the new digest here.
      expect({ version, digest }).toEqual({
        version: 36,
        digest: "3be1515edd1a3abc98fb765f57d1120546eea6c1b0f8076b84c717234c90894c",
      })
    } finally {
      database.close()
    }
  })

  it("lets a changes item be a compare in the step from 17, keeping the items and their order", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path)
    old.exec(`${readFileSync(new URL("schemas/17.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 17;
      INSERT INTO projects (position, id, name, cwd) VALUES (1, 'p', 'P', '/p');
      INSERT INTO sessions (position, id, project_id, name) VALUES (1, 's', 'p', 'S');
      INSERT INTO terminals (rowid, id, session_id, handle, cwd, agent_reports, prompted_at,
        saved_at) VALUES (1, 't', 's', 'moth', '/p', '{}', 0, 0);
      INSERT INTO companion_items (rowid, id, session_id, terminal_id, window_id, pointer_key,
        kind, path, name, detail, secret, shown_by, from_terminal, from_handle, version,
        open_asked, shown_at)
        VALUES (7, 'changes', 's', 't', NULL, 'changes:/p', 'changes', '/p', 'Changes · p', '',
          0, 'agent', 't', 'moth', 2, 0, 20),
          (5, 'file', 's', 't', NULL, '/p/a.ts', 'file', '/p/a.ts', 'a.ts', '', 0,
          'person', NULL, NULL, 1, 1, 20);`)
    old.close()
    const migrated = new WorkspaceStore(path)
    expect(
      migrated
        .barItems("t")
        .map(({ id, kind, version, compare }) => ({ id, kind, version, compare })),
    ).toEqual([
      { id: "file", kind: "file", version: 1, compare: undefined },
      { id: "changes", kind: "changes", version: 2, compare: undefined },
    ])
    const compare: ItemRecord = {
      id: "compare",
      sessionId: "s",
      terminalId: "t",
      windowId: null,
      pointerKey: "changes:/p\nmain...feature",
      kind: "changes",
      path: "/p",
      url: null,
      lines: null,
      plan: null,
      name: "Compare · feature",
      detail: "1 file · +1 −0",
      secret: false,
      by: "agent",
      from: { terminalId: "t", handle: "moth" },
      version: 1,
      openAsked: true,
      shownAt: 30,
      observedAt: null,
      compare: { base: "main", head: "feature" },
    }
    migrated.saveItem(compare)
    expect(migrated.item("compare")).toEqual(compare)
    migrated.close()
    const fresh = join(directory(), "fresh.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("lets items be videos and recordings in the step from 18, keeping the items, compares and order", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path)
    old.exec(`${readFileSync(new URL("schemas/18.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 18;
      INSERT INTO projects (position, id, name, cwd) VALUES (1, 'p', 'P', '/p');
      INSERT INTO sessions (position, id, project_id, name) VALUES (1, 's', 'p', 'S');
      INSERT INTO terminals (rowid, id, session_id, handle, cwd, agent_reports, prompted_at,
        saved_at) VALUES (1, 't', 's', 'moth', '/p', '{}', 0, 0);
      INSERT INTO companion_items (rowid, id, session_id, terminal_id, window_id, pointer_key,
        kind, path, name, detail, secret, shown_by, from_terminal, from_handle, version,
        open_asked, shown_at, compare_base, compare_head)
        VALUES (7, 'compare', 's', 't', NULL, 'changes:/p
main...feature', 'changes', '/p',
          'Compare · feature', '', 0, 'agent', 't', 'moth', 2, 0, 20, 'main', 'feature'),
          (5, 'clip', 's', 't', NULL, '/p/demo.mp4', 'file', '/p/demo.mp4', 'demo.mp4', '', 0,
          'agent', 't', 'moth', 1, 1, 20, NULL, NULL);`)
    old.close()
    const migrated = new WorkspaceStore(path)
    expect(
      migrated
        .barItems("t")
        .map(({ id, kind, version, compare }) => ({ id, kind, version, compare })),
    ).toEqual([
      // A video shown before is a file until its next show.
      { id: "clip", kind: "file", version: 1, compare: undefined },
      { id: "compare", kind: "changes", version: 2, compare: { base: "main", head: "feature" } },
    ])
    const video: ItemRecord = {
      ...migrated.item("clip")!,
      kind: "video",
      detail: "1.2 MB MP4",
      version: 2,
    }
    migrated.saveItem(video)
    expect(migrated.item("clip")).toEqual(video)
    const recording: ItemRecord = {
      ...video,
      id: "take",
      pointerKey: "/p/take.mp3",
      kind: "audio",
      path: "/p/take.mp3",
      name: "take.mp3",
      detail: "4.2 MB MP3",
    }
    migrated.saveItem(recording)
    expect(migrated.item("take")).toEqual(recording)
    migrated.close()
    const fresh = join(directory(), "fresh.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("lets items be PDFs in the step from 19, keeping the items, compares and order", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path)
    old.exec(`${readFileSync(new URL("schemas/19.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 19;
      INSERT INTO projects (position, id, name, cwd) VALUES (1, 'p', 'P', '/p');
      INSERT INTO sessions (position, id, project_id, name) VALUES (1, 's', 'p', 'S');
      INSERT INTO terminals (rowid, id, session_id, handle, cwd, agent_reports, prompted_at,
        saved_at) VALUES (1, 't', 's', 'moth', '/p', '{}', 0, 0);
      INSERT INTO companion_items (rowid, id, session_id, terminal_id, window_id, pointer_key,
        kind, path, name, detail, secret, shown_by, from_terminal, from_handle, version,
        open_asked, shown_at, compare_base, compare_head)
        VALUES (7, 'compare', 's', 't', NULL, 'changes:/p
main...feature', 'changes', '/p',
          'Compare · feature', '', 0, 'agent', 't', 'moth', 2, 0, 20, 'main', 'feature'),
          (5, 'report', 's', 't', NULL, '/p/report.pdf', 'file', '/p/report.pdf', 'report.pdf', '', 0,
          'agent', 't', 'moth', 1, 1, 20, NULL, NULL),
          (6, 'clip', 's', 't', NULL, '/p/demo.mp4', 'video', '/p/demo.mp4', 'demo.mp4', '', 0,
          'agent', 't', 'moth', 1, 1, 20, NULL, NULL),
          (8, 'voice', 's', 't', NULL, '/p/voice.mp3', 'audio', '/p/voice.mp3', 'voice.mp3', '', 0,
          'agent', 't', 'moth', 1, 1, 20, NULL, NULL);`)
    old.close()
    const migrated = new WorkspaceStore(path)
    expect(
      migrated
        .barItems("t")
        .map(({ id, kind, version, compare }) => ({ id, kind, version, compare })),
    ).toEqual([
      // A PDF shown before is a file until its next show.
      { id: "report", kind: "file", version: 1, compare: undefined },
      { id: "clip", kind: "video", version: 1, compare: undefined },
      { id: "compare", kind: "changes", version: 2, compare: { base: "main", head: "feature" } },
      { id: "voice", kind: "audio", version: 1, compare: undefined },
    ])
    const pdf: ItemRecord = {
      ...migrated.item("report")!,
      kind: "pdf",
      detail: "1.2 MB PDF",
      version: 2,
    }
    migrated.saveItem(pdf)
    expect(migrated.item("report")).toEqual(pdf)
    migrated.close()
    const fresh = join(directory(), "fresh.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("lets items be folders in the step from 20, keeping the items, PDFs and order", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path)
    old.exec(`${readFileSync(new URL("schemas/20.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 20;
      INSERT INTO projects (position, id, name, cwd) VALUES (1, 'p', 'P', '/p');
      INSERT INTO sessions (position, id, project_id, name) VALUES (1, 's', 'p', 'S');
      INSERT INTO terminals (rowid, id, session_id, handle, cwd, agent_reports, prompted_at,
        saved_at) VALUES (1, 't', 's', 'moth', '/p', '{}', 0, 0);
      INSERT INTO companion_items (rowid, id, session_id, terminal_id, window_id, pointer_key,
        kind, path, name, detail, secret, shown_by, from_terminal, from_handle, version,
        open_asked, shown_at, compare_base, compare_head)
        VALUES (7, 'compare', 's', 't', NULL, 'changes:/p
main...feature', 'changes', '/p',
          'Compare · feature', '', 0, 'agent', 't', 'moth', 2, 0, 20, 'main', 'feature'),
          (5, 'report', 's', 't', NULL, '/p/report.pdf', 'pdf', '/p/report.pdf', 'report.pdf', '', 0,
          'agent', 't', 'moth', 1, 1, 20, NULL, NULL),
          (6, 'render', 's', 't', NULL, '/p/render', 'file', '/p/render', 'render', '', 0,
          'agent', 't', 'moth', 1, 1, 20, NULL, NULL);`)
    old.close()
    const migrated = new WorkspaceStore(path)
    expect(
      migrated
        .barItems("t")
        .map(({ id, kind, version, compare }) => ({ id, kind, version, compare })),
    ).toEqual([
      { id: "report", kind: "pdf", version: 1, compare: undefined },
      { id: "render", kind: "file", version: 1, compare: undefined },
      { id: "compare", kind: "changes", version: 2, compare: { base: "main", head: "feature" } },
    ])
    const folder: ItemRecord = {
      ...migrated.item("render")!,
      kind: "folder",
      pointerKey: "/p/render",
      detail: "/p/render",
      version: 2,
    }
    migrated.saveItem(folder)
    expect(migrated.item("render")).toEqual(folder)
    migrated.close()
    const fresh = join(directory(), "fresh.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("gives each session a revision in the step from 22, keeping its state and visit", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path)
    old.exec(`${readFileSync(new URL("schemas/22.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 22;
      INSERT INTO projects (position, id, name, cwd) VALUES (1, 'p', 'P', '/p');
      INSERT INTO sessions (position, id, project_id, name, client_state, visited_at)
        VALUES (1, 's', 'p', 'S', '{"version":2,"state":{"order":["t"]}}', 7);`)
    old.close()
    const migrated = new WorkspaceStore(path)
    expect(migrated.session("s")).toEqual({
      id: "s",
      projectId: "p",
      name: "S",
      state: '{"version":2,"state":{"order":["t"]}}',
      visitedAt: 7,
      revision: 0,
    })
    // Each change raises it from there.
    migrated.renameSession({ sessionId: "s", name: "Renamed" })
    expect(migrated.revisions()).toEqual({ s: 1 })
    migrated.close()
    const fresh = join(directory(), "fresh.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("keeps devices from the step from 23, which starts with none and keeps the sessions", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path)
    old.exec(`${readFileSync(new URL("schemas/23.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 23;
      INSERT INTO projects (position, id, name, cwd) VALUES (1, 'p', 'P', '/p');
      INSERT INTO sessions (position, id, project_id, name, client_state, visited_at, revision)
        VALUES (1, 's', 'p', 'S', '{"version":2,"state":{}}', 7, 4);`)
    old.close()
    const migrated = new WorkspaceStore(path)
    expect(migrated.session("s")).toMatchObject({ id: "s", revision: 4 })
    expect(migrated.devices.active()).toEqual([])
    migrated.devices.add({
      id: "a".repeat(22),
      name: "Phone",
      secretHash: new Uint8Array(32),
      createdAt: 1,
    })
    expect(migrated.devices.active()).toEqual([
      {
        id: "a".repeat(22),
        name: "Phone",
        createdAt: 1,
        lastSeenAt: null,
        origin: null,
        from: null,
      },
    ])
    migrated.close()
    const fresh = join(directory(), "fresh.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("gives each thread both its projects in the step from 24, keeping every message", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path)
    old.exec(`${readFileSync(new URL("schemas/24.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 24;
      INSERT INTO projects (position, id, name, cwd) VALUES (1, 'p', 'P', '/p');
      INSERT INTO message_threads (id, project_id, first_terminal, second_terminal, hops,
        held_from, held_for, last_at, stopped_at)
        VALUES ('t-1', 'p', 'a', 'b', 2, 2, 'loop', 20, NULL);
      INSERT INTO messages (id, project_id, thread_id, hop, from_kind, from_terminal, from_handle,
        from_agent, from_agent_session, to_terminal, to_handle, to_agent, to_agent_session, text,
        sent_at, state, delivered_at, notified, stopped, from_lead, to_lead, response)
        VALUES ('m-1', 'p', 't-1', 1, 'agent', 'a', 'moth', 'claude', 's-a', 'b', 'fox', 'codex',
          's-b', 'hello', 10, 'delivered', 11, 0, 0, 0, 0, NULL),
        ('m-2', 'p', NULL, 0, 'person', NULL, NULL, NULL, NULL, 'b', 'fox', 'codex', 's-b',
          'yes', 12, 'queued', NULL, 0, 0, 0, 0, '{"askId":"ask-1","subject":"Go?"}');`)
    old.close()
    const migrated = new WorkspaceStore(path)
    expect(migrated.threads()).toEqual([
      {
        id: "t-1",
        between: ["a", "b"],
        projects: ["p", "p"],
        hops: 2,
        heldFrom: 2,
        heldFor: "loop",
        lastAt: 20,
        stoppedAt: null,
      },
    ])
    const messages = migrated.messages()
    expect(messages.map(({ id, projectId, from, to }) => ({ id, projectId, from, to }))).toEqual([
      {
        id: "m-1",
        projectId: "p",
        from: { kind: "agent", terminalId: "a", handle: "moth", agent: "claude", sessionId: "s-a" },
        to: { terminalId: "b", handle: "fox", agent: "codex", sessionId: "s-b" },
      },
      {
        id: "m-2",
        projectId: "p",
        from: { kind: "person" },
        to: { terminalId: "b", handle: "fox", agent: "codex", sessionId: "s-b" },
      },
    ])
    migrated.close()
    const fresh = join(directory(), "fresh.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("adds links in the step from 25, which starts with none and keeps the devices", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path)
    old.exec(`${readFileSync(new URL("schemas/25.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 25;
      INSERT INTO projects (position, id, name, cwd) VALUES (1, 'p', 'P', '/p');
      INSERT INTO devices (id, name, secret_hash, created_at)
        VALUES ('${"a".repeat(22)}', 'Phone', zeroblob(32), 1);`)
    old.close()
    const migrated = new WorkspaceStore(path)
    expect(migrated.projects().map(({ id }) => id)).toEqual(["p"])
    expect(migrated.devices.active()).toEqual([
      {
        id: "a".repeat(22),
        name: "Phone",
        createdAt: 1,
        lastSeenAt: null,
        origin: null,
        from: null,
      },
    ])
    expect(migrated.links.all()).toEqual([])
    const link = {
      runnerId: randomUUID(),
      name: "ubuntu",
      word: "ubuntu",
      reach: { dials: false, keyId: "k".repeat(22), secretHash: new Uint8Array(32) },
      createdAt: 2,
    } as const
    migrated.links.add(link)
    expect(migrated.links.all()).toEqual([link])
    migrated.close()
    const fresh = join(directory(), "fresh.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("adds what linked runners' messages keep in the step from 26, leaving what was there", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const runner = randomUUID()
    const old = new DatabaseSync(path)
    old.exec(`${readFileSync(new URL("schemas/26.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 26;
      INSERT INTO projects (position, id, name, cwd) VALUES (1, 'p', 'P', '/p');
      INSERT INTO links (runner_id, name, word, url, outbound, key_id, secret_hash, created_at)
        VALUES ('${runner}', 'vps', 'vps', NULL, NULL, '${"k".repeat(22)}', zeroblob(32), 1);
      INSERT INTO message_threads (id, first_terminal, second_terminal, first_project,
        second_project, hops, held_from, held_for, last_at, stopped_at)
        VALUES ('t-1', 'a', 'b', 'p', 'p', 1, NULL, NULL, 10, NULL);
      INSERT INTO messages (id, project_id, thread_id, hop, from_kind, from_terminal, from_handle,
        from_agent, from_agent_session, to_terminal, to_handle, to_agent, to_agent_session, text, sent_at,
        state, delivered_at, notified, stopped, from_lead, to_lead)
        VALUES ('m-1', 'p', 't-1', 1, 'agent', 'a', 'moth', 'claude', 's-a', 'b', 'fox', 'codex',
          's-b', 'hello', 10, 'queued', NULL, 0, 0, 0, 0);`)
    old.close()
    const migrated = new WorkspaceStore(path)
    expect(migrated.threads().map(({ id, link }) => [id, link])).toEqual([["t-1", undefined]])
    expect(migrated.messages().map(({ id, state, handed }) => [id, state, handed])).toEqual([
      ["m-1", "queued", undefined],
    ])
    expect(migrated.links.roster(runner)).toBeNull()
    migrated.links.keepRoster(runner, '{"agents":[],"projects":[]}')
    expect(migrated.links.roster(runner)).toBe('{"agents":[],"projects":[]}')
    const shared = "s".repeat(24)
    migrated.saveThread({
      id: "t-2",
      between: ["a", "c"],
      projects: ["p", "p"],
      hops: 1,
      heldFrom: null,
      heldFor: null,
      lastAt: 20,
      stoppedAt: null,
      link: { thread: shared, runner, project: randomUUID(), word: "api", pending: ["stop"] },
    })
    const handed = {
      id: `m-${"x".repeat(24)}`,
      projectId: "p",
      thread: "t-2",
      hop: 1,
      from: {
        kind: "agent",
        terminalId: "a",
        handle: "moth",
        agent: "claude",
        sessionId: "s-a",
        project: "p",
      },
      to: {
        terminalId: "c",
        handle: "owl",
        agent: "codex",
        sessionId: null,
        project: "api",
        runner,
      },
      text: "over there",
      sentAt: 20,
      state: "remote",
      handed: { acceptedAt: 21, state: "delivered", gone: null },
      deliveredAt: 22,
      notified: false,
      stopped: false,
      fromLead: false,
      toLead: false,
    } as const
    migrated.saveMessage(handed)
    expect(migrated.threads().find(({ id }) => id === "t-2")?.link).toEqual({
      thread: shared,
      runner,
      project: expect.any(String),
      word: "api",
      pending: ["stop"],
    })
    expect(migrated.messages().find(({ id }) => id === handed.id)).toEqual(handed)
    // One that runner hasn't accepted yet, for an agent this build doesn't know; one gone
    // there, with why; and one from an agent there, to one here.
    const unaccepted = {
      ...handed,
      id: `m-${"y".repeat(24)}`,
      to: { ...handed.to, agent: "newer" },
      handed: { acceptedAt: null, state: null, gone: null },
      deliveredAt: null,
    } as const
    const gone = {
      ...handed,
      id: `m-${"z".repeat(24)}`,
      handed: { acceptedAt: 21, state: "gone", gone: "@owl@api closed." },
      deliveredAt: null,
    } as const
    const arrived = {
      id: `m-${"w".repeat(24)}`,
      projectId: "p",
      thread: "t-2",
      hop: 2,
      from: { ...handed.from, terminalId: "c", handle: "owl", agent: "codex", runner },
      to: { terminalId: "a", handle: "moth", agent: "claude", sessionId: "s-a", project: "api" },
      text: "back here",
      sentAt: 23,
      state: "queued",
      deliveredAt: null,
      notified: false,
      stopped: false,
      fromLead: false,
      toLead: false,
    } as const
    for (const each of [unaccepted, gone, arrived]) migrated.saveMessage(each)
    const read = (id: string) => migrated.messages().find((each) => each.id === id)
    expect(read(unaccepted.id)).toEqual(unaccepted)
    expect(read(gone.id)).toEqual(gone)
    expect(read(arrived.id)).toEqual(arrived)
    migrated.close()
    const fresh = join(directory(), "fresh.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("carries a workspace from 27, its preferences moved to their own table and stamped as before stamps", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const runner = randomUUID()
    const old = new DatabaseSync(path)
    old.exec(`${readFileSync(new URL("schemas/27.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 27;
      INSERT INTO settings (key, value) VALUES ('person:appearance', '{"theme":"dusk"}');
      INSERT INTO settings (key, value) VALUES ('person:chat-view', 'true');
      INSERT INTO settings (key, value) VALUES ('person.revision', '4');
      INSERT INTO settings (key, value) VALUES ('agentMode', '"swarm"');
      INSERT INTO devices (id, name, secret_hash, created_at)
        VALUES ('${"d".repeat(22)}', 'Phone', zeroblob(32), 1);
      INSERT INTO links (runner_id, name, word, url, outbound, key_id, secret_hash, created_at)
        VALUES ('${runner}', 'vps', 'vps', NULL, NULL, '${"k".repeat(22)}', zeroblob(32), 1);`)
    old.close()
    const migrated = new WorkspaceStore(path)
    expect(migrated.settings.preferences()).toEqual({
      values: { appearance: '{"theme":"dusk"}', "chat-view": "true" },
      at: { appearance: 0, "chat-view": 0 },
      revision: 4,
    })
    // A setting from before stamps counts as 0, and is still read; one never set has none.
    expect(migrated.settings.runner().agentMode).toBe("swarm")
    expect(migrated.settings.personStamps()).toEqual({ agentMode: 0 })
    // The person's change of it is stamped now; a carried one before that is dropped.
    migrated.settings.saveRunner({ agentMode: "solo" }, { at: 50, now: 60 })
    migrated.settings.saveRunner({ agentMode: "herd" }, { at: 40, carried: true, now: 60 })
    expect(migrated.settings.runner().agentMode).toBe("solo")
    expect(migrated.settings.personStamps().agentMode).toBe(50)
    // The device from before keeps its row, a device of this runner's own.
    expect(migrated.devices.find("d".repeat(22))).toMatchObject({ name: "Phone", via: null })
    expect(migrated.links.revokes(runner)).toEqual([])
    migrated.links.keepRevokes(runner, ["d".repeat(22)])
    expect(migrated.links.revokes(runner)).toEqual(["d".repeat(22)])
    migrated.close()
    const fresh = join(directory(), "fresh.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("carries a workspace from 28, its links machines still and one removed kept until told", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const runner = randomUUID()
    const old = new DatabaseSync(path)
    old.exec(`${readFileSync(new URL("schemas/28.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 28;
      INSERT INTO links (runner_id, name, word, url, outbound, key_id, secret_hash, created_at)
        VALUES ('${runner}', 'vps', 'vps', NULL, NULL, '${"k".repeat(22)}', zeroblob(32), 1);`)
    old.close()
    const migrated = new WorkspaceStore(path)
    expect(migrated.links.find(runner)).toMatchObject({ word: "vps" })
    expect(migrated.links.find(runner)?.removedAt).toBeUndefined()
    // Removed: it goes by its runner id until told, which frees its word.
    expect(migrated.links.leave(runner, 5)).toBe(true)
    expect(migrated.links.find(runner)).toMatchObject({ word: runner, removedAt: 5 })
    expect(migrated.links.words().has("vps")).toBe(false)
    expect(migrated.links.relink(runner, "vps")).toBe(true)
    expect(migrated.links.find(runner)?.removedAt).toBeUndefined()
    migrated.close()
    const fresh = join(directory(), "fresh.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("carries a version 29 database forward, its devices bound to no page", ({ directory }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path)
    old.exec(`${readFileSync(new URL("schemas/29.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 29;
      INSERT INTO devices (id, name, secret_hash, created_at)
        VALUES ('${"d".repeat(22)}', 'Phone', zeroblob(32), 1);`)
    old.close()
    const migrated = new WorkspaceStore(path)
    expect(migrated.devices.find("d".repeat(22))).toMatchObject({ name: "Phone", origin: null })
    expect(migrated.devices.origins()).toEqual([])
    migrated.devices.add({
      id: "p".repeat(22),
      name: "Firefox on Android",
      secretHash: new Uint8Array(32),
      createdAt: 2,
      origin: "https://vps.example.com",
    })
    expect(migrated.devices.find("p".repeat(22))?.origin).toBe("https://vps.example.com")
    expect(migrated.devices.origins()).toEqual(["https://vps.example.com"])
    // Sign-ins are told from now on, the newest kept.
    expect(migrated.devices.signIns()).toEqual([])
    const notice = (id: string, at: number) => ({
      id,
      device: { id: "p".repeat(22), name: "Firefox on Android" },
      at,
      read: false,
    })
    migrated.devices.addSignIn(notice("one", 2), 2)
    migrated.devices.addSignIn(notice("two", 3), 2)
    migrated.devices.addSignIn(notice("three", 4), 2)
    expect(migrated.devices.signIns().map(({ id }) => id)).toEqual(["three", "two"])
    expect(migrated.devices.readSignIns({ device: "p".repeat(22) })).toBe(2)
    expect(migrated.devices.signIns().every(({ read }) => read)).toBe(true)
    migrated.close()
    const fresh = join(directory(), "fresh.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("keeps agents' waiting approvals across a reopen, until dropped, but those whose terminal closed", ({
    directory,
    kept,
    store,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const first = kept(path)
    first.saveTerminal(numbered("a", "moth"))
    const approval = {
      requestId: "r1",
      from: "a",
      terminalId: "b",
      sessionId: "s",
      action: { type: "lead" as const, brief: "Review the diff." },
      why: "It knows the code.",
      stage: "ask" as const,
      at: 7,
      call: { type: "lead" as const, request: { to: "fox", message: "Review the diff." } },
    }
    first.keepApproval(approval)
    first.keepApproval({ ...approval, requestId: "r2", from: "gone", at: 8 })
    // Raised: kept as it is now, its time as it was.
    first.keepApproval({ ...approval, stage: "confirm", why: "The user said yes.", at: 9 })
    first.close()
    const again = store(path)
    expect(again.keptApprovals()).toEqual([
      { ...approval, stage: "confirm", why: "The user said yes." },
    ])
    expect(again["database"].prepare("SELECT request_id FROM approvals").all()).toEqual([
      { request_id: "r1" },
    ])
    again.dropApproval("r1")
    expect(again.keptApprovals()).toEqual([])
  })

  it("lets go of a kept approval that no longer reads as one", ({ kept }) => {
    const workspace = kept()
    workspace.saveTerminal(numbered("a", "moth"))
    workspace["database"].exec(`INSERT INTO approvals
      (request_id, from_terminal, terminal_id, session_id, action, stage, at, call)
      VALUES ('r', 'a', 'b', 's', '{"type":"close"}', 'ask', 1, '{"type":"send","request":{}}')`)
    expect(workspace.keptApprovals()).toEqual([])
    expect(workspace["database"].prepare("SELECT * FROM approvals").all()).toEqual([])
  })

  it("carries version 35 forward with no approvals kept, keeping its terminals", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path)
    old.exec(`${readFileSync(new URL("schemas/35.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 35;
      INSERT INTO projects (id, name, cwd) VALUES ('p', 'Shop', '/shop');
      INSERT INTO sessions (id, project_id, name) VALUES ('s', 'p', 'Main');
      INSERT INTO terminals (id, session_id, handle, cwd, agent_reports, saved_at)
        VALUES ('t', 's', 'moth', '/shop', '{}', 3);`)
    old.close()
    const migrated = new WorkspaceStore(path)
    try {
      expect(migrated["database"].prepare("PRAGMA user_version").get()).toEqual({
        user_version: 36,
      })
      expect(migrated.keptApprovals()).toEqual([])
      expect(migrated.terminal("t")).toMatchObject({ id: "t", handle: "moth" })
    } finally {
      migrated.close()
    }
  })

  it("carries version 34 forward, requiring local phones to pair again without exporting their sign-outs", ({
    directory,
    resources,
  }) => {
    const at = 1_900_000_000_000
    const clock = vi.spyOn(Date, "now").mockReturnValue(at)
    resources.defer(() => clock.mockRestore())
    const runner = randomUUID()
    const peer = randomUUID()
    const slot = "a".repeat(26)
    const epoch = "e".repeat(22)
    const member = "m".repeat(22)
    const other = "n".repeat(22)
    const tx = "t".repeat(22)
    const fresh = join(directory(), "fresh.sqlite")
    new WorkspaceStore(fresh).close()
    const created = new DatabaseSync(fresh)
    const expectedSchema = normalisedSchemaOf(created)
    created.close()
    for (const tunnel of [true, false]) {
      const folder = directory()
      const path = join(folder, "workspace.sqlite")
      const old = new DatabaseSync(path)
      old.exec(`${readFileSync(new URL("schemas/34.sql", import.meta.url), "utf8")}
        PRAGMA user_version = 34;
        INSERT INTO settings (key, value) VALUES ('identity.id', '${runner}');
        INSERT INTO projects (id, name, cwd) VALUES ('p', 'Shop', '/shop');
        INSERT INTO sessions (id, project_id, name) VALUES ('s', 'p', 'Main');
        INSERT INTO terminals (id, session_id, handle, cwd, agent_reports, saved_at)
          VALUES ('t', 's', 'moth', '/shop', '{}', 3);
        INSERT INTO messages (id, project_id, hop, from_kind, to_terminal, to_handle, to_agent,
          text, sent_at, state, notified, stopped, from_lead, to_lead)
          VALUES ('m', 'p', 1, 'novadeck', 't', 'moth', 'claude', 'Kept', 3, 'held', 0, 0, 0, 0);
        INSERT INTO devices (id, name, secret_hash, created_at, via_runner, via_device)
          VALUES ('${"c".repeat(22)}', 'Via credential', randomblob(32), 1, '${peer}', '${"v".repeat(22)}');
        INSERT INTO devices (id, name, secret_hash, created_at)
          VALUES ('${"l".repeat(22)}', 'Desktop credential', randomblob(32), 1);
        INSERT INTO devices (id, name, public_key, created_at, via_runner, via_device)
          VALUES ('${"p".repeat(22)}', 'Via key row', randomblob(65), 1, '${peer}', '${"w".repeat(22)}');
        INSERT INTO devices (id, name, public_key, created_at, revoked_at, origin, key_slot, key_epoch, paired_by) VALUES
          ('${"a".repeat(22)}', 'New proved phone', randomblob(65), 8, NULL, 'https://single.example.com', '${slot}', '${epoch}', '${runner}'),
          ('${"b".repeat(22)}', 'Proved revoke', randomblob(65), 8, 9, 'https://single.example.com', '${slot}', '${epoch}', '${runner}'),
          ('${"d".repeat(22)}', 'First forgotten slot', randomblob(65), 1, 2, 'https://oldslot.relay.example.com', '${"b".repeat(26)}', '${"f".repeat(22)}', '${runner}'),
          ('${"f".repeat(22)}', 'Second forgotten slot', randomblob(65), 3, 4, 'https://nextslot.relay.example.com', '${"c".repeat(26)}', '${"g".repeat(22)}', '${runner}'),
          ('${"r".repeat(22)}', 'Ambiguous old revoke', randomblob(65), 1, 3, 'https://single.example.com', NULL, NULL, NULL),
          ('${"s".repeat(22)}', 'Unproved local phone', randomblob(65), 1, NULL, 'https://single.example.com', NULL, NULL, NULL);
        INSERT INTO links (runner_id, name, word, key_id, secret_hash, created_at, revokes, secure_pair)
          VALUES ('${peer}', 'Łódź', 'vps', '${"k".repeat(22)}', randomblob(32), 1, '["old-revoke"]', 1);`)
      if (tunnel)
        old.exec(`INSERT INTO tunnel (id,slot_key,host_key,relay,secret,secret_relay,enabled,rebinding,
          rebind_from,created_at,born,founder,roster_version,origin,epoch,next_epoch,retired,
          legacy_issuer,enabled_at,relay_at,rotation_pending) VALUES
          (1,randomblob(32),randomblob(32),'https://relay.example.com','kept-secret',
          'https://relay.example.com',0,1,'${"b".repeat(26)}',9,1,'${runner}','${"v".repeat(22)}',
          'https://single.example.com','${epoch}','${"x".repeat(22)}','${"r".repeat(22)}',NULL,2,3,1);
          INSERT INTO tunnel_members VALUES ('${member}','${runner}','${slot}',randomblob(32),51,'Here'),
            ('${other}','${peer}','${slot}',randomblob(32),51,'Łódź');
          INSERT INTO tunnel_edges VALUES ('${"k".repeat(22)}','${member}','${other}');
          INSERT INTO tunnel_drops VALUES ('${"d".repeat(22)}','${slot}','${randomUUID()}',randomblob(32),0);
          INSERT INTO tunnel_work VALUES ('${tx}','${runner}','${"h".repeat(43)}',52,'prepared','{}',NULL,'{}');
          INSERT INTO tunnel_lock VALUES (1,'${tx}','${"v".repeat(22)}');`)
      const before = rowsOf(old)
      const columns: Record<string, readonly string[]> = Object.fromEntries(
        Object.keys(before).map((table) => [
          table,
          (old.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map(
            ({ name }) => name,
          ),
        ]),
      )
      old.close()
      for (let reopen = 0; reopen < 2; reopen += 1) {
        clock.mockReturnValue(at + reopen * 60_000)
        new WorkspaceStore(path).close()
        const after = new DatabaseSync(path)
        try {
          expect(after.prepare("PRAGMA user_version").get()?.user_version).toBe(36)
          expect(normalisedSchemaOf(after)).toEqual(expectedSchema)
          expect(after.prepare("PRAGMA foreign_key_check").all()).toEqual([])
          for (const [table, names] of Object.entries(columns))
            expect(
              after
                .prepare(`SELECT ${names.map((name) => `"${name}"`).join(", ")} FROM "${table}"`)
                .all()
                .map((row) => JSON.stringify(row))
                .toSorted(),
            ).toEqual(
              before[table]!.map((json: string) => {
                const row = JSON.parse(json) as Record<string, unknown>
                if (
                  table === "devices" &&
                  ["a".repeat(22), "s".repeat(22)].includes(String(row.id))
                )
                  row.revoked_at = at
                return JSON.stringify(row)
              }).toSorted(),
            )
          expect(after.prepare("SELECT id, key_local_only FROM devices ORDER BY id").all()).toEqual(
            ["a", "b", "c", "d", "f", "l", "p", "r", "s"].map((letter) => ({
              id: letter.repeat(22),
              key_local_only: ["c", "l", "p"].includes(letter) ? 0 : 1,
            })),
          )
          for (const table of Object.keys(rowsOf(after)).filter((name) => !(name in before)))
            expect(after.prepare(`SELECT * FROM "${table}"`).all()).toEqual([])
        } finally {
          after.close()
        }
      }
      expect(readdirSync(folder).some((file) => file.includes(".earlier-"))).toBe(false)
    }
  })

  it("keeps immutable handoff evidence and private candidates after delivery work is drained", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const store = new WorkspaceStore(path)
    const database = store["database"]
    const tx = "t".repeat(22)
    const slot = "a".repeat(26)
    const voter = randomUUID()
    const recipient = randomUUID()
    const id = "d".repeat(22)
    const digest = "g".repeat(43)
    const hash = "h".repeat(43)
    const member = "m".repeat(22)
    const epoch = "e".repeat(22)
    const edge = "k".repeat(22)
    const payload = JSON.stringify({
      key: { kind: "revoke", slot, publicKey: "kept-key", pairedBy: voter },
    })
    database
      .prepare("INSERT INTO tunnel_pending VALUES (?,?,?,'enrol',?)")
      .run(recipient, slot, id, payload)
    database.prepare("UPDATE tunnel_pending SET kind = 'revoke' WHERE peer = ?").run(recipient)
    expect(() => database.exec("UPDATE tunnel_pending SET kind = 'enrol'")).toThrow(
      /pending revoke/,
    )
    database.prepare("INSERT INTO tunnel_revokes VALUES (?,?,?)").run(slot, id, payload)
    database
      .prepare(
        "INSERT INTO tunnel_handoffs (tx,slot,by,phase,digest,recipient,count,hash) VALUES (?,?,?,'vote',?,?,1,?)",
      )
      .run(tx, slot, voter, digest, recipient, hash)
    database
      .prepare("INSERT INTO tunnel_handoff_pages VALUES (?,?,?,'vote',0,?,1,?,?)")
      .run(tx, slot, voter, digest, hash, `[${payload}]`)
    database
      .prepare("INSERT INTO tunnel_handoff_receipts VALUES (?,?,?,?,'vote',1,?,?)")
      .run(tx, slot, voter, recipient, hash, digest)
    database
      .prepare("INSERT INTO tunnel_handoff_applied VALUES (?,?,?,'vote')")
      .run(tx, slot, voter)
    database
      .prepare("INSERT INTO tunnel_routes VALUES (?,?,?,?,?,?)")
      .run(tx, edge, recipient, slot, member, '{"restricted":true}')
    database
      .prepare("INSERT INTO tunnel_route_receipts VALUES (?,?,?,'receipt',?)")
      .run(tx, edge, recipient, digest)
    database
      .prepare("INSERT INTO tunnel_candidates VALUES (?,?,?,randomblob(32),randomblob(32),?)")
      .run(tx, member, slot, '{"secret":"staged-local-secret"}')
    database
      .prepare("INSERT INTO tunnel_snapshots VALUES (?,?,?,?)")
      .run(tx, hash, '{"head":null,"version":"held"}', "[]")
    database
      .prepare("INSERT INTO tunnel_current VALUES (1,?)")
      .run('{"head":null,"version":"committed"}')
    const hostKey = randomBytes(32)
    database
      .prepare("INSERT INTO tunnel_acks VALUES (?,?,?,?,?,?)")
      .run(slot, "https://slot.example.com", epoch, id, member, hostKey)
    database
      .prepare("INSERT INTO tunnel_acks VALUES (?,?,?,?,?,?)")
      .run(slot, "https://slot.example.com", "f".repeat(22), id, member, hostKey)
    database.prepare("INSERT INTO tunnel_retired VALUES (?,?)").run(slot, epoch)
    database.exec("DELETE FROM tunnel_pending")
    for (const table of [
      "tunnel_revokes",
      "tunnel_handoffs",
      "tunnel_handoff_pages",
      "tunnel_handoff_receipts",
      "tunnel_route_receipts",
    ])
      expect(() =>
        database.exec(
          `UPDATE ${table} SET ${table === "tunnel_revokes" ? "payload = '{}'" : "digest = '" + "x".repeat(43) + "'"}`,
        ),
      ).toThrow(/immutable/)
    const before = rowsOf(database)
    store.close()
    for (let reopen = 0; reopen < 2; reopen += 1) {
      const carried = new WorkspaceStore(path)
      expect(rowsOf(carried["database"])).toEqual(before)
      expect(carried.queries.all`SELECT * FROM tunnel_pending`).toEqual([])
      carried.close()
    }
  })

  it("bounds recovery records and rejects malformed pages, pins and local cleanup markers", ({
    store,
  }) => {
    const database = store()["database"]
    const tx = "t".repeat(22)
    const slot = "a".repeat(26)
    const voter = randomUUID()
    const recipient = randomUUID()
    const hash = "h".repeat(43)
    const digest = "d".repeat(43)
    const id = "k".repeat(22)
    database
      .prepare(
        "INSERT INTO tunnel_handoffs (tx,slot,by,phase,digest,recipient,count,hash) VALUES (?,?,?,'vote',?,?,65,?)",
      )
      .run(tx, slot, voter, digest, recipient, hash)
    const page = database.prepare(
      "INSERT INTO tunnel_handoff_pages VALUES (?,?,?,'vote',?,?,65,?,?)",
    )
    for (const [index, payload] of [
      [0, "{}"],
      [0, "not json"],
      [0, JSON.stringify(Array.from({ length: 65 }, () => ({})))],
      [64, "[{},{}]"],
      [0, "[]"],
    ] as const)
      expect(() => page.run(tx, slot, voter, index, digest, hash, payload)).toThrow()
    const snapshot = database.prepare("INSERT INTO tunnel_snapshots VALUES (?,?,?,?)")
    expect(() => snapshot.run(tx, hash, "{}", "{}")).toThrow(/CHECK/)
    expect(() => snapshot.run(tx, hash, "[]", "[]")).toThrow(/CHECK/)
    expect(() =>
      snapshot.run(tx, hash, JSON.stringify({ name: "é".repeat(100_000) }), "[]"),
    ).toThrow(/CHECK/)
    const pending = database.prepare("INSERT INTO tunnel_pending VALUES (?,?,?,?,?)")
    expect(() => pending.run(recipient, slot, id, "cleanup", "{}")).toThrow(/CHECK/)
    expect(() => pending.run(recipient, slot, id, "revoke", "[]")).toThrow(/CHECK/)
    expect(() =>
      database
        .prepare("INSERT INTO tunnel_candidates VALUES (?, ?, ?, zeroblob(31), zeroblob(32), '{}')")
        .run(tx, "m".repeat(22), slot),
    ).toThrow(/CHECK/)
    database
      .prepare(
        "INSERT INTO devices (id,name,public_key,created_at) VALUES (?,'Phone',zeroblob(65),1)",
      )
      .run(id)
    expect(() => database.exec("UPDATE devices SET key_local_only = 2")).toThrow(/CHECK/)
    database.exec("UPDATE devices SET key_local_only = 1")
    expect(database.prepare("SELECT key_local_only FROM devices").get()?.key_local_only).toBe(1)
    expect(() => database.exec("INSERT INTO tunnel_current VALUES (2,'{}')")).toThrow(/CHECK/)
  })

  it("carries populated version 33 workspaces without inventing phone provenance", ({
    directory,
    resources,
  }) => {
    const at = 1_900_000_000_000
    const clock = vi.spyOn(Date, "now").mockReturnValue(at)
    resources.defer(() => clock.mockRestore())
    const issuer = randomUUID()
    const peer = randomUUID()
    const fresh = join(directory(), "fresh.sqlite")
    new WorkspaceStore(fresh).close()
    const reference = new DatabaseSync(fresh)
    const expectedSchema = normalisedSchemaOf(reference)
    reference.close()
    const schema = readFileSync(new URL("schemas/33.sql", import.meta.url), "utf8")
    for (const [identity, enabled, rebinding, tunnel] of [
      [issuer, 1, 0, true],
      [issuer, 0, 0, true],
      [issuer, 0, 1, true],
      [null, 1, 0, true],
      ["not-a-uuid", 0, 0, true],
      [issuer, 0, 0, false],
    ] as const) {
      const folder = directory()
      const path = join(folder, "workspace.sqlite")
      const old = new DatabaseSync(path)
      // Commit each fixture once. Otherwise SQLite flushes a rollback journal for
      // every table, index and insert, which can take a minute on Windows.
      old.exec("BEGIN")
      old.exec(`${schema}
        PRAGMA user_version = 33;
        INSERT INTO projects (id, name, cwd) VALUES ('p', 'Shop', '/shop');
        INSERT INTO sessions (id, project_id, name) VALUES ('s', 'p', 'Main');
        INSERT INTO terminals (id, session_id, handle, cwd, agent_reports, saved_at)
          VALUES ('t', 's', 'moth', '/shop', '{}', 3);
        INSERT INTO messages (id, project_id, hop, from_kind, to_terminal, to_handle, to_agent,
          text, sent_at, state, notified, stopped, from_lead, to_lead)
          VALUES ('m', 'p', 1, 'novadeck', 't', 'moth', 'claude', 'Kept', 3, 'held', 0, 0, 0, 0);
        INSERT INTO devices (id, name, secret_hash, created_at, via_runner, via_device)
          VALUES ('${"c".repeat(22)}', 'Credential', randomblob(32), 1, '${peer}', '${"v".repeat(22)}');
        INSERT INTO devices (id, name, public_key, created_at, revoked_at, origin) VALUES
          ('${"a".repeat(22)}', 'Active wildcard', randomblob(65), 2, NULL, 'https://oldslot.relay.example.com'),
          ('${"r".repeat(22)}', 'Revoked wildcard', randomblob(65), 1, 3, 'https://oldslot.relay.example.com'),
          ('${"s".repeat(22)}', 'Active single', randomblob(65), 4, NULL, 'https://single.example.com'),
          ('${"u".repeat(22)}', 'Revoked single', randomblob(65), 1, 2, 'https://single.example.com');
        INSERT INTO links (runner_id, name, word, key_id, secret_hash, created_at, revokes)
          VALUES ('${peer}', 'Łódź', 'vps', '${"k".repeat(22)}', randomblob(32), 1, '["old-revoke"]');`)
      if (identity !== null)
        old.prepare("INSERT INTO settings (key, value) VALUES ('identity.id', ?)").run(identity)
      if (tunnel)
        old
          .prepare(`INSERT INTO tunnel (id, slot_key, host_key, relay, secret, secret_relay,
          enabled, rebinding, rebind_from, created_at) VALUES
          (1, randomblob(32), randomblob(32), 'https://relay.example.com', 'kept-secret',
            'https://relay.example.com', ?, ?, ?, 9)`)
          .run(enabled, rebinding, rebinding ? "a".repeat(26) : null)
      old.exec("COMMIT")
      const before = rowsOf(old)
      const columns: Record<string, readonly string[]> = Object.fromEntries(
        Object.keys(before).map((table) => [
          table,
          (old.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map(
            ({ name }) => name,
          ),
        ]),
      )
      old.close()
      for (let reopen = 0; reopen < 2; reopen += 1) {
        clock.mockReturnValue(at + reopen * 60_000)
        const carried = new WorkspaceStore(path)
        // A newly generated identity cannot become evidence about an earlier pairing.
        carried.settings.runnerId()
        carried.close()
        const after = new DatabaseSync(path)
        try {
          expect(after.prepare("PRAGMA user_version").get()?.user_version).toBe(36)
          expect(normalisedSchemaOf(after)).toEqual(expectedSchema)
          for (const [table, names] of Object.entries(columns)) {
            if (table === "settings") continue
            expect(
              after
                .prepare(`SELECT ${names.map((name) => `"${name}"`).join(", ")} FROM "${table}"`)
                .all()
                .map((row) => JSON.stringify(row))
                .toSorted(),
            ).toEqual(
              before[table]!.map((json: string) => {
                const row = JSON.parse(json) as Record<string, unknown>
                if (
                  table === "devices" &&
                  ["a".repeat(22), "s".repeat(22)].includes(String(row.id))
                )
                  row.revoked_at = at
                return JSON.stringify(row)
              }).toSorted(),
            )
          }
          expect(
            after.prepare("SELECT DISTINCT key_slot, key_epoch, paired_by FROM devices").all(),
          ).toEqual([{ key_slot: null, key_epoch: null, paired_by: null }])
          expect(after.prepare("SELECT secure_pair FROM links").get()?.secure_pair).toBe(0)
          expect(
            after.prepare("SELECT born, founder, origin, epoch, legacy_issuer FROM tunnel").all(),
          ).toEqual(
            tunnel
              ? [
                  {
                    born: null,
                    founder: null,
                    origin: null,
                    epoch: null,
                    legacy_issuer: identity === issuer ? issuer : null,
                  },
                ]
              : [],
          )
          for (const table of [
            "tunnel_members",
            "tunnel_edges",
            "tunnel_drops",
            "tunnel_work",
            "tunnel_lock",
          ])
            expect(after.prepare(`SELECT * FROM ${table}`).all()).toEqual([])
        } finally {
          after.close()
        }
      }
      expect(readdirSync(folder).some((file) => file.includes(".earlier-"))).toBe(false)
    }
  })

  it("keeps strict membership, change records and one unresolved pool lock", ({ store }) => {
    const database = store()["database"]
    const runner = randomUUID()
    const second = randomUUID()
    const member = "a".repeat(22)
    const other = "b".repeat(22)
    const slot = "a".repeat(26)
    const tx = "t".repeat(22)
    database
      .prepare(`INSERT INTO tunnel_members (member, runner_id, slot, host_key, revision, name)
      VALUES (?, ?, ?, ?, 50, 'Łódź')`)
      .run(member, runner, slot, new Uint8Array(32).fill(1))
    const add =
      database.prepare(`INSERT INTO tunnel_members (member, runner_id, slot, host_key, name)
      VALUES (?, ?, ?, ?, 'Phone')`)
    expect(() => add.run(other, runner, slot, new Uint8Array(32).fill(2))).toThrow(/UNIQUE/)
    expect(() => add.run(other, second, slot, new Uint8Array(32).fill(1))).toThrow(/UNIQUE/)
    add.run(other, second, slot, null)
    expect(() =>
      database.prepare("INSERT INTO tunnel_edges VALUES (?, ?, ?)").run(tx, member, member),
    ).toThrow(/CHECK/)
    expect(() =>
      database.prepare("INSERT INTO tunnel_edges VALUES (?, ?, ?)").run(tx, member, "x".repeat(22)),
    ).toThrow(/FOREIGN KEY/)
    database.prepare("INSERT INTO tunnel_edges VALUES (?, ?, ?)").run(tx, member, other)
    const work = database.prepare(`INSERT INTO tunnel_work
      (tx, coordinator, digest, required_revision, phase, graph, pending)
      VALUES (?, ?, ?, 50, 'prepared', ?, '{}')`)
    for (const graph of ["not json", "[]", JSON.stringify({ text: "é".repeat(100_000) })])
      expect(() => work.run(tx, runner, "d".repeat(43), graph)).toThrow()
    work.run(tx, runner, "d".repeat(43), "{}")
    database.prepare("INSERT INTO tunnel_lock VALUES (1, ?, ?)").run(tx, "v".repeat(22))
    expect(() =>
      database.prepare("INSERT INTO tunnel_lock VALUES (2, ?, ?)").run(tx, "v".repeat(22)),
    ).toThrow(/CHECK/)
    expect(() => database.exec("UPDATE tunnel_work SET decision = '[]'")).toThrow(/CHECK/)
    expect(() => database.exec("UPDATE tunnel_work SET pending = 'null'")).toThrow(/CHECK/)
    expect(() => database.exec("UPDATE tunnel_members SET slot = 'invalid'")).toThrow(/CHECK/)
    expect(() => database.exec("UPDATE tunnel_members SET host_key = zeroblob(31)")).toThrow(
      /CHECK/,
    )
    database.prepare(`INSERT INTO tunnel_drops VALUES (?, ?, ?, NULL, 0)`).run(member, slot, runner)
    database
      .prepare(`INSERT INTO tunnel_drops VALUES (?, ?, ?, NULL, 0)`)
      .run(member, "b".repeat(26), runner)
    expect(database.prepare("SELECT count(*) AS count FROM tunnel_drops").get()?.count).toBe(2)
  })

  it("carries a version 32 database forward, a secret kept for the relay it names and dropped for the default", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const named = join(directory(), "named.sqlite")
    // Version 32 tunnels, on, with a secret: one for the relay the row names, and a server's for
    // its default relay (NOVADECK_TUNNEL_URL), which may have changed since.
    for (const [file, relay] of [
      [named, "'https://relay.example.com'"],
      [path, "NULL"],
    ] as const) {
      const old = new DatabaseSync(file)
      old.exec(`${readFileSync(new URL("schemas/32.sql", import.meta.url), "utf8")}
        PRAGMA user_version = 32;
        INSERT INTO tunnel (id, slot_key, host_key, relay, secret, enabled, created_at)
          VALUES (1, zeroblob(32), zeroblob(32), ${relay}, '${"s".repeat(32)}', 1, 3);`)
      old.close()
    }
    const kept = new WorkspaceStore(named)
    expect(kept.tunnel.get()).toMatchObject({
      relay: "https://relay.example.com",
      secret: "s".repeat(32),
      secretRelay: "https://relay.example.com",
      enabled: true,
      createdAt: 3,
    })
    kept.close()
    // The default's is dropped, everything else kept: the relay asks for it again.
    const migrated = new WorkspaceStore(path)
    expect(migrated.tunnel.get()).toMatchObject({
      relay: null,
      secret: null,
      secretRelay: null,
      enabled: true,
      createdAt: 3,
    })
    migrated.close()
    const after = new DatabaseSync(path)
    try {
      expect(() => after.exec("UPDATE tunnel SET secret_relay = ''")).toThrow(/CHECK/)
    } finally {
      after.close()
    }
    const fresh = join(directory(), "fresh.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("carries a version 31 database forward, its devices as they were and the tunnel unset", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path)
    // A version 31 runner's devices: a credential's and a phone's key.
    old.exec(`${readFileSync(new URL("schemas/31.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 31;
      INSERT INTO devices (id, name, secret_hash, created_at)
        VALUES ('${"m".repeat(22)}', 'Laptop', randomblob(32), 1);
      INSERT INTO devices (id, name, public_key, created_at, origin)
        VALUES ('${"k".repeat(22)}', 'Pixel', zeroblob(65), 2, 'https://slot.novadeck.link');`)
    const before = old.prepare("SELECT * FROM devices ORDER BY rowid").all()
    old.close()
    const migrated = new WorkspaceStore(path)
    // Off and keyless until its owner first turns it on.
    expect(migrated.tunnel.get()).toBeUndefined()
    const keys = { slotKey: new Uint8Array(32).fill(1), hostKey: new Uint8Array(32).fill(2) }
    migrated.tunnel.keys(keys, 5)
    expect(migrated.tunnel.get()).toEqual({
      ...keys,
      relay: null,
      secret: null,
      secretRelay: null,
      founder: null,
      origin: null,
      epoch: null,
      enabled: false,
      rebind: null,
      createdAt: 5,
    })
    // A rebind asked is kept until it's done: from a slot, or from whichever the relay serves.
    migrated.tunnel.set({ rebind: { from: "a".repeat(26) } })
    expect(migrated.tunnel.get()?.rebind).toEqual({ from: "a".repeat(26) })
    migrated.tunnel.set({ rebind: { from: null } })
    expect(migrated.tunnel.get()?.rebind).toEqual({ from: null })
    migrated.tunnel.set({ rebind: null })
    expect(migrated.tunnel.get()?.rebind).toBeNull()
    migrated.tunnel.set({
      enabled: true,
      relay: "https://relay.example.com",
      secret: "s".repeat(32),
    })
    // New keys keep the relay, its secret and the switch.
    migrated.tunnel.keys(
      { slotKey: new Uint8Array(32).fill(3), hostKey: new Uint8Array(32).fill(4) },
      6,
    )
    expect(migrated.tunnel.get()).toMatchObject({
      relay: "https://relay.example.com",
      secret: "s".repeat(32),
      enabled: true,
      createdAt: 6,
    })
    migrated.close()
    const after = new DatabaseSync(path)
    try {
      expect(after.prepare("SELECT * FROM devices ORDER BY rowid").all()).toEqual(
        before.map((row) => ({
          ...row,
          key_slot: null,
          key_epoch: null,
          paired_by: null,
          key_local_only: row.public_key === null ? 0 : 1,
          revoked_at: row.public_key === null ? row.revoked_at : expect.any(Number),
        })),
      )
      // One row only, and keys of 32 bytes.
      expect(() =>
        after.exec(`INSERT INTO tunnel (id, slot_key, host_key, created_at)
          VALUES (2, zeroblob(32), zeroblob(32), 1)`),
      ).toThrow(/CHECK/)
      expect(() => after.exec("UPDATE tunnel SET host_key = zeroblob(31)")).toThrow(/CHECK/)
      expect(() => after.exec("UPDATE tunnel SET rebind_from = 'short'")).toThrow(/CHECK/)
    } finally {
      after.close()
    }
    const fresh = join(directory(), "fresh.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("carries a version 30 database forward, every device the credential's it was", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path)
    const runner = "8ba4a381-0d5e-4c4a-9f1e-2b7c3d4e5f60"
    // One of each kind a version 30 runner keeps: the owner's minted device (bound to no page), a
    // page's, one minted for a frontend of a linked runner, one revoked and one expired, with a
    // sign-in still to tell of.
    old.exec(`${readFileSync(new URL("schemas/30.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 30;
      INSERT INTO devices (id, name, secret_hash, created_at, last_seen_at)
        VALUES ('${"m".repeat(22)}', 'Laptop', randomblob(32), 1, 9);
      INSERT INTO devices (id, name, secret_hash, created_at, origin)
        VALUES ('${"d".repeat(22)}', 'Phone', zeroblob(32), 1, 'https://vps.example.com');
      INSERT INTO devices (id, name, secret_hash, created_at, via_runner, via_device)
        VALUES ('${"v".repeat(22)}', 'Tablet', zeroblob(32), 1, '${runner}', '${"t".repeat(22)}');
      INSERT INTO devices (id, name, secret_hash, created_at, revoked_at)
        VALUES ('${"r".repeat(22)}', 'Old', zeroblob(32), 2, 3);
      INSERT INTO devices (id, name, secret_hash, created_at, expires_at)
        VALUES ('${"e".repeat(22)}', 'Spent', zeroblob(32), 2, 4);
      INSERT INTO device_sign_ins (id, device_id, name, at)
        VALUES ('s1', '${"d".repeat(22)}', 'Phone', 1);`)
    const before = old.prepare("SELECT * FROM devices ORDER BY rowid").all()
    old.close()
    const migrated = new WorkspaceStore(path)
    expect(migrated.devices.find("m".repeat(22))).toMatchObject({ lastSeenAt: 9, publicKey: null })
    expect(migrated.devices.find("d".repeat(22))).toMatchObject({
      name: "Phone",
      origin: "https://vps.example.com",
      publicKey: null,
    })
    expect(migrated.devices.findVia({ runner, device: "t".repeat(22) })?.id).toBe("v".repeat(22))
    expect(migrated.devices.find("r".repeat(22))?.revokedAt).toBe(3)
    expect(migrated.devices.find("e".repeat(22))?.expiresAt).toBe(4)
    expect(migrated.devices.signIns()).toMatchObject([{ device: { id: "d".repeat(22) } }])
    migrated.close()
    // Every row and column as it was, the new column empty, in the same order.
    const after = new DatabaseSync(path)
    try {
      expect(
        after
          .prepare("SELECT * FROM devices ORDER BY rowid")
          .all()
          .map(({ public_key: key, ...row }) => {
            expect(key).toBeNull()
            return row
          }),
      ).toEqual(
        before.map((row) => ({
          ...row,
          key_slot: null,
          key_epoch: null,
          paired_by: null,
          key_local_only: 0,
        })),
      )
    } finally {
      after.close()
    }
    const reopened = new WorkspaceStore(path)
    expect(reopened.devices.find("d".repeat(22))?.secretHash).toHaveLength(32)
    // A phone's key on the tunnel is a device too, with no secret.
    const key = new Uint8Array(65).fill(4)
    reopened.devices.add({
      id: "k".repeat(22),
      name: "Pixel",
      publicKey: key,
      createdAt: 4,
      origin: "https://slot.novadeck.link",
    })
    expect(reopened.devices.find("k".repeat(22))).toMatchObject({ secretHash: null })
    reopened.close()
    // A row is one kind or the other, never both or neither.
    const raw = new DatabaseSync(path)
    try {
      expect(() =>
        raw.exec(`INSERT INTO devices (id, name, created_at) VALUES ('${"n".repeat(22)}', 'N', 5)`),
      ).toThrow(/CHECK/)
      expect(() =>
        raw.exec(`INSERT INTO devices (id, name, secret_hash, public_key, created_at)
          VALUES ('${"b".repeat(22)}', 'B', zeroblob(32), zeroblob(65), 5)`),
      ).toThrow(/CHECK/)
    } finally {
      raw.close()
    }
    const fresh = join(directory(), "fresh.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("keeps a thread across two projects until either goes, with its messages' address words", async ({
    directory,
    store: open,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const store = open(path)
    const api = await store.createProject({ id: randomUUID(), name: "Api", cwd: directory() })
    const web = await store.createProject({ id: randomUUID(), name: "Web", cwd: directory() })
    store.saveThread({
      id: "t-1",
      between: ["a", "b"],
      projects: [api.id, web.id],
      hops: 1,
      heldFrom: null,
      heldFor: null,
      lastAt: 10,
      stoppedAt: null,
    })
    store.saveMessage({
      id: "m-1",
      projectId: api.id,
      thread: "t-1",
      hop: 1,
      from: {
        kind: "agent",
        terminalId: "a",
        handle: "moth",
        agent: "claude",
        sessionId: "s-a",
        project: "api",
      },
      to: { terminalId: "b", handle: "fox", agent: "codex", sessionId: "s-b", project: "web" },
      text: "hello",
      sentAt: 10,
      state: "queued",
      deliveredAt: null,
      notified: false,
      stopped: false,
      fromLead: false,
      toLead: false,
    })
    expect(store.threads().map(({ projects }) => projects)).toEqual([[api.id, web.id]])
    expect(store.messages().map(({ from, to }) => [from, to])).toEqual([
      [
        {
          kind: "agent",
          terminalId: "a",
          handle: "moth",
          agent: "claude",
          sessionId: "s-a",
          project: "api",
        },
        { terminalId: "b", handle: "fox", agent: "codex", sessionId: "s-b", project: "web" },
      ],
    ])
    // The recipient's project goes: the thread and its message go with it, though the
    // message's own project stays.
    store.removeProject(web.id)
    expect(store.threads()).toEqual([])
    expect(store.messages()).toEqual([])
  })

  it("raises a session's revision with every change, and changes its state in part", async ({
    directory,
    store: open,
  }) => {
    const store = open()
    const project = await store.createProject({
      id: "11111111-1111-4111-8111-111111111111",
      name: "P",
      cwd: directory(),
    })
    const session = store.createSession({
      id: "22222222-2222-4222-8222-222222222222",
      projectId: project.id,
      name: "S",
    })
    expect(
      store.saveSession({
        sessionId: session.id,
        state: '{"state":{"order":["a"]}}',
        visitedAt: 1,
      }),
    ).toBe(1)
    const revision = store.changeSession({
      sessionId: session.id,
      patch: { unset: [], set: [{ path: ["state", "bars", "a"], value: { open: true } }] },
      visitedAt: undefined,
      maxLength: 1000,
    })
    expect(revision).toBe(2)
    expect(store.session(session.id)).toMatchObject({
      state: '{"state":{"order":["a"],"bars":{"a":{"open":true}}}}',
      visitedAt: 1,
      revision: 2,
    })
    // A patch it can't apply changes nothing.
    expect(() =>
      store.changeSession({
        sessionId: session.id,
        patch: { unset: [], set: [{ path: ["state", "order", "x"], value: 1 }] },
        visitedAt: 5,
        maxLength: 1000,
      }),
    ).toThrow("holds no object")
    expect(store.session(session.id)).toMatchObject({ visitedAt: 1, revision: 2 })
  })

  it("lets items be 3D models in the step from 21, keeping the items, folders and order", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const old = new DatabaseSync(path)
    old.exec(`${readFileSync(new URL("schemas/21.sql", import.meta.url), "utf8")}
      PRAGMA user_version = 21;
      INSERT INTO projects (position, id, name, cwd) VALUES (1, 'p', 'P', '/p');
      INSERT INTO sessions (position, id, project_id, name) VALUES (1, 's', 'p', 'S');
      INSERT INTO terminals (rowid, id, session_id, handle, cwd, agent_reports, prompted_at,
        saved_at) VALUES (1, 't', 's', 'moth', '/p', '{}', 0, 0);
      INSERT INTO companion_items (rowid, id, session_id, terminal_id, window_id, pointer_key,
        kind, path, name, detail, secret, shown_by, from_terminal, from_handle, version,
        open_asked, shown_at, compare_base, compare_head)
        VALUES (7, 'compare', 's', 't', NULL, 'changes:/p
main...feature', 'changes', '/p',
          'Compare · feature', '', 0, 'agent', 't', 'moth', 2, 0, 20, 'main', 'feature'),
          (5, 'part', 's', 't', NULL, '/p/part.stl', 'file', '/p/part.stl', 'part.stl', '', 0,
          'agent', 't', 'moth', 1, 1, 20, NULL, NULL),
          (9, 'report', 's', 't', NULL, '/p/report.pdf', 'pdf', '/p/report.pdf', 'report.pdf', '', 0,
          'agent', 't', 'moth', 1, 1, 20, NULL, NULL),
          (6, 'clip', 's', 't', NULL, '/p/demo.mp4', 'video', '/p/demo.mp4', 'demo.mp4', '', 0,
          'agent', 't', 'moth', 1, 1, 20, NULL, NULL),
          (8, 'voice', 's', 't', NULL, '/p/voice.mp3', 'audio', '/p/voice.mp3', 'voice.mp3', '', 0,
          'agent', 't', 'moth', 1, 1, 20, NULL, NULL),
          (4, 'render', 's', 't', NULL, '/p/render', 'folder', '/p/render', 'render', '/p/render', 0,
          'agent', 't', 'moth', 2, 1, 20, NULL, NULL);`)
    old.close()
    const migrated = new WorkspaceStore(path)
    expect(
      migrated
        .barItems("t")
        .map(({ id, kind, version, compare }) => ({ id, kind, version, compare })),
    ).toEqual([
      // A model shown before is a file until its next show.
      { id: "render", kind: "folder", version: 2, compare: undefined },
      { id: "part", kind: "file", version: 1, compare: undefined },
      { id: "clip", kind: "video", version: 1, compare: undefined },
      { id: "compare", kind: "changes", version: 2, compare: { base: "main", head: "feature" } },
      { id: "voice", kind: "audio", version: 1, compare: undefined },
      { id: "report", kind: "pdf", version: 1, compare: undefined },
    ])
    const model: ItemRecord = {
      ...migrated.item("part")!,
      kind: "model",
      detail: "1.2 MB STL",
      version: 2,
    }
    migrated.saveItem(model)
    expect(migrated.item("part")).toEqual(model)
    migrated.close()
    const fresh = join(directory(), "fresh.sqlite")
    new WorkspaceStore(fresh).close()
    const [carried, created] = [path, fresh].map((file) => {
      const database = new DatabaseSync(file)
      try {
        return normalisedSchemaOf(database)
      } finally {
        database.close()
      }
    })
    expect(carried).toEqual(created)
  })

  it("refuses a compare with one ref of its two", ({ directory }) => {
    const path = join(directory(), "workspace.sqlite")
    new WorkspaceStore(path).close()
    const database = new DatabaseSync(path)
    try {
      database.exec(`
        INSERT INTO projects (position, id, name, cwd) VALUES (1, 'p', 'P', '/p');
        INSERT INTO sessions (position, id, project_id, name) VALUES (1, 's', 'p', 'S');
        INSERT INTO terminals (rowid, id, session_id, handle, cwd, agent_reports, prompted_at,
          saved_at) VALUES (1, 't', 's', 'moth', '/p', '{}', 0, 0);`)
      expect(() =>
        database.exec(`INSERT INTO companion_items (id, session_id, terminal_id, pointer_key, kind,
          path, name, detail, secret, shown_by, from_terminal, from_handle, version, open_asked,
          shown_at, compare_base) VALUES ('c', 's', 't', 'k', 'changes', '/p', 'C', '', 0,
          'agent', 't', 'moth', 1, 0, 1, 'main')`),
      ).toThrow(/CHECK/)
    } finally {
      database.close()
    }
  })

  it("refuses a database from before word handles by its schema version, keeping its terminals", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    new WorkspaceStore(path).close()
    const old = new DatabaseSync(path, { enableForeignKeyConstraints: false })
    // Numbered handles' tables had the same columns; only the version tells them apart.
    old.exec(`
      PRAGMA user_version = 1;
      INSERT INTO terminals (id, session_id, cwd, agent_reports, saved_at, handle)
        VALUES ('a', 's', '/', '{}', 1, 't3');
    `)
    old.close()
    expect(() => new WorkspaceStore(path)).toThrow(
      /earlier build: its schema is version 1, older than the oldest this build carries \(6\)\./,
    )
    const database = new DatabaseSync(path)
    try {
      expect(database.prepare("SELECT handle FROM terminals").all()).toEqual([{ handle: "t3" }])
      expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(1)
    } finally {
      database.close()
    }
  })

  it("refuses a database from before murmur titles, which has no murmur_title", ({ directory }) => {
    const path = join(directory(), "workspace.sqlite")
    new WorkspaceStore(path).close()
    const old = new DatabaseSync(path)
    old.exec("ALTER TABLE terminals DROP COLUMN murmur_title")
    old.close()
    expect(() => new WorkspaceStore(path)).toThrow(/expects murmur_title TEXT/)
  })

  it("sets an earlier build's database aside with its log, so a new one starts in its place", ({
    directory,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    for (const suffix of ["", "-wal", "-shm"]) writeFileSync(`${path}${suffix}`, suffix || "db")
    const aside = setAsideWorkspace(path, new Date("2026-10-14T12:00:00.000Z"))
    expect(aside).toBe(`${path}.earlier-2026-10-14T12-00-00-000Z`)
    for (const suffix of ["", "-wal", "-shm"]) {
      expect(existsSync(`${path}${suffix}`)).toBe(false)
      expect(readFileSync(`${aside}${suffix}`, "utf8")).toBe(suffix || "db")
    }
  })

  it("refuses a database an earlier build wrote, naming it and why", ({ directory }) => {
    const path = join(directory(), "workspace.sqlite")
    // The terminals table as an early runner wrote it, before it kept a schema version.
    const old = new DatabaseSync(path)
    old.exec(`
      CREATE TABLE terminals (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, cwd TEXT NOT NULL,
        agents TEXT NOT NULL, prompted_at REAL, transcript TEXT, updated_at REAL NOT NULL) STRICT;
      INSERT INTO terminals VALUES ('a', 's', '/', '{}', NULL, NULL, 1);
    `)
    old.close()
    let refusal: unknown
    try {
      new WorkspaceStore(path).close()
    } catch (error) {
      refusal = error
    }
    expect(refusal).toBeInstanceOf(Error)
    const { message } = refusal as Error
    expect(message).toContain(path)
    expect(message).toContain("it has tables but no schema version")
    expect(refusal).toBeInstanceOf(EarlierWorkspaceError)
    // Nothing was changed: the old terminal is there, and nothing was added.
    const database = new DatabaseSync(path)
    try {
      expect(database.prepare("SELECT id FROM terminals").all()).toEqual([{ id: "a" }])
      expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(0)
      expect(
        database.prepare("SELECT name FROM sqlite_schema WHERE name = 'messages'").get(),
      ).toBeUndefined()
    } finally {
      database.close()
    }
  })

  it("refuses a messages table whose recipient session can't be null", ({ directory, store }) => {
    const path = join(directory(), "workspace.sqlite")
    store(path).close()
    const database = new DatabaseSync(path)
    database.exec(`
      DROP TABLE messages;
      CREATE TABLE messages (id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
        thread_id TEXT NOT NULL, hop INTEGER NOT NULL, from_terminal TEXT NOT NULL,
        from_handle TEXT NOT NULL, from_agent TEXT, from_session TEXT,
        to_terminal TEXT NOT NULL, to_handle TEXT NOT NULL, to_agent TEXT NOT NULL,
        to_session TEXT NOT NULL, text TEXT NOT NULL, sent_at REAL NOT NULL,
        state TEXT NOT NULL, delivered_at REAL, notified INTEGER NOT NULL) STRICT;
    `)
    database.close()
    expect(() => new WorkspaceStore(path)).toThrow(/messages table differs .*to_session/)
  })

  it.skipIf(process.platform === "win32")(
    "creates private storage without changing existing parent permissions",
    ({ directory, store }) => {
      const existing = directory()
      chmodSync(existing, 0o755)
      const path = join(existing, "private", "metadata", "workspace.sqlite")
      store(path)
      expect(statSync(existing).mode & 0o777).toBe(0o755)
      expect(statSync(join(existing, "private")).mode & 0o777).toBe(0o700)
      expect(statSync(join(existing, "private", "metadata")).mode & 0o777).toBe(0o700)
      expect(statSync(path).mode & 0o777).toBe(0o600)
    },
  )
})

// A kept terminal of session s, by its id and handle.
const numbered = (id: string, handle: string) => ({
  id,
  sessionId: "s",
  cwd: "/",
  agents: {},
  promptedAt: null,
  handle,
  naming: { person: null, opener: null, murmur: null, own: null, summary: null },
  openedBy: null,
  ledBy: null,
  command: null,
  lastProgram: null,
  work: null,
})

describe("a store's transactions", () => {
  it("throw the failure that ended them, even when SQLite already rolled back", ({ store }) => {
    const workspace = store()
    // As SQLite does itself after a full disk or an I/O error.
    const full = new Error("database or disk is full")
    expect(() =>
      workspace["transaction"](() => {
        workspace["database"].exec("ROLLBACK")
        throw full
      }),
    ).toThrow(full)
    // The store goes on: the next transaction begins and commits.
    expect(workspace["transaction"](() => "done")).toBe("done")
  })
})

const closedRecord = (id: string, over: Partial<ClosedRecord> = {}): ClosedRecord => ({
  id,
  projectId: "p",
  sessionId: "s",
  handle: "moth",
  naming: {
    person: "Mine",
    opener: { title: "Server" },
    murmur: { title: "Fixing login" },
    own: { title: "Login bug" },
    summary: "Fixes the login bug.",
  },
  agent: "claude",
  lastProgram: "claude",
  command: "claude",
  cwd: "/shop/sub",
  agents: { claude: { sessionId: "cs", seq: 2 } },
  interruptions: [{ sessionId: "cs", step: 3, at: 9 }],
  transcript: null,
  closedAt: 1_000,
  closedBy: null,
  ...over,
})

describe("closed terminals", () => {
  it("keep what restores them, and list a project's newest first without transcripts", ({
    kept,
  }) => {
    const workspace = kept()
    workspace["database"].exec(
      "INSERT INTO projects (id, name, cwd) VALUES ('q', 'Other', '/other')",
    )
    workspace.insertClosed(closedRecord("a", { closedAt: 1_000 }))
    workspace.insertClosed(
      closedRecord("b", { closedAt: 3_000, agent: null, transcript: "screen", closedBy: "fox" }),
    )
    workspace.insertClosed(closedRecord("c", { closedAt: 2_000 }))
    workspace.insertClosed(closedRecord("d", { projectId: "q" }))
    const listed = workspace.closed("p")
    expect(listed.map(({ id }) => id)).toEqual(["b", "c", "a"])
    const { transcript: _, ...expected } = closedRecord("a")
    expect(listed[2]).toEqual(expected)
    expect(listed[0]).not.toHaveProperty("transcript")
    expect(listed[0]).toMatchObject({ agent: null, closedBy: "fox", projectId: "p" })
    expect(workspace.closed("q").map(({ id }) => id)).toEqual(["d"])
    expect(workspace.closed("nobody")).toEqual([])
  })

  it("tell the folders of every project's closed terminals an agent ran in", ({ kept }) => {
    const workspace = kept()
    expect(workspace.closedAgentFolders()).toEqual([])
    workspace.insertClosed(closedRecord("a", { agent: null, cwd: "/plain" }))
    expect(workspace.closedAgentFolders()).toEqual([])
    workspace.insertClosed(closedRecord("b", { agent: "codex", cwd: "/shop" }))
    workspace.insertClosed(closedRecord("c", { agent: "pi", cwd: "/shop" }))
    expect(workspace.closedAgentFolders()).toEqual(["/shop"])
  })

  it("read one row whole, with its transcript, and replace one of the same id", ({ kept }) => {
    const workspace = kept()
    workspace.insertClosed(closedRecord("a", { transcript: "screen" }))
    expect(workspace.closedTerminal("a")).toEqual(closedRecord("a", { transcript: "screen" }))
    expect(workspace.closedTerminal("nope")).toBeUndefined()
    workspace.insertClosed(closedRecord("a", { closedAt: 5, transcript: null }))
    expect(workspace.closed("p")).toHaveLength(1)
    expect(workspace.closedTerminal("a")).toMatchObject({ closedAt: 5, transcript: null })
  })

  it("refuse a row of a project that doesn't exist", ({ kept }) => {
    expect(() => kept().insertClosed(closedRecord("a", { projectId: "nope" }))).toThrow(
      expect.objectContaining({ code: "NOT_FOUND" }),
    )
  })

  it("go one at a time, or all before a time, and with their project", ({ kept }) => {
    const workspace = kept()
    for (const [id, closedAt] of [
      ["a", 100],
      ["b", 200],
      ["c", 300],
    ] as const)
      workspace.insertClosed(closedRecord(id, { closedAt }))
    expect(workspace.removeClosed("a")).toBe(true)
    expect(workspace.removeClosed("a")).toBe(false)
    expect(workspace.pruneClosed(200)).toEqual([])
    expect(workspace.pruneClosed(201)).toEqual(["b"])
    expect(workspace.closed("p").map(({ id }) => id)).toEqual(["c"])
    workspace["database"].exec("DELETE FROM projects WHERE id = 'p'")
    expect(workspace.closedTerminal("c")).toBeUndefined()
  })

  it("stay when their agent is disconnected, and outlive their session", ({ kept }) => {
    const workspace = kept()
    workspace.insertClosed(closedRecord("a"))
    workspace.saveTerminal({
      ...numbered("t", "fox"),
      agents: { claude: { sessionId: "cs", seq: 1 } },
    })
    workspace.forgetAgent("claude")
    expect(workspace.terminal("t")?.agents).toEqual({})
    expect(workspace.closedTerminal("a")?.agents).toMatchObject({ claude: { sessionId: "cs" } })
    workspace["database"].exec("DELETE FROM sessions WHERE id = 's'")
    expect(workspace.closedTerminal("a")).toBeDefined()
  })

  it("lose their transcripts and murmur's titles as the open terminals do", ({ kept }) => {
    const workspace = kept()
    workspace.insertClosed(closedRecord("a", { transcript: "TOKEN=hunter2" }))
    workspace.clearTranscripts()
    expect(workspace.closedTerminal("a")).toMatchObject({ transcript: null, agent: "claude" })
    workspace.clearMurmurTitles()
    expect(workspace.closedTerminal("a")?.naming).toMatchObject({
      murmur: null,
      own: { title: "Login bug" },
    })
  })

  it("lose transcripts that are not sealed when found at a start, the sealed kept", ({ kept }) => {
    const workspace = kept()
    const sealed = sealedText("", keptTerminal(workspace, "session", "owl"))
    workspace.insertClosed(closedRecord("plain", { transcript: "TOKEN=hunter2" }))
    workspace.insertClosed(closedRecord("sealed", { transcript: sealed }))
    workspace.forgetUnsealed(sealedShape)
    expect(workspace.closedTerminal("plain")?.transcript).toBeNull()
    expect(workspace.closedTerminal("sealed")?.transcript).toBe(sealed)
  })
})

describe("a terminal's ran flag", () => {
  it("starts unset, is set once and for good, and survives saves", ({ kept }) => {
    const workspace = kept()
    workspace.saveTerminal(numbered("a", "moth"))
    expect(workspace.terminalRan("a")).toBe(false)
    workspace.saveTerminal({ ...numbered("a", "moth"), ran: true })
    workspace.saveTerminal({ ...numbered("a", "moth"), cwd: "/elsewhere" })
    expect(workspace.terminalRan("a")).toBe(true)
    // The runner's flag is what is written, and a save never lowers it.
    workspace.saveTerminal({ ...numbered("b", "owl"), ran: true })
    expect(workspace.terminalRan("b")).toBe(true)
    workspace.saveTerminal({ ...numbered("b", "owl"), ran: false })
    expect(workspace.terminalRan("b")).toBe(true)
    expect(workspace.terminalRan("nope")).toBe(false)
  })
})

describe("saved terminals", () => {
  it("keep where the person interrupted turns, by step, and drop what isn't shaped as one", ({
    directory,
    kept,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const first = kept(path)
    const interruptions = [
      { sessionId: "g", step: -1, at: 10 },
      { sessionId: "g", step: 4, at: 20 },
    ]
    first.saveTerminal({ ...numbered("a", "moth"), interruptions })
    first.saveTerminal({ ...numbered("b", "owl") })
    expect(first.terminal("a")?.interruptions).toEqual(interruptions)
    // Saved again without them, it keeps none.
    first.saveTerminal({ ...numbered("b", "owl"), interruptions: [] })
    expect(first.terminal("b")?.interruptions).toEqual([])
    first.close()
    const raw = new DatabaseSync(path)
    raw.exec(`
      UPDATE terminals SET interruptions = 'not json' WHERE id = 'b';
      INSERT INTO terminals (id, session_id, cwd, agent_reports, saved_at, handle, interruptions)
        VALUES ('c', 's', '/', '{}', 1, 'fox',
          '[{"sessionId":"g","step":2,"at":5},{"step":"3","at":6},{"sessionId":"g","step":1.5,"at":7}]');
    `)
    raw.close()
    const second = kept(path)
    expect(second.terminal("a")?.interruptions).toEqual(interruptions)
    expect(second.terminal("b")?.interruptions).toEqual([])
    expect(second.terminal("c")?.interruptions).toEqual([{ sessionId: "g", step: 2, at: 5 }])
    // A listing leaves them out, as it does the screen.
    expect(second.terminals("s").find(({ id }) => id === "a")).not.toHaveProperty("interruptions")
  })

  it("keep what a session was doing and when its turn ended in its agent's report, and read a row saved without them as having none", async ({
    directory,
    kept,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const first = kept(path)
    first.saveTerminal({
      ...numbered("a", "moth"),
      agents: { claude: { sessionId: "abc", seq: 2, turn: "running", endedAt: 1234 } },
    })
    first.saveTerminal({
      ...numbered("b", "owl"),
      agents: {
        claude: { sessionId: "def", seq: 3, turn: "waking" },
        codex: { sessionId: "x", seq: 1 },
      },
    })
    first.close()
    // A row an earlier build saved holds no turn in its JSON, and the schema is unchanged.
    const raw = new DatabaseSync(path)
    raw.exec(`
      INSERT INTO terminals (id, session_id, cwd, agent_reports, saved_at, handle)
        VALUES ('c', 's', '/', '{"claude":{"sessionId":"old","seq":1}}', 1, 'fox');
    `)
    raw.close()
    const reopened = kept(path)
    expect(reopened.terminal("a")?.agents).toEqual({
      claude: { sessionId: "abc", seq: 2, turn: "running", endedAt: 1234 },
    })
    expect(reopened.terminal("b")?.agents).toEqual({
      claude: { sessionId: "def", seq: 3, turn: "waking" },
      codex: { sessionId: "x", seq: 1 },
    })
    expect(reopened.terminal("c")?.agents).toEqual({ claude: { sessionId: "old", seq: 1 } })
  })

  it("keep what restores a terminal, in the owner-only metadata file", async ({
    directory,
    kept,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const first = kept(path)
    const terminal = {
      id: randomUUID(),
      sessionId: "s",
      cwd: "/work",
      agents: { claude: { sessionId: "abc", seq: 2 } },
      promptedAt: 1_000,
      handle: "owl",
      naming: {
        person: null,
        opener: { title: "API author" },
        murmur: { title: "Building the API" },
        own: { title: "Users API" },
        summary: "Builds the API.\nThen its tests.",
      },
      openedBy: "fox",
      ledBy: "fox",
      command: "claude",
      lastProgram: "claude",
      work: {
        session: "claude:abc",
        first: "Build the users API",
        latest: "Now add paging",
        folders: { "/work/src": 4 },
        activeAt: 2_000,
        personAt: 1_500,
      },
    }
    first.saveTerminal({ ...terminal, transcript: "screen" })
    // Saving without a transcript leaves the saved one as it is.
    first.saveTerminal({ ...terminal, cwd: "/work/sub" })
    first.close()
    const reopened = kept(path)
    expect(reopened.terminal(terminal.id)).toEqual({
      ...terminal,
      handleGivenAt: expect.any(Number),
      cwd: "/work/sub",
      interruptions: [],
      transcript: "screen",
      savedAt: expect.any(Number),
    })
    expect(reopened.terminalIdentity(terminal.id)).toEqual({
      handle: "owl",
      // What names it, each layer and who gave it, survives a reload, as who opened it does.
      naming: terminal.naming,
      openedBy: "fox",
      ledBy: "fox",
    })
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600)
    reopened.clearTranscripts()
    expect(reopened.terminal(terminal.id)?.transcript).toBeNull()
    reopened.removeTerminal(terminal.id)
    expect(reopened.terminal(terminal.id)).toBeUndefined()
  })

  it("reads back a work kept without the folders written in, as one that lists them", ({
    directory,
    kept,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const first = kept(path)
    const old = keptTerminal(first, "session", "owl")
    const newer = keptTerminal(first, "session", "fox")
    const asStored = { session: "claude:abc", first: null, latest: null, folders: {}, activeAt: 1 }
    const wrote = [{ folder: "/tmp/out", at: 5 }]
    for (const [id, work] of [
      [old, asStored],
      [newer, { ...asStored, wrote }],
    ] as const) {
      const {
        savedAt: _saved,
        handleGivenAt: _given,
        interruptions: _kept,
        ...terminal
      } = first.terminal(id)!
      first.saveTerminal({ ...terminal, work })
    }
    first.close()
    const reopened = kept(path)
    expect(reopened.terminal(old)?.work).toEqual(asStored)
    expect(reopened.terminal(newer)?.work).toEqual({ ...asStored, wrote })
  })

  it("forgets every transcript that is not sealed, scrubbing the file and its log", ({
    directory,
    kept,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const shape = sealedShape
    const first = kept(path)
    const plain = keptTerminal(first, "session", "owl")
    const sealed = keptTerminal(first, "session", "fox")
    // The shortest a real sealed value is, an empty screen's.
    const value = sealedText("", sealed)
    expect(value).toHaveLength(shape.prefix.length + shape.minChars)
    first.saveTerminal({ ...first.terminal(plain)!, transcript: "TOKEN=hunter2" })
    first.saveTerminal({ ...first.terminal(sealed)!, transcript: value })
    // Plain text that only starts like a sealed value, and one a character too short.
    const lookalike = keptTerminal(first, "session", "elk")
    first.saveTerminal({ ...first.terminal(lookalike)!, transcript: "v1.4.2 released\n$ " })
    const short = keptTerminal(first, "session", "ant")
    first.saveTerminal({ ...first.terminal(short)!, transcript: value.slice(0, -1) })
    // Base64's alphabet, but not a whole number of its four-character groups.
    const ragged = keptTerminal(first, "session", "bee")
    first.saveTerminal({ ...first.terminal(ragged)!, transcript: `${value}A` })
    // A full transcript's worth, sealed: kept, however long.
    const long = keptTerminal(first, "session", "yak")
    const longValue = sealedText("x".repeat(256 * 1024), long)
    first.saveTerminal({ ...first.terminal(long)!, transcript: longValue })
    first.close()

    const next = kept(path)
    next.forgetUnsealed(shape)
    expect(next.terminal(plain)?.transcript).toBeNull()
    expect(next.terminal(sealed)?.transcript).toBe(value)
    expect(next.terminal(lookalike)?.transcript).toBeNull()
    expect(next.terminal(short)?.transcript).toBeNull()
    expect(next.terminal(ragged)?.transcript).toBeNull()
    expect(next.terminal(long)?.transcript).toBe(longValue)
    // Scrubbed from the file and its log at once, not a moment later.
    expect(holds(path, "TOKEN=hunter2") || holds(`${path}-wal`, "TOKEN=hunter2")).toBe(false)
    // Nothing left to forget.
    next.forgetUnsealed(shape)
    expect(next.terminal(sealed)?.transcript).toBe(value)
  })

  it("keep murmur's title and the agent's summary beside the person's and the opener's title", ({
    directory,
    kept,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const workspace = kept(path)
    const opener = { title: "Server" }
    const murmur = { title: "Fixing login" }
    const own = { title: "Login bug" }
    const summary = "Fixes the login bug."
    workspace.saveTerminal({
      ...numbered("a", "fox"),
      naming: { person: "Mine", opener, murmur, own, summary },
    })
    expect(workspace.terminal("a")?.naming).toEqual({
      person: "Mine",
      opener,
      murmur,
      own,
      summary,
    })
    // Taking the person's title away leaves the other layers.
    expect(workspace.renameTerminal("a", null)).toBe(true)
    expect(workspace.terminalIdentity("a")?.naming).toEqual({
      person: null,
      opener,
      murmur,
      own,
      summary,
    })
    // The summary and murmur's title change apart.
    const next = { title: "Fixing signup" }
    workspace.saveTerminal({
      ...numbered("a", "fox"),
      naming: { person: null, opener, murmur: next, own, summary },
    })
    expect(workspace.terminals().map(({ naming }) => naming)).toEqual([
      { person: null, opener, murmur: next, own, summary },
    ])
    workspace.saveTerminal({
      ...numbered("a", "fox"),
      naming: { person: null, opener, murmur: null, own: null, summary: null },
    })
    expect(workspace.terminal("a")?.naming).toEqual({
      person: null,
      opener,
      murmur: null,
      own: null,
      summary: null,
    })
    workspace.close()
  })

  it("overwrite what they forget, which may hold secrets, and empty their log after", async ({
    directory,
    kept,
    resources,
  }) => {
    fakeClock(resources, ["setTimeout", "clearTimeout"])
    const cwd = directory()
    const path = join(cwd, "workspace.sqlite")
    const workspace = kept(path)
    const project = await workspace.createProject({ id: randomUUID(), name: "P", cwd })
    const session = workspace.createSession({
      id: randomUUID(),
      projectId: project.id,
      name: "S",
    })
    const terminal = (transcript: string, agentSession = "s1") => {
      const id = randomUUID()
      workspace.saveTerminal({
        ...numbered(id, id),
        sessionId: session.id,
        agents: { codex: { sessionId: agentSession, at: 1 } } as never,
        transcript,
      })
      return id
    }
    // Each way something is forgotten: what it held, and the forgetting.
    const forgetting: [string, string, () => void][] = [
      [
        "transcripts",
        "SECRET_TRANSCRIPT_ONE",
        () => (terminal("SECRET_TRANSCRIPT_ONE"), workspace.clearTranscripts()),
      ],
      [
        "a terminal",
        "SECRET_TRANSCRIPT_TWO",
        () => workspace.removeTerminal(terminal("SECRET_TRANSCRIPT_TWO")),
      ],
      [
        "an agent",
        "SECRET_AGENT_SESSION",
        () => (terminal("", "SECRET_AGENT_SESSION"), workspace.forgetAgent("codex")),
      ],
      [
        "messages",
        "SECRET_MESSAGE_TEXT",
        () => {
          const id = randomUUID()
          const sent = { ...message(id, "queued"), projectId: project.id, thread: id }
          workspace.saveThread({
            id,
            between: ["a", "b"],
            projects: [project.id, project.id],
            hops: 1,
            heldFrom: null,
            heldFor: null,
            lastAt: 1,
            stoppedAt: null,
          })
          workspace.saveMessage({ ...sent, text: "SECRET_MESSAGE_TEXT" })
          workspace.removeMessages([id])
        },
      ],
      [
        "threads",
        "SECRET_THREAD_ID",
        () => {
          const between = ["a", "b"] as const
          const thread = {
            between,
            projects: [project.id, project.id] as const,
            hops: 1,
            heldFrom: null,
            heldFor: null,
            lastAt: 1,
            stoppedAt: null,
          }
          workspace.saveThread({ ...thread, id: "SECRET_THREAD_ID" })
          workspace.removeThreads(["SECRET_THREAD_ID"])
        },
      ],
      [
        "an item",
        "SECRET_ITEM_DETAIL",
        () => {
          const shown = item(session.id, keptTerminal(workspace, session.id, "haze"), "/work/x")
          workspace.saveItem({ ...shown, detail: "SECRET_ITEM_DETAIL" })
          workspace.removeItem(shown.id)
        },
      ],
      [
        "an item docked over",
        "SECRET_REPLACED_DETAIL",
        () => {
          const there = keptTerminal(workspace, session.id, "volt")
          const shown = item(session.id, there, "/work/y", {
            detail: "SECRET_REPLACED_DETAIL",
          })
          workspace.saveItem(shown)
          const moving = item(session.id, keptTerminal(workspace, session.id, "dusk"), "/work/y")
          workspace.saveItem(moving)
          workspace.dockItem(moving.id, there)
        },
      ],
      [
        "a closed terminal",
        "SECRET_CLOSED_TRANSCRIPT",
        () => {
          const id = randomUUID()
          workspace.insertClosed({
            ...closedRecord(id),
            projectId: project.id,
            sessionId: session.id,
            transcript: "SECRET_CLOSED_TRANSCRIPT",
          })
          workspace.removeClosed(id)
        },
      ],
      [
        "a replaced closed terminal",
        "SECRET_REPLACED_TRANSCRIPT",
        () => {
          const id = randomUUID()
          const row = { ...closedRecord(id), projectId: project.id, sessionId: session.id }
          workspace.insertClosed({ ...row, transcript: "SECRET_REPLACED_TRANSCRIPT" })
          workspace.insertClosed({ ...row, transcript: null })
        },
      ],
      [
        "a pruned closed terminal",
        "SECRET_PRUNED_TRANSCRIPT",
        () => {
          workspace.insertClosed({
            ...closedRecord(randomUUID()),
            projectId: project.id,
            sessionId: session.id,
            transcript: "SECRET_PRUNED_TRANSCRIPT",
          })
          workspace.pruneClosed(Date.now() + 1)
        },
      ],
      [
        "murmur's titles",
        "SECRET_MURMUR_TITLE",
        () => {
          const naming = { person: null, opener: null, own: null, summary: null }
          workspace.saveTerminal({
            ...numbered(randomUUID(), "raven"),
            sessionId: session.id,
            naming: { ...naming, murmur: { title: "SECRET_MURMUR_TITLE" } },
          })
          workspace.clearMurmurTitles()
        },
      ],
    ]
    for (const [what, secret, forget] of forgetting) {
      forget()
      // Its checkpoint waits a moment, for whatever else is forgotten meanwhile.
      vi.advanceTimersByTime(999)
      expect(statSync(`${path}-wal`).size, what).toBeGreaterThan(0)
      vi.advanceTimersByTime(1)
      expect(statSync(`${path}-wal`).size, what).toBe(0)
      expect(holds(path, secret), what).toBe(false)
    }
    // A project goes with all it held; closing empties the log at once.
    terminal("SECRET_PROJECT_TRANSCRIPT")
    workspace.removeProject(project.id)
    workspace.close()
    expect(holds(path, "SECRET_PROJECT_TRANSCRIPT")).toBe(false)
    expect(holds(`${path}-wal`, "SECRET_PROJECT_TRANSCRIPT")).toBe(false)
  })

  it("write through a log as private as the database, so a save never flushes the disk", ({
    directory,
    kept,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const workspace = kept(path)
    workspace.saveTerminal({
      id: randomUUID(),
      sessionId: "s",
      cwd: "/",
      agents: {},
      promptedAt: null,
      handle: "moth",
      naming: { person: null, opener: null, murmur: null, own: null, summary: null },
      openedBy: null,
      ledBy: null,
      command: null,
      lastProgram: null,
      work: null,
    })
    const database = new DatabaseSync(path, { readOnly: true })
    try {
      expect(database.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" })
    } finally {
      database.close()
    }
    if (process.platform !== "win32")
      for (const file of [`${path}-wal`, `${path}-shm`])
        expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it("keep every terminal until it is closed, listed by session in the order they came", ({
    kept,
  }) => {
    const workspace = kept()
    const ids = Array.from({ length: 130 }, () => randomUUID())
    for (const [index, id] of ids.entries())
      workspace.saveTerminal({
        id,
        sessionId: index % 2 ? "odd" : "even",
        cwd: "/",
        agents: {},
        promptedAt: null,
        handle: `moth${index + 1}`,
        naming: { person: null, opener: null, murmur: null, own: null, summary: null },
        openedBy: null,
        ledBy: null,
        command: null,
        lastProgram: null,
        work: null,
      })
    expect(workspace.terminal(ids[0]!)).toBeDefined()
    expect(workspace.terminals()).toHaveLength(130)
    expect(workspace.terminals("odd").map(({ id }) => id)).toEqual(ids.filter((_, i) => i % 2))
    expect(workspace.terminals("odd")[0]).not.toHaveProperty("transcript")
  })

  it("list a session's terminals in the order they were created, whatever their handles", ({
    kept,
  }) => {
    const workspace = kept()
    for (const [id, handle] of [
      ["b", "owl"],
      ["j", "moth"],
      ["a", "crow2"],
    ] as const)
      workspace.saveTerminal(numbered(id, handle))
    // Saved again, a terminal keeps its place.
    workspace.saveTerminal(numbered("b", "owl"))
    expect(workspace.terminals("s").map(({ id }) => id)).toEqual(["b", "j", "a"])
    expect(workspace.terminals().map(({ id }) => id)).toEqual(["b", "j", "a"])
  })

  it("list terminals in the order their handles were given, though saved in another", ({
    kept,
  }) => {
    const workspace = kept()
    const moth = workspace.giveHandle("s")
    const fox = workspace.giveHandle("s")
    // fox's create finished first, so its row was saved before moth's.
    workspace.saveTerminal(numbered("second", fox))
    workspace.saveTerminal(numbered("first", moth))
    expect(workspace.terminals("s").map(({ id }) => id)).toEqual(["first", "second"])
    expect(workspace.terminals().map(({ id }) => id)).toEqual(["first", "second"])
  })

  it("rename a kept terminal, and keep each session's given handles across restarts", ({
    directory,
    kept,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const order = handleOrder("s")
    const first = kept(path)
    expect(first.giveHandle("s")).toBe(order[0])
    expect(first.giveHandle("s")).toBe(order[1])
    first.saveTerminal({
      id: "a",
      sessionId: "s",
      cwd: "/",
      agents: {},
      promptedAt: null,
      handle: order[0]!,
      naming: { person: null, opener: null, murmur: null, own: null, summary: null },
      openedBy: null,
      ledBy: null,
      command: null,
      lastProgram: null,
      work: null,
    })
    expect(first.renameTerminal("a", "API author")).toBe(true)
    expect(first.renameTerminal("missing", "x")).toBe(false)
    first.close()
    const reopened = kept(path)
    expect(reopened.terminal("a")?.naming).toEqual({
      person: "API author",
      opener: null,
      murmur: null,
      own: null,
      summary: null,
    })
    expect(reopened.giveHandle("s")).toBe(order[2])
    // Taking the person's title away leaves it automatic.
    expect(reopened.renameTerminal("a", null)).toBe(true)
    expect(reopened.terminalIdentity("a")?.naming.person).toBeNull()
  })

  it("rest a handle for an hour after its terminal is closed, through a restart too", ({
    directory,
    kept,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const first = kept(path)
    const moth = first.giveHandle("s")
    first.saveTerminal(numbered("a", moth))
    const fox = first.giveHandle("s")
    first.saveTerminal(numbered("b", fox))
    first.removeTerminal("a")
    first.close()
    const reopened = kept(path)
    const next = reopened.giveHandle("s")
    const order = handleOrder("s")
    expect([moth, fox]).toEqual(order.slice(0, 2))
    expect(next).toBe(order[2])
    expect([moth, fox, next]).not.toContain(order[3])
  })

  it("prefer a word whose letter no open terminal of the session starts with, whatever other sessions have open", ({
    kept,
  }) => {
    const workspace = kept()
    const [first, second, third] = handleOrder("s") as [string, string, string]
    // Another session of the project holds the first word, so it is not given at all.
    workspace.saveTerminal({ ...numbered("b", first), sessionId: "elsewhere" })
    // A terminal open here shares the second word's letter, so the third comes first.
    workspace.saveTerminal(numbered("a", `${second[0]}zz`))
    expect(workspace.giveHandle("s")).toBe(third)
    workspace.saveTerminal(numbered("c", third))
    // Closing it frees the letter, but its word rests; the next word of that letter is the second.
    workspace.removeTerminal("a")
    expect(workspace.giveHandle("s")).toBe(second)
  })

  it("hold a handle for the whole project: no session gives what another session's terminal has", ({
    kept,
  }) => {
    const workspace = kept()
    const order = handleOrder("s")
    workspace.saveTerminal({ ...numbered("b", order[0]!), sessionId: "elsewhere" })
    workspace.saveTerminal({ ...numbered("c", order[1]!), sessionId: "other" })
    expect(workspace.giveHandle("s")).toBe(order[2])
    expect(workspace.giveHandle("session")).not.toBe(order[0])
  })

  it("hold a handle several terminals share while any does, as terminals made before the rule do", ({
    kept,
  }) => {
    const workspace = kept()
    const now = Date.now()
    workspace.saveTerminal(numbered("a", "moth"))
    workspace.saveTerminal({ ...numbered("b", "moth"), sessionId: "other" })
    // Each handle given goes to a terminal, which holds it.
    const give = (id: string, at: number) => {
      const handle = workspace.giveHandle("elsewhere", ["moth", "fox", "owl", "crow"], {
        now: at,
        cooldown: 1_000,
      })
      workspace.saveTerminal({ ...numbered(id, handle), sessionId: "elsewhere" })
      return handle
    }
    expect(give("c", now)).toBe("fox")
    workspace.removeTerminal("a")
    // The other still holds it, whatever the cooldown.
    expect(give("d", now + 5_000)).toBe("owl")
    workspace.removeTerminal("b")
    expect(give("e", now + 5_000)).toBe("crow")
    expect(give("f", now + 5_000)).toBe("moth")
  })

  it("give a word the project never gave before one freed, and the one freed longest ago after", ({
    kept,
  }) => {
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      const workspace = kept()
      const words = ["moth", "fox", "owl"]
      const cooldown = 1_000
      const give = (now: number) => workspace.giveHandle("s", words, { now, cooldown })
      vi.setSystemTime(1_000_000)
      const given = [give(1_000_000), give(1_000_000), give(1_000_000)]
      expect(given).toEqual(words)
      given.forEach((handle, index) => workspace.saveTerminal(numbered(`t${index}`, handle)))
      // fox goes first, then moth; owl is still held.
      vi.setSystemTime(1_000_100)
      workspace.removeTerminal("t1")
      vi.setSystemTime(1_000_200)
      workspace.removeTerminal("t0")
      // Both rest: the words come again with a letter.
      expect(give(1_000_900)).toBe("mothz")
      // After the cooldown, the freed ones come back before any suffix, oldest freed first.
      expect(give(1_001_200)).toBe("fox")
      expect(give(1_001_200)).toBe("moth")
      expect(give(1_001_200)).toBe("owlz")
    } finally {
      vi.useRealTimers()
    }
  })

  it("let a freed word go only once the cooldown has passed, and its own terminal sooner", ({
    kept,
  }) => {
    const workspace = kept()
    const words = ["moth"]
    workspace.giveHandle("s", words, { now: 0 })
    workspace.saveTerminal(numbered("a", "moth"))
    const start = Date.now()
    workspace.removeTerminal("a")
    const cooldown = 60_000
    const give = (now: number) => workspace.giveHandle("s", words, { now, cooldown })
    // Every word resting: the next round's word.
    const resting = give(start + cooldown - 1_000)
    expect(resting).toBe("mothz")
    expect(
      workspace.claimHandle("s", "moth", "b", { now: start + cooldown - 1_000, cooldown }),
    ).toBe(false)
    // The terminal that closed may take it back at once; once taken, nobody else may.
    expect(workspace.claimHandle("s", "moth", "a", { now: start + 1, cooldown })).toBe(true)
    expect(workspace.claimHandle("s", "moth", "b", { now: start + 2, cooldown })).toBe(false)
    workspace.releaseHandle("s", "moth", "a")
    const freed = Date.now()
    expect(workspace.claimHandle("s", "moth", "b", { now: freed + cooldown, cooldown })).toBe(true)
  })

  it("rest a handle from when its terminal first freed it, not again when it lets go", ({
    kept,
  }) => {
    const workspace = kept()
    const words = ["moth"]
    const cooldown = 60_000
    workspace.saveTerminal(numbered("a", "moth"))
    const start = Date.now()
    workspace.removeTerminal("a")
    // Its record lets go of the handle later: the rest does not start over.
    workspace.releaseHandle("s", "moth", "a", start + 50_000)
    expect(workspace.giveHandle("s", words, { now: start + cooldown + 1_000, cooldown })).toBe(
      "moth",
    )
  })

  it("hold a handle for a record the runner still has, though its row is gone", ({ kept }) => {
    const workspace = kept()
    const words = ["moth", "fox"]
    const later = Date.now() + 10 * 3_600_000
    workspace.saveTerminal(numbered("a", "moth"))
    workspace.removeTerminal("a")
    expect(workspace.giveHandle("s", words, { now: later, holding: ["moth"] })).toBe("fox")
    expect(workspace.claimHandle("s", "moth", "a", { now: later, holding: ["moth"] })).toBe(false)
    expect(workspace.claimHandle("s", "moth", "a", { now: later })).toBe(true)
  })

  it("start a handle's rest when a session is deleted with its terminals, and drop the pool with the project", async ({
    kept,
  }) => {
    const workspace = kept()
    workspace.saveTerminal(numbered("a", "moth"))
    workspace.removeSession("s")
    const pooled = (handle: string) =>
      workspace["database"]
        .prepare("SELECT freed_at, freed_by FROM project_handles WHERE handle = ?")
        .get(handle)
    expect(pooled("moth")).toEqual({ freed_at: expect.any(Number), freed_by: "a" })
    // A session of the project gives something else while it rests.
    expect(workspace.giveHandle("other", ["moth", "fox"])).toBe("fox")
    workspace.removeProject("p")
    expect(workspace["database"].prepare("SELECT 1 FROM project_handles").all()).toEqual([])
  })

  it("keep a reused handle's terminal after the others in the listing, not in its old place", ({
    kept,
  }) => {
    const workspace = kept()
    const words = ["moth", "fox", "owl"]
    const give = (now: number) => workspace.giveHandle("s", words, { now, cooldown: 1_000 })
    for (const [id, handle] of [
      ["a", give(0)],
      ["b", give(0)],
    ] as const)
      workspace.saveTerminal(numbered(id, handle))
    workspace.removeTerminal("a")
    // owl is new, then moth comes back after its cooldown, to the newest terminal.
    workspace.saveTerminal(numbered("c", give(0)))
    const reused = give(Date.now() + 5_000)
    expect(reused).toBe("moth")
    workspace.saveTerminal(numbered("d", reused))
    expect(workspace.terminals("s").map(({ id }) => id)).toEqual(["b", "c", "d"])
    expect(workspace.terminals().map(({ id }) => id)).toEqual(["b", "c", "d"])
    // Saved again, with a changed title, nothing moves.
    workspace.saveTerminal(numbered("b", "fox"))
    expect(workspace.terminals("s").map(({ id }) => id)).toEqual(["b", "c", "d"])
  })

  it("keep when a terminal was given its handle, through saves, and give a new one for a new handle", ({
    kept,
  }) => {
    const workspace = kept()
    const before = Date.now()
    const moth = workspace.giveHandle("s", ["moth", "fox"])
    workspace.saveTerminal(numbered("a", moth))
    const given = workspace.terminal("a")!.handleGivenAt
    expect(given).toBeGreaterThanOrEqual(before)
    expect(workspace.handleGivenAt("s", "moth")).toBe(given)
    workspace.saveTerminal({ ...numbered("a", moth), cwd: "/elsewhere" })
    expect(workspace.terminal("a")!.handleGivenAt).toBe(given)
    expect(workspace.terminals("s")[0]!.handleGivenAt).toBe(given)
    // A move to another session of the project keeps the handle, and when it was given.
    workspace.saveTerminal({ ...numbered("a", moth), sessionId: "other" })
    expect(workspace.terminal("a")!.handleGivenAt).toBe(given)
    // Another handle is given at its own time, and the old one starts to rest.
    workspace.saveTerminal({ ...numbered("a", "fox"), sessionId: "other" })
    expect(workspace.terminal("a")!.handleGivenAt).toBeGreaterThanOrEqual(given)
    expect(
      workspace["database"]
        .prepare("SELECT freed_by FROM project_handles WHERE handle = 'moth'")
        .get(),
    ).toEqual({ freed_by: "a" })
  })

  it("keep when a handle was given across a restore taking it back, not across another terminal's", ({
    kept,
  }) => {
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      const workspace = kept()
      vi.setSystemTime(1_000_000)
      const moth = workspace.giveHandle("s", ["moth", "fox"])
      workspace.saveTerminal(numbered("a", moth))
      const given = workspace.terminal("a")!.handleGivenAt
      expect(given).toBe(1_000_000)
      vi.setSystemTime(1_010_000)
      workspace.removeTerminal("a")
      // Restored within the hour as another terminal, from a's History row.
      vi.setSystemTime(1_020_000)
      expect(workspace.claimHandle("s", moth, "a")).toBe(true)
      workspace.saveTerminal(numbered("a2", moth))
      expect(workspace.terminal("a2")!.handleGivenAt).toBe(given)
      expect(workspace.handleGivenAt("s", moth)).toBe(given)
      // A terminal that takes it after another's rest is given it afresh.
      workspace.removeTerminal("a2")
      vi.setSystemTime(1_020_000 + 2 * handleCooldown)
      expect(workspace.claimHandle("s", moth, "c")).toBe(true)
      workspace.saveTerminal(numbered("c", moth))
      expect(workspace.terminal("c")!.handleGivenAt).toBe(1_020_000 + 2 * handleCooldown)
    } finally {
      vi.useRealTimers()
    }
  })

  it("refuse a direct save of a handle resting for another terminal, and give it afresh once rested", ({
    kept,
  }) => {
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      const workspace = kept()
      vi.setSystemTime(1_000_000)
      workspace.saveTerminal(numbered("a", "moth"))
      const first = workspace["database"]
        .prepare("SELECT handle_seq AS seq FROM terminals WHERE id = 'a'")
        .get() as { seq: number }
      workspace.removeTerminal("a")
      vi.setSystemTime(1_000_000 + handleCooldown - 1)
      expect(() => workspace.saveTerminal(numbered("b", "moth"))).toThrow(/resting/)
      expect(workspace.terminal("b")).toBeUndefined()
      // The terminal that went may be saved again, and a terminal already holding it still is.
      vi.setSystemTime(1_000_000 + handleCooldown)
      workspace.saveTerminal(numbered("b", "moth"))
      const second = workspace["database"]
        .prepare("SELECT handle_seq AS seq FROM terminals WHERE id = 'b'")
        .get() as { seq: number }
      expect(second.seq).toBeGreaterThan(first.seq)
      expect(workspace.terminal("b")!.handleGivenAt).toBe(1_000_000 + handleCooldown)
      // A duplicate's close leaves the other's saves alone.
      workspace.saveTerminal({ ...numbered("c", "moth"), sessionId: "other" })
      workspace.removeTerminal("c")
      workspace.saveTerminal(numbered("b", "moth"))
    } finally {
      vi.useRealTimers()
    }
  })

  it("hold the handle of a create that never ended for a cooldown from the draw, through a restart too", ({
    directory,
    kept,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const first = kept(path)
    const cooldown = 60_000
    const drawn = Date.now()
    expect(first.giveHandle("s", ["moth", "fox"], { now: drawn, cooldown })).toBe("moth")
    first.close()
    const reopened = kept(path)
    // No terminal, no record: it was a create a crash ended, and rests from when it began.
    expect(reopened.giveHandle("s", ["moth", "fox"], { now: drawn + cooldown - 1, cooldown })).toBe(
      "fox",
    )
    expect(reopened.claimHandle("s", "moth", "b", { now: drawn + cooldown - 1, cooldown })).toBe(
      false,
    )
    expect(reopened.claimHandle("s", "moth", "b", { now: drawn + cooldown, cooldown })).toBe(true)
  })

  it("give the words again with a letter once a session has given them all", ({ kept }) => {
    const workspace = kept()
    const all = handleWords.map(() => workspace.giveHandle("s"))
    expect(new Set(all)).toEqual(new Set(handleWords))
    expect(workspace.giveHandle("s")).toMatch(/^[a-z]+z$/)
  })

  it("refuse two terminals with one handle in a session", ({ kept }) => {
    const workspace = kept()
    workspace.saveTerminal(numbered("a", "moth"))
    expect(() => workspace.saveTerminal(numbered("b", "moth"))).toThrow(/UNIQUE/)
    workspace.saveTerminal({ ...numbered("b", "moth"), sessionId: "other" })
    expect(workspace.terminals().map(({ id }) => id)).toEqual(["a", "b"])
  })

  it("keep transcripts until they are turned off", ({ kept }) => {
    const workspace = kept()
    expect(workspace.settings.runner()).toEqual({
      transcripts: true,
      welcomed: false,
      inboxOrder: [],
      inboxSnoozed: [],
      inboxHistory: [],
      hibernateAfterMinutes: 60,
      worktrees: true,
      keepMain: true,
      agentModes: true,
      agentMode: "herd",
      shippingGate: false,
      nova: true,
      tourHelp: false,
      murmur: false,
      computerUse: false,
      shell: "system",
    })
    workspace.settings.saveRunner({ transcripts: false })
    workspace.settings.saveRunner({ welcomed: true })
    expect(workspace.settings.runner()).toEqual({
      transcripts: false,
      welcomed: true,
      inboxOrder: [],
      inboxSnoozed: [],
      inboxHistory: [],
      hibernateAfterMinutes: 60,
      worktrees: true,
      keepMain: true,
      agentModes: true,
      agentMode: "herd",
      shippingGate: false,
      nova: true,
      tourHelp: false,
      murmur: false,
      computerUse: false,
      shell: "system",
    })
  })

  it("keep how long idle agents wait before they are stopped, and the default for an old off", ({
    kept,
  }) => {
    const workspace = kept()
    expect(workspace.settings.runner().hibernateAfterMinutes).toBe(60)
    workspace.settings.saveRunner({ hibernateAfterMinutes: 240 })
    expect(workspace.settings.runner().hibernateAfterMinutes).toBe(240)
    // Off, as an older UI still sends it, is no longer a choice: the wait chosen stays.
    workspace.settings.saveRunner({ hibernateAfterMinutes: null })
    expect(workspace.settings.runner().hibernateAfterMinutes).toBe(240)
    // Off, as an older build saved it, reads as the default.
    workspace.settings["saveSetting"]("hibernateAfterMinutes", "null")
    expect(workspace.settings.runner().hibernateAfterMinutes).toBe(60)
    // A value that can't be read is the default, not off.
    workspace.settings.saveRunner({ hibernateAfterMinutes: 0 })
    expect(workspace.settings.runner().hibernateAfterMinutes).toBe(60)
  })

  it("keep how agents work together, Herd until another is picked", ({ kept }) => {
    const workspace = kept()
    expect(workspace.settings.runner().agentMode).toBe("herd")
    workspace.settings.saveRunner({ agentMode: "solo" })
    expect(workspace.settings.runner().agentMode).toBe("solo")
    workspace.settings.saveRunner({ agentMode: "swarm" })
    expect(workspace.settings.runner().agentMode).toBe("swarm")
    workspace.settings.saveRunner({ agentMode: "herd" })
    expect(workspace.settings.runner().agentMode).toBe("herd")
    // A mode a newer build saved, which this one doesn't know, reads as Herd.
    workspace.settings.saveRunner({ agentMode: "hive" as "herd" })
    expect(workspace.settings.runner().agentMode).toBe("herd")
  })

  it("keep the shell new terminals start in, the system's until another is picked", ({ kept }) => {
    const workspace = kept()
    expect(workspace.settings.runner().shell).toBe("system")
    workspace.settings.saveRunner({ shell: "fish" })
    expect(workspace.settings.runner().shell).toBe("fish")
    workspace.settings.saveRunner({ shell: "system" })
    expect(workspace.settings.runner().shell).toBe("system")
    // A shell a newer build saved, which this one doesn't know, reads as the system's.
    workspace.settings.saveRunner({ shell: "nu" as "system" })
    expect(workspace.settings.runner().shell).toBe("system")
    // This computer's own: never stamped to follow the person to another runner.
    workspace.settings.saveRunner({ shell: "zsh" }, { at: 10, now: 20 })
    expect(workspace.settings.personStamps()).not.toHaveProperty("shell")
  })

  it("serve every mode the person picks, whatever a UI before revision 31 says of its switch", ({
    kept,
  }) => {
    const workspace = kept()
    expect(workspace.settings.runner().agentModes).toBe(true)
    workspace.settings.saveRunner({ agentModes: false, agentMode: "swarm" })
    expect(workspace.settings.runner()).toMatchObject({ agentModes: true, agentMode: "swarm" })
  })

  it("keep whether the shipping gate is on, off until turned on", ({ kept }) => {
    const workspace = kept()
    expect(workspace.settings.runner().shippingGate).toBe(false)
    workspace.settings.saveRunner({ shippingGate: true })
    expect(workspace.settings.runner().shippingGate).toBe(true)
    workspace.settings.saveRunner({ shippingGate: false })
    expect(workspace.settings.runner().shippingGate).toBe(false)
  })

  it("report Nova always on, its old switch carried into the Help menu's", ({ kept }) => {
    const workspace = kept()
    expect(workspace.settings.runner()).toMatchObject({ nova: true, tourHelp: false })
    // Nova's switch, saved on before it left Experimental, holds the Help menu on.
    workspace.settings.saveRunner({ nova: true })
    expect(workspace.settings.runner()).toMatchObject({ nova: true, tourHelp: true })
    // Once the person sets the Help menu's own, the old switch says nothing more.
    workspace.settings.saveRunner({ tourHelp: false })
    expect(workspace.settings.runner()).toMatchObject({ nova: true, tourHelp: false })
    workspace.settings.saveRunner({ tourHelp: true })
    expect(workspace.settings.runner().tourHelp).toBe(true)
  })

  it("keep whether agents get worktrees, on until turned off", ({ kept }) => {
    const workspace = kept()
    expect(workspace.settings.runner().worktrees).toBe(true)
    workspace.settings.saveRunner({ worktrees: false })
    expect(workspace.settings.runner().worktrees).toBe(false)
    // Changing another setting leaves it as it was.
    workspace.settings.saveRunner({ transcripts: false })
    expect(workspace.settings.runner().worktrees).toBe(false)
    workspace.settings.saveRunner({ worktrees: true })
    expect(workspace.settings.runner().worktrees).toBe(true)
  })

  it("keep the Inbox's order the person dragged its rows into, and read a broken one as none", ({
    kept,
  }) => {
    const workspace = kept()
    workspace.settings.saveRunner({ inboxOrder: ["request:r-2", "a1b2", "held:t-1"] })
    expect(workspace.settings.runner().inboxOrder).toEqual(["request:r-2", "a1b2", "held:t-1"])
    // The switches are kept as they always were, so an older runner reads them.
    workspace.settings.saveRunner({ transcripts: false })
    const database = workspace["database"]
    expect(database.prepare("SELECT value FROM settings WHERE key = 'transcripts'").get()).toEqual({
      value: "false",
    })
    database.exec("UPDATE settings SET value = '[1,' WHERE key = 'inboxOrder'")
    expect(workspace.settings.runner().inboxOrder).toEqual([])
    workspace.settings.saveRunner({ inboxSnoozed: ["a1b2"] })
    expect(workspace.settings.runner().inboxSnoozed).toEqual(["a1b2"])
  })

  it("keep the Inbox's resolved rows, and read none that can't be read", ({ kept }) => {
    const workspace = kept()
    expect(workspace.settings.runner().inboxHistory).toEqual([])
    const rows = ['{"id":"request:r1"}', '{"id":"held:t1"}']
    workspace.settings.saveRunner({ inboxHistory: rows })
    expect(workspace.settings.runner().inboxHistory).toEqual(rows)
    // More than the Inbox keeps is more than a client may have saved.
    const database = workspace["database"]
    database.exec(
      `UPDATE settings SET value = '${JSON.stringify(Array.from({ length: 61 }, () => "{}"))}' WHERE key = 'inboxHistory'`,
    )
    expect(workspace.settings.runner().inboxHistory).toEqual([])
  })
})

const message = (id: string, state: Message["state"]): Message => ({
  id,
  projectId: "p",
  thread: "t-1",
  hop: 1,
  from: { kind: "agent", terminalId: "a", handle: "moth", agent: null, sessionId: null },
  to: { terminalId: "b", handle: "fox", agent: "codex", sessionId: "s" },
  text: "Review a.ts\n\twith care",
  sentAt: 1.5,
  state,
  deliveredAt: null,
  notified: false,
  stopped: false,
  fromLead: false,
  toLead: false,
})

describe("the messages", () => {
  it("keeps messages, threads and the pause across reopen, until removed", ({
    directory,
    kept,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const original = kept(path)
    const thread: Thread = {
      id: "t-1",
      between: ["a", "b"],
      projects: ["p", "p"],
      hops: 2,
      heldFrom: null,
      heldFor: null,
      lastAt: 3,
      stoppedAt: null,
    }
    original.saveThread(thread)
    original.saveMessage(message("m-1", "queued"))
    // One from its recipient's lead, which keeps that.
    original.saveMessage({ ...message("m-2", "held"), fromLead: true, toLead: true })
    // One for a terminal's first session, which no agent there has bound yet.
    const waiting = message("m-3", "queued")
    original.saveMessage({ ...waiting, to: { ...waiting.to, sessionId: null } })
    original.saveMessage({
      ...message("m-1", "delivered"),
      to: { ...message("m-1", "queued").to, sessionId: "s2" },
      deliveredAt: 9,
      notified: true,
    })
    original.saveThread({ ...thread, heldFrom: 14, heldFor: "loop" as const })
    // One the person stopped, whose queued message went gone for it.
    original.saveMessage({ ...message("m-4", "gone"), stopped: true })
    original.saveThread({ ...thread, id: "t-2", stoppedAt: 7 })
    original.pauseMessaging(true)
    original.saveTerminal({
      id: "a",
      sessionId: "s",
      cwd: "/",
      agents: {},
      promptedAt: null,
      handle: "moth",
      naming: { person: null, opener: null, murmur: null, own: null, summary: null },
      openedBy: null,
      ledBy: null,
      command: null,
      lastProgram: null,
      work: null,
    })
    original.close()
    const reopened = kept(path)
    expect(reopened.messages()).toEqual([
      {
        ...message("m-1", "delivered"),
        to: { ...message("m-1", "queued").to, sessionId: "s2" },
        deliveredAt: 9,
        notified: true,
      },
      { ...message("m-2", "held"), fromLead: true, toLead: true },
      { ...waiting, to: { ...waiting.to, sessionId: null } },
      { ...message("m-4", "gone"), stopped: true },
    ])
    expect(reopened.threads()).toEqual([
      { ...thread, heldFrom: 14, heldFor: "loop" as const },
      { ...thread, id: "t-2", stoppedAt: 7 },
    ])
    expect(reopened.messagingPaused()).toBe(true)
    // The pause is the runner's own, not one of the client's settings.
    expect(reopened.settings.runner()).toEqual({
      transcripts: true,
      welcomed: false,
      inboxOrder: [],
      inboxSnoozed: [],
      inboxHistory: [],
      hibernateAfterMinutes: 60,
      worktrees: true,
      keepMain: true,
      agentModes: true,
      agentMode: "herd",
      shippingGate: false,
      nova: true,
      tourHelp: false,
      murmur: false,
      computerUse: false,
      shell: "system",
    })
    expect(reopened.terminalIdentity("a")).toMatchObject({ handle: "moth" })
    expect(reopened.terminalIdentity("b")).toBeUndefined()
    reopened.removeMessages(["m-1"])
    reopened.pauseMessaging(false)
    expect(reopened.messages().map(({ id }) => id)).toEqual(["m-2", "m-3", "m-4"])
    // A thread goes with its messages, as its foreign key says.
    reopened.removeThreads(["t-1"])
    expect(reopened.messages()).toEqual([])
    reopened.saveThread({ ...thread, id: "t-2", stoppedAt: null })
    expect(reopened.threads()[0]?.stoppedAt).toBeNull()
    reopened.removeThreads(["t-2"])
    expect(reopened.threads()).toEqual([])
    expect(reopened.messagingPaused()).toBe(false)
  })

  // As a portable copy opening the workspace of a newer build, which knows more harnesses.
  it("reads a newer build's harness this one doesn't know without failing the rest", ({
    directory,
    kept,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const original = kept(path)
    original.saveThread({
      id: "t-1",
      between: ["a", "b"],
      projects: ["p", "p"],
      hops: 3,
      heldFrom: null,
      heldFor: null,
      lastAt: 3,
      stoppedAt: null,
    })
    original.saveMessage(message("m-1", "queued"))
    original.saveMessage({
      ...message("m-2", "delivered"),
      from: { kind: "agent", terminalId: "a", handle: "moth", agent: "claude", sessionId: null },
    })
    const to = message("m-3", "queued")
    original.saveMessage({ ...to, to: { ...to.to, agent: "claude" } })
    original.close()
    const raw = new DatabaseSync(path)
    raw.exec(`UPDATE messages SET from_agent = 'cursor' WHERE id = 'm-2'`)
    raw.exec(`UPDATE messages SET to_agent = 'cursor' WHERE id = 'm-3'`)
    raw.close()

    const reopened = kept(path)
    // The sender stays, unnamed; one to such an agent is left out, but kept for that build.
    expect(reopened.messages()).toEqual([message("m-1", "queued"), message("m-2", "delivered")])
    reopened.close()
    const check = new DatabaseSync(path)
    expect(check.prepare(`SELECT to_agent FROM messages WHERE id = 'm-3'`).get()).toEqual({
      to_agent: "cursor",
    })
    check.close()
  })
})

// A terminal kept in a session, as the terminals save one.
const keptTerminal = (workspace: WorkspaceStore, sessionId: string, handle: string) => {
  const id = randomUUID()
  workspace.saveTerminal({
    id,
    sessionId,
    cwd: "/work",
    agents: {},
    promptedAt: null,
    handle,
    naming: { person: null, opener: null, murmur: null, own: null, summary: null },
    openedBy: null,
    ledBy: null,
    command: null,
    lastProgram: null,
    work: null,
  })
  return id
}

const item = (
  sessionId: string,
  terminalId: string,
  pointerKey: string,
  fields: Partial<ItemRecord> = {},
): ItemRecord => ({
  id: randomUUID(),
  sessionId,
  terminalId,
  windowId: null,
  pointerKey,
  kind: "file",
  path: pointerKey,
  url: null,
  lines: null,
  plan: null,
  name: pointerKey,
  detail: pointerKey,
  secret: false,
  by: "agent",
  from: { terminalId, handle: "moth" },
  version: 1,
  openAsked: false,
  shownAt: 1,
  observedAt: null,
  ...fields,
})

describe("terminals saved together", () => {
  it("move to another session with their bar items, or none does when one fails", async ({
    directory,
    store,
  }) => {
    const cwd = directory()
    const workspace = store(join(cwd, "workspace.sqlite"))
    const project = await workspace.createProject({ id: randomUUID(), name: "P", cwd })
    const first = workspace.createSession({ id: randomUUID(), projectId: project.id, name: "A" })
    const second = workspace.createSession({ id: randomUUID(), projectId: project.id, name: "B" })
    const lead = keptTerminal(workspace, first.id, "moth")
    const worker = keptTerminal(workspace, first.id, "fox")
    const shown = item(first.id, lead, "/work/a.ts")
    workspace.saveItem(shown)
    const rows = [lead, worker].map((id) => ({ ...numbered(id, "x"), id }))
    workspace.saveTerminals([
      { ...rows[0]!, sessionId: second.id, handle: "moth", ledBy: null },
      { ...rows[1]!, sessionId: second.id, handle: "owl", ledBy: "moth" },
    ])
    expect(workspace.terminals(second.id).map(({ id, handle }) => [id, handle])).toEqual([
      [lead, "moth"],
      [worker, "owl"],
    ])
    expect(workspace.terminals(first.id)).toEqual([])
    expect(workspace.item(shown.id)?.sessionId).toBe(second.id)
    expect(workspace.barItems(lead).map(({ id }) => id)).toEqual([shown.id])
    // A handle the session's terminal has already fails the whole save.
    expect(() =>
      workspace.saveTerminals([
        { ...rows[0]!, sessionId: first.id, handle: "moth", ledBy: null },
        { ...rows[1]!, sessionId: first.id, handle: "moth", ledBy: null },
      ]),
    ).toThrow()
    expect(workspace.terminals(first.id)).toEqual([])
  })
})

describe("companion items", () => {
  it("keep a changes item, which its kind check allows", async ({ directory, store }) => {
    const cwd = directory()
    const workspace = store(join(cwd, "workspace.sqlite"))
    const project = await workspace.createProject({ id: randomUUID(), name: "P", cwd })
    const session = workspace.createSession({ id: randomUUID(), projectId: project.id, name: "S" })
    const terminal = keptTerminal(workspace, session.id, "moth")
    const changes = item(session.id, terminal, "changes:/work", {
      kind: "changes",
      path: "/work",
      name: "Changes · work",
    })
    workspace.saveItem(changes)
    expect(workspace.items(session.id)).toEqual([changes])
    expect(workspace.item(changes.id)).toEqual(changes)
  })

  it("keep a session's project window with its item from no terminal, one window at most", async ({
    directory,
    store,
  }) => {
    const cwd = directory()
    const workspace = store(join(cwd, "workspace.sqlite"))
    const project = await workspace.createProject({ id: randomUUID(), name: "P", cwd })
    const session = workspace.createSession({ id: randomUUID(), projectId: project.id, name: "S" })
    const windowId = randomUUID()
    const opened = item(session.id, "unused", "/work/a.ts", {
      terminalId: null,
      windowId,
      by: "person",
      from: null,
    })
    workspace.addProjectItem({ id: windowId, createdAt: 5 }, opened)
    expect(workspace.item(opened.id)).toEqual(opened)
    expect(workspace.windows(session.id)).toEqual([
      {
        id: windowId,
        sessionId: session.id,
        home: "project",
        itemId: opened.id,
        itemName: "/work/a.ts",
        personTitle: null,
      },
    ])

    // A second window, or a taken id, refuses, and leaves neither window nor item behind.
    const second = item(session.id, "unused", "/work/b.ts", {
      terminalId: null,
      windowId: randomUUID(),
      from: null,
    })
    expect(() => workspace.addProjectItem({ id: second.windowId!, createdAt: 6 }, second)).toThrow(
      expect.objectContaining({ code: "CONFLICT" }),
    )
    expect(() => workspace.addProjectItem({ id: windowId, createdAt: 6 }, second)).toThrow(
      expect.objectContaining({ code: "CONFLICT" }),
    )
    expect(workspace.item(second.id)).toBeUndefined()
    expect(workspace.windows(session.id)).toHaveLength(1)
    expect(() =>
      workspace.addProjectItem(
        { id: randomUUID(), createdAt: 6 },
        { ...second, sessionId: "gone" },
      ),
    ).toThrow(expect.objectContaining({ code: "NOT_FOUND" }))
  })

  it("keep each item with one holder, replacing a bar's copy and dropping windows left", async ({
    directory,
    store,
  }) => {
    const cwd = directory()
    const path = join(cwd, "workspace.sqlite")
    const workspace = store(path)
    const project = await workspace.createProject({
      id: randomUUID(),
      name: "P",
      cwd,
    })
    const session = workspace.createSession({
      id: randomUUID(),
      projectId: project.id,
      name: "S",
    })
    const first = keptTerminal(workspace, session.id, "moth")
    const second = keptTerminal(workspace, session.id, "fox")
    const shown = item(session.id, first, "/work/a.ts", {
      lines: { from: 2, to: 4 },
    })
    const plan = item(session.id, first, "plan:s1:", {
      kind: "plan",
      plan: { agent: "codex", session: "s1", actor: null, format: "text" },
      observedAt: 5,
      shownAt: 2,
    })
    const copy = item(session.id, second, "/work/a.ts", { shownAt: 3 })
    for (const each of [shown, plan, copy]) workspace.saveItem(each)
    // One pointer per bar.
    expect(() => workspace.saveItem(item(session.id, first, "/work/a.ts"))).toThrow(/UNIQUE/)
    expect(workspace.items(session.id)).toEqual([shown, plan, copy])
    expect(workspace.barItems(first)).toEqual([shown, plan])

    const windowId = randomUUID()
    const undocked = workspace.undockItem(shown.id, { id: windowId, createdAt: 10 })
    expect(undocked.item).toEqual({ ...shown, terminalId: null, windowId })
    expect(workspace.windows(session.id)).toEqual([
      {
        id: windowId,
        sessionId: session.id,
        home: "undocked",
        itemId: shown.id,
        itemName: "/work/a.ts",
        personTitle: null,
      },
    ])
    expect(() => workspace.undockItem(plan.id, { id: windowId, createdAt: 11 })).toThrow(
      expect.objectContaining({ code: "CONFLICT" }),
    )
    expect(workspace.renameWindow(windowId, "Mine")).toBe(true)
    expect(workspace.renameWindow(randomUUID(), "Nobody's")).toBe(false)
    // A terminal it doesn't keep can hold nothing.
    expect(() => workspace.dockItem(plan.id, randomUUID())).toThrow(
      expect.objectContaining({ code: "TERMINAL_NOT_FOUND" }),
    )
    expect(() => workspace.saveItem(item(session.id, randomUUID(), "/work/b.ts"))).toThrow(
      expect.objectContaining({ code: "TERMINAL_NOT_FOUND" }),
    )

    // Docked onto the second bar, it replaces the copy there, and its window goes.
    const docked = workspace.dockItem(shown.id, second)
    expect(docked).toEqual({
      item: { ...shown, terminalId: second },
      left: expect.objectContaining({ id: windowId, personTitle: "Mine" }),
      replaced: copy,
    })
    expect(workspace.windows()).toEqual([])
    expect(workspace.item(copy.id)).toBeUndefined()

    // Closing a windowed item takes its window along.
    const again = randomUUID()
    workspace.undockItem(plan.id, { id: again, createdAt: 12 })
    expect(workspace.removeItem(plan.id)).toEqual({
      item: { ...plan, terminalId: null, windowId: again },
      window: expect.objectContaining({ id: again }),
    })
    expect(workspace.removeItem(plan.id)).toBeUndefined()
    expect(workspace.window(again)).toBeUndefined()
    workspace.close()

    // Kept across a restart, and gone with the terminal holding it.
    const reopened = store(path)
    expect(reopened.items()).toEqual([{ ...shown, terminalId: second }])
    reopened.removeTerminal(second)
    expect(reopened.items()).toEqual([])
  })

  // As a portable copy opening the workspace of a newer build, which knows more harnesses.
  it("read a plan of a harness this build doesn't know as no plan", async ({
    directory,
    store,
  }) => {
    const cwd = directory()
    const path = join(cwd, "workspace.sqlite")
    const workspace = store(path)
    const project = await workspace.createProject({ id: randomUUID(), name: "P", cwd })
    const session = workspace.createSession({ id: randomUUID(), projectId: project.id, name: "S" })
    const terminal = keptTerminal(workspace, session.id, "moth")
    const plan = item(session.id, terminal, "plan:s1:", {
      kind: "plan",
      plan: { agent: "codex", session: "s1", actor: null, format: "file" },
    })
    const file = item(session.id, terminal, "/work/a.ts")
    for (const each of [plan, file]) workspace.saveItem(each)
    workspace.close()
    const raw = new DatabaseSync(path)
    raw.exec(`UPDATE companion_items SET plan_agent = 'cursor' WHERE id = '${plan.id}'`)
    raw.close()

    expect(store(path).items()).toEqual([{ ...plan, plan: null }, file])
  })
})

describe("murmur's settings", () => {
  it("are off until chosen, and the choice is kept or forgotten", ({ directory, store }) => {
    const path = join(directory(), "workspace.sqlite")
    const workspace = store(path)
    expect(workspace.settings.murmurSettings()).toEqual({ enabled: false })
    expect(workspace.settings.murmurEnabledChoice()).toBeUndefined()
    workspace.settings.saveMurmurSettings({ enabled: true })
    workspace.close()
    const reopened = store(path)
    expect(reopened.settings.murmurSettings()).toEqual({ enabled: true })
    expect(reopened.settings.murmurEnabledChoice()).toBe(true)
    reopened.settings.saveMurmurSettings({ enabled: false })
    expect(reopened.settings.murmurEnabledChoice()).toBe(false)
    // Nothing given changes nothing; null forgets the choice.
    reopened.settings.saveMurmurSettings({})
    expect(reopened.settings.murmurEnabledChoice()).toBe(false)
    reopened.settings.saveMurmurSettings({ enabled: null })
    expect(reopened.settings.murmurEnabledChoice()).toBeUndefined()
  })

  it("keep the check the install passed, validated when read", ({ directory, store }) => {
    const path = join(directory(), "workspace.sqlite")
    const workspace = store(path)
    expect(workspace.settings.murmurCheck()).toBeNull()
    const check = { device: "Vulkan0", integrated: true, milliseconds: 5_200 }
    workspace.settings.saveMurmurCheck(check)
    expect(workspace.settings.murmurCheck()).toEqual(check)
    workspace.close()
    const database = new DatabaseSync(path)
    database.exec("UPDATE settings SET value = '{\"device\":1}' WHERE key = 'murmur.check'")
    database.close()
    const reopened = store(path)
    expect(reopened.settings.murmurCheck()).toBeNull()
    reopened.settings.saveMurmurCheck(check)
    reopened.settings.saveMurmurCheck(null)
    expect(reopened.settings.murmurCheck()).toBeNull()
  })

  it("keep why this computer can't run murmur, until it is forgotten", ({ directory, store }) => {
    const path = join(directory(), "workspace.sqlite")
    const workspace = store(path)
    expect(workspace.settings.murmurUnsupported()).toBeNull()
    workspace.settings.saveMurmurUnsupported({
      reason: "No graphics device answered.",
      engine: "abc",
    })
    workspace.close()
    const reopened = store(path)
    expect(reopened.settings.murmurUnsupported()).toEqual({
      reason: "No graphics device answered.",
      engine: "abc",
    })
    reopened.settings.saveMurmurUnsupported(null)
    expect(reopened.settings.murmurUnsupported()).toBeNull()
  })

  it("reads a voice check an earlier build saved with more in it", ({ directory, store }) => {
    const path = join(directory(), "workspace.sqlite")
    const workspace = store(path)
    expect(workspace.settings.voiceCheck()).toBeNull()
    workspace.close()
    const database = new DatabaseSync(path)
    const save = (value: string) =>
      database
        .prepare(
          "INSERT INTO settings (key, value) VALUES ('voice.check', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        )
        .run(value)
    save(JSON.stringify({ model: "turbo", milliseconds: 2300, gpu: true, recommended: "turbo" }))
    database.close()
    const reopened = store(path)
    expect(reopened.settings.voiceCheck()).toEqual({ model: "turbo", milliseconds: 2300 })
    reopened.settings.saveVoiceCheck(null)
    expect(reopened.settings.voiceCheck()).toBeNull()
  })
})

describe("the Inbox's entries", () => {
  const entry = (at: number) => ({
    id: randomUUID(),
    terminalId: randomUUID(),
    projectId: "p",
    workspaceSessionId: randomUUID(),
    agent: "claude" as const,
    sessionId: "s",
    handle: "moth",
    at,
    state: "open" as const,
    content: { kind: "tell" as const, subject: "Hi", body: "There" },
  })

  it("saves several entries as one transaction, and a failure saves none", ({
    directory,
    kept,
  }) => {
    const workspace = kept(join(directory(), "workspace.sqlite"))
    const [a, b] = [entry(1), entry(2)]
    workspace.saveEntries([a!, b!])
    expect(workspace.entries().map(({ id }) => id)).toEqual([a!.id, b!.id])
    const broken = { ...entry(3), content: 1n } as never
    expect(() => workspace.saveEntries([entry(3), broken])).toThrow()
    expect(workspace.entries()).toHaveLength(2)
  })

  it("removes several entries as one transaction", ({ directory, kept }) => {
    const workspace = kept(join(directory(), "workspace.sqlite"))
    const all = [entry(1), entry(2), entry(3)]
    workspace.saveEntries(all)
    workspace.removeEntries([all[0]!.id, all[2]!.id])
    expect(workspace.entries().map(({ id }) => id)).toEqual([all[1]!.id])
  })
})

describe("the report log", () => {
  const entry = (id: string, at: number) => ({
    id,
    terminalId: "t",
    projectId: "p",
    workspaceSessionId: "w",
    agent: "claude" as const,
    sessionId: "s1",
    handle: "moth",
    at,
    state: "open" as const,
    content: { kind: "done" as const, subject: "Fixed", body: "At length" },
  })
  const write = (id: string, at: number, fields: object = {}) => ({
    row: {
      id,
      projectId: "p",
      terminalId: "t",
      agent: "claude" as const,
      sessionId: "s1",
      kind: "done" as const,
      at,
      from: null,
      subject: "Fixed",
      outcome: null,
      text: null,
      pr: null,
      ...fields,
    },
    body: "At length",
  })

  it("saves an entry and its row in one transaction, and reads the rows back without their bodies", ({
    directory,
    kept,
  }) => {
    const workspace = kept(join(directory(), "workspace.sqlite"))
    workspace.saveEntry(entry("a", 1), write("a", 1))
    expect(workspace.reports()).toEqual([write("a", 1).row])
    expect(workspace.reportBodies(["a", "nope"])).toEqual(new Map([["a", "At length"]]))
    // A row that can't be saved takes its entry with it.
    const broken = write("b", 2, { kind: "bogus" })
    expect(() => workspace.saveEntry(entry("b", 2), broken)).toThrow()
    expect(workspace.entries().map(({ id }) => id)).toEqual(["a"])
  })

  it("changes a row without losing its body, and removes rows with their entries", ({
    directory,
    kept,
  }) => {
    const workspace = kept(join(directory(), "workspace.sqlite"))
    workspace.saveEntry(entry("a", 1), write("a", 1))
    workspace.saveEntry(entry("c", 3), write("c", 3))
    workspace.saveReports([{ row: { ...write("a", 1).row, sessionId: "s2" }, body: null }])
    expect(workspace.reports().find(({ id }) => id === "a")?.sessionId).toBe("s2")
    expect(workspace.reportBodies(["a"]).get("a")).toBe("At length")
    workspace.removeEntries(["a"], ["a"])
    expect(workspace.entries().map(({ id }) => id)).toEqual(["c"])
    expect(workspace.reports().map(({ id }) => id)).toEqual(["c"])
    // The row outlives its entry, as the Inbox's reading and retention take the entry alone.
    workspace.removeEntries(["c"])
    expect(workspace.reports().map(({ id }) => id)).toEqual(["c"])
    workspace.removeReports(["c"])
    expect(workspace.reports()).toEqual([])
  })

  it("leaves a newer build's agent's rows for it, outlives its terminal, and goes with its project", ({
    directory,
    kept,
  }) => {
    const workspace = kept(join(directory(), "workspace.sqlite"))
    workspace.saveReports([
      write("a", 1),
      { row: { ...write("b", 2).row, agent: "someday" as never }, body: null },
    ])
    expect(workspace.reports().map(({ id }) => id)).toEqual(["a"])
    workspace.removeTerminal("t")
    expect(workspace.reports().map(({ id }) => id)).toEqual(["a"])
    workspace["database"].exec("INSERT INTO projects (id, name, cwd) VALUES ('doomed', 'D', '/d')")
    workspace.saveReports([write("x", 3, { projectId: "doomed" })])
    workspace.removeProject("doomed")
    expect(workspace.reports().map(({ id }) => id)).toEqual(["a"])
  })

  it("forgets a removed body for good", ({ directory, kept }) => {
    const path = join(directory(), "workspace.sqlite")
    const workspace = kept(path)
    workspace.saveReports([{ ...write("a", 1), body: "needle-in-the-body" }])
    workspace.removeReports(["a"])
    workspace.close()
    expect(holds(path, "needle-in-the-body")).toBe(false)
    expect(holds(`${path}-wal`, "needle-in-the-body")).toBe(false)
  })
})

describe("the snapshot taken before a migration", () => {
  const writeOld = (path: string, version = 6) => {
    const old = new DatabaseSync(path)
    old.exec(`${version6()}
      PRAGMA user_version = ${version};
      INSERT INTO projects (position, id, name, cwd) VALUES (1, 'p', 'Shop', '/shop');`)
    old.close()
  }
  const snapshots = (path: string) => {
    try {
      return readdirSync(join(path, "..", "snapshots")).toSorted()
    } catch {
      return []
    }
  }

  it("holds the database as it was, at its old version", ({ directory }) => {
    const path = join(directory(), "workspace.sqlite")
    writeOld(path)
    new WorkspaceStore(path).close()
    const [name, ...rest] = snapshots(path)
    expect(rest).toEqual([])
    expect(name).toMatch(/^workspace-v6-[\dTZ-]+\.sqlite$/)
    const copy = new DatabaseSync(join(path, "..", "snapshots", name ?? ""), {
      readOnly: true,
    })
    try {
      expect(copy.prepare("PRAGMA user_version").get()?.user_version).toBe(6)
      expect(
        copy
          .prepare("SELECT id FROM projects")
          .all()
          .map((row) => row.id),
      ).toEqual(["p"])
    } finally {
      copy.close()
    }
  })

  it("forgets the unsealed transcripts, keeping the sealed ones", ({ directory }) => {
    const path = join(directory(), "workspace.sqlite")
    writeOld(path)
    const old = new DatabaseSync(path)
    old.exec(`INSERT INTO sessions (position, id, project_id, name) VALUES (1, 's', 'p', 'Main');
      INSERT INTO terminals (id, session_id, handle, cwd, agents, transcript, updated_at) VALUES
        ('plain', 's', 'moth', '/shop', '{}', 'secret-token-in-the-screen', 1),
        ('sealed', 's', 'fox', '/shop', '{}', 'v1.${"A".repeat(48)}', 1);`)
    old.close()
    new WorkspaceStore(path).close()
    const [name] = snapshots(path)
    const file = join(path, "..", "snapshots", name ?? "")
    const copy = new DatabaseSync(file, { readOnly: true })
    try {
      expect(
        copy
          .prepare("SELECT id, transcript FROM terminals ORDER BY id")
          .all()
          .map((row) => [row.id, row.transcript]),
      ).toEqual([
        ["plain", null],
        ["sealed", `v1.${"A".repeat(48)}`],
      ])
    } finally {
      copy.close()
    }
    expect(readFileSync(file).includes("secret-token-in-the-screen")).toBe(false)
  })

  it("is not taken for a current or a new database", ({ directory }) => {
    const path = join(directory(), "workspace.sqlite")
    new WorkspaceStore(path).close()
    new WorkspaceStore(path).close()
    expect(snapshots(path)).toEqual([])
  })

  it("keeps the newest three", ({ directory }) => {
    const root = directory()
    const path = join(root, "workspace.sqlite")
    const folder = join(root, "snapshots")
    mkdirSync(folder)
    for (const day of ["01", "02", "03", "04"]) {
      writeFileSync(join(folder, `workspace-v2-2026-10-${day}T00-00-00-000Z.sqlite`), "")
    }
    writeOld(path)
    new WorkspaceStore(path).close()
    const kept = readdirSync(folder).toSorted()
    expect(kept).toHaveLength(3)
    expect(kept.some((name) => name.includes("2026-10-01") || name.includes("2026-10-02"))).toBe(
      false,
    )
    expect(kept.some((name) => name.startsWith("workspace-v6-"))).toBe(true)
  })

  it("never stops the migration when it fails", ({ directory }) => {
    const path = join(directory(), "workspace.sqlite")
    writeOld(path)
    writeFileSync(join(path, "..", "snapshots"), "in the way")
    const workspace = new WorkspaceStore(path)
    try {
      expect(workspace.projects().map(({ id }) => id)).toEqual(["p"])
    } finally {
      workspace.close()
    }
  })
})

describe("a saved terminal's command", () => {
  // Kept before the one-line rule took in C1 controls and the marks that reorder or hide
  // text, it would fail every summary it is in.
  it("comes back without what one line may no longer hold, and any other as it was", ({
    directory,
    kept,
  }) => {
    const path = join(directory(), "workspace.sqlite")
    const first = kept(path)
    const terminal = (id: string, command: string) => ({
      id,
      sessionId: "s",
      cwd: "/work",
      agents: {},
      promptedAt: null,
      handle: id === "a" ? "moth" : "fox",
      naming: { person: null, opener: null, murmur: null, own: null, summary: null },
      openedBy: null,
      ledBy: null,
      command,
      lastProgram: null,
      work: null,
    })
    first.saveTerminal(terminal("a", "echo 'a\u202eb'\u009b"))
    first.saveTerminal(terminal("b", "echo  'a b' "))
    first.close()
    const reopened = kept(path)
    expect(reopened.terminal("a")?.command).toBe("echo 'ab'")
    expect(reopened.terminal("b")?.command).toBe("echo  'a b' ")
  })
})

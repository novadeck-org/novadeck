// One runner per data folder, desktop or standalone: it holds `<data>/runner.lock` while it
// runs and says who it is in `<data>/runner.json`, which the app and the command line find it
// by. Node has no `flock`, and a pid file alone is racy (a pid is reused, two starts read "no
// runner" at once), so the lock is SQLite's own: an exclusive lock on a small database of its
// own, which SQLite takes with `fcntl` on POSIX and `LockFileEx` on Windows. The system lets
// it go when the process ends, however it ends, and the shells the runner starts don't inherit
// it. So a `runner.json` whose folder's lock nobody holds was left by a runner that crashed.
// One limit of `fcntl`: a process that closes any descriptor of the lock's file lets go of
// every lock it holds on it, so nothing in a runner may open `runner.lock` but SQLite (no
// read, copy, hash or watch of it with `fs`).
// Plain TypeScript Node runs as it is, with nothing but Node's own modules, so a test's child
// process takes the lock with this very file.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

/** The lock's file in a data folder: a SQLite database that holds nothing. */
export const lockFileName = "runner.lock"
/** The file that says which runner holds a data folder (`RunnerFacts`). */
export const runnerFileName = "runner.json"

/**
 * How long a runner waits for a folder another runner holds, in ms: one that is still
 * closing (5 s, then a kill and 2 s more, as the desktop app ends it) lets go within it.
 */
export const lockWaitMs = 10_000

/** What `runner.json` says of the runner that holds its folder. */
export type RunnerFacts = {
  readonly pid: number
  /**
   * The port its listener took; null for one with none, as the desktop app's, and for a
   * standalone one until its listener has its port.
   */
  readonly port: number | null
  /** Its build's version, as the app or server names it; null for a build that has none. */
  readonly version: string | null
  /** The revision of the contract it speaks (`compatibility.revision`). */
  readonly revision: number
  /** The id its handshake names it by, kept with its workspace; null for one refusing every client. */
  readonly id: string | null
  /**
   * Where the `novadeck` command reaches it (command-line/listen.ts); left out until it listens,
   * and by a build from before there was one.
   */
  readonly commands?: string
}

/** The folder's lock is held by another runner, which `holder` names where its file says. */
export class RunnerLockedError extends Error {
  readonly folder: string
  readonly holder: RunnerFacts | undefined

  constructor(folder: string, holder: RunnerFacts | undefined) {
    super(
      holder === undefined
        ? `Another Novadeck runner holds the data folder ${folder}.`
        : `Another Novadeck runner (pid ${holder.pid}) holds the data folder ${folder}.`,
    )
    this.name = "RunnerLockedError"
    this.folder = folder
    this.holder = holder
  }
}

/** A data folder's lock, held: `announce` writes `runner.json`, `release` lets both go. */
export type RunnerLock = {
  readonly folder: string
  /** Writes `runner.json` whole with `facts`, readable only by its owner. */
  announce(facts: RunnerFacts): void
  /** Removes `runner.json` and lets the lock go, once. */
  release(): void
}

// The locks this process holds: a connection nobody refers to would be collected, and its
// lock let go with it.
const held = new Set<DatabaseSync>()

// SQLite's code for a lock another connection holds.
const busy = 5

const isBusy = (error: unknown): boolean =>
  (error as { errcode?: unknown } | undefined)?.errcode === busy

/** The facts in `text`, or none where it isn't a `runner.json` this build can read. */
export const factsIn = (text: string): RunnerFacts | undefined => {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return undefined
  }
  if (typeof value !== "object" || value === null) return undefined
  const { pid, port, version, revision, id, commands } = value as Record<string, unknown>
  if (!Number.isInteger(pid) || !Number.isInteger(revision)) return undefined
  if (port !== null && !Number.isInteger(port)) return undefined
  if (version !== null && typeof version !== "string") return undefined
  if (id !== null && typeof id !== "string") return undefined
  return {
    pid: pid as number,
    port: port as number | null,
    version: version as string | null,
    revision: revision as number,
    id: id as string | null,
    ...(typeof commands === "string" && { commands }),
  }
}

const removeQuietly = (file: string): void => {
  try {
    rmSync(file, { force: true })
  } catch {
    // Said nothing of a running runner without its lock.
  }
}

const readFacts = (folder: string): RunnerFacts | undefined => {
  try {
    return factsIn(readFileSync(join(folder, runnerFileName), "utf8"))
  } catch {
    return undefined
  }
}

// Holds the lock on `folder`, waiting up to `waitMs` for another holder to let go; the
// connection holding it, or none where another still does.
const hold = (folder: string, waitMs: number): DatabaseSync | undefined => {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const database = new DatabaseSync(join(folder, lockFileName), { timeout: waitMs })
  try {
    // No journal file beside it: the database holds nothing to roll back.
    database.exec("PRAGMA journal_mode = MEMORY")
    // Kept until the connection closes, rather than until the transaction ends.
    database.exec("PRAGMA locking_mode = EXCLUSIVE")
    database.exec("BEGIN EXCLUSIVE")
    return database
  } catch (error) {
    database.close()
    if (isBusy(error)) return undefined
    throw error
  }
}

/**
 * Takes `folder`'s lock, made where missing, waiting up to `waitMs` (`lockWaitMs` by default)
 * for a runner that holds it to let go; a `RunnerLockedError` where one still does. The wait
 * blocks, as SQLite's own busy wait does: a runner takes it before anything else.
 */
export const takeRunnerLock = (
  folder: string,
  options: { readonly waitMs?: number } = {},
): RunnerLock => {
  const database = hold(folder, options.waitMs ?? lockWaitMs)
  if (database === undefined) throw new RunnerLockedError(folder, readFacts(folder))
  held.add(database)
  const file = join(folder, runnerFileName)
  // A file left by a runner that crashed says nothing now.
  removeQuietly(file)
  let released = false
  return {
    folder,
    announce(facts) {
      if (released) return
      // Whole or not at all: written beside it, then renamed over it.
      const temporary = `${file}.${process.pid}.tmp`
      try {
        writeFileSync(temporary, `${JSON.stringify(facts, null, 2)}\n`, { mode: 0o600 })
        renameSync(temporary, file)
      } catch (error) {
        removeQuietly(temporary)
        throw error
      }
    },
    release() {
      if (released) return
      released = true
      // A file that can't be removed, as one a reader has open on Windows, is stale once the
      // lock goes.
      removeQuietly(file)
      held.delete(database)
      database.close()
    },
  }
}

/**
 * What `runner.json` in `folder` says of the runner running on it now; none where no runner
 * holds the folder, whatever a file a crashed one left says, or where the file can't be read.
 * Looking takes the lock for a moment where nobody holds it, which a runner starting then
 * waits out.
 */
export const readRunnerFile = (folder: string): RunnerFacts | undefined => {
  const facts = readFacts(folder)
  if (facts === undefined) return undefined
  let database: DatabaseSync | undefined
  try {
    database = hold(folder, 0)
  } catch {
    return undefined
  }
  // Held: read again, as a runner that took it since the first read wrote its own.
  if (database === undefined) return readFacts(folder)
  // Nobody held it: the file is a crashed runner's, removed while the lock keeps others out.
  removeQuietly(join(folder, runnerFileName))
  database.close()
  return undefined
}

import { execFileSync } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import type { PullRequest } from "@novadeck/forges"
import type { Work, WorkChange, WorkMade } from "@novadeck/protocol"
import { afterEach, beforeEach, vi } from "vitest"

import { timing } from "../checkouts/git.js"
import { Snapshots } from "../checkouts/snapshots.js"
import { DomainError } from "../errors.js"
import { describe, expect, it as base } from "../test.js"
import { nextWake, repositoryName, shownTitle, Works, type Removal, type Tracked } from "./works.js"

const hasGit = (() => {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" })
    return true
  } catch {
    return false
  }
})()

const project = "22222222-2222-4222-8222-222222222222"
const terminal = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`

type Checkout = {
  readonly root: string
  readonly git: (...args: string[]) => string
  readonly write: (path: string, text: string) => void
  readonly read: (path: string) => string
}

type Fixture = {
  /** The repository, on main with one commit holding `a.txt` (ten lines) and `b.txt`. */
  readonly main: Checkout
  /** Another worktree of it on a branch, made from the first commit. */
  readonly worktree: (name: string) => Checkout
  /** Where a test may keep files of its own. */
  readonly holder: string
}

const ten = Array.from({ length: 10 }, (_, at) => `line ${at + 1}`).join("\n") + "\n"

// A repository of its own in a temporary folder, with an identity and no global config.
const it = base.extend<{ fixture: Fixture }>({
  fixture: async ({ resources }, use) => {
    const holder = realpathSync.native(mkdtempSync(join(tmpdir(), "novadeck-works-test-")))
    resources.defer(() =>
      rmSync(holder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }),
    )
    const config = join(holder, "gitconfig")
    writeFileSync(config, "[core]\n\tautocrlf = false\n")
    const checkout = (root: string): Checkout => ({
      root,
      git: (...args) =>
        execFileSync(
          "git",
          [
            "-c",
            "user.name=T",
            "-c",
            "user.email=t@example.com",
            "-c",
            "commit.gpgsign=false",
            ...args,
          ],
          {
            cwd: root,
            encoding: "utf8",
            env: { ...process.env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1" },
          },
        ),
      write: (path, text) => {
        const full = join(root, path)
        mkdirSync(dirname(full), { recursive: true })
        writeFileSync(full, text)
      },
      read: (path) => readFileSync(join(root, path), "utf8"),
    })
    const root = join(holder, "repo")
    mkdirSync(root)
    const main = checkout(root)
    main.git("init", "--quiet", "-b", "main")
    main.write("a.txt", ten)
    main.write("b.txt", "b\n")
    main.git("add", "-A")
    main.git("commit", "--quiet", "-m", "first")
    await use({
      main,
      holder,
      worktree: (name) => {
        const path = join(holder, name)
        main.git("worktree", "add", "--quiet", "-b", name, path)
        return checkout(realpathSync.native(path))
      },
    })
  },
})

// A tracked worktree: its owner (null for none), and whether the owner's agent is mid-turn in it.
type Where = {
  readonly terminalId: string | null
  readonly root: string
  readonly working?: boolean
  /** When its repository's origin was last fetched. */
  readonly fetchedAt?: number
  /** The commit it started from; unknown when left out. */
  readonly base?: string
  /** Its repository's git common dir, which a pull request is asked by. */
  readonly commonDir?: string
  /** Taken in by take_worktree rather than made by Novadeck. */
  readonly adopted?: boolean
}

// A watch tells `synced` without the checkouts not read within 1.5 s, which three can take on a
// loaded Windows runner. The tests wait for every one, as `current` counts on.
const everything = 60_000

// A read slower than `timing.slowMs` puts the next one off four times as long (`waitAfter`), as a
// big repository's should be. These tests read a repository of two files and check what each
// pass tells, but on a loaded Windows runner even that read is some twenty git runs, over a
// second, and the next pass would come seconds past what a test waits: each follows the last.
const slowMs = timing.slowMs
beforeEach(() => {
  timing.slowMs = everything
})
afterEach(() => {
  timing.slowMs = slowMs
})

/**
 * How long a test waits for a change to be told: many passes of a loaded Windows runner (about
 * 0.8 s each there, more under load), and short of a test's own 20 s, so a change never told
 * fails on what was seen.
 */
const told = 10_000

// Snapshots as the runner makes them (beside the memory where there is one), each taken afresh:
// a test reads right after an edit. Closed after each test, after its works.
const made: Snapshots[] = []
const snapshotsFor = (
  memory?: string,
  repackAfter?: number,
  held: () => (path: string) => boolean = () => () => false,
): Snapshots => {
  const snapshots = new Snapshots({
    // Which files may hold secrets is the companions' rule, tested there.
    held,
    freshMs: 0,
    ...(memory !== undefined && { home: join(dirname(memory), "works-objects") }),
    ...(repackAfter !== undefined && { repackAfter }),
  })
  made.push(snapshots)
  return snapshots
}
afterEach(async () => {
  await Promise.all(made.splice(0).map((each) => each.close()))
})

// The row of a tracked worktree, as the runner's table gives it.
// When tracked worktrees were recorded; a test may move it.
let created = 50
beforeEach(() => {
  created = 50
})
const tracked = ({
  terminalId,
  root,
  fetchedAt,
  base: start,
  commonDir,
  adopted,
}: Where): Tracked => ({
  root,
  ...(commonDir !== undefined && { commonDir }),
  ...(adopted !== undefined && { adopted }),
  projectId: project,
  terminalId,
  createdAt: created,
  ...(start !== undefined && { base: start }),
  ...(fetchedAt !== undefined && { fetchedAt }),
})

// A Works over the worktrees `where` names, read as fast as the test needs.
const open = (
  where: () => readonly Where[],
  options: {
    memory?: string
    repackAfter?: number
    remove?: (root: string, force: boolean, safe?: boolean) => Promise<Removal>
    holds?: (root: string) => Promise<string | undefined>
    pullRequest?: (commonDir: string, branch: string) => PullRequest | undefined
    fetch?: (commonDirs: readonly string[]) => Promise<void>
    origin?: (commonDir: string) => { failed?: string; failingSince?: number }
    /** Terminals in checkouts that are no tracked worktree, as plain terminals are. */
    plain?: readonly { terminalId: string; root: string }[]
    show?: (terminalId: string, root: string) => Promise<string>
    onMade?: (listener: (made: WorkMade) => void) => () => void
    onClosed?: (listener: (root: string) => void) => () => void
    /** What each pass waits for before it reads. */
    before?: () => Promise<void>
    snapshots?: Snapshots
    projectFolder?: (projectId: string) => string | undefined
    held?: () => (path: string) => boolean
    /** Which untracked files the snapshots leave out as secrets. */
    snapshotHeld?: () => (path: string) => boolean
  } = {},
) => {
  const shown: [string, string][] = []
  const removed: [string, boolean][] = []
  const works = new Works({
    tracked: () => where().map(tracked),
    presences: async () => {
      await options.before?.()
      return [
        ...where().flatMap(({ terminalId, root, working }) =>
          terminalId === null ? [] : [{ terminalId, root, working: working === true }],
        ),
        ...(options.plain ?? []).map((each) => ({ ...each, working: false })),
      ]
    },
    show:
      options.show ??
      (async (terminalId, root) => {
        shown.push([terminalId, root])
        return "item"
      }),
    remove:
      options.remove ??
      (async (root, force) => {
        removed.push([root, force])
        return { ok: true, branchDeleted: false }
      }),
    ...(options.holds && { holds: options.holds }),
    ...(options.pullRequest && { pullRequest: options.pullRequest }),
    ...(options.fetch && { fetch: options.fetch }),
    ...(options.origin && { origin: options.origin }),
    ...(options.onMade && { onMade: options.onMade }),
    ...(options.onClosed && { onClosed: options.onClosed }),
    ...(options.projectFolder && { projectFolder: options.projectFolder }),
    ...(options.held && { held: options.held }),
    everyMs: 20,
    firstMs: everything,
    snapshots:
      options.snapshots ?? snapshotsFor(options.memory, options.repackAfter, options.snapshotHeld),
    ...(options.memory !== undefined && { memory: options.memory }),
  })
  return { works, shown, removed }
}

// What the works are as of now, by root: a watch's first sequence, read afresh.
const current = async (works: Works): Promise<Map<string, Work>> => {
  const stop = new AbortController()
  const found = new Map<string, Work>()
  try {
    for await (const change of works.watch("owner", stop.signal)) {
      if (change.type === "synced") break
      if (change.type === "changed") found.set(change.work.root, change.work)
    }
  } finally {
    stop.abort()
  }
  return found
}

// What a watch tells, gathered as it comes, until the test ends.
const following = (works: Works, defer: (end: () => void) => void): WorkChange[] => {
  const stop = new AbortController()
  const seen: WorkChange[] = []
  defer(() => stop.abort())
  void (async () => {
    for await (const change of works.watch("owner", stop.signal)) seen.push(change)
  })()
  return seen
}

// A door a test opens and shuts, for what waits at it.
const door = () => {
  let pass: () => void = () => {}
  let shut: Promise<void> | undefined
  return {
    shut: () => {
      shut = new Promise((resolve) => {
        pass = resolve
      })
    },
    open: () => {
      shut = undefined
      pass()
    },
    through: () => shut ?? Promise.resolve(),
  }
}

describe("a work's title", () => {
  it("is one line, its spaces collapsed, cut to the contract's length", () => {
    expect(shownTitle(undefined)).toBeUndefined()
    expect(shownTitle(" \n\u200b ")).toBeUndefined()
    expect(shownTitle("a\nb\r\n c")).toBe("a b c")
    expect(shownTitle("é".repeat(100))).toBe("é".repeat(80))
  })
})

describe("when the works' poll passes next", () => {
  it("is `every` from now where no checkout is due sooner", () => {
    expect(nextWake(1_000, 3_000, [9_000])).toBe(4_000)
    expect(nextWake(1_000, 3_000, [])).toBe(4_000)
  })

  it("is as the first checkout comes due, not at the next whole step", () => {
    // Read slowly at 0 for 1 s: due 4 s after, between two of the poll's steps.
    expect(nextWake(4_000, 3_000, [5_000, 9_000])).toBe(5_000)
  })

  it("leaves a checkout due already for the pass every `every`, rather than waking at once", () => {
    // Asked to be read again (a merge that couldn't be told), or not read since it came due.
    expect(nextWake(5_000, 3_000, [0, 1_000, 5_000])).toBe(8_000)
    expect(nextWake(5_000, 3_000, [0, 6_000])).toBe(6_000)
  })
})

describe.skipIf(!hasGit)("the works of tracked worktrees", () => {
  it("waits for the very first read before it says synced, and later ones only so long", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    let slow = 0
    const works = new Works({
      tracked: () => [tracked({ terminalId: terminal(1), root: main.root })],
      // Each pass is slower than a watch waits for a fresh read.
      presences: async () => {
        await new Promise((resolve) => setTimeout(resolve, slow))
        return []
      },
      show: async () => "item",
      remove: async () => ({ ok: true, branchDeleted: false }),
      firstMs: 10,
      coldMs: everything,
      snapshots: snapshotsFor(),
    })
    resources.defer(() => works.close())
    slow = 200
    expect([...(await current(works)).keys()]).toEqual([main.root])
    // Read once, a slow read stands on what was read before.
    expect([...(await current(works)).keys()]).toEqual([main.root])
  })

  it("does not say synced before a checkout whose first read git failed is read", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    const snapshots = snapshotsFor()
    // Git is slow or fails on the checkout's first snapshot, as on a loaded Windows runner.
    let failures = 1
    const use = snapshots.use.bind(snapshots)
    snapshots.use = (root, run) =>
      use(root, (checkout) =>
        run(failures > 0 ? { ...checkout, take: async () => (failures--, undefined) } : checkout),
      )
    const works = new Works({
      tracked: () => [tracked({ terminalId: terminal(1), root: main.root })],
      presences: async () => [],
      show: async () => "item",
      remove: async () => ({ ok: true, branchDeleted: false }),
      everyMs: 20,
      firstMs: everything,
      coldMs: everything,
      snapshots,
    })
    resources.defer(() => works.close())
    expect([...(await current(works)).keys()]).toEqual([main.root])
  })

  it("reads a still worktree less often than one an agent works in, until a turn starts there", async ({
    fixture,
    resources,
  }) => {
    const still = fixture.worktree("still")
    const busy = fixture.worktree("busy")
    const snapshots = snapshotsFor()
    const reads = new Map<string, number>()
    const count = (each: Checkout): number => reads.get(each.root) ?? 0
    const use = snapshots.use.bind(snapshots)
    snapshots.use = (root, run) => {
      reads.set(root, (reads.get(root) ?? 0) + 1)
      return use(root, run)
    }
    let clock = 1_000_000
    const working = new Set([busy.root])
    const works = new Works({
      tracked: () =>
        [still, busy].map(({ root }, at) => tracked({ terminalId: terminal(at + 1), root })),
      presences: async () =>
        [still, busy].map(({ root }, at) => ({
          terminalId: terminal(at + 1),
          root,
          working: working.has(root),
        })),
      show: async () => "item",
      remove: async () => ({ ok: true, branchDeleted: false }),
      everyMs: 20,
      firstMs: everything,
      // It stands still: each pass finds due what the usual wait makes due, and nothing later.
      now: () => clock,
      snapshots,
    })
    resources.defer(() => works.close())
    following(works, (end) => resources.defer(end))
    /** Until the busy one was read a few times more. */
    const awhile = async () => {
      const from = count(busy)
      await vi.waitFor(() => expect(count(busy)).toBeGreaterThan(from + 3), { timeout: everything })
    }
    await awhile()
    const settled = count(still)
    await awhile()
    expect(count(still)).toBe(settled)
    // Its longer wait over, it is read again.
    clock += 5 * 20
    await vi.waitFor(() => expect(count(still)).toBeGreaterThan(settled), { timeout: everything })
    await awhile()
    const rested = count(still)
    working.add(still.root)
    await vi.waitFor(() => expect(count(still)).toBeGreaterThan(rested + 2), {
      timeout: everything,
    })
  })

  it("says synced without a checkout git fails on every time, after a few reads of it alone", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    const snapshots = snapshotsFor()
    let takes = 0
    const use = snapshots.use.bind(snapshots)
    snapshots.use = (root, run) =>
      use(root, (checkout) => run({ ...checkout, take: async () => (takes++, undefined) }))
    const works = new Works({
      tracked: () => [tracked({ terminalId: terminal(1), root: main.root })],
      presences: async () => [],
      show: async () => "item",
      remove: async () => ({ ok: true, branchDeleted: false }),
      everyMs: 20,
      firstMs: everything,
      coldMs: everything,
      snapshots,
    })
    resources.defer(() => works.close())
    // Never the whole of its wait: the first read and two more, then synced without it.
    expect([...(await current(works)).keys()]).toEqual([])
    expect(takes).toBe(3)
    // Once closed, nothing reads it again.
    await works.close()
    const closed = takes
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(takes).toBe(closed)
  })

  it("lists a worktree identical to main as a work with no files, first seen when it was recorded", async ({
    fixture,
    resources,
  }) => {
    const { works } = open(() => [{ terminalId: terminal(1), root: fixture.main.root }])
    resources.defer(() => works.close())
    const found = await current(works)
    expect([...found.keys()]).toEqual([fixture.main.root])
    expect(found.get(fixture.main.root)).toMatchObject({
      terminalId: terminal(1),
      branch: "main",
      base: "main",
      firstSeenAt: 50,
      added: 0,
      removed: 0,
      files: [],
      conflicts: [],
      working: false,
    })
  })

  it("carries when origin was fetched where main is a remote-tracking ref, and nothing before it was", async ({
    fixture,
    resources,
  }) => {
    fixture.main.git("update-ref", "refs/remotes/origin/main", "HEAD")
    fixture.main.git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
    const fetched = fixture.worktree("fetched")
    const never = fixture.worktree("never")
    const { works } = open(() => [
      { terminalId: terminal(1), root: fetched.root, fetchedAt: 1_700_000_000_000 },
      { terminalId: terminal(1), root: never.root },
    ])
    resources.defer(() => works.close())
    const found = await current(works)
    expect(found.get(fetched.root)).toMatchObject({
      base: "origin/main",
      fetchedAt: 1_700_000_000_000,
    })
    expect(found.get(never.root)).not.toHaveProperty("fetchedAt")
  })

  it("says nothing of a fetch where main is the local branch, which a fetch cannot move", async ({
    fixture,
    resources,
  }) => {
    const local = fixture.worktree("local")
    const { works } = open(() => [
      { terminalId: terminal(1), root: local.root, fetchedAt: 1_700_000_000_000 },
    ])
    resources.defer(() => works.close())
    const found = await current(works)
    expect(found.get(local.root)).toMatchObject({ base: "main" })
    expect(found.get(local.root)).not.toHaveProperty("fetchedAt")
  })

  it("has no work for a checkout no worktree is tracked at", async ({ fixture, resources }) => {
    fixture.main.write("b.txt", "changed\n")
    const { works } = open(() => [])
    resources.defer(() => works.close())
    expect((await current(works)).size).toBe(0)
  })

  it("keys a work by its worktree, with its owner, or with no owner at all", async ({
    fixture,
    resources,
  }) => {
    const owned = fixture.worktree("owned")
    const orphan = fixture.worktree("orphan")
    owned.write("b.txt", "owned\n")
    orphan.write("b.txt", "orphan\n")
    const { works } = open(() => [
      { terminalId: terminal(1), root: owned.root },
      { terminalId: null, root: orphan.root },
    ])
    resources.defer(() => works.close())
    const found = await current(works)
    expect(found.get(owned.root)).toMatchObject({ terminalId: terminal(1), projectId: project })
    expect(found.get(orphan.root)).toMatchObject({
      terminalId: null,
      projectId: project,
      branch: "orphan",
    })
  })

  it("says whether the owner's agent is working in the worktree, and in no other", async ({
    fixture,
    resources,
  }) => {
    const here = fixture.worktree("here")
    const there = fixture.worktree("there")
    here.write("b.txt", "here\n")
    there.write("b.txt", "there\n")
    const state = { working: true }
    // The owner works in `here`; `there` is its worktree too, but it is elsewhere.
    const { works } = open(() => [
      { terminalId: terminal(1), root: here.root, working: state.working },
      { terminalId: terminal(1), root: there.root, working: false },
    ])
    resources.defer(() => works.close())
    let found = await current(works)
    expect(found.get(here.root)?.working).toBe(true)
    expect(found.get(there.root)?.working).toBe(false)
    state.working = false
    found = await current(works)
    expect(found.get(here.root)?.working).toBe(false)
  })

  it("lists what the working tree changes against main, untracked files too, and no index touched", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    main.write("a.txt", ten.replace("line 2\n", "two\nand a half\n"))
    main.write("new/c.txt", "c1\nc2\nc3\n")
    main.write("ignored.log", "noise\n")
    main.write(".gitignore", "*.log\n")
    main.git("add", ".gitignore")
    const before = main.git("status", "--porcelain=v2")
    const { works } = open(() => [{ terminalId: terminal(1), root: main.root }])
    resources.defer(() => works.close())
    const work = (await current(works)).get(main.root)!
    expect(work).toMatchObject({
      terminalId: terminal(1),
      projectId: project,
      root: main.root,
      branch: "main",
      base: "main",
      added: 2 + 3 + 1,
      removed: 1,
      truncated: false,
      conflicts: [],
    })
    expect(work.files.map(({ path, added, removed }) => [path, added, removed])).toEqual([
      [".gitignore", 1, 0],
      ["a.txt", 2, 1],
      ["new/c.txt", 3, 0],
    ])
    // Nothing read yet: every line is unread.
    expect([work.unreadAdded, work.unreadRemoved]).toEqual([work.added, work.removed])
    expect(main.git("status", "--porcelain=v2")).toBe(before)
  })

  it("counts as the changes item does: a rename once, re-indented lines apart", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    main.git("mv", "a.txt", "moved.txt")
    // One line changed, two only re-indented.
    main.write(
      "moved.txt",
      ten
        .replace("line 1\n", "  line 1\n")
        .replace("line 2\n", "\tline 2\n")
        .replace("line 9\n", "nine\n"),
    )
    const { works } = open(() => [{ terminalId: terminal(1), root: main.root }])
    resources.defer(() => works.close())
    const work = (await current(works)).get(main.root)!
    expect(work.files.map(({ path, added, removed }) => [path, added, removed])).toEqual([
      ["moved.txt", 1, 1],
    ])
    expect([work.added, work.removed]).toEqual([1, 1])
  })

  it("loads a works.json from before: its tracked worktree keeps its first-seen time, old checkouts are not works", async ({
    fixture,
    resources,
  }) => {
    const { main, holder } = fixture
    const memory = join(holder, "state", "works.json")
    mkdirSync(dirname(memory), { recursive: true })
    // As an earlier version wrote it: keyed by checkout, with a read file, and unrelated roots.
    writeFileSync(
      memory,
      JSON.stringify({
        version: 1,
        roots: {
          [main.root]: { firstSeenAt: 777, watermark: null, read: { "b.txt": "2".repeat(40) } },
          "/somewhere/else": { firstSeenAt: 5, watermark: null },
          "/broken": { firstSeenAt: "soon" },
        },
      }),
    )
    main.write("b.txt", "changed\n")
    const { works } = open(() => [{ terminalId: terminal(1), root: main.root }], { memory })
    resources.defer(() => works.close())
    const found = await current(works)
    expect([...found.keys()]).toEqual([main.root])
    expect(found.get(main.root)?.firstSeenAt).toBe(777)
    expect(works.marks(main.root).get("b.txt")).toBe("2".repeat(40))
  })

  it("keeps the files the person read across runs, until they change or leave the work", async ({
    fixture,
    resources,
  }) => {
    const { main, holder } = fixture
    const memory = join(holder, "state", "works.json")
    main.write("b.txt", "one\n")
    main.write("c.txt", "c\n")
    const there = [{ terminalId: terminal(1), root: main.root }]
    const first = open(() => there, { memory })
    await current(first.works)
    const blob = main.git("hash-object", "b.txt").trim()
    await first.works.markRead(main.root, "b.txt", blob)
    await first.works.markRead(main.root, "c.txt", "0".repeat(40))
    expect([...first.works.marks(main.root)]).toEqual([
      ["b.txt", blob],
      ["c.txt", "0".repeat(40)],
    ])
    await first.works.close()

    const second = open(() => there, { memory })
    resources.defer(() => second.works.close())
    await current(second.works)
    expect(second.works.marks(main.root).get("b.txt")).toBe(blob)
    // A file the work no longer changes is no longer kept.
    rmSync(join(main.root, "c.txt"))
    await current(second.works)
    expect([...second.works.marks(main.root).keys()]).toEqual(["b.txt"])
  })

  it("measures a commit on a branch against origin/HEAD when it is set", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    main.git("update-ref", "refs/remotes/origin/trunk", "HEAD")
    main.git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk")
    main.write("a.txt", ten + "more\n")
    main.git("commit", "--quiet", "-am", "ahead")
    const { works } = open(() => [{ terminalId: terminal(1), root: main.root }])
    resources.defer(() => works.close())
    const work = (await current(works)).get(main.root)!
    expect(work.base).toBe("origin/trunk")
    expect(work.files.map((file) => file.path)).toEqual(["a.txt"])
  })

  it("measures a worktree with a home against it, listing only its own work, and merged once it lands there", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    main.git("checkout", "--quiet", "-b", "JIRA-123")
    main.write("j.txt", "jira\n")
    main.git("add", "-A")
    main.git("commit", "--quiet", "-m", "jira")
    main.git("checkout", "--quiet", "main")
    const agent = fixture.worktree("agent")
    agent.git("reset", "--quiet", "--hard", "JIRA-123")
    agent.git("config", "branch.agent.novadeckHome", "JIRA-123")
    const start = agent.git("rev-parse", "HEAD").trim()
    agent.git("config", "branch.agent.novadeckBase", start)
    agent.write("fix.txt", "fix\n")
    agent.git("add", "-A")
    agent.git("commit", "--quiet", "-m", "fix")
    const { works } = open(() => [{ terminalId: terminal(1), root: agent.root }])
    resources.defer(() => works.close())
    const work = (await current(works)).get(agent.root)!
    expect(work).toMatchObject({ base: "JIRA-123", home: "JIRA-123", merged: false })
    // Home's own commit (j.txt) isn't the worktree's work.
    expect(work.files.map((file) => file.path)).toEqual(["fix.txt"])
    // Landed on home by a merge commit, main left behind.
    main.git("checkout", "--quiet", "JIRA-123")
    main.git("merge", "--quiet", "--no-ff", "-m", "land agent", "agent")
    main.git("checkout", "--quiet", "main")
    const landed = await current(works)
    expect(landed.get(agent.root)).toMatchObject({ files: [], merged: true, home: "JIRA-123" })
  })

  it("carries the title its branch's key holds, as one clean line, and none where it has none", async ({
    fixture,
    resources,
  }) => {
    const agent = fixture.worktree("agent")
    const { works } = open(() => [{ terminalId: terminal(1), root: agent.root }])
    resources.defer(() => works.close())
    expect((await current(works)).get(agent.root)).not.toHaveProperty("title")
    agent.git("config", "branch.agent.novadeckTitle", "Rounding fix")
    expect((await current(works)).get(agent.root)).toMatchObject({ title: "Rounding fix" })
    // Set by hand, as anyone may: told as one line.
    agent.git("config", "branch.agent.novadeckTitle", "Two\tparts\u0007 here  ")
    expect((await current(works)).get(agent.root)).toMatchObject({ title: "Two parts here" })
  })

  it("says when the worktree last changed: its last commit, or an uncommitted file since", async ({
    fixture,
    resources,
  }) => {
    const agent = fixture.worktree("agent")
    const { works } = open(() => [{ terminalId: terminal(1), root: agent.root }])
    resources.defer(() => works.close())
    const committed = Number(agent.git("show", "-s", "--format=%ct", "HEAD").trim()) * 1000
    expect((await current(works)).get(agent.root)?.changedAt).toBe(committed)
    // An uncommitted file, changed after the commit.
    agent.write("new.txt", "new\n")
    const later = new Date(committed + 3_600_000)
    utimesSync(join(agent.root, "new.txt"), later, later)
    expect((await current(works)).get(agent.root)?.changedAt).toBe(later.getTime())
    // A file deleted later still: by its folder's time, which the deletion moved.
    rmSync(join(agent.root, "b.txt"))
    const deleted = new Date(committed + 7_200_000)
    utimesSync(agent.root, deleted, deleted)
    expect((await current(works)).get(agent.root)?.changedAt).toBe(deleted.getTime())
    // A file deleted with its folder: by the nearest folder still there.
    agent.write("deep/er/file.txt", "deep\n")
    agent.git("add", "-A")
    agent.git("commit", "--quiet", "-m", "deep")
    const recommitted = Number(agent.git("show", "-s", "--format=%ct", "HEAD").trim()) * 1000
    rmSync(join(agent.root, "deep"), { recursive: true })
    const gone = new Date(recommitted + 9_000_000)
    utimesSync(agent.root, gone, gone)
    expect((await current(works)).get(agent.root)?.changedAt).toBe(gone.getTime())
  })

  it("dates a worktree Novadeck made no earlier than it made it, and one taken in by its files", async ({
    fixture,
    resources,
  }) => {
    const agent = fixture.worktree("agent")
    let adopted = false
    const { works } = open(() => [{ terminalId: terminal(1), root: agent.root, adopted }])
    resources.defer(() => works.close())
    const committed = Number(agent.git("show", "-s", "--format=%ct", "HEAD").trim()) * 1000
    created = committed + 3_600_000
    expect((await current(works)).get(agent.root)?.changedAt).toBe(created)
    adopted = true
    expect((await current(works)).get(agent.root)?.changedAt).toBe(committed)
  })

  it("reads a worktree as merged once home fast-forwarded to it, and not before", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    main.git("branch", "JIRA-123")
    const agent = fixture.worktree("agent")
    agent.git("config", "branch.agent.novadeckHome", "JIRA-123")
    agent.git("config", "branch.agent.novadeckBase", agent.git("rev-parse", "HEAD").trim())
    agent.write("fix.txt", "fix\n")
    agent.git("add", "-A")
    agent.git("commit", "--quiet", "-m", "fix")
    const { works } = open(() => [{ terminalId: terminal(1), root: agent.root }])
    resources.defer(() => works.close())
    expect((await current(works)).get(agent.root)).toMatchObject({ merged: false })
    // The agent lands it as the grants design says: a plain merge into home, from its folder.
    main.git("checkout", "--quiet", "JIRA-123")
    main.git("merge", "--quiet", "--ff-only", "agent")
    main.git("checkout", "--quiet", "main")
    expect((await current(works)).get(agent.root)).toMatchObject({
      files: [],
      merged: true,
      home: "JIRA-123",
    })
  })

  it("doesn't read a worktree that only caught up with its home as merged into main", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    main.git("branch", "JIRA-123")
    const agent = fixture.worktree("caught-up")
    agent.git("config", "branch.caught-up.novadeckHome", "JIRA-123")
    agent.git("config", "branch.caught-up.novadeckBase", agent.git("rev-parse", "HEAD").trim())
    // Another agent's work lands on home; this one only takes it in, with nothing of its own.
    main.git("checkout", "--quiet", "JIRA-123")
    main.write("other.txt", "other\n")
    main.git("add", "-A")
    main.git("commit", "--quiet", "-m", "another agent's work")
    main.git("checkout", "--quiet", "main")
    agent.git("merge", "--quiet", "--ff-only", "JIRA-123")
    const { works } = open(() => [{ terminalId: terminal(1), root: agent.root }])
    resources.defer(() => works.close())
    expect((await current(works)).get(agent.root)).toMatchObject({
      files: [],
      merged: false,
      home: "JIRA-123",
    })
  })

  it("falls back to master when there is no main", async ({ fixture, resources }) => {
    const { main } = fixture
    main.git("branch", "-m", "main", "master")
    main.write("b.txt", "b\nb2\n")
    const { works } = open(() => [{ terminalId: terminal(1), root: main.root }])
    resources.defer(() => works.close())
    expect((await current(works)).get(main.root)?.base).toBe("master")
  })

  it("has no work where the repository has no main branch", async ({ fixture, resources }) => {
    const { main } = fixture
    main.git("branch", "-m", "main", "trunk")
    main.write("b.txt", "changed\n")
    const { works } = open(() => [{ terminalId: terminal(1), root: main.root }])
    resources.defer(() => works.close())
    expect((await current(works)).size).toBe(0)
  })

  it("counts as unread only what changed since the person last looked", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    main.write("a.txt", ten.replace("line 2\n", "two\n"))
    const { works } = open(() => [{ terminalId: terminal(1), root: main.root }])
    resources.defer(() => works.close())
    expect((await current(works)).get(main.root)).toMatchObject({
      unreadAdded: 1,
      unreadRemoved: 1,
    })
    await works.look(main.root)
    expect((await current(works)).get(main.root)).toMatchObject({
      added: 1,
      removed: 1,
      unreadAdded: 0,
      unreadRemoved: 0,
    })
    main.write("a.txt", ten.replace("line 2\n", "two\n").replace("line 9\n", "nine\nnine+\n"))
    const after = (await current(works)).get(main.root)!
    expect(after).toMatchObject({ added: 3, removed: 2, unreadAdded: 2, unreadRemoved: 1 })
    expect(after.files[0]).toMatchObject({ unreadAdded: 2, unreadRemoved: 1 })
  })

  it("tells how each file changed: modified, added, deleted, renamed with its old path", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    main.write("a.txt", ten.replace("line 1\n", "one\n"))
    main.write("new.txt", "new\n")
    main.git("rm", "--quiet", "b.txt")
    main.git("mv", "a.txt", "moved.txt")
    const { works } = open(() => [{ terminalId: terminal(1), root: main.root }])
    resources.defer(() => works.close())
    const work = (await current(works)).get(main.root)!
    expect(work.files.map(({ path, status, from }) => [path, status, from])).toEqual([
      ["b.txt", "deleted", undefined],
      ["moved.txt", "renamed", "a.txt"],
      ["new.txt", "added", undefined],
    ])
    expect(work.files.find((file) => file.status !== "renamed")).not.toHaveProperty("from")
  })

  it("keeps when a file was first seen as it is across reads, and moves it when its content changes", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    let now = 1_000
    main.write("a.txt", ten.replace("line 1\n", "one\n"))
    main.write("b.txt", "x\n")
    const works = new Works({
      tracked: () => [tracked({ terminalId: terminal(1), root: main.root })],
      presences: async () => [],
      show: async () => "item",
      remove: async () => ({ ok: true, branchDeleted: false }),
      now: () => now,
      firstMs: everything,
      snapshots: snapshotsFor(),
    })
    resources.defer(() => works.close())
    const times = async () =>
      Object.fromEntries(
        [...(await current(works)).get(main.root)!.files].map((file) => [
          file.path,
          file.changedAt,
        ]),
      )
    expect(await times()).toEqual({ "a.txt": 1_000, "b.txt": 1_000 })
    now = 5_000
    main.write("b.txt", "y\n")
    expect(await times()).toEqual({ "a.txt": 1_000, "b.txt": 5_000 })
    // The file leaves the work and comes back: it is new to it again.
    now = 7_000
    main.git("checkout", "--", "b.txt")
    expect(await times()).toEqual({ "a.txt": 1_000 })
    now = 9_000
    main.write("b.txt", "y\n")
    expect(await times()).toEqual({ "a.txt": 1_000, "b.txt": 9_000 })
  })

  it("tells a change of a file's status or time as a change of the work", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    main.write("b.txt", "x\n")
    const { works } = open(() => [{ terminalId: terminal(1), root: main.root }])
    resources.defer(() => works.close())
    const stop = new AbortController()
    resources.defer(() => stop.abort())
    const seen: string[] = []
    void (async () => {
      for await (const change of works.watch("owner", stop.signal))
        if (change.type === "changed") seen.push(change.work.files.map((f) => f.status).join())
    })()
    await vi.waitFor(() => expect(seen.at(-1)).toBe("modified"), { timeout: told, interval: 20 })
    main.git("rm", "--quiet", "-f", "b.txt")
    await vi.waitFor(() => expect(seen.at(-1)).toBe("deleted"), { timeout: told, interval: 20 })
  })

  it("places the project's folder in the repository: the same folder, above it, inside it, or neither", async ({
    fixture,
    resources,
  }) => {
    const { main, holder } = fixture
    main.write("app/x.txt", "x\n")
    let place: string | undefined = main.root
    const { works } = open(() => [{ terminalId: terminal(1), root: main.root }], {
      projectFolder: () => place,
    })
    resources.defer(() => works.close())
    const folder = async () => (await current(works)).get(main.root)!.folder
    expect(await folder()).toEqual({ repo: "", project: "" })
    place = join(main.root, "app")
    expect(await folder()).toEqual({ repo: "app", project: "" })
    place = holder
    expect(await folder()).toEqual({ repo: "", project: "repo" })
    place = join(holder, "elsewhere")
    mkdirSync(place)
    expect(await folder()).toBeUndefined()
    place = undefined
    expect(await folder()).toBeUndefined()
  })

  it("places a linked worktree by its main checkout, through a symlinked project folder", async ({
    fixture,
    resources,
  }) => {
    const { main, holder } = fixture
    const linked = fixture.worktree("linked")
    const link = join(holder, "link")
    symlinkSync(main.root, link, "dir")
    const { works } = open(() => [{ terminalId: terminal(1), root: linked.root }], {
      projectFolder: () => link,
    })
    resources.defer(() => works.close())
    expect((await current(works)).get(linked.root)!.folder).toEqual({ repo: "", project: "" })
  })

  it("keeps when it first saw the work until nothing differs from main", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    let now = 1_000
    main.write("b.txt", "x\n")
    const works = new Works({
      tracked: () => [tracked({ terminalId: terminal(1), root: main.root })],
      presences: async () => [],
      show: async () => "item",
      remove: async () => ({ ok: true, branchDeleted: false }),
      now: () => now,
      firstMs: everything,
      snapshots: snapshotsFor(),
    })
    resources.defer(() => works.close())
    expect((await current(works)).get(main.root)?.firstSeenAt).toBe(1_000)
    now = 5_000
    main.write("b.txt", "y\n")
    expect((await current(works)).get(main.root)?.firstSeenAt).toBe(1_000)
    main.git("checkout", "--", "b.txt")
    // Nothing differs now: the work stays with no files, and starts over when it differs again.
    expect((await current(works)).get(main.root)).toMatchObject({ files: [], firstSeenAt: 50 })
    now = 9_000
    main.write("b.txt", "z\n")
    expect((await current(works)).get(main.root)?.firstSeenAt).toBe(9_000)
  })

  it("empties when the branch is merged into main, or squashed into it", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    const feature = fixture.worktree("feature")
    feature.write("b.txt", "from the branch\n")
    feature.git("commit", "--quiet", "-am", "branch work")
    const squashed = fixture.worktree("squashed")
    squashed.write("c.txt", "c\n")
    squashed.git("add", "-A")
    squashed.git("commit", "--quiet", "-m", "more")
    const { works } = open(() => [
      { terminalId: terminal(1), root: feature.root },
      { terminalId: terminal(2), root: squashed.root },
    ])
    resources.defer(() => works.close())
    const before = await current(works)
    expect(before.get(feature.root)?.files).toHaveLength(1)
    expect(before.get(squashed.root)?.files).toHaveLength(1)
    main.git("merge", "--quiet", "--no-ff", "-m", "merge", "feature")
    main.git("merge", "--quiet", "--squash", "squashed")
    main.git("commit", "--quiet", "-m", "squash")
    // Still tracked, so still listed, but nothing differs from main any more.
    const after = await current(works)
    expect([...after.keys()].toSorted()).toEqual([feature.root, squashed.root].toSorted())
    expect(after.get(feature.root)).toMatchObject({ files: [], added: 0, removed: 0 })
    expect(after.get(squashed.root)).toMatchObject({ files: [], added: 0, removed: 0 })
  })

  it("calls a work merged when nothing differs and it has commits of its own that main holds", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    const start = main.git("rev-parse", "HEAD").trim()
    const commit = (name: string, file: string) => {
      const each = fixture.worktree(name)
      each.write(file, `${name}\n`)
      each.git("add", "-A")
      each.git("commit", "--quiet", "-m", name)
      return each
    }
    const fresh = fixture.worktree("fresh")
    const squashed = commit("squashed", "c.txt")
    const rebased = commit("rebased", "d.txt")
    const merging = commit("merging", "e.txt")
    const stays = commit("stays", "f.txt")
    const { works } = open(() =>
      [fresh, squashed, rebased, merging, stays].map((each, at) => ({
        terminalId: terminal(at + 1),
        root: each.root,
        base: start,
      })),
    )
    resources.defer(() => works.close())
    const before = await current(works)
    for (const each of [fresh, squashed, rebased, merging, stays])
      expect(before.get(each.root)?.merged).toBe(false)
    main.git("merge", "--quiet", "--squash", "squashed")
    main.git("commit", "--quiet", "-m", "squash")
    // Another commit with the same change, as a rebase merge makes them.
    main.write("d.txt", "rebased\n")
    main.git("add", "-A")
    main.git("commit", "--quiet", "-m", "rebase merge")
    main.git("merge", "--quiet", "--no-ff", "-m", "merge", "merging")
    const after = await current(works)
    expect(after.get(fresh.root)).toMatchObject({ files: [], merged: false })
    // The first two are in main by content: the branch still has commits main lacks.
    expect(after.get(squashed.root)).toMatchObject({ files: [], merged: true })
    expect(after.get(rebased.root)).toMatchObject({ files: [], merged: true })
    // The third's commits are in main's history, off its first-parent line.
    expect(after.get(merging.root)).toMatchObject({ files: [], merged: true })
    expect(after.get(stays.root)).toMatchObject({ merged: false })
    expect(after.get(stays.root)?.files).toHaveLength(1)
  })

  it("calls a work merged that was squash-merged before main changed its files again", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    const start = main.git("rev-parse", "HEAD").trim()
    const commit = (name: string, file: string, text: string) => {
      const each = fixture.worktree(name)
      each.write(file, text)
      each.git("add", "-A")
      each.git("commit", "--quiet", "-m", name)
      return each
    }
    const landed = commit("landed", "c.txt", "one\n")
    // The same file, never merged: it conflicts with main, and stays so.
    const rival = commit("rival", "c.txt", "other\n")
    const { works } = open(() =>
      [landed, rival].map((each, at) => ({
        terminalId: terminal(at + 1),
        root: each.root,
        base: start,
      })),
    )
    resources.defer(() => works.close())
    main.git("merge", "--quiet", "--squash", "landed")
    main.git("commit", "--quiet", "-m", "squash")
    main.write("c.txt", "two\n")
    main.git("add", "-A")
    main.git("commit", "--quiet", "-m", "main changes it again")
    const after = await current(works)
    // Merging the old branch into today's main conflicts, but at the squash it changed nothing.
    expect(after.get(landed.root)).toMatchObject({ files: [], merged: true, conflicts: [] })
    expect(after.get(rival.root)).toMatchObject({ merged: false })
    expect(after.get(rival.root)?.conflicts).toContainEqual({ with: "main" })
    // Work added after the squash is not in main: it is not merged any more.
    landed.write("d.txt", "more\n")
    const more = await current(works)
    expect(more.get(landed.root)).toMatchObject({ merged: false })
    expect(more.get(landed.root)?.files.map((file) => file.path)).toContain("d.txt")
  })

  it("does not call a work merged that main took in and then reverted", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    const start = main.git("rev-parse", "HEAD").trim()
    const reverted = fixture.worktree("reverted")
    reverted.write("c.txt", "one\n")
    reverted.git("add", "-A")
    reverted.git("commit", "--quiet", "-m", "reverted")
    const { works } = open(() => [{ terminalId: terminal(1), root: reverted.root, base: start }])
    resources.defer(() => works.close())
    main.git("merge", "--quiet", "--squash", "reverted")
    main.git("commit", "--quiet", "-m", "squash")
    main.git("revert", "--no-edit", "HEAD")
    // It landed once, but merging it now would bring it back: it is work main lacks.
    const after = (await current(works)).get(reverted.root)
    expect(after).toMatchObject({ merged: false })
    expect(after?.files.map((file) => file.path)).toEqual(["c.txt"])
  })

  it("does not call a worktree merged that is behind its start, or took main in with no work of its own", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    main.write("g.txt", "g\n")
    main.git("add", "-A")
    main.git("commit", "--quiet", "-m", "main moves on")
    const start = main.git("rev-parse", "HEAD").trim()
    const behind = fixture.worktree("behind-start")
    behind.git("checkout", "--quiet", "--detach", "HEAD~1")
    const pulling = fixture.worktree("merging-main")
    main.write("i.txt", "i\n")
    main.git("add", "-A")
    main.git("commit", "--quiet", "-m", "and on")
    pulling.git("merge", "--quiet", "--no-ff", "-m", "take main in", "main")
    const { works } = open(() => [
      { terminalId: terminal(1), root: behind.root, base: start },
      { terminalId: terminal(2), root: pulling.root, base: start },
    ])
    resources.defer(() => works.close())
    const found = await current(works)
    expect(found.get(behind.root)).toMatchObject({ files: [], merged: false })
    expect(found.get(pulling.root)).toMatchObject({ files: [], merged: false })
  })

  it("calls a worktree rebased onto a moved main and then squash-merged merged", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    const start = main.git("rev-parse", "HEAD").trim()
    const rebased = fixture.worktree("rebased-late")
    rebased.write("r.txt", "r\n")
    rebased.git("add", "-A")
    rebased.git("commit", "--quiet", "-m", "own work")
    main.write("g.txt", "g\n")
    main.git("add", "-A")
    main.git("commit", "--quiet", "-m", "main moves on")
    rebased.git("rebase", "--quiet", "main")
    const { works } = open(() => [{ terminalId: terminal(1), root: rebased.root, base: start }])
    resources.defer(() => works.close())
    expect((await current(works)).get(rebased.root)?.merged).toBe(false)
    main.git("merge", "--quiet", "--squash", "rebased-late")
    main.git("commit", "--quiet", "-m", "squash")
    expect((await current(works)).get(rebased.root)).toMatchObject({ files: [], merged: true })
  })

  it("does not call a worktree merged that was only fast-forwarded to main", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    const start = main.git("rev-parse", "HEAD").trim()
    const behind = fixture.worktree("behind")
    main.write("g.txt", "g\n")
    main.git("add", "-A")
    main.git("commit", "--quiet", "-m", "main moves on")
    const { works } = open(() => [{ terminalId: terminal(1), root: behind.root, base: start }])
    resources.defer(() => works.close())
    // Behind main: it differs from it, and nothing of its own to merge.
    expect((await current(works)).get(behind.root)).toMatchObject({ merged: false })
    behind.git("merge", "--quiet", "--ff-only", "main")
    expect((await current(works)).get(behind.root)).toMatchObject({ files: [], merged: false })
  })

  it("does not call a worktree merged that was fast-forwarded past others' merged branches", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    const start = main.git("rev-parse", "HEAD").trim()
    const behind = fixture.worktree("pulling")
    const other = fixture.worktree("others")
    other.write("h.txt", "h\n")
    other.git("add", "-A")
    other.git("commit", "--quiet", "-m", "someone else's work")
    main.git("merge", "--quiet", "--no-ff", "-m", "merge others", "others")
    const { works } = open(() => [{ terminalId: terminal(1), root: behind.root, base: start }])
    resources.defer(() => works.close())
    // Pulling main brings in the other branch's commit, off main's first-parent line: not its own.
    behind.git("merge", "--quiet", "--ff-only", "main")
    expect((await current(works)).get(behind.root)).toMatchObject({ files: [], merged: false })
  })

  it("is not merged where the commit it started from is unknown or gone", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    const squashed = fixture.worktree("squashed")
    squashed.write("c.txt", "c\n")
    squashed.git("add", "-A")
    squashed.git("commit", "--quiet", "-am", "more")
    main.git("merge", "--quiet", "--squash", "squashed")
    main.git("commit", "--quiet", "-m", "squash")
    const gone = fixture.worktree("gone")
    gone.write("d.txt", "d\n")
    gone.git("add", "-A")
    gone.git("commit", "--quiet", "-m", "d")
    main.git("merge", "--quiet", "--squash", "gone")
    main.git("commit", "--quiet", "-m", "squash again")
    const { works } = open(() => [
      { terminalId: terminal(1), root: squashed.root },
      { terminalId: terminal(2), root: gone.root, base: "0".repeat(40) },
    ])
    resources.defer(() => works.close())
    const found = await current(works)
    expect(found.get(squashed.root)).toMatchObject({ files: [], merged: false })
    expect(found.get(gone.root)).toMatchObject({ files: [], merged: false })
  })

  it("names the files that conflict with main", async ({ fixture, resources }) => {
    const { main } = fixture
    const feature = fixture.worktree("feature")
    feature.write("a.txt", ten.replace("line 5\n", "feature five\n"))
    feature.write("b.txt", "b\nfeature\n")
    feature.git("commit", "--quiet", "-am", "feature")
    main.write("a.txt", ten.replace("line 5\n", "main five\n"))
    main.git("commit", "--quiet", "-am", "main moved")
    const { works } = open(() => [{ terminalId: terminal(1), root: feature.root }])
    resources.defer(() => works.close())
    const work = (await current(works)).get(feature.root)!
    expect(work.conflicts).toEqual([{ with: "main" }])
    expect(work.files.map((file) => [file.path, file.conflict])).toEqual([
      ["a.txt", true],
      ["b.txt", false],
    ])
  })

  it("flags the files two terminals' works conflict over, and only those two works", async ({
    fixture,
    resources,
  }) => {
    const first = fixture.worktree("first")
    const second = fixture.worktree("second")
    const third = fixture.worktree("third")
    first.write("a.txt", ten.replace("line 5\n", "first five\n"))
    second.write("a.txt", ten.replace("line 5\n", "second five\n"))
    second.write("b.txt", "second b\n")
    third.write("b.txt", "third b\n")
    third.write("a.txt", ten.replace("line 1\n", "third one\n"))
    const { works } = open(() => [
      { terminalId: terminal(1), root: first.root },
      { terminalId: terminal(2), root: second.root },
      { terminalId: terminal(3), root: third.root },
    ])
    resources.defer(() => works.close())
    const found = await current(works)
    expect(found.get(first.root)?.conflicts).toEqual([
      { with: "work", root: second.root, terminalId: terminal(2) },
    ])
    expect(found.get(second.root)?.conflicts).toEqual([
      { with: "work", root: first.root, terminalId: terminal(1) },
      { with: "work", root: third.root, terminalId: terminal(3) },
    ])
    expect(found.get(first.root)?.files.map((file) => file.conflict)).toEqual([true])
    expect(found.get(second.root)?.files.map((file) => [file.path, file.conflict])).toEqual([
      ["a.txt", true],
      ["b.txt", true],
    ])
    expect(found.get(third.root)?.conflicts).toEqual([
      { with: "work", root: second.root, terminalId: terminal(2) },
    ])
  })

  it("finds a conflict between a work that renamed a file and one that edited it", async ({
    fixture,
    resources,
  }) => {
    const first = fixture.worktree("first")
    const second = fixture.worktree("second")
    first.git("mv", "a.txt", "moved.txt")
    first.write("moved.txt", ten.replace("line 5\n", "first five\n"))
    second.write("a.txt", ten.replace("line 5\n", "second five\n"))
    const { works } = open(() => [
      { terminalId: terminal(1), root: first.root },
      { terminalId: terminal(2), root: second.root },
    ])
    resources.defer(() => works.close())
    const found = await current(works)
    expect(found.get(first.root)?.files.map(({ path }) => path)).toEqual(["moved.txt"])
    expect(found.get(first.root)?.conflicts).toEqual([
      { with: "work", root: second.root, terminalId: terminal(2) },
    ])
  })

  it("keeps an orphaned worktree's work when its owner goes, and the owner's when it is given", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    main.write("b.txt", "changed\n")
    const there: Where[] = [{ terminalId: terminal(1), root: main.root }]
    const { works } = open(() => there)
    resources.defer(() => works.close())
    expect((await current(works)).get(main.root)?.terminalId).toBe(terminal(1))
    there[0] = { terminalId: null, root: main.root }
    expect((await current(works)).get(main.root)).toMatchObject({ terminalId: null, added: 1 })
    there[0] = { terminalId: terminal(2), root: main.root }
    expect((await current(works)).get(main.root)).toMatchObject({ terminalId: terminal(2) })
  })

  it("tells later changes, and the removal of a work whose worktree is no longer tracked", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    const there: Where[] = [{ terminalId: terminal(1), root: main.root }]
    const { works } = open(() => there)
    resources.defer(() => works.close())
    const stop = new AbortController()
    const seen: string[] = []
    const done = (async () => {
      for await (const change of works.watch("owner", stop.signal))
        seen.push(change.type === "changed" ? `changed ${change.work.added}` : change.type)
    })()
    const until = async (text: string) => {
      const deadline = Date.now() + told
      while (!seen.includes(text) && Date.now() < deadline)
        // eslint-disable-next-line no-await-in-loop -- Polls the stream's progress.
        await new Promise((resolve) => setTimeout(resolve, 20))
      expect(seen).toContain(text)
    }
    await until("synced")
    // Tracked, it is listed from the start, with nothing differing.
    main.write("b.txt", "b\nb2\n")
    await until("changed 1")
    main.write("b.txt", "b\nb2\nb3\nb4\n")
    await until("changed 3")
    there.length = 0
    await until("removed")
    stop.abort()
    await done
    expect(seen).toEqual(["changed 0", "synced", "changed 1", "changed 3", "removed"])
  })

  // Three reads, each wait after one four times as long as it: some eleven reads' time, which is
  // 9 s on a loaded Windows runner.
  it(
    "reads a slow checkout less often, four times as long as its read took",
    {
      timeout: 40_000,
    },
    async ({ fixture, resources }) => {
      const { main } = fixture
      main.write("b.txt", "x\n")
      // Every read is slow here, as a big repository's is.
      timing.slowMs = 0
      // Each read's first and last git run: a pass starts by asking who works where.
      const reads: { start: number; end: number }[] = []
      let passing = false
      const before = timing.saw
      timing.saw = () => {
        const at = performance.now()
        const last = reads.at(-1)
        if (passing || !last) reads.push({ start: at, end: at })
        else last.end = at
        passing = false
      }
      resources.defer(() => {
        timing.saw = before
      })
      const works = new Works({
        tracked: () => [tracked({ terminalId: terminal(1), root: main.root })],
        presences: async () => {
          passing = true
          return []
        },
        show: async () => "item",
        remove: async () => ({ ok: true, branchDeleted: false }),
        everyMs: 20,
        firstMs: everything,
        snapshots: snapshotsFor(),
      })
      resources.defer(() => works.close())
      const stop = new AbortController()
      resources.defer(() => stop.abort())
      void (async () => {
        for await (const _ of works.watch("owner", stop.signal));
      })()
      await vi.waitFor(() => expect(reads.length).toBeGreaterThanOrEqual(3), {
        timeout: 30_000,
        interval: 20,
      })
      stop.abort()
      // Read again no sooner than its wait after the read, which outlasts the read four times.
      for (const [at, read] of reads.slice(0, 2).entries())
        expect(reads[at + 1]!.start - read.start).toBeGreaterThanOrEqual(
          4 * (read.end - read.start),
        )
    },
  )

  it("reads a checkout on every pass it is due, though the poll's timer comes before the clock", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    // Each pass, with the git runs it made.
    const passes: number[] = []
    const before = timing.saw
    timing.saw = () => {
      if (passes.length > 0) passes[passes.length - 1]! += 1
    }
    resources.defer(() => {
      timing.saw = before
    })
    const start = Date.now()
    const works = new Works({
      tracked: () => [tracked({ terminalId: terminal(1), root: main.root })],
      presences: async () => {
        passes.push(0)
        // An agent works there, so it is due again as soon as the usual wait is over.
        return [{ terminalId: terminal(1), root: main.root, working: true }]
      },
      show: async () => "item",
      remove: async () => ({ ok: true, branchDeleted: false }),
      everyMs: 200,
      firstMs: everything,
      // Half as fast as the timers: each wake comes before its checkout is due by this clock, as
      // a timer firing early does, and the checkout it woke for is read all the same.
      now: () => start + (Date.now() - start) / 2,
      snapshots: snapshotsFor(),
    })
    resources.defer(() => works.close())
    const stop = new AbortController()
    resources.defer(() => stop.abort())
    void (async () => {
      for await (const _ of works.watch("owner", stop.signal));
    })()
    // Few, as each read is some 20 git runs: six passes ran past the wait on a loaded Windows runner.
    await vi.waitFor(() => expect(passes.length).toBeGreaterThanOrEqual(4), {
      timeout: told,
      interval: 20,
    })
    stop.abort()
    expect(passes.slice(0, 3).filter((gits) => gits === 0)).toEqual([])
  })

  it("takes a closed worktree off the list at once, though a pass that began before is under way", async ({
    fixture,
    resources,
  }) => {
    const gone = fixture.worktree("gone")
    const stay = fixture.worktree("stay")
    const rows: Where[] = [gone, stay].map(({ root }) => ({ terminalId: terminal(1), root }))
    const pass = door()
    let waiting = 0
    let closed: (root: string) => void = () => {}
    const { works } = open(() => [...rows], {
      onClosed: (listener) => {
        closed = listener
        return () => {}
      },
      before: async () => {
        waiting += 1
        await pass.through()
        waiting -= 1
      },
    })
    resources.defer(() => works.close())
    resources.defer(() => pass.open())
    const seen = following(works, (end) => resources.defer(end))
    await vi.waitFor(() => expect(seen.at(-1)?.type).toBe("synced"), { timeout: told })
    pass.shut()
    await vi.waitFor(() => expect(waiting).toBe(1), { timeout: told })
    // The pass under way has the worktree on its list; an agent closes it now.
    rows.shift()
    closed(gone.root)
    const removal = { type: "removed", root: gone.root, projectId: project }
    await vi.waitFor(() => expect(seen).toContainEqual(removal), { timeout: told })
    pass.open()
    stay.write("b.txt", "stay\n")
    await vi.waitFor(() => expect(seen.at(-1)).toMatchObject({ work: { root: stay.root } }), {
      timeout: told,
    })
    const after = seen.slice(seen.findIndex((each) => each.type === "removed") + 1)
    expect(after.filter((each) => each.type === "changed" && each.work.root === gone.root)).toEqual(
      [],
    )
  })

  it("tells nothing of a closed worktree for one opened at its path before the pass ends", async ({
    fixture,
    resources,
  }) => {
    const old = fixture.worktree("old")
    old.write("b.txt", "old\n")
    const other = fixture.worktree("other")
    const rows: Where[] = [old, other].map(({ root }) => ({ terminalId: terminal(1), root }))
    const read = door()
    let waiting = 0
    let closed: (root: string) => void = () => {}
    const snapshots = snapshotsFor()
    const use = snapshots.use.bind(snapshots)
    // The other one's read holds the pass, with the old one read already.
    snapshots.use = async (root, run) => {
      const found = await use(root, run)
      if (root !== other.root) return found
      waiting += 1
      await read.through()
      waiting -= 1
      return found
    }
    const { works } = open(() => [...rows], {
      snapshots,
      onClosed: (listener) => {
        closed = listener
        return () => {}
      },
    })
    resources.defer(() => works.close())
    resources.defer(() => read.open())
    const seen = following(works, (end) => resources.defer(end))
    await vi.waitFor(() => expect(seen.at(-1)?.type).toBe("synced"), { timeout: told })
    read.shut()
    await vi.waitFor(() => expect(waiting).toBe(1), { timeout: told })
    // Closed, and another opened at the same path, which differs by another file.
    closed(old.root)
    old.git("checkout", "--quiet", "-b", "fresh")
    old.write("b.txt", "a\n")
    old.write("new.txt", "new\n")
    read.open()
    await vi.waitFor(
      () => expect(seen.at(-1)).toMatchObject({ work: { root: old.root, branch: "fresh" } }),
      { timeout: told },
    )
    const after = seen.slice(seen.findIndex((each) => each.type === "removed") + 1)
    expect(
      after.flatMap((each) =>
        each.type === "changed" && each.work.root === old.root ? [each.work.branch] : [],
      ),
    ).not.toContain("old")
  })

  it("remembers what was read of a work whose main can't be read for a while", async ({
    fixture,
    resources,
  }) => {
    const work = fixture.worktree("work")
    work.write("b.txt", "changed\n")
    const { works } = open(() => [{ terminalId: terminal(1), root: work.root }])
    resources.defer(() => works.close())
    const seen = following(works, (end) => resources.defer(end))
    const last = () => seen.findLast((each) => each.type === "changed")
    await vi.waitFor(() => expect(seen.at(-1)?.type).toBe("synced"), { timeout: told })
    await works.look(work.root)
    await vi.waitFor(() => expect(last()).toMatchObject({ work: { unreadAdded: 0 } }), {
      timeout: told,
    })
    fixture.main.git("branch", "-m", "main", "away")
    await vi.waitFor(() => expect(seen.at(-1)?.type).toBe("removed"), { timeout: told })
    fixture.main.git("branch", "-m", "away", "main")
    await vi.waitFor(() => expect(seen.at(-1)?.type).toBe("changed"), { timeout: told })
    expect(last()).toMatchObject({ work: { root: work.root, unreadAdded: 0 } })
  })

  it("closes a worktree for the person without waiting for the pass under way", async ({
    fixture,
    resources,
  }) => {
    const gone = fixture.worktree("gone")
    const rows: Where[] = [{ terminalId: terminal(1), root: gone.root }]
    const pass = door()
    let waiting = 0
    const { works } = open(() => [...rows], {
      before: async () => {
        waiting += 1
        await pass.through()
        waiting -= 1
      },
      remove: async () => {
        rows.pop()
        return { ok: true, branchDeleted: true }
      },
    })
    resources.defer(() => works.close())
    resources.defer(() => pass.open())
    const seen = following(works, (end) => resources.defer(end))
    await vi.waitFor(() => expect(seen.at(-1)?.type).toBe("synced"), { timeout: told })
    pass.shut()
    await vi.waitFor(() => expect(waiting).toBe(1), { timeout: told })
    expect(await works.closeWork(gone.root, false)).toEqual({ closed: true, branchDeleted: true })
    await vi.waitFor(() => expect(seen.at(-1)?.type).toBe("removed"), { timeout: told })
    expect(waiting).toBe(1)
  })

  it("tells a client that comes back what was closed meanwhile, before it reads anything", async ({
    fixture,
    resources,
  }) => {
    const gone = fixture.worktree("gone")
    const rows: Where[] = [{ terminalId: terminal(1), root: gone.root }]
    let closed: (root: string) => void = () => {}
    const { works } = open(() => [...rows], {
      onClosed: (listener) => {
        closed = listener
        return () => {}
      },
    })
    resources.defer(() => works.close())
    expect((await current(works)).has(gone.root)).toBe(true)
    rows.pop()
    closed(gone.root)
    const seen = following(works, (end) => resources.defer(end))
    await vi.waitFor(() => expect(seen.at(-1)?.type).toBe("synced"), { timeout: told })
    expect(seen).toEqual([
      { type: "removed", root: gone.root, projectId: project },
      { type: "synced" },
    ])
  })

  it("tells a work as it is read, not once the last worktree is", async ({
    fixture,
    resources,
  }) => {
    const all = Array.from({ length: 6 }, (_, at) => fixture.worktree(`w${at}`))
    const first = all[0]!
    const slow = all[5]!
    const last = door()
    const snapshots = snapshotsFor()
    const use = snapshots.use.bind(snapshots)
    // Once the first is read as edited, the last one's read waits.
    let edited = false
    snapshots.use = async (root, run) => {
      if (root === slow.root) await last.through()
      const wasEdited = edited
      const found = await use(root, run)
      if (root === first.root && wasEdited) last.shut()
      edited &&= !(root === first.root && wasEdited)
      return found
    }
    const { works } = open(() => all.map(({ root }) => ({ terminalId: terminal(1), root })), {
      snapshots,
    })
    resources.defer(() => works.close())
    resources.defer(() => last.open())
    const seen = following(works, (end) => resources.defer(end))
    await vi.waitFor(() => expect(seen.at(-1)?.type).toBe("synced"), { timeout: told })
    first.write("b.txt", "edited\n")
    edited = true
    await vi.waitFor(
      () => expect(seen.at(-1)).toMatchObject({ work: { root: first.root, added: 1 } }),
      { timeout: told },
    )
  })

  it("has no merged work in a worktree just made from a local main ahead of origin's, and has once it lands there", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    main.git("update-ref", "refs/remotes/origin/main", "HEAD")
    main.git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
    main.write("a.txt", ten + "local\n")
    main.git("commit", "--quiet", "-am", "not pushed")
    const start = main.git("rev-parse", "HEAD").trim()
    const fresh = fixture.worktree("made")
    const { works } = open(() => [{ terminalId: terminal(1), root: fresh.root, base: start }])
    resources.defer(() => works.close())
    expect((await current(works)).get(fresh.root)).toMatchObject({ merged: false, safe: false })
    fresh.write("b.txt", "done\n")
    fresh.git("commit", "--quiet", "-am", "work")
    expect((await current(works)).get(fresh.root)).toMatchObject({ merged: false })
    main.git("merge", "--quiet", "--squash", "made")
    main.git("commit", "--quiet", "-m", "squash")
    expect((await current(works)).get(fresh.root)).toMatchObject({ merged: true, safe: true })
  })

  it("remembers when it first saw a work and what was read, across runs", async ({
    fixture,
    resources,
  }) => {
    const { main, holder } = fixture
    const memory = join(holder, "state", "works.json")
    main.write("b.txt", "one\n")
    const there = [{ terminalId: terminal(1), root: main.root }]
    const first = open(() => there, { memory })
    expect((await current(first.works)).get(main.root)?.unreadAdded).toBe(1)
    await first.works.look(main.root)
    const seenAt = (await current(first.works)).get(main.root)!.firstSeenAt
    // The save is not waited for; it is on disk soon.
    const deadline = Date.now() + 5_000
    while (!readableWatermark(memory) && Date.now() < deadline)
      // eslint-disable-next-line no-await-in-loop -- Polls the file.
      await new Promise((resolve) => setTimeout(resolve, 20))
    await first.works.close()
    const second = open(() => there, { memory })
    resources.defer(() => second.works.close())
    expect((await current(second.works)).get(main.root)).toMatchObject({
      firstSeenAt: seenAt,
      unreadAdded: 0,
    })
  })

  it("keeps its objects beside the memory, so what was read is still known after a restart", async ({
    fixture,
    resources,
  }) => {
    const { main, holder } = fixture
    const memory = join(holder, "state", "works.json")
    main.write("b.txt", "one\n")
    const there = [{ terminalId: terminal(1), root: main.root }]
    const first = open(() => there, { memory })
    await current(first.works)
    await first.works.look(main.root)
    await first.works.close()
    // The folder outlives the run, and the person's own objects were not written.
    expect(readdirSync(join(holder, "state", "works-objects"))).toHaveLength(1)
    main.write("b.txt", "one\ntwo\n")
    const second = open(() => there, { memory })
    resources.defer(() => second.works.close())
    expect((await current(second.works)).get(main.root)).toMatchObject({ unreadAdded: 1 })
  })

  // Each read is some 21 git runs, and on a Windows runner the 12 reads this made took 15 to
  // 18 s when it passed. Six edits, nine reads, still see two rebuilds at `repackAfter: 3`.
  it("rebuilds its object folder now and then, keeping the tree last read", async ({
    fixture,
    resources,
  }) => {
    const { main, holder } = fixture
    const memory = join(holder, "state", "works.json")
    main.write("b.txt", "one\n")
    const there = [{ terminalId: terminal(1), root: main.root }]
    const { works } = open(() => there, { memory, repackAfter: 3 })
    resources.defer(() => works.close())
    await current(works)
    await works.look(main.root)
    const folder = join(holder, "state", "works-objects")
    const count = (path: string): number =>
      readdirSync(path, { withFileTypes: true }).reduce(
        (sum, entry) => sum + (entry.isDirectory() ? count(join(path, entry.name)) : 1),
        0,
      )
    const sizes: number[] = []
    for (let at = 1; at <= 6; at += 1) {
      main.write("b.txt", `one\nedit ${at}\n`)
      // eslint-disable-next-line no-await-in-loop -- Each read follows its edit.
      await current(works)
      sizes.push(count(join(folder, readdirSync(folder)[0]!)))
    }

    // It does not grow with the reads, and the tree read is still known: only the edit is unread.
    expect(Math.max(...sizes)).toBeLessThan(sizes.length * 3)
    expect((await current(works)).get(main.root)).toMatchObject({ unreadAdded: 1 })
    expect(readdirSync(folder).toSorted()).toHaveLength(1)
  })

  it("does not take a merge it could not make for no conflict, and reads again", async ({
    fixture,
    resources,
  }) => {
    const first = fixture.worktree("first")
    const second = fixture.worktree("second")
    first.write("a.txt", ten.replace("line 5\n", "first five\n"))
    second.write("a.txt", ten.replace("line 5\n", "second five\n"))
    const memory = join(fixture.holder, "state", "works.json")
    const { works } = open(
      () => [
        { terminalId: terminal(1), root: first.root },
        { terminalId: terminal(2), root: second.root },
      ],
      { memory },
    )
    resources.defer(() => works.close())
    expect((await current(works)).get(first.root)?.conflicts).toHaveLength(1)
    // The objects of the snapshots go (as a rebuilt folder leaves them), and one side changes.
    rmSync(join(fixture.holder, "state", "works-objects"), { recursive: true, force: true })
    second.write("a.txt", ten.replace("line 5\n", "second five!\n"))
    await current(works)
    expect((await current(works)).get(first.root)?.conflicts).toEqual([
      { with: "work", root: second.root, terminalId: terminal(2) },
    ])
  })

  it("marks the work truncated when an untracked file over 1 MiB is left out", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    main.write("small.txt", "s\n")
    main.write("big.bin", "x".repeat(1024 * 1024 + 1))
    const { works } = open(() => [{ terminalId: terminal(1), root: main.root }])
    resources.defer(() => works.close())
    const work = (await current(works)).get(main.root)!
    expect(work.files.map((file) => file.path)).toEqual(["small.txt"])
    expect(work.truncated).toBe(true)
  })

  // Windows can't hold a ref this long: its file path passes the system's limit.
  it.skipIf(process.platform === "win32")(
    "keeps a branch name within the protocol's limit",
    async ({ fixture, resources }) => {
      const { main } = fixture
      main.git(
        "checkout",
        "--quiet",
        "-b",
        `${"a".repeat(120)}/${"b".repeat(120)}/${"c".repeat(60)}`,
      )
      main.write("b.txt", "changed\n")
      const { works } = open(() => [{ terminalId: terminal(1), root: main.root }])
      resources.defer(() => works.close())
      const work = (await current(works)).get(main.root)!
      expect(work.branch).toHaveLength(256)
    },
  )

  it("stops following a file that became ignored", async ({ fixture, resources }) => {
    const { main } = fixture
    main.write("scratch.log", "x\n")
    const { works } = open(() => [{ terminalId: terminal(1), root: main.root }])
    resources.defer(() => works.close())
    expect((await current(works)).get(main.root)?.files.map((file) => file.path)).toEqual([
      "scratch.log",
    ])
    main.write(".git/info/exclude", "*.log\n")
    expect((await current(works)).get(main.root)?.files).toEqual([])
  })

  it("shows a work's worktree through its owner's bar, or the bar asked for when it has no owner", async ({
    fixture,
    resources,
  }) => {
    const owned = fixture.worktree("owned")
    const orphan = fixture.worktree("orphan")
    const { works, shown } = open(() => [
      { terminalId: terminal(1), root: owned.root },
      { terminalId: null, root: orphan.root },
    ])
    resources.defer(() => works.close())
    expect(await works.show(owned.root, terminal(9))).toEqual({ itemId: "item" })
    expect(shown).toEqual([[terminal(1), owned.root]])
    expect(await works.show(orphan.root, terminal(2))).toEqual({ itemId: "item" })
    expect(shown.at(-1)).toEqual([terminal(2), orphan.root])
    await expect(works.show(orphan.root)).rejects.toMatchObject({ code: "NOT_FOUND" })
    await expect(works.show(join(fixture.holder, "nowhere"))).rejects.toMatchObject({
      code: "NOT_FOUND",
    })
    await expect(works.look(join(fixture.holder, "nowhere"))).rejects.toMatchObject({
      code: "NOT_FOUND",
    })
  })

  describe("closing a work", () => {
    it("closes the worktree for the person, forgetting what it remembered of it", async ({
      fixture,
      resources,
    }) => {
      const { holder } = fixture
      const memory = join(holder, "state", "works.json")
      const gone = fixture.worktree("gone")
      const stay = fixture.worktree("stay")
      gone.write("b.txt", "gone\n")
      stay.write("b.txt", "stay\n")
      const rows: Where[] = [
        { terminalId: terminal(1), root: gone.root },
        { terminalId: terminal(1), root: stay.root },
      ]
      const removed: [string, boolean][] = []
      const { works } = open(() => rows, {
        memory,
        // The service removes the row; the work follows at once.
        remove: async (root, force) => {
          removed.push([root, force])
          rows.splice(
            rows.findIndex((each) => each.root === root),
            1,
          )
          return { ok: true, kept: "refs/novadeck/kept/gone", branchDeleted: true }
        },
      })
      resources.defer(() => works.close())
      await current(works)
      await works.markRead(gone.root, "b.txt", "1".repeat(40))
      expect(await works.closeWork(gone.root, true)).toEqual({
        closed: true,
        kept: "refs/novadeck/kept/gone",
        branchDeleted: true,
      })
      expect(removed).toEqual([[gone.root, true]])
      expect([...(await current(works)).keys()]).toEqual([stay.root])
      expect([...works.marks(gone.root).keys()]).toEqual([])
    })

    it("answers what a worktree holds when unforced, for the person to confirm, and closes on force", async ({
      fixture,
      resources,
    }) => {
      const dirty = fixture.worktree("dirty")
      dirty.write("b.txt", "dirty\n")
      const asked: boolean[] = []
      const { works } = open(() => [{ terminalId: terminal(1), root: dirty.root }], {
        remove: async (_root, force) => {
          asked.push(force)
          return force
            ? { ok: true, branchDeleted: false }
            : {
                ok: false,
                holds: "1 uncommitted or untracked path",
                reason: "agent-facing: call close_worktree with force",
              }
        },
      })
      resources.defer(() => works.close())
      expect(await works.closeWork(dirty.root, false)).toEqual({
        closed: false,
        holds: "1 uncommitted or untracked path",
      })
      // Nothing was closed: the work is still there.
      expect((await current(works)).has(dirty.root)).toBe(true)
      expect(await works.closeWork(dirty.root, true)).toEqual({
        closed: true,
        branchDeleted: false,
      })
      expect(asked).toEqual([false, true])
    })

    it("refuses as a CONFLICT with the service's reason where force would not help", async ({
      fixture,
      resources,
    }) => {
      const dirty = fixture.worktree("dirty")
      dirty.write("b.txt", "dirty\n")
      const { works } = open(() => [{ terminalId: terminal(1), root: dirty.root }], {
        remove: async () => ({
          ok: false,
          reason: "Novadeck couldn't read its status, so it stays.",
        }),
      })
      resources.defer(() => works.close())
      for (const force of [false, true])
        // eslint-disable-next-line no-await-in-loop -- One after the other.
        await expect(works.closeWork(dirty.root, force)).rejects.toMatchObject({
          code: "CONFLICT",
          message: "Novadeck couldn't read its status, so it stays.",
        })
      expect((await current(works)).has(dirty.root)).toBe(true)
    })

    it("forgets a worktree's memory when it stops being tracked by any means, such as an agent's close", async ({
      fixture,
      resources,
    }) => {
      const memory = join(fixture.holder, "state", "works.json")
      const a = fixture.worktree("a")
      const b = fixture.worktree("b")
      a.write("b.txt", "a\n")
      b.write("b.txt", "b2\n")
      const rows: Where[] = [
        { terminalId: terminal(1), root: a.root },
        { terminalId: terminal(1), root: b.root },
      ]
      const { works } = open(() => rows, { memory })
      resources.defer(() => works.close())
      await current(works)
      await works.markRead(a.root, "b.txt", "1".repeat(40))
      await works.markRead(b.root, "b.txt", "2".repeat(40))
      // An agent's close_worktree drops the row without going through the panel.
      rows.shift()
      await current(works)
      expect([...works.marks(a.root).keys()]).toEqual([])
      expect([...works.marks(b.root).keys()]).toEqual(["b.txt"])
    })

    it("keeps the marks of a plain checkout a terminal works in, however many others are forgotten", async ({
      fixture,
      resources,
    }) => {
      const memory = join(fixture.holder, "state", "works.json")
      const { works } = open(() => [], {
        memory,
        plain: [{ terminalId: terminal(1), root: fixture.main.root }],
      })
      resources.defer(() => works.close())
      await works.markRead(fixture.main.root, "b.txt", "1".repeat(40))
      // Others, newer, fill the cap of remembered abandoned checkouts (32).
      for (let at = 0; at < 40; at += 1)
        // eslint-disable-next-line no-await-in-loop -- Each mark follows the one before.
        await works.markRead(`/elsewhere/${at}`, "b.txt", "2".repeat(40))
      await current(works)
      expect([...works.marks(fixture.main.root).keys()]).toEqual(["b.txt"])
    })

    it("shows a work on the bar asked for when its owner has none, and says so when that fails too", async ({
      fixture,
      resources,
    }) => {
      const owned = fixture.worktree("owned")
      const shown: string[] = []
      const { works } = open(() => [{ terminalId: terminal(1), root: owned.root }], {
        show: async (terminalId) => {
          shown.push(terminalId)
          if (terminalId === terminal(1)) throw new DomainError("TERMINAL_NOT_FOUND")
          return "item"
        },
      })
      resources.defer(() => works.close())
      expect(await works.show(owned.root, terminal(2))).toEqual({ itemId: "item" })
      expect(shown).toEqual([terminal(1), terminal(2)])
      await expect(works.show(owned.root)).rejects.toMatchObject({ code: "TERMINAL_NOT_FOUND" })
    })

    it("refuses while the owner's agent is working in it, and for a root with no work", async ({
      fixture,
      resources,
    }) => {
      const busy = fixture.worktree("busy")
      busy.write("b.txt", "busy\n")
      const { works, removed } = open(() => [
        { terminalId: terminal(1), root: busy.root, working: true },
      ])
      resources.defer(() => works.close())
      await expect(works.closeWork(busy.root, true)).rejects.toMatchObject({ code: "CONFLICT" })
      await expect(works.closeWork(join(fixture.holder, "nowhere"), true)).rejects.toMatchObject({
        code: "NOT_FOUND",
      })
      expect(removed).toEqual([])
    })
  })
})

describe.skipIf(!hasGit)("a file's preview", { timeout: 60_000 }, () => {
  const lines = (...numbers: number[]) => numbers.map((n) => `line ${n}\n`).join("")

  it("carries each work's changes onto main's copy in main's own lines, uncommitted ones too", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    const feature = fixture.worktree("feature")
    const other = fixture.worktree("other")
    feature.write("a.txt", ten.replace("line 8\n", "eight\nand more\n"))
    feature.git("commit", "--quiet", "-am", "feature")
    // Not committed.
    other.write("a.txt", ten.replace("line 2\n", ""))
    // Main moved on after they branched: three lines on top.
    main.write("a.txt", `new 1\nnew 2\nnew 3\n${ten}`)
    main.git("commit", "--quiet", "-am", "main moved")
    const { works } = open(
      () => [
        { terminalId: terminal(1), root: feature.root },
        { terminalId: terminal(2), root: other.root },
      ],
      { projectFolder: () => main.root },
    )
    resources.defer(() => works.close())
    const preview = await works.preview(project, "a.txt")
    expect(preview.main).toBe(`new 1\nnew 2\nnew 3\n${ten}`)
    const by = new Map(preview.works.map((each) => [each.terminalId, each]))
    expect(by.get(terminal(1))).toMatchObject({
      root: feature.root,
      branch: "feature",
      status: "modified",
      hunks: [{ at: 11, removed: 1, lines: ["eight", "and more"], applies: true }],
    })
    expect(by.get(terminal(2))?.hunks).toEqual([{ at: 5, removed: 1, lines: [], applies: true }])
  })

  it("tells a change main has rewritten since as not applying, and what still does", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    const feature = fixture.worktree("feature")
    feature.write("a.txt", ten.replace("line 5\n", "feature five\n").replace("line 9\n", "nine\n"))
    feature.git("commit", "--quiet", "-am", "feature")
    main.write("a.txt", ten.replace("line 5\n", "main five\n"))
    main.git("commit", "--quiet", "-am", "main moved")
    const { works } = open(() => [{ terminalId: terminal(1), root: feature.root }], {
      projectFolder: () => main.root,
    })
    resources.defer(() => works.close())
    const [only] = (await works.preview(project, "a.txt")).works
    expect(only!.hunks).toEqual([
      { at: 5, removed: 1, lines: ["feature five"], applies: false },
      { at: 9, removed: 1, lines: ["nine"], applies: true },
    ])
  })

  it("tells a file the work added and one it deleted, with main's copy where it has one", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    const feature = fixture.worktree("feature")
    feature.write("new.txt", lines(1, 2))
    feature.git("rm", "--quiet", "-f", "b.txt")
    const { works } = open(() => [{ terminalId: terminal(1), root: feature.root }], {
      projectFolder: () => main.root,
    })
    resources.defer(() => works.close())
    const added = await works.preview(project, "new.txt")
    expect(added.main).toBeNull()
    expect(added.works[0]).toMatchObject({
      status: "added",
      hunks: [{ at: 1, removed: 0, lines: ["line 1", "line 2"], applies: true }],
    })
    const deleted = await works.preview(project, "b.txt")
    expect(deleted.main).toBe("b\n")
    expect(deleted.works[0]).toMatchObject({
      status: "deleted",
      hunks: [{ at: 1, removed: 1, lines: [], applies: true }],
    })
  })

  it("says a file is too big where a change passes what the protocol carries", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    const feature = fixture.worktree("feature")
    feature.write("a.txt", ten.replace("line 3\n", `${"x".repeat(5000)}\n`))
    const { works } = open(() => [{ terminalId: terminal(1), root: feature.root }], {
      projectFolder: () => main.root,
    })
    resources.defer(() => works.close())
    expect(await works.preview(project, "a.txt")).toEqual({
      main: null,
      unavailable: "big",
      works: [],
      renames: [],
    })
  })

  it("tells a file two works add as two whole-file insertions at its first line", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    const first = fixture.worktree("first")
    const second = fixture.worktree("second")
    first.write("new.txt", lines(1, 2))
    second.write("new.txt", lines(1, 3))
    const { works } = open(
      () => [
        { terminalId: terminal(1), root: first.root },
        { terminalId: terminal(2), root: second.root },
      ],
      { projectFolder: () => main.root },
    )
    resources.defer(() => works.close())
    const preview = await works.preview(project, "new.txt")
    expect(preview.main).toBeNull()
    expect(preview.works.map((each) => each.hunks)).toEqual([
      [{ at: 1, removed: 0, lines: ["line 1", "line 2"], applies: true }],
      [{ at: 1, removed: 0, lines: ["line 1", "line 3"], applies: true }],
    ])
  })

  it("follows a rename: the new path is main's old file with the renamer's edits and others' changes to the old one", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    const renamer = fixture.worktree("renamer")
    const editor = fixture.worktree("editor")
    const mover = fixture.worktree("mover")
    renamer.git("mv", "a.txt", "c.txt")
    renamer.write("c.txt", ten.replace("line 9\n", "nine\n"))
    editor.write("a.txt", ten.replace("line 3\n", "three\n"))
    mover.git("mv", "a.txt", "d.txt")
    const { works } = open(
      () => [
        { terminalId: terminal(1), root: renamer.root },
        { terminalId: terminal(2), root: editor.root },
        { terminalId: terminal(3), root: mover.root },
      ],
      { projectFolder: () => main.root },
    )
    resources.defer(() => works.close())
    // The new path: main lacks it, so main's old file stands for it.
    const moved = await works.preview(project, "c.txt")
    expect(moved.main).toBe(ten)
    const by = new Map(moved.works.map((each) => [each.terminalId, each]))
    expect(by.get(terminal(1))).toMatchObject({
      renamedFrom: "a.txt",
      hunks: [{ at: 9, removed: 1, lines: ["nine"], applies: true }],
    })
    expect(by.get(terminal(2))).toMatchObject({
      hunks: [{ at: 3, removed: 1, lines: ["three"], applies: true }],
    })
    expect(by.has(terminal(3))).toBe(false)
    expect(moved.renames).toEqual([])
    // The old path: main has it; the works that renamed it are told, one each, with no hunks.
    const old = await works.preview(project, "a.txt")
    expect(old.main).toBe(ten)
    expect(old.works.map((each) => each.terminalId)).toEqual([terminal(2)])
    expect(old.renames.map((each) => [each.terminalId, each.to]).toSorted()).toEqual(
      [
        [terminal(1), "c.txt"],
        [terminal(3), "d.txt"],
      ].toSorted(),
    )
  })

  it("shows a pure rename as a work with no hunks", async ({ fixture, resources }) => {
    const { main } = fixture
    const renamer = fixture.worktree("renamer")
    renamer.git("mv", "a.txt", "c.txt")
    const { works } = open(() => [{ terminalId: terminal(1), root: renamer.root }], {
      projectFolder: () => main.root,
    })
    resources.defer(() => works.close())
    const preview = await works.preview(project, "c.txt")
    expect(preview.works).toMatchObject([{ renamedFrom: "a.txt", hunks: [] }])
  })

  it("reads nothing of a file that may hold secrets or is binary, nor of one no work changes", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    const feature = fixture.worktree("feature")
    feature.write("key.txt", "secret\n")
    feature.write("blob.bin", "a\0b\n")
    feature.write("a.txt", ten.replace("line 3\n", "three\n"))
    const { works } = open(() => [{ terminalId: terminal(1), root: feature.root }], {
      projectFolder: () => main.root,
      held: () => (path) => path.endsWith("key.txt"),
    })
    resources.defer(() => works.close())
    expect(await works.preview(project, "key.txt")).toEqual({
      main: null,
      unavailable: "secret",
      works: [],
      renames: [],
    })
    expect(await works.preview(project, "blob.bin")).toMatchObject({ unavailable: "binary" })
    expect(await works.preview(project, "b.txt")).toEqual({ main: null, works: [], renames: [] })
  })
})

const readableWatermark = (path: string): boolean => {
  try {
    return /"watermark":"[0-9a-f]{40,}"/.test(readFileSync(path, "utf8"))
  } catch {
    return false
  }
}

describe("the worktrees made", () => {
  // A source of made worktrees, and how many listen to it.
  const source = () => {
    const listeners = new Set<(made: WorkMade) => void>()
    return {
      listeners,
      onMade: (listener: (made: WorkMade) => void) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
      make: (root: string) => {
        for (const listener of listeners) listener({ root, projectId: project })
      },
    }
  }

  it("tells each worktree made after subscribing, in order, and none before", async ({
    resources,
  }) => {
    const from = source()
    from.make("/before")
    const { works } = open(() => [], { onMade: from.onMade })
    resources.defer(() => works.close())
    const stop = new AbortController()
    const seen: string[] = []
    const done = (async () => {
      for await (const one of works.made("owner", stop.signal)) seen.push(one.root)
    })()
    await new Promise((resolve) => setTimeout(resolve))
    from.make("/a")
    from.make("/b")
    await vi.waitFor(() => expect(seen).toEqual(["/a", "/b"]))
    stop.abort()
    await done
    // Ended on abort: it no longer listens.
    expect(from.listeners.size).toBe(0)
  })

  it("ends when its owner's connection goes, and not for another's", async ({ resources }) => {
    const from = source()
    const { works } = open(() => [], { onMade: from.onMade })
    resources.defer(() => works.close())
    const run = (owner: string) => {
      const seen: string[] = []
      const done = (async () => {
        for await (const one of works.made(owner)) seen.push(one.root)
      })()
      return { seen, done }
    }
    const gone = run("gone")
    const stays = run("stays")
    await new Promise((resolve) => setTimeout(resolve))
    works.release("gone")
    await gone.done
    from.make("/a")
    await vi.waitFor(() => expect(stays.seen).toEqual(["/a"]))
    expect(gone.seen).toEqual([])
    expect(from.listeners.size).toBe(1)
    await works.close()
    await stays.done
    expect(from.listeners.size).toBe(0)
  })
})

describe.skipIf(!hasGit)("what a work holds that lives only in its worktree", () => {
  // The repository pushed to an origin of its own, as `origin/HEAD` points at its main.
  const withOrigin = (fixture: Fixture) => {
    const bare = join(fixture.holder, "origin.git")
    execFileSync("git", ["init", "--bare", "--quiet", "-b", "main", bare])
    fixture.main.git("remote", "add", "origin", bare)
    fixture.main.git("push", "--quiet", "origin", "main")
    fixture.main.git("fetch", "--quiet", "origin")
    fixture.main.git("remote", "set-head", "origin", "main")
    return join(fixture.main.root, ".git")
  }
  const commit = (checkout: Checkout, file: string) => {
    checkout.write(file, `${file}\n`)
    checkout.git("add", "-A")
    checkout.git("commit", "--quiet", "-m", file)
  }
  const closed: PullRequest = {
    number: 3,
    url: "https://github.com/a/b/pull/3",
    title: "Gone",
    state: "closed",
  }
  const standing = (work: Work | undefined) => ({
    uncommitted: work?.uncommitted,
    unpushed: work?.unpushed,
    safe: work?.safe,
  })

  it("counts the paths changed and not committed, untracked ones too and ignored ones not, and the commits no remote holds", async ({
    fixture,
    resources,
  }) => {
    withOrigin(fixture)
    const each = fixture.worktree("each")
    commit(each, "c.txt")
    each.write("a.txt", "changed\n")
    each.write("b.txt", "staged\n")
    each.git("add", "b.txt")
    each.write("new/deep.txt", "new\n")
    each.write(".gitignore", "ignored.log\n")
    each.write("ignored.log", "x\n")
    const { works } = open(() => [{ terminalId: terminal(1), root: each.root }])
    resources.defer(() => works.close())
    // a.txt, b.txt, new/deep.txt and .gitignore; not ignored.log. One commit, not pushed.
    expect(standing((await current(works)).get(each.root))).toEqual({
      uncommitted: 4,
      unpushed: 1,
      safe: false,
    })
    each.git("push", "--quiet", "origin", "each")
    each.git("add", "-A")
    each.git("commit", "--quiet", "-m", "all")
    each.git("push", "--quiet", "origin", "each")
    expect(standing((await current(works)).get(each.root))).toMatchObject({
      uncommitted: 0,
      unpushed: 0,
    })
  })

  it("is safe when the work is merged and nothing is uncommitted, whatever the remote holds", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    withOrigin(fixture)
    const start = main.git("rev-parse", "HEAD").trim()
    const squashed = fixture.worktree("squashed")
    commit(squashed, "c.txt")
    main.git("merge", "--quiet", "--squash", "squashed")
    main.git("commit", "--quiet", "-m", "squash")
    main.git("push", "--quiet", "origin", "main")
    const { works } = open(() => [{ terminalId: terminal(1), root: squashed.root, base: start }])
    resources.defer(() => works.close())
    // Its own commit was never pushed: the remote branch is gone after a squash merge.
    expect(standing((await current(works)).get(squashed.root))).toEqual({
      uncommitted: 0,
      unpushed: 1,
      safe: true,
    })
  })

  it("is no longer safe once a file that may hold secrets, which the snapshot leaves out, appears untracked", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    withOrigin(fixture)
    const start = main.git("rev-parse", "HEAD").trim()
    const squashed = fixture.worktree("squashed")
    commit(squashed, "c.txt")
    main.git("merge", "--quiet", "--squash", "squashed")
    main.git("commit", "--quiet", "-m", "squash")
    main.git("push", "--quiet", "origin", "main")
    const { works } = open(() => [{ terminalId: terminal(1), root: squashed.root, base: start }], {
      snapshotHeld: () => (path) => path.endsWith(".env.local"),
    })
    resources.defer(() => works.close())
    expect((await current(works)).get(squashed.root)).toMatchObject({ uncommitted: 0, safe: true })
    squashed.write(".env.local", "KEY=1\n")
    expect((await current(works)).get(squashed.root)).toMatchObject({
      uncommitted: 1,
      safe: false,
    })
  })

  it("is safe when its pull request was closed with nothing uncommitted or unpushed, not with a commit unpushed, and never while it is open", async ({
    fixture,
    resources,
  }) => {
    const commonDir = withOrigin(fixture)
    const pushed = fixture.worktree("pushed")
    const ahead = fixture.worktree("ahead")
    const opened = fixture.worktree("open")
    for (const each of [pushed, ahead, opened])
      commit(each, `${each.git("branch", "--show-current").trim()}.txt`)
    pushed.git("push", "--quiet", "origin", "pushed")
    opened.git("push", "--quiet", "origin", "open")
    ahead.git("push", "--quiet", "origin", "ahead")
    commit(ahead, "more.txt")
    const requests = new Map<string, PullRequest>([
      ["pushed", closed],
      ["ahead", closed],
      ["open", { ...closed, state: "open" }],
    ])
    const { works } = open(
      () =>
        [pushed, ahead, opened].map((each, at) => ({
          terminalId: terminal(at + 1),
          root: each.root,
          commonDir,
        })),
      { pullRequest: (_dir, branch) => requests.get(branch) },
    )
    resources.defer(() => works.close())
    const found = await current(works)
    expect(standing(found.get(pushed.root))).toEqual({ uncommitted: 0, unpushed: 0, safe: true })
    expect(standing(found.get(ahead.root))).toEqual({ uncommitted: 0, unpushed: 1, safe: false })
    expect(standing(found.get(opened.root))).toEqual({ uncommitted: 0, unpushed: 0, safe: false })
  })

  it("is never safe while its pull request is open, though its work is merged", async ({
    fixture,
    resources,
  }) => {
    const { main } = fixture
    const commonDir = withOrigin(fixture)
    const start = main.git("rev-parse", "HEAD").trim()
    const squashed = fixture.worktree("squashed")
    commit(squashed, "c.txt")
    main.git("merge", "--quiet", "--squash", "squashed")
    main.git("commit", "--quiet", "-m", "squash")
    main.git("push", "--quiet", "origin", "main")
    const { works } = open(
      () => [{ terminalId: terminal(1), root: squashed.root, base: start, commonDir }],
      {
        pullRequest: () => ({ ...closed, state: "draft" }),
      },
    )
    resources.defer(() => works.close())
    expect(standing((await current(works)).get(squashed.root))).toMatchObject({ safe: false })
  })

  it("is safe at the commit its pull request merged, though git can't find it in main", async ({
    fixture,
    resources,
  }) => {
    const commonDir = withOrigin(fixture)
    const merged = fixture.worktree("merged")
    commit(merged, "c.txt")
    const head = merged.git("rev-parse", "HEAD").trim()
    const { works } = open(() => [{ terminalId: terminal(1), root: merged.root, commonDir }], {
      pullRequest: () => ({ ...closed, state: "merged", head }),
    })
    resources.defer(() => works.close())
    const found = (await current(works)).get(merged.root)
    expect(found).toMatchObject({ merged: false, safe: true })
    // What the runner reads for itself never goes to the client.
    expect(found?.pullRequest).not.toHaveProperty("head")
    expect(await works.safeAt(merged.root)).toBe(true)
    commit(merged, "more.txt")
    expect(await works.safeAt(merged.root)).toBe(false)
  })

  describe("what closing a terminal leaves", () => {
    it("is its worktrees that are neither safe nor empty, with what each holds", async ({
      fixture,
      resources,
    }) => {
      const commonDir = withOrigin(fixture)
      const [safe, empty, work, pulled, other] = ["safe", "empty", "work", "pulled", "other"].map(
        (name) => fixture.worktree(name),
      ) as [Checkout, Checkout, Checkout, Checkout, Checkout]
      for (const each of [safe, work, pulled, other]) commit(each, "c.txt")
      safe.git("push", "--quiet", "origin", "safe")
      const requests = new Map<string, PullRequest>([
        ["safe", closed],
        ["pulled", { ...closed, number: 12, state: "open" }],
      ])
      const { works } = open(
        () => [
          ...[safe, empty, work, pulled].map(({ root }) => ({
            terminalId: terminal(1),
            root,
            commonDir,
          })),
          { terminalId: terminal(2), root: other.root, commonDir },
        ],
        {
          pullRequest: (_dir, branch) => requests.get(branch),
          holds: async (root) => (root === work.root ? "1 commit" : undefined),
        },
      )
      resources.defer(() => works.close())
      // Asked of works no one has watched or read yet.
      expect(await works.leaving([terminal(1)])).toEqual([
        { root: work.root, terminalId: terminal(1), branch: "work", holds: "1 commit" },
        {
          root: pulled.root,
          terminalId: terminal(1),
          branch: "pulled",
          holds: "an open pull request (#12)",
        },
      ])
      expect(await works.leaving([terminal(3)])).toEqual([])
    })
  })

  describe("closing", () => {
    it("closes a safe work, read afresh, without asking what main lacks; one made unsafe since asks", async ({
      fixture,
      resources,
    }) => {
      const commonDir = withOrigin(fixture)
      const pushed = fixture.worktree("pushed")
      commit(pushed, "c.txt")
      pushed.git("push", "--quiet", "origin", "pushed")
      const { works, removed } = open(
        () => [{ terminalId: terminal(1), root: pushed.root, commonDir }],
        { pullRequest: () => closed },
      )
      resources.defer(() => works.close())
      expect((await current(works)).get(pushed.root)?.safe).toBe(true)
      await works.closeWork(pushed.root, false)
      expect(removed).toEqual([[pushed.root, false]])
      // The mark the service reads: safe, passed apart from `force`.
      const marks: boolean[] = []
      const again = open(() => [{ terminalId: terminal(1), root: pushed.root, commonDir }], {
        pullRequest: () => closed,
        remove: async (_root, _force, safe) => (
          marks.push(safe === true),
          { ok: true, branchDeleted: false }
        ),
      })
      resources.defer(() => again.works.close())
      await current(again.works)
      await again.works.closeWork(pushed.root, false)
      // Changed after it was told safe, before it was closed.
      pushed.write("late.txt", "late\n")
      await again.works.closeWork(pushed.root, false)
      expect(marks).toEqual([true, false])
    })

    it("is not safe for a forced close", async ({ fixture, resources }) => {
      const commonDir = withOrigin(fixture)
      const pushed = fixture.worktree("pushed")
      commit(pushed, "c.txt")
      pushed.git("push", "--quiet", "origin", "pushed")
      const marks: (boolean | undefined)[] = []
      const { works } = open(() => [{ terminalId: terminal(1), root: pushed.root, commonDir }], {
        pullRequest: () => closed,
        remove: async (_root, _force, safe) => (
          marks.push(safe),
          { ok: true, branchDeleted: false }
        ),
      })
      resources.defer(() => works.close())
      await works.closeWork(pushed.root, true)
      expect(marks).toEqual([false])
    })
  })

  describe("fetching", () => {
    it("fetches the origins of the project's repositories, then reads its works again for the new fetch time", async ({
      fixture,
      resources,
    }) => {
      const commonDir = withOrigin(fixture)
      const each = fixture.worktree("each")
      const row: { fetchedAt: number } = { fetchedAt: 1 }
      const asked: (readonly string[])[] = []
      const { works } = open(
        () => [{ terminalId: terminal(1), root: each.root, commonDir, fetchedAt: row.fetchedAt }],
        {
          fetch: async (dirs) => {
            asked.push(dirs)
            row.fetchedAt = 99
          },
        },
      )
      resources.defer(() => works.close())
      expect((await current(works)).get(each.root)?.fetchedAt).toBe(1)
      await works.fetch(project)
      expect(asked).toEqual([[commonDir]])
      expect((await current(works)).get(each.root)?.fetchedAt).toBe(99)
    })

    it("fetches nothing for a project with no works", async ({ fixture, resources }) => {
      const asked: unknown[] = []
      const { works } = open(() => [{ terminalId: terminal(1), root: fixture.main.root }], {
        fetch: async (dirs) => void asked.push(dirs),
      })
      resources.defer(() => works.close())
      await works.fetch("33333333-3333-4333-8333-333333333333")
      await works.fetch(project)
      expect(asked).toEqual([])
    })

    it("tells the project's repositories whose fetches fail, oldest first, from what the fetches left", ({
      resources,
    }) => {
      const rows = [
        { terminalId: terminal(1), root: "/w/a", commonDir: "/r/api/.git" },
        { terminalId: terminal(2), root: "/w/b", commonDir: "/r/web.git" },
        { terminalId: terminal(3), root: "/w/c", commonDir: "/r/docs/.git" },
        { terminalId: terminal(4), root: "/w/d", commonDir: "/r/api/.git" },
      ]
      const states: Record<string, { failed?: string; failingSince?: number }> = {
        "/r/api/.git": { failed: "Could not resolve host", failingSince: 20 },
        "/r/web.git": { failed: "Permission denied", failingSince: 10 },
        "/r/docs/.git": {},
      }
      const { works } = open(() => rows, { origin: (dir) => states[dir] ?? {} })
      resources.defer(() => works.close())
      expect(works.origins(project)).toEqual([
        { repository: "web", said: "Permission denied", since: 10 },
        { repository: "api", said: "Could not resolve host", since: 20 },
      ])
      expect(works.origins("33333333-3333-4333-8333-333333333333")).toEqual([])
    })
  })
})

describe("a repository's name", () => {
  it("is its folder's, or a bare repository's without .git", () => {
    expect(repositoryName("/home/a/novadeck/.git")).toBe("novadeck")
    expect(repositoryName("/srv/git/novadeck.git")).toBe("novadeck")
    expect(repositoryName("/srv/git/mirror")).toBe("mirror")
  })
})

describe.skipIf(!hasGit)("the pull request of a work", () => {
  const request: PullRequest = {
    number: 12,
    url: "https://github.com/a/b/pull/12",
    title: "Add",
    state: "open",
  } as const

  // A Works over the main checkout whose pull request lookup is `lookup`.
  const withLookup = (
    root: string,
    lookup: (commonDir: string, branch: string) => PullRequest | undefined,
  ) =>
    new Works({
      tracked: () => [
        {
          ...tracked({ terminalId: terminal(1), root }),
          commonDir: join(root, ".git"),
        },
      ],
      presences: async () => [],
      show: async () => "item",
      remove: async () => ({ ok: true, branchDeleted: false }),
      pullRequest: lookup,
      everyMs: 20,
      firstMs: everything,
      snapshots: snapshotsFor(),
    })

  it("is asked of the repository's common dir and the checkout's branch, and carried by the work", async ({
    fixture,
    resources,
  }) => {
    const asked: [string, string][] = []
    const works = withLookup(fixture.main.root, (commonDir, branch) => {
      asked.push([commonDir, branch])
      return request
    })
    resources.defer(() => works.close())
    const found = await current(works)
    expect(found.get(fixture.main.root)?.pullRequest).toEqual(request)
    expect(asked[0]).toEqual([join(fixture.main.root, ".git"), "main"])
  })

  it("is asked about the branch the checkout is on now, which the works report", async ({
    fixture,
    resources,
  }) => {
    execFileSync("git", ["switch", "--quiet", "-c", "renamed"], { cwd: fixture.main.root })
    const asked: string[] = []
    const works = withLookup(fixture.main.root, (_commonDir, branch) => {
      asked.push(branch)
      return undefined
    })
    resources.defer(() => works.close())
    await current(works)
    expect(asked).toContain("renamed")
    expect(works.branches()).toEqual([
      { commonDir: join(fixture.main.root, ".git"), branch: "renamed" },
    ])
  })

  it("carries an open pull request's target, checks and review in the contract's words", async ({
    fixture,
    resources,
  }) => {
    // Every open pull request a forge finds names its target and the runner kinds of its
    // unfinished checks, which the contract doesn't carry: the work keeps its pull request.
    const works = withLookup(fixture.main.root, () => ({
      ...request,
      ci: "running",
      base: "main",
      checks: [
        { name: "lint", state: "passed" },
        { name: "mac", state: "queued", since: 1, runner: "macos-latest" },
        { name: "deploy", state: "held", hold: "approval" },
      ],
      review: "required",
    }))
    resources.defer(() => works.close())
    const found = await current(works)
    expect(found.get(fixture.main.root)?.pullRequest).toEqual({
      ...request,
      ci: "running",
      base: "main",
      checks: [
        { name: "lint", state: "passed" },
        { name: "mac", state: "waiting" },
        { name: "deploy", state: "waiting" },
      ],
      review: "required",
    })
  })

  it("is left out of a work the lookup knows none for", async ({ fixture, resources }) => {
    const works = withLookup(fixture.main.root, () => undefined)
    resources.defer(() => works.close())
    const found = await current(works)
    expect(found.get(fixture.main.root)).not.toHaveProperty("pullRequest")
  })

  it("cuts a title too long for the wire, and drops a pull request that is still invalid", async ({
    fixture,
    resources,
  }) => {
    const long = withLookup(fixture.main.root, () => ({ ...request, title: "t".repeat(5000) }))
    resources.defer(() => long.close())
    const found = await current(long)
    expect(found.get(fixture.main.root)?.pullRequest?.title).toHaveLength(512)
    const bad = withLookup(fixture.main.root, () => ({ ...request, url: "not an address" }))
    resources.defer(() => bad.close())
    const without = await current(bad)
    expect([...without.keys()]).toEqual([fixture.main.root])
    expect(without.get(fixture.main.root)).not.toHaveProperty("pullRequest")
  })

  it("reaches a watcher with the work's next change once the lookup knows it", async ({
    fixture,
    resources,
  }) => {
    let known: PullRequest | undefined
    const works = withLookup(fixture.main.root, () => known)
    resources.defer(() => works.close())
    const stop = new AbortController()
    resources.defer(() => stop.abort())
    const seen: (Work["pullRequest"] | undefined)[] = []
    for await (const change of works.watch("owner", stop.signal)) {
      if (change.type === "synced") known = request
      if (change.type === "changed") seen.push(change.work.pullRequest)
      if (seen.length === 2) break
    }
    expect(seen).toEqual([undefined, request])
    expect(works.watched()).toBe(false)
  })
})

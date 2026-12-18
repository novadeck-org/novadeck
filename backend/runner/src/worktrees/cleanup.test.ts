import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import { vi } from "vitest"

import { describe, expect, it as base } from "../test.js"
import { WorkspaceStore } from "../workspaces/store.js"
import type { OwnerState } from "./cleanup.js"
import type { Presence } from "./occupied.js"
import { removeFolder } from "./repo.js"
import { Worktrees } from "./worktrees.js"

// A minute between any two commits: a landing is told by when it was made.
let seconds = 1_790_000_000

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], {
    env: { ...process.env, GIT_COMMITTER_DATE: `${(seconds += 60)} +0000` },
    cwd,
    encoding: "utf8",
  }).trim()

const temporary = (resources: { defer: (cleanup: () => void) => void }, name: string): string => {
  const folder = realpathSync.native(mkdtempSync(join(tmpdir(), `novadeck-${name}-`)))
  resources.defer(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }))
  return folder
}

const repository = (parent: string, name: string): string => {
  const repo = join(parent, name)
  mkdirSync(repo)
  git(repo, "init", "--quiet", "-b", "main")
  writeFileSync(join(repo, "a.txt"), "a\n")
  git(repo, "add", "-A")
  git(repo, "commit", "--quiet", "-m", "first")
  return repo
}

type Fixture = {
  repo: string
  project: string
  store: WorkspaceStore
  /** Where each terminal is; one not listed is gone. */
  owners: Map<string, OwnerState>
  /** The worktrees an agent is working in. */
  busy: Set<string>
  /** Who is in a worktree; nobody where not set. */
  presence: Map<string, Presence["who"]>
  /** When an agent last worked in a worktree. */
  visits: Map<string, number>
  /** Whether who is in the worktrees can't be told. */
  blind: { on: boolean }
  /** The branches with an open pull request. */
  pulls: Set<string>
  worktrees: Worktrees
  /** The service's clock. */
  clock: { t: number }
  /** Makes a worktree owned by `t1` with a commit on its branch. */
  work: (branch: string, committed?: boolean) => Promise<string>
}

const it = base.extend<{ fx: Fixture }>({
  fx: async ({ resources }, use) => {
    const repo = repository(temporary(resources, "cl-repo"), "api")
    const root = temporary(resources, "cl-root")
    const owners = new Map<string, OwnerState>([["t1", "open"]])
    const busy = new Set<string>()
    const presence = new Map<string, Presence["who"]>()
    const visits = new Map<string, number>()
    const blind = { on: false }
    const pulls = new Set<string>()
    const store = new WorkspaceStore(":memory:")
    resources.defer(() => store.close())
    const project = randomUUID()
    await store.createProject({ id: project, name: "P", cwd: repo })
    const clock = { t: Date.now() }
    const worktrees = new Worktrees(store, {
      now: () => clock.t,
      exists: (id) => owners.has(id),
      owner: (id) => owners.get(id) ?? "gone",
      busy: (row) =>
        Promise.resolve(busy.has(row.path) ? "An agent is working in that worktree." : undefined),
      occupied: async () => {
        if (blind.on) throw new Error("lsof listed no process")
        return (row) => ({ who: presence.get(row.path), at: visits.get(row.path) ?? 0 })
      },
      openPull: (_row, branch) => branch !== null && pulls.has(branch),
      root,
      projectFolder: () => repo,
    })
    resources.defer(() => worktrees.stop())
    const work = async (branch: string, committed = true): Promise<string> => {
      const opened = await worktrees.open({
        title: "Some work",
        projectId: project,
        terminalId: "t1",
        cwd: repo,
        branch,
      })
      if (!opened.ok) throw new Error(opened.reason)
      if (committed) {
        writeFileSync(join(opened.path, `${branch}.txt`), "w\n")
        git(opened.path, "add", "-A")
        git(opened.path, "commit", "--quiet", "-m", `work on ${branch}`)
      }
      return opened.path
    }
    await use({
      repo,
      project,
      store,
      owners,
      busy,
      presence,
      visits,
      blind,
      pulls,
      worktrees,
      clock,
      work,
    })
  },
})

// Waits for a look that nothing asked for by name (a timer's, a close's) to remove the folder.
const goes = async (path: string): Promise<boolean> => {
  // eslint-disable-next-line no-await-in-loop -- Polling, one wait after another.
  for (let tries = 0; tries < 100 && existsSync(path); tries += 1) await sleep(50)
  return !existsSync(path)
}

const squashIntoMain = (f: Fixture, branch: string) => {
  git(f.repo, "merge", "--quiet", "--squash", branch)
  git(f.repo, "commit", "--quiet", "-m", `squash ${branch}`)
}

describe("cleaning up merged worktrees", () => {
  it("leaves a worktree just merged while its owner is open, and removes it once the owner closed", async ({
    fx: f,
  }) => {
    const path = await f.work("squashed")
    squashIntoMain(f, "squashed")
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(true)
    // asleep (hibernated) reads as open too
    f.owners.set("t1", "history")
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(false)
    expect(f.store.worktree(path)).toBeUndefined()
    expect(git(f.repo, "branch", "--list", "squashed")).toBe("")
  })

  it("removes a squash-merged worktree whose files main has changed again since", async ({
    fx: f,
  }) => {
    const path = await f.work("landed")
    squashIntoMain(f, "landed")
    writeFileSync(join(f.repo, "landed.txt"), "main's own\n")
    git(f.repo, "commit", "--quiet", "-am", "main changes it again")
    f.owners.set("t1", "history")
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(false)
    expect(git(f.repo, "branch", "--list", "landed")).toBe("")
  })

  it("keeps a squash-merged worktree with a commit main lacks, or whose squash main reverted", async ({
    fx: f,
  }) => {
    const more = await f.work("more")
    const reverted = await f.work("reverted")
    squashIntoMain(f, "more")
    writeFileSync(join(f.repo, "more.txt"), "main's own\n")
    git(f.repo, "commit", "--quiet", "-am", "main changes it again")
    writeFileSync(join(more, "after.txt"), "after\n")
    git(more, "add", "-A")
    git(more, "commit", "--quiet", "-m", "after the squash")
    squashIntoMain(f, "reverted")
    git(f.repo, "revert", "--no-edit", "HEAD")
    f.owners.set("t1", "history")
    await f.worktrees.tidy()
    expect(existsSync(more)).toBe(true)
    expect(existsSync(reverted)).toBe(true)
    expect(git(f.repo, "branch", "--list", "more")).not.toBe("")
  })

  it("removes a merged worktree with no owner, or whose owner is gone from both places", async ({
    fx: f,
  }) => {
    const orphaned = await f.work("orphaned")
    const gone = await f.work("gone")
    // Both are merged by fast-forward: nothing beyond main.
    git(f.repo, "merge", "--quiet", "orphaned", "gone")
    f.store.orphanWorktree(orphaned)
    f.owners.clear()
    await f.worktrees.tidy()
    expect(existsSync(orphaned)).toBe(false)
    expect(existsSync(gone)).toBe(false)
  })

  it("keeps an unmerged worktree whose owner closed, and an orphaned one, until told otherwise", async ({
    fx: f,
  }) => {
    const closed = await f.work("closed")
    const orphaned = await f.work("orphaned")
    f.owners.set("t1", "history")
    f.store.orphanWorktree(orphaned)
    await f.worktrees.tidy()
    expect(existsSync(closed)).toBe(true)
    expect(existsSync(orphaned)).toBe(true)
    expect(f.store.worktree(orphaned)?.terminalId).toBeNull()
  })

  it("keeps a merged worktree with uncommitted files after its owner closed", async ({ fx: f }) => {
    const path = await f.work("dirty")
    git(f.repo, "merge", "--quiet", "dirty")
    writeFileSync(join(path, "loose.txt"), "x\n")
    f.owners.set("t1", "history")
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(true)
  })

  it("never removes one an agent works in, until it stops", async ({ fx: f }) => {
    const path = await f.work("busy")
    git(f.repo, "merge", "--quiet", "busy")
    f.owners.set("t1", "history")
    f.busy.add(path)
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(true)
    f.busy.delete(path)
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(false)
  })

  it("never removes one whose status git couldn't read", async ({ fx: f }) => {
    const path = await f.work("unreadable")
    git(f.repo, "merge", "--quiet", "unreadable")
    writeFileSync(
      git(path, "rev-parse", "--path-format=absolute", "--git-path", "index"),
      "not an index",
    )
    f.owners.set("t1", "history")
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(true)
    expect(f.store.worktree(path)).toBeDefined()
  })

  it("does nothing for an owner restored from History: the worktree stays, unmerged", async ({
    fx: f,
  }) => {
    const path = await f.work("restored")
    f.owners.set("t1", "history")
    await f.worktrees.tidy()
    // Restored as another terminal: the History row went, nothing is pruned.
    f.owners.delete("t1")
    f.owners.set("t2", "open")
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(true)
    expect(f.store.worktree(path)).toBeDefined()
  })

  it("looks again on a timer, and when a terminal closes", async ({ fx: f }) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    try {
      const path = await f.work("timed")
      git(f.repo, "merge", "--quiet", "timed")
      f.worktrees.start()
      // The first look, as it starts: the owner is open.
      await sleep(300)
      expect(existsSync(path)).toBe(true)
      f.owners.set("t1", "history")
      vi.advanceTimersByTime(59_000)
      await sleep(300)
      expect(existsSync(path)).toBe(true)
      vi.advanceTimersByTime(1_000)
      expect(await goes(path)).toBe(true)
      // And on a close, without waiting for the timer.
      f.owners.set("t3", "open")
      const second = await f.work("closing")
      f.store.setWorktreeOwner(second, "t3")
      git(f.repo, "merge", "--quiet", "closing")
      f.owners.set("t3", "history")
      f.worktrees.ownerClosed()
      expect(await goes(second)).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

const minute = 60_000

// A remote of the repository, as a clone has it: main is origin's from here on.
const withOrigin = (f: Fixture): string => {
  const bare = join(f.repo, "..", "origin.git")
  git(f.repo, "clone", "--quiet", "--bare", f.repo, bare)
  git(f.repo, "remote", "add", "origin", bare)
  git(f.repo, "fetch", "--quiet", "origin")
  git(f.repo, "remote", "set-head", "origin", "main")
  return bare
}

const branchesOf = (f: Fixture): string[] =>
  git(f.repo, "branch", "--format=%(refname:short)").split("\n")

// A look now, and one `after` later, with whatever `between` does before it.
const leftAlone = async (f: Fixture, after: number, between?: () => void): Promise<void> => {
  await f.worktrees.tidy()
  between?.()
  f.clock.t += after
  await f.worktrees.tidy()
}

describe("cleaning up while the owner is open", () => {
  it("removes a worktree once its work landed and it was left alone for 30 minutes", async ({
    fx: f,
  }) => {
    const path = await f.work("done")
    squashIntoMain(f, "done")
    await leftAlone(f, 29 * minute)
    expect(existsSync(path)).toBe(true)
    f.clock.t += minute
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(false)
    expect(f.store.worktree(path)).toBeUndefined()
    expect(branchesOf(f)).toEqual(["main"])
  })

  it("takes a merge commit, a fast-forward and a rebase merge for landed too", async ({
    fx: f,
  }) => {
    const paths = [await f.work("forward"), await f.work("merged"), await f.work("rebased")]
    git(f.repo, "merge", "--quiet", "--ff-only", "forward")
    git(f.repo, "merge", "--quiet", "--no-ff", "-m", "merge", "merged")
    git(f.repo, "cherry-pick", "rebased")
    await leftAlone(f, 30 * minute)
    expect(paths.filter((path) => existsSync(path))).toEqual([])
  })

  it("keeps one nothing was done in, one whose work was undone, and one that only caught up", async ({
    fx: f,
  }) => {
    const empty = await f.work("empty", false)
    const undone = await f.work("undone")
    git(undone, "revert", "--no-edit", "HEAD")
    const hollow = await f.work("hollow", false)
    git(hollow, "commit", "--quiet", "--allow-empty", "-m", "nothing")
    const behind = await f.work("behind", false)
    const other = await f.work("other")
    squashIntoMain(f, "other")
    git(behind, "merge", "--quiet", "main")
    await leftAlone(f, 60 * 24 * minute)
    expect([empty, undone, hollow, behind].map((path) => existsSync(path))).toEqual(
      Array(4).fill(true),
    )
    expect(existsSync(other)).toBe(false)
  })

  it("keeps one with work that never landed, or that main reverted", async ({ fx: f }) => {
    const open = await f.work("unlanded")
    const reverted = await f.work("reverted")
    squashIntoMain(f, "reverted")
    git(f.repo, "revert", "--no-edit", "HEAD")
    await leftAlone(f, 60 * 24 * minute)
    expect(existsSync(open)).toBe(true)
    expect(existsSync(reverted)).toBe(true)
  })

  it("keeps one whose later commit took a part of the landed work back, its owner open or closed", async ({
    fx: f,
  }) => {
    const write = (path: string, name: string, text: string) => {
      writeFileSync(join(path, name), text)
      git(path, "add", "-A")
      git(path, "commit", "--quiet", "-m", `write ${name}`)
    }
    const lines = (first: string, last: string) =>
      [first, ...Array(20).fill("same"), last, ""].join("\n")
    write(f.repo, "long.txt", lines("a", "z"))
    const dropped = await f.work("dropped")
    write(dropped, "extra.txt", "x\n")
    const hunk = await f.work("hunk", false)
    write(hunk, "long.txt", lines("A", "Z"))
    const rebased = await f.work("picked")
    write(rebased, "more.txt", "m\n")
    squashIntoMain(f, "dropped")
    squashIntoMain(f, "hunk")
    git(f.repo, "cherry-pick", "main..picked")
    // Each goes on after its merge: the whole of it no longer is what main has.
    git(dropped, "rm", "--quiet", "extra.txt")
    git(dropped, "commit", "--quiet", "-m", "drop extra.txt")
    write(hunk, "long.txt", lines("a", "Z"))
    git(rebased, "rm", "--quiet", "more.txt")
    git(rebased, "commit", "--quiet", "-m", "drop more.txt")
    await leftAlone(f, 60 * 24 * minute)
    const all = [dropped, hunk, rebased]
    expect(all.map((path) => existsSync(path))).toEqual([true, true, true])
    f.owners.set("t1", "history")
    await f.worktrees.tidy()
    expect(all.map((path) => existsSync(path))).toEqual([true, true, true])
    expect(branchesOf(f)).toEqual(["dropped", "hunk", "main", "picked"])
  })

  it("takes a squash merge for landed where main changed the same file before and after it", async ({
    fx: f,
  }) => {
    const lines = (first: string, middle: string, last: string) =>
      [first, ...Array(20).fill("same"), middle, ...Array(20).fill("same"), last, ""].join("\n")
    const save = (path: string, text: string) => {
      writeFileSync(join(path, "long.txt"), text)
      git(path, "add", "-A")
      git(path, "commit", "--quiet", "-m", "edit long.txt")
    }
    save(f.repo, lines("a", "m", "z"))
    const path = await f.work("shared", false)
    save(path, lines("a", "M", "z"))
    save(f.repo, lines("A", "m", "z"))
    squashIntoMain(f, "shared")
    save(f.repo, lines("A", "again", "Z"))
    await leftAlone(f, 30 * minute)
    expect(existsSync(path)).toBe(false)
    expect(branchesOf(f)).toEqual(["main"])
  })

  it("keeps one with an uncommitted file, and one whose pull request is open", async ({
    fx: f,
  }) => {
    const dirty = await f.work("dirty")
    const pulled = await f.work("pulled")
    squashIntoMain(f, "dirty")
    squashIntoMain(f, "pulled")
    writeFileSync(join(dirty, "loose.txt"), "x\n")
    f.pulls.add("pulled")
    await leftAlone(f, 60 * 24 * minute)
    expect(existsSync(dirty)).toBe(true)
    expect(existsSync(pulled)).toBe(true)
  })

  it("keeps one someone is in, and waits a day where it is the last place an agent worked", async ({
    fx: f,
  }) => {
    const here = await f.work("here")
    const last = await f.work("last")
    squashIntoMain(f, "here")
    squashIntoMain(f, "last")
    f.presence.set(here, "here").set(last, "last")
    await leftAlone(f, 23 * 60 * minute)
    expect(existsSync(last)).toBe(true)
    f.clock.t += 60 * minute
    await f.worktrees.tidy()
    expect(existsSync(last)).toBe(false)
    expect(existsSync(here)).toBe(true)
  })

  it("starts the wait again on a commit, a file that came and went, or someone's visit", async ({
    fx: f,
  }) => {
    const path = await f.work("visited")
    squashIntoMain(f, "visited")
    f.owners.set("t2", "open")
    const loose = join(path, "loose.txt")
    const changes: [() => void, () => void][] = [
      [() => writeFileSync(loose, "x\n"), () => rmSync(loose)],
      [() => f.presence.set(path, "here"), () => f.presence.delete(path)],
      [() => f.presence.set(path, "last"), () => f.presence.delete(path)],
      [() => f.pulls.add("visited"), () => f.pulls.delete("visited")],
      // An agent's turn that came and went between two looks.
      [() => f.visits.set(path, f.clock.t), () => {}],
      [() => void f.store.setWorktreeOwner(path, "t2"), () => {}],
    ]
    for (const [begin, end] of changes) {
      // eslint-disable-next-line no-await-in-loop -- One change after another.
      await leftAlone(f, 20 * minute, begin)
      end()
      // eslint-disable-next-line no-await-in-loop -- As above.
      await leftAlone(f, 20 * minute)
      expect(existsSync(path)).toBe(true)
    }
    f.clock.t += 10 * minute
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(false)
  })

  it("starts the wait afresh for a worktree opened again where one was closed", async ({
    fx: f,
  }) => {
    const path = await f.work("again")
    squashIntoMain(f, "again")
    await f.worktrees.tidy()
    git(f.repo, "branch", "kept", "again")
    expect((await f.worktrees.closeAt(path, false)).ok).toBe(true)
    f.clock.t += 29 * minute
    git(f.repo, "branch", "--force", "again", "kept")
    const start = git(f.repo, "rev-parse", "main~1")
    git(f.repo, "worktree", "add", "--quiet", path, "again")
    f.store.insertWorktree({
      path,
      commonDir: join(f.repo, ".git"),
      branch: "again",
      base: start,
      projectId: f.project,
      terminalId: "t1",
      adopted: false,
      branchMade: true,
      createdAt: f.clock.t,
    })
    await leftAlone(f, 2 * minute)
    expect(existsSync(path)).toBe(true)
    f.clock.t += 28 * minute
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(false)
  })

  it("removes nothing while it can't be told who is in the worktrees", async ({ fx: f }) => {
    const path = await f.work("unseen")
    squashIntoMain(f, "unseen")
    await f.worktrees.tidy()
    f.blind.on = true
    f.clock.t += 60 * minute
    await f.worktrees.tidy()
    f.owners.set("t1", "history")
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(true)
    f.blind.on = false
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(false)
  })

  it("keeps a landed worktree of a closed owner while someone else is in it", async ({ fx: f }) => {
    const path = await f.work("shared")
    squashIntoMain(f, "shared")
    f.owners.set("t1", "history")
    f.presence.set(path, "here")
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(true)
    f.presence.delete(path)
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(false)
  })

  it("looks again right before it removes: someone who came meanwhile keeps it", async ({
    fx: f,
  }) => {
    const path = await f.work("raced")
    squashIntoMain(f, "raced")
    await f.worktrees.tidy()
    f.clock.t += 30 * minute
    // The look finds nobody; by the removal's turn in the queue an agent works there.
    const closeAt = f.worktrees.closeAt.bind(f.worktrees)
    const spy = vi.spyOn(f.worktrees, "closeAt").mockImplementation((...args) => {
      f.presence.set(path, "here")
      return closeAt(...args)
    })
    await f.worktrees.tidy()
    expect(spy).toHaveBeenCalledTimes(1)
    expect(existsSync(path)).toBe(true)
    expect(f.store.worktree(path)?.terminalId).toBe("t1")
  })

  it("starts the wait again after the computer slept", async ({ fx: f }) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    try {
      const path = await f.work("slept")
      squashIntoMain(f, "slept")
      f.worktrees.start()
      await f.worktrees.tidy()
      // An hour passes with no look, and a terminal closes before the timer comes.
      f.clock.t += 60 * minute
      await f.worktrees.tidy()
      expect(existsSync(path)).toBe(true)
      for (let passed = 0; passed < 30; passed += 1) {
        f.clock.t += minute
        vi.advanceTimersByTime(minute)
      }
      await f.worktrees.tidy()
      expect(existsSync(path)).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it("starts the wait again after the computer slept while a removal waited its turn", async ({
    fx: f,
  }) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    try {
      const path = await f.work("dozed")
      squashIntoMain(f, "dozed")
      f.worktrees.start()
      await f.worktrees.tidy()
      const pass = async (minutes: number) => {
        for (let passed = 0; passed < minutes; passed += 1) {
          f.clock.t += minute
          vi.advanceTimersByTime(minute)
        }
        await f.worktrees.tidy()
      }
      await pass(29)
      const closeAt = f.worktrees.closeAt.bind(f.worktrees)
      vi.spyOn(f.worktrees, "closeAt").mockImplementationOnce((...args) => {
        f.clock.t += 8 * 60 * minute
        return closeAt(...args)
      })
      await pass(1)
      expect(existsSync(path)).toBe(true)
      await pass(28)
      expect(existsSync(path)).toBe(true)
      await pass(3)
      expect(existsSync(path)).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it("removes one that landed and then caught up with main", async ({ fx: f }) => {
    const path = await f.work("caught")
    squashIntoMain(f, "caught")
    await f.work("other")
    squashIntoMain(f, "other")
    git(path, "merge", "--quiet", "--no-edit", "main")
    await leftAlone(f, 30 * minute)
    expect(existsSync(path)).toBe(false)
    expect(branchesOf(f)).toEqual(["main"])
  })

  it("keeps the branch while only the local main has the work, and deletes it once origin's does", async ({
    fx: f,
  }) => {
    withOrigin(f)
    const local = await f.work("local")
    const pushed = await f.work("pushed")
    squashIntoMain(f, "pushed")
    git(f.repo, "push", "--quiet", "origin", "main")
    squashIntoMain(f, "local")
    await leftAlone(f, 30 * minute)
    expect(existsSync(local)).toBe(false)
    expect(existsSync(pushed)).toBe(false)
    expect(branchesOf(f)).toEqual(["local", "main"])
  })

  it("keeps a branch another one has as its home, and one that landed only in its home", async ({
    fx: f,
  }) => {
    const lead = await f.work("lead")
    const member = await f.worktrees.open({
      title: "A part",
      projectId: f.project,
      terminalId: "t1",
      cwd: lead,
      branch: "member",
      home: "lead",
    })
    if (!member.ok) throw new Error(member.reason)
    writeFileSync(join(member.path, "member.txt"), "m\n")
    git(member.path, "add", "-A")
    git(member.path, "commit", "--quiet", "-m", "the part")
    // The member's part lands in the lead's branch, which isn't in main yet.
    git(lead, "merge", "--quiet", "--squash", "member")
    git(lead, "commit", "--quiet", "-m", "squash member")
    await leftAlone(f, 30 * minute)
    expect(existsSync(member.path)).toBe(false)
    expect(existsSync(lead)).toBe(true)
    expect(branchesOf(f)).toEqual(["lead", "main", "member"])
    // Then the lead's does: its worktree goes, and its branch stays for the member's.
    squashIntoMain(f, "lead")
    await leftAlone(f, 30 * minute)
    expect(existsSync(lead)).toBe(false)
    expect(branchesOf(f)).toEqual(["lead", "main", "member"])
  })
})

describe("cleaning up when History lets a terminal go", () => {
  it("keeps one with work that never landed, with no owner, however long", async ({ fx: f }) => {
    const path = await f.work("unmerged")
    const loose = await f.work("loose", false)
    writeFileSync(join(loose, "loose.txt"), "keep me\n")
    f.owners.set("t1", "history")
    await f.worktrees.tidy()
    f.owners.delete("t1")
    await f.worktrees.ownersPruned(["t1"])
    f.clock.t += 30 * 24 * 60 * minute
    await f.worktrees.tidy()
    for (const each of [path, loose]) {
      expect(existsSync(each)).toBe(true)
      expect(f.store.worktree(each)?.terminalId).toBeNull()
    }
    expect(existsSync(join(loose, "loose.txt"))).toBe(true)
  })

  it("removes one that landed", async ({ fx: f }) => {
    const path = await f.work("landed")
    squashIntoMain(f, "landed")
    f.owners.clear()
    await f.worktrees.ownersPruned(["t1"])
    expect(existsSync(path)).toBe(false)
    expect(f.store.worktree(path)).toBeUndefined()
  })
})

describe("removing a project", () => {
  it("removes an unmerged worktree, keeping loose files on a ref and the branch", async ({
    fx: f,
  }) => {
    const path = await f.work("unmerged")
    writeFileSync(join(path, "loose.txt"), "keep me\n")
    await f.worktrees.removeProject(f.project)
    expect(existsSync(path)).toBe(false)
    expect(f.store.worktree(path)).toBeUndefined()
    expect(git(f.repo, "branch", "--list", "unmerged")).toContain("unmerged")
    const refs = git(f.repo, "for-each-ref", "--format=%(refname)", "refs/novadeck/kept")
    expect(refs).toContain("unmerged-work")
    expect(git(f.repo, "show", `${refs.split("\n")[0]}:loose.txt`)).toBe("keep me")
  })

  it("keeps a detached HEAD's commits on a ref", async ({ fx: f }) => {
    const path = await f.work("detached")
    git(path, "checkout", "--quiet", "--detach")
    writeFileSync(join(path, "d.txt"), "d\n")
    git(path, "add", "-A")
    git(path, "commit", "--quiet", "-m", "only HEAD has this")
    await f.worktrees.removeProject(f.project)
    expect(existsSync(path)).toBe(false)
    expect(git(f.repo, "for-each-ref", "--format=%(refname)", "refs/novadeck/kept")).toContain(
      "detached-head",
    )
  })

  it("removes a worktree whose nested clone holds nothing its remote lacks", async ({ fx: f }) => {
    const path = await f.work("reading")
    // A clone made to read a library: clean, all of it on its origin.
    git(path, "clone", "--quiet", repository(join(f.repo, ".."), "library"), "library")
    await f.worktrees.removeProject(f.project)
    expect(existsSync(path)).toBe(false)
    expect(f.store.worktree(path)).toBeUndefined()
  })
})

describe("what stays when History lets a terminal go", () => {
  it("orphans a worktree it can't read and leaves its folder", async ({ fx: f }) => {
    const path = await f.work("stuck")
    writeFileSync(
      git(path, "rev-parse", "--path-format=absolute", "--git-path", "index"),
      "not an index",
    )
    f.owners.clear()
    await f.worktrees.ownersPruned(["t1"])
    expect(existsSync(path)).toBe(true)
    expect(f.store.worktree(path)?.terminalId).toBeNull()
  })

  it("orphans a worktree holding an untracked repository of its own, and leaves its folder", async ({
    fx: f,
  }) => {
    const path = await f.work("cloned")
    const lib = join(path, "lib")
    mkdirSync(lib)
    git(lib, "init", "--quiet", "-b", "main")
    writeFileSync(join(lib, "fix.c"), "the fix\n")
    git(lib, "add", "-A")
    git(lib, "commit", "--quiet", "-m", "fix")
    f.owners.clear()
    await f.worktrees.ownersPruned(["t1"])
    expect(existsSync(join(lib, "fix.c"))).toBe(true)
    expect(f.store.worktree(path)?.terminalId).toBeNull()
  })

  it("leaves one an agent works in, orphaned", async ({ fx: f }) => {
    const path = await f.work("busy")
    f.busy.add(path)
    f.owners.clear()
    await f.worktrees.ownersPruned(["t1"])
    expect(existsSync(path)).toBe(true)
    expect(f.store.worktree(path)?.terminalId).toBeNull()
  })

  it("leaves a worktree another terminal took meanwhile", async ({ fx: f }) => {
    const path = await f.work("taken")
    f.store.setWorktreeOwner(path, "t2")
    f.owners.set("t2", "open")
    await f.worktrees.ownersPruned(["t1"])
    expect(existsSync(path)).toBe(true)
    expect(f.store.worktree(path)?.terminalId).toBe("t2")
  })
})

describe("a terminal restored from History", () => {
  it("keeps its worktrees: merged ones stay under it, and prune later cleans the unmerged", async ({
    fx: f,
  }) => {
    const unmerged = await f.work("unmerged")
    const merged = await f.work("merged")
    git(f.repo, "merge", "--quiet", "merged")
    // t1 closed into History, then was restored as t2: the row went, the worktrees followed.
    f.owners.set("t1", "history")
    await f.worktrees.tidy()
    expect(existsSync(unmerged)).toBe(true)
    expect(existsSync(merged)).toBe(false)
    f.owners.set("t2", "open")
    await f.worktrees.ownerRestored("t1", "t2")
    f.owners.delete("t1")
    await f.worktrees.tidy()
    expect(existsSync(unmerged)).toBe(true)
    expect(f.store.worktree(unmerged)?.terminalId).toBe("t2")
    // Merged after the restore, still under an open owner: kept.
    git(f.repo, "merge", "--quiet", "unmerged")
    await f.worktrees.tidy()
    expect(existsSync(unmerged)).toBe(true)
  })

  it("stays with no owner when the restored terminal is closed and pruned with work in it", async ({
    fx: f,
  }) => {
    const path = await f.work("later")
    writeFileSync(join(path, "loose.txt"), "keep\n")
    f.owners.set("t2", "open")
    await f.worktrees.ownerRestored("t1", "t2")
    f.owners.delete("t1")
    f.owners.set("t2", "history")
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(true)
    f.owners.delete("t2")
    await f.worktrees.ownersPruned(["t2"])
    expect(existsSync(join(path, "loose.txt"))).toBe(true)
    expect(f.store.worktree(path)?.terminalId).toBeNull()
  })

  it("is never read as gone while its row is still in History and the move is queued", async ({
    fx: f,
  }) => {
    const path = await f.work("racing")
    git(f.repo, "merge", "--quiet", "racing")
    f.owners.set("t1", "history")
    f.owners.set("t2", "open")
    // The sweep asked while the move is ahead of it in the queue; its guard sees t2 open.
    const moved = f.worktrees.ownerRestored("t1", "t2")
    f.owners.delete("t1")
    await f.worktrees.tidy()
    await moved
    expect(existsSync(path)).toBe(true)
    expect(f.store.worktree(path)?.terminalId).toBe("t2")
  })
})

describe("removal re-checks through git", () => {
  it("does not delete files written after the check: git refuses unforced", async ({ fx: f }) => {
    const path = await f.work("late")
    git(f.repo, "merge", "--quiet", "late")
    writeFileSync(join(path, "late.txt"), "written after the check\n")
    const refused = await removeFolder(f.repo, path, false)
    expect(refused.ok).toBe(false)
    expect(existsSync(join(path, "late.txt"))).toBe(true)
    expect((await removeFolder(f.repo, path, true)).ok).toBe(true)
    expect(existsSync(path)).toBe(false)
  })
})

describe("looking again", () => {
  it("does not enter the queue again for an unchanged worktree, until it changes or a while passes", async ({
    fx: f,
  }) => {
    const path = await f.work("quiet")
    f.store.orphanWorktree(path)
    const spy = vi.spyOn(f.worktrees, "closeAt")
    await f.worktrees.tidy()
    expect(spy).toHaveBeenCalledTimes(1)
    await f.worktrees.tidy()
    await f.worktrees.tidy()
    expect(spy).toHaveBeenCalledTimes(1)
    // A commit changes HEAD.
    writeFileSync(join(path, "more.txt"), "m\n")
    git(path, "add", "-A")
    git(path, "commit", "--quiet", "-m", "more")
    await f.worktrees.tidy()
    expect(spy).toHaveBeenCalledTimes(2)
    await f.worktrees.tidy()
    expect(spy).toHaveBeenCalledTimes(2)
    // Main moving on changes the answer too.
    git(f.repo, "commit", "--quiet", "--allow-empty", "-m", "main moves")
    await f.worktrees.tidy()
    expect(spy).toHaveBeenCalledTimes(3)
    // And every fifteen minutes it is looked at anyway.
    f.clock.t += 16 * 60_000
    await f.worktrees.tidy()
    expect(spy).toHaveBeenCalledTimes(4)
  })

  it("looks at once when a worktree that was held becomes merged", async ({ fx: f }) => {
    const path = await f.work("becomes")
    f.owners.set("t1", "history")
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(true)
    git(f.repo, "merge", "--quiet", "becomes")
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(false)
  })
})

describe("stopping", () => {
  it("waits for a prune's removal, so none outlives the store", async ({ fx: f }) => {
    const path = await f.work("ending")
    squashIntoMain(f, "ending")
    f.owners.clear()
    const pruning = f.worktrees.ownersPruned(["t1"])
    await f.worktrees.stop()
    expect(existsSync(path)).toBe(false)
    await pruning
    // After a stop, a prune starts nothing.
    const second = await f.work("after")
    await f.worktrees.ownersPruned(["t1"])
    expect(existsSync(second)).toBe(true)
  })
})

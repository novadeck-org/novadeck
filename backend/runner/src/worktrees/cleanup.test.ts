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
  /** The worktrees someone is in. */
  presence: Set<string>
  /** Whether who is in the worktrees can't be told. */
  blind: { on: boolean }
  /** The branches with an open pull request. */
  pulls: Set<string>
  /** The worktrees whose work lives elsewhere too, as the panel has it. */
  safe: Set<string>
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
    const presence = new Set<string>()
    const blind = { on: false }
    const pulls = new Set<string>()
    const safe = new Set<string>()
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
        return (row) => presence.has(row.path)
      },
      openPull: (_row, branch) => branch !== null && pulls.has(branch),
      safe: async (row) => safe.has(row.path),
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
      blind,
      pulls,
      safe,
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

// The owner closes, and its worktrees are looked at.
const closed = async (f: Fixture, terminalId = "t1"): Promise<void> => {
  f.owners.set(terminalId, "history")
  f.worktrees.ownerClosed(terminalId)
  await f.worktrees.tidy()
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
    await closed(f)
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
    await closed(f)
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
    await closed(f)
    expect(existsSync(more)).toBe(true)
    expect(existsSync(reverted)).toBe(true)
    expect(git(f.repo, "branch", "--list", "more")).not.toBe("")
  })

  it("leaves a merged worktree with no owner, and one whose terminal closed long ago, to the person", async ({
    fx: f,
  }) => {
    const orphaned = await f.work("orphaned")
    const before = await f.work("before")
    git(f.repo, "merge", "--quiet", "orphaned", "before")
    f.store.orphanWorktree(orphaned)
    // Closed before this runner started, or by an older one: nothing closes now.
    f.owners.set("t1", "history")
    await f.worktrees.tidy()
    expect(existsSync(orphaned)).toBe(true)
    expect(existsSync(before)).toBe(true)
  })

  it("forgets one whose folder someone else removed, once its terminal is closed", async ({
    fx: f,
  }) => {
    const path = await f.work("vanished")
    git(f.repo, "worktree", "remove", "--force", path)
    await f.worktrees.tidy()
    expect(f.store.worktree(path)).toBeDefined()
    f.owners.set("t1", "history")
    await f.worktrees.tidy()
    expect(f.store.worktree(path)).toBeUndefined()
  })

  it("leaves one that stayed at the close, though its work lands later", async ({ fx: f }) => {
    const path = await f.work("later")
    await closed(f)
    git(f.repo, "merge", "--quiet", "later")
    f.safe.add(path)
    f.clock.t += 60_000
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(true)
  })

  it("keeps an unmerged worktree whose owner closed, and an orphaned one, until told otherwise", async ({
    fx: f,
  }) => {
    const kept = await f.work("closed")
    const orphaned = await f.work("orphaned")
    f.owners.set("t1", "history")
    f.store.orphanWorktree(orphaned)
    await f.worktrees.tidy()
    expect(existsSync(kept)).toBe(true)
    expect(existsSync(orphaned)).toBe(true)
    expect(f.store.worktree(orphaned)?.terminalId).toBeNull()
  })

  it("keeps a merged worktree with uncommitted files after its owner closed", async ({ fx: f }) => {
    const path = await f.work("dirty")
    git(f.repo, "merge", "--quiet", "dirty")
    writeFileSync(join(path, "loose.txt"), "x\n")
    await closed(f)
    expect(existsSync(path)).toBe(true)
  })

  it("never removes one an agent works in, until it stops", async ({ fx: f }) => {
    const path = await f.work("busy")
    git(f.repo, "merge", "--quiet", "busy")
    f.busy.add(path)
    await closed(f)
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
    await closed(f)
    expect(existsSync(path)).toBe(true)
    expect(f.store.worktree(path)).toBeDefined()
  })

  it("does nothing for an owner restored from History: the worktree stays, unmerged", async ({
    fx: f,
  }) => {
    const path = await f.work("restored")
    await closed(f)
    // Restored as another terminal: the History row went, nothing is pruned.
    f.owners.delete("t1")
    f.owners.set("t2", "open")
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(true)
    expect(f.store.worktree(path)).toBeDefined()
  })

  it("tries again on a timer while someone is still in it, for ten minutes", async ({ fx: f }) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    try {
      const path = await f.work("timed")
      const stuck = await f.work("stuck")
      git(f.repo, "merge", "--quiet", "timed", "stuck")
      f.worktrees.start()
      f.presence.add(path).add(stuck)
      await closed(f)
      expect(existsSync(path)).toBe(true)
      f.presence.delete(path)
      vi.advanceTimersByTime(60_000)
      expect(await goes(path)).toBe(true)
      f.clock.t += 11 * 60_000
      await f.worktrees.tidy()
      f.presence.delete(stuck)
      await f.worktrees.tidy()
      expect(existsSync(stuck)).toBe(true)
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

describe("while the owner is open", () => {
  it("removes nothing, however long ago it landed and whatever is known of it", async ({
    fx: f,
  }) => {
    const landed = await f.work("landed")
    const empty = await f.work("empty", false)
    const safe = await f.work("safe")
    const wanted = await f.work("wanted")
    squashIntoMain(f, "landed")
    f.safe.add(safe)
    f.worktrees.answerLeaving([{ root: wanted, terminalId: "t1", trash: true }])
    for (let days = 0; days < 3; days += 1) {
      // eslint-disable-next-line no-await-in-loop -- One look after another.
      await f.worktrees.tidy()
      f.clock.t += 24 * 60 * minute
    }
    expect([landed, empty, safe, wanted].map((path) => existsSync(path))).toEqual(
      Array(4).fill(true),
    )
  })
})

describe("once the owner closed", () => {
  it("removes one that is safe to close, keeping a branch main doesn't hold", async ({ fx: f }) => {
    const safe = await f.work("safe")
    const other = await f.work("other")
    f.safe.add(safe)
    await closed(f)
    expect(existsSync(safe)).toBe(false)
    expect(existsSync(other)).toBe(true)
    expect(branchesOf(f)).toEqual(["main", "other", "safe"])
  })

  it("keeps a safe one a file was written to since it was read", async ({ fx: f }) => {
    const path = await f.work("late")
    f.safe.add(path)
    writeFileSync(join(path, "loose.txt"), "x\n")
    await closed(f)
    expect(existsSync(path)).toBe(true)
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
    await closed(f)
    expect(existsSync(dirty)).toBe(true)
    expect(existsSync(pulled)).toBe(true)
  })

  it("removes one the person said goes too, keeping what it holds", async ({ fx: f }) => {
    const wanted = await f.work("wanted")
    const other = await f.work("other")
    writeFileSync(join(wanted, "loose.txt"), "x\n")
    f.pulls.add("wanted")
    f.worktrees.answerLeaving([{ root: wanted, terminalId: "t1", trash: true }])
    await closed(f)
    expect(existsSync(wanted)).toBe(false)
    expect(existsSync(other)).toBe(true)
    expect(branchesOf(f)).toEqual(["main", "other", "wanted"])
    const kept = git(f.repo, "for-each-ref", "--format=%(refname)", "refs/novadeck/kept/")
    expect(git(f.repo, "show", `${kept}:loose.txt`)).toBe("x")
  })

  it("forgets the person's word when the terminal doesn't close for a while", async ({ fx: f }) => {
    const path = await f.work("wanted")
    f.worktrees.answerLeaving([{ root: path, terminalId: "t1", trash: true }])
    f.clock.t += 11 * minute
    await closed(f)
    expect(existsSync(path)).toBe(true)
  })

  it("counts the person's word for that terminal's close alone", async ({ fx: f }) => {
    const path = await f.work("ticked")
    writeFileSync(join(path, "loose.txt"), "x\n")
    f.worktrees.answerLeaving([{ root: path, terminalId: "t1", trash: true }])
    // Someone else is in it, so it can't go yet; meanwhile the terminal comes back as another.
    f.presence.add(path)
    await closed(f)
    f.owners.set("t2", "open")
    await f.worktrees.ownerRestored("t1", "t2")
    f.presence.delete(path)
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(true)
    // It closes too, the box left unticked.
    await closed(f, "t2")
    expect(existsSync(join(path, "loose.txt"))).toBe(true)
  })

  it("keeps one the person left, though it could go by the time the terminal closes", async ({
    fx: f,
  }) => {
    const path = await f.work("left")
    f.worktrees.answerLeaving([{ root: path, terminalId: "t1", trash: false }])
    // Its pull request turns out merged, and main takes it in, with the question up or just after.
    f.safe.add(path)
    squashIntoMain(f, "left")
    await closed(f)
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(true)
  })

  it("never removes one that held work at the close, though it lands while someone is in it", async ({
    fx: f,
  }) => {
    const path = await f.work("occupied")
    f.presence.add(path)
    await closed(f)
    squashIntoMain(f, "occupied")
    f.safe.add(path)
    f.presence.delete(path)
    f.clock.t += 2 * minute
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(true)
  })

  it("takes the person's last answer where an earlier close didn't go through", async ({
    fx: f,
  }) => {
    const path = await f.work("again")
    writeFileSync(join(path, "loose.txt"), "x\n")
    f.worktrees.answerLeaving([{ root: path, terminalId: "t1", trash: true }])
    f.worktrees.answerLeaving([{ root: path, terminalId: "t1", trash: false }])
    await closed(f)
    expect(existsSync(join(path, "loose.txt"))).toBe(true)
  })

  it("counts no answer for a worktree another terminal has by then", async ({ fx: f }) => {
    const path = await f.work("given")
    writeFileSync(join(path, "loose.txt"), "x\n")
    f.owners.set("t2", "open")
    await f.worktrees.ownerRestored("t1", "t2")
    f.worktrees.answerLeaving([{ root: path, terminalId: "t1", trash: true }])
    await closed(f, "t2")
    expect(existsSync(join(path, "loose.txt"))).toBe(true)
  })

  it("removes one said to go even where it was found holding work a moment ago", async ({
    fx: f,
  }) => {
    const path = await f.work("later")
    await closed(f)
    expect(existsSync(path)).toBe(true)
    f.worktrees.answerLeaving([{ root: path, terminalId: "t1", trash: true }])
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(false)
  })

  it("takes a merge commit, a fast-forward and a rebase merge for landed too", async ({
    fx: f,
  }) => {
    const paths = [await f.work("forward"), await f.work("merged"), await f.work("rebased")]
    git(f.repo, "merge", "--quiet", "--ff-only", "forward")
    git(f.repo, "merge", "--quiet", "--no-ff", "-m", "merge", "merged")
    git(f.repo, "cherry-pick", "rebased")
    await closed(f)
    expect(paths.filter((path) => existsSync(path))).toEqual([])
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
    await closed(f)
    expect(existsSync(path)).toBe(false)
    expect(branchesOf(f)).toEqual(["main"])
  })

  it("keeps one whose later commit took a part of the landed work back", async ({ fx: f }) => {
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
    const all = [dropped, hunk, rebased]
    await closed(f)
    expect(all.map((path) => existsSync(path))).toEqual([true, true, true])
    expect(branchesOf(f)).toEqual(["dropped", "hunk", "main", "picked"])
  })

  it("removes nothing while it can't be told who is in the worktrees", async ({ fx: f }) => {
    const path = await f.work("unseen")
    squashIntoMain(f, "unseen")
    f.blind.on = true
    await closed(f)
    expect(existsSync(path)).toBe(true)
    f.blind.on = false
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(false)
  })

  it("keeps a landed worktree of a closed owner while someone else is in it", async ({ fx: f }) => {
    const path = await f.work("shared")
    squashIntoMain(f, "shared")
    f.presence.add(path)
    await closed(f)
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
    // The look finds nobody; by the removal's turn in the queue an agent works there.
    const closeAt = f.worktrees.closeAt.bind(f.worktrees)
    const spy = vi.spyOn(f.worktrees, "closeAt").mockImplementation((...args) => {
      f.presence.add(path)
      return closeAt(...args)
    })
    await closed(f)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(existsSync(path)).toBe(true)
    expect(f.store.worktree(path)?.terminalId).toBe("t1")
  })

  it("removes one that landed and then caught up with main", async ({ fx: f }) => {
    const path = await f.work("caught")
    squashIntoMain(f, "caught")
    await f.work("other")
    squashIntoMain(f, "other")
    git(path, "merge", "--quiet", "--no-edit", "main")
    await closed(f)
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
    await closed(f)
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
    await closed(f)
    expect(existsSync(member.path)).toBe(false)
    expect(existsSync(lead)).toBe(true)
    expect(branchesOf(f)).toEqual(["lead", "main", "member"])
    // Then the lead's does: its worktree goes, and its branch stays for the member's.
    squashIntoMain(f, "lead")
    await closed(f)
    expect(existsSync(lead)).toBe(false)
    expect(branchesOf(f)).toEqual(["lead", "main", "member"])
  })
})

describe("cleaning up when History lets a terminal go", () => {
  it("keeps one with work that never landed, with no owner, however long", async ({ fx: f }) => {
    const path = await f.work("unmerged")
    const loose = await f.work("loose", false)
    writeFileSync(join(loose, "loose.txt"), "keep me\n")
    await closed(f)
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

  it("keeps one that landed too", async ({ fx: f }) => {
    const path = await f.work("landed")
    squashIntoMain(f, "landed")
    f.owners.clear()
    await f.worktrees.ownersPruned(["t1"])
    await f.worktrees.tidy()
    expect(existsSync(path)).toBe(true)
    expect(f.store.worktree(path)?.terminalId).toBeNull()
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
    await closed(f)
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
    await closed(f, "t2")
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
    f.worktrees.ownerClosed("t1")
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

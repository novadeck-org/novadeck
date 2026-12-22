import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { git as realGit, Run } from "../checkouts/git.js"
import { describe, expect, it as base } from "../test.js"
import { WorkspaceStore } from "../workspaces/store.js"
import { fetchEnv, fetchEveryMs, fetchGraceMs, fetchTimeoutMs, MainFetcher } from "./fetching.js"
import { Worktrees } from "./worktrees.js"

const minute = 60_000

type Call = {
  cwd: string
  args: readonly string[]
  env: NodeJS.ProcessEnv | undefined
  ms?: number
}

// A fake git that records what it is asked, answers a failing fetch where `failing` says so.
const fake = (
  options: { failing?: (cwd: string) => boolean; sshCommand?: string; noOrigin?: boolean } = {},
) => {
  const calls: Call[] = []
  let running = 0
  let most = 0
  const run: typeof realGit = async (cwd, args, limit) => {
    calls.push({
      cwd,
      args,
      env: limit.env,
      ...(limit.ms !== undefined && { ms: limit.ms }),
      ...(limit.graceMs !== undefined && { graceMs: limit.graceMs }),
    })
    if (args[0] === "config" && args.includes("remote.origin.url"))
      return options.noOrigin
        ? { ok: false, kind: "exit", status: 1, said: "" }
        : { ok: true, out: "git@example.com:a/b.git\n", cut: false }
    if (args[0] === "config")
      return options.sshCommand
        ? { ok: true, out: `${options.sshCommand}\n`, cut: false }
        : { ok: false, kind: "exit", status: 1, said: "" }
    running += 1
    most = Math.max(most, running)
    await new Promise((resolve) => setImmediate(resolve))
    running -= 1
    return options.failing?.(cwd)
      ? ({ ok: false, kind: "exit", status: 128, said: "could not read from remote" } satisfies Run)
      : { ok: true, out: "", cut: false }
  }
  return {
    run,
    fetches: () => calls.filter(({ args }) => args.includes("fetch")),
    calls,
    most: () => most,
  }
}

describe("fetching origins", () => {
  it("fetches a repository at most every five minutes", async () => {
    const git = fake()
    let now = 1_000_000
    const fetcher = new MainFetcher({ now: () => now, run: git.run, environment: {} })
    const repos = ["/r/api/.git"]
    await fetcher.fetchDue(repos)
    expect(git.fetches()).toHaveLength(1)
    expect(fetcher.fetchedAt("/r/api/.git")).toBe(now)
    now += 4 * minute
    await fetcher.fetchDue(repos)
    expect(git.fetches()).toHaveLength(1)
    now += 1 * minute
    await fetcher.fetchDue(repos)
    expect(git.fetches()).toHaveLength(2)
    expect(fetcher.fetchedAt("/r/api/.git")).toBe(now)
    expect(fetchEveryMs).toBe(5 * minute)
  })

  it("fetches now, due or not, every repository at once, and shares a fetch already under way", async () => {
    const git = fake()
    let now = 1_000_000
    const fetcher = new MainFetcher({ now: () => now, run: git.run, environment: {} })
    await fetcher.fetchDue(["/r/api/.git"])
    now += minute
    // Not due, yet fetched: the two at once, a third asking for one of them while it runs.
    await Promise.all([
      fetcher.fetchNow(["/r/api/.git", "/r/web/.git"]),
      fetcher.fetchNow(["/r/api/.git"]),
    ])
    expect(git.fetches().map(({ cwd }) => cwd)).toEqual(["/r/api", "/r/api", "/r/web"])
    expect(fetcher.fetchedAt("/r/api/.git")).toBe(now)
    expect(fetcher.fetchedAt("/r/web/.git")).toBe(now)
  })

  it("resolves a fetch now that failed, keeping the last time and the repository's own schedule", async () => {
    let failing = false
    const git = fake({ failing: () => failing })
    let now = 1_000_000
    const fetcher = new MainFetcher({ now: () => now, run: git.run, environment: {} })
    await fetcher.fetchDue(["/r/api/.git"])
    const first = now
    now += minute
    failing = true
    await fetcher.fetchNow(["/r/api/.git"])
    expect(fetcher.fetchedAt("/r/api/.git")).toBe(first)
    expect(fetcher.failure("/r/api/.git")).toBe("could not read from remote")
    expect(fetcher.failingSince("/r/api/.git")).toBe(now)
    // The failure of a person's own ask puts nothing off: the next one due is as it was.
    failing = false
    now = first + 5 * minute
    await fetcher.fetchDue(["/r/api/.git"])
    expect(git.fetches()).toHaveLength(3)
  })

  it("keeps when fetches began failing across failures, and forgets it at the first success", async () => {
    let failing = true
    const git = fake({ failing: () => failing })
    let now = 1_000_000
    const fetcher = new MainFetcher({ now: () => now, run: git.run, environment: {} })
    expect(fetcher.failingSince("/r/api/.git")).toBeUndefined()
    await fetcher.fetchDue(["/r/api/.git"])
    const began = now
    now += 30 * minute
    await fetcher.fetchNow(["/r/api/.git"])
    expect(fetcher.failingSince("/r/api/.git")).toBe(began)
    failing = false
    await fetcher.fetchNow(["/r/api/.git"])
    expect(fetcher.failingSince("/r/api/.git")).toBeUndefined()
    expect(fetcher.failure("/r/api/.git")).toBeUndefined()
  })

  it("tells no failure for a repository with no origin, which has nothing to fetch", async () => {
    const git = fake({ failing: () => true, noOrigin: true })
    const fetcher = new MainFetcher({ run: git.run, environment: {} })
    await fetcher.fetchDue(["/r/local/.git"])
    expect(git.fetches()).toHaveLength(1)
    expect(fetcher.failure("/r/local/.git")).toBeUndefined()
    expect(fetcher.failingSince("/r/local/.git")).toBeUndefined()
  })

  it("retries a checkout that had no origin on the regular schedule once an origin is added", async () => {
    const git = fake({ failing: () => true, noOrigin: true })
    let now = 1_000_000
    let hasOrigin = false
    const run: typeof realGit = async (cwd, args, limit) => {
      if (hasOrigin && args.includes("fetch")) return { ok: true, out: "", cut: false }
      return git.run(cwd, args, limit)
    }
    const fetcher = new MainFetcher({ now: () => now, run, follow: () => false })
    const repo = "/r/local/.git"
    await fetcher.fetchDue([repo])
    expect(fetcher.fetchedAt(repo)).toBeUndefined()
    hasOrigin = true
    now += fetchEveryMs
    await fetcher.fetchDue([repo])
    expect(fetcher.fetchedAt(repo)).toBe(now)
  })

  it("runs in the repository's folder, changing nothing but origin's refs, with a long timeout and a grace", async () => {
    const git = fake()
    const fetcher = new MainFetcher({ run: git.run, environment: {} })
    await fetcher.fetchDue(["/r/api/.git"])
    expect(git.fetches()[0]).toMatchObject({
      cwd: "/r/api",
      args: [
        "-c",
        "maintenance.auto=false",
        "-c",
        "gc.auto=0",
        "-c",
        "fetch.writeCommitGraph=false",
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-write-fetch-head",
        "origin",
      ],
      ms: fetchTimeoutMs,
      graceMs: fetchGraceMs,
    })
    expect(git.fetches()[0]?.args).not.toContain("--prune")
    expect(fetchTimeoutMs).toBe(300_000)
    expect(fetchGraceMs).toBe(10_000)
  })

  it("fetches one repository at a time, each once", async () => {
    const git = fake()
    const fetcher = new MainFetcher({ run: git.run, environment: {} })
    await Promise.all([fetcher.fetchDue(["/a/.git", "/b/.git", "/c/.git"]), Promise.resolve()])
    expect(git.fetches().map(({ cwd }) => cwd)).toEqual(["/a", "/b", "/c"])
    expect(git.most()).toBe(1)
  })

  it("ignores a failure, keeps no time for it, and waits longer each time", async () => {
    const git = fake({ failing: (cwd) => cwd === "/off" })
    let now = 0
    const fetcher = new MainFetcher({ now: () => now, run: git.run, environment: {} })
    const repos = ["/off/.git", "/on/.git"]
    await fetcher.fetchDue(repos)
    expect(fetcher.fetchedAt("/off/.git")).toBeUndefined()
    expect(fetcher.fetchedAt("/on/.git")).toBe(0)
    // Backed off: 10 minutes after the first failure, 20 after the second.
    now = 9 * minute
    await fetcher.fetchDue(repos)
    expect(git.fetches().filter(({ cwd }) => cwd === "/off")).toHaveLength(1)
    now = 10 * minute
    await fetcher.fetchDue(repos)
    expect(git.fetches().filter(({ cwd }) => cwd === "/off")).toHaveLength(2)
    now = 29 * minute
    await fetcher.fetchDue(repos)
    expect(git.fetches().filter(({ cwd }) => cwd === "/off")).toHaveLength(2)
    now = 30 * minute
    await fetcher.fetchDue(repos)
    expect(git.fetches().filter(({ cwd }) => cwd === "/off")).toHaveLength(3)
  })

  it("retries a stale origin on the regular schedule so the failure clears soon after recovery", async () => {
    let failing = true
    const git = fake({ failing: () => failing })
    let now = 0
    const fetcher = new MainFetcher({ now: () => now, run: git.run, follow: () => false })
    const common = "/r/api/.git"
    await fetcher.fetchDue([common])
    now = 10 * minute
    await fetcher.fetchDue([common])
    now = 30 * minute
    await fetcher.fetchDue([common])
    now = 59 * minute
    await fetcher.fetchDue([common])
    expect(git.fetches()).toHaveLength(3)
    now = 60 * minute
    await fetcher.fetchDue([common])
    expect(git.fetches()).toHaveLength(4)
    expect(fetcher.failingSince(common)).toBe(0)
    failing = false
    now += fetchEveryMs
    await fetcher.fetchDue([common])
    expect(fetcher.fetchedAt(common)).toBe(now)
    expect(fetcher.failure(common)).toBeUndefined()
  })

  it("can never ask for a credential", async () => {
    const git = fake()
    const fetcher = new MainFetcher({ run: git.run, environment: {} })
    await fetcher.fetchDue(["/a/.git"])
    expect(git.fetches()[0]?.env).toEqual({
      GIT_TERMINAL_PROMPT: "0",
      GIT_ASKPASS: "",
      SSH_ASKPASS: "",
      GCM_INTERACTIVE: "never",
      GIT_SSH_COMMAND: "ssh -o BatchMode=yes",
    })
  })

  it("keeps the person's own ssh command, from the environment or git's config", async () => {
    for (const own of [
      { GIT_SSH_COMMAND: "ssh -i key" },
      { GIT_SSH: "/usr/bin/plink" },
      { GIT_SSH_VARIANT: "putty" },
    ])
      expect(fetchEnv(own, false)).not.toHaveProperty("GIT_SSH_COMMAND")
    const git = fake({ sshCommand: "ssh -i ~/.ssh/work" })
    await new MainFetcher({ run: git.run, environment: {} }).fetchDue(["/a/.git"])
    expect(git.fetches()[0]?.env).not.toHaveProperty("GIT_SSH_COMMAND")
    expect(git.fetches()[0]?.env).toMatchObject({ GIT_ASKPASS: "", SSH_ASKPASS: "" })
  })

  it("starts no fetch once aborted, and aborts the one under way", async () => {
    const git = fake()
    const fetcher = new MainFetcher({ run: git.run, environment: {} })
    fetcher.abort()
    await fetcher.fetchDue(["/a/.git", "/b/.git"])
    expect(git.fetches()).toHaveLength(0)
  })

  it("backs off a repository whose fetch keeps timing out", async () => {
    const calls: string[] = []
    const run: typeof realGit = (cwd, args) => {
      if (args.includes("fetch")) calls.push(cwd)
      return Promise.resolve(
        args.includes("fetch")
          ? ({ ok: false, kind: "timeout", status: 0, said: "" } satisfies Run)
          : { ok: false, kind: "exit", status: 1, said: "" },
      )
    }
    let now = 0
    const fetcher = new MainFetcher({ now: () => now, run, environment: {} })
    await fetcher.fetchDue(["/slow/.git"])
    now = 6 * minute
    await fetcher.fetchDue(["/slow/.git"])
    expect(calls).toHaveLength(1)
    now = 10 * minute
    await fetcher.fetchDue(["/slow/.git"])
    expect(calls).toHaveLength(2)
  })

  it("forgets a repository no longer tracked, once its period has passed", async () => {
    const git = fake()
    let now = 1_000_000
    const fetcher = new MainFetcher({ now: () => now, run: git.run, environment: {} })
    await fetcher.fetchDue(["/a/.git"])
    // Fetched a moment ago: kept, as a caller that asked for it may not be listed yet.
    await fetcher.fetchDue([])
    expect(fetcher.fetchedAt("/a/.git")).toBe(now)
    now += 5 * minute
    await fetcher.fetchDue([])
    expect(fetcher.fetchedAt("/a/.git")).toBeUndefined()
  })
})

const sh = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], {
    cwd,
    encoding: "utf8",
  }).trim()

type Fixture = { origin: string; clone: string; other: string; root: string }

const it = base.extend<{ fx: Fixture }>({
  fx: async ({ resources }, use) => {
    const folder = realpathSync.native(mkdtempSync(join(tmpdir(), "novadeck-fetch-")))
    resources.defer(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }))
    const origin = join(folder, "origin.git")
    mkdirSync(origin)
    sh(origin, "init", "--quiet", "--bare", "-b", "main")
    const clone = join(folder, "api")
    sh(folder, "clone", "--quiet", origin, clone)
    writeFileSync(join(clone, "a.txt"), "a\n")
    sh(clone, "add", "-A")
    sh(clone, "commit", "--quiet", "-m", "first")
    sh(clone, "push", "--quiet", "-u", "origin", "main")
    sh(clone, "remote", "set-head", "origin", "main")
    // Another person's clone, which merges on the remote.
    const other = join(folder, "other")
    sh(folder, "clone", "--quiet", origin, other)
    await use({ origin, clone, other, root: join(folder, "worktrees") })
  },
})

describe("fetching for real", () => {
  it("brings the remote's main in, and makes a branch merged there read as merged", async ({
    fx: f,
    resources,
  }) => {
    const store = new WorkspaceStore(":memory:")
    resources.defer(() => store.close())
    const project = randomUUID()
    await store.createProject({ id: project, name: "P", cwd: f.clone })
    const owners = new Set(["t1"])
    const worktrees = new Worktrees(store, {
      exists: (id) => owners.has(id),
      owner: (id) => (owners.has(id) ? "open" : "history"),
      root: f.root,
      projectFolder: () => f.clone,
      // Always due: opening the worktree fetched main for its base already.
      cleanup: { fetcher: new MainFetcher({ every: 0 }) },
    })
    resources.defer(() => worktrees.stop())
    const opened = await worktrees.open({
      title: "Some work",
      projectId: project,
      terminalId: "t1",
      cwd: f.clone,
      branch: "feature",
    })
    if (!opened.ok) throw new Error(opened.reason)
    // The repository as the service keys it (on Windows, git prints the path another way).
    const common = store.worktree(opened.path)?.commonDir
    if (common === undefined) throw new Error("row")
    writeFileSync(join(opened.path, "f.txt"), "f\n")
    sh(opened.path, "add", "-A")
    sh(opened.path, "commit", "--quiet", "-m", "feature work")
    sh(opened.path, "push", "--quiet", "origin", "feature")
    // On the remote, the pull request is squash-merged.
    sh(f.other, "fetch", "--quiet", "origin")
    sh(f.other, "merge", "--quiet", "--squash", "origin/feature")
    sh(f.other, "commit", "--quiet", "-m", "squash feature")
    sh(f.other, "push", "--quiet", "origin", "main")
    owners.delete("t1")
    // Not merged as far as this clone knows.
    worktrees.ownerClosed("t1")
    await worktrees.tidy()
    expect(existsSync(opened.path)).toBe(true)
    await worktrees.tidy(true)
    expect(existsSync(opened.path)).toBe(true)
    // It goes as a terminal closes, now that main holds it.
    worktrees.ownerClosed("t1")
    await worktrees.tidy()
    expect(existsSync(opened.path)).toBe(false)
    expect(sh(f.clone, "branch", "--list", "feature")).toBe("")
    expect(worktrees.fetchedAt(common)).toBeTypeOf("number")
    // Nothing in the repository changed but origin's refs.
    expect(existsSync(join(f.clone, ".git", "FETCH_HEAD"))).toBe(false)
  })
})

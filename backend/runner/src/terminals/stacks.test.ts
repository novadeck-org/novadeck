import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterAll, describe, expect, it, vi } from "vitest"

import { timing } from "../checkouts/git.js"
import { gitAncestry, stacksOf, type Ancestry, type StackTerminal } from "./stacks.js"

const pull = (number: number, base: string) => ({
  number,
  url: "https://example.com",
  title: "T",
  state: "open" as "open" | "merged" | "closed",
  base,
})

const terminal = (
  handle: string,
  branch: string,
  base: string,
  pullRequest?: ReturnType<typeof pull>,
): StackTerminal => ({
  terminalId: `t-${handle}`,
  handle,
  worktrees: [{ path: `/w/${handle}`, branch, commonDir: "/repo/.git", base, pullRequest }],
})

/** Ancestry from a table: the commits each ref holds, and the default branch's refs. */
const ancestry = (holds: Record<string, readonly string[]>, seen: string[][] = []): Ancestry => ({
  holding: async ({ commonDir }, commit) => {
    seen.push([commonDir ?? "", commit])
    const refs = Object.keys(holds).filter((ref) => holds[ref]!.includes(commit))
    return {
      inDefault: refs.some((ref) => ref.startsWith("refs/")),
      branches: new Set(refs.filter((ref) => !ref.startsWith("refs/"))),
    }
  },
})

describe("work based on another terminal's", () => {
  // Commits by name: `c1` is in the default branch; `c2` lies in fox's branch, which started
  // from c1, and not in the default branch.
  const inside = ancestry({
    "refs/heads/main": ["c1"],
    "feat/a": ["c1", "c2"],
    "feat/b": ["c1", "c2"],
  })

  it("reads a pull request that targets another terminal's branch", async () => {
    const found = await stacksOf(
      [terminal("fox", "feat/a", "c1"), terminal("owl", "feat/b", "c1", pull(12, "feat/a"))],
      ancestry({}),
    )
    expect(found.get("t-owl")).toEqual([
      { onTerminalId: "t-fox", onHandle: "fox", branch: "feat/a", via: "pull-request", pull: 12 },
    ])
    expect(found.get("t-fox")).toBeUndefined()
  })

  it("reads no stack from a merged or closed pull request's target", async () => {
    for (const state of ["merged", "closed"] as const) {
      // eslint-disable-next-line no-await-in-loop -- Two cases, one after the other.
      const found = await stacksOf(
        [
          terminal("fox", "feat/a", "c1"),
          terminal("owl", "feat/b", "c1", { ...pull(12, "feat/a"), state }),
        ],
        ancestry({}),
      )
      expect(found.get("t-owl")).toBeUndefined()
    }
  })

  it("reads a worktree started from commits inside another's branch", async () => {
    const found = await stacksOf(
      [terminal("fox", "feat/a", "c1"), terminal("owl", "feat/b", "c2")],
      inside,
    )
    expect(found.get("t-owl")).toEqual([
      { onTerminalId: "t-fox", onHandle: "fox", branch: "feat/a", via: "commits" },
    ])
  })

  it("reads nothing of worktrees started from the same commit, or from the default branch", async () => {
    expect(
      await stacksOf(
        [terminal("fox", "feat/a", "c1"), terminal("owl", "feat/b", "c1")],
        ancestry({ "feat/a": ["c1"], "refs/heads/main": ["c1"] }),
      ),
    ).toEqual(new Map())
    // c3 is in fox's branch but also in the default branch (its remote-tracking ref).
    expect(
      await stacksOf(
        [terminal("fox", "feat/a", "c1"), terminal("owl", "feat/b", "c3")],
        ancestry({ "feat/a": ["c1", "c3"], "refs/remotes/origin/main": ["c3"] }),
      ),
    ).toEqual(new Map())
  })

  it("reads nothing across repositories", async () => {
    const other = terminal("owl", "feat/b", "c2", pull(12, "feat/a"))
    const found = await stacksOf(
      [
        terminal("fox", "feat/a", "c1"),
        { ...other, worktrees: [{ ...other.worktrees[0]!, commonDir: "/other/.git" }] },
      ],
      inside,
    )
    expect(found.size).toBe(0)
  })

  it("reads nothing of a worktree opened from newer main than a branch that merged main in", async () => {
    // fox's branch merged main (c5) into it; owl opened from that newer main.
    const found = await stacksOf(
      [terminal("fox", "feat/a", "c1"), terminal("owl", "feat/b", "c5")],
      ancestry({ "refs/heads/main": ["c1", "c5"], "feat/a": ["c1", "c5"] }),
    )
    expect(found.size).toBe(0)
  })

  it("asks where a worktree's base lies once, however many worktrees the others have", async () => {
    const seen: string[][] = []
    const many = terminal("fox", "feat/a", "c1")
    await stacksOf(
      [
        {
          ...many,
          worktrees: Array.from({ length: 40 }, (_, at) => ({
            ...many.worktrees[0]!,
            path: `/w/fox-${at}`,
            branch: `feat/a${at}`,
          })),
        },
        terminal("owl", "feat/b", "c2"),
      ],
      ancestry({ "feat/a1": ["c1", "c2"] }, seen),
    )
    expect(seen.filter(([, commit]) => commit === "c2")).toEqual([["/repo/.git", "c2"]])
  })

  it("reads nothing where git can't say where a base lies", async () => {
    const found = await stacksOf(
      [terminal("fox", "feat/a", "c1"), terminal("owl", "feat/b", "c2")],
      { holding: async () => undefined },
    )
    expect(found.size).toBe(0)
  })
})

describe("git's ancestry of the default branch", () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "novadeck-stacks-")))
  afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }))
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim()

  it("finds a base the default branch holds, which a branch that merged it in holds too", async () => {
    git("init", "--quiet", "-b", "main")
    writeFileSync(join(root, "a"), "1\n")
    git("add", ".")
    git("commit", "-m", "c1")
    git("switch", "-c", "feat/a")
    writeFileSync(join(root, "b"), "1\n")
    git("add", ".")
    git("commit", "-m", "work")
    git("switch", "main")
    writeFileSync(join(root, "c"), "1\n")
    git("add", ".")
    git("commit", "-m", "newer main")
    const newer = git("rev-parse", "HEAD")
    git("switch", "feat/a")
    git("merge", "--no-edit", "main")
    const work = git("rev-parse", "feat/a")
    const reading = gitAncestry()
    // Newer main is in the branch that merged it, and in main: not work waiting on that branch.
    const worktree = { path: root, commonDir: join(root, ".git") }
    expect(await reading.holding(worktree, newer)).toEqual({
      inDefault: true,
      branches: new Set(["feat/a", "main"]),
    })
    // The branch's own commit is in the branch only.
    expect(await reading.holding(worktree, work)).toEqual({
      inDefault: false,
      branches: new Set(["feat/a"]),
    })
    expect(await reading.holding(worktree, "0".repeat(40))).toBeUndefined()
    // A worktree whose folder is gone is read through its repository.
    const gone = { path: join(root, "gone"), commonDir: join(root, ".git") }
    expect((await gitAncestry().holding(gone, work))?.branches).toEqual(new Set(["feat/a"]))
  })

  it("reads a repository whose bare folder git may not run in", async () => {
    git("worktree", "add", "--quiet", "-b", "feat/linked", join(root, "linked"))
    // Of the person's own configuration: git takes this setting from nowhere in the repository.
    const home = join(root, "home")
    mkdirSync(home)
    writeFileSync(join(home, ".gitconfig"), "[safe]\n\tbareRepository = explicit\n")
    vi.stubEnv("HOME", home)
    vi.stubEnv("XDG_CONFIG_HOME", home)
    try {
      const commonDir = join(root, ".git")
      const reading = gitAncestry()
      for (const path of [join(root, "linked"), join(root, "gone")])
        // eslint-disable-next-line no-await-in-loop -- Two cases, one after the other.
        expect(await reading.holding({ path, commonDir }, "main")).toMatchObject({
          inDefault: true,
        })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it("runs git once for a commit asked about together, and a few times at once at most", async () => {
    const commits = git("rev-list", "--all").split("\n")
    const asked = [...commits, ...Array.from({ length: 12 }, (_, at) => `${at}`.padStart(40, "0"))]
    const before = timing.saw
    const runs: string[] = []
    timing.saw = (args) => runs.push(args.join(" "))
    const started = () => runs.filter((args) => args.includes("--contains=")).length
    let atFirst: number | undefined
    try {
      const reading = gitAncestry()
      await Promise.all(
        [...asked, ...asked].map(async (commit) => {
          await reading.holding({ path: root, commonDir: join(root, ".git") }, commit)
          atFirst ??= started()
        }),
      )
    } finally {
      timing.saw = before
    }
    expect(started()).toBe(asked.length)
    expect(runs.filter((args) => args.includes("symbolic-ref"))).toHaveLength(1)
    // By the first answer: the four at once, and at most the four that take their places.
    expect(atFirst).toBeLessThanOrEqual(8)
  })
})

import { execFileSync } from "node:child_process"
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { branchAt } from "../checkouts/repository.js"
import { describe, expect, it as base } from "../test.js"
import { tookIn } from "./repo.js"

/** Forty lines, with some of them changed. */
const lines = (changed: Record<number, string> = {}): string =>
  Array.from({ length: 40 }, (_, at) => changed[at] ?? `line ${at}`).join("\n") + "\n"

type Repo = {
  readonly git: (...args: string[]) => string
  /** Commits `text` as the file on the branch checked out. */
  readonly put: (file: string, text: string) => void
  readonly drop: (file: string) => void
  /** Runs on main, then goes back to the branch. */
  readonly onMain: (run: () => void) => void
  /** Lands the branch on main as one commit, or as each of its own. */
  readonly squash: () => void
  readonly rebase: () => void
  /** Merges main into the branch, with more done by hand in the merge commit. */
  readonly mergeMain: (byHand: () => void) => void
  /** Writes a file, committing nothing. */
  readonly write: (file: string, text: string) => void
  /** Whether main took all of the branch in. */
  readonly taken: () => Promise<boolean>
}

// A repository with `a.txt` on main, on a branch of it, `work`.
const it = base.extend<{ repo: Repo }>({
  repo: async ({ resources }, use) => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "novadeck-took-in-")))
    resources.defer(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }))
    // A minute between any two commits, as a landing is told by when it was made.
    let seconds = 1_790_000_000
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], {
        cwd: root,
        env: { ...process.env, GIT_COMMITTER_DATE: `${(seconds += 60)} +0000` },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim()
    const put = (file: string, text: string) => {
      writeFileSync(join(root, file), text)
      git("add", "-A")
      git("commit", "--quiet", "-m", `write ${file}`)
    }
    const onMain = (run: () => void) => {
      git("switch", "--quiet", "main")
      run()
      git("switch", "--quiet", "work")
    }
    git("init", "--quiet", "-b", "main")
    git("config", "core.autocrlf", "false")
    put("a.txt", lines())
    git("switch", "--quiet", "-c", "work")
    await use({
      git,
      put,
      onMain,
      drop: (file) => {
        git("rm", "--quiet", file)
        git("commit", "--quiet", "-m", `drop ${file}`)
      },
      squash: () =>
        onMain(() => {
          git("merge", "--quiet", "--squash", "work")
          git("commit", "--quiet", "-m", "squash")
        }),
      rebase: () => onMain(() => void git("cherry-pick", "main..work")),
      mergeMain: (byHand) => {
        git("merge", "--quiet", "--no-commit", "--no-ff", "main")
        byHand()
        git("add", "-A")
        git("commit", "--quiet", "-m", "merge main")
      },
      write: (file, text) => writeFileSync(join(root, file), text),
      taken: async () =>
        tookIn(root, "refs/heads/work", (await branchAt(root, "refs/heads/main"))!),
    })
  },
})

describe("a branch main took in", () => {
  it("is one squashed, also where main changed the same lines again", async ({ repo }) => {
    repo.put("a.txt", lines({ 3: "x" }))
    repo.put("a.txt", lines({ 3: "x", 9: "y" }))
    expect(await repo.taken()).toBe(false)
    repo.squash()
    expect(await repo.taken()).toBe(true)
    repo.onMain(() => repo.put("a.txt", lines({ 3: "later", 9: "y" })))
    const objects = repo.git("count-objects")
    expect(await repo.taken()).toBe(true)
    // What it merges to tell is never left in the repository.
    expect(repo.git("count-objects")).toBe(objects)
  })

  it("is one that undid work of its own before it landed", async ({ repo }) => {
    repo.put("n.txt", "n\n")
    repo.put("b.txt", "b\n")
    repo.drop("b.txt")
    repo.squash()
    repo.onMain(() => repo.put("a.txt", lines({ 1: "main's" })))
    expect(await repo.taken()).toBe(true)
  })

  it("is one that landed twice, and then merged main in", async ({ repo }) => {
    repo.put("n.txt", "n\n")
    repo.squash()
    repo.put("p.txt", "p\n")
    repo.put("p.txt", "p\np\n")
    repo.squash()
    expect(await repo.taken()).toBe(true)
    repo.onMain(() => repo.put("a.txt", lines({ 1: "main's" })))
    repo.git("merge", "--quiet", "--no-edit", "main")
    expect(await repo.taken()).toBe(true)
  })

  it("is one whose file main had renamed before it landed", async ({ repo }) => {
    repo.put("a.txt", lines({ 3: "x" }))
    repo.put("a.txt", lines({ 3: "x", 9: "y" }))
    repo.onMain(() => {
      repo.git("mv", "a.txt", "renamed.txt")
      repo.git("commit", "--quiet", "-m", "rename")
    })
    repo.squash()
    expect(await repo.taken()).toBe(true)
  })
})

describe("a branch main didn't take all of", () => {
  it("is one that took a file back after it landed, however that was", async ({ repo }) => {
    repo.put("n.txt", "n\n")
    repo.put("b.txt", "b\n")
    repo.rebase()
    expect(await repo.taken()).toBe(true)
    repo.drop("b.txt")
    expect(await repo.taken()).toBe(false)
    // Main changed it again since, which the removal conflicts with.
    repo.onMain(() => repo.put("b.txt", "b\nmore\n"))
    expect(await repo.taken()).toBe(false)
  })

  it("is one that landed twice, then took back a part of what landed first", async ({ repo }) => {
    repo.put("a.txt", lines({ 2: "x" }))
    repo.put("a.txt", lines({ 2: "x", 30: "y" }))
    repo.squash()
    repo.put("p.txt", "p\n")
    repo.squash()
    expect(await repo.taken()).toBe(true)
    repo.put("a.txt", lines({ 2: "x" }))
    expect(await repo.taken()).toBe(false)
  })

  it("is one that took back what it did by hand in a merge of main", async ({ repo }) => {
    repo.put("n.txt", "n\n")
    repo.onMain(() => repo.put("o.txt", "o\n"))
    repo.mergeMain(() => repo.write("b.txt", "b\n"))
    repo.squash()
    expect(await repo.taken()).toBe(true)
    repo.drop("b.txt")
    expect(await repo.taken()).toBe(false)
  })

  it("is one that dropped main's own file in a merge of main", async ({ repo }) => {
    repo.put("n.txt", "n\n")
    repo.onMain(() => repo.put("o.txt", "o\n"))
    repo.squash()
    repo.mergeMain(() => void repo.git("rm", "--quiet", "-f", "o.txt"))
    expect(await repo.taken()).toBe(false)
  })

  it("is one that took back a change of spaces alone", async ({ repo }) => {
    repo.put("a.txt", lines({ 5: "    line 5" }))
    repo.put("n.txt", "n\n")
    repo.onMain(() => repo.put("o.txt", "o\n"))
    repo.rebase()
    expect(await repo.taken()).toBe(true)
    repo.put("a.txt", lines())
    expect(await repo.taken()).toBe(false)
  })

  it("is one that took back its second landing, where the first has all that is left", async ({
    repo,
  }) => {
    repo.put("n.txt", "n\n")
    repo.squash()
    repo.onMain(() => repo.put("a.txt", lines({ 6: "main's" })))
    repo.put("a.txt", lines({ 3: "x" }))
    repo.squash()
    repo.onMain(() => repo.put("a.txt", lines({ 3: "later", 6: "main's" })))
    expect(await repo.taken()).toBe(true)
    repo.put("a.txt", lines())
    expect(await repo.taken()).toBe(false)
  })

  it("is one whose older state landed after it took a part back", async ({ repo }) => {
    repo.put("n.txt", "n\n")
    repo.squash()
    repo.put("a.txt", lines({ 3: "x" }))
    const pushed = repo.git("rev-parse", "HEAD")
    repo.put("a.txt", lines())
    repo.onMain(() => repo.put("a.txt", lines({ 20: "main's" })))
    // So far main has all of it, and is asked again once it has more.
    expect(await repo.taken()).toBe(true)
    repo.onMain(() => {
      repo.git("merge", "--quiet", "--squash", pushed)
      repo.git("commit", "--quiet", "-m", "squash")
    })
    expect(await repo.taken()).toBe(false)
    repo.onMain(() => repo.put("a.txt", lines({ 3: "later", 20: "main's" })))
    expect(await repo.taken()).toBe(false)
  })

  it("is one whose change a merge driver of the repository's throws away", async ({ repo }) => {
    repo.git("config", "merge.ours.driver", "true")
    repo.onMain(() => {
      repo.put(".gitattributes", "a.txt merge=ours\nlog.txt merge=union\n")
      repo.put("log.txt", "log\nold\n")
    })
    repo.git("merge", "--quiet", "--ff-only", "main")
    repo.put("log.txt", "log\nmine\nold\n")
    repo.squash()
    expect(await repo.taken()).toBe(true)
    repo.onMain(() => repo.put("log.txt", "log\ntheirs\nmine\nold\n"))
    repo.put("log.txt", "log\nold\n")
    expect(await repo.taken()).toBe(false)
    repo.git("reset", "--quiet", "--hard", "HEAD~1")
    repo.put("a.txt", lines({ 3: "new" }))
    repo.onMain(() => repo.put("a.txt", lines({ 20: "main's" })))
    expect(await repo.taken()).toBe(false)
  })

  it("is one whose work main reverted", async ({ repo }) => {
    repo.put("n.txt", "n\n")
    repo.squash()
    repo.onMain(() => void repo.git("revert", "--no-edit", "HEAD"))
    expect(await repo.taken()).toBe(false)
  })
})

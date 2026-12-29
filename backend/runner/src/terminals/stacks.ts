import { existsSync } from "node:fs"

import { atMost } from "../at-most.js"
import { git } from "../checkouts/git.js"
import type { CiPullRequest, Stack } from "../messaging/coordination.js"
import { homeOf } from "../worktrees/repo.js"

/** A terminal's worktrees, as the facts on whose work is based on whose read them. */
export type StackTerminal = {
  readonly terminalId: string
  readonly handle: string
  readonly worktrees: readonly {
    readonly path: string
    readonly branch: string
    readonly commonDir?: string | undefined
    /** The commit it started from. */
    readonly base?: string | undefined
    readonly pullRequest?: CiPullRequest | undefined
  }[]
}

/** Where a commit lies: in the default branch, and in which local branches, by short name. */
export type Holding = {
  readonly inDefault: boolean
  readonly branches: ReadonlySet<string>
}

/** What the stacks are read with: git's answers about which branches hold a commit. */
export type Ancestry = {
  /** Where `commit` lies in the worktree's repository; undefined where git couldn't say. */
  readonly holding: (
    worktree: { readonly path: string; readonly commonDir?: string | undefined },
    commit: string,
  ) => Promise<Holding | undefined>
}

/** How long an answer is trusted once read, in milliseconds. */
const trustedMs = 10_000

/** How many answers are kept: more than the starting commits one listing asks about. */
const keptAnswers = 1024

/** How many runs of git are under way at once. */
const atOnce = 4

/** What one listing of a repository's branches may print: tens of thousands of names. */
const listing = { cap: 4 * 1024 * 1024 }

const headsPrefix = "refs/heads/"

/** The repository's default branch as refs, local and remote-tracking: where finished work lies. */
const defaultsOf = async (cwd: string): Promise<readonly string[]> => {
  const head = await git(cwd, ["symbolic-ref", "-q", "refs/remotes/origin/HEAD"], { cap: 1024 })
  const remote = head.ok ? head.out.trim() : ""
  const name = remote.replace(/^refs\/remotes\/[^/]+\//, "")
  return remote.startsWith("refs/remotes/") && name !== ""
    ? [remote, `${headsPrefix}${name}`]
    : [
        "refs/heads/main",
        "refs/heads/master",
        "refs/remotes/origin/main",
        "refs/remotes/origin/master",
      ]
}

/**
 * Reads ancestry with git, one run for a commit whatever the number of branches, a few at a time.
 * Each answer is remembered briefly, and one still being read is shared, so listings asked for
 * together, or while git is slow, ask once.
 */
export const gitAncestry = (now: () => number = Date.now): Ancestry => {
  const known = new Map<string, { at: number | undefined; readonly answer: Promise<unknown> }>()
  const remembered = <T>(key: string, read: () => Promise<T>): Promise<T> => {
    const seen = known.get(key)
    if (seen && (seen.at === undefined || now() - seen.at < trustedMs))
      return seen.answer as Promise<T>
    const answer = read()
    known.delete(key)
    const entry: { at: number | undefined; readonly answer: Promise<unknown> } = {
      at: undefined,
      answer,
    }
    known.set(key, entry)
    const settled = (): void => void (entry.at = now())
    answer.then(settled, settled)
    // A repository with many worktrees asked of often should not grow this without end.
    if (known.size > keptAnswers) known.delete(known.keys().next().value!)
    return answer
  }
  const inTurn = atMost(atOnce)
  return {
    holding: ({ path, commonDir }, commit) => {
      const repository = commonDir ?? path
      return remembered(`holding\0${repository}\0${commit}`, async () => {
        // In the worktree while it is there: git may refuse to run in the common dir itself
        // (`safe.bareRepository`, or a `safe.directory` that names the checkout).
        const cwd = commonDir === undefined || existsSync(path) ? path : homeOf(commonDir)
        const defaults = await remembered(`defaults\0${repository}`, () =>
          inTurn(() => defaultsOf(cwd)),
        )
        const remotes = defaults.filter((ref) => !ref.startsWith(headsPrefix))
        const run = await inTurn(() =>
          git(
            cwd,
            [
              "for-each-ref",
              "--format=%(refname)",
              `--contains=${commit}`,
              "--",
              headsPrefix,
              ...remotes,
            ],
            listing,
          ),
        )
        if (!run.ok) return undefined
        const refs = run.out.split("\n").filter((ref) => ref !== "")
        return {
          inDefault: refs.some((ref) => defaults.includes(ref)),
          branches: new Set(
            refs
              .filter((ref) => ref.startsWith(headsPrefix))
              .map((ref) => ref.slice(headsPrefix.length)),
          ),
        }
      })
    },
  }
}

/**
 * Whose work is based on another terminal's, by terminal: a worktree whose pull request targets
 * another terminal's branch, or one started from a commit that lies inside another terminal's
 * branch and not in the repository's default branch, so from work not yet there (a branch that
 * merged the default branch's newer commits in doesn't make the worktrees opened from them its
 * dependents). Both are facts Novadeck reads; neither says anyone must wait.
 */
export const stacksOf = async (
  terminals: readonly StackTerminal[],
  ancestry: Ancestry,
): Promise<ReadonlyMap<string, readonly Stack[]>> => {
  const found = new Map<string, Stack[]>()
  const note = (terminalId: string, stack: Stack): void => {
    const list = found.get(terminalId) ?? []
    if (
      !list.some((each) => each.onTerminalId === stack.onTerminalId && each.branch === stack.branch)
    )
      found.set(terminalId, [...list, stack])
  }
  const checks: Promise<void>[] = []
  for (const mine of terminals)
    for (const own of mine.worktrees) {
      // Where its base lies, read once for it, and only when another worktree asks.
      let base: Promise<Holding | undefined> | undefined
      const baseHeld = (): Promise<Holding | undefined> =>
        (base ??= ancestry.holding(own, own.base!))
      for (const other of terminals) {
        if (other.terminalId === mine.terminalId) continue
        for (const there of other.worktrees) {
          if (there.commonDir !== undefined && own.commonDir !== there.commonDir) continue
          if (there.branch === own.branch) continue
          // Only an open pull request still says where its work goes.
          const open = own.pullRequest?.state === "open" || own.pullRequest?.state === "draft"
          const target = open ? own.pullRequest?.base : undefined
          if (target !== undefined && target === there.branch) {
            note(mine.terminalId, {
              onTerminalId: other.terminalId,
              onHandle: other.handle,
              branch: there.branch,
              via: "pull-request",
              pull: own.pullRequest!.number,
            })
            continue
          }
          if (own.base === undefined || own.base === there.base) continue
          checks.push(
            (async () => {
              const held = await baseHeld()
              if (held && !held.inDefault && held.branches.has(there.branch))
                note(mine.terminalId, {
                  onTerminalId: other.terminalId,
                  onHandle: other.handle,
                  branch: there.branch,
                  via: "commits",
                })
            })(),
          )
        }
      }
    }
  await Promise.all(checks)
  return found
}

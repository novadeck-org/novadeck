import { git } from "../checkouts/git.js"
import type { CiPullRequest, Stack } from "../messaging/coordination.js"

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
  /** Where `commit` lies in the repository at `cwd`; undefined where git couldn't say. */
  readonly holding: (cwd: string, commit: string) => Promise<Holding | undefined>
}

/** How long an answer is trusted once read, in milliseconds. */
const trustedMs = 10_000

/** How many answers are kept: more than the starting commits one listing asks about. */
const keptAnswers = 1024

/**
 * How many commits git is asked about at once. Starting a program holds up the runner's thread,
 * which also carries what the person types: started all at once, a project's worth would hold it
 * for seconds.
 */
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
 * Each answer is remembered briefly, from when it is asked, so listings asked for together share it.
 */
export const gitAncestry = (now: () => number = Date.now): Ancestry => {
  const known = new Map<string, { readonly at: number; readonly answer: Promise<unknown> }>()
  const remembered = <T>(key: string, read: () => Promise<T>): Promise<T> => {
    const seen = known.get(key)
    if (seen && now() - seen.at < trustedMs) return seen.answer as Promise<T>
    const answer = read()
    known.delete(key)
    known.set(key, { at: now(), answer })
    // A repository with many worktrees asked of often should not grow this without end.
    if (known.size > keptAnswers) known.delete(known.keys().next().value!)
    return answer
  }
  let running = 0
  const waiting: (() => void)[] = []
  const inTurn = async <T>(work: () => Promise<T>): Promise<T> => {
    // One that ends hands its place to the next in line, so the count never passes the limit.
    if (running < atOnce) running += 1
    else await new Promise<void>((resolve) => waiting.push(resolve))
    try {
      return await work()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else running -= 1
    }
  }
  return {
    holding: (cwd, commit) =>
      remembered(`holding\0${cwd}\0${commit}`, async () => {
        const defaults = await remembered(`defaults\0${cwd}`, () => inTurn(() => defaultsOf(cwd)))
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
      }),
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
        (base ??= ancestry.holding(own.commonDir ?? own.path, own.base!))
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

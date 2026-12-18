import { git } from "../checkouts/git.js"
import type { Target } from "../checkouts/home.js"
import { mergeBase, type Main } from "../checkouts/repository.js"
import { landedByReflog } from "../works/landed.js"
import { mergedWork } from "../works/merged.js"
import { tookIn } from "./repo.js"

const small = { cap: 64 * 1024 }

/** Whether two commits' files differ; undefined where git couldn't say. */
const differ = async (path: string, a: string, b: string): Promise<boolean | undefined> => {
  const run = await git(path, ["diff", "--quiet", "--no-ext-diff", a, b, "--"], small)
  if (run.ok) return false
  return run.kind === "exit" && run.status === 1 ? true : undefined
}

/** How many commits a `rev-list` selects; undefined where git couldn't say. */
const count = async (path: string, ...revisions: string[]): Promise<number | undefined> => {
  const run = await git(path, ["rev-list", "--count", ...revisions], small)
  const found = run.ok ? Number(run.out.trim()) : Number.NaN
  return Number.isInteger(found) ? found : undefined
}

/** Whether `head` changes a file of its own: against where it left `holder`, and since `start`. */
const changesOf = async (
  path: string,
  holder: Main,
  head: string,
  start: string,
): Promise<boolean | undefined> => {
  const left = await mergeBase(path, holder.commit, head)
  if (left === undefined) return undefined
  const changed = await differ(path, left, head)
  if (changed !== true) return changed
  // After a rebase the start is no longer behind it, and says nothing of what is its own.
  const beyond = await count(path, start, `^${head}`)
  return beyond === 0 ? differ(path, start, head) : beyond === undefined ? undefined : true
}

/**
 * Whether work done in a worktree since `start` landed: proof enough to remove it with nobody
 * asking, so stricter than the panel's `merged`. One of the branches it is measured against has it
 * - by git's own record: a merge of the branch in the holder's reflog (`landedByReflog`), or a merge
 *   commit that brought `head` in; or
 * - by content, as a squash or rebase merge leaves it, where the worktree has commits of its own
 *   that still change a file, and it took all of them in, the last one too (`tookIn`). A commit and
 *   its revert, or an empty commit, change none: any branch "has" them.
 * False for a worktree nothing was done in, also one that only caught up with its home; undefined
 * where git couldn't say. A branch never lands in itself.
 */
export const landedWork = async (
  path: string,
  at: {
    readonly target: Target
    readonly commonDir: string
    readonly branch: string | null
    readonly head: string
    readonly start: string
  },
): Promise<boolean | undefined> => {
  const { target, commonDir, branch, head, start } = at
  if (start === head) return false
  const holders = target.holders.filter(
    ({ name }) => branch === null || (name !== branch && name !== `origin/${branch}`),
  )
  if (holders.length === 0) return false
  const names = holders.map(({ name }) => name)
  if (await landedByReflog(path, commonDir, names, branch, head, start)) return true
  // Commits no holder reaches: what it took in from its home is not its own.
  const own = await count(
    path,
    "--no-merges",
    head,
    `^${start}`,
    ...holders.map(({ commit }) => `^${commit}`),
  )
  let unknown = own === undefined
  for (const holder of holders) {
    // eslint-disable-next-line no-await-in-loop -- Few holders, the first that has it.
    const merged = await mergedWork(path, holder, head, start)
    if (merged === undefined) unknown = true
    if (merged !== true) continue
    // eslint-disable-next-line no-await-in-loop -- As above.
    const ahead = await count(path, head, `^${holder.commit}`)
    if (ahead === 0) return true
    if (ahead === undefined) unknown = true
    if (ahead === undefined || own === undefined || own === 0) continue
    // eslint-disable-next-line no-await-in-loop -- As above.
    const changes = await changesOf(path, holder, head, start)
    if (changes === undefined) unknown = true
    // eslint-disable-next-line no-await-in-loop -- As above.
    if (changes === true && (await tookIn(path, head, holder))) return true
  }
  return unknown ? undefined : false
}

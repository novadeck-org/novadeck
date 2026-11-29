import { dirname, join } from "node:path"

import { parseRemote, repositoryOf, type Repository } from "@novadeck/forges"
import type { CheckoutUpdate, ProjectSync, RepoSync } from "@novadeck/protocol"

import { git } from "../checkouts/git.js"
import { mainBranch } from "../checkouts/repository.js"
import { logs } from "../log.js"
import { ellipsized } from "../text.js"
import { heldBy, operationIn, type Forwarded } from "./fast-forward.js"
import { landingOf, mergesOf, mergesWaiting, type Landing, type Merge } from "./landing.js"
import { commitAt } from "./repo.js"
import { KeptRepositories, type Found } from "./repositories-in.js"

const log = logs.for("worktrees")

/** A pull request from one of the person's agents' worktrees. */
export type OwnPull = {
  readonly number: number
  readonly title: string
  /** The handle of the agent whose worktree it is from, where it has one. */
  readonly handle?: string | undefined
}

/** What a recorded landing says to the runner's other parts: who is told of it. */
export type Landed = {
  readonly commonDir: string
  /** The repository's main checkout. */
  readonly home: string
  readonly name: string
  readonly landing: Landing
  /** Only the local main branch moved: the checkout was on another branch, so no file did. */
  readonly ref: boolean
  /** The pull requests of the person's agents' worktrees among the landing's merges. */
  readonly own: readonly OwnPull[]
}

/** What the sync reads of the runner. */
export type MainSyncHost = {
  /** Every project the runner has, by id and folder. */
  readonly projects: () => readonly { readonly id: string; readonly cwd: string }[]
  /** How many times the runner moved the repository's checkout (`MainFetcher.moved`). */
  readonly moved: (commonDir: string) => number
  /** Moves the checkout to main on the person's say (`MainFetcher.update`). */
  readonly update: (commonDir: string) => Promise<Forwarded>
  /** Whether the runner moves main by itself after a fetch (the person's "Keep main current"); on when omitted. */
  readonly keepMain?: () => boolean
  /** The pull requests of the worktrees agents hold in the repository, as the forge knows them. */
  readonly own?: (commonDir: string) => readonly OwnPull[]
  /** Told after a landing is recorded. */
  readonly landed?: (landed: Landed) => void
  readonly now?: () => number
}

type Status = {
  readonly branch: string
  readonly remote: string
  readonly behind: number
  readonly ahead: number
  readonly why: string | null
  readonly waiting: readonly Merge[]
  /** Main's commits origin lacks, newest first, and the command that pushes them. */
  readonly outgoing: {
    readonly commits: readonly Merge[]
    readonly count: number
    readonly command: string
    readonly pull?: string
  } | null
  readonly head: string | null
  /** The branch the checkout is on, null where its HEAD is detached. */
  readonly checkout: string | null
  /** The command that moves main by hand, as the runner would. */
  readonly command: string
  readonly local: string | undefined
  /** Where a pull request is on the forge's web, `{number}` for its number. */
  readonly pullUrl: string | null
}

/**
 * A pull request's page on its forge's web, with `{number}` for its number: GitHub's only, where
 * the `#N` a merge says is a pull request (on GitLab it is an issue, on Azure a work item).
 */
export const pullUrlOf = (repository: Repository): string | null =>
  repository.forge === "github"
    ? `https://${repository.host}/${repository.owner}/${repository.name}/pull/{number}`
    : null

/** Where `git symbolic-ref HEAD` names a branch. */
const heads = "refs/heads/"

/** A branch name a shell reads as it is, which a command typed into one may carry. */
const plainBranch = /^[\w./-]+$/

/** How long a repository's standing is kept before git is asked again. */
const keptMs = 5000

const small = { cap: 64 * 1024 }
/** What the contract keeps of a reason and of a project's repositories. */
const whyLimit = 300
const reposLimit = 200
const line = (run: Awaited<ReturnType<typeof git>>): string | undefined =>
  run.ok ? run.out.trim() || undefined : undefined

/** What the person's own edits say in words: the first files git lists. */
const editsIn = async (home: string): Promise<string | undefined> => {
  const status = await git(
    home,
    [
      "--no-optional-locks",
      "-c",
      "core.fsmonitor=false",
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=no",
      "--ignore-submodules",
    ],
    { cap: 256 * 1024, ms: 60_000, truncate: true },
  )
  if (!status.ok) return undefined
  // `XY path`, and for a rename or copy the path it came from as an entry of its own.
  const entries = status.out.split("\0")
  const files: string[] = []
  for (let at = 0; at < entries.length; at += 1) {
    const entry = entries[at]!
    if (entry.length <= 3) continue
    files.push(entry.slice(3))
    if (/[RC]/.test(entry.slice(0, 2))) at += 1
  }
  if (files.length === 0) return undefined
  const shown = files.slice(0, 2).join(", ")
  return ellipsized(
    files.length > 2
      ? `You have edits in ${shown} and ${files.length - 2} more`
      : `You have edits in ${shown}`,
    whyLimit,
  )
}

/**
 * A landing as a project sees it: the file paths are from the project's root, not the repository's
 * top, which differ where the project is a folder inside the repository; files outside the folder
 * are not the project's.
 */
const shownLanding = (
  landing: Landing,
  found: Found,
  own: ReadonlyMap<number, string>,
  handles: ReadonlyMap<number, string>,
  ref: boolean,
): NonNullable<RepoSync["landing"]> => {
  const down = found.path === "" ? found.inside : ""
  const inProject = (file: string): string | undefined =>
    down === "" ? file : file.startsWith(`${down}/`) ? file.slice(down.length + 1) : undefined
  const prefixed = (file: string): string => (found.path === "" ? file : `${found.path}/${file}`)
  const files = landing.files.flatMap((file) => {
    const inside = inProject(file)
    return inside === undefined ? [] : [prefixed(inside)]
  })
  const lock = landing.dependencies
  return {
    from: landing.from,
    to: landing.to,
    at: landing.at,
    commits: landing.commits,
    merges: landing.merges.map(({ subject, pr, commit }) => ({
      subject: subject.slice(0, 300),
      pr,
      commit,
      own: pr !== null && own.has(pr),
      ...(pr !== null && handles.has(pr) && { by: handles.get(pr)! }),
      latest: landing.latest.includes(commit),
    })),
    files,
    filesTotal: down === "" ? landing.filesTotal : files.length,
    dependencies: lock
      ? {
          file: prefixed(inProject(lock.file) ?? lock.file),
          command: lock.command,
          dir: join(found.home, dirname(lock.file)),
        }
      : null,
    dependenciesLatest: landing.dependenciesLatest,
    ...(ref && { ref }),
  }
}

/**
 * Where each repository of each project stands against its origin's main: how far behind it is
 * and why the runner left it, how far ahead, and what the runner's last move of main brought that
 * the person has not seen (kept in memory, so every window agrees; a restart forgets it).
 * The runner's own moves are `MainFetcher`'s; this one reads them and the person's Update.
 */
export class MainSync {
  private readonly repositories: KeptRepositories
  private readonly landings = new Map<string, Landing>()
  /** The repositories whose unseen landing moved the local main branch alone: no file changed. */
  private readonly refOnly = new Set<string>()
  private readonly tail = new Map<string, Promise<void>>()
  private readonly standing = new Map<
    string,
    { readonly at: number; readonly status: Status | undefined }
  >()
  /** The pull requests of agents' worktrees seen so far, by repository: a worktree may be cleaned up before its landing. */
  private readonly ownNumbers = new Map<string, Map<number, string>>()
  private readonly ownHandles = new Map<string, Map<number, string>>()
  private readonly now: () => number

  constructor(private readonly host: MainSyncHost) {
    this.now = host.now ?? Date.now
    this.repositories = new KeptRepositories(this.now)
  }

  /** The git common dirs of every repository of every project: those the runner keeps current. */
  async followed(): Promise<readonly string[]> {
    const lists = await Promise.all(
      this.host.projects().map(({ cwd }) => this.repositories.of(cwd)),
    )
    return [...new Set(lists.flatMap((list) => list.map(({ commonDir }) => commonDir)))]
  }

  private remember(commonDir: string): Map<number, string> {
    const known = this.ownNumbers.get(commonDir) ?? new Map<number, string>()
    const handles = this.ownHandles.get(commonDir) ?? new Map<number, string>()
    for (const { number, title, handle } of this.host.own?.(commonDir) ?? []) {
      known.set(number, title)
      if (handle !== undefined) handles.set(number, handle)
    }
    this.ownNumbers.set(commonDir, known)
    this.ownHandles.set(commonDir, handles)
    return known
  }

  private handlesOf(commonDir: string): ReadonlyMap<number, string> {
    return this.ownHandles.get(commonDir) ?? new Map<number, string>()
  }

  /**
   * The runner moved the repository's checkout (or, with `ref`, only its local main branch) from
   * `from` to `to`: records what that brought,
   * joined to what the person has not yet seen of earlier moves. Moves of one repository are
   * recorded in order.
   */
  landed(commonDir: string, from: string, to: string, ref = false): Promise<void> {
    const before = this.tail.get(commonDir) ?? Promise.resolve()
    const run = before.then(() => this.record(commonDir, from, to, ref))
    const tail = run.catch(() => undefined)
    this.tail.set(commonDir, tail)
    void tail.then(() => {
      if (this.tail.get(commonDir) === tail) this.tail.delete(commonDir)
    })
    return run
  }

  /** Resolves once the landings handed to it are recorded (a test waits for them). */
  async idle(): Promise<void> {
    while (this.tail.size > 0)
      // eslint-disable-next-line no-await-in-loop -- Landings handed meanwhile are waited for too.
      await Promise.all(this.tail.values())
  }

  private async record(commonDir: string, from: string, to: string, ref: boolean): Promise<void> {
    const found = await this.found(commonDir)
    if (found === undefined) return
    const own = this.remember(commonDir)
    const prior = this.landings.get(commonDir)
    const fresh = await landingOf(found.home, from, to, this.now())
    // What the person has yet to see is everything since the last landing they saw.
    const all =
      prior === undefined || fresh === undefined
        ? fresh
        : await landingOf(found.home, prior.from, to, fresh.at)
    this.standing.delete(commonDir)
    if (fresh === undefined || all === undefined) {
      log.debug("worktrees.landing-unread", "Novadeck could not read what main brought", {
        data: { commonDir, from, to },
      })
      return
    }
    // A new lockfile is installed in a checkout that moved; one whose main moved alone has not
    // got it, so no "run the install" is said for it (an earlier one still waiting stays).
    const dependencies = ref ? (prior?.dependencies ?? null) : all.dependencies
    const latest = ref ? { ...fresh, dependencies: null } : fresh
    // The merges and lockfile of this move are those a notice is about.
    // Files changed in the checkout if any move since the last one seen changed it.
    if (ref && (prior === undefined || this.refOnly.has(commonDir))) this.refOnly.add(commonDir)
    else this.refOnly.delete(commonDir)
    this.landings.set(commonDir, {
      ...all,
      dependencies,
      latest: latest.merges.map(({ commit }) => commit),
      dependenciesLatest: latest.dependencies !== null,
    })
    const named = new Set(fresh.merges.flatMap(({ pr }) => (pr === null ? [] : [pr])))
    this.host.landed?.({
      commonDir,
      home: found.home,
      name: found.name,
      landing: latest,
      ref,
      own: [...own]
        .filter(([number]) => named.has(number))
        .map(([number, title]) => ({ number, title })),
    })
  }

  private async found(commonDir: string): Promise<Found | undefined> {
    for (const { cwd } of this.host.projects())
      // eslint-disable-next-line no-await-in-loop -- The first project that holds it is the one.
      for (const each of await this.repositories.of(cwd))
        if (each.commonDir === commonDir) return each
    return undefined
  }

  private async statusOf(found: Found): Promise<Status | undefined> {
    const known = this.standing.get(found.commonDir)
    if (known && this.now() - known.at < keptMs) return known.status
    const status = await this.read(found)
    this.standing.set(found.commonDir, { at: this.now(), status })
    return status
  }

  private async read({ home }: Found): Promise<Status | undefined> {
    const main = await mainBranch(home)
    if (main === undefined || !main.name.startsWith("origin/")) return undefined
    const branch = main.name.slice("origin/".length)
    const local = line(
      await git(home, ["rev-parse", "--verify", "-q", `refs/heads/${branch}^{commit}`], small),
    )
    const counts =
      local === undefined
        ? undefined
        : line(
            await git(
              home,
              ["rev-list", "--left-right", "--count", `${main.commit}...${local}`],
              small,
            ),
          )
    const [behindAll, ahead] = (counts ?? "0\t0").split(/\s+/).map((each) => Number(each) || 0)
    const current = line(await git(home, ["symbolic-ref", "-q", "HEAD"], small))
    const onBranch = current === `${heads}${branch}`
    // Off main too: the runner moves the local main branch there, and says so while it hasn't.
    const behind = behindAll ?? 0
    const origin = line(await git(home, ["remote", "get-url", "origin"], small))
    const remote = origin === undefined ? undefined : parseRemote(origin)
    const forge = remote === undefined ? undefined : repositoryOf(remote)
    const head = (await commitAt(home, "HEAD")) ?? null
    let why: string | null = null
    if (behind > 0) {
      if ((ahead ?? 0) > 0) why = "main has commits that origin doesn't"
      // Whatever else is so, the switch is why the runner didn't move it. The UI knows these words
      // (frontend/core's keepMainOffWhy) and leaves them off the card.
      else if (this.host.keepMain?.() === false) why = "Keeping main current is off."
      else if (onBranch) {
        const operation = await operationIn(home)
        why =
          operation !== undefined
            ? ellipsized(operation, whyLimit)
            : ((await editsIn(home)) ?? null)
      } else {
        const holder = await heldBy(home, branch)
        why =
          holder === undefined
            ? null
            : ellipsized(`${branch} is checked out in ${holder}.`, whyLimit)
      }
    }
    const waiting =
      behind > 0 && local !== undefined
        ? ((await mergesOf(home, `${local}..${main.commit}`, mergesWaiting)) ?? [])
        : []
    // The push is typed into a shell when the person runs it, so it is offered only for a branch
    // whose name a shell reads as it is (origin's default branch names it, and git allows `;` or
    // `$(…)` in a name).
    const outgoing =
      (ahead ?? 0) > 0 && local !== undefined && plainBranch.test(branch)
        ? {
            commits: (await mergesOf(home, `${main.commit}..${local}`, mergesWaiting)) ?? [],
            // Counted as the commits are listed, first parents only: a merge's own commits are in it.
            count:
              Number(
                line(
                  await git(
                    home,
                    ["rev-list", "--first-parent", "--count", `${main.commit}..${local}`],
                    small,
                  ),
                ),
              ) || 0,
            command: `git push origin ${branch}`,
            // Where origin moved too, main can't just move forward: the person's commits go on top
            // of origin's first, in the checkout on main (a rebase can stop on a conflict there).
            ...(behind > 0 && onBranch && { pull: `git pull --rebase origin ${branch}` }),
          }
        : null
    return {
      branch: branch.slice(0, 200),
      remote: main.name.slice(0, 200),
      behind,
      ahead: ahead ?? 0,
      why,
      waiting,
      outgoing,
      head,
      checkout: current?.startsWith(heads) ? current.slice(heads.length).slice(0, 200) : null,
      command: onBranch ? `git merge --ff-only ${main.name}` : `git fetch . ${main.name}:${branch}`,
      local,
      pullUrl: forge === undefined ? null : pullUrlOf(forge),
    }
  }

  /** How each repository of the project stands; those with no origin main are left out. */
  async sync(cwd: string): Promise<ProjectSync> {
    const repos: RepoSync[] = []
    for (const found of await this.repositories.of(cwd)) {
      // eslint-disable-next-line no-await-in-loop -- Git is asked of one repository at a time.
      const status = await this.statusOf(found)
      if (status === undefined) continue
      const own = this.remember(found.commonDir)
      const landing = this.landings.get(found.commonDir)
      repos.push({
        path: found.path,
        name: found.name,
        branch: status.branch,
        behind:
          status.behind > 0
            ? {
                remote: status.remote,
                count: status.behind,
                why: status.why,
                merges: status.waiting.map(({ subject, pr, commit }) => ({
                  subject: subject.slice(0, 300),
                  pr,
                  commit,
                  own: pr !== null && own.has(pr),
                  ...(pr !== null &&
                    this.handlesOf(found.commonDir).has(pr) && {
                      by: this.handlesOf(found.commonDir).get(pr)!,
                    }),
                  latest: false,
                })),
                command: status.command,
                ...(status.local !== undefined && { local: status.local }),
              }
            : null,
        ahead: status.ahead,
        outgoing: status.outgoing && {
          commits: status.outgoing.commits.map(({ subject, pr, commit }) => ({
            subject: subject.slice(0, 300),
            pr,
            commit,
            own: false,
            latest: false,
          })),
          count: status.outgoing.count,
          command: status.outgoing.command.slice(0, 300),
          ...(status.outgoing.pull !== undefined && { pull: status.outgoing.pull.slice(0, 300) }),
        },
        landing: landing
          ? shownLanding(
              landing,
              found,
              own,
              this.handlesOf(found.commonDir),
              this.refOnly.has(found.commonDir),
            )
          : null,
        moved: this.host.moved(found.commonDir),
        head: status.head,
        home: found.home,
        pullUrl: status.pullUrl,
        checkout: status.checkout,
      })
    }
    return { repos: repos.slice(0, reposLimit) }
  }

  /** The person saw the landing of the repository at `path`; one newer than `to` stays. */
  async seen(cwd: string, path: string, to?: string): Promise<void> {
    const found = (await this.repositories.of(cwd)).find((each) => each.path === path)
    if (found === undefined) return
    const landing = this.landings.get(found.commonDir)
    if (landing && (to === undefined || landing.to === to)) {
      this.landings.delete(found.commonDir)
      this.refOnly.delete(found.commonDir)
    }
  }

  /** Moves the checkout of the repository at `path` (the project's own when omitted) to main. */
  async update(cwd: string, path = ""): Promise<CheckoutUpdate> {
    const found = (await this.repositories.of(cwd)).find((each) => each.path === path)
    if (found === undefined) return { ok: false, said: "It isn't in a git repository." }
    const status = await this.statusOf(found)
    if (status && status.behind > 0 && status.ahead > 0)
      return { ok: false, said: "It has commits origin doesn't, so it can't just move forward." }
    this.standing.delete(found.commonDir)
    const done = await this.host.update(found.commonDir)
    return done.ok
      ? done.moved
        ? { ok: true, moved: true, ...(done.ref === true && { ref: true }) }
        : { ok: true, moved: false }
      : done
  }
}

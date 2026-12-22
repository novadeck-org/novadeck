import type { PullRequest } from "./forges"
import type { Store } from "./store"

// Works: each git worktree Novadeck tracks (one an agent opened or took) against its
// repository's main branch, for the sidebar's Worktrees panel. A backend that tracks worktrees
// reports every work (`state`), keyed by the worktree's root, from the worktree's first being
// tracked until it is closed: a worktree that differs from nothing is a work with no files.
// Nothing here repeats what Terminals (the agent's state) or the Inbox (what asks for
// attention) say: only what the code says.

// A file the work changes: how it changed, lines added and removed against main, the part of
// them the person hasn't read (what changed since they last looked; all of it before a first
// look), and whether it is where a conflict is.
export type WorkFile = {
  readonly path: string
  readonly status: "modified" | "added" | "deleted" | "renamed"
  // Where a renamed file was; absent otherwise.
  readonly from?: string | undefined
  // When the backend first saw the file as it is now, in milliseconds since the epoch: a later
  // change to it moves it, and a backend that restarts stamps what it finds anew.
  readonly changedAt: number
  readonly added: number
  readonly removed: number
  readonly unreadAdded: number
  readonly unreadRemoved: number
  readonly conflict: boolean
}

// What a work conflicts with: main, or another work in the same repository, by its root and
// its owner's terminal if it has one.
export type WorkConflict =
  | { readonly with: "main" }
  | { readonly with: "work"; readonly root: string; readonly terminalId: string | null }

export type Work = {
  // The worktree's folder: the work's key.
  readonly root: string
  // The terminal that owns the worktree; null when it has no owner.
  readonly terminalId: string | null
  readonly projectId: string
  // Whether the owner's agent is mid-turn in this worktree right now.
  readonly working: boolean
  // Its branch (null when detached) and the main branch it is measured against, as `main` or
  // `origin/main`.
  readonly branch: string | null
  readonly base: string
  // The branch its work belongs on, where that isn't the repository's main (`JIRA-123` when
  // agents fan out from a feature branch); absent for most work, whose home is main. `base`
  // then names what home is measured by.
  readonly home?: string | undefined
  // What its work is, in one short line its agent gave; absent for a worktree no agent titled
  // (made by hand, or before titles).
  readonly title?: string | undefined
  // When the worktree last changed (its last commit, or an uncommitted file's change), in
  // milliseconds since the epoch; absent from backends before it. It can move back (a change
  // reverted), and a secret untracked file's edit (`.env`) moves it only with another change: it
  // tells a worktree left untouched a while, not each edit.
  readonly changedAt?: number | undefined
  // When it first differed from main, in milliseconds since the epoch: the panel's order.
  readonly firstSeenAt: number
  // Nothing differs from main and the worktree has commits of its own that main holds: its work
  // was merged. A worktree just made differs from nothing too, and is not.
  readonly merged: boolean
  // When the repository's origin was last fetched, in milliseconds since the epoch: main is as
  // old as that. Absent when it never was.
  readonly fetchedAt?: number | undefined
  // Its files' sums, and the unread part of them.
  readonly added: number
  readonly removed: number
  readonly unreadAdded: number
  readonly unreadRemoved: number
  readonly files: readonly WorkFile[]
  // More files changed than `files` lists.
  readonly truncated: boolean
  // Where the project's folder and the repository's top share a place, `/`-separated with no
  // leading or trailing slash, at most one of the two non-empty (both empty where they are the
  // same folder). `repo` is the project's folder as a path from the repository's top: a file
  // path outside it is not in the project, and the rest is stripped of it. `project` is the
  // repository's top as a path from the project's folder: a file path is prefixed with it.
  // Absent where the repository's top is neither inside nor above the project's folder.
  readonly folder?: { readonly repo: string; readonly project: string } | undefined
  readonly conflicts: readonly WorkConflict[]
  // Its branch's pull request on its repository's forge, where a forge found one
  // (forges.ts); absent where none did, or none could be asked.
  readonly pullRequest?: PullRequest | undefined
  // How many paths hold changes not committed, and how many of HEAD's commits no remote holds.
  // Absent where they couldn't be read.
  readonly uncommitted?: number | undefined
  readonly unpushed?: number | undefined
  // Closing it leaves nothing that lives only here: merged with nothing uncommitted, or its pull
  // request closed with nothing uncommitted or unpushed. Never while its pull request is open.
  readonly safe?: boolean | undefined
}

export type WorksState = {
  // Every project's works, in no particular order.
  readonly works: readonly Work[]
  // The backend has reported every work at least once since it began following; until then
  // `works` may be partial or from before. Always true where nothing is followed.
  readonly synced: boolean
  // The backend has reported every work at least once since it began, and stays so: until then
  // an empty `works` doesn't say there are none. Always true where nothing is followed.
  readonly reported: boolean
}

// How many worktrees were made in each project, by its id; a project with none is absent.
export type WorksMade = ReadonlyMap<string, number>

// One more worktree made in the project.
export const madeOne = (made: WorksMade, projectId: string): WorksMade =>
  new Map(made).set(projectId, (made.get(projectId) ?? 0) + 1)

// A repository of a project's works whose origin fails to fetch: its folder's name, git's reason
// for the last failure, and when the fetches began failing, in milliseconds since the epoch.
export type OriginFailing = {
  readonly repository: string
  readonly said: string
  readonly since: number
}

// A worktree that would stay once its terminal closes, as closing it could lose work: where it is,
// whose it is, its branch and title, and what it holds, as the person reads it after "holds".
export type WorkLeft = {
  readonly root: string
  readonly terminalId: string
  readonly branch: string | null
  readonly title?: string | undefined
  readonly holds: string
}

// What closing terminals would leave: "checking" until the backend has told, or "unknown" where it
// couldn't.
export type Leaves = readonly WorkLeft[] | "checking" | "unknown"

export type Works = {
  readonly state: Store<WorksState>
  // How many worktrees the backend began tracking since this backend began, by project id (an
  // agent's new one or one it adopted; a worktree changing hands is not one), counted whether
  // or not anyone watches. It says only that one more was made in a project, for the sidebar's
  // Worktrees toggle to flare while that project is open; the new work itself arrives through
  // `state`. Absent where a backend makes none.
  readonly made?: Store<WorksMade>
  // Asks the backend to follow the works for as long as someone watches: it starts with the
  // first watcher and stops when the last releases (the state then stays as it was, no longer
  // `synced`). Returns the release.
  readonly watch: () => () => void
  // The person has read the work at `root` as it is now: its unread lines start again from
  // here.
  readonly look: (root: string) => void
  // Shows the work as a changes item on its owner's bar (or, for a work with no owner, on
  // the bar of `terminalId`) and resolves to the item's id, or null where the backend has
  // none to show. Rejects when the backend cannot say.
  readonly show: (root: string, terminalId?: string) => Promise<string | null>
  // Closes the worktree on the person's say. Without `force`, a worktree that holds uncommitted
  // files or commits main lacks is not closed: the answer says what it holds, for the person
  // to confirm before it is called again with `force`. Rejects with the backend's reason when it
  // refuses (git couldn't be read, the owner's agent is working in it); a worktree already
  // closed rejects with code NOT_FOUND.
  readonly close: (root: string, force?: boolean) => Promise<WorkClosing>
  // Fetches origin now in every repository the project's works are in, so main, conflicts and
  // pull requests are as of now; resolves once each fetch has ended, failed or not (a failure
  // keeps the last `fetchedAt`). Absent where a backend can't fetch.
  readonly fetch?: (projectId: string) => Promise<void>
  // The repositories of the project's works whose origin fails to fetch now, oldest failure first:
  // none while every last fetch succeeded, or where the backend can't tell. Cheap to ask often.
  // Absent where a backend can't fetch.
  readonly origins?: (projectId: string) => Promise<readonly OriginFailing[]>
  // The worktrees of these terminals of a project that would stay if they closed now, read afresh, for the
  // person to say what becomes of them; the backend removes the others itself once their terminal
  // closes. None where the backend can't tell. Absent where it never removes any.
  readonly leaving?: (
    projectId: string,
    terminalIds: readonly string[],
  ) => Promise<readonly WorkLeft[]>
  // What the person said of worktrees `leaving` named, before closing their terminals: all go, whatever
  // they hold, or all stay, whatever becomes of them meanwhile.
  readonly answerLeaving?: (
    projectId: string,
    left: readonly WorkLeft[],
    trash: boolean,
  ) => Promise<void>
  // A file of the project, by its path from the project's folder, as it would be once the
  // project's works merge onto main, read now: main's copy and what each work carries onto it.
  // Rejects when the backend cannot say.
  readonly preview: (projectId: string, path: string) => Promise<WorkPreview>
}

// One work's change to a file as it carries onto main's copy, in main's line numbers: where it
// starts (from 1; for a change that only adds lines, the line they go before), how many of
// main's lines it replaces or removes, and the lines it puts there. `applies` is false where
// main has rewritten those lines since the worktree branched: `lines` are then the worktree's
// version, which main's own lines stand in for.
export type PreviewHunk = {
  readonly at: number
  readonly removed: number
  readonly lines: readonly string[]
  readonly applies: boolean
}

// What one work does to a file: how, when the backend first saw it so (0 where unknown), and
// its hunks in order.
export type WorkPreviewWork = {
  readonly root: string
  readonly terminalId: string | null
  readonly branch: string | null
  readonly status: "modified" | "added" | "deleted"
  readonly changedAt: number
  // Where the work renamed the file to this path, the path main has, whose lines its hunks are
  // against.
  readonly renamedFrom?: string | undefined
  readonly hunks: readonly PreviewHunk[]
}

// A work that renamed the previewed file, which main has, to another path of the project.
export type PreviewRename = {
  readonly root: string
  readonly terminalId: string | null
  readonly branch: string | null
  readonly to: string
}

// A file as it would be once its works merge: main's text (null where main has no such file)
// and each work that changes it. `unavailable` says why the file is not told of (it may hold
// secrets, is binary, or is too large).
export type WorkPreview = {
  readonly main: string | null
  readonly unavailable?: "secret" | "binary" | "big" | undefined
  readonly works: readonly WorkPreviewWork[]
  readonly renames: readonly PreviewRename[]
}

// What closing a worktree comes to: it closed, with the ref its uncommitted work (and commits
// only a detached HEAD reached) went to if there was any, and whether its branch went too
// (only one Novadeck made, and only when main held all of it); or it wasn't, and holds this.
export type WorkClosing =
  | {
      readonly closed: true
      readonly kept?: string | undefined
      readonly keptHead?: string | undefined
      readonly branchDeleted: boolean
    }
  | { readonly closed: false; readonly holds: string }

// Whether the work has lines the person hasn't read.
export const unread = (work: Work): boolean => work.unreadAdded + work.unreadRemoved > 0

// The work as the person has just read it: nothing unread, in it or in any of its files.
export const read = (work: Work): Work => ({
  ...work,
  unreadAdded: 0,
  unreadRemoved: 0,
  files: work.files.map((file) => ({ ...file, unreadAdded: 0, unreadRemoved: 0 })),
})

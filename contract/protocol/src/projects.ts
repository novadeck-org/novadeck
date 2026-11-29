import { z } from "zod"

import { directory, id, name } from "./fields.js"
import { openUnion } from "./open.js"

/**
 * The longest saved session state, in characters. Over WebSocket, the whole
 * `sessions.save` call must also fit in `maxWebSocketMessageBytes`.
 */
export const maxClientStateLength = 196_608

// Opaque client-owned state the runner stores without reading, such as a UI layout.
export const clientState = z.string().max(maxClientStateLength)

// `pinned` when the person pinned it in the switcher; `projects.list` gives their order.
export const project = z.strictObject({ id, name, cwd: directory, pinned: z.boolean() })

// One folder of a project's directory, as `projects.folder` lists it: each entry by its own
// name, and whether git ignores it. `truncated` says the folder holds more than is listed.
export const folderListing = z.strictObject({
  entries: z.array(
    z.strictObject({
      name: z.string().min(1).max(4096),
      folder: z.boolean(),
      ignored: z.boolean(),
    }),
  ),
  truncated: z.boolean(),
})

// The project's own checkout against its remote's main, as `projects.checkout` reports it.
// `behind` is set where the checkout is on the branch main is (`main` for `origin/main`) with
// main strictly ahead of it and the runner hasn't moved it: it has changes of its own, an
// operation half done, a file in the way, or it was not fetched since; `count` is how many commits
// main has that it lacks. `moved` counts the times the runner moved the checkout to main since it
// began, and `head` is the commit HEAD is at (null where there is none): when either changes, the
// files on disk may have.
export const checkoutState = z.strictObject({
  behind: z.strictObject({ branch: name, remote: name, count: z.number().int().min(1) }).nullable(),
  moved: z.number().int().min(0),
  head: z.string().max(128).nullable(),
})
export type CheckoutState = z.infer<typeof checkoutState>

// What `projects.updateCheckout` did: moved to main (or found it there already), or why not.
export const checkoutUpdate = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    // Whether anything moved (false: it was found as it was, or changed under the move), and
    // whether only the local main branch did, with no file touched. Absent from a runner before
    // revision 25, which says neither.
    moved: z.boolean().optional(),
    ref: z.boolean().optional(),
  }),
  z.strictObject({
    ok: z.literal(false),
    said: z.string().max(300),
    // What git itself printed for the command the card shows, line by line, where it was git that
    // refused (up to 20 lines), and how many more it printed.
    git: z.array(z.string().max(300)).max(20).optional(),
    more: z.number().int().min(1).optional(),
  }),
])
export type CheckoutUpdate = z.infer<typeof checkoutUpdate>

// What `projects.sync` says of each git repository in a project: the project's own folder when it
// is in one, and the repositories nested under it. `path` is the repository's folder from the
// project's root with `/` between names ("" where the project's root is in the repository
// itself). `behind` is set where main is strictly ahead of the checkout and the runner left it
// (`why` says in words what held it back, null where nothing did: it was not fetched into main
// yet; `merges` are those waiting); `ahead` counts the commits main has that origin lacks. `landing` is the last time the
// runner moved main that the person has not seen (`projects.syncSeen` clears it): the commits it
// brought, the merges among them (`own` where one is of a pull request from one of the
// person's agents' worktrees), the files that changed and the command for the dependencies a
// lockfile in them asks for. `moved` and `head` are as in `checkoutState`.
export const syncMerge = z.strictObject({
  subject: z.string().max(300),
  pr: z.number().int().min(1).nullable(),
  commit: z.string().max(128),
  own: z.boolean(),
  // The handle of the agent whose pull request it was, where it was one of the person's agents'.
  by: z.string().max(64).optional(),
  // It came in the last move of main, which a notice is about; the earlier ones the person was told of.
  latest: z.boolean(),
})
export type SyncMerge = z.infer<typeof syncMerge>

export const syncLanding = z.strictObject({
  from: z.string().max(128),
  to: z.string().max(128),
  at: z.number(),
  commits: z.number().int().min(1),
  merges: z.array(syncMerge).max(50),
  files: z.array(z.string().max(4096)).max(200),
  filesTotal: z.number().int().min(0),
  dependencies: z
    .strictObject({
      file: z.string().max(4096),
      command: z.string().max(200),
      // The folder the command runs in, the lockfile's own, on the runner's disk.
      dir: z.string().max(4096).optional(),
    })
    .nullable(),
  // The last move of main changed a lockfile.
  dependenciesLatest: z.boolean(),
  // Only the local main branch moved, the checkout being on another branch: no file changed, so
  // none is new in the tree. Absent reads as false.
  ref: z.boolean().optional(),
})
export type SyncLanding = z.infer<typeof syncLanding>

export const repoSync = z.strictObject({
  path: z.string().max(4096),
  name: z.string().min(1).max(4096),
  branch: name,
  behind: z
    .strictObject({
      remote: name,
      count: z.number().int().min(1),
      why: z.string().max(300).nullable(),
      // The merges waiting on origin, newest first (up to 10).
      merges: z.array(syncMerge).max(10),
      // The command that does the move by hand and that Novadeck's own move is the same as:
      // `git merge --ff-only origin/main` in a checkout on main, `git fetch . origin/main:main`
      // while it is on another branch.
      command: z.string().max(300).optional(),
      // The commit local main is at.
      local: z.string().max(128).optional(),
    })
    .nullable(),
  ahead: z.number().int().min(0),
  // Where main is ahead of origin: its commits origin lacks, newest first (up to 10), and the
  // command that pushes them (`git push origin main`), which the person runs in a terminal. Null
  // too where the branch's name has what a shell would read as more than a name. Absent from a
  // runner before revision 27.
  outgoing: z
    .strictObject({
      commits: z.array(syncMerge).max(10),
      // How many there are, counted as they are listed (first parents: a merge holds its own).
      count: z.number().int().min(0),
      command: z.string().max(300),
      // Where origin moved too and the checkout is on main: the command that puts main's commits on
      // top of origin's first (`git pull --rebase origin main`), which the person runs before the push.
      pull: z.string().max(300).optional(),
    })
    .nullable()
    .optional(),
  landing: syncLanding.nullable(),
  moved: z.number().int().min(0),
  head: z.string().max(128).nullable(),
  // The repository's checkout on the runner's disk, where a command for it runs.
  home: z.string().max(4096).optional(),
  // Where one of its pull requests is on the forge's web, `{number}` for the pull request's:
  // null where Novadeck knows no forge for its origin.
  pullUrl: z.string().max(1024).nullable().optional(),
  // The branch its checkout (`home`, the main checkout, not a linked worktree's) is on, which may be
  // another than `branch` (main): null where its HEAD is detached. Absent from a runner before
  // revision 29.
  checkout: name.nullable().optional(),
})
export type RepoSync = z.infer<typeof repoSync>

export const projectSync = z.strictObject({ repos: z.array(repoSync).max(200) })
export type ProjectSync = z.infer<typeof projectSync>

export const workspaceSession = z.strictObject({
  id,
  projectId: id,
  name,
  // Last value saved with `sessions.save`, or null before the first save.
  state: clientState.nullable(),
  // When the person last visited it, as last saved with `sessions.save`; null before. The
  // latest visit picks a project's current session, and the latest of all the project open.
  visitedAt: z.number().nullable(),
  // Raised by every change to the session (its state, name or place), so the clients that
  // share it can tell a newer one from what they hold. Absent from a runner from before it.
  revision: z.number().int().nonnegative().optional(),
})

// A place in a session's state as JSON: its object keys, outermost first.
const sessionPath = z
  .array(
    z
      .string()
      .min(1)
      .max(256)
      .refine((key) => key !== "__proto__", "Not a key a state holds"),
  )
  .min(1)
  .max(8)

/**
 * A change to a session's state, as JSON the runner holds without reading what it means: each
 * `unset` path taken out, then each `set` path given its value whole, any objects on the way
 * there made. A client changes a state a record at a time (sessions/patch.ts in the runner
 * adapter), so two clients' changes to different records both keep.
 */
export const sessionPatch = z.strictObject({
  set: z.array(z.strictObject({ path: sessionPath, value: z.json() })).max(2048),
  unset: z.array(sessionPath).max(2048),
})

/**
 * What `sessions.watch` tells a client: first each session's revision, by id, to read again
 * those it holds older; then each session as it changes (`writer`, `base`: who changed it
 * and from which revision, where a `sessions.change` did; a session changed again before it
 * was read comes once, as it is now), and each one gone, those of a project removed among
 * them. A client from revision 5 drops a kind it doesn't know.
 */
export const sessionChange = openUnion(
  "type",
  [
    z.strictObject({
      type: z.literal("revisions"),
      revisions: z.record(id, z.number().int().nonnegative()),
    }),
    z.strictObject({
      type: z.literal("changed"),
      session: workspaceSession,
      writer: z.string().max(64).nullable(),
      base: z.number().int().nonnegative().nullable(),
    }),
    z.strictObject({ type: z.literal("removed"), sessionId: id }),
  ],
  { since: 5, unknown: "drop" },
)

/**
 * What `projects.watch` tells a client: the projects as `projects.list` gives them, in the
 * person's order with each one's pin, first and again after each project is made, renamed,
 * arranged or removed; and a project's sessions in their order, once arranged. A reader slower
 * than the changes gets the latest of each only. A client drops a kind it doesn't know.
 */
export const projectsChange = openUnion(
  "type",
  [
    z.strictObject({ type: z.literal("projects"), projects: z.array(project).max(10_000) }),
    z.strictObject({
      type: z.literal("arranged"),
      projectId: id,
      order: z.array(id).max(10_000),
    }),
  ],
  { since: 5, unknown: "drop" },
)

export type Project = z.infer<typeof project>
export type SessionPatch = z.infer<typeof sessionPatch>
export type SessionChange = z.infer<typeof sessionChange>
export type ProjectsChange = z.infer<typeof projectsChange>
export type FolderListing = z.infer<typeof folderListing>
export type WorkspaceSession = z.infer<typeof workspaceSession>

import type { ProjectFiles, RepoSync, SyncLanding } from "@novadeck/core/files"
import { vi } from "vitest"

import { context, describe, expect, it } from "../test"
import {
  agoOf,
  createSyncFeed,
  filesNews,
  freshNotices,
  asksLook,
  cardKindOf,
  checkoutOf,
  checkoutWords,
  hasNews,
  hidesLook,
  landingNotice,
  landingFoot,
  lookKey,
  lookWords,
  offMain,
  syncFeedOf,
  syncPollMs,
  syncSlowPollMs,
  whyBehind,
} from "./files-sync"

const landing = (parts: Partial<SyncLanding> = {}): SyncLanding => ({
  from: "a",
  to: "1234567890abcdef",
  at: 0,
  commits: 3,
  merges: [
    { subject: "Mine", pr: 1, commit: "x", own: true, latest: true },
    { subject: "Theirs", pr: 2, commit: "y", own: false, latest: true },
  ],
  files: [],
  filesTotal: 14,
  dependencies: null,
  dependenciesLatest: false,
  ...parts,
})
const repo = (parts: Partial<RepoSync> = {}): RepoSync => ({
  path: "source/api",
  name: "api",
  branch: "main",
  behind: null,
  ahead: 0,
  landing: null,
  moved: 0,
  head: null,
  ...parts,
})

const lockfile = { file: "x/pnpm-lock.yaml", command: "pnpm install" }
const outgoing = {
  commits: [{ subject: "Mine", pr: null, commit: "f1", own: false, latest: false }],
  count: 1,
  command: "git push origin main",
}
const held = { remote: "origin/main", count: 1, why: "You have edits in a.ts", merges: [] }

describe("the dot a repository wears", () => {
  it("asks no look of a repository that is up to date, or that only caught up", () => {
    expect(asksLook(repo())).toBe(false)
    expect(hasNews(repo())).toBe(false)
    expect(asksLook(repo({ landing: landing() }))).toBe(false)
    expect(lookWords(repo({ landing: landing() }))).toBe("")
  })

  it("asks one for main behind, commits to push, or a catch-up that changed a lockfile, and says which", () => {
    expect(lookWords(repo({ behind: held }))).toBe("1 behind origin")
    expect(lookWords(repo({ ahead: 1, outgoing }))).toBe("1 to push")
    expect(lookWords(repo({ landing: landing({ dependencies: lockfile }) }))).toBe(
      "pnpm-lock.yaml changed",
    )
    expect(lookWords(repo({ behind: held, ahead: 1, outgoing }))).toBe("1 behind origin, 1 to push")
    // Ahead with no commits told (a runner before revision 27) asks nothing it could act on.
    expect(asksLook(repo({ ahead: 2 }))).toBe(false)
  })

  it("opens one card for each repository, its steps in order", () => {
    expect(cardKindOf(repo({ behind: held, ahead: 1, outgoing }))).toBe("ahead")
    expect(cardKindOf(repo({ behind: held, landing: landing() }))).toBe("behind")
    expect(cardKindOf(repo({ landing: landing() }))).toBe("new")
    expect(cardKindOf(repo())).toBeUndefined()
  })

  it("stays as long as the repository asks it, opened or not, and asks none for a move Novadeck is about to make", () => {
    expect(asksLook(repo({ behind: held }))).toBe(true)
    expect(asksLook(repo({ behind: { ...held, why: null } }))).toBe(false)
    expect(lookKey(repo({ behind: held }))).not.toBe(
      lookKey(repo({ behind: { ...held, count: 2 } })),
    )
  })

  it("is on a closed folder that hides a repository whose dot shows, not one with none", () => {
    expect(hidesLook("source", [repo({ behind: held })])).toBe(true)
    expect(hidesLook("source", [repo({ landing: landing() })])).toBe(false)
    expect(hidesLook("source/api", [repo({ behind: held })])).toBe(false)
  })

  it("says why main was left behind, and that Novadeck hasn't moved it where nothing held it", () => {
    expect(whyBehind(held)).toBe("you have edits in a.ts")
    expect(whyBehind({ ...held, why: null })).toBe("Novadeck hasn't moved it yet")
  })

  it("says how long ago, and how far main moved", () => {
    expect(agoOf(0, 30_000)).toBe("just now")
    expect(agoOf(0, 5 * 60_000)).toBe("5 min ago")
    expect(agoOf(0, 3 * 3_600_000)).toBe("3 h ago")
    expect(agoOf(0, 50 * 3_600_000)).toBe("2 d ago")
    expect(landingFoot(landing({ merges: [], filesTotal: 1, commits: 1, at: 0 }), 120_000)).toBe(
      "1 commit · 2 min ago · changed files pulse in the tree",
    )
    expect(landingFoot(landing({ filesTotal: 0, at: 0 }), 120_000)).toContain("no files changed")
    expect(landingFoot(landing({ ref: true, at: 0 }), 120_000)).toContain("your files didn't")
  })
})

describe("the branch a repository's row names", () => {
  it("is the one its checkout is on, off main another, and its commit where its HEAD is detached", () => {
    expect([checkoutOf(repo({ checkout: "main" })), offMain(repo({ checkout: "main" }))]).toEqual([
      "main",
      false,
    ])
    expect(checkoutWords(repo({ checkout: "main" }))).toBe("on main")
    expect(checkoutOf(repo({ checkout: "feat/rows" }))).toBe("feat/rows")
    expect(offMain(repo({ checkout: "feat/rows" }))).toBe(true)
    const detached = repo({ checkout: null, head: "a1b2c3d4e5f6" })
    expect([checkoutOf(detached), offMain(detached)]).toEqual(["a1b2c3d", true])
    expect(checkoutWords(detached)).toBe("detached at a1b2c3d")
  })

  context("from an older runner, which doesn't say", () => {
    it("names none, and isn't off main", () => {
      expect([checkoutOf(repo()), checkoutWords(repo()), offMain(repo())]).toEqual([
        undefined,
        undefined,
        false,
      ])
    })
  })
})

describe("the notice a landing earns", () => {
  it("is for a pull request of the person's agents, with the dependency hint where there is one", () => {
    expect(landingNotice(repo(), landing())).toEqual({
      id: "main-1234567890ab",
      title: "Mine landed in main",
      body: "api caught up with origin",
    })
    expect(
      landingNotice(
        repo(),
        landing({
          dependencies: { file: "x/pnpm-lock.yaml", command: "pnpm install" },
          dependenciesLatest: true,
        }),
      ),
    ).toMatchObject({ body: "New dependencies: run pnpm install before you start the app." })
  })

  it("is for new dependencies alone, and for a teammate's merge alone is none", () => {
    const theirs = landing({
      merges: [{ subject: "Theirs", pr: 2, commit: "y", own: false, latest: true }],
    })
    expect(landingNotice(repo(), theirs)).toBeUndefined()
    expect(
      landingNotice(repo(), {
        ...theirs,
        dependencies: { file: "x/Cargo.lock", command: "cargo build" },
        dependenciesLatest: true,
      }),
    ).toEqual({
      id: "main-1234567890ab",
      title: "New dependencies in api",
      body: "Cargo.lock changed. Run cargo build before you start the app.",
    })
  })
})

describe("what a landing is told of again", () => {
  it("is only what came in the last move, not the merges or lockfile of the ones before", () => {
    const earlier = landing({
      merges: [
        { subject: "Mine, told of already", pr: 1, commit: "x", own: true, latest: false },
        { subject: "Theirs", pr: 2, commit: "y", own: false, latest: true },
      ],
      dependencies: { file: "pnpm-lock.yaml", command: "pnpm install" },
      dependenciesLatest: false,
    })
    expect(landingNotice(repo(), earlier)).toBeUndefined()
    const second = landing({
      merges: [
        { subject: "Mine again", pr: 3, commit: "z", own: true, latest: true },
        ...earlier.merges,
      ],
      dependencies: earlier.dependencies,
      dependenciesLatest: false,
    })
    expect(landingNotice(repo(), second)).toMatchObject({
      title: "Mine again landed in main",
      body: "api caught up with origin",
    })
  })
})

describe("the rail's dot for the repositories", () => {
  it("says every repository that asks the person to act, for as long as it does", () => {
    expect(filesNews([repo({ landing: landing() })])).toBeUndefined()
    expect(filesNews([repo({ behind: held })])).toBe("one is behind origin")
    expect(filesNews([repo({ behind: { ...held, why: null } })])).toBeUndefined()
    expect(
      filesNews([
        repo({ behind: held }),
        repo({ path: "b", ahead: 1, outgoing }),
        repo({ path: "c", landing: landing({ dependencies: lockfile }) }),
        repo({ path: "d", landing: landing({ dependencies: lockfile }) }),
      ]),
    ).toBe("one is behind origin, one has commits to push, 2 need an install")
  })
})

describe("the landings the person is told of", () => {
  it("tells each once, and not one that was there before the app began or one it was not to tell of", () => {
    const told = new Set<string>()
    const mine = repo({ landing: landing({ at: 1000 }) })
    expect(freshNotices([mine], told, 500, true)).toHaveLength(1)
    expect(freshNotices([mine], told, 500, true)).toEqual([])
    const older = repo({ landing: landing({ to: "older", at: 100 }) })
    expect(freshNotices([older], told, 500, true)).toEqual([])
    const quiet = repo({ landing: landing({ to: "quiet", at: 1000 }) })
    expect(freshNotices([quiet], told, 500, false)).toEqual([])
    // Seen while the person looked, it is no news later either.
    expect(freshNotices([quiet], told, 500, true)).toEqual([])
  })
})

describe("the feed of a project's repositories", () => {
  it("asks slowly while only the rail and the notices follow it, and fast while the panel does", async () => {
    vi.useFakeTimers()
    try {
      const sync = vi.fn<NonNullable<ProjectFiles["sync"]>>(async () => ({ repos: [] }))
      const feed = createSyncFeed({ sync }, "p")!
      const slow = feed.retain()
      await vi.advanceTimersByTimeAsync(0)
      expect(sync).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(syncPollMs * 3)
      expect(sync).toHaveBeenCalledTimes(1)
      const fast = feed.retain(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(sync).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(syncPollMs)
      expect(sync).toHaveBeenCalledTimes(3)
      fast()
      await vi.advanceTimersByTimeAsync(syncPollMs * 2)
      expect(sync).toHaveBeenCalledTimes(3)
      await vi.advanceTimersByTimeAsync(syncSlowPollMs)
      expect(sync).toHaveBeenCalledTimes(4)
      slow()
    } finally {
      vi.useRealTimers()
    }
  })

  it("says once that reading the repositories failed, not at every poll", async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      const feed = createSyncFeed(
        { sync: async () => Promise.reject(new Error("bad answer")) },
        "p",
      )!
      const release = feed.retain(true)
      await vi.advanceTimersByTimeAsync(syncPollMs * 3)
      expect(warn).toHaveBeenCalledTimes(1)
      release()
    } finally {
      warn.mockRestore()
      vi.useRealTimers()
    }
  })

  it("is none where the backend tells none, and one for each backend and project", () => {
    expect(createSyncFeed({}, "p")).toBeUndefined()
    const files = { sync: async () => ({ repos: [] }) } as unknown as ProjectFiles
    expect(syncFeedOf(files, "p")).toBe(syncFeedOf(files, "p"))
    expect(syncFeedOf(files, "p")).not.toBe(syncFeedOf(files, "q"))
    expect(syncFeedOf(undefined, "p")).toBeUndefined()
  })

  it("asks while retained and every poll, and stops with the last to let go", async () => {
    vi.useFakeTimers()
    try {
      const sync = vi.fn<NonNullable<ProjectFiles["sync"]>>(async () => ({ repos: [repo()] }))
      const feed = createSyncFeed({ sync }, "p")!
      const first = feed.retain(true)
      const second = feed.retain(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(sync).toHaveBeenCalledTimes(1)
      expect(feed.store.getSnapshot()?.repos).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(syncPollMs)
      expect(sync).toHaveBeenCalledTimes(2)
      first()
      first()
      await vi.advanceTimersByTimeAsync(syncPollMs)
      expect(sync).toHaveBeenCalledTimes(3)
      second()
      await vi.advanceTimersByTimeAsync(syncPollMs * 3)
      expect(sync).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it("takes a landing away at once when it is seen, and tells the backend the commit", async () => {
    const seen = vi.fn<NonNullable<ProjectFiles["seen"]>>(async () => {})
    const feed = createSyncFeed(
      { sync: async () => ({ repos: [repo({ landing: landing() })] }), seen },
      "p",
    )!
    const release = feed.retain()
    await vi.waitFor(() =>
      expect(feed.store.getSnapshot()?.repos[0]?.landing?.to).toBe("1234567890abcdef"),
    )
    feed.seen("source/api", "1234567890abcdef")
    expect(feed.store.getSnapshot()?.repos[0]?.landing).toBeNull()
    expect(seen).toHaveBeenCalledWith("p", "source/api", "1234567890abcdef")
    release()
  })

  it("keeps a newer landing than the one seen, and says a refused or failed update in words", async () => {
    const update = vi
      .fn<NonNullable<ProjectFiles["update"]>>()
      .mockRejectedValueOnce(new Error("gone"))
      .mockResolvedValueOnce({ ok: false, said: "No." })
    const feed = createSyncFeed(
      { sync: async () => ({ repos: [repo({ landing: landing({ to: "newer" }) })] }), update },
      "p",
    )!
    const release = feed.retain()
    await vi.waitFor(() => expect(feed.store.getSnapshot()).toBeDefined())
    feed.seen("source/api", "older")
    expect(feed.store.getSnapshot()?.repos[0]?.landing).not.toBeNull()
    expect(await feed.update("source/api")).toEqual({
      ok: false,
      said: "Novadeck couldn't update it.",
    })
    expect(await feed.update("source/api")).toEqual({ ok: false, said: "No." })
    release()
  })
})

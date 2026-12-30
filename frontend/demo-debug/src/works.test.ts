import type { Workspace } from "@novadeck/core/types"
import { plainDemo } from "@novadeck/demo"
import { storefrontPlans } from "@novadeck/demo/work-plans"
import { createDemoWorks, worksFromPlans } from "@novadeck/demo/works"
import { vi } from "vitest"

import { context, describe, expect, it } from "./test"
import type { DemoActionContext } from "./types"
import { worksGroups } from "./works"

const seed = plainDemo("plain").seed
const session = seed.projects[0]!.sessions[0]!
const workspace = {
  projects: [
    {
      id: "storefront",
      directory: "/home/demo/projects/storefront",
      history: [{ id: session.id, state: { roster: { terminals: session.terminals } } }],
    },
  ],
} as unknown as Workspace
const key = (slot: number) => ({
  projectId: "storefront",
  workspaceSessionId: session.id,
  terminalId: session.terminals[slot]!.id,
})

const setup = (plans = storefrontPlans) => {
  const works = createDemoWorks(worksFromPlans(seed, plans, 0))
  const notes: string[] = []
  const [group] = worksGroups(works)
  const run = (label: string, selected: number | undefined) =>
    void group!.actions
      .find((action) => action.label === label)!
      .run({
        selected: () => (selected === undefined ? undefined : key(selected)),
        workspace: () => workspace,
        note: (text: string) => notes.push(text),
      } as unknown as DemoActionContext)
  const work = (slot: number) =>
    works.state.getSnapshot().works.find((each) => each.terminalId === key(slot).terminalId)
  const rootOf = (slot: number) => work(slot)!.root
  return { works, run, work, rootOf, notes }
}

describe("the debug panel's Worktrees group", () => {
  it("is absent where the backend's works aren't the demo's", () => {
    expect(worksGroups(undefined)).toEqual([])
    expect(
      worksGroups({
        state: createDemoWorks([]).state,
        watch: () => () => {},
        look: () => {},
        show: async () => null,
        close: async () => ({ closed: true, branchDeleted: false }),
        preview: async () => ({ main: null, works: [], renames: [] }),
      }),
    ).toEqual([])
  })

  it("gives every action a hint that names what appears", () => {
    const [group] = worksGroups(createDemoWorks([]))
    for (const action of group!.actions)
      expect(action.hint, action.label).toMatch(/^((Open|Close) Worktrees|The footer)/)
  })

  context("on a terminal with no work", () => {
    it("makes one at its new lines", () => {
      const { run, work } = setup([])
      run("New lines on its work", 1)
      expect(work(1)).toMatchObject({ unreadAdded: 14 })
    })

    it("lists more files than a row unfolds", () => {
      const { run, work } = setup([])
      run("Many files changed", 1)
      expect(work(1)!.files.length).toBeGreaterThan(6)
    })
  })

  context("on what a work holds", () => {
    it("counts uncommitted files and unpushed commits on the selected terminal's work, making one where it has none", () => {
      const { run, work } = setup([])
      run("Uncommitted files", 1)
      expect(work(1)).toMatchObject({ uncommitted: 3, safe: false })
      run("Commits not pushed", 1)
      expect(work(1)).toMatchObject({ unpushed: 2 })
    })

    it("holds a merged work unsafe with uncommitted files", () => {
      const { run, work } = setup([])
      run("Worktree just made", 1)
      run("Work merged", 1)
      expect(work(1)).toMatchObject({ merged: true, uncommitted: 0, safe: true })
      run("Uncommitted files", 1)
      expect(work(1)).toMatchObject({ merged: true, uncommitted: 3, safe: false })
    })

    it("fails the selected terminal's project's origin fetch for two hours", async () => {
      const { run, works } = setup([])
      const before = Date.now()
      run("Origin fetch failing", 1)
      const [failed] = await works.origins!(key(1).projectId)
      expect(failed).toMatchObject({
        repository: "storefront",
        said: "Could not resolve host: github.com",
      })
      const ago = before - failed!.since
      expect(ago).toBeGreaterThan(2 * 60 * 60_000 - 60_000)
      expect(ago).toBeLessThan(2 * 60 * 60_000 + 60_000)
    })
  })

  it("conflicts the selected work with main", () => {
    const { run, work } = setup([])
    run("Conflict with main", 1)
    expect(work(1)?.conflicts).toEqual([{ with: "main" }])
  })

  it("conflicts the selected work with another terminal's work, preferring one that has a work", () => {
    const { run, work, rootOf } = setup()
    // Runtime has no work; Checkout implementation, the first terminal with one, is its partner.
    run("Conflict with another work", 4)
    expect(work(4)!.conflicts).toEqual([
      { with: "work", root: rootOf(0), terminalId: key(0).terminalId },
    ])
    expect(work(0)!.conflicts).toContainEqual({
      with: "work",
      root: rootOf(4),
      terminalId: key(4).terminalId,
    })
    run("No conflicts", 4)
    expect(work(4)?.conflicts).toEqual([])
  })

  it("asks to select a terminal first for a conflict between works", () => {
    const { run, notes } = setup()
    run("Conflict with another work", undefined)
    expect(notes).toEqual(["Select a terminal first."])
  })

  it("empties the row when its work is merged, keeping the worktree", () => {
    const { run, work } = setup()
    run("Work merged", 0)
    expect(work(0)).toMatchObject({ files: [], added: 0, merged: true })
  })

  it("makes a worktree that differs from nothing, or one with changes", () => {
    const { run, work } = setup([])
    run("Worktree just made", 1)
    expect(work(1)).toMatchObject({ files: [], merged: false })
    run("Worktree with changes", 1)
    expect(work(1)!.files.length).toBeGreaterThan(0)
  })

  it("makes another worktree each time, counting each as made", () => {
    const { run, works } = setup([])
    expect(works.made.getSnapshot().size).toBe(0)
    run("New worktree", 1)
    run("New worktree", 1)
    expect([...works.made.getSnapshot().values()]).toEqual([2])
    const roots = works.state.getSnapshot().works.map((each) => each.root)
    expect(new Set(roots).size).toBe(2)
    for (const each of works.state.getSnapshot().works)
      expect(each).toMatchObject({ terminalId: key(1).terminalId, files: [], merged: false })
  })

  it("piles up merged worktrees, each safe to trash", () => {
    const { run, works } = setup([])
    run("60 merged worktrees", 1)
    const piled = works.state.getSnapshot().works
    expect(new Set(piled.map((each) => each.root)).size).toBe(60)
    for (const each of piled) expect(each).toMatchObject({ merged: true, safe: true })
  })

  it("leaves a worktree with commits main lacks, or whose owner is in History", () => {
    const { run, work, works } = setup([])
    run("Commits main lacks", 1)
    expect(work(1)).toMatchObject({ files: [], merged: false })
    run("Owner in History", 2)
    expect(
      works.state.getSnapshot().works.some((each) => each.terminalId?.startsWith("closed-")),
    ).toBe(true)
  })

  it("leaves a worktree with no owner, or with its owner working in it", () => {
    const { run, work, works } = setup([])
    run("Owner working in it", 1)
    expect(work(1)?.working).toBe(true)
    run("Owner done", 1)
    expect(work(1)?.working).toBe(false)
    run("No owner", 2)
    expect(work(2)).toBeUndefined()
    expect(works.state.getSnapshot().works.filter((each) => each.terminalId === null)).toHaveLength(
      1,
    )
  })

  it("arms a refusal of the next close, and closes every worktree of the project", async () => {
    const { run, works, work, rootOf } = setup()
    run("Refuse the next close", 0)
    await expect(works.close(rootOf(0), true)).rejects.toThrow(/git status/)
    run("Close every worktree", 0)
    expect(work(0)).toBeUndefined()
    expect(
      works.state.getSnapshot().works.filter((each) => each.projectId === "storefront"),
    ).toEqual([])
    // Other projects keep theirs.
    expect(works.state.getSnapshot().works.length).toBeGreaterThan(0)
  })

  it("slows the next close, so its row can be seen being trashed", async () => {
    vi.useFakeTimers()
    try {
      const { run, works, work, rootOf } = setup()
      run("Slow next close", 0)
      const closing = works.close(rootOf(0), true)
      await vi.advanceTimersByTimeAsync(3_900)
      expect(work(0)).toBeDefined()
      await vi.advanceTimersByTimeAsync(100)
      await expect(closing).resolves.toMatchObject({ closed: true })
      expect(work(0)).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it("holds the works back as not read yet for a moment, then gives them back", () => {
    vi.useFakeTimers()
    try {
      const { run, works } = setup()
      const before = works.state.getSnapshot().works
      run("Worktrees not read yet", undefined)
      expect(works.state.getSnapshot()).toEqual({ works: [], synced: false, reported: false })
      vi.advanceTimersByTime(2_000)
      // Again meanwhile: the same works come back, 3 s on.
      run("Worktrees not read yet", undefined)
      vi.advanceTimersByTime(2_000)
      expect(works.state.getSnapshot().reported).toBe(false)
      vi.advanceTimersByTime(1_000)
      expect(works.state.getSnapshot()).toEqual({ works: before, synced: true, reported: true })
    } finally {
      vi.useRealTimers()
    }
  })

  it("gives the selected terminal's work a home, and takes it away on a second run", () => {
    const { run, work } = setup([])
    run("Work with a home", 1)
    expect(work(1)).toMatchObject({ home: "JIRA-123" })
    run("Work with a home", 1)
    expect(work(1)!.home).toBeUndefined()
  })

  it("takes the selected terminal's worktree title away, and gives one on a second run", () => {
    const { run, work } = setup([])
    run("Untitled worktree", 1)
    expect(work(1)!.title).toBeUndefined()
    expect(work(1)).not.toHaveProperty("title")
    run("Untitled worktree", 1)
    expect(work(1)).toMatchObject({ title: "Checkout rounding fix" })
  })

  it("dates the selected terminal's last change a day and more back", () => {
    const { run, work } = setup([])
    const before = Date.now()
    run("Untouched a day", 1)
    expect(work(1)!.changedAt).toBeLessThanOrEqual(before - 24 * 60 * 60_000)
  })

  it("puts a spread of works in the session at once", () => {
    const { run, work, rootOf } = setup([])
    run("Every state in Worktrees", 0)
    expect(work(0)!.files.length).toBeGreaterThan(work(1)!.files.length)
    expect(work(2)?.conflicts).toEqual([{ with: "main" }])
    expect(work(3)?.conflicts).toEqual([
      { with: "work", root: rootOf(0), terminalId: key(0).terminalId },
    ])
  })
})

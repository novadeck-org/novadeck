import type { Backend } from "@novadeck/core/port"
import { unread } from "@novadeck/core/works"

import { demoTurns } from "./agents/turns"
import { createDemoBackend, plainDemo } from "./index"
import { showcaseDemo } from "./showcase/demo"
import { context, describe, expect, it } from "./test"
import { visitorDemo } from "./visitor"
import {
  babciaPlans,
  chirpPlans,
  launchPlans,
  showcasePlans,
  storefrontPlans,
  visitorPlans,
} from "./work-plans"
import {
  closeRefusal,
  createDemoWorks,
  isDemoWorks,
  planFile,
  safeOf,
  withWorks,
  worksFromPlans,
  type WorkPlan,
} from "./works"

const stateOf = (backend: Backend) => backend.works!.state.getSnapshot().works

const setups: readonly (readonly [string, () => Backend, readonly WorkPlan[]])[] = [
  ["plain", () => plainDemo("plain"), storefrontPlans],
  ["welcome", () => plainDemo("welcome"), storefrontPlans],
  ["agents", () => plainDemo("agents"), storefrontPlans],
  ["messages", () => plainDemo("messages"), storefrontPlans],
  ["inbox", () => plainDemo("inbox"), storefrontPlans],
  ["spec backend", () => createDemoBackend(), storefrontPlans],
  ["chirp", () => plainDemo("chirp"), chirpPlans],
  ["babcia", () => plainDemo("babcia"), babciaPlans],
  ["launch", () => plainDemo("launch"), launchPlans],
  ["showcase", () => showcaseDemo(), showcasePlans],
  ["visitor", () => visitorDemo({ ambient: false }), visitorPlans],
]

describe("the demo works' pull requests", () => {
  it("are in each state across the storefront's plans, and settable", () => {
    const works = createDemoWorks(worksFromPlans(plainDemo("plain").seed, storefrontPlans, 0))
    const states = works.state.getSnapshot().works.flatMap((work) => work.pullRequest?.state ?? [])
    expect(new Set(states)).toEqual(new Set(["draft", "open", "merged", "closed"]))
    const [first] = works.state.getSnapshot().works
    works.setPullRequest(first!.root, "closed")
    expect(works.ownedBy(first!.terminalId!)?.pullRequest).toMatchObject({ state: "closed" })
    works.setPullRequest(first!.root, undefined)
    expect(works.ownedBy(first!.terminalId!)?.pullRequest).toBeUndefined()
  })
})

describe("the demo's worktree seeds", () => {
  for (const [name, make, plans] of setups) {
    context(`in the ${name} demo`, () => {
      const backend = make()
      const works = stateOf(backend)
      const terminals = new Map(
        backend.seed.projects.flatMap((project) =>
          project.sessions.flatMap((session) =>
            session.terminals.map((terminal) => [terminal.id, project.id] as const),
          ),
        ),
      )

      it("has a work for every plan, of terminals and projects the seed holds, keyed by root", () => {
        expect(works).toHaveLength(plans.length)
        for (const work of works)
          if (work.terminalId !== null) expect(terminals.get(work.terminalId)).toBe(work.projectId)
        expect(new Set(works.map((work) => work.root)).size).toBe(works.length)
      })

      it("mixes unread works with read ones", () => {
        expect(works.some(unread)).toBe(true)
        expect(works.some((work) => !unread(work))).toBe(true)
      })

      it("lists the works of more than one project", () => {
        expect(new Set(works.map((work) => work.projectId)).size).toBeGreaterThan(1)
      })

      it("has a conflict with main and one between two works of a project", () => {
        expect(works.some((work) => work.conflicts.some((each) => each.with === "main"))).toBe(true)
        const roots = new Set(works.map((work) => work.root))
        const between = works.filter((work) =>
          work.conflicts.some((each) => each.with === "work" && roots.has(each.root)),
        )
        expect(between.length).toBeGreaterThanOrEqual(2)
        for (const work of between)
          for (const each of work.conflicts)
            if (each.with === "work")
              expect(works.find((other) => other.root === each.root)?.projectId).toBe(
                work.projectId,
              )
      })

      it("lists a conflicting file wherever a work conflicts", () => {
        for (const work of works.filter((each) => each.conflicts.length > 0))
          expect(work.files.some((file) => file.conflict)).toBe(true)
      })

      it("sums each work from its files", () => {
        for (const work of works) {
          expect(work.added).toBe(work.files.reduce((sum, file) => sum + file.added, 0))
          expect(work.unreadRemoved).toBe(
            work.files.reduce((sum, file) => sum + file.unreadRemoved, 0),
          )
        }
      })
    })
  }
})

describe("the storefront's worktrees", () => {
  const works = stateOf(plainDemo("plain")).filter((work) => work.projectId === "storefront")

  it("has one with no owner, one just made, one with changes and one its owner is working in", () => {
    expect(works.some((work) => work.terminalId === null && work.files.length > 0)).toBe(true)
    expect(works.some((work) => work.terminalId !== null && work.files.length === 0)).toBe(true)
    expect(works.some((work) => work.terminalId !== null && work.files.length > 0)).toBe(true)
    expect(works.some((work) => work.working)).toBe(true)
  })

  it("has one merged: no files, and not a worktree just made", () => {
    const merged = works.filter((work) => work.merged)
    expect(merged).toHaveLength(1)
    expect(merged[0]).toMatchObject({ files: [], added: 0 })
    expect(works.filter((work) => !work.merged && work.files.length === 0)).not.toHaveLength(0)
  })

  it("has some whose main was fetched a while ago and one it never was", () => {
    expect(works.some((work) => work.fetchedAt !== undefined)).toBe(true)
    expect(works.some((work) => work.fetchedAt === undefined)).toBe(true)
    for (const work of works)
      if (work.fetchedAt !== undefined) expect(work.fetchedAt).toBeLessThan(Date.now())
  })

  it("gives each a branch of its own, and a worktree of one owner is not another's", () => {
    expect(new Set(works.map((work) => work.branch)).size).toBe(works.length)
    const builds = works.filter((work) => work.branch?.startsWith("agent/build"))
    expect(builds).toHaveLength(3)
    expect(new Set(builds.map((work) => work.terminalId)).size).toBe(1)
  })
})

describe("the demo's works", () => {
  const { seed } = plainDemo("plain")

  const at = { projectId: "storefront", terminalId: "storefront-initial-02", root: "~/x" }

  it("reads a work when it is looked at, and only that one", () => {
    const works = createDemoWorks(worksFromPlans(seed, storefrontPlans, Date.now()))
    const [first, second] = works.state.getSnapshot().works
    works.look(first!.root)
    const after = works.state.getSnapshot().works
    expect(unread(after[0]!)).toBe(false)
    expect(unread(after[1]!)).toBe(unread(second!))
  })

  it("makes a work at a terminal's first change, and adds lines to one it has", () => {
    const works = createDemoWorks([])
    works.gain(at, 10)
    expect(works.state.getSnapshot().works).toMatchObject([
      { root: at.root, terminalId: at.terminalId, unreadAdded: 10 },
    ])
    works.gain(at, 5)
    expect(works.state.getSnapshot().works[0]).toMatchObject({ added: 15, unreadAdded: 15 })
  })

  it("counts a worktree as made when it is made, not when it changes or closes", async () => {
    const works = createDemoWorks([])
    const made = () => works.made.getSnapshot().get(at.projectId) ?? 0
    works.gain(at, 10)
    expect(made()).toBe(1)
    works.gain(at, 5)
    works.merge(at.root)
    expect(made()).toBe(1)
    works.makeAnother(at)
    works.makeAnother(at)
    expect(made()).toBe(3)
    await works.close(at.root, true)
    expect(made()).toBe(3)
  })

  it("brings a read work back with unread lines", () => {
    const works = createDemoWorks(
      worksFromPlans(
        seed,
        [
          {
            project: "storefront",
            terminal: "Build",
            minutesAgo: 5,
            files: [planFile("a.ts", 3, 1, { read: true })],
          },
        ],
        Date.now(),
      ),
    )
    const { root, terminalId } = works.state.getSnapshot().works[0]!
    expect(unread(works.state.getSnapshot().works[0]!)).toBe(false)
    works.gain({ ...at, terminalId: terminalId!, root }, 4)
    expect(unread(works.state.getSnapshot().works[0]!)).toBe(true)
  })

  it("conflicts with main and with another work, both ways, and settles", () => {
    const works = createDemoWorks([])
    const other = { ...at, terminalId: "storefront-initial-03", root: "~/y" }
    works.conflictWithMain(at)
    expect(works.state.getSnapshot().works[0]?.conflicts).toEqual([{ with: "main" }])
    works.conflictBetween(at, other)
    const [one, two] = works.state.getSnapshot().works
    expect(one?.conflicts).toContainEqual({
      with: "work",
      root: other.root,
      terminalId: other.terminalId,
    })
    expect(two?.conflicts).toEqual([{ with: "work", root: at.root, terminalId: at.terminalId }])
    works.settle(at.root)
    expect(works.state.getSnapshot().works[0]?.conflicts).toEqual([])
  })

  it("drops a work that is closed, and the conflicts with it", async () => {
    const works = createDemoWorks([])
    const other = { ...at, terminalId: "storefront-initial-03", root: "~/y" }
    works.conflictBetween(at, other)
    await works.close(at.root, true)
    expect(works.state.getSnapshot().works).toMatchObject([
      { terminalId: other.terminalId, conflicts: [] },
    ])
  })

  it("keeps a merged work as a worktree with no files, marked merged", () => {
    const works = createDemoWorks([])
    works.gain(at, 10)
    works.merge(at.root)
    expect(works.state.getSnapshot().works).toMatchObject([
      { root: at.root, files: [], added: 0, conflicts: [], merged: true },
    ])
  })

  it("is no longer merged once it changes a file again", () => {
    const works = createDemoWorks([])
    works.gain(at, 10)
    works.merge(at.root)
    works.gain(at, 4)
    expect(works.state.getSnapshot().works[0]).toMatchObject({ merged: false, added: 4 })
  })

  it("makes a worktree just made that is not merged, and one with commits main lacks, which is no more", () => {
    const works = createDemoWorks([])
    works.openClean(at)
    expect(works.state.getSnapshot().works[0]).toMatchObject({ files: [], merged: false })
    works.commitsMainLacks(at, 2)
    expect(works.state.getSnapshot().works[0]).toMatchObject({
      files: [],
      merged: false,
      unpushed: 2,
      safe: false,
    })
  })

  it("refuses a close that would lose changes unless forced, and says what it kept", async () => {
    const works = createDemoWorks([])
    works.gain(at, 10)
    expect(await works.close(at.root)).toEqual({ closed: false, holds: "1 changed file" })
    expect(works.state.getSnapshot().works).toHaveLength(1)
    expect(await works.close(at.root, true)).toMatchObject({
      closed: true,
      kept: expect.stringContaining("refs/novadeck/kept/"),
      branchDeleted: false,
    })
    expect(works.state.getSnapshot().works).toEqual([])
  })

  it("closes a worktree that differs from nothing without a question", async () => {
    const works = createDemoWorks([])
    works.openClean(at)
    expect(await works.close(at.root)).toEqual({ closed: true, branchDeleted: true })
    expect(works.state.getSnapshot().works).toEqual([])
  })

  it("tells which worktrees a closed terminal leaves, and trashes those too when told to", async () => {
    const works = createDemoWorks([])
    works.openClean(at)
    expect(await works.leaving!("p", [at.terminalId])).toEqual([])
    works.gain(at, 10)
    expect(await works.leaving!("p", [at.terminalId])).toMatchObject([
      { root: at.root, terminalId: at.terminalId, holds: "1 uncommitted file" },
    ])
    works.closed(at.terminalId)
    expect(works.state.getSnapshot().works).toHaveLength(1)
    await works.answerLeaving!("p", await works.leaving!("p", [at.terminalId]), true)
    works.closed(at.terminalId)
    expect(works.state.getSnapshot().works).toEqual([])
  })

  it("refuses to close one its owner's agent is working in, and one the panel armed a refusal for", async () => {
    const works = createDemoWorks([])
    works.gain(at, 10)
    works.setWorking(at.terminalId, true)
    await expect(works.close(at.root, true)).rejects.toThrow(/working in that worktree/)
    works.setWorking(at.terminalId, false)
    works.refuseNextClose()
    await expect(works.close(at.root, true)).rejects.toThrow(closeRefusal)
    // Only the next.
    await expect(works.close(at.root, true)).resolves.toBeDefined()
  })

  it("leaves a worktree with no owner that shows on the bar it is asked for", async () => {
    const works = createDemoWorks([], { show: async (work, on) => `${work.root}@${on}` })
    works.gain(at)
    works.orphan(at.root)
    expect(works.state.getSnapshot().works[0]).toMatchObject({ terminalId: null })
    await expect(works.show(at.root, "t9")).resolves.toBe(`${at.root}@t9`)
    await expect(works.show(at.root)).resolves.toBeNull()
  })

  it("holds commits main lacks in a worktree with no changed files, until merged, which is safe", async () => {
    const works = createDemoWorks([])
    works.commitsMainLacks(at, 2)
    expect(works.state.getSnapshot().works[0]).toMatchObject({ files: [] })
    expect(await works.close(at.root)).toEqual({
      closed: false,
      holds: "2 commits the main branch doesn't have",
    })
    works.merge(at.root)
    expect(await works.close(at.root)).toEqual({ closed: true, branchDeleted: true })
  })

  it("leaves a worktree whose owner is closed, which shows on the terminal asked for", async () => {
    const works = createDemoWorks([], { show: async (work, on) => `${work.root}@${on}` })
    works.gain(at)
    works.ownerClosed(at.root)
    expect(works.state.getSnapshot().works[0]?.terminalId).toMatch(/^closed-/)
    await expect(works.show(at.root, "t9")).resolves.toBe(`${at.root}@t9`)
  })

  it("empties a project's worktrees", () => {
    const works = createDemoWorks([])
    works.gain(at)
    works.removeAll(at.projectId)
    expect(works.state.getSnapshot().works).toEqual([])
  })

  it("is always synced, watching it is free, and spreading files marks the work truncated", () => {
    const works = createDemoWorks([])
    expect(works.state.getSnapshot().synced).toBe(true)
    expect(() => works.watch()()).not.toThrow()
    works.spread(at, 9)
    expect(works.state.getSnapshot()).toMatchObject({
      synced: true,
      works: [{ truncated: true }],
    })
  })

  it("resolves a show to null where the demo has no pane to show it in", async () => {
    const works = createDemoWorks([])
    works.gain(at)
    await expect(works.show(at.root)).resolves.toBeNull()
    expect(isDemoWorks(works)).toBe(true)
  })
})

describe("the showcase's worktrees", () => {
  it("shows a work as a changes item on its terminal's bar", async () => {
    const backend = showcaseDemo()
    const work = stateOf(backend).find((each) => unread(each))!
    const reported: unknown[] = []
    backend.start?.({ dispatch: (actions: unknown[]) => reported.push(...actions) } as never)
    backend.commit(
      {
        activeProjectId: "studio",
        projects: backend.seed.projects.map((project) => ({
          id: project.id,
          directory: project.directory,
          history: project.sessions.map((session) => ({
            id: session.id,
            state: { roster: { terminals: session.terminals } },
          })),
        })),
      } as never,
      [],
    )
    const id = await backend.works!.show(work.root)
    expect(id).toBe(`work-${work.root.replace(/[^A-Za-z0-9]+/g, "-")}`)
    expect(reported).toContainEqual(
      expect.objectContaining({
        type: "item/upsert",
        item: expect.objectContaining({ kind: "changes" }),
      }),
    )
  })
})

describe("a demo agent's turn", () => {
  const started = () => {
    const turns = demoTurns()
    const backend = withWorks(plainDemo("plain"), { turns, plans: storefrontPlans })
    const [project] = backend.seed.projects
    const session = project!.sessions[0]!
    const key = (name: string) => {
      const terminal = session.terminals.find((each) => each.name === name)!
      return {
        terminal,
        key: { projectId: project!.id, workspaceSessionId: session.id, terminalId: terminal.id },
      }
    }
    return { turns, backend, key }
  }

  it("adds unread lines to the first work it owns as it starts, once per turn, and holds it busy", () => {
    const { turns, backend, key } = started()
    const { terminal, key: at } = key("Tests")
    const before = stateOf(backend).find((work) => work.terminalId === terminal.id)!
    turns.work(at, terminal)
    turns.work(at, terminal)
    const after = stateOf(backend).find((work) => work.root === before.root)!
    expect(after.unreadAdded - before.unreadAdded).toBe(14)
    expect(after.working).toBe(true)
  })

  it("makes no worktree for an agent that owns none", () => {
    const { turns, backend, key } = started()
    const { terminal, key: at } = key("Dev server")
    const before = stateOf(backend).length
    turns.work(at, terminal)
    expect(stateOf(backend)).toHaveLength(before)
  })
})

describe("what the demo's works hold, and whether closing them is safe", () => {
  const { seed } = plainDemo("plain")
  const works = worksFromPlans(seed, storefrontPlans, Date.now())
  const ci = (state: string) => works.find((work) => work.pullRequest?.ci === state)

  it("shows every CI standing, a draft with none among them", () => {
    expect(ci("failing")?.pullRequest?.state).toBe("open")
    expect(ci("running")?.pullRequest?.state).toBe("open")
    expect(ci("passed")?.pullRequest?.state).toBe("open")
    expect(ci("none")?.pullRequest?.state).toBe("draft")
  })

  it("gives checks to open pull requests only", () => {
    for (const work of works) {
      const pull = work.pullRequest
      if (pull === undefined) continue
      expect("ci" in pull, `#${pull.number}`).toBe(pull.state === "open" || pull.state === "draft")
    }
  })

  it("has a merged work that is safe, a closed one that is safe, and a merged one holding uncommitted files that is not", () => {
    const safe = works.filter((work) => work.safe)
    expect(safe.map((work) => work.pullRequest?.state).toSorted()).toEqual(["closed", "merged"])
    expect(works.find((work) => work.merged && work.uncommitted === 2)).toMatchObject({
      safe: false,
    })
  })

  it("is never safe while its pull request is open, and says it by the runner's rule", () => {
    for (const work of works) expect(work.safe, work.branch ?? "").toBe(safeOf(work))
    expect(works.filter((work) => work.pullRequest?.state === "open" && work.safe)).toEqual([])
    expect(safeOf({ merged: true, uncommitted: 0, unpushed: 4, pullRequest: undefined })).toBe(true)
    expect(
      safeOf({
        merged: false,
        uncommitted: 0,
        unpushed: 1,
        pullRequest: { state: "closed" } as never,
      }),
    ).toBe(false)
  })

  it("closes a safe work unforced without asking, and keeps a closed pull request's branch", async () => {
    const demo = createDemoWorks(works)
    const closed = works.find((work) => work.pullRequest?.state === "closed")!
    expect(await demo.close(closed.root)).toEqual({ closed: true, branchDeleted: false })
    const merged = works.find((work) => work.safe && work.merged)!
    expect(await demo.close(merged.root)).toEqual({ closed: true, branchDeleted: true })
  })

  it("moves with its checks, uncommitted files and unpushed commits as the debug panel sets them", () => {
    const merged = works.find((work) => work.safe && work.merged)!
    // Alone, as the panel acts on a terminal's first worktree.
    const demo = createDemoWorks([merged])
    const held = () => demo.state.getSnapshot().works.find((work) => work.root === merged.root)
    const at = { projectId: "storefront", terminalId: merged.terminalId!, root: merged.root }
    demo.setUncommitted(at, 3)
    expect(held()).toMatchObject({
      uncommitted: 3,
      safe: false,
    })
    demo.setUncommitted(at, 0)
    expect(held()).toMatchObject({ safe: true })
    demo.setUnpushed(at, 2)
    expect(held()).toMatchObject({ unpushed: 2, safe: true })
    demo.setCi(at.root, "failing")
    expect(held()).toMatchObject({
      pullRequest: { state: "open", ci: "failing" },
      safe: false,
    })
  })

  it("fetches origin at once, moving its project's fetch time to now", async () => {
    const now = 5_000_000
    const demo = createDemoWorks(works, { now: () => now })
    await demo.fetch?.("storefront")
    expect(demo.worksOf("storefront").every((work) => work.fetchedAt === now)).toBe(true)
  })

  it("tells a project's origin failing until the person's fetch reaches it", async () => {
    const now = 5_000_000
    const demo = createDemoWorks(works, { now: () => now })
    expect(await demo.origins?.("storefront")).toEqual([])
    demo.failOrigin("storefront", "storefront", 120, "Could not resolve host: github.com")
    expect(await demo.origins?.("storefront")).toEqual([
      {
        repository: "storefront",
        said: "Could not resolve host: github.com",
        since: now - 120 * 60_000,
      },
    ])
    expect(await demo.origins?.("other")).toEqual([])
    await demo.fetch?.("storefront")
    expect(await demo.origins?.("storefront")).toEqual([])
  })
})

import { agentContext } from "@novadeck/core/agents/steps"
import { groupItems } from "@novadeck/core/conversation/turns"
import type { InboxEntry } from "@novadeck/core/inbox"
import { planItemOf } from "@novadeck/core/inbox/plan"
import type { ItemContent } from "@novadeck/core/items"
import { orderedTiles } from "@novadeck/core/roster"
import { workspaceFromSeed } from "@novadeck/core/seed"
import { activeSession } from "@novadeck/core/state"
import { createWorkspaceStore } from "@novadeck/core/store"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { answerMs, answeredMs, createDemoChat } from "../agents/chat"
import { demoTurns } from "../agents/turns"
import { demoHandle } from "../handles"
import { isDemoInbox } from "../inbox"
import { isDemoMessages } from "../messages"
import { demoTerminalId } from "../samples"
import { createDemo } from "../variants"
import { createLaunch, launch, launchCuesOf, launchTranscripts, tableReply } from "./launch"
import { launchFiles } from "./launch-files"

const shop = { projectId: "northwind", workspaceSessionId: "initial" }
const key = (number: number) => ({ ...shop, terminalId: demoTerminalId(shop, number) })

// The launch demo, opened on the Canvas as its video shows it, its Inbox bound to the
// workspace, as the app binds it.
const open = () => {
  const turns = demoTurns()
  const backend = createDemo("launch", undefined, turns)
  const store = createWorkspaceStore(
    workspaceFromSeed(backend.seed, { view: "canvas", windowedView: "canvas", now: 0 }),
    backend.commit,
  )
  backend.commit(store.getSnapshot(), [])
  backend.start!({ dispatch: (actions) => store.transact(actions as never), open: () => {} })
  const inbox = backend.inbox
  if (!isDemoInbox(inbox)) throw new Error("the launch demo has the demo's Inbox")
  inbox.bind!({ workspace: store })
  const cues = launchCuesOf(backend)!
  const terminals = () => activeSession(store.getSnapshot())!.state.roster.terminals
  const agent = (number: number) => {
    const found = terminals().find((each) => each.id === key(number).terminalId)
    return found?.state === "running" ? found.agent : undefined
  }
  // What is still open; the rows that resolved stay beside them, as the Inbox's history.
  const rows = (): readonly InboxEntry[] =>
    inbox.state.getSnapshot().items.filter((each) => !each.settled)
  return { backend, store, inbox, cues, terminals, agent, rows, turns }
}

describe("the launch demo", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("opens on the storefront's project, eight agents of all five harnesses at work, and a second project", () => {
    const { backend } = open()
    const [first, second] = backend.seed.projects
    expect(first?.id).toBe("northwind")
    expect(second?.id).toBe("northwind-docs")
    const terminals = first!.sessions[0]!.terminals
    expect(terminals).toHaveLength(8)
    // The two no cue acts on are left off the deck, and the cues' agents are all on it.
    for (const number of [3, 6])
      expect(terminals.map((terminal) => terminal.id)).not.toContain(key(number).terminalId)
    // (the teammates, 11 to 13, come when the lead opens them)
    for (const number of Object.values(launch).filter((each) => each <= 10))
      expect(terminals.map((terminal) => terminal.id)).toContain(key(number).terminalId)
    expect(new Set(terminals.map((terminal) => terminal.process))).toEqual(
      new Set(["claude", "codex", "agy", "opencode", "pi"]),
    )
    for (const project of backend.seed.projects)
      for (const terminal of project.sessions[0]!.terminals)
        expect(terminal).toMatchObject({ state: "running", agent: { working: true } })
    expect(first!.sessions[0]!.canvasLayout?.geometry).toBeDefined()
  })

  it("opens the storefront's screens on their own work, and leaves the other project's to the demo", () => {
    const { backend } = open()
    const { introOf } = createLaunch(demoTurns(), 0)
    const [mine, other] = backend.seed.projects
    const at = (project: typeof mine, number: number) => ({
      projectId: project!.id,
      workspaceSessionId: "initial",
      terminalId: project!.sessions[0]!.terminals[number - 1]!.id,
    })
    expect(introOf(mine!.sessions[0]!.terminals[0]!, at(mine, 1))).toBeDefined()
    expect(introOf(other!.sessions[0]!.terminals[0]!, at(other, 1))).toBeUndefined()
  })

  it("has the agents at work print more as it goes, and the ones that ended or ask stop", async () => {
    const launched = createLaunch(demoTurns(), 0)
    // The demo's own Backend is not needed: only what the launch wraps, its commit and start.
    const under = launched.under({
      commit: () => {},
      start: () => () => {},
    } as never)
    const workspace = workspaceFromSeed(under.seed, {
      view: "canvas",
      windowedView: "canvas",
      now: 0,
    })
    const commit = (agent: (number: number) => object) =>
      under.commit(
        {
          ...workspace,
          projects: workspace.projects.map((project) => ({
            ...project,
            history: project.history.map((each) => ({
              ...each,
              state: {
                ...each.state,
                roster: {
                  ...each.state.roster,
                  terminals: each.state.roster.terminals.map((terminal) => ({
                    ...terminal,
                    agent: agent(Number(terminal.id.slice(-2))),
                  })),
                },
              },
            })),
          })),
        } as never,
        [],
      )
    commit(() => ({ working: true }))
    const stop = under.start!({ dispatch: () => {}, open: () => {} })
    const terminal = (number: number) =>
      under.seed.projects[0]!.sessions[0]!.terminals.find(
        (each) => each.id === key(number).terminalId,
      )!
    const screen = (number: number): string => {
      const blocks = launched.introOf(terminal(number), key(number))!.getSnapshot()
      return blocks
        .flatMap((block) => block(80))
        .map((line) => line.map((part) => part.text).join(""))
        .join("\n")
    }
    const cart = screen(launch.question)
    const server = screen(launch.shows)
    await vi.advanceTimersByTimeAsync(3100)
    // A count climbs in place; a log grows by lines.
    expect(screen(launch.question)).not.toBe(cart)
    expect(screen(launch.question)).toContain("Built 18 of 96 routes")
    expect(screen(launch.shows).length).toBeGreaterThan(server.length)
    // One that waits on the person, or ended its turn, prints no more.
    commit((number) => (number === launch.question ? { working: false } : { working: true }))
    const held = screen(launch.question)
    await vi.advanceTimersByTimeAsync(3100)
    expect(screen(launch.question)).toBe(held)
    // Back at work after its question, it prints no more under it, while the others go on.
    commit(() => ({ working: true }))
    launchCuesOf(launched.over(under))!.question()
    const asked = screen(launch.question)
    const going = screen(launch.shows)
    await vi.advanceTimersByTimeAsync(3100)
    expect(screen(launch.question)).toBe(asked)
    expect(screen(launch.shows)).not.toBe(going)
    // Nothing ticks once the demo stops.
    stop()
    const stopped = screen(launch.shows)
    await vi.advanceTimersByTimeAsync(3100)
    expect(screen(launch.shows)).toBe(stopped)
  })

  it("stops the table's agent's count once it wrote its table, as a command's output stays above", async () => {
    const launched = createLaunch(demoTurns(), 0)
    const under = launched.under({ commit: () => {}, start: () => () => {} } as never)
    const workspace = workspaceFromSeed(under.seed, { view: "grid", windowedView: "grid", now: 0 })
    under.commit(workspace, [])
    const stop = under.start!({ dispatch: () => {}, open: () => {} })
    const terminal = under.seed.projects[0]!.sessions[0]!.terminals.find(
      (each) => each.id === key(launch.table).terminalId,
    )!
    const screen = (): string =>
      launched
        .introOf(terminal, key(launch.table))!
        .getSnapshot()
        .flatMap((block) => block(114))
        .map((line) => line.map((part) => part.text).join(""))
        .join("\n")
    const before = screen()
    await vi.advanceTimersByTimeAsync(1600)
    expect(screen()).not.toBe(before)
    launchCuesOf(launched.over(under))!.table()
    await vi.advanceTimersByTimeAsync(400)
    const written = screen()
    await vi.advanceTimersByTimeAsync(3100)
    expect(screen()).toBe(written)
    stop()
  })

  it("shows a spread of states: one agent asking, one failed, one done, the rest working", async () => {
    const { cues, agent, rows } = open()
    cues.states()
    await vi.advanceTimersByTimeAsync(500)
    expect(agent(launch.permission)?.attention).toMatchObject({ kind: "permission" })
    expect(agent(launch.failing)).toMatchObject({
      working: false,
      lastTurn: { outcome: "failed", error: "stream disconnected" },
    })
    expect(agent(launch.finishes)).toMatchObject({
      working: false,
      reported: true,
      lastTurn: { outcome: "completed" },
    })
    expect(agent(1)).toMatchObject({ working: true })
    expect(rows().map((row) => row.kind)).toEqual(expect.arrayContaining(["request", "trouble"]))
  })

  it("raises three asks one at a time, and all at once, so the Inbox waits on three", () => {
    const { cues, rows } = open()
    expect(rows()).toEqual([])
    cues.permission()
    expect(rows()).toHaveLength(1)
    cues.plan()
    cues.question()
    const byTitle = Object.fromEntries(rows().map((row) => [row.source.title, row]))
    expect(byTitle["Checkout tests"]).toMatchObject({
      request: { kind: "permission", subject: "pnpm test:e2e --filter checkout" },
    })
    expect(byTitle["Order emails"]).toMatchObject({ request: { kind: "plan" } })
    const question = byTitle["Cart drawer"]
    if (question?.kind !== "request" || question.request.dialog?.type !== "questions")
      throw new Error("a question")
    expect(question.request.dialog.questions[0]!.options[0]!.label).toMatch(/\(Recommended\)$/)
    // Ringing them again asks nothing more.
    cues.asks()
    expect(rows()).toHaveLength(3)
    expect(rows().filter((row) => !("settled" in row && row.settled))).toHaveLength(3)
  })

  it("sends each agent back to work when its ask is answered", async () => {
    const { cues, inbox, rows, agent } = open()
    cues.asks()
    for (const row of rows()) {
      if (
        row.kind !== "request" ||
        !row.request.dialog ||
        row.request.dialog.type === "raw" ||
        row.request.dialog.type === "newer"
      )
        throw new Error("a request")
      const { dialog } = row.request
      const answer =
        dialog.type === "questions"
          ? {
              type: "questions" as const,
              dialog: dialog.id,
              answers: [{ question: dialog.questions[0]!.question, options: ["account"] }],
            }
          : { type: "choice" as const, dialog: dialog.id, option: "1" }
      inbox.answer(row.id, { kind: "request", answer })
      // eslint-disable-next-line no-await-in-loop -- Each answer waits for the one before.
      await vi.advanceTimersByTimeAsync(answerMs + answeredMs + 1500)
    }
    await vi.advanceTimersByTimeAsync(10_000)
    expect(rows()).toEqual([])
    for (const number of [launch.permission, launch.plan, launch.question])
      expect(agent(number)).toMatchObject({ working: true })
  })

  it("has a Codex agent ask in Codex's words, and report done once its tests are allowed", async () => {
    const { cues, inbox, rows, agent } = open()
    cues.command()
    cues.command()
    expect(rows()).toHaveLength(1)
    const [row] = rows()
    if (row?.kind !== "request" || row.request.dialog?.type !== "choices")
      throw new Error("a command to allow")
    expect(row.source.title).toBe("Search index")
    expect(row.request).toMatchObject({ kind: "permission", subject: "pnpm test --filter search" })
    expect(row.request.dialog).toMatchObject({
      title: "Would you like to run the following command?",
      options: [
        { label: "Yes, proceed" },
        {
          label:
            "Yes, and don't ask again for commands that start with `pnpm test --filter search`",
        },
        { label: "No, and tell Codex what to do differently", text: "prompt" },
      ],
    })
    inbox.answer(row.id, {
      kind: "request",
      answer: { type: "choice", dialog: row.request.dialog.id, option: "1" },
    })
    await vi.advanceTimersByTimeAsync(answerMs + answeredMs + 1000)
    expect(agent(launch.command)).toMatchObject({ working: true })
    await vi.advanceTimersByTimeAsync(2000)
    expect(agent(launch.command)).toMatchObject({ working: false, reported: true })
    expect(rows()).toMatchObject([{ kind: "update", source: { title: "Search index" } }])
  })

  it("leaves the Codex agent waiting when told no, and at work when told what to do instead", async () => {
    for (const text of [undefined, "Run only the tag filter tests."]) {
      const { cues, inbox, rows, agent } = open()
      cues.command()
      const [row] = rows()
      if (row?.kind !== "request" || row.request.dialog?.type !== "choices")
        throw new Error("a command to allow")
      inbox.answer(row.id, {
        kind: "request",
        answer: {
          type: "choice",
          dialog: row.request.dialog.id,
          option: "3",
          ...(text ? { text } : {}),
        },
      })
      // eslint-disable-next-line no-await-in-loop -- One answer at a time.
      await vi.advanceTimersByTimeAsync(answerMs + answeredMs + 5000)
      expect(agent(launch.command)).toMatchObject({ working: text !== undefined })
      expect(agent(launch.command)?.reported).toBeUndefined()
      expect(rows().filter((each) => each.kind === "update")).toEqual([])
    }
  })

  it("has an Antigravity agent show its implementation plan and ask to approve it, in Antigravity's words", () => {
    const { cues, rows, store, agent } = open()
    cues.agyPlan()
    cues.agyPlan()
    expect(rows()).toHaveLength(1)
    const [row] = rows()
    if (row?.kind !== "request" || row.request.dialog?.type !== "choices")
      throw new Error("a plan to approve")
    expect(row.source.title).toBe("Inventory sync")
    expect(row.request).toMatchObject({ kind: "plan", tool: "artifact" })
    // As harnesses/agy's plan-dialog.ts builds it from its footer.
    expect(row.request.dialog).toMatchObject({
      title: "1 artifact to review",
      detail: null,
      options: [
        { id: "approve", label: "Approve", text: null },
        { id: "reject", label: "Reject", text: null },
        { id: "feedback", label: "Tell it what to change", text: "field" },
      ],
    })
    // Its plan is the artifact it wrote, on its bar, where the Inbox sheet finds it.
    const { items } = activeSession(store.getSnapshot())!.state
    expect(items).toMatchObject([
      {
        kind: "plan",
        name: "Stock sync",
        path: expect.stringMatching(
          /\/\.gemini\/antigravity-cli\/brain\/[^/]+\/implementation_plan\.md$/,
        ),
        holder: { terminalId: key(launch.agyPlan).terminalId },
        from: { terminalId: key(launch.agyPlan).terminalId },
        plan: { agent: "Antigravity", role: "root", source: "file" },
      },
    ])
    expect(planItemOf(items, row, Date.now())).toMatchObject({ state: "found" })
    expect(agent(launch.agyPlan)).toMatchObject({ attention: { kind: "plan" } })
    // The window stays shut, and its pane waits to be opened: the person answers from the Inbox.
    const { bars, waiting } = activeSession(store.getSnapshot())!.state
    expect(bars[key(launch.agyPlan).terminalId]).toMatchObject({ open: false })
    expect(waiting).toHaveLength(1)
  })

  it("takes what the person answers Antigravity's plan with as its next request, and goes on", async () => {
    for (const [option, text] of [
      ["approve", undefined],
      ["reject", undefined],
      ["feedback", "Do it in one pass."],
    ] as const) {
      const { cues, inbox, rows, agent } = open()
      cues.agyPlan()
      const [row] = rows()
      if (row?.kind !== "request" || row.request.dialog?.type !== "choices")
        throw new Error("a plan to approve")
      inbox.answer(row.id, {
        kind: "request",
        answer: {
          type: "choice",
          dialog: row.request.dialog.id,
          option,
          ...(text ? { text } : {}),
        },
      })
      // eslint-disable-next-line no-await-in-loop -- One answer at a time.
      await vi.advanceTimersByTimeAsync(answerMs + answeredMs + 3000)
      expect(agent(launch.agyPlan)).toMatchObject({ working: true })
      expect(agent(launch.agyPlan)?.attention).toBeUndefined()
      expect(
        rows().filter((each) => each.kind === "request" && !("settled" in each && each.settled)),
      ).toEqual([])
    }
  })

  it("refuses Antigravity's plan words with approve, and none with the third option", async () => {
    const { cues, inbox, rows } = open()
    cues.agyPlan()
    const [row] = rows()
    if (row?.kind !== "request" || row.request.dialog?.type !== "choices")
      throw new Error("a plan to approve")
    const dialog = row.request.dialog.id
    for (const [option, text] of [
      ["approve", "Go."],
      ["feedback", undefined],
    ] as const)
      expect(() =>
        inbox.answer(row.id, {
          kind: "request",
          answer: { type: "choice", dialog, option, ...(text ? { text } : {}) },
        }),
      ).not.toThrow()
    await vi.advanceTimersByTimeAsync(answerMs + answeredMs + 3000)
    expect(
      rows().some((each) => each.kind === "request" && !("settled" in each && each.settled)),
    ).toBe(true)
  })

  it("lets the Claude Code question, the Codex command and the Antigravity plan all be asked, in any order", () => {
    for (const order of [
      ["question", "command", "agyPlan"],
      ["agyPlan", "question", "command"],
      ["command", "agyPlan", "question"],
    ] as const) {
      const { cues, rows } = open()
      for (const cue of order) cues[cue]()
      expect(
        rows()
          .map((row) => row.source.title)
          .toSorted(),
      ).toEqual(["Cart drawer", "Inventory sync", "Search index"])
    }
  })

  it("asks the Codex agent for no review once it asked to run its tests, nor the reverse", () => {
    const first = open()
    first.cues.command()
    first.cues.askReview()
    expect(first.rows()).toHaveLength(1)
    expect(first.agent(launch.reviews)).toMatchObject({ working: true })
    const second = open()
    second.cues.askReview()
    second.cues.command()
    expect(second.rows()).toEqual([])
  })

  it("opens with a spread of pull requests, and plants the teammates' worktrees under the lead's with 5a", () => {
    const { backend, cues } = open()
    const works = backend.works!
    const pulls = () =>
      Object.fromEntries(
        works.state
          .getSnapshot()
          .works.filter((work) => work.pullRequest)
          .map((work) => [work.title, `${work.pullRequest!.state} ${work.pullRequest!.ci}`]),
      )
    expect(pulls()).toEqual({
      "Cart drawer": "open passed",
      "Order status page": "draft running",
      "Stripe webhooks": "open failing",
      "Search index": "open running",
      "Orders API": "open passed",
    })
    expect(works.state.getSnapshot().works.some((work) => work.home)).toBe(false)
    // 9a before the teammates: only the check passes.
    cues.checksPass()
    expect(pulls()["Search index"]).toBe("open passed")
    expect(works.state.getSnapshot().works.some((work) => work.home)).toBe(false)
  })

  it("has the teammates' worktrees head to the lead's branch, one opening its pull request with 9a", () => {
    const { backend, cues } = open()
    cues.teammates()
    const all = backend.works!.state.getSnapshot().works
    const lead = all.find((work) => work.title === "Orders API")!
    const team = all.filter((work) => work.home !== undefined)
    expect(team.map((work) => work.title)).toEqual([
      "Pricing endpoint",
      "Stock endpoint",
      "Cart endpoint",
    ])
    for (const work of team) expect(work.home).toBe(lead.branch)
    expect(team.map((work) => work.pullRequest?.base)).toEqual([
      lead.branch,
      lead.branch,
      undefined,
    ])
    cues.checksPass()
    cues.checksPass()
    const after = backend.works!.state.getSnapshot().works.find((w) => w.title === "Cart endpoint")
    expect(after?.pullRequest).toMatchObject({ number: 243, state: "open", base: lead.branch })
  })

  it("offers no Files panel unless asked, and then has the working agents write only on 9b", async () => {
    expect(open().backend.files).toBeUndefined()
    launchFiles.on = true
    try {
      const { backend, cues } = open()
      const files = backend.files!
      const project = () => files.state.getSnapshot().projects["northwind"]!
      expect(Object.keys(project().writing)).toEqual([])
      // The tree is northwind's, with what the agents changed so far marked.
      const listing = await files.list("northwind", "src/components")
      expect(listing.entries.map((entry) => entry.name)).toContain("CartDrawer.tsx")
      cues.writeFiles()
      expect(Object.keys(project().writing).length).toBeGreaterThan(3)
      // A few seconds on, the tree changed: an agent wrote another file or made a new one.
      const before = JSON.stringify(project().changes)
      vi.advanceTimersByTime(30_000)
      expect(JSON.stringify(project().changes)).not.toBe(before)
    } finally {
      launchFiles.on = false
    }
  })

  it("has the lead open three teammates its team wire draws to, and rest", () => {
    const { cues, terminals, agent, store } = open()
    cues.teammates()
    expect(terminals()).toHaveLength(11)
    const lead = terminals().find((each) => each.id === key(launch.lead).terminalId)!
    const teammates = terminals().slice(8)
    expect(teammates.map((each) => each.ledBy)).toEqual([lead.id, lead.id, lead.id])
    expect(new Set(teammates.map((each) => each.process))).toEqual(
      new Set(["codex", "agy", "claude"]),
    )
    const listed = orderedTiles(activeSession(store.getSnapshot())!.state.roster).map(
      (each) => each.id,
    )
    const below = listed.indexOf(lead.id) + 1
    expect(listed.slice(below, below + 3)).toEqual(teammates.map((each) => each.id))
    expect(agent(launch.lead)).toMatchObject({ working: false })
    cues.teammates()
    expect(terminals()).toHaveLength(11)
  })

  it("has a teammate ask what only its lead knows, and ask nothing before the teammates open", () => {
    const { cues, rows, terminals } = open()
    cues.teammateAsks()
    expect(rows()).toEqual([])
    cues.teammates()
    cues.teammateAsks()
    expect(rows()).toMatchObject([
      {
        kind: "ask",
        source: { title: "Cart endpoint" },
        ask: { shape: { type: "text" } },
      },
    ])
    expect(rows()[0]!.source.agent).toBe(
      terminals().find((each) => each.id === key(launch.asking).terminalId)?.process,
    )
  })

  // The messages between agents, in order, as (from, to, state, text).
  const exchange = (backend: ReturnType<typeof open>["backend"]) => {
    const { messages } = backend
    if (!isDemoMessages(messages)) throw new Error("the demo's messages")
    const seen = new Map<string, { from: string; to: string; state: string; text: string }>()
    for (const each of Object.values(messages.state.getSnapshot().terminals))
      for (const thread of each.threads)
        for (const { id, from, to, state, text } of thread.messages)
          if (from.kind === "agent" && to.kind === "agent")
            seen.set(id, { from: from.handle, to: to.handle, state, text })
    return [...seen.values()]
  }
  const lead = demoHandle(launch.lead)
  const asking = demoHandle(launch.asking)

  it("has one agent ask another for a review, and the reviewer answer, by message", async () => {
    const { backend, cues } = open()
    cues.askReview()
    cues.askReview()
    await vi.advanceTimersByTimeAsync(10_000)
    const asks = demoHandle(launch.reviews)
    const reviews = demoHandle(launch.reviewer)
    expect(exchange(backend).map(({ from, to, state }) => ({ from, to, state }))).toEqual([
      { from: asks, to: reviews, state: "delivered" },
      { from: reviews, to: asks, state: "delivered" },
    ])
  })

  it("wakes no one with the review once everyone finished, and sends no answer then", async () => {
    const { backend, cues, agent } = open()
    cues.askReview()
    // The ask has landed; the ripple runs before the reviewer answers.
    await vi.advanceTimersByTimeAsync(1000)
    cues.finishAll()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(exchange(backend)).toHaveLength(1)
    expect(agent(launch.reviews)).toMatchObject({ working: false })
    expect(agent(launch.reviewer)).toMatchObject({ working: false })
  })

  it("opens teammates its lead opened and briefed, on the doorbell's notice, not the person's words", async () => {
    const { backend, cues, terminals } = open()
    cues.teammates()
    const teammates = terminals().slice(8)
    const leadId = key(launch.lead).terminalId
    for (const each of teammates) expect(each).toMatchObject({ ledBy: leadId, openedBy: leadId })
    await vi.advanceTimersByTimeAsync(4000)
    expect(exchange(backend).map(({ from, to, text }) => ({ from, to, text }))).toEqual([
      { from: lead, to: demoHandle(11), text: "Serve prices from the API." },
      { from: lead, to: demoHandle(12), text: "Serve stock levels from the API." },
      { from: lead, to: demoHandle(13), text: "Keep the cart in the API." },
    ])
    // The conversation opens on the notice, so the sheet shows no other agent's words as the
    // person's.
    const first = await backend.conversations!.conversation(key(launch.asking)).getSnapshot()
    expect(first.items[0]).toMatchObject({
      role: "user",
      text: expect.stringContaining("<novadeck-doorbell from="),
    })
  })

  it("has a teammate ask the person and its lead at once; the lead answers first and the ask is withdrawn", async () => {
    const { backend, cues, rows, agent } = open()
    cues.teammates()
    cues.teammateAsks()
    expect(rows()).toMatchObject([
      { kind: "ask", source: { title: "Cart endpoint" }, ask: { shape: { type: "text" } } },
    ])
    expect(rows()[0]).not.toHaveProperty("settled")
    // The question reached the lead as a message too; the person types nothing.
    await vi.advanceTimersByTimeAsync(3000)
    expect(
      exchange(backend).find((each) => each.to === lead && each.from === asking),
    ).toMatchObject({ text: expect.stringContaining("Which API version") })
    expect(agent(launch.lead)).toMatchObject({ working: true })
    // Still open while the lead has not answered, which the video holds on for a while: no answer
    // before about 8 s.
    expect(rows()[0]).not.toHaveProperty("settled")
    await vi.advanceTimersByTimeAsync(4600)
    expect(rows()[0]).not.toHaveProperty("settled")
    expect(
      exchange(backend).filter(
        (each) =>
          each.from === lead && each.to === asking && each.text.startsWith("The storefront"),
      ),
    ).toEqual([])
    await vi.advanceTimersByTimeAsync(2600)
    expect(
      exchange(backend)
        .filter(
          (each) =>
            each.from === lead && each.to === asking && each.text.startsWith("The storefront"),
        )
        .map((each) => ({ state: each.state, text: each.text })),
    ).toEqual([
      { state: "delivered", text: "The storefront calls v2, on port 8787. v1 is retired." },
    ])
    // Its agent withdrew the ask, so the row leaves the Inbox.
    expect(rows()).toEqual([])
    expect(agent(launch.asking)).toMatchObject({ working: true })
  })

  it("holds the teammate and its lead through finishAll, and ends both once the exchange settles", async () => {
    const { backend, cues, agent, rows } = open()
    cues.teammates()
    cues.teammateAsks()
    cues.finishAll()
    await vi.advanceTimersByTimeAsync(3000)
    expect(agent(launch.asking)).not.toHaveProperty("lastTurn")
    expect(agent(launch.lead)).not.toHaveProperty("lastTurn")
    // The others ended, the other teammates reporting to their lead.
    expect(agent(1)).toMatchObject({ lastTurn: { outcome: "completed" } })
    // The lead answers, the ask is withdrawn, and both end.
    await vi.advanceTimersByTimeAsync(8000)
    expect(rows().find((row) => row.kind === "ask")).toBeUndefined()
    for (const number of [launch.asking, launch.lead])
      expect(agent(number)).toMatchObject({ working: false, lastTurn: { outcome: "completed" } })
    // The cart endpoint reported to its lead as it finished.
    expect(
      exchange(backend).filter(
        (each) => each.from === asking && each.to === lead && each.text.startsWith("Done."),
      ),
    ).toHaveLength(1)
  })

  it("ends the lead only after its teammates' reports reached it", async () => {
    const { backend, cues, agent } = open()
    cues.teammates()
    await vi.advanceTimersByTimeAsync(4000)
    cues.finishAll()
    const ended = (number: number) => agent(number)?.lastTurn !== undefined
    let steps = 0
    // What the teammates had done when the lead ended: all three, ahead of it.
    let before: boolean[] = []
    while (!ended(launch.lead) && steps++ < 100) {
      // eslint-disable-next-line no-await-in-loop -- Time moves on a little at a time.
      await vi.advanceTimersByTimeAsync(50)
      before = [11, 12, 13].map(ended)
    }
    expect(before).toEqual([true, true, true])
    expect(agent(launch.lead)).toMatchObject({ lastTurn: { outcome: "completed" } })
    const reports = exchange(backend).filter(
      (each) => each.to === lead && each.text.startsWith("Done."),
    )
    expect(reports).toHaveLength(3)
    expect(reports.every((each) => each.state === "delivered")).toBe(true)
  })

  it("has a teammate report done to the person and to its lead as a message, which rings the lead", async () => {
    const { backend, cues, agent, rows } = open()
    cues.teammateDone()
    expect(agent(launch.reports)).toBeUndefined()
    cues.teammates()
    cues.teammateDone()
    await vi.advanceTimersByTimeAsync(500)
    expect(agent(launch.reports)).toMatchObject({
      working: false,
      lastTurn: { outcome: "completed" },
    })
    await vi.advanceTimersByTimeAsync(4000)
    expect(
      exchange(backend).find(
        (each) => each.from === demoHandle(launch.reports) && each.to === lead,
      ),
    ).toMatchObject({
      state: "delivered",
      text: expect.stringContaining("pricing endpoint answers"),
    })
    // The lead read it and ended its turn, which settles it for the next ring.
    expect(agent(launch.lead)).toMatchObject({ working: false, lastTurn: { outcome: "completed" } })
    // And the report is its `done` too: a done mark and an Update entry.
    expect(agent(launch.reports)).toMatchObject({ reported: true })
    expect(rows()).toMatchObject([{ kind: "update", source: { title: "Pricing endpoint" } }])
  })

  it("does nothing twice, nor before it can, nor after everyone finished", async () => {
    const { cues, rows, terminals, store } = open()
    // Before the teammates are open.
    cues.teammateAsks()
    cues.teammateDone()
    expect(rows()).toEqual([])
    expect(terminals()).toHaveLength(8)
    cues.teammates()
    cues.teammates()
    expect(terminals()).toHaveLength(11)
    cues.teammateAsks()
    cues.teammateAsks()
    expect(rows()).toHaveLength(1)
    cues.show()
    cues.show()
    cues.showChanges()
    cues.showChanges()
    cues.showVariants()
    cues.showVariants()
    expect(activeSession(store.getSnapshot())!.state.items).toHaveLength(3)
    cues.fail()
    cues.fail()
    cues.finishOne()
    cues.finishOne()
    cues.teammateDone()
    cues.teammateDone()
    await vi.advanceTimersByTimeAsync(10_000)
    cues.finishAll()
    await vi.advanceTimersByTimeAsync(3000)
    // Cues after everyone finished start nobody's turn again.
    const before = rows().length
    cues.permission()
    cues.plan()
    cues.question()
    cues.fail()
    cues.finishOne()
    cues.teammateDone()
    await vi.advanceTimersByTimeAsync(3000)
    expect(rows()).toHaveLength(before)
    for (const each of terminals())
      expect(each).toMatchObject({ agent: { working: false, lastTurn: expect.anything() } })
  })

  it("has the cart drawer's agent write a table mid-turn within a second, and work on", async () => {
    const { backend, cues, agent } = open()
    const said = () =>
      backend
        .conversations!.conversation(key(launch.table))
        .getSnapshot()
        .items.filter((item) => item.role === "assistant" && item.text === tableReply)
    cues.table()
    await vi.advanceTimersByTimeAsync(400)
    expect(said()).toHaveLength(1)
    const { items } = backend.conversations!.conversation(key(launch.table)).getSnapshot()
    // The latest of its conversation, where the chat's view rests.
    expect(items.at(-1)).toMatchObject({ role: "assistant", kind: "text", text: tableReply })
    // Its turn goes on: no turn ended, nothing to read, and the chat's turn still running.
    expect(agent(launch.table)).toMatchObject({ working: true })
    expect(agent(launch.table)?.lastTurn).toBeUndefined()
    // Written once, however often it's pressed.
    cues.table()
    await vi.advanceTimersByTimeAsync(3000)
    expect(said()).toHaveLength(1)
    expect(agent(launch.table)).toMatchObject({ working: true })
    // At work still, it asks its question when 4c comes.
    cues.question()
    expect(agent(launch.question)?.attention).toMatchObject({ kind: "question" })
  })

  it("writes no table once its agent asked its question, nor after everyone finished", async () => {
    const questioned = open()
    questioned.cues.question()
    questioned.cues.table()
    await vi.advanceTimersByTimeAsync(1000)
    const text = (opened: ReturnType<typeof open>) =>
      opened.backend
        .conversations!.conversation(key(launch.table))
        .getSnapshot()
        .items.filter((item) => item.text === tableReply)
    expect(text(questioned)).toEqual([])
    // Nor where its question comes before the table is written: the cue can come again later.
    const raced = open()
    raced.cues.table()
    raced.cues.question()
    await vi.advanceTimersByTimeAsync(1000)
    expect(text(raced)).toEqual([])
    expect(raced.agent(launch.question)?.attention).toMatchObject({ kind: "question" })
    const finished = open()
    finished.cues.finishAll()
    await vi.advanceTimersByTimeAsync(3000)
    finished.cues.table()
    await vi.advanceTimersByTimeAsync(1000)
    expect(text(finished)).toEqual([])
  })

  it("shows the page, then the changes, in the pane beside the order-status window", () => {
    const { cues, store } = open()
    cues.show()
    cues.showChanges()
    const { items } = activeSession(store.getSnapshot())!.state
    expect(items).toMatchObject([
      {
        kind: "page",
        url: "http://localhost:3000/orders/1042",
        holder: { terminalId: key(launch.shows).terminalId },
      },
      { kind: "changes", openAsked: true, holder: { terminalId: key(launch.shows).terminalId } },
    ])
  })

  it("gives the asking agent the steps its Inbox sheet lists above the ask", () => {
    const transcript = launchTranscripts(0)[String(launch.permission).padStart(2, "0")]!
    expect(agentContext("claude", transcript.items)).toMatchObject({
      said: { text: "Cover the checkout with end-to-end tests." },
      steps: [
        { kind: "edit", tool: "Write", arg: "…/northwind/e2e/checkout.spec.ts", result: "+5" },
        {
          kind: "edit",
          tool: "Edit",
          arg: "…/projects/northwind/playwright.config.ts",
          result: "+1 −1",
        },
        { kind: "run", tool: "Bash", arg: "pnpm typecheck", result: "Done in 3.2s" },
      ],
    })
  })

  it("shows the plan's agent's plan, rendered, beside its window", () => {
    const { cues, store } = open()
    cues.showPlan()
    cues.showPlan()
    const { items } = activeSession(store.getSnapshot())!.state
    expect(items).toMatchObject([
      {
        kind: "plan",
        name: "Order emails",
        holder: { terminalId: key(launch.plan).terminalId },
        plan: { agent: "Claude Code", role: "root", source: "file" },
      },
    ])
  })

  it("shows no plan once its agent asks for the plan's approval instead", () => {
    const { cues, store } = open()
    cues.plan()
    cues.showPlan()
    expect(activeSession(store.getSnapshot())!.state.items).toEqual([])
  })

  it("takes the person to the plan's window first, so its plan opens there", () => {
    const { cues, store } = open()
    const went: string[] = []
    cues.showPlan((to) => {
      went.push(to.terminalId)
      store.transact([{ type: "terminal/select", target: shop, terminalId: to.terminalId }])
    })
    const planned = key(launch.plan).terminalId
    expect(went).toEqual([planned])
    const state = activeSession(store.getSnapshot())!.state
    expect(state.waiting).toEqual([])
    expect(state.bars[planned]).toMatchObject({ open: true })
  })

  it("takes the person to the order-status window first, so what it shows opens there", () => {
    const { cues, store } = open()
    const went: string[] = []
    const goThere = (to: ReturnType<typeof key>) => {
      went.push(to.terminalId)
      store.transact([{ type: "terminal/select", target: shop, terminalId: to.terminalId }])
    }
    cues.show(goThere)
    cues.showChanges(goThere)
    cues.showVariants(goThere)
    const shows = key(launch.shows).terminalId
    expect(went).toEqual([shows, shows, shows])
    const state = activeSession(store.getSnapshot())!.state
    expect(state.selected).toBe(shows)
    expect(state.waiting).toEqual([])
    expect(state.bars[shows]).toMatchObject({ open: true })
    // Shown once each: a cue pressed again goes nowhere.
    cues.show(goThere)
    expect(went).toHaveLength(3)
  })

  it("shows a video, a PDF, a 3D model and a folder after the page and the changes, each readable", async () => {
    const { backend, cues, store } = open()
    cues.show()
    cues.showChanges()
    cues.showVideo()
    cues.showPdf()
    cues.showModel()
    await vi.dynamicImportSettled()
    cues.showFolder()
    await vi.dynamicImportSettled()
    const { items } = activeSession(store.getSnapshot())!.state
    const holder = { terminalId: key(launch.shows).terminalId }
    expect(items.map((item) => [item.kind, item.name])).toEqual([
      ["page", "localhost:3000"],
      ["changes", "Changes · northwind"],
      ["video", "checkout-walkthrough.webm"],
      ["pdf", "invoice-1042.pdf"],
      ["model", "packing-arm.gltf"],
      ["folder", "screenshots"],
    ])
    for (const item of items) expect(item).toMatchObject({ holder })
    // Their bytes load through the showcase, as the panes read them.
    const read = async (name: string) => {
      const item = items.find((each) => each.name === name)!
      const content = await new Promise<Extract<ItemContent, { state: "ready" }>>((resolve) => {
        const stop = backend.companions!.follow(shop, item.id, { reveal: undefined }, (next) => {
          if (next.state === "ready") resolve(next)
        })
        void stop
      })
      return backend.companions!.part!(shop, item.id, {
        stamp: content.stamp,
        offset: 0,
        reveal: undefined,
      })
    }
    const parts = await Promise.all(
      ["checkout-walkthrough.webm", "invoice-1042.pdf", "packing-arm.gltf"].map(read),
    )
    for (const part of parts) expect(part).toMatchObject({ state: "part" })
    const pdf = await read("invoice-1042.pdf")
    expect(pdf.state === "part" && new TextDecoder().decode(pdf.bytes.slice(0, 5))).toBe("%PDF-")
    const folder = items.find((each) => each.kind === "folder")!
    const listing = await new Promise<ItemContent>((resolve) => {
      backend.companions!.follow(shop, folder.id, { within: "", reveal: undefined }, resolve)
    })
    expect(listing).toMatchObject({
      state: "ready",
      content: { kind: "folder", path: "/home/dev/projects/northwind/screenshots" },
    })
  })

  it("shows the page, then its button's variants, as a screenshot beside the order-status window", () => {
    const { cues, store } = open()
    cues.show()
    cues.showVariants()
    const { items } = activeSession(store.getSnapshot())!.state
    expect(items).toMatchObject([
      { kind: "page", holder: { terminalId: key(launch.shows).terminalId } },
      {
        kind: "image",
        name: "track-button.png",
        holder: { terminalId: key(launch.shows).terminalId },
      },
    ])
  })

  it("ends with every agent of both projects done, leaving what waits on the person waiting", async () => {
    const { cues, store } = open()
    cues.permission()
    cues.finishAll()
    await vi.advanceTimersByTimeAsync(3000)
    for (const project of store.getSnapshot().projects)
      for (const session of project.history)
        for (const terminal of session.state.roster.terminals)
          expect(terminal).toMatchObject({
            agent:
              terminal.id === key(launch.permission).terminalId
                ? { attention: { kind: "permission" } }
                : { working: false, lastTurn: { outcome: "completed" } },
          })
  })

  it("ends with the Inbox empty of asks once everything is answered or finished", async () => {
    const { cues, rows } = open()
    cues.finishAll()
    await vi.advanceTimersByTimeAsync(3000)
    expect(rows().every((row) => row.kind === "update")).toBe(true)
  })
})

describe("the launch demo's messages in the agents' chats", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  // What the chat draws of a terminal's agent's deliveries: the doorbell's blocks, each with
  // who sent its messages and their words.
  const rings = (backend: ReturnType<typeof open>["backend"], number: number) => {
    const { items, doorbell } = backend.conversations!.conversation(key(number)).getSnapshot()
    return groupItems(items, doorbell.delivered, doorbell.notices).flatMap((block) =>
      block.kind === "doorbell"
        ? [
            (block.messages ?? []).map(({ from, text }) => ({
              from: from.kind === "agent" ? from.handle : "you",
              text,
            })),
          ]
        : [],
    )
  }

  it("opens each teammate's chat on the ring that brought its lead's brief", () => {
    const { backend, cues } = open()
    cues.teammates()
    expect(rings(backend, 11)).toEqual([
      [{ from: demoHandle(launch.lead), text: "Serve prices from the API." }],
    ])
    expect(rings(backend, launch.asking)).toEqual([
      [{ from: demoHandle(launch.lead), text: "Keep the cart in the API." }],
    ])
  })

  it("shows the teammate's question in its lead's chat, and 8 s on the lead's answer in the teammate's", async () => {
    const { backend, cues, agent } = open()
    cues.teammates()
    const asked = rings(backend, launch.lead)
    cues.teammateAsks()
    await vi.advanceTimersByTimeAsync(500)
    expect(rings(backend, launch.lead)).toEqual(asked)
    await vi.advanceTimersByTimeAsync(500)
    expect(rings(backend, launch.lead)).toEqual([
      ...asked,
      [{ from: demoHandle(launch.asking), text: expect.stringContaining("Which API version") }],
    ])
    // Its own chat holds only its brief until the answer comes.
    await vi.advanceTimersByTimeAsync(7000)
    expect(rings(backend, launch.asking)[0]).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1500)
    // The teammate is at work, so its lead's message reaches it at a tool call: inside the ring
    // that started its turn, not a ring of its own.
    expect(rings(backend, launch.asking)).toEqual([
      [
        expect.objectContaining({ from: demoHandle(launch.lead) }),
        {
          from: demoHandle(launch.lead),
          text: "The storefront calls v2, on port 8787. v1 is retired.",
        },
      ],
    ])
    // The lead ended its turn once it answered.
    expect(agent(launch.lead)).toMatchObject({ working: false, lastTurn: { outcome: "completed" } })
  })

  it("rings the settled lead with 5c's report as a ring of its own, after its answer", async () => {
    const { backend, cues } = open()
    cues.teammates()
    cues.teammateAsks()
    await vi.advanceTimersByTimeAsync(10_000)
    cues.teammateDone()
    await vi.advanceTimersByTimeAsync(1000)
    const lead = rings(backend, launch.lead)
    expect(lead).toHaveLength(2)
    expect(lead[1]).toEqual([
      { from: demoHandle(launch.reports), text: "Done. The pricing endpoint answers." },
    ])
  })

  it("joins a delivery within a ring's window to it, so no ring is left empty", async () => {
    const { backend, cues } = open()
    cues.teammates()
    cues.teammateAsks()
    cues.teammateDone()
    // 5c's report lands 1.7 s after the question did.
    await vi.advanceTimersByTimeAsync(800)
    await vi.advanceTimersByTimeAsync(1700)
    expect(rings(backend, launch.lead).filter((ring) => ring.length === 0)).toEqual([])
  })

  it("gives every delivery of a chat an id of its own", async () => {
    const { backend, cues } = open()
    cues.teammates()
    await vi.advanceTimersByTimeAsync(4000)
    cues.finishAll()
    await vi.advanceTimersByTimeAsync(10_000)
    const { doorbell } = backend.conversations!.conversation(key(launch.lead)).getSnapshot()
    expect(doorbell.delivered.length).toBeGreaterThanOrEqual(3)
    const ids = doorbell.delivered.map(({ id }) => id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it("settles both agents of the review, rings the reviewer, then the asker with the answer", async () => {
    const { backend, cues, agent } = open()
    cues.askReview()
    await vi.advanceTimersByTimeAsync(500)
    // Both are at rest when the request lands, which is the doorbell's rule.
    for (const number of [launch.reviews, launch.reviewer])
      expect(agent(number)).toMatchObject({ working: false, lastTurn: { outcome: "completed" } })
    await vi.advanceTimersByTimeAsync(500)
    expect(rings(backend, launch.reviewer)).toHaveLength(1)
    expect(agent(launch.reviewer)).toMatchObject({ working: true })
    expect(rings(backend, launch.reviews)).toEqual([])
    // It answers at 4.8 s, ends its turn, and the settled asker is rung at 5.6 s.
    await vi.advanceTimersByTimeAsync(4300)
    expect(agent(launch.reviewer)).toMatchObject({ working: false })
    expect(rings(backend, launch.reviews)).toEqual([])
    await vi.advanceTimersByTimeAsync(1000)
    expect(rings(backend, launch.reviews)).toEqual([
      [{ from: demoHandle(launch.reviewer), text: expect.stringContaining("trap focus") }],
    ])
    expect(agent(launch.reviews)).toMatchObject({ working: true })
  })

  it("names Novadeck's send as each harness does", () => {
    const { backend } = open()
    const chat = createDemoChat(backend.seed, {}, demoTurns())
    const names = [
      [1, "mcp__plugin_novadeck_novadeck__send"],
      [2, "mcp__novadeck__send"],
      [8, "call_mcp_tool"],
      [9, "novadeck_send"],
      [5, "novadeck_send"],
    ] as const
    for (const [number, tool] of names) {
      chat.sent(key(number), "fox", "hello")
      const calls = chat.conversations
        .conversation(key(number))
        .getSnapshot()
        .items.filter((item) => item.kind === "tool-call")
      expect(calls.at(-1)).toMatchObject({ tool, run: { title: "Messaged fox" } })
    }
  })

  it("records the send each message came by in its sender's chat, as the harness does", async () => {
    const { backend, cues } = open()
    cues.teammates()
    cues.teammateAsks()
    const calls = (number: number) =>
      backend
        .conversations!.conversation(key(number))
        .getSnapshot()
        .items.filter((item) => item.run?.title.startsWith("Messaged"))
        .map((item) => ({ tool: item.tool, to: item.run!.title, text: item.run!.detail }))
    expect(calls(launch.asking)).toEqual([
      {
        tool: "mcp__plugin_novadeck_novadeck__send",
        to: `Messaged ${demoHandle(launch.lead)}`,
        text: expect.stringContaining("Which API version"),
      },
    ])
    expect(calls(launch.lead)).toEqual([])
    await vi.advanceTimersByTimeAsync(8000)
    expect(calls(launch.lead)).toEqual([
      expect.objectContaining({ to: `Messaged ${demoHandle(launch.asking)}` }),
    ])
  })

  it("shows a teammate's done report in its lead's chat", async () => {
    const { backend, cues } = open()
    cues.teammates()
    cues.teammateDone()
    await vi.advanceTimersByTimeAsync(2000)
    expect(rings(backend, launch.lead).at(-1)).toEqual([
      {
        from: demoHandle(launch.reports),
        text: "Done. The pricing endpoint answers.",
      },
    ])
  })

  it("shows the review in the reviewer's chat, and its answer, 4 s after that, in the asker's", async () => {
    const { backend, cues } = open()
    cues.askReview()
    await vi.advanceTimersByTimeAsync(1000)
    expect(rings(backend, launch.reviewer)).toEqual([
      [
        {
          from: demoHandle(launch.reviews),
          text: expect.stringContaining("review my cart drawer"),
        },
      ],
    ])
    expect(rings(backend, launch.reviews)).toEqual([])
    await vi.advanceTimersByTimeAsync(5000)
    expect(rings(backend, launch.reviews)).toEqual([
      [{ from: demoHandle(launch.reviewer), text: expect.stringContaining("doesn't trap focus") }],
    ])
  })

  it("brings the reports that finishing sends in one ring, as the doorbell brings what waits", async () => {
    const { backend, cues } = open()
    cues.teammates()
    await vi.advanceTimersByTimeAsync(4000)
    cues.finishAll()
    await vi.advanceTimersByTimeAsync(10_000)
    const reports = rings(backend, launch.lead).flat()
    expect(reports.filter(({ text }) => text.startsWith("Done."))).toHaveLength(3)
    expect(rings(backend, launch.lead).at(-1)).toHaveLength(3)
  })

  it("leaves every earlier beat's chats without a delivery", async () => {
    const { backend, cues } = open()
    cues.states()
    cues.asks()
    await vi.advanceTimersByTimeAsync(5000)
    for (const number of [1, 2, 4, 5, 7, 8, 9, 10]) expect(rings(backend, number)).toEqual([])
  })
})

describe("the launch demo's teammates cue", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("opens nobody once the lead has ended its turn some other way", () => {
    const { cues, terminals, agent, turns } = open()
    turns.interrupt(key(launch.lead), agent(launch.lead)!)
    expect(agent(launch.lead)).toMatchObject({ working: false })
    cues.teammates()
    expect(terminals()).toHaveLength(8)
  })
})

describe("the launch demo's finishing", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const reportsOf = (backend: ReturnType<typeof open>["backend"]) => {
    const { messages } = backend
    if (!isDemoMessages(messages)) throw new Error("the demo's messages")
    const seen = new Map<string, { from: string; to: string }>()
    for (const each of Object.values(messages.state.getSnapshot().terminals))
      for (const thread of each.threads)
        for (const { id, from, to, text } of thread.messages)
          if (
            from.kind === "agent" &&
            to.kind === "agent" &&
            to.handle === demoHandle(launch.lead) &&
            text.startsWith("Done.")
          )
            seen.set(id, { from: from.handle, to: to.handle })
    const count: Record<string, number> = {}
    for (const each of seen.values()) count[each.from] = (count[each.from] ?? 0) + 1
    return count
  }
  const once = Object.fromEntries([11, 12, 13].map((number) => [demoHandle(number), 1]))

  it("ends the lead in its own place in the ripple when it has no teammates", async () => {
    const { cues, agent } = open()
    cues.finishAll()
    await vi.advanceTimersByTimeAsync(300)
    expect(agent(1)).toMatchObject({ lastTurn: { outcome: "completed" } })
    // The tenth of ten, after nine others: not at the first one's moment.
    expect(agent(launch.lead)).not.toHaveProperty("lastTurn")
    await vi.advanceTimersByTimeAsync(700)
    expect(agent(launch.lead)).toMatchObject({ lastTurn: { outcome: "completed" } })
  })

  it("reports once for each teammate however often 7 is pressed", async () => {
    const { backend, cues } = open()
    cues.teammates()
    await vi.advanceTimersByTimeAsync(4000)
    cues.finishAll()
    await vi.advanceTimersByTimeAsync(400)
    cues.finishAll()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(reportsOf(backend)).toEqual(once)
  })

  it("reports once for each teammate when 7 comes before the exchange settles", async () => {
    const { backend, cues, agent } = open()
    cues.teammates()
    await vi.advanceTimersByTimeAsync(4000)
    cues.teammateAsks()
    await vi.advanceTimersByTimeAsync(5500)
    cues.finishAll()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(reportsOf(backend)).toEqual(once)
    for (const number of [launch.asking, launch.lead])
      expect(agent(number)).toMatchObject({ working: false, lastTurn: { outcome: "completed" } })
  })

  it("does not take a finished teammate back to work with the lead's late answer", async () => {
    const { backend, cues, inbox, rows, agent } = open()
    cues.teammates()
    await vi.advanceTimersByTimeAsync(4000)
    cues.teammateAsks()
    inbox.answer(rows()[0]!.id, {
      kind: "ask",
      answer: { type: "reply", option: null, text: "v2" },
    })
    await vi.advanceTimersByTimeAsync(3500)
    cues.finishAll()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(reportsOf(backend)).toEqual(once)
    for (const number of [launch.asking, launch.lead])
      expect(agent(number)).toMatchObject({ working: false, lastTurn: { outcome: "completed" } })
  })
})

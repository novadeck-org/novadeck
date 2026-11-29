import type { InboxEntry, InboxState } from "@novadeck/core/inbox"
import type { AgentMessage, MessagesState } from "@novadeck/core/messages"
import type { Approval } from "@novadeck/core/port"
import { itemFixture, terminalFixture, workspaceFixture } from "@novadeck/core/testing"
import type { TerminalMetadata, Workspace } from "@novadeck/core/types"
import type { Work } from "@novadeck/core/works"

import { leadState, noTeam, tourSignals } from "./signals"
import { describe, expect, it } from "./test"

const terminal = (parts: Partial<TerminalMetadata>): TerminalMetadata =>
  ({ ...terminalFixture(1, "~/.novadeck/tour"), ...parts }) as TerminalMetadata

describe("The tour's lead", () => {
  it("is gone without a terminal, and ended once its process is", () => {
    expect(leadState(undefined)).toEqual({ kind: "gone" })
    expect(leadState(terminal({ state: "exited", exitCode: 1, signal: null }))).toEqual({
      kind: "ended",
    })
  })

  it("is starting while no agent shows", () => {
    expect(leadState(terminal({ state: "running" }))).toEqual({ kind: "starting" })
    expect(leadState(terminal({ state: "idle" }))).toEqual({ kind: "starting" })
  })

  it("holds at a screen of its agent's own, as its status says", () => {
    expect(
      leadState(terminal({ state: "running", agent: { working: false, startup: "sign-in" } })),
    ).toEqual({ kind: "screen", screen: "sign-in" })
  })

  it("is its agent once there, named once it took a title of its own", () => {
    expect(leadState(terminal({ state: "running", agent: { working: true } }))).toEqual({
      kind: "agent",
      working: true,
      named: false,
      answered: false,
    })
    expect(
      leadState(
        terminal({
          state: "running",
          agent: { working: false },
          titleSource: { kind: "agent", by: "moth" },
        }),
      ),
    ).toMatchObject({ named: true })
  })
})

describe("The tour's lead, once its program ended", () => {
  it("has left where an agent ran and the shell is back, not while its command hasn't run", () => {
    expect(leadState(terminal({ state: "running", agentRan: true }))).toEqual({ kind: "left" })
    expect(leadState(terminal({ state: "idle", agentRan: true }))).toEqual({ kind: "left" })
    // A normal start: the shell is up and the command not yet an agent.
    expect(leadState(terminal({ state: "running" }))).toEqual({ kind: "starting" })
    expect(leadState(terminal({ state: "starting" }))).toEqual({ kind: "starting" })
    // Its process gone is `ended`, and an agent there again is its agent.
    expect(
      leadState(terminal({ state: "exited", exitCode: 1, signal: null, agentRan: true })),
    ).toEqual({
      kind: "ended",
    })
    expect(
      leadState(terminal({ state: "running", agentRan: true, agent: { working: false } })),
    ).toMatchObject({ kind: "agent" })
  })

  it("is told of a teammate that left, not of a terminal outside the team", () => {
    const left = (id: string) => {
      const workspace = teamWorkspace()
      const roster = workspace.projects[0]!.history[0]!.state.roster
      Object.assign(roster, {
        terminals: roster.terminals.map((each) =>
          each.id === id ? { ...each, state: "running", agentRan: true } : each,
        ),
      })
      return tourSignals(workspace, "01").teamLeft
    }
    expect(left("04")).toBeNull()
    expect(left("03")).toEqual({ terminalId: "03" })
  })
})

describe("The tour's lead, resting", () => {
  it("is its agent, asleep for a message to wake it, its turn ended", () => {
    expect(leadState(terminal({ state: "sleeping", agent: "claude" }))).toEqual({
      kind: "agent",
      working: false,
      named: false,
      answered: true,
    })
  })
})

describe("The tour's signals", () => {
  it("find the lead in any project, and say whether that project is on screen", () => {
    const workspace = workspaceFixture()
    const [first] = workspace.projects[0]!.history[0]!.state.roster.terminals
    expect(tourSignals(workspace, first!.id).onScreen).toBe(
      workspace.activeProjectId === workspace.projects[0]!.id,
    )
    expect(tourSignals(workspace, "nowhere")).toEqual({
      lead: { kind: "gone" },
      onScreen: false,
      ...noTeam,
    })
  })
})

// A workspace whose first terminal (01) leads 02 and 03, with 04 on its own.
const teamWorkspace = () => {
  const workspace = workspaceFixture({ terminals: 4 })
  const roster = workspace.projects[0]!.history[0]!.state.roster
  Object.assign(roster, {
    terminals: roster.terminals.map((each) =>
      each.id === "02" || each.id === "03"
        ? {
            ...each,
            ledBy: "01",
            ...(each.id === "02" && { titleSource: { kind: "agent", by: "glint" } as const }),
          }
        : each,
    ),
  })
  return workspace
}

const agentParty = (terminalId: string) =>
  ({ kind: "agent", terminalId, handle: terminalId, agent: "claude" }) as const

const message = (id: string, from: string, to: string, text = "hi", sentAt = 0): AgentMessage =>
  ({
    id,
    hop: 1,
    from: agentParty(from),
    to: agentParty(to),
    text,
    sentAt,
    state: "delivered",
    held: null,
    deliveredAt: 0,
  }) as AgentMessage

const messagesOf = (list: readonly AgentMessage[]): MessagesState =>
  ({
    terminals: {
      a: { threads: [{ messages: list }] },
      b: { threads: [{ messages: list }] },
    },
  }) as unknown as MessagesState

const inboxOf = (...items: InboxEntry[]): InboxState => ({ items }) as unknown as InboxState

const askRow = (terminalId: string, shape: "options" | "action" = "options"): InboxEntry =>
  ({
    id: `ask-${terminalId}`,
    kind: "ask",
    ask: { shape: { type: shape } },
    source: { terminalId },
    at: 0,
    stopped: false,
    seen: false,
  }) as unknown as InboxEntry

describe("The tour's story signals", () => {
  it("count the lead's teammates, and those that named themselves", () => {
    expect(tourSignals(teamWorkspace(), "01").team).toMatchObject({ count: 2, named: 1 })
  })

  it("see the person's answer to the lead's sheet, delivered to the lead, through a reload", () => {
    const answer = { ...message("a1", "01", "01"), inbox: "answer", from: { kind: "person" } }
    const messages = messagesOf([answer as AgentMessage])
    expect(tourSignals(teamWorkspace(), "01", { messages }).sheet.answered).toBe(true)
    expect(tourSignals(teamWorkspace(), "01").sheet.answered).toBe(false)
    // An answer to a teammate's question is not the sheet's.
    const toMate = { ...answer, to: agentParty("02") }
    expect(
      tourSignals(teamWorkspace(), "01", { messages: messagesOf([toMate as AgentMessage]) }).sheet
        .answered,
    ).toBe(false)
  })

  it("name a teammate holding at a screen of its own agent's", () => {
    const workspace = teamWorkspace()
    const roster = workspace.projects[0]!.history[0]!.state.roster
    Object.assign(roster, {
      terminals: roster.terminals.map((each) =>
        each.id === "03"
          ? {
              ...each,
              process: "codex",
              state: "running",
              agent: { working: false, startup: "startup" },
            }
          : each,
      ),
    })
    expect(tourSignals(workspace, "01").teamScreen).toEqual({
      terminalId: "03",
      screen: "startup",
      program: "codex",
    })
  })

  it("see the model service run out under the lead first, then a teammate, not on other failures", () => {
    const failing = (errors: Readonly<Record<string, string>>): Workspace => {
      const workspace = teamWorkspace()
      const roster = workspace.projects[0]!.history[0]!.state.roster
      Object.assign(roster, {
        terminals: roster.terminals.map((each) =>
          errors[each.id] === undefined
            ? each
            : {
                ...each,
                state: "running",
                agent: {
                  working: false,
                  lastTurn: { outcome: "failed", error: errors[each.id], at: 1 },
                },
              },
        ),
      })
      return workspace
    }
    const ticket = '402 {"error":{"message":"Your free Nova ticket has run out for this call."}}'
    expect(tourSignals(failing({ "02": ticket }), "01").spent).toEqual({ terminalId: "02" })
    expect(
      tourSignals(failing({ "01": "503 Nova's free model is off right now.", "02": ticket }), "01")
        .spent,
    ).toEqual({ terminalId: "01" })
    expect(
      tourSignals(failing({ "03": "403 Key limit exceeded (total limit)" }), "01").spent,
    ).toEqual({ terminalId: "03" })
    // A rate limit passes, and so does any other failure.
    expect(tourSignals(failing({ "02": "429 Rate limit reached" }), "01").spent).toBeNull()
    expect(
      tourSignals(failing({ "02": "429 Rate limit exceeded: free-models-per-min." }), "01").spent,
    ).toBeNull()
    expect(
      tourSignals(failing({ "02": "429 You exceeded your current quota" }), "01").spent,
    ).toBeNull()
    expect(tourSignals(failing({ "02": "socket hang up" }), "01").spent).toBeNull()
    expect(tourSignals(teamWorkspace(), "01").spent).toBeNull()
  })

  it("see a teammate's question waiting as options, not one from outside the team", () => {
    const asking = { items: [askRow("02")] } as unknown as InboxState
    const elsewhere = { items: [askRow("04")] } as unknown as InboxState
    const unblock = { items: [askRow("02", "action")] } as unknown as InboxState
    // Its own entry, which the stage marks to press: never another project's question.
    expect(tourSignals(teamWorkspace(), "01", { inbox: asking }).askingRow).toBe("ask-02")
    expect(tourSignals(teamWorkspace(), "01", { inbox: elsewhere }).askingRow).toBeNull()
    expect(tourSignals(teamWorkspace(), "01", { inbox: unblock }).askingRow).toBeNull()
  })

  it("see an agent of the team waiting on the person's yes, from a dialog or a held message", () => {
    const entry = (kind: string, extra: object, id = "02") =>
      ({ ...askRow(id), kind, ...extra }) as unknown as InboxEntry
    const state = (...items: InboxEntry[]) => ({ items }) as unknown as InboxState
    const permission = entry("request", { request: { kind: "permission" } })
    const held = entry("held", {})
    const lead = entry("request", { request: { kind: "permission" } }, "01")
    expect(tourSignals(teamWorkspace(), "01", { inbox: state(permission) }).permission).toEqual({
      terminalId: "02",
    })
    expect(tourSignals(teamWorkspace(), "01", { inbox: state(held) }).permission).toEqual({
      terminalId: "02",
    })
    expect(tourSignals(teamWorkspace(), "01", { inbox: state(lead) }).permission).toEqual({
      terminalId: "01",
    })
  })

  it("see no permission wait for a question, a settled entry or a terminal outside the team", () => {
    const entry = (extra: object, id = "02") =>
      ({
        ...askRow(id),
        kind: "request",
        request: { kind: "permission" },
        ...extra,
      }) as unknown as InboxEntry
    const state = (...items: InboxEntry[]) => ({ items }) as unknown as InboxState
    const none = (...items: InboxEntry[]) =>
      tourSignals(teamWorkspace(), "01", { inbox: state(...items) }).permission
    expect(none(entry({ request: { kind: "question" } }))).toBeNull()
    expect(none(entry({ settled: { how: "answered" } }))).toBeNull()
    expect(none(entry({}, "04"))).toBeNull()
  })

  it("see the lead's own question as its sheet, apart from a teammate's", () => {
    const asking = { items: [askRow("01")] } as unknown as InboxState
    expect(tourSignals(teamWorkspace(), "01", { inbox: asking })).toMatchObject({
      sheet: { asking: true, row: "ask-01", answered: false },
      askingRow: null,
    })
    const mate = { items: [askRow("02")] } as unknown as InboxState
    expect(tourSignals(teamWorkspace(), "01", { inbox: mate }).sheet.asking).toBe(false)
  })

  it("see a teammate's question asked with its harness's own tool", () => {
    const question = {
      ...askRow("02"),
      kind: "request",
      request: { kind: "question" },
    } as unknown as InboxEntry
    const permission = {
      ...askRow("02"),
      kind: "request",
      request: { kind: "permission" },
    } as unknown as InboxEntry
    const ask = (entry: InboxEntry) => ({ items: [entry] }) as unknown as InboxState
    expect(tourSignals(teamWorkspace(), "01", { inbox: ask(question) }).askingRow).toBe("ask-02")
    expect(tourSignals(teamWorkspace(), "01", { inbox: ask(permission) }).askingRow).toBeNull()
  })

  it("see the sheet the person answered or dismissed as dealt with, from its settled entry", () => {
    const settled = (how: string, id = "01") =>
      ({ items: [{ ...askRow(id), settled: { how, at: 1 } }] }) as unknown as InboxState
    for (const how of ["answered", "dismissed", "terminal"]) {
      const signals = tourSignals(teamWorkspace(), "01", { inbox: settled(how) })
      expect(signals.sheet).toEqual({ asking: false, row: null, answered: true })
    }
    // Its agent's session ending took it away, not the person.
    expect(tourSignals(teamWorkspace(), "01", { inbox: settled("ended") }).sheet.answered).toBe(
      false,
    )
    // Nor does a teammate's count.
    expect(
      tourSignals(teamWorkspace(), "01", { inbox: settled("answered", "02") }).sheet.answered,
    ).toBe(false)
  })

  it("see the lead's question where the game goes next as the person's say, by its subject", () => {
    const asked = (subject: string, extra: Record<string, unknown> = {}) =>
      ({
        ...askRow("01"),
        id: subject,
        ask: { subject, shape: { type: "options" } },
        at: 5,
        ...extra,
      }) as unknown as InboxEntry
    const sheet = asked("Which game shall we build?", {
      at: 0,
      settled: { how: "answered", at: 1 },
    })
    const say = asked("Where should it go next?")
    const steer = (...items: InboxEntry[]) =>
      tourSignals(teamWorkspace(), "01", { inbox: inboxOf(...items) }).steer
    expect(steer(sheet)).toEqual({ asking: false, row: null, answered: false })
    expect(steer(say, sheet)).toEqual({
      asking: true,
      row: "Where should it go next?",
      answered: false,
    })
    // Whatever else the Inbox has let go, the sheet too.
    expect(steer(say).asking).toBe(true)
    // Another question of the lead's is none of it.
    expect(steer(sheet, asked("Connect Pi for the game team")).asking).toBe(false)
    expect(
      steer(asked("Where should it go next?", { settled: { how: "dismissed", at: 9 } })),
    ).toEqual({
      asking: false,
      row: null,
      answered: true,
    })
    expect(
      steer(asked("Where should it go next?", { settled: { how: "ended", at: 9 } })).answered,
    ).toBe(false)
    // A teammate's question is none of the lead's.
    const mate = { ...say, source: { terminalId: "02" } } as unknown as InboxEntry
    expect(steer(mate, sheet).asking).toBe(false)
  })

  it("count the lead's teammates by id, not the shell it opened for the game's server", () => {
    const workspace = teamWorkspace()
    const roster = workspace.projects[0]!.history[0]!.state.roster
    Object.assign(roster, {
      terminals: roster.terminals.map((each) =>
        each.id === "04" ? { ...each, openedBy: "01" } : each,
      ),
    })
    expect(tourSignals(workspace, "01").team).toEqual({
      count: 2,
      named: 1,
      ids: ["02", "03"],
      // With no messages to read, every teammate counts as having told the lead.
      firstIn: 2,
      polished: 2,
      pitched: true,
      working: false,
      asked: false,
      written: false,
      worksKnown: true,
    })
  })

  it("count the teammates that told the lead their first version is in, and that it is polished", () => {
    const messages = messagesOf([
      message("m1", "03", "01", "Arena: first version in"),
      message("m2", "02", "04", "Rules: first version in"),
      message("m3", "03", "01", "Arena: polished"),
      message("m4", "02", "01", "Rules: what does your arena export?"),
    ])
    expect(tourSignals(teamWorkspace(), "01", { messages }).team).toMatchObject({
      firstIn: 1,
      polished: 1,
    })
  })

  it("count a note only where it says so after the role, not where it mentions polishing to come", () => {
    const messages = messagesOf([
      message("m1", "02", "01", "Rules: first version in, polished once Arena lands"),
      message("m2", "03", "01", "Arena: I'll say first version when it's polished"),
    ])
    expect(tourSignals(teamWorkspace(), "01", { messages }).team).toMatchObject({
      firstIn: 1,
      polished: 0,
    })
  })

  it("see the builders' pitches once one sent them to the lead, not while they trade them", () => {
    const pitched = (list: AgentMessage[]) =>
      tourSignals(teamWorkspace(), "01", { messages: messagesOf(list) }).team.pitched
    // Rules and Arena trade their pitches, and mention them to the lead, before they settle.
    const trading = [
      message("m1", "02", "03", "Pitches: Neon Heist: grab the loot"),
      message("m2", "03", "02", "Mine: Hill of Static"),
      message("m3", "02", "01", "I'll send pitches soon"),
    ]
    expect(pitched(trading)).toBe(false)
    expect(
      pitched([
        ...trading,
        message("m4", "02", "01", "Pitches:\nNeon Heist: grab the loot and bank it"),
      ]),
    ).toBe(true)
    // The note as a model dresses it: bold, a few words before, a clause after.
    for (const text of [
      "**Pitches:**\nA: b",
      "Our three pitches:\nA: b",
      "Pitches (settled with Arena):\nA: b",
    ])
      expect(pitched([message("m6", "02", "01", text)])).toBe(true)
    // From the lead or a terminal outside the team: none.
    expect(pitched([message("m5", "04", "01", "Pitches:\nA: b")])).toBe(false)
  })

  it("say whether a teammate is at work, and whether one asked the person", () => {
    const workspace = teamWorkspace()
    const roster = workspace.projects[0]!.history[0]!.state.roster
    Object.assign(roster, {
      terminals: roster.terminals.map((each) =>
        each.id === "02" ? { ...each, state: "running", agent: { working: true } } : each,
      ),
    })
    expect(tourSignals(workspace, "01").team.working).toBe(true)
    expect(tourSignals(teamWorkspace(), "01").team.working).toBe(false)
    const asked = tourSignals(teamWorkspace(), "01", { inbox: inboxOf(askRow("03")) }).team
    expect(asked.asked).toBe(true)
    expect(tourSignals(teamWorkspace(), "01", { inbox: inboxOf(askRow("01")) }).team.asked).toBe(
      false,
    )
    expect(tourSignals(teamWorkspace(), "01").team.asked).toBe(false)
  })

  it("name the teammate that first wrote to another teammate, not to the lead", () => {
    const talker = (list: AgentMessage[]) =>
      tourSignals(teamWorkspace(), "01", { messages: messagesOf(list) })
    expect(talker([]).roles.talker).toBeUndefined()
    // To the lead, from the lead, and to a terminal outside the team: no one talks.
    expect(
      talker([message("m1", "02", "01"), message("m2", "01", "03"), message("m3", "02", "04")])
        .roles.talker,
    ).toBeUndefined()
    const first = talker([message("m2", "02", "03", "hi", 20), message("m1", "03", "02", "hi", 10)])
    expect(first.roles.talker).toBe("03")
    expect(first.mates.talker).toMatchObject({ kind: "starting" })
  })

  it("cast the playtester by the title it gave itself, else the third of three", () => {
    expect(tourSignals(teamWorkspace(), "01").roles.tester).toBeUndefined()
    const signals = tourSignals(playtestWorkspace(), "01")
    expect(signals.roles.tester).toBe("05")
    expect(signals.mates.tester).toMatchObject({ kind: "starting" })
    expect(signals.team).toMatchObject({ count: 3, ids: ["02", "03", "05"] })
    const titling = (id: string, titleSource?: { kind: "agent"; by: string }) => {
      const titled = playtestWorkspace()
      const roster = titled.projects[0]!.history[0]!.state.roster
      Object.assign(roster, {
        terminals: roster.terminals.map((each) =>
          each.id === id
            ? { ...each, name: "playtester", ...(titleSource && { titleSource }) }
            : each,
        ),
      })
      return tourSignals(titled, "01").roles.tester
    }
    // A builder's name alone (not set by the agent) is no title it gave itself.
    expect(titling("03")).toBe("05")
    // The one that titled itself Playtester is it, whatever order they came up in.
    expect(titling("03", { kind: "agent", by: "moth" })).toBe("03")
  })

  it("count the playtester's reports with the builders' first versions and polish", () => {
    const messages = messagesOf([
      message("m1", "02", "01", "Rules: first version in"),
      message("m2", "03", "01", "Arena: first version in"),
      message("m3", "05", "02", "Rules: the bots never chase you. Make them go for the loot."),
      message("m4", "05", "01", "Playtester: first version in\nA boss bot: it guards the vault"),
    ])
    const first = tourSignals(playtestWorkspace(), "01", { messages })
    expect(first.team).toMatchObject({ count: 3, firstIn: 3, polished: 0 })
    // Its note to a builder doesn't make it the one that talks: the builders did first.
    const talked = messagesOf([
      message("m0", "02", "03", "Two pitches", 1),
      message("m3", "05", "02", "Rules: the bots never chase you.", 5),
    ])
    expect(tourSignals(playtestWorkspace(), "01", { messages: talked }).roles.talker).toBe("02")
    const polished = messagesOf([
      message("m5", "02", "01", "Rules: polished"),
      message("m6", "03", "01", "Arena: polished"),
    ])
    const builders = tourSignals(playtestWorkspace(), "01", { messages: polished })
    // Both builders polished, the playtester's last round still to come: it is the one to ring.
    expect(builders.team.polished).toBe(2)
    expect(builders.roles.mate).toBe("05")
  })

  it("name the teammate to wait on: one that hasn't said it is polished", () => {
    const messages = messagesOf([message("m1", "02", "01", "Rules: polished")])
    expect(tourSignals(teamWorkspace(), "01", { messages }).roles.mate).toBe("03")
    expect(tourSignals(teamWorkspace(), "01").roles.mate).toBe("02")
    expect(tourSignals(workspaceFixture({ terminals: 1 }), "01").roles.mate).toBeUndefined()
  })
})

// The same, with 05 led by 01 too, opened after its two builders: the playtester.
const playtestWorkspace = () => {
  const workspace = workspaceFixture({ terminals: 5 })
  const roster = workspace.projects[0]!.history[0]!.state.roster
  Object.assign(roster, {
    terminals: roster.terminals.map((each) =>
      ["02", "03", "05"].includes(each.id) ? { ...each, ledBy: "01" } : each,
    ),
  })
  return workspace
}

// What the agents showed, on the first session's bars.
const withItems = (workspace: Workspace, ...items: ReturnType<typeof itemFixture>[]): Workspace => {
  const state = workspace.projects[0]!.history[0]!.state
  Object.assign(state, { items: [...state.items, ...items] })
  return workspace
}

const work = (terminalId: string | null, ...paths: string[]) =>
  ({
    terminalId,
    merged: false,
    files: paths.map((path) => ({ path, status: "modified" })),
  }) as unknown as Work

const runApproval = (from: string, type = "run"): Approval =>
  ({
    requestId: "r1",
    from,
    terminalId: from,
    action: { type, command: "node dev.mjs 4000" },
  }) as Approval

describe("The tour's signals of the game story", () => {
  it("say the lead's run waits for a yes only while its own run approval is pending", () => {
    const signals = (approvals: Approval[]) => tourSignals(teamWorkspace(), "01", { approvals })
    expect(signals([runApproval("01")]).approving).toBe(true)
    expect(signals([]).approving).toBe(false)
    expect(signals([runApproval("02")]).approving).toBe(false)
    expect(signals([runApproval("01", "close")]).approving).toBe(false)
  })

  it("say the run was allowed once the lead opened a terminal of its own, or showed its page", () => {
    expect(tourSignals(teamWorkspace(), "01").served).toBe(false)
    const opened = teamWorkspace()
    const roster = opened.projects[0]!.history[0]!.state.roster
    Object.assign(roster, {
      terminals: roster.terminals.map((each) =>
        each.id === "04" ? { ...each, openedBy: "01" } : each,
      ),
    })
    expect(tourSignals(opened, "01").served).toBe(true)
    const page = withItems(teamWorkspace(), itemFixture("game", "01", { kind: "page" }))
    expect(tourSignals(page, "01")).toMatchObject({ served: true, shown: { page: "game" } })
  })

  it("find the maker by its model shown or its work on the models, never by title", () => {
    const by = (parts: Parameters<typeof tourSignals>[2], workspace = teamWorkspace()) =>
      tourSignals(workspace, "01", parts).roles
    expect(by({}).maker).toBeUndefined()
    expect(by({ works: [work("03", "worktrees/models/models/hero.gltf")] }).maker).toBe("03")
    expect(by({ works: [work("03", "C:\\w\\a\\models\\hero.gltf")] }).maker).toBe("03")
    expect(by({ works: [work("03", "other/notmodels/hero.gltf")] }).maker).toBeUndefined()
    // Work on the game casts no one.
    expect(by({ works: [work("03", "src/main.js")] }).maker).toBeUndefined()
    const shown = withItems(teamWorkspace(), itemFixture("hero", "02", { kind: "model" }))
    expect(by({}, shown).maker).toBe("02")
  })

  it("find the writer by the first teammate whose work changed a file, never by title", () => {
    const by = (parts: Parameters<typeof tourSignals>[2], workspace = teamWorkspace()) =>
      tourSignals(workspace, "01", parts)
    expect(by({}).roles.writer).toBeUndefined()
    expect(by({}).team.written).toBe(false)
    // Any file counts, whatever its folder.
    expect(by({ works: [work("03", "src/main.js")] }).roles.writer).toBe("03")
    expect(by({ works: [work("03", "src/main.js")] }).team.written).toBe(true)
    // The first teammate, in the order they came up.
    expect(by({ works: [work("03", "a.js"), work("02", "b.js")] }).roles.writer).toBe("02")
    // A file removed, an empty work, the lead's and a terminal outside the team's are no one's.
    const removed = {
      ...work("03", "src/main.js"),
      files: [{ path: "src/main.js", status: "deleted" }],
    }
    expect(by({ works: [removed as unknown as Work] }).roles.writer).toBeUndefined()
    expect(by({ works: [work("03")] }).roles.writer).toBeUndefined()
    expect(by({ works: [work("01", "a.js"), work("04", "b.js")] }).roles.writer).toBeUndefined()
    expect(by({ works: [work("01", "a.js")] }).team.written).toBe(false)
  })

  it("prefer a writer whose changes aren't only in the models' folder, else any", () => {
    const by = (parts: Parameters<typeof tourSignals>[2]) =>
      tourSignals(teamWorkspace(), "01", parts).roles.writer
    const models = work("02", "models/hero.gltf")
    const code = work("03", "src/main.js")
    expect(by({ works: [models, code] })).toBe("03")
    expect(by({ works: [models] })).toBe("02")
    // A teammate with both is code's writer too.
    expect(by({ works: [work("02", "models/hero.gltf", "src/a.js"), code] })).toBe("02")
  })

  it("know no writer, and say the works unknown, until the backend has reported them", () => {
    const works = [work("03", "src/main.js")]
    const fresh = tourSignals(teamWorkspace(), "01", { works, worksReported: false })
    expect(fresh.roles.writer).toBeUndefined()
    expect(fresh.team).toMatchObject({ written: false, worksKnown: false })
    const reported = tourSignals(teamWorkspace(), "01", { works, worksReported: true })
    expect(reported.team).toMatchObject({ written: true, worksKnown: true })
  })

  it("show the writer's changes only once its work has changed a file", () => {
    const workspace = withItems(
      teamWorkspace(),
      itemFixture("changes-02", "02", { kind: "changes" }),
      itemFixture("changes-03", "03", { kind: "changes" }),
    )
    // Every teammate has a changes item from its worktree on: none is the writer's yet.
    expect(tourSignals(workspace, "01").shown.changes).toBeNull()
    const written = tourSignals(workspace, "01", { works: [work("03", "src/main.js")] })
    expect(written.shown.changes).toBe("changes-03")
    expect(written.mates.writer).toBeDefined()
  })

  it("say what each role showed, on its own bar", () => {
    const workspace = withItems(
      teamWorkspace(),
      itemFixture("model", "02", { kind: "model" }),
      // A model on the lead's bar is no one's.
      itemFixture("elsewhere", "01", { kind: "model" }),
    )
    expect(tourSignals(workspace, "01").shown).toEqual({
      page: null,
      model: "model",
      changes: null,
    })
  })

  it("say what each role's pane shows: its open top tab, by what it is", () => {
    const workspace = withItems(teamWorkspace(), itemFixture("model", "02", { kind: "model" }))
    const state = workspace.projects[0]!.history[0]!.state
    Object.assign(state, {
      bars: {
        "02": { order: ["model"], hidden: [], stack: ["model"], open: true },
        "03": {
          order: ["messages", "diff"],
          hidden: [],
          stack: ["diff", "messages"],
          open: false,
        },
        "01": { order: ["messages"], hidden: [], stack: ["messages"], open: true },
      },
    })
    const open = tourSignals(workspace, "01").open
    expect(open).toMatchObject({ maker: "model", lead: "messages" })
  })

  it("say a writer's pane shows its changes while they are its top tab", () => {
    const workspace = withItems(
      teamWorkspace(),
      itemFixture("changes-03", "03", { kind: "changes" }),
    )
    Object.assign(workspace.projects[0]!.history[0]!.state, {
      bars: {
        "03": {
          order: ["changes-03", "messages"],
          hidden: [],
          stack: ["messages", "changes-03"],
          open: true,
        },
      },
    })
    const works = [work("03", "src/main.js")]
    expect(tourSignals(workspace, "01", { works }).open.writer).toBe("changes")
    // Not before its work changed a file: the item is no one's yet.
    expect(tourSignals(workspace, "01").open.writer).toBeUndefined()
  })
})

describe("a teammate's notes to its lead", () => {
  it("count with the role's colon, a dash, or none, as a cheap model writes them", () => {
    const read = (text: string) =>
      tourSignals(teamWorkspace(), "01", {
        messages: messagesOf([message("m1", "02", "01", text)]),
      }).team
    expect(read("Rules polished.")).toMatchObject({ polished: 1 })
    expect(read("Rules - polished")).toMatchObject({ polished: 1 })
    expect(read("Rules: polished — boss wave in")).toMatchObject({ polished: 1 })
    expect(read("Rules: polished, built the boss")).toMatchObject({ polished: 1 })
    expect(read("Rules: Polished ✅")).toMatchObject({ polished: 1 })
    expect(read("**Rules: polished**")).toMatchObject({ polished: 1 })
    expect(read("Playtester: polished\nBoss too hard")).toMatchObject({ polished: 1 })
    expect(read("**Rules: first version in**")).toMatchObject({ firstIn: 1 })
    expect(read("Rules first version in.")).toMatchObject({ firstIn: 1 })
    expect(read("Rules: first version in, polished once Arena lands")).toMatchObject({
      firstIn: 1,
      polished: 0,
    })
    // Progress chatter and polish to come or not done are no note.
    expect(read("Building first version in src/rules.js")).toMatchObject({ firstIn: 0 })
    expect(read("Working on first version in src/rules.js")).toMatchObject({ firstIn: 0 })
    expect(read("Rules: first version in progress")).toMatchObject({ firstIn: 0 })
    expect(read("Rules not yet polished")).toMatchObject({ polished: 0 })
    expect(read("Not polished.")).toMatchObject({ polished: 0 })
    expect(read("Rules: polished once Arena lands")).toMatchObject({ polished: 0 })
    expect(read("Rules: polished")).toMatchObject({ polished: 1 })
    expect(read("Rules first version in")).toMatchObject({ firstIn: 1, polished: 0 })
    // A line that only mentions polishing, or goes on past the note, is none.
    expect(read("Arena polished for the user's pick")).toMatchObject({ polished: 0 })
    expect(read("Playtester: first version in\nFaster bots: more pressure")).toMatchObject({
      firstIn: 1,
    })
  })
})

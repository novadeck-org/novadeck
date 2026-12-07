import { context, describe, expect, it } from "../test"
import { terminalFixture } from "../testing"
import type { AgentStatus, TerminalMetadata } from "../types"
import { day, hour } from "../units"
import {
  attentionText,
  doneText,
  endingText,
  needText,
  joinNote,
  pausedText,
  pausedUntil,
  shellCommandText,
  terminalEnding,
  terminalGlance,
  terminalNeedMark,
  terminalNote,
  terminalPhase,
  unheardText,
  waitingAgents,
} from "./ending"

const terminal = terminalFixture(1, "~/project")

describe("terminal ending", () => {
  it("names the exit code of a shell that exited, as a warning", () => {
    const ending = terminalEnding({
      ...terminal,
      state: "exited",
      exitCode: 130,
      signal: null,
    })
    expect(ending?.tone).toBe("warning")
    expect(ending && endingText(ending)).toBe("Exited · code 130")
  })

  it("says only that the shell exited when the code is unknown", () => {
    const ending = terminalEnding({
      ...terminal,
      state: "exited",
      exitCode: null,
      signal: null,
    })
    expect(ending && endingText(ending)).toBe("Exited")
  })

  it("names the signal that killed a shell, as danger", () => {
    const ending = terminalEnding({
      ...terminal,
      state: "exited",
      exitCode: null,
      signal: "SIGKILL",
    })
    expect(ending).toEqual({
      tone: "danger",
      status: "Killed",
      reason: "SIGKILL",
    })
  })

  it("gives the reason a shell failed to start, as danger", () => {
    const ending = terminalEnding({
      ...terminal,
      state: "failed",
      message: "Folder not found",
    })
    expect(ending?.tone).toBe("danger")
    expect(ending && endingText(ending)).toBe("Failed to start · Folder not found")
  })

  it("has none while the shell is starting, running, idle or finished", () => {
    const states = ["starting", "running", "idle", "finished"] as const
    expect(states.map((state) => terminalEnding({ ...terminal, state }))).toEqual([
      null,
      null,
      null,
      null,
    ])
  })

  it("reads each state as a phase for tabs and windows", () => {
    expect(terminalPhase({ ...terminal, state: "starting" })).toBe("starting")
    expect(terminalPhase({ ...terminal, state: "idle" })).toBe("idle")
    expect(terminalPhase({ ...terminal, state: "running" })).toBe("running")
    expect(terminalPhase({ ...terminal, state: "finished" })).toBe("idle")
    expect(
      terminalPhase({
        ...terminal,
        state: "exited",
        exitCode: 1,
        signal: null,
      }),
    ).toBe("ended")
    expect(terminalPhase({ ...terminal, state: "failed", message: "" })).toBe("ended")
  })

  it("reads an agent by what its hooks say: working or idle, a dialog being no phase", () => {
    const agent = (working: boolean, kind?: "permission" | "question") =>
      terminalPhase({
        ...terminal,
        state: "running",
        agent: { working, ...(kind ? { attention: { kind, count: 1 } } : {}) },
      })
    expect(agent(true)).toBe("running")
    expect(agent(false)).toBe("idle")
    // It waits on a dialog: the need mark shows that, the glyph what it does.
    expect(agent(false, "permission")).toBe("idle")
    // Its harness keeps the turn open while the dialog waits, but nothing works until they answer.
    expect(agent(true, "question")).toBe("idle")
    expect(agent(true, "permission")).toBe("idle")
    // A question asked without waiting holds nothing: it works on.
    expect(
      terminalPhase({
        ...terminal,
        state: "running",
        agent: { working: true, attention: { kind: "question", count: 1, detached: true } },
      }),
    ).toBe("running")
  })

  it("is done only from a done input, never from a turn that ended", () => {
    const resting: TerminalMetadata = {
      ...terminal,
      state: "running",
      agent: { working: false, lastTurn: { at: 1, outcome: "completed" } },
    }
    expect(terminalPhase(resting)).toBe("idle")
    expect(terminalPhase(resting, true)).toBe("done")
    expect(terminalPhase({ ...resting, agent: { working: true } }, true)).toBe("running")
  })

  it("says a reset by the calendar day, not by the hours left: 08:00 tomorrow is the weekday", () => {
    const tomorrow = new Date(2026, 9, 25, 8).getTime()
    const evening = new Date(2026, 9, 24, 22).getTime()
    const paused: TerminalMetadata = {
      ...terminal,
      state: "running",
      agent: {
        working: false,
        lastTurn: { at: 1, outcome: "failed", limit: { minutes: 300, resetsAt: tomorrow } },
      },
    }
    const weekday = new Date(tomorrow).toLocaleDateString(undefined, { weekday: "short" })
    expect(pausedText(paused, evening)).toBe(`Paused at its usage limit · resets ${weekday} 08:00`)
    expect(pausedText(paused, new Date(2026, 9, 25, 1).getTime())).toBe(
      "Paused at its usage limit · resets 08:00",
    )
  })

  it("pauses an agent that stopped on a usage limit, until it works again", () => {
    const at = new Date(2026, 9, 25, 15, 40).getTime()
    const limited = (working: boolean): TerminalMetadata => ({
      ...terminal,
      state: "running",
      agent: {
        working,
        lastTurn: {
          at: 1,
          outcome: "failed",
          limit: { minutes: 300, resetsAt: at },
        },
      },
    })
    expect(terminalPhase(limited(false))).toBe("paused")
    // Paused outranks done: what it does now is stopped.
    expect(terminalPhase(limited(false), true)).toBe("paused")
    expect(terminalPhase(limited(true))).toBe("running")
    expect(pausedUntil(limited(false))).toBe(at)
    expect(pausedUntil(limited(true))).toBeUndefined()
    expect(pausedText(limited(false), at - 1)).toBe("Paused at its usage limit · resets 15:40")
    expect(pausedText(limited(true), at - 1)).toBeUndefined()
    // Once the time has passed it says the limit has reset, not a past time.
    expect(pausedText(limited(false), at)).toBe(
      "Paused at its usage limit · it has reset and waits to be continued",
    )
    expect(pausedText(limited(false), at + 1)).not.toContain("resets 15:40")
    // A reset days off says so, as the footer does: a weekday past a day, the days from six.
    const weekday = new Date(at).toLocaleDateString(undefined, { weekday: "short" })
    expect(pausedText(limited(false), at - 2 * day)).toBe(
      `Paused at its usage limit · resets ${weekday} 15:40`,
    )
    expect(pausedText(limited(false), at - 6 * day)).toBe(
      "Paused at its usage limit · resets in 6d · 15:40",
    )
    // Later today is the clock alone.
    expect(pausedText(limited(false), at - hour)).toBe("Paused at its usage limit · resets 15:40")
    // Limited with no window known has no time to show.
    expect(
      terminalPhase({
        ...terminal,
        state: "running",
        agent: {
          working: false,
          lastTurn: { at: 1, outcome: "failed", limited: true },
        },
      }),
    ).toBe("idle")
  })

  it("reads an agent Novadeck hears nothing from as unheard, any other program as running", () => {
    const running = (process: string) => ({
      ...terminal,
      state: "running" as const,
      process,
    })
    for (const agent of ["claude", "codex", "agy"])
      expect(terminalPhase(running(agent)), agent).toBe("unheard")
    expect(terminalPhase(running("vim"))).toBe("running")
    expect(terminalPhase({ ...running("claude"), agent: { working: false } })).toBe("idle")
    expect(unheardText(running("codex"))).toBe(
      "Not reporting · Novadeck can't hear from this agent",
    )
    expect(unheardText(running("vim"))).toBeUndefined()
    // Once it has exited, it has ended, whatever it was.
    expect(
      terminalPhase({
        ...terminal,
        process: "claude",
        state: "exited",
        exitCode: 1,
        signal: null,
      }),
    ).toBe("ended")
  })

  it("says what an agent waits on the person for", () => {
    const waiting = (kind: "permission" | "question", count: number) =>
      attentionText({
        ...terminal,
        state: "running",
        agent: { working: true, attention: { kind, count } },
      })
    expect(waiting("permission", 1)).toBe("Needs permission")
    expect(waiting("question", 2)).toBe("Asks a question · 2 waiting")
    expect(attentionText({ ...terminal, state: "running" })).toBeUndefined()
  })
})

describe("a command run in the agent's shell mode", () => {
  const shellCommand = { command: "sleep 15", since: 1 }
  const agent = (status: Partial<AgentStatus> = {}, shell = true): TerminalMetadata => ({
    ...terminal,
    state: "running",
    process: "claude",
    agent: { working: false, ...(shell ? { shellCommand } : {}), ...status },
  })

  it("reads as running while it runs, whether the turn is idle or its done mark stands", () => {
    expect(terminalPhase(agent())).toBe("running")
    expect(terminalPhase(agent(), true)).toBe("running")
    expect(terminalPhase(agent({}, false))).toBe("idle")
    expect(terminalPhase(agent({}, false), true)).toBe("done")
  })

  it("is no turn: the agent does not work, and a dialog still holds it", () => {
    const held = agent({ attention: { kind: "permission", count: 1 } })
    expect(terminalPhase(held)).toBe("idle")
    expect(terminalPhase(agent())).toBe("running")
  })

  it("is described cut to fit, and only while it runs", () => {
    const note = (each: TerminalMetadata) => terminalNote(each, { need: undefined }, undefined).text
    expect(shellCommandText(agent())).toBe("Runs ! sleep 15")
    expect(note(agent())).toBe("Runs ! sleep 15")
    expect(shellCommandText(agent({ shellCommand: { command: "!  echo\n  hi", since: 1 } }))).toBe(
      "Runs ! echo hi",
    )
    const long = shellCommandText(agent({ shellCommand: { command: "x".repeat(200), since: 1 } }))
    expect(long).toHaveLength("Runs ! ".length + 60)
    expect(long?.endsWith("…")).toBe(true)
    expect(note(agent({}, false))).toBeUndefined()
    // A dialog holds the agent: its glyph rests, so the note does not say a command runs.
    expect(note(agent({ attention: { kind: "permission", count: 1 } }))).not.toMatch(/Runs/)
    // Cut by characters, not code units, and an empty box leaves no trailing space.
    const emoji = shellCommandText(agent({ shellCommand: { command: "😀".repeat(100), since: 1 } }))
    expect(emoji).toBe(`Runs ! ${"😀".repeat(59)}…`)
    expect(shellCommandText(agent({ shellCommand: { command: "!", since: 1 } }))).toBe(
      "Runs a shell command",
    )
  })
})

describe("terminal need mark", () => {
  const running = (kind?: "question" | "permission" | "plan"): TerminalMetadata => ({
    ...terminal,
    state: "running",
    process: "claude",
    agent: {
      working: false,
      ...(kind ? { attention: { kind, count: 1 } } : {}),
    },
  })

  it.each([
    ["a question", running("question"), undefined, "ask"],
    ["a permission", running("permission"), undefined, "unblock"],
    ["a plan", running("plan"), undefined, "unblock"],
    ["a row's ask", running(), "ask", "ask"],
    ["a row's unblock", running(), "unblock", "unblock"],
    ["a question over an unblock row", running("question"), "unblock", "unblock"],
    ["a permission over an ask row", running("permission"), "ask", "unblock"],
    ["a question over an ask row", running("question"), "ask", "ask"],
    ["nothing", running(), undefined, undefined],
    [
      "a startup screen",
      { ...running(), agent: { working: false, startup: "startup" } },
      undefined,
      "unblock",
    ],
    ["a dialog of an ended terminal", { ...running("plan"), state: "idle" }, undefined, undefined],
  ] as const)("reads %s", (_, metadata, inbox, need) => {
    expect(terminalNeedMark(metadata as TerminalMetadata, inbox)).toBe(need)
  })

  it("says the need in words, the kind first and the row's subject after it", () => {
    expect(needText(running(), "ask", "Where should feedback go?")).toBe(
      "Asks: Where should feedback go?",
    )
    // An Inbox unblock that is no dialog (a held message, a sign-in, a limit).
    expect(needText(running(), "unblock", "wrangler login")).toBe("Needs you: wrangler login")
    expect(needText(running("permission"), "unblock")).toBe("Needs permission")
    expect(needText(running(), "ask")).toBe("Asks a question")
    expect(needText(running(), "unblock")).toBe("Needs you")
    expect(needText(running(), undefined)).toBeUndefined()
  })

  it("keeps the kind of the dialog when its Inbox entry arrives with a subject", () => {
    // The dialog alone, as it shows for its first moments.
    expect(needText(running("permission"), undefined)).toBe("Needs permission")
    // The same dialog once its row exists, still a permission, now with its subject.
    expect(needText(running("permission"), "unblock", "pnpm test …", "permission")).toBe(
      "Needs permission: pnpm test …",
    )
    expect(needText(running("plan"), undefined)).toBe("Plan ready for review")
    expect(needText(running("plan"), "unblock", "Checkout flow", "plan")).toBe(
      "Plan ready for review: Checkout flow",
    )
    expect(needText(running("question"), undefined)).toBe("Asks a question")
    expect(needText(running("question"), "ask", "Which?", "question")).toBe("Asks: Which?")
    // The row without the dialog showing (it ended or was answered in the TUI) keeps its kind.
    expect(needText(running(), "unblock", "pnpm test …", "permission")).toBe(
      "Needs permission: pnpm test …",
    )
    expect(needText(running(), "unblock", undefined, "plan")).toBe("Plan ready for review")
    expect(needText(running(), "ask", undefined, "question")).toBe("Asks a question")
  })

  it("takes the words from whichever source decided the mark", () => {
    // A live dialog that wins over an Inbox ask says what the dialog says.
    expect(needText(running("plan"), "ask", "Which?")).toBe("Plan ready for review")
    expect(needText(running("permission"), "ask", "Which?")).toBe("Needs permission")
    // An Inbox unblock wins over a live question, with its own subject and no borrowed kind.
    expect(needText(running("question"), "unblock", "wrangler login")).toBe(
      "Needs you: wrangler login",
    )
    // A row that is no dialog doesn't borrow the live dialog's kind either.
    expect(needText(running("permission"), "unblock", "wrangler login")).toBe(
      "Needs you: wrangler login",
    )
    expect(needText(running("question"), "ask")).toBe("Asks a question")
    // An Inbox unblock without words, over a live question, doesn't borrow the question's.
    expect(needText(running("question"), "unblock")).toBe("Needs you")
  })

  it("words a done tab as a report, a failed one as an error", () => {
    expect(doneText()).toBe("Done · reported")
    expect(doneText(true)).toBe("Stopped with an error · reply unread")
  })
})

describe("joinNote", () => {
  it("lowercases the parts after the first and drops the missing", () => {
    expect(joinNote(["Needs you", "Paused at its usage limit · resets 15:40"])).toBe(
      "Needs you, paused at its usage limit · resets 15:40",
    )
    expect(joinNote([undefined, "Done · reported"])).toBe("Done · reported")
    expect(joinNote(["Asks: Which?", undefined])).toBe("Asks: Which?")
  })
})

describe("waitingAgents", () => {
  const job = {
    id: "j",
    description: "Watch CI",
    command: "gh pr checks",
    since: 1,
    until: null,
  }
  const waiting = (attention?: AgentStatus["attention"]): TerminalMetadata => ({
    ...terminal,
    state: "running",
    process: "claude",
    agent: {
      working: false,
      waiting: { jobs: [job], wake: null },
      ...(attention && { attention }),
    },
  })

  it("counts an agent that waits on a job, but not one held on a dialog", () => {
    const held = waiting({ kind: "permission", count: 1 })
    expect(terminalPhase(held)).toBe("waiting")
    expect(waitingAgents([waiting(), held])).toEqual([waiting()])
    // A question it asked without waiting holds it on nothing.
    const asked = waiting({ kind: "question", count: 1, detached: true })
    expect(waitingAgents([asked])).toEqual([asked])
  })
})

describe("a terminal's note", () => {
  const at = new Date(2026, 9, 26, 15, 40).getTime()
  const now = at - 60_000
  const agent = (fields: Partial<AgentStatus> = {}): TerminalMetadata => ({
    ...terminal,
    state: "running",
    process: "claude",
    agent: { working: false, ...fields },
  })
  const quiet = { need: undefined } as const

  it("says which screen holds an agent before its first session, marked as needing the person", () => {
    expect(terminalNote(agent({ startup: "startup" }), quiet, undefined, now)).toMatchObject({
      phase: "idle",
      need: "unblock",
      text: "Waiting at its startup screen",
    })
    expect(terminalNote(agent({ startup: "sign-in" }), quiet, undefined, now).text).toBe(
      "Waiting for you to sign in, in its terminal",
    )
  })

  it("says Novadeck's hooks don't run for it, and what the person can do", () => {
    expect(terminalNote(agent({ startup: "hooks" }), quiet, undefined, now)).toMatchObject({
      need: "unblock",
      text: "Novadeck's hooks are off for it in your settings, so messages and the Inbox can't reach it",
    })
    const codex = { ...agent({ startup: "hooks" }), process: "codex" }
    expect(terminalNote(codex, quiet, undefined, now).text).toBe(
      "Novadeck's hooks aren't trusted · Trust them in its hooks review or /hooks",
    )
  })

  it("is a bare idle terminal with nothing to say", () => {
    expect(terminalNote(agent(), quiet, undefined, now)).toEqual({
      phase: "idle",
      need: undefined,
      snoozed: false,
      failed: false,
      brightened: false,
      text: undefined,
    })
  })

  it("shows what it needs, snoozed, as such: no mark, its dialog's either, and says so", () => {
    const asking = agent({ attention: { kind: "permission", count: 1 } })
    const snoozedRequest = {
      need: undefined,
      subject: "pnpm lint",
      snoozed: true,
      snoozedRequests: 1,
    } as const
    expect(terminalNote(asking, snoozedRequest, undefined, now)).toMatchObject({
      need: undefined,
      snoozed: true,
      text: "Snoozed: pnpm lint",
    })
    // A dialog more than the snoozed requests, as a new prompt or one behind a snoozed ask
    // that is no request, is marked at once.
    const two = agent({ attention: { kind: "question", count: 2 } })
    expect(terminalNote(two, snoozedRequest, undefined, now)).toMatchObject({
      need: "ask",
      snoozed: false,
    })
    expect(
      terminalNote(asking, { ...snoozedRequest, snoozedRequests: 0 }, undefined, now),
    ).toMatchObject({ need: "unblock", snoozed: false })
    // Beside an ask it hasn't snoozed, the snoozed request's dialog makes no mark: the ask's.
    expect(
      terminalNote(asking, { need: "ask", subject: "Which?", snoozedRequests: 1 }, undefined, now),
    ).toMatchObject({ need: "ask", snoozed: false, text: "Asks: Which?" })
    // What it needs and hasn't snoozed is marked as ever.
    expect(
      terminalNote(asking, { need: "ask", subject: "Which?", snoozed: true }, undefined, now),
    ).toMatchObject({ need: "unblock", snoozed: false })
  })

  it("says the need first, then what the terminal does", () => {
    const paused = agent({
      lastTurn: {
        at: 1,
        outcome: "failed",
        limit: { minutes: 300, resetsAt: at },
      },
    })
    expect(
      terminalNote(paused, { need: "unblock", subject: "wrangler login" }, undefined, now),
    ).toMatchObject({
      phase: "paused",
      need: "unblock",
      text: "Needs you: wrangler login, paused at its usage limit · resets 15:40",
    })
  })

  it("words a done report and a stopped turn apart, and a reply unread beside neither", () => {
    expect(terminalNote(agent({ reported: true }), quiet, undefined, now)).toMatchObject({
      phase: "done",
      failed: false,
      text: "Done · reported",
    })
    // The report stands while the agent rests; at work again, it is a running agent.
    expect(
      terminalNote(agent({ reported: true, working: true }), quiet, undefined, now),
    ).toMatchObject({
      phase: "running",
    })
    expect(terminalNote(agent(), quiet, "failed", now)).toMatchObject({
      phase: "done",
      failed: true,
      text: "Stopped with an error · reply unread",
    })
    expect(terminalNote(agent(), quiet, "unread", now)).toMatchObject({
      phase: "idle",
      brightened: true,
      text: "Reply unread",
    })
  })

  it("keeps a failed turn the person has read marked while its agent rests on it", () => {
    // An API error ended the turn, and the person looked, which read its entry: the agent
    // still sits on the error, so its tab says so, as a done report stands once seen.
    const lastTurn = {
      at: now - 60_000,
      outcome: "failed",
      error: "API Error: 529 Overloaded",
    } as const
    const failed = agent({ lastTurn })
    expect(terminalNote(failed, quiet, undefined, now)).toMatchObject({
      phase: "done",
      failed: true,
      brightened: false,
      text: "Stopped with an error",
    })
    // At work again, it is a running agent; a turn it ended otherwise marks nothing.
    expect(terminalNote(agent({ working: true, lastTurn }), quiet, undefined, now)).toMatchObject({
      phase: "running",
      failed: false,
    })
    for (const outcome of ["completed", "interrupted", "unknown"] as const)
      expect(
        terminalNote(agent({ lastTurn: { at: 1, outcome } }), quiet, undefined, now),
        outcome,
      ).toMatchObject({ phase: "idle", failed: false })
    // A usage limit is a pause, not an error, with or without a window to wait for.
    const limited = agent({ lastTurn: { at: 1, outcome: "failed", limited: true } })
    expect(terminalNote(limited, quiet, undefined, now)).toMatchObject({
      phase: "idle",
      failed: false,
    })
    // What its failed turn left running wakes it by itself: it waits on that, not on the person.
    const waits = agent({
      lastTurn: { at: now - 60_000, outcome: "failed" },
      waiting: {
        jobs: [
          { id: "j1", description: null, command: "pnpm test", since: now - 60_000, until: null },
        ],
        wake: null,
      },
    })
    expect(terminalNote(waits, quiet, undefined, now)).toMatchObject({
      phase: "waiting",
      failed: false,
    })
  })

  it("shows no reply unread on an agent that works, nor a need on an ended terminal", () => {
    expect(terminalNote(agent({ working: true }), quiet, "unread", now)).toMatchObject({
      phase: "running",
      brightened: false,
      text: undefined,
    })
    const ended = {
      ...terminal,
      state: "exited" as const,
      exitCode: 1,
      signal: null,
    }
    expect(terminalNote(ended, { need: "ask" }, undefined, now)).toMatchObject({
      phase: "ended",
      need: undefined,
    })
  })

  it("says an agent Novadeck can't hear from before anything of its state", () => {
    const unheard = {
      ...terminal,
      state: "running" as const,
      process: "claude",
    }
    expect(terminalNote(unheard, quiet, "unread", now).text).toBe(
      "Not reporting · Novadeck can't hear from this agent",
    )
  })

  it("gives the glance of a terminal the same, without the words", () => {
    const marks = { need: "ask" } as const
    const { text: _, ...glance } = terminalNote(agent({ reported: true }), marks, "failed", now)
    expect(terminalGlance(agent({ reported: true }), marks, "failed", now)).toEqual(glance)
  })

  context("when its agent sleeps", () => {
    const asleep: TerminalMetadata = { ...terminal, state: "sleeping", agent: "claude" }
    const marks = { need: undefined }

    it("reads as asleep, never as starting, and waking once its shell starts to resume it", () => {
      expect(terminalPhase(asleep)).toBe("sleeping")
      expect(terminalPhase({ ...terminal, state: "starting" })).toBe("starting")
      expect(terminalPhase({ ...terminal, state: "starting", restoredProcess: "claude" })).toBe(
        "waking",
      )
      expect(terminalPhase({ ...terminal, state: "starting", restoredProcess: "vim" })).toBe(
        "starting",
      )
    })

    it("says it is waking after its ask, set apart by a dot", () => {
      const waking: TerminalMetadata = { ...terminal, state: "starting", restoredProcess: "claude" }
      expect(terminalNote(waking, { need: "ask", subject: "Which one?" }, undefined).text).toBe(
        "Asks: Which one? · Waking…",
      )
      expect(terminalNote(waking, { need: undefined }, undefined).text).toBe("Waking…")
    })

    it("keeps its done report and its ask, saying it is asleep after them", () => {
      expect(terminalNote(asleep, marks, undefined).text).toBe("Asleep · wakes when you open it")
      expect(terminalNote(asleep, marks, "unread").text).toBe("Asleep · reply unread")
      const reported: TerminalMetadata = { ...asleep, reported: true }
      expect(terminalNote(reported, marks, undefined)).toMatchObject({
        phase: "done",
        text: "Done · reported · asleep",
      })
      expect(terminalNote(asleep, { need: "ask", subject: "Which one?" }, undefined)).toMatchObject(
        {
          phase: "sleeping",
          need: "ask",
          text: "Asks: Which one? · asleep",
        },
      )
    })

    it("keeps an error it rests on through its sleep, as a done report", () => {
      const failed: TerminalMetadata = { ...asleep, failed: true }
      expect(terminalNote(failed, marks, undefined)).toMatchObject({
        phase: "done",
        failed: true,
        text: "Stopped with an error · asleep",
      })
      expect(terminalNote(failed, marks, "failed").text).toBe(
        "Stopped with an error · reply unread · asleep",
      )
    })
  })
})

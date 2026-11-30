import { describe, expect, it } from "../test.js"
import {
  atTurnStart,
  backstopPrompts,
  afterSummary,
  drifted,
  companionNotice,
  inboxNotice,
  fired,
  noNudges,
  noticesAt,
  sessionBegan,
  sessionResumed,
  nudgeText,
  personPrompted,
  take,
  worktreesDigests,
  worktreesDue,
  worktreesEarlyNotice,
  worktreesGitlessNotice,
  worktreesOffNotice,
  worktreesOnNotice,
  type Facts,
  type Nudges,
  type Trigger,
} from "./nudges.js"
import { noTroubles } from "./troubles.js"
import { busiestFolders, tallied, type Work } from "./work.js"

const facts: Facts = { plan: "Pagination", folder: "/w/src/api", branch: "feat/paging" }

/** A trigger firing, a session beginning at the epoch. */
const raise = (nudges: Nudges, trigger: Trigger): Nudges =>
  trigger === "session" ? sessionBegan(nudges, 0) : fired(nudges, trigger)

/** Whether the next quiet prompt nudges, and the nudges after it. */
const quietly = (nudges: Nudges) => take(nudges, true)

describe("nudges to describe a terminal", () => {
  it("add nothing while no trigger fired", () => {
    expect(quietly(noNudges)).toEqual({
      nudge: false,
      companion: false,
      summarize: false,
      worktrees: null,
      pages: [],
      nudges: noNudges,
    })
    expect(quietly(personPrompted(afterSummary(noNudges, facts)))).toMatchObject({ nudge: false })
  })

  it("nudge once for each trigger, then wait for the next", () => {
    for (const trigger of ["session", "compaction", "drift", "prompts"] as const) {
      const first = quietly(raise(noNudges, trigger))
      expect(first.nudge).toBe(true)
      // Ignored: nothing more until another trigger fires.
      expect(quietly(first.nudges).nudge).toBe(false)
      expect(quietly(raise(first.nudges, trigger)).nudge).toBe(true)
    }
    // Triggers that fire together nudge once.
    const both = quietly(fired(sessionBegan(noNudges, 0), "compaction"))
    expect(both.nudge).toBe(true)
    expect(quietly(both.nudges).nudge).toBe(false)
  })

  it("wait for an answer that will reach the hook in time", () => {
    const pending = sessionBegan(noNudges, 0)
    const late = take(pending, false)
    expect(late).toEqual({
      nudge: false,
      companion: false,
      summarize: false,
      worktrees: null,
      pages: [],
      nudges: pending,
    })
    expect(quietly(late.nudges).nudge).toBe(true)
  })

  it("share the answer with messages: the summary's request first, then the bar and Inbox, the rest later", () => {
    const pending = sessionBegan(noNudges, 0)
    // Beside a long delivery only the summary's request fits: the bar and Inbox wait.
    const tight = take(pending, true, (took) => !took.companion)
    expect(tight).toMatchObject({ nudge: true, summarize: true, companion: false })
    expect(tight.nudges).toMatchObject({ pending: [], companion: true })
    // The next turn, with room, tells of them.
    expect(quietly(tight.nudges)).toMatchObject({ nudge: true, summarize: false, companion: true })
    // With no room at all, everything waits.
    const full = take(pending, true, () => false)
    expect(full.nudge).toBe(false)
    expect(full.nudges).toMatchObject({ pending: ["session"], companion: true })
  })

  it("are cleared by a describe, which drift is then measured from", () => {
    const after = afterSummary(noNudges, facts)
    expect(after).toEqual({
      pending: [],
      prompts: 0,
      baseline: facts,
      driftedTo: null,
      companion: false,
      troubles: noTroubles,
      since: 0,
    })
    expect(quietly(drifted(after, facts)).nudge).toBe(false)
  })

  it("nudge once when the plan, the main folder or the branch drifts from the last describe", () => {
    for (const change of [
      { plan: "Caching" },
      { folder: "/w/web" },
      { branch: "main" },
    ] satisfies Partial<Facts>[]) {
      const moved = { ...facts, ...change }
      const once = quietly(drifted(afterSummary(noNudges, facts), moved))
      expect(once.nudge).toBe(true)
      // The same drift never fires again; a further one does.
      expect(quietly(drifted(once.nudges, moved)).nudge).toBe(false)
      expect(quietly(drifted(once.nudges, { ...moved, branch: "other" })).nudge).toBe(true)
    }
    // Before any describe there is nothing to drift from.
    expect(quietly(drifted(noNudges, facts)).nudge).toBe(false)
  })

  it("nudge as a backstop after enough of the person's prompts since the last describe", () => {
    let nudges = afterSummary(noNudges, facts)
    for (let count = 1; count < backstopPrompts; count += 1) nudges = personPrompted(nudges)
    expect(quietly(nudges).nudge).toBe(false)
    nudges = personPrompted(nudges)
    const backstop = quietly(nudges)
    expect(backstop.nudge).toBe(true)
    // Ignored, it waits for as many prompts again.
    nudges = backstop.nudges
    for (let count = 1; count < backstopPrompts; count += 1) nudges = personPrompted(nudges)
    expect(quietly(nudges).nudge).toBe(false)
    expect(quietly(personPrompted(nudges)).nudge).toBe(true)
  })
})

describe("drift", () => {
  it("fires once when the work goes back and forth between two folders", () => {
    // The critic's probe: red/green, a test folder then the code, uneven counts.
    let folders: Work["folders"] = { "/r/src": 1 }
    let nudges = afterSummary(noNudges, { plan: null, folder: "/r/src", branch: "main" })
    let nudged = 0
    for (let prompt = 0; prompt < 20; prompt += 1) {
      const folder = prompt % 2 ? "/r/src" : "/r/test"
      folders = tallied(tallied(folders, folder), folder)
      const [main] = busiestFolders(folders, 1)
      const after = quietly(drifted(nudges, { plan: null, folder: main!.folder, branch: "main" }))
      nudges = after.nudges
      if (after.nudge) nudged += 1
    }
    expect(nudged).toBeLessThanOrEqual(1)
  })

  it("takes what isn't known, as a branch not read in time or no folder yet, for no change", () => {
    const after = afterSummary(noNudges, facts)
    for (const unknown of [{ plan: null }, { folder: null }, { branch: null }])
      expect(quietly(drifted(after, { ...facts, ...unknown })).nudge).toBe(false)
    // Nor is something known now a change from nothing known at the describe.
    expect(
      quietly(drifted(afterSummary(noNudges, { plan: null, folder: null, branch: null }), facts))
        .nudge,
    ).toBe(false)
  })
})

describe("a session resumed after a restart", () => {
  it("hears nothing again, and measures drift from the facts it is first read at", () => {
    // What a summary set went with the runner: the restored terminal starts afresh.
    const resumed = sessionResumed(noNudges, 0)
    expect(quietly(resumed).nudge).toBe(false)
    const seeded = drifted(resumed, facts)
    expect(seeded.baseline).toEqual(facts)
    expect(quietly(seeded).nudge).toBe(false)
    // Its work moving on from there nudges, as after a summary.
    const moved = quietly(drifted(seeded, { ...facts, folder: "/w/src/ui" }))
    expect(moved.nudge).toBe(true)
    expect(moved.summarize).toBe(true)
  })

  it("keeps a baseline it still has", () => {
    const summarized = afterSummary(noNudges, facts)
    const resumed = sessionResumed(summarized, 0)
    expect(quietly(drifted(resumed, { ...facts, branch: "main" })).nudge).toBe(true)
  })
})

describe("a prompt's nudge", () => {
  it("counts the prompt, looks at drift, and nudges only an answer with nothing else", () => {
    const moved = { ...facts, branch: "main" }
    const busy = atTurnStart(afterSummary(noNudges, facts), {
      person: true,
      inTime: false,
      facts: moved,
    })
    expect(busy.nudge).toBe(false)
    expect(busy.nudges).toMatchObject({ prompts: 1, pending: ["drift"] })
    expect(atTurnStart(busy.nudges, { person: true, inTime: true })).toMatchObject({
      nudge: true,
      nudges: { prompts: 2, pending: [] },
    })
  })

  it("nudges at a turn the doorbell began, which counts nothing toward the backstop", () => {
    // An agent its lead started: its first turn is the doorbell's, with the brief.
    const rung = atTurnStart(sessionBegan(noNudges, 0), {
      person: false,
      inTime: true,
      unsummarized: true,
    })
    expect(rung).toMatchObject({ nudge: true, summarize: true, companion: true })
    expect(rung.nudges.prompts).toBe(0)
  })

  it("asks for a summary at every prompt while there is none, until the agent gives one", () => {
    // The first prompt was only a question: the agent put the session's nudge off.
    const first = atTurnStart(sessionBegan(noNudges, 0), {
      person: true,
      inTime: true,
      unsummarized: true,
    })
    expect(first).toMatchObject({ nudge: true, summarize: true })
    // The work comes in the next prompt, long before the backstop.
    const second = atTurnStart(first.nudges, { person: true, inTime: true, unsummarized: true })
    expect(second).toMatchObject({ nudge: true, summarize: true, companion: false })
    // One that carries messages waits, and the next quiet one asks.
    const busy = atTurnStart(second.nudges, { person: true, inTime: false, unsummarized: true })
    expect(busy.nudge).toBe(false)
    expect(
      atTurnStart(busy.nudges, { person: true, inTime: true, unsummarized: true }).summarize,
    ).toBe(true)
    // A summary clears what waited, and from then on only the usual triggers ask.
    expect(busy.nudges.pending).toEqual(["unsummarized"])
    const summarized = afterSummary(busy.nudges, facts)
    expect(atTurnStart(summarized, { person: true, inTime: true, unsummarized: false }).nudge).toBe(
      false,
    )
  })
})

describe("a nudge", () => {
  it("asks for a summary while there is none, as Novadeck's Describe notice", () => {
    const text = nudgeText({ summary: null, title: null })
    expect(text).toMatch(/^Novadeck · Describe\nThis terminal has no/)
    expect(text).toContain("describe tool")
    expect(text).not.toContain("automatic notice")
    expect(text).not.toContain("asked")
  })

  it("tells a session of the bar and the Inbox when it begins or forgot, then only of the description", () => {
    const current = { summary: null, title: null }
    for (const trigger of ["session", "compaction"] as const) {
      const taken = quietly(raise(noNudges, trigger))
      expect(taken).toMatchObject({ nudge: true, companion: true, summarize: true })
      expect(noticesAt(taken, current).split("\n\n")).toEqual([
        companionNotice,
        inboxNotice,
        nudgeText(current),
      ])
      expect(quietly(taken.nudges).nudge).toBe(false)
    }
    for (const trigger of ["drift", "prompts"] as const) {
      const taken = quietly(raise(noNudges, trigger))
      expect(taken).toMatchObject({ companion: false, summarize: true })
      expect(noticesAt(taken, current)).toBe(nudgeText(current))
    }
    expect(companionNotice).toMatch(/^Novadeck · Show\n/)
    expect(
      companionNotice
        .split("\n")
        .slice(2)
        .every((line) => line.startsWith("→ ")),
    ).toBe(true)
    expect(companionNotice).not.toContain("report")
    expect(companionNotice).toContain(
      "When they ask to see an existing file or page, or the working tree's changes, that is a deliverable too.",
    )
    expect(companionNotice).toContain("To show a change, show the working tree's changes")
    for (const words of ["whatever they ask to see", "once a piece of work is done"])
      expect(companionNotice).not.toContain(words)
    for (const kind of ["an image or screenshot", "a mockup or diagram", "a rendered document"])
      expect(companionNotice).toContain(kind)
    for (const word of [
      "show tool",
      "A deliverable is a file or page the task itself calls for that your reply can't carry",
      "not each file you touch",
      "a page you serve or just deployed",
      "A link to someone else's site",
      "diff",
      "open",
      "close",
    ])
      expect(companionNotice).toContain(word)
    expect(inboxNotice).toMatch(/^Novadeck · Inbox\n/)
    expect(
      inboxNotice
        .split("\n")
        .slice(2)
        .every((line) => line.startsWith("→ ")),
    ).toBe(true)
    for (const words of [
      "The user's Inbox gets a copy of your questions and reports for when they're away from this terminal",
      "Make every question your turn ends waiting on, such as which option to take, an ask too, whether or not they're here, unless the question is already an open ask.",
      'Three things get no ask: a closing offer like "anything else?"',
      "an action your harness already prompts them for",
      "a question you ask with your harness's own question tool as you normally would",
      "Novadeck shows that last one as it is",
      "With a lead, use ask, tell and done all the same, and send your lead your report and questions too",
      "Approvals of actions are still only the user's",
      "What you put in the Inbox is an extra copy, made before your final reply",
      "That reply says it all as fully as it would without Novadeck, and never mentions the Inbox or what you put there",
      "is an ask with the action shape",
      "Never ask for a secret value",
      "report it with done, your own short report",
      "Not when you answer a question or finish a step",
      "When the user writes to you here, Novadeck takes your open asks out of their Inbox and tells you",
      "Ask again only what their message leaves open",
      "If they answer one here and no such notice came, withdraw it yourself",
    ])
      expect(inboxNotice).toContain(words)
    // What the Inbox is for, never when to stop, what to decide alone or what to ship.
    for (const words of [
      "rarely watch",
      "aren't blocking",
      "keep going",
      "keep working",
      "Stop only",
      "without stopping your work",
      "go ahead with it",
      "pull request",
    ])
      expect(inboxNotice).not.toContain(words)
    for (const native of ["AskUserQuestion", "request_user_input", "ask_question"])
      expect(inboxNotice).not.toContain(native)
  })

  it("still tells of the bar after a describe came before the first quiet prompt", () => {
    const current = { summary: "Builds the API.", title: "API" }
    // The session's first prompt carried a message, then the agent afterSummary itself.
    const busy = take(sessionBegan(noNudges, 0), false)
    const after = afterSummary(busy.nudges, facts)
    expect(after.pending).toEqual([])
    const taken = quietly(after)
    expect(taken).toMatchObject({ nudge: true, companion: true, summarize: false })
    expect(noticesAt(taken, current)).toBe(`${companionNotice}\n\n${inboxNotice}`)
    expect(quietly(taken.nudges).nudge).toBe(false)
  })

  it("shows the current description later, to update only for another subject or what a summary leaves out", () => {
    const text = nudgeText({ summary: "Users API.\nPaging done, #12 in CI.", title: "Users API" })
    expect(text).toBe(
      "Novadeck · Describe\nThis terminal's title is " +
        '"Users API" and its summary is "Users API. Paging done, #12 in CI.".\n' +
        "→ If the work here is now about something else, or the title or summary holds " +
        "status, PR or issue numbers, or details, update them with Novadeck's describe tool: " +
        "a title and a summary, each one short line on its subject. Progress alone is no " +
        "reason to update them.",
    )
  })

  it("asks a terminal with a summary and no title for the title, as it comes with each prompt", () => {
    const text = nudgeText({ summary: "Users API.", title: null })
    expect(text).toContain('summary is "Users API.", but it has no title yet')
    expect(text).toMatch(/^Novadeck · Describe\n/)
    expect(text).toContain("Call Novadeck's describe tool now")
    expect(text).toContain("until you describe")
    expect(text).not.toContain("can be ignored")
  })

  it("asks for the first summary as one short line on the work's subject, not its status", () => {
    const text = nudgeText({ summary: null, title: null })
    expect(text).toMatch(/^Novadeck · Describe\nThis terminal has no summary yet\./)
    expect(text).toContain("one short line on what the work here is about, at a high level")
    expect(text).toContain("no status, PR or issue numbers, or details")
  })

  it("asks for a title and a summary at once, before the agent goes on with its work", () => {
    const text = nudgeText({ summary: null, title: null })
    expect(text).toContain(
      "Once you've been given work, call Novadeck's describe tool now, before you go on with it, with a title and a summary. The title and the summary are each one short line",
    )
    expect(text).toContain("Novadeck names this terminal with the title when nothing else has")
    expect(text).not.toContain("When it suits")
  })

  it("lets an agent given no work yet let the first-summary ask be, with no placeholder to quiet it", () => {
    const text = nudgeText({ summary: null, title: null })
    expect(text).toContain(
      "Work is any task, investigation, review, design discussion or question you'll dig into.",
    )
    expect(text).toContain(
      "Until then, such as with only a greeting or a quick question you answer at once, let " +
        "this notice be. Don't make up a title or summary to quiet it. This notice comes " +
        "with each prompt until you describe.",
    )
  })
})

describe("the worktrees notice", () => {
  it("states that worktrees are the default and the user's words decide otherwise, with the facts an agent works with", () => {
    expect(worktreesOnNotice).toMatch(
      /^Novadeck · Worktrees\nAgent worktrees are on: this terminal's changes go in a worktree, not in its checkout, unless the user's own words say otherwise/,
    )
    for (const words of [
      "open_worktree",
      "take_worktree",
      "one for each repository you change",
      "unless the user's own words say otherwise (told to work in place, or in a given folder, you do)",
      "→ Before you change a file, open a worktree with open_worktree",
      "A worktree's home is the branch its work belongs on",
      "Novadeck shows the worktree merged once its home holds its work",
      "→ Name branches as the repository's own instructions say",
      "absolute paths and git -C <worktree> for git rather than cd",
      "open_worktree lists them",
      "give_worktree hands a worktree to whoever continues the work",
    ])
      expect(worktreesOnNotice).toContain(words)
    // It states and offers, never orders, and prescribes no way to land the work: some
    // sandboxes (Codex's workspace-write) can't commit, and merges and pull requests are the
    // person's to ask for.
    expect(worktreesOnNotice).not.toMatch(/commit|merge into|pull request|\bPR\b/i)
    expect(worktreesOnNotice).not.toMatch(/\b(must|never)\b/i)
    expect(worktreesOffNotice).toBe(
      "Novadeck · Worktrees\nAgent worktrees are off now. Worktrees you already have stay as they are.\n→ Work in your terminal's own checkout.",
    )
    expect(worktreesDigests.on).not.toBe(worktreesDigests.off)
  })

  it("is the on notice whole, with the fact that files outside any repository are changed in place", () => {
    expect(worktreesGitlessNotice).toContain(
      "This terminal's folder isn't in a git repository, so files outside any repository are changed in place. open_worktree's repo takes a folder in a repository.",
    )
    // Everything the on notice offers stays: the default, the user's words, home, every action.
    const lines = (text: string) => text.split("\n").filter((each) => each.startsWith("→ "))
    expect(lines(worktreesGitlessNotice)).toEqual(lines(worktreesOnNotice))
    expect(lines(worktreesGitlessNotice).join("\n")).toContain("one for each repository you change")
    expect(worktreesGitlessNotice).toContain("git -C <worktree>")
    expect(worktreesGitlessNotice).toContain("instruction files")
    expect(worktreesGitlessNotice).toContain("unless the user's own words say otherwise")
    expect(worktreesGitlessNotice).toContain(
      "for a repository's files, this terminal's changes go in a worktree, not in its checkout",
    )
    expect(worktreesGitlessNotice).not.toMatch(/commit|pull request|\bPR\b/i)
    expect(
      noticesAt(
        { companion: false, summarize: false, pages: [], worktrees: "gitless" },
        { summary: "s", title: "t" },
      ),
    ).toBe(worktreesGitlessNotice)
    expect(new Set(Object.values(worktreesDigests)).size).toBe(4)
  })

  it("words home as the code decides it, briefly", () => {
    expect(worktreesOnNotice).toContain(
      "the one you give as home or name in from, else the checked-out branch when it starts from this folder's HEAD, else main",
    )
    expect(worktreesOnNotice).not.toContain("the branch it started from")
  })

  it("is the gitless notice while the folder is in no repository, and the on notice again once it is in one", () => {
    const { on, gitless, off } = worktreesDigests
    expect(worktreesDue(true, undefined, true, true, false)).toBe("gitless")
    expect(worktreesDue(true, gitless, true, true, false)).toBeNull()
    // A moved folder is told as it changes (and each turn where injections last one call).
    expect(worktreesDue(true, gitless, true, true, true)).toBe("on")
    expect(worktreesDue(true, on, true, true, false)).toBe("gitless")
    expect(worktreesDue(true, gitless, false, true, false)).toBe("gitless")
    // A folder that can't be told keeps what the session was told, else the on notice.
    expect(worktreesDue(true, gitless, true, true, undefined)).toBeNull()
    expect(worktreesDue(true, on, true, true, undefined)).toBeNull()
    expect(worktreesDue(true, undefined, true, true, undefined)).toBe("on")
    // A session that can't use worktrees yet hears the early notice whatever its folder is.
    expect(worktreesDue(true, undefined, true, false, false)).toBe("early")
    // Off: a session told either notice offered the tools, so it hears so once.
    expect(worktreesDue(false, gitless, true, true, false)).toBe("off")
    expect(worktreesDue(false, on, true, true, true)).toBe("off")
    expect(worktreesDue(false, off, true, true, false)).toBeNull()
  })

  it("is due once for a session that holds it, when it begins or forgot, and when the setting flips", () => {
    const { on, off } = worktreesDigests
    expect(worktreesDue(false, undefined, true)).toBeNull()
    expect(worktreesDue(false, off, true)).toBeNull()
    expect(worktreesDue(true, undefined, true)).toBe("on")
    expect(worktreesDue(true, on, true)).toBeNull()
    expect(worktreesDue(true, off, true)).toBe("on")
    expect(worktreesDue(true, "digest of another wording", true)).toBe("on")
    expect(worktreesDue(false, on, true)).toBe("off")
    // Told in an earlier wording, before an update, and turned off before the next turn.
    expect(worktreesDue(false, "digest of another wording", true)).toBe("off")
  })

  it("is the early notice for a session that started before the folder, then the on notice", () => {
    const { on, early, off } = worktreesDigests
    expect(worktreesDue(true, undefined, true, false)).toBe("early")
    expect(worktreesDue(true, early, true, false)).toBeNull()
    expect(worktreesDue(true, early, true, true)).toBe("on")
    expect(worktreesDue(true, on, true, false)).toBe("early")
    expect(worktreesDue(true, early, false, false)).toBe("early")
    expect(worktreesDue(false, early, true, false)).toBeNull()
    expect(worktreesDue(false, off, true, false)).toBeNull()
    expect(worktreesOnNotice).not.toContain("Claude Code")
    expect(worktreesEarlyNotice).toContain(
      "before the worktrees folder was there, or before worktrees were turned on",
    )
    expect(worktreesEarlyNotice).toContain(
      "Until it restarts, its changes go in the terminal's own checkout",
    )
    expect(worktreesEarlyNotice).toContain(
      "Restarting the agent lets it use worktrees. Exiting and resuming it restarts it, and so does starting a new one.",
    )
    expect(worktreesEarlyNotice).toContain("/clear doesn't")
    expect(
      noticesAt(
        { companion: false, summarize: false, pages: [], worktrees: "early" },
        {
          summary: "s",
          title: "t",
        },
      ),
    ).toBe(worktreesEarlyNotice)
  })

  it("is due at each turn while on for a session whose injections last one call", () => {
    const { on, off } = worktreesDigests
    expect(worktreesDue(true, undefined, false)).toBe("on")
    expect(worktreesDue(true, on, false)).toBe("on")
    expect(worktreesDue(false, on, false)).toBe("off")
    expect(worktreesDue(false, off, false)).toBeNull()
  })

  it("goes in the answer after the description's request, and waits where it does not fit", () => {
    const current = { summary: null, title: null }
    const taken = take(raise(noNudges, "session"), true, () => true, undefined, "on")
    expect(taken.worktrees).toBe("on")
    expect(noticesAt(taken, current).split("\n\n")).toEqual([
      companionNotice,
      inboxNotice,
      nudgeText(current),
      worktreesOnNotice,
    ])
    const alone = take(noNudges, true, undefined, undefined, "off")
    expect(alone).toMatchObject({ nudge: true, worktrees: "off" })
    expect(noticesAt(alone, current)).toBe(worktreesOffNotice)
    const crowded = take(noNudges, true, (took) => !took.worktrees, undefined, "on")
    expect(crowded).toMatchObject({ nudge: false, worktrees: null })
    expect(take(noNudges, false, undefined, undefined, "on").nudge).toBe(false)
  })
})

import type { Approval } from "@novadeck/protocol"
import { onTestFinished, vi } from "vitest"

import { describe, expect, it } from "../test.js"
import { allowedMs, closeWay, Approvals, type ApprovalOutcome } from "./approvals.js"

const request = {
  from: "caller",
  terminalId: "target",
  sessionId: "session",
  action: { type: "close" as const },
}

// Collects what a client's stream yields, until it ends.
const collect = (stream: AsyncGenerator<Approval>) => {
  const items: Approval[] = []
  const done = (async () => {
    for await (const item of stream) items.push(item)
  })()
  return { items, done }
}

// What the client is sent for `request`: waiting in the person's Inbox.
const asked = {
  type: "request",
  requestId: expect.any(String),
  ...request,
  stage: "ask",
  at: expect.any(Number),
}

const tick = () => new Promise((resolve) => setImmediate(resolve))

// Where agents ask the person (Herd and Solo), for a terminal the person opened.
const asking = { byPerson: true, swarm: false }

describe("how a close of another terminal goes", () => {
  it("closes a teammate the caller leads at once, whatever runs there", () => {
    expect(closeWay({ leads: true, agent: "claude", busy: false, ...asking })).toBe("now")
  })

  it("closes a shell at its prompt at once", () => {
    expect(closeWay({ leads: false, agent: null, busy: false, ...asking })).toBe("now")
  })

  it("asks the person first for a program other than the shell, such as ssh or a server", () => {
    expect(closeWay({ leads: false, agent: null, busy: true, ...asking })).toBe("request")
  })

  it("closes a busy teammate the caller leads at once", () => {
    expect(closeWay({ leads: true, agent: null, busy: true, ...asking })).toBe("now")
  })

  it("asks the person first for any other terminal that runs an agent", () => {
    expect(closeWay({ leads: false, agent: "codex", busy: false, ...asking })).toBe("request")
    expect(closeWay({ leads: false, agent: "agy", busy: false, ...asking })).toBe("request")
    expect(closeWay({ leads: false, agent: "claude", busy: false, ...asking })).toBe("request")
  })
})

describe("how a close goes where agents decide for themselves", () => {
  const swarm = { swarm: true }

  it("closes at once any terminal an agent opened, whatever runs there", () => {
    const opened = { ...swarm, byPerson: false }
    expect(closeWay({ leads: false, agent: "claude", busy: false, ...opened })).toBe("now")
    expect(closeWay({ leads: false, agent: "codex", busy: false, ...opened })).toBe("now")
    expect(closeWay({ leads: false, agent: null, busy: true, ...opened })).toBe("now")
  })

  it("still asks the person first for an agent or a program in a terminal the person opened", () => {
    const theirs = { ...swarm, byPerson: true }
    expect(closeWay({ leads: false, agent: "agy", busy: false, ...theirs })).toBe("request")
    expect(closeWay({ leads: false, agent: null, busy: true, ...theirs })).toBe("request")
  })

  it("closes a teammate it leads, or a plain shell, at once, whoever opened it", () => {
    const theirs = { ...swarm, byPerson: true }
    expect(closeWay({ leads: true, agent: "claude", busy: false, ...theirs })).toBe("now")
    expect(closeWay({ leads: false, agent: null, busy: false, ...theirs })).toBe("now")
  })
})

describe("requests to close a terminal, on their way to the client", () => {
  it("sends the request to the client that subscribed last, and settles it with the person's answer", async () => {
    const approvals = new Approvals()
    const first = collect(approvals.follow("old"))
    const second = collect(approvals.follow("new"))
    const outcomes: ApprovalOutcome[] = []
    approvals.request(request, (outcome) => outcomes.push(outcome))
    await tick()
    expect(first.items).toEqual([])
    expect(second.items).toEqual([asked])
    const requestId = second.items[0]!.requestId
    // Another client's answer doesn't count.
    expect(() => approvals.answer({ requestId, approved: true }, "old")).toThrow(
      expect.objectContaining({ code: "NOT_FOUND" }),
    )
    approvals.answer({ requestId, approved: true }, "new")
    expect(outcomes).toEqual(["confirmed"])
    expect(() => approvals.answer({ requestId, approved: true }, "new")).toThrow(
      expect.objectContaining({ code: "NOT_FOUND" }),
    )
    approvals.finish()
    await Promise.all([first.done, second.done])
  })

  it("settles a no as declined", async () => {
    const approvals = new Approvals()
    const client = collect(approvals.follow("owner"))
    const outcomes: ApprovalOutcome[] = []
    approvals.request(request, (outcome) => outcomes.push(outcome))
    await tick()
    approvals.answer(
      {
        requestId: client.items[0]!.requestId,
        approved: false,
      },
      "owner",
    )
    expect(outcomes).toEqual(["declined"])
    approvals.finish()
    await client.done
  })

  it("knows a terminal it waits for or on, until the request settles", async () => {
    const approvals = new Approvals()
    const client = collect(approvals.follow("owner"))
    expect(approvals.involves("target")).toBe(false)
    approvals.request(request, () => undefined)
    expect(approvals.involves("target")).toBe(true)
    expect(approvals.involves("caller")).toBe(true)
    expect(approvals.involves("other")).toBe(false)
    approvals.withdraw("target")
    expect(approvals.involves("caller")).toBe(false)
    approvals.finish()
    await client.done
  })

  // A request waits in the Inbox for as long as the person leaves it: it holds back only its
  // own agent's next one about the same terminal, never another agent's, nor the terminal's own.
  it("has no second request to make for an agent's terminal that waits", async () => {
    const approvals = new Approvals()
    const client = collect(approvals.follow("owner"))
    expect(approvals.refusal("caller", "target")).toBeUndefined()
    approvals.request(request, () => undefined)
    expect(approvals.refusal("caller", "target")).toBe("waiting")
    expect(approvals.refusal("caller", "other")).toBeUndefined()
    expect(approvals.refusal("other", "target")).toBeUndefined()
    expect(approvals.refusal("target", "target")).toBeUndefined()
    const outcomes: ApprovalOutcome[] = []
    approvals.request(request, (outcome) => outcomes.push(outcome))
    expect(outcomes).toEqual(["gone"])
    approvals.finish()
    await client.done
  })

  it("keeps a request made with no client following for the first that follows", async () => {
    const approvals = new Approvals()
    const outcomes: ApprovalOutcome[] = []
    approvals.request(request, (outcome) => outcomes.push(outcome))
    expect(approvals.refusal("caller", "target")).toBe("waiting")
    expect(approvals.involves("caller")).toBe(true)
    await tick()
    expect(outcomes).toEqual([])
    // Nobody can answer it before a client has it.
    const first = collect(approvals.follow("owner"))
    await tick()
    expect(first.items).toEqual([asked])
    // A later client doesn't get it too.
    const second = collect(approvals.follow("other"))
    await tick()
    expect(second.items).toEqual([])
    const requestId = first.items[0]!.requestId
    expect(() => approvals.answer({ requestId, approved: true }, "other")).toThrow(
      expect.objectContaining({ code: "NOT_FOUND" }),
    )
    approvals.answer({ requestId, approved: true }, "owner")
    expect(outcomes).toEqual(["confirmed"])
    approvals.finish()
    await Promise.all([first.done, second.done])
  })

  it("keeps a request made with no client for the next, where the first goes unanswered", async () => {
    const approvals = new Approvals()
    const outcomes: ApprovalOutcome[] = []
    approvals.request(request, (outcome) => outcomes.push(outcome))
    const gone = new AbortController()
    const first = collect(approvals.follow("first", gone.signal))
    await tick()
    expect(first.items).toHaveLength(1)
    gone.abort()
    await first.done
    expect(outcomes).toEqual([])
    const second = collect(approvals.follow("second"))
    await tick()
    expect(second.items).toEqual([first.items[0]])
    approvals.answer({ requestId: first.items[0]!.requestId, approved: false }, "second")
    expect(outcomes).toEqual(["declined"])
    approvals.finish()
    await second.done
  })

  it("takes back a request kept for a client when either terminal closes first", async () => {
    const approvals = new Approvals()
    const outcomes: ApprovalOutcome[] = []
    approvals.request(request, (outcome) => outcomes.push(outcome))
    approvals.withdraw("target")
    expect(outcomes).toEqual(["withdrawn"])
    const client = collect(approvals.follow("owner"))
    await tick()
    expect(client.items).toEqual([])
    approvals.finish()
    await client.done
  })

  it("takes a request back when either terminal closes, and tells the client", async () => {
    const approvals = new Approvals()
    const client = collect(approvals.follow("owner"))
    const outcomes: ApprovalOutcome[] = []
    approvals.request(request, (outcome) => outcomes.push(outcome))
    approvals.request({ ...request, from: "other", terminalId: "elsewhere" }, (outcome) =>
      outcomes.push(outcome),
    )
    await tick()
    approvals.withdraw("target")
    approvals.withdraw("other")
    expect(outcomes).toEqual(["withdrawn", "withdrawn"])
    await tick()
    expect(client.items.filter((item) => item.type === "withdrawn")).toHaveLength(2)
    expect(approvals.refusal("caller", "target")).toBeUndefined()
    // Nothing is left to answer.
    const requestId = client.items[0]!.requestId
    expect(() => approvals.answer({ requestId, approved: true }, "owner")).toThrow(
      expect.objectContaining({ code: "NOT_FOUND" }),
    )
    approvals.finish()
    await client.done
  })

  it("keeps what waits once its client goes away: it moves to the next client, or waits for one", async () => {
    const approvals = new Approvals()
    const controller = new AbortController()
    const client = collect(approvals.follow("owner", controller.signal))
    const outcomes: ApprovalOutcome[] = []
    approvals.request(request, (outcome) => outcomes.push(outcome))
    await tick()
    controller.abort()
    await client.done
    expect(outcomes).toEqual([])
    expect(approvals.refusal("caller", "target")).toBe("waiting")
    // The one that follows next has it, and answers it.
    const next = collect(approvals.follow("next"))
    await tick()
    expect(next.items).toEqual([client.items[0]])
    approvals.answer({ requestId: client.items[0]!.requestId, approved: true }, "next")
    expect(outcomes).toEqual(["confirmed"])
    approvals.finish()
    await next.done
  })

  it("moves what waits to another client already following when its own goes away", async () => {
    const approvals = new Approvals()
    const controller = new AbortController()
    const old = collect(approvals.follow("old"))
    const newest = collect(approvals.follow("new", controller.signal))
    const outcomes: ApprovalOutcome[] = []
    approvals.request(request, (outcome) => outcomes.push(outcome))
    await tick()
    controller.abort()
    await newest.done
    await tick()
    expect(old.items).toEqual([newest.items[0]])
    approvals.answer({ requestId: old.items[0]!.requestId, approved: false }, "old")
    expect(outcomes).toEqual(["declined"])
    approvals.finish()
    await old.done
  })

  it("keeps what waits while the client still follows on another stream", async () => {
    const approvals = new Approvals()
    const first = new AbortController()
    const one = collect(approvals.follow("owner", first.signal))
    const two = collect(approvals.follow("owner"))
    const outcomes: ApprovalOutcome[] = []
    approvals.request(request, (outcome) => outcomes.push(outcome))
    await tick()
    first.abort()
    await one.done
    expect(outcomes).toEqual([])
    approvals.release("owner")
    await two.done
    expect(outcomes).toEqual([])
    approvals.finish()
    expect(outcomes).toEqual(["gone"])
  })

  it("settles what waits as gone as the runner stops, and follows no more", async () => {
    const approvals = new Approvals()
    const client = collect(approvals.follow("owner"))
    const outcomes: ApprovalOutcome[] = []
    approvals.request(request, (outcome) => outcomes.push(outcome))
    approvals.finish()
    await client.done
    expect(outcomes).toEqual(["gone"])
    await expect(approvals.follow("owner").next()).rejects.toMatchObject({
      code: "CLOSING",
    })
  })
})

const take = { type: "take" as const, path: "/wt/a", branch: "feat" }

describe("an agent asking again for what waits in the Inbox", () => {
  const again = { from: "caller", terminalId: "target", action: { type: "close" as const } }

  it("raises it to the confirm stage and sends it again with the same id and the new why", async () => {
    const approvals = new Approvals()
    const client = collect(approvals.follow("owner"))
    approvals.request({ ...request, why: "first" }, () => undefined)
    await tick()
    expect(client.items).toEqual([{ ...asked, why: "first" }])
    expect(approvals.again({ ...again, why: "second" })).toBe("raised")
    await tick()
    expect(client.items).toHaveLength(2)
    expect(client.items[1]).toEqual({
      ...client.items[0],
      stage: "confirm",
      why: "second",
    })
    approvals.finish()
    await client.done
  })

  it("keeps the first why when none is given, and says confirming once raised", async () => {
    const approvals = new Approvals()
    const client = collect(approvals.follow("owner"))
    approvals.request({ ...request, why: "first" }, () => undefined)
    await tick()
    expect(approvals.again(again)).toBe("raised")
    expect(approvals.again(again)).toBe("confirming")
    await tick()
    // Nothing more is sent for the third call.
    expect(client.items).toHaveLength(2)
    expect(client.items[1]).toMatchObject({ stage: "confirm", why: "first" })
    approvals.finish()
    await client.done
  })

  it("settles the raised request with the person's answer", async () => {
    const approvals = new Approvals()
    const client = collect(approvals.follow("owner"))
    const outcomes: ApprovalOutcome[] = []
    approvals.request(request, (outcome) => outcomes.push(outcome))
    await tick()
    approvals.again(again)
    approvals.answer({ requestId: client.items[0]!.requestId, approved: true }, "owner")
    expect(outcomes).toEqual(["confirmed"])
    approvals.finish()
    await client.done
  })

  it("raises one kept for a client without sending anything, and the client then gets it raised", async () => {
    const approvals = new Approvals()
    approvals.request(request, () => undefined)
    expect(approvals.again(again)).toBe("raised")
    const client = collect(approvals.follow("owner"))
    await tick()
    expect(client.items).toEqual([{ ...asked, stage: "confirm" }])
    approvals.finish()
    await client.done
  })

  it("finds nothing for another caller, another target or another kind of act", async () => {
    const approvals = new Approvals()
    const client = collect(approvals.follow("owner"))
    expect(approvals.again(again)).toBeUndefined()
    approvals.request(request, () => undefined)
    expect(approvals.again({ ...again, from: "other" })).toBeUndefined()
    expect(approvals.again({ ...again, terminalId: "elsewhere" })).toBeUndefined()
    expect(approvals.again({ ...again, action: { type: "leave" } })).toBeUndefined()
    await tick()
    expect(client.items).toHaveLength(1)
    approvals.finish()
    await client.done
  })

  it("matches a run by its command and directory, and a take by its path", async () => {
    const approvals = new Approvals()
    const client = collect(approvals.follow("owner"))
    const run = { type: "run" as const, command: "pnpm dev", cwd: "/work" }
    approvals.request({ ...request, terminalId: "caller", action: run }, () => undefined)
    const ask = { from: "caller", terminalId: "caller" }
    expect(approvals.again({ ...ask, action: { ...run, command: "pnpm test" } })).toBeUndefined()
    expect(approvals.again({ ...ask, action: { ...run, cwd: "/other" } })).toBeUndefined()
    expect(approvals.again({ ...ask, action: { type: "close" } })).toBeUndefined()
    expect(approvals.again({ ...ask, action: run })).toBe("raised")
    approvals.request(
      { ...request, from: "taker", terminalId: "owner-terminal", action: take },
      () => undefined,
    )
    const taker = { from: "taker", terminalId: "owner-terminal" }
    expect(approvals.again({ ...taker, action: { ...take, path: "/wt/b" } })).toBeUndefined()
    // The branch isn't what makes it the same worktree.
    expect(approvals.again({ ...taker, action: { ...take, branch: "other" } })).toBe("raised")
    approvals.finish()
    await client.done
  })

  it("answers 'allowed' once for one the person allowed in the Inbox, then asks afresh", async () => {
    const approvals = new Approvals()
    const client = collect(approvals.follow("owner"))
    approvals.request(request, () => undefined)
    await tick()
    approvals.answer({ requestId: client.items[0]!.requestId, approved: true }, "owner")
    // The person also told the agent yes in its terminal: nothing is asked a second time.
    expect(approvals.again(again)).toBe("allowed")
    expect(approvals.refusal("caller", "target")).toBeUndefined()
    // Asked once more, it is a new request.
    expect(approvals.again(again)).toBeUndefined()
    approvals.finish()
    await client.done
  })

  it("asks afresh for one the person declined, for another act, or once the asker closed", async () => {
    const approvals = new Approvals()
    const client = collect(approvals.follow("owner"))
    approvals.request(request, () => undefined)
    approvals.request({ ...request, from: "other" }, () => undefined)
    await tick()
    approvals.answer({ requestId: client.items[0]!.requestId, approved: false }, "owner")
    approvals.answer({ requestId: client.items[1]!.requestId, approved: true }, "owner")
    expect(approvals.again(again)).toBeUndefined()
    expect(approvals.again({ ...again, from: "other", action: { type: "leave" } })).toBeUndefined()
    approvals.withdraw("other")
    expect(approvals.again({ ...again, from: "other" })).toBeUndefined()
    approvals.finish()
    await client.done
  })

  it("forgets what the person allowed after a few minutes", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000)
    onTestFinished(() => void now.mockRestore())
    const approvals = new Approvals()
    const client = collect(approvals.follow("owner"))
    approvals.request(request, () => undefined)
    await tick()
    approvals.answer({ requestId: client.items[0]!.requestId, approved: true }, "owner")
    now.mockReturnValue(1_000 + allowedMs)
    expect(approvals.again(again)).toBeUndefined()
    approvals.finish()
    await client.done
  })

  it("matches a lead or a join whatever brief or introduction is worded this time", async () => {
    const approvals = new Approvals()
    approvals.request({ ...request, action: { type: "lead", brief: "do a" } }, () => undefined)
    expect(approvals.again({ ...again, action: { type: "lead", brief: "do b" } })).toBe("raised")
    approvals.finish()
  })

  it("asks in the dialog from the start for an agent named as asking at once, and answers 'confirming' to its repeat", async () => {
    const approvals = new Approvals(() => ({ asksAtOnce: (terminalId) => terminalId === "caller" }))
    const client = collect(approvals.follow("owner"))
    approvals.request(request, () => undefined)
    approvals.request({ ...request, from: "other", terminalId: "elsewhere" }, () => undefined)
    await tick()
    expect(client.items).toEqual([
      { ...asked, stage: "confirm" },
      { ...asked, from: "other", terminalId: "elsewhere", stage: "ask" },
    ])
    expect(approvals.again(again)).toBe("confirming")
    approvals.finish()
    await client.done
  })
})

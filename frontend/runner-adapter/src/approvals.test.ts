import { workspaceFromSeed } from "@novadeck/core/seed"
import type { Approval, ApprovalAnswer } from "@novadeck/protocol"
import { noTheme } from "@novadeck/terminal-views/theme"
import { WireError } from "@novadeck/wire"
import type { WireStatus } from "@novadeck/wire/client"
import { afterAll, vi } from "vitest"

import { runnerBackend, type RunnerApi } from "./backend"
import { context, describe, expect, it } from "./test"
import { channel } from "./testing/channel"
import { catchReports } from "./testing/reported"
import { startTestRunner } from "./testing/runner"

vi.setConfig({ testTimeout: 20_000 })

const runner = await startTestRunner()
afterAll(() => runner.close())

// `refusals` are what the runner answers the person's answers with, in turn, before it takes them;
// `held` holds each answer on its way until it settles.
const open = (refusals: unknown[] = [], held?: Promise<void>, elsewhere?: () => string) => {
  const sent = channel<Approval>()
  const answers: ApprovalAnswer[] = []
  const released: string[] = []
  // The link's status, which the test changes as a dropped connection would.
  const link: WireStatus[] = [{ state: "connected", epoch: "r1" }]
  let wakeLink: (() => void) | undefined
  const api: RunnerApi = {
    ...runner.client,
    watch: async function* () {
      for (let seen = 0; ; seen += 1) {
        // eslint-disable-next-line no-await-in-loop -- Waits for the next status.
        while (seen >= link.length) await new Promise<void>((resolve) => (wakeLink = resolve))
        yield link[seen]!
      }
    },
    terminals: {
      ...runner.client.terminals,
      approvals: () => sent.iterator,
      release: async (terminalId) => {
        released.push(terminalId)
      },
      answerApproval: async (answer) => {
        answers.push(answer)
        await held
        const refusal = refusals.shift()
        if (refusal) throw refusal
      },
    },
  }
  const { backend, idle } = runnerBackend(api, runner.listing, {
    theme: noTheme,
    saveDelay: 10,
    ...(elsewhere && { elsewhere }),
  })
  backend.commit(
    workspaceFromSeed(backend.seed, { view: "grid", windowedView: "grid", now: 1 }),
    [],
  )
  const stop = backend.start!({ dispatch: () => {}, open: () => {} })
  const request = (fields: Partial<Extract<Approval, { type: "request" }>> = {}) => {
    const made: Extract<Approval, { type: "request" }> = {
      type: "request",
      requestId: crypto.randomUUID(),
      from: crypto.randomUUID(),
      terminalId: crypto.randomUUID(),
      sessionId: crypto.randomUUID(),
      action: { type: "close" },
      ...fields,
    }
    sent.push(made)
    return made
  }
  const pending = () => backend.approvals!.pending.getSnapshot()
  // Lets the pushed requests reach the store.
  const settled = async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
    await idle()
  }
  const drop = () => {
    link.push({ state: "reconnecting", error: new WireError("DISCONNECTED") })
    wakeLink?.()
  }
  const reconnect = () => {
    link.push({ state: "connected", epoch: "r2" })
    wakeLink?.()
  }
  return {
    backend,
    drop,
    reconnect,
    answers,
    released,
    request,
    pending,
    push: sent.push,
    settled,
    stop,
  }
}

describe("approvals through the runner backend", () => {
  context("when the runner sends requests", () => {
    // A runner older than the Inbox's asks sends no stage: the dialog asks, as it did.
    it("lists them in order, with the terminals they name", async () => {
      const app = open()
      const first = app.request()
      const second = app.request()
      await app.settled()
      expect(app.pending()).toEqual([
        {
          requestId: first.requestId,
          from: first.from,
          terminalId: first.terminalId,
          action: first.action,
          stage: "confirm",
          at: expect.any(Number),
        },
        {
          requestId: second.requestId,
          from: second.from,
          terminalId: second.terminalId,
          action: second.action,
          stage: "confirm",
          at: expect.any(Number),
        },
      ])
      app.stop()
    })

    it("names the linked computer from the runner that received the request", async () => {
      const app = open([], undefined, () => "studio")
      app.request({ action: { type: "computer" } })
      await app.settled()
      expect(app.pending()[0]?.action).toEqual({ type: "computer", machine: "studio" })
      app.stop()
    })

    it("keeps the stage, reason and time the runner sends", async () => {
      const app = open()
      const asked = app.request({ stage: "ask", why: "Its review is done.", at: 5 })
      await app.settled()
      expect(app.pending()).toEqual([
        {
          requestId: asked.requestId,
          from: asked.from,
          terminalId: asked.terminalId,
          action: asked.action,
          stage: "ask",
          why: "Its review is done.",
          at: 5,
        },
      ])
      app.stop()
    })
  })

  // The agent asked again for what waits in the Inbox: the runner sends the same request, raised.
  context("when the runner sends a request again", () => {
    it("asks nothing of one the person answered, its answer still on its way", async () => {
      let arrive = () => {}
      const app = open([], new Promise<void>((resolve) => (arrive = resolve)))
      const asked = app.request({ stage: "ask", at: 5 })
      await app.settled()
      app.backend.approvals!.answer(asked.requestId, true)
      app.push({ ...asked, stage: "confirm" })
      // Not settled(), which waits for the answer held on its way.
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(app.pending()).toEqual([])
      arrive()
      await app.settled()
      expect(app.answers).toEqual([{ requestId: asked.requestId, approved: true }])
      app.stop()
    })

    it("raises it in its place, not as a second", async () => {
      const app = open()
      const asked = app.request({ stage: "ask", at: 5 })
      const other = app.request({ stage: "ask", at: 6 })
      await app.settled()
      app.push({ ...asked, stage: "confirm", why: "The user said yes." })
      await app.settled()
      expect(app.pending().map(({ requestId, stage, why }) => ({ requestId, stage, why }))).toEqual(
        [
          { requestId: asked.requestId, stage: "confirm", why: "The user said yes." },
          { requestId: other.requestId, stage: "ask", why: undefined },
        ],
      )
      app.stop()
    })
  })

  context("when an agent asks to lead a terminal", () => {
    it("lists the request with its brief", async () => {
      const app = open()
      const lead = app.request({ action: { type: "lead", brief: "Review the diff." } })
      await app.settled()
      expect(app.pending()).toEqual([
        {
          requestId: lead.requestId,
          from: lead.from,
          terminalId: lead.terminalId,
          action: { type: "lead", brief: "Review the diff." },
          stage: "confirm",
          at: expect.any(Number),
        },
      ])
      app.stop()
    })
  })

  context("when the person releases a terminal from its lead", () => {
    it("tells the runner", async () => {
      const app = open()
      app.backend.releaseLead!({ projectId: "p", workspaceSessionId: "s", terminalId: "t1" })
      await app.settled()
      expect(app.released).toEqual(["t1"])
      app.stop()
    })
  })

  context("when the runner withdraws a request", () => {
    it("drops that request and keeps the rest", async () => {
      const app = open()
      const first = app.request()
      const second = app.request()
      app.push({ type: "withdrawn", requestId: first.requestId })
      await app.settled()
      expect(app.pending().map((each) => each.requestId)).toEqual([second.requestId])
      app.stop()
    })
  })

  context("when the person answers", () => {
    it("sends the answer to the runner and drops the request", async () => {
      const app = open()
      const first = app.request()
      await app.settled()
      app.backend.approvals!.answer(first.requestId, true)
      expect(app.answers).toEqual([{ requestId: first.requestId, approved: true }])
      expect(app.pending()).toEqual([])
      app.stop()
    })

    it("ignores a runner that no longer waits for it", async () => {
      const app = open([new WireError("NOT_FOUND", "gone")])
      const first = app.request()
      await app.settled()
      app.backend.approvals!.answer(first.requestId, false)
      await app.settled()
      expect(app.answers).toEqual([{ requestId: first.requestId, approved: false }])
      expect(app.pending()).toEqual([])
      app.stop()
    })
  })

  context("when the runner can't take the person's answer yet", () => {
    it("sends it again once fewer calls are in flight", async () => {
      const app = open([new WireError("RESOURCE_LIMIT")])
      const first = app.request()
      await app.settled()
      app.backend.approvals!.answer(first.requestId, true)
      await app.settled()
      const answer = { requestId: first.requestId, approved: true }
      expect(app.answers).toEqual([answer, answer])
      expect(app.pending()).toEqual([])
      app.stop()
    })
  })

  context("when the runner refuses the person's answer", () => {
    it("reports it and lists the request again, to be answered again", async () => {
      const { reported, restore } = catchReports()
      const refusal = new WireError("INTERNAL_ERROR", "The runner broke.")
      const app = open([refusal])
      const first = app.request()
      try {
        await app.settled()
        app.backend.approvals!.answer(first.requestId, false)
        await app.settled()
      } finally {
        restore()
      }
      expect(reported).toEqual([refusal])
      expect(app.pending().map((each) => each.requestId)).toEqual([first.requestId])
      app.stop()
    })
  })

  context("when the link to the runner drops", () => {
    it("forgets the requests, which the runner settled, and lists the ones sent once it reconnects", async () => {
      const app = open()
      app.request()
      await app.settled()
      app.drop()
      await app.settled()
      expect(app.pending()).toEqual([])
      // One still on its way as the link dropped was settled too: it never shows.
      app.request()
      await app.settled()
      expect(app.pending()).toEqual([])
      app.reconnect()
      await app.settled()
      const later = app.request()
      await app.settled()
      expect(app.pending().map((each) => each.requestId)).toEqual([later.requestId])
      app.stop()
    })
  })

  context("when the backend stops", () => {
    it("forgets the requests", async () => {
      const app = open()
      app.request()
      await app.settled()
      app.stop()
      expect(app.pending()).toEqual([])
    })
  })
})

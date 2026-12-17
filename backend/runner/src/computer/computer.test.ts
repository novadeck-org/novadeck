import {
  agentNames,
  type AgentName,
  type ComputerDiagnostics,
  type ComputerRequest,
} from "@novadeck/protocol"
import { onTestFinished, vi } from "vitest"

import { Approvals } from "../terminals/approvals.js"
import { describe, expect, it } from "../test.js"
import { Computer } from "./computer.js"

const revoked = "The user stopped computer use and took back this session's permission."
const switchedOff = "The user turned off computer use and took back this session's permission."
const declined = "The user declined computer use for this agent session."
const shot = [{ action: "screenshot" }]
const setup = (agent: AgentName = "codex") => {
  const approvals = new Approvals()
  const modal = approvals.follow("ui")
  const terminal = (id: string) => ({
    summary: { id, sessionId: "session", handle: id },
    token: "token",
    terminal: { exiting: false },
    closed: false,
    personSaidAt: Date.now() - 10,
    bound: {
      binding: { agent, sessionId: "first", instance: "instance" },
      activity: { state: "working" as "working" | "idle" },
    },
  })
  const fox = terminal("fox")
  const records = new Map([
    ["fox", fox],
    ["owl", terminal("owl")],
  ])
  const notice = vi.fn<(id: string, text: string) => void>()
  const computer = new Computer({
    records: () => records,
    approvals: () => approvals,
    stopping: () => false,
    messaging: () => ({ notice }),
  })
  const controller = new AbortController()
  const stream = computer.desktop.follow("main", controller.signal)
  const opening = stream.next()
  const ready = async (request: ComputerRequest | void) => {
    if (request?.type !== "open") throw Error("No open")
    computer.desktop.reply("main", { type: "ready", lease: request.lease })
    return stream.next()
  }
  const first = async () => ready((await opening).value)
  computer.switched(true)
  onTestFinished(() => {
    controller.abort()
    approvals.finish()
    vi.useRealTimers()
  })
  const call = (actions: unknown[] = shot, terminalId = "fox", token = "token") =>
    computer.call({
      terminalId,
      token,
      type: "computer",
      request: { actions, why: "Test a form." },
    })
  const ask = async () => {
    const next = modal.next()
    expect(await call()).toMatchObject({ ok: true, text: expect.stringContaining("asked") })
    const { value } = await next
    if (value?.type !== "request") throw Error("No request")
    expect(value).toMatchObject({
      stage: "confirm",
      action: { type: "computer" },
      why: "Test a form.",
      from: "fox",
      terminalId: "fox",
    })
    return value.requestId
  }
  const allow = async () => approvals.answer({ requestId: await ask(), approved: true }, "ui")
  const refusedUntilPrompt = async (reason: string) => {
    expect(await call()).toEqual({ ok: false, reason })
    // A turn started by the refusal notice or another agent changes activity alone.
    fox.bound.activity.state = "idle"
    computer.changed(fox)
    fox.bound.activity.state = "working"
    computer.changed(fox)
    expect(await call()).toEqual({ ok: false, reason })
    expect(approvals.asks("fox")).toBe(false)
    fox.personSaidAt = Date.now() + 1
    return ask()
  }
  const screenshot = (request: ComputerRequest | void, diagnostics: ComputerDiagnostics = {}) => {
    if (request?.type !== "act") throw Error("No action")
    expect(request.action.action).toBe("screenshot")
    const { requestId } = request
    for (const data of ["YWJj", "ZGVm"])
      computer.desktop.reply("main", { type: "part", requestId, data })
    computer.desktop.reply("main", {
      type: "done",
      requestId,
      screen: { width: 100, height: 100, still: true },
      ...diagnostics,
    })
  }
  return {
    computer,
    approvals,
    modal,
    fox,
    notice,
    call,
    ask,
    allow,
    first,
    opening,
    ready,
    stream,
    controller,
    screenshot,
    refusedUntilPrompt,
  }
}

describe("Computer use", () => {
  it("keeps measurements in execution order through the final screenshot", async () => {
    const { call, allow, first, screenshot, stream, computer } = setup()
    await allow()
    const initial = call()
    screenshot((await first()).value)
    expect(await initial).not.toHaveProperty("diagnostics")
    const result = call([
      { action: "move", x: 1, y: 2 },
      { action: "key", keys: "enter" },
    ])
    const move = (await stream.next()).value
    if (move?.type !== "act") throw Error("No move")
    const pointer = {
      frames: 3,
      displacement: 5,
      minIntervalMs: 1,
      maxIntervalMs: 3,
      meanIntervalMs: 2,
      endpointReached: true,
    }
    computer.desktop.reply("main", { type: "done", requestId: move.requestId, inputMs: 6, pointer })
    const key = (await stream.next()).value
    if (key?.type !== "act") throw Error("No key")
    computer.desktop.reply("main", {
      type: "done",
      requestId: key.requestId,
      inputMs: 0,
      error: "Key failed.",
    })
    const timings = { captureMs: 1, stabilizeMs: 150, encodeMs: 3, totalMs: 160, inputMs: 161 }
    screenshot((await stream.next()).value, timings)
    const answer = await result
    expect(answer).toMatchObject({ ok: false, picture: { data: "YWJjZGVm" } })
    expect(answer).toHaveProperty("diagnostics", [
      { action: "move", inputMs: 6, pointer },
      { action: "key", inputMs: 0 },
      { action: "screenshot", ...timings },
    ])
  })

  it("logs diagnostics when NOVADECK_COMPUTER_DIAGNOSTICS is set", async () => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {})
    process.env.NOVADECK_COMPUTER_DIAGNOSTICS = "1"
    try {
      const { call, allow, first, screenshot } = setup()
      await allow()
      const result = call()
      screenshot((await first()).value, {
        captureMs: 5,
        stabilizeMs: 150,
        encodeMs: 2,
        totalMs: 160,
        inputMs: 161,
      })
      await result
      expect(spy).toHaveBeenCalledOnce()
      const line = spy.mock.calls[0]?.[0] as string
      expect(line).toContain("[computer-diagnostics]")
      expect(line).toContain("callMs=")
      expect(line).toContain("bytes=")
      expect(line).toContain("actions=")
    } finally {
      delete process.env.NOVADECK_COMPUTER_DIAGNOSTICS
      spy.mockRestore()
    }
  })

  it("does not log diagnostics without the env var", async () => {
    delete process.env.NOVADECK_COMPUTER_DIAGNOSTICS
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      const { call, allow, first, screenshot } = setup()
      await allow()
      const result = call()
      screenshot((await first()).value)
      await result
      expect(spy).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })

  it("takes only the answer from the client that got the modal", async () => {
    const { approvals, ask, call, notice, refusedUntilPrompt } = setup()
    expect(await call(shot, "fox", "wrong")).toMatchObject({ ok: false })
    const requestId = await ask()
    expect(() => approvals.answer({ requestId, approved: true }, "other")).toThrow()
    expect(await call()).toMatchObject({ ok: false, reason: expect.stringContaining("waiting") })
    approvals.answer({ requestId, approved: false }, "ui")
    expect(notice.mock.calls[0]?.[1]).toContain("declined")
    expect(await refusedUntilPrompt(declined)).not.toBe(requestId)
  })

  it.each(agentNames)(
    "binds permission to the current %s session and refuses a second holder",
    async (agent) => {
      const { computer, fox, call, allow, first, screenshot, stream, ask } = setup(agent)
      await allow()
      const result = call()
      screenshot((await first()).value)
      expect(await result).toMatchObject({ ok: true, picture: { data: "YWJjZGVm" } })
      expect(await call(shot, "owl")).toMatchObject({
        ok: false,
        reason: expect.stringContaining("@fox"),
      })
      fox.bound.binding = { ...fox.bound.binding, sessionId: "second" }
      computer.changed(fox)
      expect((await stream.next()).value).toMatchObject({ type: "stop", keepHelper: true })
      await ask()
    },
  )

  it.each(agentNames)(
    "limits explicit and automatic screenshots per call for %s",
    async (agent) => {
      const { computer, allow, first, stream, screenshot, call } = setup(agent)
      const capture = (actions: unknown[], screenshotLongest: number) =>
        computer.call({
          terminalId: "fox",
          token: "token",
          type: "computer",
          request: { actions, screenshotLongest },
        })
      await allow()
      expect(await capture(shot, 1200)).toMatchObject({ ok: false })
      expect(await call([{ action: "screenshot", screenshotLongest: 1024 }])).toMatchObject({
        ok: false,
      })
      const explicit = capture(shot, 1024)
      const initial = (await first()).value
      expect(initial).toMatchObject({ screenshotLongest: 1024 })
      screenshot(initial)
      expect(await explicit).toMatchObject({ ok: true })

      const automatic = capture([{ action: "click", x: 1, y: 2 }], 1280)
      const { value } = await stream.next()
      if (value?.type !== "act") throw Error("No action")
      expect(value.action).toEqual({ action: "click", x: 1, y: 2 })
      computer.desktop.reply("main", { type: "done", requestId: value.requestId })
      const final = (await stream.next()).value
      expect(final).toMatchObject({ screenshotLongest: 1280 })
      screenshot(final)
      expect(await automatic).toMatchObject({ ok: true })

      const again = call()
      const next = (await stream.next()).value
      if (next?.type !== "act") throw Error("No action")
      expect(next.screenshotLongest).toBeUndefined()
      screenshot(next)
      expect(await again).toMatchObject({ ok: true })
    },
  )

  it("drops the holder at turn end or after a minute, keeping the session's yes", async () => {
    vi.useFakeTimers()
    const { computer, fox, call, allow, first, screenshot, stream, ready } = setup()
    await allow()
    const result = call()
    screenshot((await first()).value)
    await result
    fox.bound.activity.state = "idle"
    computer.changed(fox)
    expect((await stream.next()).value).toMatchObject({ type: "stop", keepHelper: true })
    fox.bound.activity.state = "working"
    const again = call()
    const action = await ready((await stream.next()).value)
    vi.advanceTimersByTime(10_000)
    screenshot(action.value)
    expect(await again).toMatchObject({ ok: true })
    vi.advanceTimersByTime(59_999)
    expect(await call(shot, "owl")).toMatchObject({ ok: false })
    vi.advanceTimersByTime(1)
    expect((await stream.next()).value).toMatchObject({ type: "stop", keepHelper: true })
    computer.stop()
    expect((await stream.next()).value).toEqual({ type: "stop", lease: null, keepHelper: false })
  })

  it.each(agentNames)(
    "tells %s why Stop interrupted a list and waits for the person's next prompt",
    async (agent) => {
      const { computer, allow, call, first, stream, refusedUntilPrompt, notice } = setup(agent)
      await allow()
      const result = call([
        { action: "key", keys: "enter" },
        { action: "type", text: "hello" },
      ])
      const { value } = await first()
      if (value?.type !== "act") throw Error("No action")
      computer.desktop.reply("main", { type: "done", requestId: value.requestId })
      expect((await stream.next()).value).toMatchObject({ type: "act", action: { action: "type" } })
      computer.stop()
      expect(await result).toEqual({
        ok: false,
        reason: "Completed 1 of 2 actions. Action 2 (type) failed. " + revoked,
      })
      expect(notice.mock.calls.at(-1)?.[1]).toContain(revoked)
      expect((await stream.next()).value).toMatchObject({ type: "stop", keepHelper: false })
      await refusedUntilPrompt(revoked)
    },
  )

  it("does not apply a refusal to another session", async () => {
    const { approvals, ask, fox, call } = setup()
    approvals.answer({ requestId: await ask(), approved: false }, "ui")
    expect(await call()).toEqual({ ok: false, reason: declined })
    fox.bound.binding = { ...fox.bound.binding, sessionId: "new" }
    await ask()
  })

  it("ends the list at the blocked action, with a picture and no next click", async () => {
    const { computer, allow, call, first, stream, screenshot } = setup()
    await allow()
    const click = { action: "click", x: 1, y: 2 }
    const early = call([click])
    screenshot((await first()).value)
    expect(await early).toMatchObject({
      ok: false,
      reason: expect.stringContaining("earlier call"),
    })
    const result = call([click, click])
    const { value } = await stream.next()
    if (value?.type !== "act") throw Error("No action")
    const reply = {
      type: "done" as const,
      requestId: value.requestId,
      error: "Novadeck blocked the click.",
    }
    expect(() => computer.desktop.reply("other", reply)).toThrow()
    computer.desktop.reply("main", reply)
    screenshot((await stream.next()).value)
    expect(await result).toMatchObject({
      ok: false,
      reason: expect.stringContaining("Action 1 (click) failed. Novadeck"),
      picture: { mimeType: "image/png" },
    })
  })

  const click = { action: "click", x: 1, y: 2 }
  const wait = { action: "wait", ms: 3000 }
  const sentence = { action: "type", text: "A".repeat(52) }
  const settle = { action: "wait", ms: 900 }
  it.each([
    {
      name: "one sentence followed by a wait",
      actions: [sentence, settle],
      deadlines: [17_100, 18_000],
      elapsed: [5530, 900],
    },
    {
      name: "a sentence and a slow shifted burst followed by a wait",
      actions: [sentence, { action: "type", text: "A".repeat(8192) }, settle],
      // The first action keeps its delivery floor. The burst itself gets
      // the full remaining time and takes 1.5 ms per shifted character.
      deadlines: [5104, 18_000, 18_000],
      elapsed: [390, 12_288, 900],
    },
    {
      name: "later UTF-16 units across a click and a wait",
      actions: [sentence, click, wait, { action: "type", text: "🙂" }, sentence],
      deadlines: [14_892, 15_000, 18_000, 17_896, 18_000],
      elapsed: [4000, 400, 3000, 80, 4500],
    },
  ])("reserves only later typing while pacing $name", async ({ actions, deadlines, elapsed }) => {
    vi.useFakeTimers()
    const { computer, allow, first, stream, call, screenshot } = setup()
    await allow()
    const initial = call()
    screenshot((await first()).value)
    await initial
    const start = Date.now()
    const result = call(actions)
    for (const [index, duration] of elapsed.entries()) {
      // eslint-disable-next-line no-await-in-loop -- The desktop receives actions in sequence.
      const { value } = await stream.next()
      if (value?.type !== "act") throw Error("No action")
      expect(value.action).toEqual(actions[index])
      expect(value.deadline - start).toEqual(deadlines[index])
      vi.advanceTimersByTime(duration)
      computer.desktop.reply("main", { type: "done", requestId: value.requestId })
    }
    const capture = (await stream.next()).value
    expect(capture).toMatchObject({ deadline: start + 22_000 })
    screenshot(capture)
    expect(await result).toMatchObject({ ok: true })
  })

  it.each([
    { actions: Array.from({ length: 5 }, () => [click, wait]).flat(), completed: 10 },
    { actions: [click, ...Array.from({ length: 7 }, () => wait)], completed: 6 },
    { actions: [{ action: "type", text: "A".repeat(8192) }, wait, wait], completed: 2 },
  ])(
    "completes $completed actions and keeps the hold when reserving time for waits",
    async ({ actions, completed }) => {
      vi.useFakeTimers()
      const { computer, allow, first, stream, call, screenshot } = setup()
      await allow()
      const initial = call()
      screenshot((await first()).value)
      await initial
      const end = Date.now() + 18_000
      const result = call(actions)
      for (let i = 0; i < completed; i++) {
        // eslint-disable-next-line no-await-in-loop -- The desktop receives actions in sequence.
        const { value } = await stream.next()
        if (value?.type !== "act") throw Error("No action")
        expect(value.action.action).toBe(actions[i]?.action)
        const kind = value.action.action
        expect(value.deadline).toBe(kind === "click" ? Math.min(Date.now() + 5000, end) : end)
        const elapsed = kind === "wait" ? 3000 : kind === "type" ? 13_000 : 375
        vi.advanceTimersByTime(elapsed)
        computer.desktop.reply("main", { type: "done", requestId: value.requestId })
      }
      screenshot((await stream.next()).value)
      if (completed === actions.length) expect(await result).toMatchObject({ ok: true })
      else
        expect(await result).toMatchObject({
          ok: false,
          reason: expect.stringContaining(
            `Action ${completed + 1} (wait) failed. There wasn't time to start it.`,
          ),
        })
      const next = call()
      screenshot((await stream.next()).value)
      expect(await next).toMatchObject({ ok: true })
    },
  )

  it("ends an idle helper when the switch goes off after a system stop", async () => {
    const { computer, allow, first, stream, call } = setup()
    await allow()
    const result = call()
    const { value } = await first()
    if (value?.type !== "act") throw Error("No action")
    computer.desktop.reply("main", {
      type: "stopped",
      lease: value.lease,
      reason: "Screen layout changed.",
      revoked: false,
      reusable: true,
    })
    expect(await result).toMatchObject({
      ok: false,
      reason: expect.stringContaining("Screen layout changed."),
    })
    expect((await stream.next()).value).toEqual({
      type: "stop",
      lease: value.lease,
      keepHelper: true,
    })
    computer.switched(false)
    expect((await stream.next()).value).toEqual({ type: "stop", lease: null, keepHelper: false })
  })

  it("withdraws an unanswered request and refuses a cached tool with the switch off", async () => {
    const { computer, ask, call, modal, approvals, refusedUntilPrompt } = setup()
    const requestId = await ask()
    computer.switched(false)
    expect((await modal.next()).value).toEqual({ type: "withdrawn", requestId })
    expect(() => approvals.answer({ requestId, approved: true }, "ui")).toThrow()
    expect(await call()).toMatchObject({ ok: false })
    computer.switched(true)
    await refusedUntilPrompt("The user turned off computer use.")
  })

  it("ends an action at once when the app goes away", async () => {
    const { computer, allow, call, first, controller } = setup()
    await allow()
    const result = call()
    await first()
    controller.abort()
    expect(await result).toMatchObject({ ok: false })
    expect(computer.offered).toBe(false)
    const state = computer.state.watch(new AbortController().signal)
    expect((await state.next()).value).toEqual({ available: false, holder: null })
    await state.return(undefined)
  })

  it("shows a registered shortcut only for its own hold", async () => {
    const { computer, call, allow, first, refusedUntilPrompt, stream } = setup()
    await allow()
    const result = call()
    const { value } = await first()
    if (!value?.lease) throw Error("No action")
    const state = computer.state.watch(new AbortController().signal)
    expect((await state.next()).value).toEqual({
      available: true,
      holder: { terminalId: "fox", handle: "fox" },
    })
    computer.desktop.reply("main", {
      type: "shortcut",
      lease: value.lease,
      stopKey: "Ctrl+Shift+F12",
    })
    expect((await state.next()).value).toMatchObject({ stopKey: "Ctrl+Shift+F12" })
    computer.switched(false)
    expect((await stream.next()).value).toEqual({
      type: "stop",
      lease: value.lease,
      keepHelper: false,
    })
    expect((await state.next()).value).toEqual({ available: true, holder: null })
    await state.return(undefined)
    expect(await result).toMatchObject({ ok: false, reason: expect.stringContaining(switchedOff) })
    expect(await call()).toEqual({ ok: false, reason: switchedOff })
    computer.switched(true)
    await refusedUntilPrompt(switchedOff)
  })

  it("lets a system picker outlive the call and turn, without replaying the input", async () => {
    vi.useFakeTimers()
    const { call, allow, opening, computer, fox, notice, stream, screenshot } = setup()
    await allow()
    const result = call([{ action: "type", text: "never" }])
    const { value } = await opening
    if (value?.type !== "open") throw Error("No open")
    vi.advanceTimersByTime(15_000)
    expect(await result).toMatchObject({
      ok: true,
      text: expect.stringContaining("No actions ran"),
    })
    fox.bound.activity.state = "idle"
    computer.changed(fox)
    vi.advanceTimersByTime(90_000)
    expect(await call()).toMatchObject({
      ok: true,
      text: expect.stringContaining("share the screen"),
    })
    computer.desktop.reply("main", { type: "ready", lease: value.lease })
    expect(notice.mock.calls.at(-1)?.[1]).toContain("ready")
    const next = call()
    screenshot((await stream.next()).value)
    expect(await next).toMatchObject({ ok: true })
  })

  it("ends a slow picker after two minutes, keeps the grant and reports the failure", async () => {
    vi.useFakeTimers()
    const { call, allow, opening, stream, notice, ready, screenshot } = setup()
    await allow()
    const result = call()
    await opening
    vi.advanceTimersByTime(120_000)
    await result
    expect((await stream.next()).value).toMatchObject({ type: "stop", keepHelper: false })
    expect(notice.mock.calls.at(-1)?.[1]).toContain("too long")
    const next = call()
    screenshot((await ready((await stream.next()).value)).value)
    expect(await next).toMatchObject({ ok: true })
  })

  it("takes permission back on Stop while opening", async () => {
    const { call, allow, opening, computer, refusedUntilPrompt } = setup()
    await allow()
    const result = call()
    await opening
    computer.stop()
    expect(await result).toEqual({ ok: false, reason: revoked })
    await refusedUntilPrompt(revoked)
  })

  it.each(["picker", "helper"])(
    "reopens after a %s failure without a second approval",
    async (failure) => {
      const { call, allow, opening, first, computer, stream, ready, screenshot } = setup()
      await allow()
      const result = call()
      const { value } = failure === "picker" ? await opening : await first()
      if (!value?.lease) throw Error("No request")
      computer.desktop.reply("main", {
        type: "stopped",
        lease: value.lease,
        reason: "Unavailable",
        revoked: false,
      })
      expect(await result).toMatchObject({
        ok: false,
        reason: expect.stringContaining("Unavailable"),
      })
      expect((await stream.next()).value).toMatchObject({ type: "stop", keepHelper: false })
      const next = call()
      screenshot((await ready((await stream.next()).value)).value)
      expect(await next).toMatchObject({ ok: true })
    },
  )

  it.each(["Sharing ended", "Computer use stopped."])(
    "keeps a desktop revocation in force (%s)",
    async (reason) => {
      const { call, allow, first, computer, refusedUntilPrompt } = setup()
      await allow()
      const result = call()
      const { value } = await first()
      if (!value?.lease) throw Error("No request")
      computer.desktop.reply("main", {
        type: "stopped",
        lease: value.lease,
        reason,
        revoked: true,
      })
      expect(await result).toMatchObject({ ok: false, reason: expect.stringContaining(revoked) })
      await refusedUntilPrompt(revoked)
    },
  )

  it("bounds a call even if the desktop goes silent", async () => {
    vi.useFakeTimers()
    const { call, allow, first, stream } = setup()
    await allow()
    const result = call([{ action: "key", keys: "enter" }])
    await first()
    vi.advanceTimersByTime(18_000)
    expect(await result).toMatchObject({ ok: false, reason: expect.stringContaining("time") })
    expect((await stream.next()).value).toMatchObject({ type: "stop", keepHelper: false })
  })
})

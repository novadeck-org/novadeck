import { agentNames, type AgentName, type ComputerRequest } from "@novadeck/protocol"
import { onTestFinished, vi } from "vitest"

import { Approvals } from "../terminals/approvals.js"
import { describe, expect, it } from "../test.js"
import { Computer } from "./computer.js"

const shot = [{ action: "screenshot" }]
const setup = (agent: AgentName = "codex") => {
  const approvals = new Approvals()
  const modal = approvals.follow("ui")
  const terminal = (id: string) => ({
    summary: { id, sessionId: "session", handle: id },
    token: "token",
    terminal: { exiting: false },
    closed: false,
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
  const screenshot = (request: ComputerRequest | void) => {
    if (request?.type !== "act") throw Error("No action")
    expect(request.action.action).toBe("screenshot")
    const { requestId } = request
    for (const data of ["YWJj", "ZGVm"])
      computer.desktop.reply("main", { type: "part", requestId, data })
    computer.desktop.reply("main", {
      type: "done",
      requestId,
      screen: { width: 100, height: 100, still: true },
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
  }
}

describe("Computer use", () => {
  it("takes only the answer from the client that got the modal", async () => {
    const { approvals, ask, call, notice } = setup()
    expect(await call(shot, "fox", "wrong")).toMatchObject({ ok: false })
    const requestId = await ask()
    expect(() => approvals.answer({ requestId, approved: true }, "other")).toThrow()
    expect(await call()).toMatchObject({ ok: false, reason: expect.stringContaining("waiting") })
    approvals.answer({ requestId, approved: false }, "ui")
    expect(notice.mock.calls[0]?.[1]).toContain("declined")
    expect(await ask()).not.toBe(requestId)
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
      expect((await stream.next()).value).toMatchObject({ type: "stop" })
      await ask()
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
    expect((await stream.next()).value).toMatchObject({ type: "stop" })
    fox.bound.activity.state = "working"
    const again = call()
    const action = await ready((await stream.next()).value)
    vi.advanceTimersByTime(10_000)
    screenshot(action.value)
    expect(await again).toMatchObject({ ok: true })
    vi.advanceTimersByTime(59_999)
    expect(await call(shot, "owl")).toMatchObject({ ok: false })
    vi.advanceTimersByTime(1)
    expect((await stream.next()).value).toMatchObject({ type: "stop" })
  })

  it("stops a pending action immediately and takes permission back", async () => {
    const { computer, allow, call, first, stream, ask } = setup()
    await allow()
    const result = call([{ action: "type", text: "hello" }])
    expect((await first()).value).toMatchObject({ type: "act" })
    computer.stop()
    expect(await result).toMatchObject({ ok: false, reason: expect.stringContaining("stopped") })
    expect((await stream.next()).value).toMatchObject({ type: "stop" })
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

  it("withdraws an unanswered request and refuses a cached tool with the switch off", async () => {
    const { computer, ask, call, modal, approvals } = setup()
    const requestId = await ask()
    computer.switched(false)
    expect((await modal.next()).value).toEqual({ type: "withdrawn", requestId })
    expect(() => approvals.answer({ requestId, approved: true }, "ui")).toThrow()
    expect(await call()).toMatchObject({ ok: false })
    computer.switched(true)
    await ask()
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
    const { computer, call, allow, first } = setup()
    await allow()
    const result = call()
    const { value } = await first()
    if (!value) throw Error("No action")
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
    expect((await state.next()).value).toEqual({ available: true, holder: null })
    await state.return(undefined)
    expect(await result).toMatchObject({ ok: false })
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
    expect((await stream.next()).value).toMatchObject({ type: "stop" })
    expect(notice.mock.calls.at(-1)?.[1]).toContain("too long")
    const next = call()
    screenshot((await ready((await stream.next()).value)).value)
    expect(await next).toMatchObject({ ok: true })
  })

  it("takes permission back on Stop while opening", async () => {
    const { call, allow, opening, computer, ask } = setup()
    await allow()
    const result = call()
    await opening
    computer.stop()
    expect(await result).toMatchObject({ ok: false })
    await ask()
  })

  it.each(["picker", "helper"])(
    "reopens after a %s failure without a second approval",
    async (failure) => {
      const { call, allow, opening, first, computer, stream, ready, screenshot } = setup()
      await allow()
      const result = call()
      const { value } = failure === "picker" ? await opening : await first()
      if (!value) throw Error("No request")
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
      expect((await stream.next()).value).toMatchObject({ type: "stop" })
      const next = call()
      screenshot((await ready((await stream.next()).value)).value)
      expect(await next).toMatchObject({ ok: true })
    },
  )

  it("takes permission back when the user ends system sharing", async () => {
    const { call, allow, first, computer, ask } = setup()
    await allow()
    const result = call()
    const { value } = await first()
    if (!value) throw Error("No request")
    computer.desktop.reply("main", {
      type: "stopped",
      lease: value.lease,
      reason: "Sharing ended",
      revoked: true,
    })
    expect(await result).toMatchObject({ ok: false })
    await ask()
  })

  it("bounds a call even if the desktop goes silent", async () => {
    vi.useFakeTimers()
    const { call, allow, first, stream } = setup()
    await allow()
    const result = call([{ action: "key", keys: "enter" }])
    await first()
    vi.advanceTimersByTime(18_000)
    expect(await result).toMatchObject({ ok: false, reason: expect.stringContaining("time") })
    expect((await stream.next()).value).toMatchObject({ type: "stop" })
  })
})

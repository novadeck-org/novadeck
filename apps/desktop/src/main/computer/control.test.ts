import { PassThrough } from "node:stream"

import type { ComputerReply, ComputerRequest, ScreenshotLongest } from "@novadeck/protocol"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { control } from "./control"
import { Helper } from "./helper"

// A real pipe, including EOF and a process dying with an input outstanding.
const script = String.raw`
const send = answer => console.log(JSON.stringify(answer))
const mode = process.argv[1]
let open = false
require("node:readline").createInterface({input:process.stdin}).on("line", line => {
  const {id, op, remainingMs, longest} = JSON.parse(line)
  if (op === "close") {
    if (mode === "stuck") return
    return setTimeout(() => { open = false; send({id, ok:true}) }, 40)
  }
  if (op === "open") {
    if (open) return send({id, ok:false, message:"Previous session still open."})
    open = true
    if (mode === "refuse") return send({id, ok:false, message:"Sharing declined."})
    return setTimeout(() => send({id, ok:true}), mode === "slow" ? 100 : 0)
  }
  if (mode === "budget" && op === "type" &&
      !(Number.isInteger(remainingMs) && remainingMs > 0 && remainingMs <= 5000))
    return send({id, ok:false, message:"Invalid time left."})
  if (mode === "hang") {
    setInterval(() => {}, 30_000)
    return send({event:"stopped", by:"user"})
  }
  if (mode === "die") process.exit(1)
  if (mode === "measure") {
    if (op === "key") return send({id, ok:false, message:"Key failed.", inputMs:0.25})
    if (op === "move") return send({id, ok:true, inputMs:8, pointer:{
      frames:2, displacement:10, minIntervalMs:4, maxIntervalMs:4, meanIntervalMs:4, endpointReached:true
    }})
    return send({id, ok:true, png:"iVBORw0KGgo=", width:2, height:2, still:true,
      inputMs:180, captureMs:2, stabilizeMs:151, encodeMs:20, totalMs:175})
  }
  if (["user", "system", "missing"].includes(mode)) {
    open = false
    return send({event:"stopped", by:mode === "missing" ? undefined : mode, reason:"Sharing ended."})
  }
  if (mode === "size" || mode === "oversized")
    return send({id, ok:true, width:longest, height:mode === "size" ? 2 : longest + 1,
      still:true, png:"iVBORw0KGgo="})
  send({id, ok:true, width:2, height:2, still:true,
    png:mode === "jpeg" ? "/9j/AA==" : "iVBORw0KGgo=",
    mime:mode === "png" ? undefined : mode === "gif" ? "image/gif" : "image/jpeg"})
})
`
const setup = (mode: string) => {
  const opens = vi.spyOn(Helper.prototype, "open")
  onTestFinished(() => {
    opens.mockRestore()
  })
  const controller = new AbortController()
  const requests = new PassThrough({ objectMode: true })
  const replies = new PassThrough({ objectMode: true })
  const unregister = vi.fn<() => void>()
  const widget = vi.fn<(stop: () => void, key: string | undefined, signal: AbortSignal) => void>()
  let stopKey: () => void
  const running = control(
    {
      computer: async () => requests,
      computerReply: async (reply) => {
        replies.write(reply)
      },
    },
    {
      path: process.execPath,
      args: ["-e", script, mode],
      widget,
      shortcut: (stop) => {
        stopKey = stop
        return { stopKey: "Ctrl+Shift+F12", unregister }
      },
    },
    controller.signal,
  )
  onTestFinished(async () => {
    controller.abort()
    requests.end()
    await running
    replies.end()
  })
  const stream = replies.iterator()
  const next = async (): Promise<ComputerReply> => (await stream.next()).value
  const send = (request: ComputerRequest) => requests.write(request)
  const act = (screenshotLongest?: ScreenshotLongest) =>
    send({
      screenshotLongest,
      type: "act",
      lease: "hold",
      requestId: "one",
      deadline: Date.now() + 5000,
      action:
        mode === "die" || mode === "hang" || mode === "budget"
          ? { action: "type", text: "hi" }
          : { action: "screenshot" },
    })
  send({ type: "open", lease: "hold" })
  const ready = async (lease: string) => {
    expect(await next()).toMatchObject({ type: "shortcut", lease })
    expect(await next()).toEqual({ type: "ready", lease })
    const helper = opens.mock.contexts.at(-1)
    if (!(helper instanceof Helper)) throw Error("The helper did not open.")
    return helper
  }
  return {
    next,
    act,
    send,
    unregister,
    widget,
    ready,
    controller,
    requests,
    running,
    pressStop: () => stopKey(),
  }
}

describe("desktop control", () => {
  it("sends measurements on done, including waits and failed input", async () => {
    const { ready, next, act, send } = setup("measure")
    await ready("hold")
    act()
    expect(await next()).toEqual({ type: "part", requestId: "one", data: "iVBORw0KGgo=" })
    expect(await next()).toEqual({
      type: "done",
      requestId: "one",
      screen: { width: 2, height: 2, still: true },
      mime: "image/png",
      inputMs: 180,
      captureMs: 2,
      stabilizeMs: 151,
      encodeMs: 20,
      totalMs: 175,
    })
    const request = { type: "act", lease: "hold", deadline: Date.now() + 5000 } as const
    send({ ...request, requestId: "two", action: { action: "move", x: 1, y: 1 } })
    expect(await next()).toEqual({
      type: "done",
      requestId: "two",
      inputMs: 8,
      pointer: {
        frames: 2,
        displacement: 10,
        minIntervalMs: 4,
        maxIntervalMs: 4,
        meanIntervalMs: 4,
        endpointReached: true,
      },
    })
    send({ ...request, requestId: "three", action: { action: "wait", ms: 1 } })
    expect(await next()).toEqual({ type: "done", requestId: "three", inputMs: expect.any(Number) })
    send({ ...request, requestId: "four", action: { action: "key", keys: "enter" } })
    expect(await next()).toEqual({
      type: "done",
      requestId: "four",
      inputMs: 0.25,
      error: "Key failed.",
    })
  })

  it("sends the time left until the action deadline to the helper", async () => {
    const { ready, next, act } = setup("budget")
    await ready("hold")
    act()
    expect(await next()).toEqual({ type: "done", requestId: "one" })
  })

  it("waits for close before reopening and shuts down an idle helper with the switch", async () => {
    const { ready, send } = setup("png")
    const first = await ready("hold")
    send({ type: "stop", lease: "hold", keepHelper: true })
    send({ type: "open", lease: "again" })
    expect(await ready("again")).toBe(first)
    send({ type: "stop", lease: "again", keepHelper: true })
    send({ type: "stop", lease: null, keepHelper: false })
    await first.exited
    send({ type: "open", lease: "fresh" })
    expect(await ready("fresh")).not.toBe(first)
  })

  it.each(["disconnect", "quit", "stuck"])("ends an idle helper on %s", async (mode) => {
    const { ready, send, controller, requests, running } = setup(mode)
    const helper = await ready("hold")
    send({ type: "stop", lease: "hold", keepHelper: true })
    if (mode === "disconnect") {
      requests.end()
      await running
    } else if (mode === "quit") controller.abort()
    await expect(helper.exited).resolves.toBeUndefined()
  })

  it("kills the helper and revokes permission on the stop key", async () => {
    const { ready, pressStop, next } = setup("png")
    const helper = await ready("hold")
    pressStop()
    expect(await next()).toMatchObject({ type: "stopped", revoked: true })
    await expect(helper.exited).resolves.toBeUndefined()
  })

  it("binds the floating Stop to its own hold and interrupts an outstanding wait", async () => {
    const { ready, widget, send, next } = setup("png")
    await ready("hold")
    const [oldStop, key, first] = widget.mock.calls[0]!
    expect(key).toBe("Ctrl+Shift+F12")
    send({ type: "stop", lease: "hold", keepHelper: true })
    send({ type: "open", lease: "second" })
    const helper = await ready("second")
    expect(first.aborted).toBe(true)
    const [stop, , active] = widget.mock.calls[1]!
    oldStop()
    expect(active.aborted).toBe(false)
    send({
      type: "act",
      lease: "second",
      requestId: "wait",
      deadline: Date.now() + 5000,
      action: { action: "wait", ms: 3000 },
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
    stop()
    expect(active.aborted).toBe(true)
    expect(await next()).toMatchObject({ type: "stopped", lease: "second", revoked: true })
    await expect(helper.exited).resolves.toBeUndefined()
  })

  it("never keeps the helper without an explicit true", async () => {
    const { ready, requests } = setup("png")
    const helper = await ready("hold")
    requests.write({ type: "stop", lease: "hold" })
    await expect(helper.exited).resolves.toBeUndefined()
  })

  it("aborts expired input and ends the process", async () => {
    const { ready, next, send } = setup("png")
    const helper = await ready("hold")
    send({
      type: "act",
      lease: "hold",
      requestId: "one",
      action: { action: "type", text: "hi" },
      deadline: Date.now() - 1,
    })
    expect(await next()).toMatchObject({ type: "stopped", revoked: false })
    await expect(helper.exited).resolves.toBeUndefined()
  })

  it("can stop during a slow open without sending a late ready", async () => {
    const { next, send, unregister } = setup("slow")
    expect(await next()).toMatchObject({ type: "shortcut" })
    send({ type: "stop", lease: "hold", keepHelper: false })
    send({ type: "open", lease: "again" })
    expect(await next()).toMatchObject({ type: "shortcut", lease: "again" })
    expect(unregister).toHaveBeenCalledOnce()
    expect(await next()).toEqual({ type: "ready", lease: "again" })
  })

  it("closes after a refusal", async () => {
    const { next, unregister } = setup("refuse")
    await next()
    expect(await next()).toMatchObject({
      type: "stopped",
      reason: "Sharing declined.",
      revoked: false,
    })
    expect(unregister).toHaveBeenCalledOnce()
  })

  it.each(["die", "user", "system", "missing"])(
    "reports why the helper stopped (%s)",
    async (mode) => {
      const { next, act, unregister, ready, send } = setup(mode)
      const first = await ready("hold")
      act()
      expect(await next()).toMatchObject({
        type: "stopped",
        revoked: mode === "user",
        reason: mode === "die" ? "The desktop helper stopped." : "Sharing ended.",
      })
      expect(unregister).toHaveBeenCalledOnce()
      const keepHelper = mode === "system" || mode === "missing"
      send({ type: "stop", lease: "hold", keepHelper })
      send({ type: "open", lease: "second" })
      const second = await ready("second")
      expect(second === first).toBe(keepHelper)
    },
  )

  it.each([1024, 1280, 1536, undefined] as const)(
    "sends the screenshot limit %s to the helper",
    async (limit) => {
      const { next, ready, act } = setup("size")
      await ready("hold")
      act(limit)
      expect(await next()).toMatchObject({ type: "part" })
      expect(await next()).toMatchObject({ type: "done", screen: { width: limit ?? 1536 } })
    },
  )

  it("rejects a picture taller than the requested limit before sending any parts", async () => {
    const { next, ready, act } = setup("oversized")
    await ready("hold")
    act(1024)
    expect(await next()).toMatchObject({
      type: "done",
      error: expect.stringContaining("unreadable"),
    })
  })

  it.each(["png", "jpeg"])("returns a %s picture", async (mode) => {
    const { next, act } = setup(mode)
    await next()
    await next()
    act()
    expect(await next()).toMatchObject({ type: "part" })
    expect(await next()).toMatchObject({ type: "done", mime: "image/" + mode })
  })

  it.each(["mismatch", "gif"])("rejects a bad picture (%s)", async (mode) => {
    const { next, act } = setup(mode)
    await next()
    await next()
    act()
    expect(await next()).toMatchObject({
      type: "done",
      error: expect.stringContaining("unreadable"),
    })
  })
})

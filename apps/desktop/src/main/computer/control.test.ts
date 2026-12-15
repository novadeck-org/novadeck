import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"
import { setTimeout as delay } from "node:timers/promises"

import type { ComputerReply, ComputerRequest } from "@novadeck/protocol"
import type { App } from "electron"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { control } from "./control"
import { ComputerGuard } from "./guard"
import { Helper } from "./helper"

// A real pipe, including EOF and a process dying with an input outstanding.
const script = String.raw`
const send = answer => console.log(JSON.stringify(answer))
const mode = process.argv[1]
let open = false
require("node:readline").createInterface({input:process.stdin}).on("line", line => {
  const {id, op, text} = JSON.parse(line)
  if (op === "close") {
    if (mode === "stuck") return
    return setTimeout(() => { open = false; send({id, ok:true}) }, 40)
  }
  if (op === "check" && text.includes("👍")) return send({id, ok:false, message:"Cannot type 👍."})
  if (op === "open") {
    if (open) return send({id, ok:false, message:"Previous session still open."})
    open = true
    if (mode === "refuse") return send({id, ok:false, message:"Sharing declined."})
    return setTimeout(() => send({id, ok:true}), mode === "slow" ? 100 : 0)
  }
  if (mode === "hang") {
    setInterval(() => {}, 30_000)
    return send({event:"stopped", by:"user"})
  }
  if (mode === "die") process.exit(1)
  if (["user", "system", "missing"].includes(mode)) {
    open = false
    return send({event:"stopped", by:mode === "missing" ? undefined : mode, reason:"Sharing ended."})
  }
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
  let stopKey: () => void
  const app = new EventEmitter()
  const guard = new ComputerGuard(app as App)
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
      guard,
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
  const act = () =>
    send({
      type: "act",
      lease: "hold",
      requestId: "one",
      deadline: Date.now() + 5000,
      action:
        mode === "die" || mode === "hang"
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
    app,
    guard,
    ready,
    controller,
    requests,
    running,
    pressStop: () => stopKey(),
  }
}

describe("desktop control", () => {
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

  it("ends the hold if a new pane opens developer tools despite the disabled menu", async () => {
    const { ready, next, app, unregister } = setup("png")
    const helper = await ready("hold")
    const page = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      closeDevTools: vi.fn<() => void>(),
    })
    app.emit("web-contents-created", {}, page)
    page.emit("devtools-opened")
    expect(await next()).toMatchObject({ type: "stopped", revoked: false, lease: "hold" })
    expect(page.closeDevTools).toHaveBeenCalledOnce()
    expect(page.listenerCount("devtools-opened")).toBe(0)
    expect(unregister).toHaveBeenCalledOnce()
    await helper.exited
  })

  it("kills the helper and revokes permission on the stop key", async () => {
    const { ready, pressStop, next } = setup("png")
    const helper = await ready("hold")
    pressStop()
    expect(await next()).toMatchObject({ type: "stopped", revoked: true })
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

  it("checks the entire text before sending a first chunk containing Enter", async () => {
    const { ready, next, send } = setup("png")
    const helper = await ready("hold")
    const input = vi.spyOn(helper, "input")
    const text = "command\n" + "a".repeat(291) + "👍"
    send({
      type: "act",
      lease: "hold",
      requestId: "one",
      action: { action: "type", text },
      deadline: Date.now() + 5000,
    })
    expect(await next()).toMatchObject({ type: "done", error: "Cannot type 👍." })
    expect(input).not.toHaveBeenCalled()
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

  it("guards input until a helper ignoring EOF has exited and its events have drained", async () => {
    const { next, act, app, guard } = setup("hang")
    const run = vi.spyOn(guard, "run")
    const page = new EventEmitter()
    app.emit("web-contents-created", {}, page)
    const preventDefault = vi.fn<() => void>()
    const type = () => page.emit("before-input-event", { preventDefault }, { type: "keyDown" })
    await next()
    await next()
    act()
    expect(await next()).toMatchObject({ type: "stopped" })
    // Past the normal drain, before the forced exit.
    await delay(150)
    type()
    expect(page.listenerCount("before-input-event")).toBe(1)
    await expect(run.mock.results[0]?.value).rejects.toThrow("helper stopped")
    type()
    expect(preventDefault).not.toHaveBeenCalled()
    expect(page.listenerCount("before-input-event")).toBe(0)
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

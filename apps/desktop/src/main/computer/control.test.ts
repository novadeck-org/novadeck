import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"

import type { ComputerReply, ComputerRequest } from "@novadeck/protocol"
import type { App } from "electron"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { control } from "./control"
import { ComputerGuard } from "./guard"

// A real pipe, including EOF and a process dying with an input outstanding.
const script = String.raw`
const send = answer => console.log(JSON.stringify(answer))
const mode = process.argv[1]
require("node:readline").createInterface({input:process.stdin}).on("line", line => {
  const {id, op} = JSON.parse(line)
  if (op === "open") {
    if (mode === "refuse") return send({id, ok:false, message:"Sharing declined."})
    return setTimeout(() => send({id, ok:true}), mode === "slow" ? 100 : 0)
  }
  if (mode === "die") process.exit(1)
  if (mode === "end") return send({event:"stopped"})
  send({id, ok:true, width:2, height:2, still:true,
    png:mode === "jpeg" ? "/9j/AA==" : "iVBORw0KGgo=",
    mime:mode === "png" ? undefined : mode === "gif" ? "image/gif" : "image/jpeg"})
})
`
const setup = (mode: string) => {
  const controller = new AbortController()
  const requests = new PassThrough({ objectMode: true })
  const replies = new PassThrough({ objectMode: true })
  const unregister = vi.fn<() => void>()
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
      tokenFile: "",
      guard: new ComputerGuard(new EventEmitter() as App),
      shortcut: () => ({ stopKey: "Ctrl+Shift+F12", unregister }),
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
      action: mode === "die" ? { action: "type", text: "hi" } : { action: "screenshot" },
    })
  send({ type: "open", lease: "hold" })
  return { next, act, send, unregister }
}

describe("desktop control", () => {
  it("can stop during a slow open without sending a late ready", async () => {
    const { next, send, unregister } = setup("slow")
    expect(await next()).toMatchObject({ type: "shortcut" })
    send({ type: "stop", lease: "hold" })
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

  it.each(["die", "end"])("reports why the helper stopped (%s)", async (mode) => {
    const { next, act, unregister } = setup(mode)
    await next()
    expect(await next()).toMatchObject({ type: "ready" })
    act()
    expect(await next()).toMatchObject({ type: "stopped", revoked: mode === "end" })
    expect(unregister).toHaveBeenCalledOnce()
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

import { setTimeout as delay } from "node:timers/promises"

import { maxUploadPartLength, type ComputerReply, type ComputerRequest } from "@novadeck/protocol"
import type { Runner } from "@novadeck/runner-client"

import type { ComputerGuard } from "./guard.js"
import { Helper } from "./helper.js"

type Act = Extract<ComputerRequest, { type: "act" }>
type Host = Pick<Runner["host"], "computer" | "computerReply">
type Options = {
  path: string
  guard: ComputerGuard
  shortcut: (stop: () => void) => { stopKey: string; unregister: () => void } | undefined
  args?: string[]
}

const reasonOf = (error: unknown) =>
  ((error instanceof Error && error.message) || "Desktop control stopped.").slice(0, 1024)

/** One lease, from the first approved call until Stop, turn end or loss of the host. */
class Hold {
  private readonly cancel = new AbortController()
  private readonly shortcut: ReturnType<Options["shortcut"]>

  constructor(
    readonly lease: string,
    private readonly helper: Helper,
    private readonly options: Options,
    private readonly stop: (reason: string, revoked?: boolean) => void,
  ) {
    this.shortcut = options.shortcut(() => stop("Computer use stopped.", true))
  }

  get stopKey() {
    return this.shortcut?.stopKey
  }

  async open(reply: (message: ComputerReply) => Promise<void>) {
    await this.helper.open()
    if (!this.cancel.signal.aborted) await reply({ type: "ready", lease: this.lease })
  }

  close() {
    this.cancel.abort()
    this.shortcut?.unregister()
  }

  async act(
    { requestId, action, deadline }: Act,
    reply: (message: ComputerReply) => Promise<void>,
  ) {
    const { signal } = this.cancel
    const check = () => {
      signal.throwIfAborted()
      if (Date.now() >= deadline) throw new Error("The desktop action ran out of time.")
    }
    const done = { type: "done", requestId } as const
    const timeout = () => this.stop("The desktop action ran out of time.")
    const timer = setTimeout(timeout, Math.max(0, deadline - Date.now()))
    try {
      check()
      if (action.action === "screenshot") {
        const { png, mime, screen } = await this.helper.screenshot()
        for (let i = 0; i < png.length; i += maxUploadPartLength) {
          check()
          // eslint-disable-next-line no-await-in-loop -- Keep a single ordered frame in flight.
          await reply({ type: "part", requestId, data: png.slice(i, i + maxUploadPartLength) })
        }
        check()
        await reply({ ...done, mime, screen })
        return
      }
      if (action.action === "wait") await delay(action.ms, undefined, { signal })
      else {
        const { guard } = this.options
        const options = {
          kind: action.action,
          deadline,
          stop: timeout,
          closing: () => (signal.aborted ? this.helper.settled : undefined),
        }
        const send = (input: typeof action) => {
          check()
          return this.helper.input(input)
        }
        const { blocked } =
          action.action === "type"
            ? await guard.type(
                action.text,
                (text) => send({ action: "type", text }),
                options,
                () => this.helper.check(action.text),
              )
            : action.action === "scroll"
              ? await guard.scroll(
                  action,
                  (x, y) => send({ action: "move", x, y }),
                  () => send(action),
                  options,
                )
              : await guard.run(() => send(action), options)
        if (blocked) throw new Error("Novadeck blocked input to its own window.")
      }
      check()
      await reply(done)
    } catch (error) {
      if (!signal.aborted && Date.now() >= deadline) timeout()
      else if (!signal.aborted) await reply({ ...done, error: reasonOf(error) })
    } finally {
      clearTimeout(timer)
    }
  }
}

/** Keep reading the stream while an action runs, so Stop never queues behind it. */
export const control = async (host: Host, options: Options, signal: AbortSignal) => {
  let hold: Hold | undefined
  let helper: Helper | undefined
  const clear = () => {
    hold?.close()
    hold = undefined
  }
  const shutdown = () => {
    clear()
    helper?.close()
    helper = undefined
  }
  signal.addEventListener("abort", shutdown, { once: true })
  const reply = (message: ComputerReply) => host.computerReply(message)
  const stopped = (reason: string, revoked = false, reusable = false) => {
    const lease = hold?.lease
    if (reusable) clear()
    else shutdown()
    if (lease)
      void reply({
        type: "stopped",
        lease,
        reason,
        revoked,
        ...(reusable && { reusable: true as const }),
      }).catch(shutdown)
  }
  try {
    for await (const request of await host.computer(signal)) {
      if (signal.aborted) break
      if (request.type === "stop") {
        if (request.lease === null) shutdown()
        else if (!hold || hold.lease === request.lease) {
          if (request.keepHelper !== true) shutdown()
          else if (hold) {
            clear()
            helper?.release()
          }
        }
        continue
      }
      const { lease } = request
      const stop = (reason: string, revoked = false) => {
        if (hold?.lease === lease) stopped(reason, revoked)
      }
      if (request.type === "open") {
        if (hold) shutdown()
        helper ??= new Helper(options.path, stopped, options.args)
        hold = new Hold(lease, helper, options, stop)
        if (hold.stopKey)
          void reply({ type: "shortcut", lease, stopKey: hold.stopKey }).catch(() =>
            stop("The desktop connection was lost."),
          )
        void hold.open(reply).catch((error) => stop(reasonOf(error)))
        continue
      }
      if (hold?.lease !== lease) {
        void reply({
          type: "done",
          requestId: request.requestId,
          error: "The action expired before it could run.",
        }).catch(shutdown)
        continue
      }
      void hold.act(request, reply).catch((error) => stop(reasonOf(error)))
    }
  } finally {
    signal.removeEventListener("abort", shutdown)
    shutdown()
  }
}

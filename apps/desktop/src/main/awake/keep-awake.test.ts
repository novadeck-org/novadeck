import type { IpcMainEvent } from "electron"

import {
  keepAwakeChannel,
  keepAwakeHoldingChannel,
  keepAwakeHoldingRequestChannel,
} from "../../bridge.js"
import { describe, expect, it } from "../../test"
import { registerKeepAwakeHoldingIpc, registerKeepAwakeIpc, tellKeepAwake } from "./keep-awake"

describe("the page's word on keeping the computer awake", () => {
  const registered = (own: boolean) => {
    const listeners = new Map<string, (event: IpcMainEvent, value: unknown) => void>()
    const wished: unknown[] = []
    registerKeepAwakeIpc(
      { on: (channel, listener) => void listeners.set(channel, listener) },
      () => own,
      (wish) => void wished.push(wish),
    )
    return {
      report: (value: unknown) => listeners.get(keepAwakeChannel)?.({} as IpcMainEvent, value),
      wished,
    }
  }

  it("is followed from the app's own page, a boolean as while agents work", () => {
    const { report, wished } = registered(true)
    report(true)
    report(false)
    report({ on: true, always: true, until: 5 })
    expect(wished).toEqual([
      { on: true, always: false, until: null },
      { on: false, always: false, until: null },
      { on: true, always: true, until: 5 },
    ])
  })

  it("is dropped from any other page", () => {
    const other = registered(false)
    other.report(true)
    other.report({ on: true, always: true, until: null })
    expect(other.wished).toEqual([])
  })

  it("is dropped when it is malformed", () => {
    const own = registered(true)
    const bad = [
      undefined,
      null,
      1,
      "true",
      {},
      [],
      { on: true },
      { on: "yes", always: false, until: null },
      { on: true, always: 1, until: null },
      { on: true, always: true, until: "5" },
      { on: true, always: true, until: -1 },
      { on: true, always: true, until: 1.5 },
      { on: true, always: true, until: Number.NaN },
      { on: true, always: true, until: Infinity },
      { on: true, always: true },
    ]
    for (const value of bad) own.report(value)
    expect(own.wished).toEqual([])
  })

  it("keeps only the wish's own fields", () => {
    const own = registered(true)
    own.report({ on: true, always: false, until: null, extra: "x" })
    expect(own.wished).toEqual([{ on: true, always: false, until: null }])
  })
})

describe("telling the pages whether the computer is kept awake", () => {
  it("reaches every page of the app on each change", () => {
    const sent: string[] = []
    const page = (name: string) => ({
      send: (channel: string, holding: unknown) => void sent.push(`${name}:${channel}:${holding}`),
    })
    tellKeepAwake(() => [page("a"), page("b")])(true)
    expect(sent).toEqual([`a:${keepAwakeHoldingChannel}:true`, `b:${keepAwakeHoldingChannel}:true`])
  })

  const requested = (own: boolean, holding: boolean) => {
    const listeners = new Map<string, (event: IpcMainEvent) => void>()
    const sent: unknown[][] = []
    registerKeepAwakeHoldingIpc(
      { on: (channel, listener) => void listeners.set(channel, listener) },
      () => own,
      () => holding,
    )
    listeners.get(keepAwakeHoldingRequestChannel)?.({
      sender: { send: (...args: unknown[]) => void sent.push(args) },
    } as unknown as IpcMainEvent)
    return sent
  }

  it("answers a request from the app's own page with the current state", () => {
    expect(requested(true, true)).toEqual([[keepAwakeHoldingChannel, true]])
    expect(requested(true, false)).toEqual([[keepAwakeHoldingChannel, false]])
  })

  it("drops a request from any other page", () => {
    expect(requested(false, true)).toEqual([])
  })
})

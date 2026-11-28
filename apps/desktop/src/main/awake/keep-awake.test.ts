import type { IpcMainEvent } from "electron"

import {
  keepAwakeChannel,
  keepAwakeHoldingChannel,
  keepAwakeHoldingRequestChannel,
} from "../../bridge.js"
import { context, describe, expect, it } from "../../test"
import {
  createKeepAwake,
  registerKeepAwakeHoldingIpc,
  registerKeepAwakeIpc,
  tellKeepAwake,
  type Clock,
} from "./keep-awake"

// A clock the test moves: timers run when `tick` passes their time.
const fakeClock = () => {
  let now = 1_000_000
  let next = 0
  const timers = new Map<number, { at: number; run: () => void }>()
  const clock: Clock = {
    now: () => now,
    after: (ms, run) => {
      next += 1
      timers.set(next, { at: now + ms, run })
      return next
    },
    cancel: (timer) => void timers.delete(timer as number),
  }
  return {
    clock,
    at: () => now,
    pending: () => timers.size,
    // Moves the clock without running timers, as a computer asleep does.
    sleep(ms: number) {
      now += ms
    },
    tick(ms: number) {
      const to = now + ms
      for (;;) {
        const due = [...timers]
          .filter(([, timer]) => timer.at <= to)
          .toSorted((a, b) => a[1].at - b[1].at)
        const first = due[0]
        if (!first) break
        timers.delete(first[0])
        now = Math.max(now, first[1].at)
        first[1].run()
      }
      now = to
    },
  }
}

const agents = { on: true, always: false, until: null } as const

// A keep-awake whose holds are counted: taken, and released, and what it said of holding.
const counted = () => {
  const time = fakeClock()
  const holds = { taken: 0, released: 0 }
  const said: boolean[] = []
  const keepAwake = createKeepAwake(
    () => {
      holds.taken += 1
      return { release: () => void (holds.released += 1) }
    },
    { clock: time.clock, changed: (holding) => void said.push(holding) },
  )
  return { keepAwake, holds, said, time }
}

describe("keeping the computer awake", () => {
  context("while agents work is wished", () => {
    it("holds once an agent works, and lets go once none does", () => {
      const { keepAwake, holds, said } = counted()
      keepAwake.wish(agents)
      expect(keepAwake.holding()).toBe(false)
      keepAwake.working(true)
      expect(keepAwake.holding()).toBe(true)
      keepAwake.working(false)
      expect(keepAwake.holding()).toBe(false)
      expect(holds).toEqual({ taken: 1, released: 1 })
      expect(said).toEqual([true, false])
    })

    it("takes one hold however often it is told", () => {
      const { keepAwake, holds, said } = counted()
      keepAwake.working(true)
      keepAwake.wish(agents)
      keepAwake.wish(agents)
      keepAwake.working(true)
      expect(holds).toEqual({ taken: 1, released: 0 })
      expect(said).toEqual([true])
    })
  })

  context("while nothing is wished", () => {
    it("never holds, however agents work", () => {
      const { keepAwake, holds } = counted()
      keepAwake.working(true)
      keepAwake.wish({ on: false, always: false, until: null })
      keepAwake.wish({ on: false, always: true, until: null })
      expect(holds).toEqual({ taken: 0, released: 0 })
    })

    it("lets go as soon as they turn it off mid-turn", () => {
      const { keepAwake, holds } = counted()
      keepAwake.wish(agents)
      keepAwake.working(true)
      keepAwake.wish({ on: false, always: false, until: null })
      expect(keepAwake.holding()).toBe(false)
      expect(holds).toEqual({ taken: 1, released: 1 })
    })
  })

  context("while it is wished whatever agents do", () => {
    it("holds with no agent at work, with no end", () => {
      const { keepAwake, holds, time } = counted()
      keepAwake.wish({ on: true, always: true, until: null })
      time.tick(10 * 24 * 3_600_000)
      expect(keepAwake.holding()).toBe(true)
      expect(holds).toEqual({ taken: 1, released: 0 })
    })

    it("holds until its time, even with every agent resting, then lets go by itself", () => {
      const { keepAwake, holds, said, time } = counted()
      keepAwake.working(false)
      keepAwake.wish({ on: true, always: true, until: time.at() + 3_600_000 })
      time.tick(3_599_000)
      expect(keepAwake.holding()).toBe(true)
      time.tick(1_000)
      expect(keepAwake.holding()).toBe(false)
      expect(holds).toEqual({ taken: 1, released: 1 })
      expect(said).toEqual([true, false])
      expect(time.pending()).toBe(0)
    })

    it("holds nothing for a time already past", () => {
      const { keepAwake, holds, time } = counted()
      keepAwake.wish({ on: true, always: true, until: time.at() - 1 })
      expect(holds.taken).toBe(0)
      expect(time.pending()).toBe(0)
    })

    it("waits in turns for a time further than a timer reaches", () => {
      const { keepAwake, time } = counted()
      const month = 30 * 24 * 3_600_000
      keepAwake.wish({ on: true, always: true, until: time.at() + month })
      time.tick(month - 1)
      expect(keepAwake.holding()).toBe(true)
      time.tick(1)
      expect(keepAwake.holding()).toBe(false)
    })

    it("follows a newer wish, dropping the old time's timer", () => {
      const { keepAwake, time } = counted()
      keepAwake.wish({ on: true, always: true, until: time.at() + 1000 })
      keepAwake.wish({ on: true, always: true, until: null })
      time.tick(5000)
      expect(keepAwake.holding()).toBe(true)
      keepAwake.wish(agents)
      expect(keepAwake.holding()).toBe(false)
    })
  })

  it("keeps holding past a time while an agent still works, and lets go as it rests", () => {
    const { keepAwake, time } = counted()
    keepAwake.working(true)
    keepAwake.wish({ on: true, always: true, until: time.at() + 1000 })
    time.tick(1000)
    expect(keepAwake.holding()).toBe(true)
    expect(time.pending()).toBe(0)
    keepAwake.working(false)
    expect(keepAwake.holding()).toBe(false)
  })

  it("holds a time that's already past only while an agent works", () => {
    const { keepAwake, time } = counted()
    keepAwake.wish({ on: true, always: true, until: time.at() - 1 })
    expect(keepAwake.holding()).toBe(false)
    keepAwake.working(true)
    expect(keepAwake.holding()).toBe(true)
  })

  it("never ends what agents hold at a time without always", () => {
    const { keepAwake, time } = counted()
    keepAwake.working(true)
    keepAwake.wish({ on: true, always: false, until: time.at() + 1000 })
    expect(time.pending()).toBe(0)
    time.tick(5000)
    expect(keepAwake.holding()).toBe(true)
  })

  it("ends a time that passed while the computer slept as it wakes, or within a minute", () => {
    const { keepAwake, time } = counted()
    keepAwake.wish({ on: true, always: true, until: time.at() + 3_600_000 })
    time.tick(1_800_000)
    time.sleep(8 * 3_600_000)
    expect(keepAwake.holding()).toBe(true)
    keepAwake.recheck()
    expect(keepAwake.holding()).toBe(false)

    const other = counted()
    other.keepAwake.wish({ on: true, always: true, until: other.time.at() + 3_600_000 })
    other.time.tick(1_800_000)
    other.time.sleep(8 * 3_600_000)
    other.time.tick(60_000)
    expect(other.keepAwake.holding()).toBe(false)
  })

  it("lets go as the app quits, and takes no hold after", () => {
    const { keepAwake, holds, time } = counted()
    keepAwake.wish({ on: true, always: true, until: time.at() + 1000 })
    keepAwake.working(true)
    keepAwake.end()
    keepAwake.working(true)
    expect(holds).toEqual({ taken: 1, released: 1 })
    expect(time.pending()).toBe(0)
  })
})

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

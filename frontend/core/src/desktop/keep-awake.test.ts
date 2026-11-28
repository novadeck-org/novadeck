import { context, describe, expect, it } from "../test"
import { createKeepAwake, type Clock } from "./keep-awake"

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

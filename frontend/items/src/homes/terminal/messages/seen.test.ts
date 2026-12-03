import { syncPerson } from "@novadeck/core/person"
import type { PersonPreferences } from "@novadeck/core/port"
import { createStore } from "@novadeck/core/store"
import { afterEach, beforeEach, vi } from "vitest"

import { context, describe, expect, it } from "../../../test"
import {
  adoptLegacy,
  decodeSeen,
  encodeSeen,
  followSeen,
  markSeen,
  mergeSeen,
  readSeen,
  seenAt,
  seenKey,
  seenPersonKey,
  seenSaveDelay,
  seenStorageKey,
  seenTells,
  type Seen,
} from "./seen"

const stops: (() => void)[] = []
afterEach(() => {
  stops.splice(0).forEach((stop) => stop())
  localStorage.removeItem(seenStorageKey)
})

describe("when the person last saw a conversation", () => {
  it("counts everything before the pane first ran as seen", () => {
    const seen = readSeen(1000)
    expect(seenAt(seen, seenKey("p/s/01", "t-owl"))).toBe(1000)
  })

  it("keeps the first run's time across later reads", () => {
    readSeen(1000)
    expect(readSeen(5000).since).toBe(1000)
  })

  it("moves on as the person opens it, never back", () => {
    const key = seenKey("p/s/01", "t-owl")
    const seen = markSeen(readSeen(1000), key, 3000)
    expect(seenAt(seen, key)).toBe(3000)
    expect(markSeen(seen, key, 2000)).toBe(seen)
    expect(seenAt(seen, seenKey("p/s/01", "t-fox"))).toBe(1000)
  })

  it("moves a handle's mark to the peer's id once, and forgets the handle's", () => {
    const key = seenKey("p/s/01", "id-owl")
    const legacy = seenKey("p/s/01", "owl")
    const seen = adoptLegacy({ since: 1000, at: { [legacy]: 3000 } }, [[key, legacy]])
    expect(seen.at).toEqual({ [key]: 3000 })
    expect(seenAt(seen, legacy)).toBe(1000)
    // An id that has a mark keeps it; nothing to move leaves the record as it is.
    const kept = adoptLegacy({ since: 1000, at: { [key]: 4000, [legacy]: 3000 } }, [[key, legacy]])
    expect(kept.at).toEqual({ [key]: 4000 })
    expect(adoptLegacy(kept, [[key, legacy]])).toBe(kept)
  })

  it("reads as a first run when what's stored is broken", () => {
    localStorage.setItem(seenStorageKey, "{not json")
    expect(readSeen(7000)).toEqual({ since: 7000, at: {} })
  })
})

// Times as the app has them: from 2026 on.
const t = (seconds: number): number => Date.UTC(2026, 0, 1) + seconds * 1000

// A key as the app makes them: a terminal's project, session and id, then the other terminal's.
const uuid = (n: number): string =>
  `${n.toString(16).padStart(8, "0")}-0000-4000-8000-${n.toString(16).padStart(12, "0")}`
const conversationKey = (n: number, perTerminal = 2): string =>
  seenKey(`${uuid(1)}/${uuid(2)}/${uuid(1000 + Math.floor(n / perTerminal))}`, uuid(5000 + n))

const owl = seenKey("p/s/01", "id-owl")
const fox = seenKey("p/s/01", "id-fox")

describe("what the person read, across their devices", () => {
  it("counts what either device read, each conversation as far as either, from the earlier start", () => {
    const laptop: Seen = { since: t(1), at: { [owl]: t(30), [fox]: t(20) } }
    const phone: Seen = { since: t(15), at: { [owl]: t(25), [fox]: t(40) } }
    const both = { since: t(1), at: { [owl]: t(30), [fox]: t(40) } }
    expect(mergeSeen(laptop, phone)).toEqual(both)
    expect(mergeSeen(phone, laptop)).toEqual(both)
    // Nothing new leaves the record as it is.
    const merged = mergeSeen(laptop, phone)
    expect(mergeSeen(merged, laptop)).toBe(merged)
  })

  it("passes over a start or a time no clock of the person's had", () => {
    const seen: Seen = { since: t(1), at: {} }
    expect(mergeSeen(seen, { since: 1000, at: { [owl]: Number.NaN, [fox]: 2000 } })).toBe(seen)
  })

  it("reads back the runner's copy as it was written", () => {
    const seen: Seen = {
      since: t(1),
      at: { [conversationKey(1)]: t(3), [conversationKey(2)]: t(4), [conversationKey(9)]: t(5) },
    }
    expect(decodeSeen(encodeSeen(seen))).toEqual(seen)
    // Written the same whatever order it was read in.
    const reversed = Object.fromEntries(Object.entries(seen.at).toReversed())
    expect(encodeSeen({ since: t(1), at: reversed })).toBe(encodeSeen(seen))
    expect(decodeSeen("{not json")).toBeNull()
    expect(decodeSeen('{"at":{}}')).toBeNull()
  })

  it("never lets the runner's text reach past the record", () => {
    const text = `{"since":${t(1)},"at":{"__proto__":{"polluted":${t(5)}}}}`
    expect(decodeSeen(text)!.at).toEqual({})
    const merged = mergeSeen({ since: t(1), at: {} }, { since: t(1), at: { "__proto__/x": t(5) } })
    encodeSeen(merged)
    expect(({} as Record<string, unknown>)["x"]).toBeUndefined()
  })

  it("keeps what fits on the runner, the conversations read latest, from the latest of the rest", () => {
    for (const perTerminal of [1, 2, 2000]) {
      const at = Object.fromEntries(
        Array.from({ length: 2000 }, (_, n) => [conversationKey(n, perTerminal), t(100 + n)]),
      )
      const text = encodeSeen({ since: t(1), at })
      expect(text.length).toBeLessThanOrEqual(16_384)
      const there = decodeSeen(text)!
      const count = Object.keys(there.at).length
      expect(count).toBeGreaterThan(perTerminal === 1 ? 80 : 150)
      expect(there.at[conversationKey(1999, perTerminal)]).toBe(t(2099))
      expect(there.at[conversationKey(2000 - count, perTerminal)]).toBe(t(2100 - count))
      expect(there.at[conversationKey(1999 - count, perTerminal)]).toBeUndefined()
      // What was read up to the latest left out counts as read; past it, it's news.
      expect(there.since).toBe(t(2099 - count))
    }
  })

  it("settles between devices that read different conversations, at the runner's size", () => {
    const devices: Seen[] = [0, 1, 2].map((device) => ({
      since: t(device * 10),
      at: Object.fromEntries(
        Array.from({ length: 2000 }, (_, n) => [
          conversationKey(n + device * 700, 1 + device),
          t(100 + ((n * 7919 + device * 104_729) % 5000)),
        ]),
      ),
    }))
    let runner = encodeSeen(devices[0]!)
    let sends = 0
    for (let round = 0; round < 10; round++)
      for (const [i, device] of devices.entries()) {
        const theirs = decodeSeen(runner)!
        devices[i] = mergeSeen(device, theirs)
        if (seenTells(devices[i]!, theirs)) {
          runner = encodeSeen(devices[i]!)
          sends += 1
        }
      }
    expect(sends).toBeLessThan(6)
    const last = decodeSeen(runner)!
    for (const device of devices) expect(seenTells(device, last)).toBe(false)
  })

  it("sends nothing back for what it passes over", () => {
    // A record kept before this build with a time no clock had.
    const odd = JSON.stringify({ since: t(1), at: { [owl]: 0, [fox]: t(20) } })
    const theirs = decodeSeen(odd)!
    const mine = mergeSeen({ since: t(1), at: { [fox]: t(20) } }, theirs)
    expect(seenTells(mine, theirs)).toBe(false)
  })
})

// A runner holding `values`, which records what this device sends and lets the test tell of
// another device's change.
const runner = (values: Record<string, string>) => {
  const sent: [string, string | null][] = []
  let listener: Parameters<PersonPreferences["subscribe"]>[0] | undefined
  const preferences: PersonPreferences = {
    set: (key, value) => void sent.push([key, value]),
    subscribe: (next) => {
      listener = next
      next(values, true)
      return () => (listener = undefined)
    },
  }
  stops.push(syncPerson(preferences))
  return { sent, other: (changed: Record<string, string>) => listener?.(changed, false) }
}

const following = (seen: Seen) => {
  const store = createStore(seen)
  stops.push(followSeen(store))
  return store
}

describe("following the person's reads on the runner", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  context("as this device first meets the runner", () => {
    it("gives the runner its own where the runner has none", () => {
      const store = following({ since: t(1), at: { [owl]: t(30) } })
      const { sent } = runner({})
      expect(sent).toEqual([[seenPersonKey, encodeSeen(store.getSnapshot())]])
    })

    it("takes another device's reads without losing its own, and gives the runner both", () => {
      const store = following({ since: t(15), at: { [owl]: t(30) } })
      const { sent } = runner({
        [seenPersonKey]: encodeSeen({ since: t(1), at: { [fox]: t(40) } }),
      })
      expect(store.getSnapshot()).toEqual({ since: t(1), at: { [owl]: t(30), [fox]: t(40) } })
      expect(sent).toEqual([[seenPersonKey, encodeSeen(store.getSnapshot())]])
      vi.advanceTimersByTime(seenSaveDelay)
      expect(sent).toHaveLength(1)
    })

    it("as a new device, takes what the person read elsewhere and sends nothing back", () => {
      const store = following({ since: t(90), at: {} })
      const theirs = encodeSeen({ since: t(1), at: { [fox]: t(40) } })
      const { sent } = runner({ [seenPersonKey]: theirs })
      expect(store.getSnapshot()).toEqual({ since: t(1), at: { [fox]: t(40) } })
      vi.advanceTimersByTime(seenSaveDelay)
      expect(sent).toEqual([])
    })
  })

  context("once connected", () => {
    it("sends what the person reads here a moment later, once", () => {
      const store = following({ since: t(1), at: {} })
      const { sent } = runner({ [seenPersonKey]: encodeSeen({ since: t(1), at: {} }) })
      store.update((seen) => markSeen(seen, owl, t(30)))
      store.update((seen) => markSeen(seen, fox, t(35)))
      expect(sent).toEqual([])
      vi.advanceTimersByTime(seenSaveDelay)
      expect(sent).toEqual([[seenPersonKey, encodeSeen(store.getSnapshot())]])
    })

    it("merges another device's reads as they come, sending back only what it adds", () => {
      const store = following({ since: t(1), at: { [owl]: t(30) } })
      const { sent, other } = runner({ [seenPersonKey]: encodeSeen(store.getSnapshot()) })
      // The phone read the fox's conversation, having heard of the owl's read.
      other({ [seenPersonKey]: encodeSeen({ since: t(1), at: { [owl]: t(30), [fox]: t(40) } }) })
      expect(store.getSnapshot().at).toEqual({ [owl]: t(30), [fox]: t(40) })
      vi.advanceTimersByTime(seenSaveDelay)
      expect(sent).toEqual([])
      // One that missed this device's read of the owl gets it back.
      other({ [seenPersonKey]: encodeSeen({ since: t(1), at: { [fox]: t(50) } }) })
      expect(store.getSnapshot().at).toEqual({ [owl]: t(30), [fox]: t(50) })
      expect(sent).toEqual([[seenPersonKey, encodeSeen(store.getSnapshot())]])
      vi.advanceTimersByTime(seenSaveDelay)
      expect(sent).toHaveLength(1)
    })
  })
})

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

// A key as the app makes them: a terminal's project, session and id, then the other terminal's.
const uuid = (n: number): string =>
  `${n.toString(16).padStart(8, "0")}-0000-4000-8000-${n.toString(16).padStart(12, "0")}`
const conversationKey = (n: number): string =>
  seenKey(`${uuid(1)}/${uuid(2)}/${uuid(1000 + Math.floor(n / 2))}`, uuid(5000 + n))

describe("what the person read, across their devices", () => {
  it("counts what either device opened, each conversation as the later, from the earlier start", () => {
    const owl = seenKey("p/s/01", "id-owl")
    const fox = seenKey("p/s/01", "id-fox")
    const laptop: Seen = { since: 1000, at: { [owl]: 3000, [fox]: 2000 } }
    const phone: Seen = { since: 1500, at: { [owl]: 2500, [fox]: 4000 } }
    expect(mergeSeen(laptop, phone)).toEqual({ since: 1000, at: { [owl]: 3000, [fox]: 4000 } })
    expect(mergeSeen(phone, laptop)).toEqual({ since: 1000, at: { [owl]: 3000, [fox]: 4000 } })
    // Nothing new leaves the record as it is.
    const both = mergeSeen(laptop, phone)
    expect(mergeSeen(both, laptop)).toBe(both)
  })

  it("passes over a start or a time that can't be one", () => {
    const owl = seenKey("p/s/01", "id-owl")
    const seen: Seen = { since: 1000, at: {} }
    expect(mergeSeen(seen, { since: 0, at: { [owl]: Number.NaN } })).toBe(seen)
  })

  it("reads back the runner's copy as it was written", () => {
    const seen: Seen = {
      since: 1000,
      at: { [conversationKey(1)]: 3000, [conversationKey(2)]: 4000, [conversationKey(9)]: 5000 },
    }
    expect(decodeSeen(encodeSeen(seen))).toEqual(seen)
    // Written the same whatever order it was opened in.
    expect(
      encodeSeen({ since: 1000, at: Object.fromEntries(Object.entries(seen.at).toReversed()) }),
    ).toBe(encodeSeen(seen))
    expect(decodeSeen("{not json")).toBeNull()
    expect(decodeSeen('{"at":{}}')).toBeNull()
  })

  it("keeps what fits on the runner, the conversations opened latest", () => {
    const at = Object.fromEntries(
      Array.from({ length: 2000 }, (_, n) => [conversationKey(n), 10_000 + n]),
    )
    const text = encodeSeen({ since: 1000, at })
    expect(text.length).toBeLessThanOrEqual(16_384)
    const there = decodeSeen(text)!
    const count = Object.keys(there.at).length
    expect(count).toBeGreaterThan(150)
    expect(there.at[conversationKey(1999)]).toBe(11_999)
    expect(there.at[conversationKey(2000 - count)]).toBe(12_000 - count)
    expect(there.at[conversationKey(1999 - count)]).toBeUndefined()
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

  const owl = seenKey("p/s/01", "id-owl")
  const fox = seenKey("p/s/01", "id-fox")

  context("as this device first meets the runner", () => {
    it("gives the runner its own where the runner has none", () => {
      const store = following({ since: 1000, at: { [owl]: 3000 } })
      const { sent } = runner({})
      expect(sent).toEqual([[seenPersonKey, encodeSeen(store.getSnapshot())]])
    })

    it("takes another device's reads without losing its own, and gives the runner both", () => {
      const store = following({ since: 1500, at: { [owl]: 3000 } })
      const { sent } = runner({ [seenPersonKey]: encodeSeen({ since: 1000, at: { [fox]: 4000 } }) })
      expect(store.getSnapshot()).toEqual({ since: 1000, at: { [owl]: 3000, [fox]: 4000 } })
      expect(sent).toEqual([[seenPersonKey, encodeSeen(store.getSnapshot())]])
      vi.advanceTimersByTime(seenSaveDelay)
      expect(sent).toHaveLength(1)
    })

    it("as a new device, takes what the person read elsewhere and sends nothing back", () => {
      const store = following({ since: 9000, at: {} })
      const theirs = encodeSeen({ since: 1000, at: { [fox]: 4000 } })
      const { sent } = runner({ [seenPersonKey]: theirs })
      expect(store.getSnapshot()).toEqual({ since: 1000, at: { [fox]: 4000 } })
      vi.advanceTimersByTime(seenSaveDelay)
      expect(sent).toEqual([])
    })
  })

  context("once connected", () => {
    it("sends what the person opens here a moment later, once", () => {
      const store = following({ since: 1000, at: {} })
      const { sent } = runner({ [seenPersonKey]: encodeSeen({ since: 1000, at: {} }) })
      store.update((seen) => markSeen(seen, owl, 3000))
      store.update((seen) => markSeen(seen, fox, 3500))
      expect(sent).toEqual([])
      vi.advanceTimersByTime(seenSaveDelay)
      expect(sent).toEqual([[seenPersonKey, encodeSeen(store.getSnapshot())]])
    })

    it("merges another device's reads as they come, sending back only what it adds", () => {
      const store = following({ since: 1000, at: { [owl]: 3000 } })
      const start = encodeSeen(store.getSnapshot())
      const { sent, other } = runner({ [seenPersonKey]: start })
      // The phone opened the fox's conversation, having heard of the owl's read.
      const phone = encodeSeen({ since: 1000, at: { [owl]: 3000, [fox]: 4000 } })
      other({ [seenPersonKey]: phone })
      expect(store.getSnapshot().at).toEqual({ [owl]: 3000, [fox]: 4000 })
      vi.advanceTimersByTime(seenSaveDelay)
      expect(sent).toEqual([])
      // One that missed this device's read of the owl gets it back.
      other({ [seenPersonKey]: encodeSeen({ since: 1000, at: { [fox]: 5000 } }) })
      expect(store.getSnapshot().at).toEqual({ [owl]: 3000, [fox]: 5000 })
      expect(sent).toEqual([[seenPersonKey, encodeSeen(store.getSnapshot())]])
    })
  })
})

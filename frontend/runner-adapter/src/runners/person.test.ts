import { mergePersonBy } from "@novadeck/core/person"
import type {
  PersonSettingsStamps,
  RunnerSettingsChange,
  RunnerSettingsState,
} from "@novadeck/protocol"

import type { SlicePerson } from "../backend"
import { describe, expect, it } from "../test"
import {
  decodeArrangement,
  encodeArrangement,
  personOrder,
  preferencesFanOut,
  settingsFanOut,
} from "./person"

// The person's preferences and settings across runners (architecture/multi-runner-frontend.md,
// 3: "a hybrid clock"), over runners faked as what each slice tells and takes.

// Stamps for each of the person's settings, 0 where not given.
const stamps = (given: Partial<PersonSettingsStamps>): PersonSettingsStamps => ({
  welcomed: 0,
  inboxOrder: 0,
  worktrees: 0,
  agentMode: 0,
  shippingGate: 0,
  ...given,
})

const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

type Stamp = { readonly at: number; readonly carried?: boolean }

const runner = () => {
  const listeners = new Set<
    (values: Record<string, string | null>, at: Record<string, number>) => void
  >()
  const settingsListeners = new Set<(settings: RunnerSettingsState) => void>()
  const sets: { key: string; value: string | null; stamp: Stamp }[] = []
  const settingsSets: RunnerSettingsChange[] = []
  let answer: () => Promise<unknown> = async () => {}
  const person: SlicePerson = {
    preferences: {
      watch: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      set: (key, value, stamp) => {
        sets.push({ key, value, stamp })
        return answer()
      },
    },
    settings: {
      watch: (listener) => {
        settingsListeners.add(listener)
        return () => settingsListeners.delete(listener)
      },
      set: async (change) => {
        settingsSets.push(change)
      },
    },
  }
  return {
    person,
    sets,
    settingsSets,
    tell: (values: Record<string, string | null>, at: Record<string, number> = {}) => {
      for (const listener of listeners) listener(values, at)
    },
    tellSettings: (settings: Partial<RunnerSettingsState>) => {
      for (const listener of settingsListeners) listener(settings as RunnerSettingsState)
    },
    answer: (next: () => Promise<unknown>) => {
      answer = next
    },
  }
}

const told = (fanOut: NonNullable<ReturnType<typeof preferencesFanOut>>) => {
  const heard: { values: Record<string, string | null>; first: boolean }[] = []
  fanOut.preferences.subscribe((values, first) => heard.push({ values: { ...values }, first }))
  return heard
}

describe("the person's preferences across runners", () => {
  it("follows nothing where the own runner keeps no preferences", () => {
    expect(preferencesFanOut([undefined, runner().person])).toBeUndefined()
    expect(preferencesFanOut([{}, runner().person])).toBeUndefined()
  })

  it("takes the newest copy of each key, carried to the runner that differs with its own time", () => {
    const here = runner()
    const vps = runner()
    const fanOut = preferencesFanOut([here.person, vps.person])!
    const heard = told(fanOut)
    here.tell({ appearance: '"dark"', views: '"grid"' }, { appearance: 100, views: 300 })
    // The own runner said: the app hears what it has, the other runner not heard yet.
    expect(heard).toEqual([{ values: { appearance: '"dark"', views: '"grid"' }, first: true }])
    vps.tell({ appearance: '"light"', views: '"focus"' }, { appearance: 200, views: 50 })
    // vps's appearance is newer: the app takes it, the own runner gets it carried.
    expect(heard.at(-1)).toEqual({ values: { appearance: '"light"' }, first: false })
    expect(here.sets).toEqual([
      { key: "appearance", value: '"light"', stamp: { at: 200, carried: true } },
    ])
    // The own runner's views is newer: vps gets it.
    expect(vps.sets).toEqual([{ key: "views", value: '"grid"', stamp: { at: 300, carried: true } }])
    expect(fanOut.value("appearance")).toBe('"light"')
  })

  it("settles a tie as the runners do, the later text standing, whichever runner holds it", () => {
    const here = runner()
    const vps = runner()
    const fanOut = preferencesFanOut([here.person, vps.person])!
    here.tell({ theme: "a", mode: "z" }, { theme: 0, mode: 0 })
    vps.tell({ theme: "b", mode: "y" })
    expect(fanOut.value("theme")).toBe("b")
    expect(fanOut.value("mode")).toBe("z")
    expect(here.sets).toEqual([{ key: "theme", value: "b", stamp: { at: 0, carried: true } }])
    expect(vps.sets).toEqual([{ key: "mode", value: "z", stamp: { at: 0, carried: true } }])
  })

  it("carries a value once, and again only once the runner tells it otherwise", async () => {
    const here = runner()
    const vps = runner()
    preferencesFanOut([here.person, vps.person])
    here.tell({ theme: "a" }, { theme: 5 })
    vps.tell({ theme: "b" }, { theme: 1 })
    vps.tell({ other: "x" }, { other: 1 })
    expect(vps.sets.filter((set) => set.key === "theme")).toHaveLength(1)
    // It took it, then another client changed it back, older still: carried again.
    vps.tell({ theme: "a" }, { theme: 5 })
    vps.tell({ theme: "b" }, { theme: 2 })
    await settled()
    expect(vps.sets.filter((set) => set.key === "theme")).toHaveLength(2)
  })

  it("sends the person's own change to every runner as theirs, and doesn't tell it back", () => {
    const here = runner()
    const vps = runner()
    const fanOut = preferencesFanOut([here.person, vps.person], () => 1_000)!
    const heard = told(fanOut)
    here.tell({ theme: "a" }, { theme: 5 })
    vps.tell({ theme: "a" }, { theme: 7 })
    fanOut.preferences.set("theme", "b")
    expect(here.sets).toEqual([{ key: "theme", value: "b", stamp: { at: 1_000 } }])
    expect(vps.sets).toEqual([{ key: "theme", value: "b", stamp: { at: 1_000 } }])
    // Each tells what it kept, newer than what it held: the same value, so nothing moves.
    here.tell({ theme: "b" }, { theme: 1_000 })
    vps.tell({ theme: "b" }, { theme: 1_001 })
    expect(heard).toHaveLength(1)
    expect(here.sets).toHaveLength(1)
    expect(vps.sets).toHaveLength(1)
  })

  it("lets a change made on one runner win on the other once it is back", () => {
    const here = runner()
    const vps = runner()
    const fanOut = preferencesFanOut([here.person, vps.person])!
    const heard = told(fanOut)
    here.tell({ theme: "a" }, { theme: 10 })
    vps.tell({ theme: "a" }, { theme: 10 })
    // Another device changed it on vps while this one couldn't reach it; vps comes back.
    vps.tell({ theme: "c" }, { theme: 20 })
    expect(heard.at(-1)).toEqual({ values: { theme: "c" }, first: false })
    expect(here.sets).toEqual([{ key: "theme", value: "c", stamp: { at: 20, carried: true } }])
  })

  it("sends again a change a runner couldn't take, once it tells anything", async () => {
    const here = runner()
    const vps = runner()
    const fanOut = preferencesFanOut([here.person, vps.person], () => 50)!
    here.tell({}, {})
    vps.tell({}, {})
    vps.answer(() => Promise.reject(new Error("down")))
    fanOut.preferences.set("theme", "b")
    await settled()
    vps.answer(async () => {})
    // Back, as it was before the change: the change goes again, carried as the person made it.
    vps.tell({ theme: "a" }, { theme: 10 })
    expect(vps.sets.map((set) => set.stamp)).toEqual([{ at: 50 }, { at: 50, carried: true }])
  })

  it("lets a newer change another device made on a runner stand over one it couldn't take", async () => {
    const here = runner()
    const vps = runner()
    const fanOut = preferencesFanOut([here.person, vps.person], () => 100)!
    here.tell({}, {})
    vps.tell({}, {})
    vps.answer(() => Promise.reject(new Error("down")))
    fanOut.preferences.set("theme", "dark")
    await settled()
    vps.answer(async () => {})
    // Another device set it on vps later; vps is back.
    vps.tell({ theme: "light" }, { theme: 200 })
    // What it couldn't take goes carried, which vps drops; its newer one comes here.
    expect(vps.sets.at(-1)).toEqual({
      key: "theme",
      value: "dark",
      stamp: { at: 100, carried: true },
    })
    expect(here.sets.at(-1)).toEqual({
      key: "theme",
      value: "light",
      stamp: { at: 200, carried: true },
    })
    expect(fanOut.value("theme")).toBe("light")
  })

  it("carries a forgotten key as forgotten, and never brings back one a runner never had", () => {
    const here = runner()
    const vps = runner()
    preferencesFanOut([here.person, vps.person])
    here.tell({ theme: null, gone: null }, { theme: 30, gone: 30 })
    vps.tell({ theme: "a" }, { theme: 10 })
    expect(vps.sets).toEqual([{ key: "theme", value: null, stamp: { at: 30, carried: true } }])
    expect(here.sets).toEqual([])
  })

  it("merges a key whose copies merge, and gives the result to each that differs", () => {
    mergePersonBy("test-merged", (mine, theirs) =>
      [...new Set([...mine.split(","), ...theirs.split(",")])].toSorted().join(","),
    )
    const here = runner()
    const vps = runner()
    const fanOut = preferencesFanOut([here.person, vps.person], () => 99)!
    here.tell({ "test-merged": "a,b" }, { "test-merged": 10 })
    vps.tell({ "test-merged": "b,c" }, { "test-merged": 5 })
    expect(fanOut.value("test-merged")).toBe("a,b,c")
    // As the person's own change: the runner holding the newest copy takes it too.
    expect(here.sets).toEqual([{ key: "test-merged", value: "a,b,c", stamp: { at: 99 } }])
    expect(vps.sets).toEqual([{ key: "test-merged", value: "a,b,c", stamp: { at: 99 } }])
    // Each tells what it kept: nothing more goes.
    here.tell({ "test-merged": "a,b,c" }, { "test-merged": 99 })
    vps.tell({ "test-merged": "a,b,c" }, { "test-merged": 99 })
    expect(here.sets).toHaveLength(1)
    expect(vps.sets).toHaveLength(1)
  })

  it("keeps a merged key forgotten where it was forgotten last", () => {
    const here = runner()
    const vps = runner()
    const fanOut = preferencesFanOut([here.person, vps.person])!
    here.tell({ "test-merged": null }, { "test-merged": 10 })
    vps.tell({ "test-merged": "b,c" }, { "test-merged": 5 })
    expect(fanOut.value("test-merged")).toBeNull()
    expect(vps.sets).toEqual([
      { key: "test-merged", value: null, stamp: { at: 10, carried: true } },
    ])
  })
})

describe("the person's runner settings across runners", () => {
  it("leaves the pool switch with its runner even when newer stamps and late runners disagree", () => {
    const here = runner()
    const vps = runner()
    const fanOut = settingsFanOut([here.person, vps.person])
    here.tellSettings({ fromAnywhere: true, at: stamps({ fromAnywhere: 100 }) })
    vps.tellSettings({ fromAnywhere: false, at: stamps({ fromAnywhere: 200 }) })
    const later = runner()
    fanOut.join(later.person)
    later.tellSettings({ fromAnywhere: true, at: stamps({ fromAnywhere: 300 }) })
    expect(here.settingsSets).toEqual([])
    expect(vps.settingsSets).toEqual([])
    expect(later.settingsSets).toEqual([])
    fanOut.stop()
  })
  it("carries the newest of each to the runners that differ", () => {
    const here = runner()
    const vps = runner()
    settingsFanOut([here.person, vps.person])
    here.tellSettings({
      agentMode: "herd",
      worktrees: true,
      transcripts: true,
      at: stamps({ agentMode: 10, worktrees: 40 }),
    })
    vps.tellSettings({
      agentMode: "solo",
      worktrees: false,
      transcripts: false,
      at: stamps({ agentMode: 20, worktrees: 30 }),
    })
    expect(here.settingsSets).toEqual([{ agentMode: "solo", at: 20, carried: true }])
    expect(vps.settingsSets).toEqual([{ worktrees: true, at: 40, carried: true }])
  })

  it("counts a runner's settings from before stamps as oldest, and leaves its own alone", () => {
    const here = runner()
    const old = runner()
    settingsFanOut([here.person, old.person])
    here.tellSettings({
      agentMode: "herd",
      hibernateAfterMinutes: 30,
      at: stamps({ agentMode: 1 }),
    })
    old.tellSettings({ agentMode: "solo", hibernateAfterMinutes: 5 })
    expect(old.settingsSets).toEqual([{ agentMode: "herd", at: 1, carried: true }])
    expect(here.settingsSets).toEqual([])
  })

  it("lets a runner's default, never set there, give way to a choice made anywhere", () => {
    const here = runner()
    const vps = runner()
    settingsFanOut([here.person, vps.person])
    // Chosen on this computer before stamps (0); vps is fresh, its values its defaults.
    here.tellSettings({ worktrees: false, inboxOrder: ["a@1"], at: stamps({}) })
    vps.tellSettings({ worktrees: true, inboxOrder: [], at: {} })
    expect(vps.settingsSets).toEqual([
      { inboxOrder: ["a@1"], at: 0, carried: true },
      { worktrees: false, at: 0, carried: true },
    ])
    expect(here.settingsSets).toEqual([])
  })

  it("keeps the Inbox's order whole on every runner", () => {
    const here = runner()
    const vps = runner()
    settingsFanOut([here.person, vps.person])
    here.tellSettings({ inboxOrder: ["a@1", "b@2"], at: stamps({ inboxOrder: 50 }) })
    vps.tellSettings({ inboxOrder: ["b@2"], at: stamps({ inboxOrder: 10 }) })
    expect(vps.settingsSets).toEqual([{ inboxOrder: ["a@1", "b@2"], at: 50, carried: true }])
  })
})

describe("the switcher's order across runners", () => {
  it("lists the person's order, then projects it doesn't list in the runners' order", () => {
    expect(
      personOrder(
        { order: ["web", "home"], pinned: ["web"] },
        { order: ["home", "docs", "web", "api"], pinned: [] },
      ),
    ).toEqual({ order: ["web", "home", "docs", "api"], pinned: ["web"] })
    expect(personOrder(undefined, { order: ["a"], pinned: ["a"] })).toEqual({
      order: ["a"],
      pinned: ["a"],
    })
  })

  it("keeps it as text that fits a preference, cut from the end", () => {
    const order = Array.from({ length: 2_000 }, (_, index) => crypto.randomUUID() + index)
    const text = encodeArrangement({ order, pinned: [order[0]!, order[1_999]!] })
    expect(text.length).toBeLessThanOrEqual(16_384)
    const kept = decodeArrangement(text)!
    expect(kept.order[0]).toBe(order[0])
    expect(kept.pinned).toEqual([order[0]])
    expect(decodeArrangement("not json")).toBeUndefined()
    expect(decodeArrangement(undefined)).toBeUndefined()
  })
})

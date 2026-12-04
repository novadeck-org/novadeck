import { personMerge } from "@novadeck/core/person"
import type { PersonPreferences } from "@novadeck/core/port"
import {
  maxPreferenceLength,
  personSettings,
  type PersonSetting,
  type RunnerSettingsState,
  winsTie,
} from "@novadeck/protocol"

import type { SlicePerson } from "../backend"
import type { ProjectArrangement } from "../sessions/projects-feed"

// The person's preferences and settings across several runners (architecture/
// multi-runner-frontend.md, 3: "a hybrid clock"). The person's own change goes to every runner,
// each of which keeps it as newer than what it held. Each runner tells every key with when it
// was set (`at`); the newest copy of a key wins (a tie goes to the later text, as every runner
// settles one: `winsTie`), and is carried to the runners whose copy differs, with its own `at`,
// which a runner holding a newer one drops. A key whose copies merge (`personMerge`, as what was read on any device
// counts as read) takes every copy, merged, newest `at`, and goes back to each that differs.

// A key's copy on one runner: its value, null where it was forgotten, and when it was set.
type Held = { readonly value: string | null; readonly at: number }
// A key's copy for every runner, `merged` where it is several copies merged.
type Won = Held & { readonly merged?: true }

// The newest of a key's copies; of two at one stamp, the one runners keep (`winsTie`).
const newest = (copies: readonly (Held | undefined)[]): Held | undefined => {
  let best: Held | undefined
  for (const copy of copies)
    if (
      copy &&
      (!best || copy.at > best.at || (copy.at === best.at && winsTie(copy.value, best.value)))
    )
      best = copy
  return best
}

// A key's copy for every runner: the newest, or every copy merged where the key merges.
const winner = (key: string, copies: readonly (Held | undefined)[]): Won | undefined => {
  const merge = personMerge(key)
  const best = newest(copies)
  // A key forgotten last stays forgotten.
  if (!merge || !best || best.value === null) return best
  const values = copies.flatMap((copy) => (copy && copy.value !== null ? [copy.value] : []))
  if (values.length < 2) return best
  return { value: values.reduce((mine, theirs) => merge(mine, theirs)), at: best.at, merged: true }
}

/** The person's preferences as several runners keep them, as one. */
export type PersonFanOut = {
  // The app's view, over every runner: what person.ts follows.
  readonly preferences: PersonPreferences
  // A key's value as it stands across the runners, once the own runner has said.
  readonly value: (key: string) => string | null | undefined
  // Called after values change. Returns what stops it.
  readonly onChange: (listener: () => void) => () => void
  readonly stop: () => void
}

/**
 * Follows the person's preferences on every slice that keeps them; `slices[0]` is the own
 * runner, without whose preferences there is nothing to follow (undefined).
 */
export const preferencesFanOut = (
  slices: readonly (SlicePerson | undefined)[],
  now: () => number = Date.now,
): PersonFanOut | undefined => {
  if (!slices[0]?.preferences) return undefined
  const stores = slices.map((slice) => slice?.preferences)
  // Each runner's copies, once it has said; what was sent to it to settle a difference, so it
  // goes once; the person's changes it couldn't take, carried once it tells anything.
  const held = stores.map(() => new Map<string, Held>())
  const said = stores.map(() => false)
  const carried = stores.map(() => new Map<string, Held>())
  const unsent = stores.map(() => new Map<string, Held>())
  // The copies that won, as last settled.
  let won = new Map<string, Won>()
  // What the app was told, or set itself, by key.
  const told = new Map<string, string | null>()
  const listeners = new Set<Parameters<PersonPreferences["subscribe"]>[0]>()
  const changeListeners = new Set<() => void>()
  let first = true

  // Sends a copy to one runner: carried, which it drops where it holds a newer one, or as the
  // person's own change (`own`), which it keeps as newer than what it holds.
  const send = (index: number, key: string, copy: Held, own: boolean): void => {
    const store = stores[index]
    if (!store) return
    if (!own) carried[index]!.set(key, copy)
    void store.set(key, copy.value, { at: copy.at, ...(!own && { carried: true }) }).then(
      () => {},
      () => {
        // A change of the person's goes again when it next tells anything, carried as made: a
        // newer one it took meanwhile stands. What settled a difference is worked out again.
        if (own) unsent[index]!.set(key, copy)
        else carried[index]!.delete(key)
      },
    )
  }

  const winners = (): Map<string, Held> => {
    const keys = new Set(held.flatMap((copies, index) => (said[index] ? [...copies.keys()] : [])))
    return new Map(
      [...keys].flatMap((key) => {
        const copy = winner(
          key,
          held.map((copies, index) => (said[index] ? copies.get(key) : undefined)),
        )
        return copy ? [[key, copy] as const] : []
      }),
    )
  }

  // Carries each key's winning copy to the runners whose copy differs, and tells the app of
  // what changed for it.
  const settle = (): void => {
    won = winners()
    for (const [key, copy] of won)
      for (const [index, copies] of held.entries()) {
        if (!said[index]) continue
        const mine = copies.get(key)
        if (mine?.value === copy.value || (mine === undefined && copy.value === null)) continue
        const sent = carried[index]!.get(key)
        if (sent?.value === copy.value && (copy.merged || sent.at === copy.at)) continue
        if (copy.merged) {
          // Copies merged go to each that differs as the person's own change: carried at the
          // newest copy's stamp, the runner holding that copy could keep it.
          const merged = { value: copy.value, at: now() }
          carried[index]!.set(key, merged)
          send(index, key, merged, true)
        } else send(index, key, copy, false)
      }
    if (!said[0]) return
    const changed = Object.fromEntries(
      [...won]
        .filter(([key, copy]) => (told.get(key) ?? null) !== copy.value || !told.has(key))
        .map(([key, copy]) => [key, copy.value] as const),
    )
    for (const [key, value] of Object.entries(changed)) told.set(key, value)
    if (first) {
      first = false
      for (const listener of listeners) listener(Object.fromEntries(told), true)
    } else if (Object.keys(changed).length > 0)
      for (const listener of listeners) listener(changed, false)
    if (Object.keys(changed).length > 0) for (const listener of changeListeners) listener()
  }

  const stops = stores.map((store, index) =>
    store?.watch((values, at) => {
      said[index] = true
      const copies = held[index]!
      for (const [key, value] of Object.entries(values)) {
        copies.set(key, { value, at: at[key] ?? 0 })
        const sent = carried[index]!.get(key)
        if (sent && sent.value !== value) carried[index]!.delete(key)
      }
      // The person's changes it couldn't take go again, carried as they were made.
      for (const [key, copy] of unsent[index]!) {
        unsent[index]!.delete(key)
        send(index, key, copy, false)
      }
      settle()
    }),
  )

  const set = (key: string, value: string | null): void => {
    const copy = { value, at: now() }
    told.set(key, value)
    for (const [index, store] of stores.entries()) {
      if (!store) continue
      // Shown at once; the runner tells what it kept, newer than what it held.
      held[index]!.set(key, copy)
      send(index, key, copy, true)
    }
    won = winners()
  }

  return {
    preferences: {
      set,
      subscribe: (listener) => {
        listeners.add(listener)
        if (!first) listener(Object.fromEntries(told), true)
        return () => listeners.delete(listener)
      },
    },
    value: (key) => (said[0] ? won.get(key)?.value : undefined),
    onChange: (listener) => {
      changeListeners.add(listener)
      return () => changeListeners.delete(listener)
    },
    stop: () => {
      for (const stop of stops) stop?.()
      listeners.clear()
      changeListeners.clear()
    },
  }
}

// ---- The person's runner settings ----------------------------------------------------------

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

// A setting's copy on a runner that keeps it, with when it was set: 0 from before stamps, none
// where the person never set it there (the runner's default, which any choice wins over).
const copyOf = (settings: RunnerSettingsState | undefined, key: PersonSetting) => {
  const value = settings?.[key]
  return value === undefined ? undefined : { value, at: settings?.at?.[key] }
}

/**
 * Keeps the person's runner settings (`personSettings`: agent mode, the shipping gate, agent
 * worktrees, the welcome and the Inbox's order) the same on every slice, as preferences are:
 * the newest copy of each, a tie as runners settle it, carried to those that differ. The person's
 * own changes go to every runner from the switches themselves. Returns what stops it.
 */
export const settingsFanOut = (slices: readonly (SlicePerson | undefined)[]): (() => void) => {
  const stores = slices.map((slice) => slice?.settings)
  const known: (RunnerSettingsState | undefined)[] = stores.map(() => undefined)
  const carried = stores.map(() => new Map<PersonSetting, Held>())

  const settle = (): void => {
    for (const key of personSettings) {
      const copies = known.map((settings) => copyOf(settings, key))
      let best: { value: unknown; at: number } | undefined
      for (const copy of copies) {
        const at = copy?.at
        if (
          copy &&
          at !== undefined &&
          (!best ||
            at > best.at ||
            (at === best.at && winsTie(JSON.stringify(copy.value), JSON.stringify(best.value))))
        )
          best = { value: copy.value, at }
      }
      if (!best) continue
      for (const [index, copy] of copies.entries()) {
        const store = stores[index]
        if (!store || !copy || same(copy.value, best.value)) continue
        const text = JSON.stringify(best.value)
        const sent = carried[index]!.get(key)
        if (sent?.value === text && sent.at === best.at) continue
        carried[index]!.set(key, { value: text, at: best.at })
        void store
          .set({ [key]: best.value, at: best.at, carried: true })
          .catch(() => carried[index]!.delete(key))
      }
    }
  }

  const stops = stores.map((store, index) =>
    store?.watch((settings) => {
      known[index] = settings
      settle()
    }),
  )
  return () => {
    for (const stop of stops) stop?.()
  }
}

// ---- Project order and pins ----------------------------------------------------------------

/** The preference that keeps the switcher's order and pins across runners. */
export const projectsOrderKey = "projects-order"

// The arrangement as the preference keeps it, the order cut from its end where it won't fit.
export const encodeArrangement = (arrangement: ProjectArrangement): string => {
  const pinned = arrangement.pinned
  let order = arrangement.order
  let text = JSON.stringify({ order, pinned })
  while (text.length > maxPreferenceLength && order.length > 0) {
    order = order.slice(0, Math.max(0, order.length - Math.ceil(order.length / 8)))
    text = JSON.stringify({ order, pinned: pinned.filter((id) => order.includes(id)) })
  }
  return text
}

const ids = (list: unknown): string[] =>
  Array.isArray(list) ? list.filter((id): id is string => typeof id === "string") : []

export const decodeArrangement = (
  text: string | null | undefined,
): ProjectArrangement | undefined => {
  if (!text) return undefined
  try {
    const kept = JSON.parse(text) as { order?: unknown; pinned?: unknown }
    return { order: ids(kept.order), pinned: ids(kept.pinned) }
  } catch {
    return undefined
  }
}

// The person's order over the runners' own: the listed projects as listed, then those it
// doesn't list in the runners' order.
export const personOrder = (
  kept: ProjectArrangement | undefined,
  runners: ProjectArrangement,
): ProjectArrangement => {
  if (!kept) return runners
  const listed = new Set(kept.order)
  return {
    order: [...kept.order, ...runners.order.filter((id) => !listed.has(id))],
    pinned: kept.pinned,
  }
}

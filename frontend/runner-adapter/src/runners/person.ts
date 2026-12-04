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
  // A runner that joins later, as a machine the desktop app follows once reached: once it says,
  // it takes the winning copies, and its newer ones go to the others.
  readonly join: (slice: SlicePerson | undefined) => void
  // A runner that leaves: its copies count no more.
  readonly leave: (slice: SlicePerson | undefined) => void
  readonly stop: () => void
}

// One runner's part in the fan-out: its copies, once it has said; what was sent to it to settle a
// difference, so it goes once; the person's changes it couldn't take, carried once it tells
// anything.
type PreferencesMember = {
  readonly slice: SlicePerson | undefined
  readonly store: SlicePerson["preferences"]
  readonly held: Map<string, Held>
  said: boolean
  readonly carried: Map<string, Held>
  readonly unsent: Map<string, Held>
  stop?: (() => void) | undefined
}

/**
 * Follows the person's preferences on every slice that keeps them; `slices[0]` is the own
 * runner, without whose preferences there is nothing to follow (undefined). Slices may join and
 * leave after (`join`, `leave`); the own runner stays.
 */
export const preferencesFanOut = (
  slices: readonly (SlicePerson | undefined)[],
  now: () => number = Date.now,
): PersonFanOut | undefined => {
  if (!slices[0]?.preferences) return undefined
  const members: PreferencesMember[] = []
  // The copies that won, as last settled.
  let won = new Map<string, Won>()
  // What the app was told, or set itself, by key.
  const told = new Map<string, string | null>()
  const listeners = new Set<Parameters<PersonPreferences["subscribe"]>[0]>()
  const changeListeners = new Set<() => void>()
  let first = true
  let stopped = false

  // Sends a copy to one runner: carried, which it drops where it holds a newer one, or as the
  // person's own change (`own`), which it keeps as newer than what it holds.
  const send = (member: PreferencesMember, key: string, copy: Held, own: boolean): void => {
    const { store } = member
    if (!store) return
    if (!own) member.carried.set(key, copy)
    void store.set(key, copy.value, { at: copy.at, ...(!own && { carried: true }) }).then(
      () => {},
      () => {
        // A change of the person's goes again when it next tells anything, carried as made: a
        // newer one it took meanwhile stands. What settled a difference is worked out again.
        if (own) member.unsent.set(key, copy)
        else member.carried.delete(key)
      },
    )
  }

  const winners = (): Map<string, Held> => {
    const saying = members.filter((member) => member.said)
    const keys = new Set(saying.flatMap((member) => [...member.held.keys()]))
    return new Map(
      [...keys].flatMap((key) => {
        const copy = winner(
          key,
          saying.map((member) => member.held.get(key)),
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
      for (const member of members) {
        if (!member.said) continue
        const mine = member.held.get(key)
        if (mine?.value === copy.value || (mine === undefined && copy.value === null)) continue
        const sent = member.carried.get(key)
        if (sent?.value === copy.value && (copy.merged || sent.at === copy.at)) continue
        if (copy.merged) {
          // Copies merged go to each that differs as the person's own change: carried at the
          // newest copy's stamp, the runner holding that copy could keep it.
          const merged = { value: copy.value, at: now() }
          member.carried.set(key, merged)
          send(member, key, merged, true)
        } else send(member, key, copy, false)
      }
    if (!members[0]?.said) return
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

  const join = (slice: SlicePerson | undefined): void => {
    if (stopped || members.some((member) => member.slice === slice && slice !== undefined)) return
    const member: PreferencesMember = {
      slice,
      store: slice?.preferences,
      held: new Map(),
      said: false,
      carried: new Map(),
      unsent: new Map(),
    }
    members.push(member)
    member.stop = member.store?.watch((values, at) => {
      member.said = true
      for (const [key, value] of Object.entries(values)) {
        member.held.set(key, { value, at: at[key] ?? 0 })
        const sent = member.carried.get(key)
        if (sent && sent.value !== value) member.carried.delete(key)
      }
      // The person's changes it couldn't take go again, carried as they were made.
      for (const [key, copy] of member.unsent) {
        member.unsent.delete(key)
        send(member, key, copy, false)
      }
      settle()
    })
  }

  const leave = (slice: SlicePerson | undefined): void => {
    // The own runner stays: without it there is nothing to follow.
    const index = members.findIndex((member) => member.slice === slice)
    if (slice === undefined || index < 1) return
    const [member] = members.splice(index, 1)
    member!.stop?.()
    settle()
  }

  for (const slice of slices) join(slice)

  const set = (key: string, value: string | null): void => {
    const copy = { value, at: now() }
    told.set(key, value)
    for (const member of members) {
      if (!member.store) continue
      // Shown at once; the runner tells what it kept, newer than what it held.
      member.held.set(key, copy)
      send(member, key, copy, true)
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
    value: (key) => (members[0]?.said ? won.get(key)?.value : undefined),
    onChange: (listener) => {
      changeListeners.add(listener)
      return () => changeListeners.delete(listener)
    },
    join,
    leave,
    stop: () => {
      stopped = true
      for (const member of members) member.stop?.()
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

/** The person's runner settings as several runners keep them, kept the same. */
export type SettingsFanOut = {
  // A runner that joins later: it takes the newest copies, and its newer ones go to the others.
  readonly join: (slice: SlicePerson | undefined) => void
  // A runner that leaves: its copies count no more.
  readonly leave: (slice: SlicePerson | undefined) => void
  readonly stop: () => void
}

// One runner's part: its settings as last told, and what was carried to it, so it goes once.
type SettingsMember = {
  readonly slice: SlicePerson | undefined
  readonly store: SlicePerson["settings"]
  known: RunnerSettingsState | undefined
  readonly carried: Map<PersonSetting, Held>
  stop?: (() => void) | undefined
}

/**
 * Keeps the person's runner settings (`personSettings`: agent mode, the shipping gate, agent
 * worktrees, the welcome and the Inbox's order) the same on every slice, as preferences are:
 * the newest copy of each, a tie as runners settle it, carried to those that differ. The person's
 * own changes go to every runner from the switches themselves. Slices may join and leave after.
 */
export const settingsFanOut = (slices: readonly (SlicePerson | undefined)[]): SettingsFanOut => {
  const members: SettingsMember[] = []
  let stopped = false

  const settle = (): void => {
    for (const key of personSettings) {
      const copies = members.map((member) => copyOf(member.known, key))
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
        const member = members[index]!
        const { store } = member
        if (!store || !copy || same(copy.value, best.value)) continue
        const text = JSON.stringify(best.value)
        const sent = member.carried.get(key)
        if (sent?.value === text && sent.at === best.at) continue
        member.carried.set(key, { value: text, at: best.at })
        void store
          .set({ [key]: best.value, at: best.at, carried: true })
          .catch(() => member.carried.delete(key))
      }
    }
  }

  const join = (slice: SlicePerson | undefined): void => {
    if (stopped || members.some((member) => member.slice === slice && slice !== undefined)) return
    const member: SettingsMember = {
      slice,
      store: slice?.settings,
      known: undefined,
      carried: new Map(),
    }
    members.push(member)
    member.stop = member.store?.watch((settings) => {
      member.known = settings
      settle()
    })
  }

  for (const slice of slices) join(slice)

  return {
    join,
    leave: (slice) => {
      const index = members.findIndex((member) => member.slice === slice)
      if (slice === undefined || index < 1) return
      members.splice(index, 1)[0]!.stop?.()
    },
    stop: () => {
      stopped = true
      for (const member of members) member.stop?.()
    },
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

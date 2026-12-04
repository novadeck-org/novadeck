import { mergePersonBy, registerPerson, savePerson } from "@novadeck/core/person"
import { createStore, type MutableStore } from "@novadeck/core/store"

// How far the person has read each conversation (the latest message they saw there), so an
// agent's thread can say it has news. It lives in local storage, which every window shares, and
// follows the person to their other devices through the runner (core's person.ts,
// `seenPersonKey`), merged rather than replaced: what was read on any device counts as read.
// What the pane first sees counts as read up to then (`since`): opening the app says what
// happened since, not a backlog. A conversation is named by its terminal's key and the other
// terminal's id (`seenKey`).

export const seenStorageKey = "novadeck.messages-seen"

// Past this many conversations, the ones opened longest ago are forgotten, back to `since`.
const kept = 2000

// The record's name on the runner, and how long its copy there may be: under the 16,384
// characters the runner takes for a preference (protocol's `maxPreferenceLength`).
export const seenPersonKey = "messages-seen"
const runnerLength = 16_000

// How long this device's reads gather before they go to the runner, so opening one
// conversation after another, or one taking messages while open, sends once.
export const seenSaveDelay = 2000

// Before Novadeck: a time earlier than this is a clock that was wrong, never the person's.
const earliest = Date.UTC(2025, 0, 1)

export type Seen = {
  readonly since: number
  readonly at: Readonly<Record<string, number>>
}

export const seenKey = (terminal: string, conversation: string): string =>
  `${terminal}/${conversation}`

export const readSeen = (now: number): Seen => {
  try {
    const stored = JSON.parse(localStorage.getItem(seenStorageKey) ?? "null") as {
      since?: unknown
      at?: unknown
    } | null
    if (typeof stored?.since === "number" && stored.at && typeof stored.at === "object")
      return {
        since: stored.since,
        at: Object.fromEntries(
          Object.entries(stored.at).filter(
            (entry): entry is [string, number] => typeof entry[1] === "number",
          ),
        ),
      }
  } catch {
    /* Read as a first launch. */
  }
  const first = { since: now, at: {} }
  writeSeen(first)
  return first
}

const writeSeen = (seen: Seen): void => {
  try {
    localStorage.setItem(seenStorageKey, JSON.stringify(seen))
  } catch {
    /* Remembered for this session when storage is unavailable. */
  }
}

// When the person last saw a conversation. A conversation is named by the other terminal's id;
// `legacy` is the key earlier builds kept it under, its handle, which counts until the id has
// an entry of its own.
export const seenAt = (seen: Seen, key: string, legacy?: string): number =>
  seen.at[key] ?? (legacy === undefined ? undefined : seen.at[legacy]) ?? seen.since

// Moves what earlier builds kept under a peer's handle to the peer's id, once it is known, and
// forgets the handle's key, so a terminal that later has that handle doesn't inherit it. Each
// pair is [id key, handle key]; an id key that has an entry already keeps it.
export const adoptLegacy = (seen: Seen, pairs: readonly (readonly [string, string])[]): Seen => {
  const found = pairs.filter(([key, legacy]) => key !== legacy && legacy in seen.at)
  if (found.length === 0) return seen
  const at = { ...seen.at }
  for (const [key, legacy] of found) {
    at[key] ??= at[legacy]!
    delete at[legacy]
  }
  return { since: seen.since, at }
}

// The conversations by when they were opened, the latest first, and by key where two were
// opened at once: the same order on every device, so each trims the same ones.
const latestFirst = <E extends readonly [string, number]>(entries: readonly E[]): E[] =>
  entries.toSorted((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))

const trimmed = (entries: [string, number][]): Record<string, number> =>
  Object.fromEntries(entries.length > kept ? latestFirst(entries).slice(0, kept) : entries)

// The person saw a conversation up to `at`; never back.
export const markSeen = (seen: Seen, key: string, at: number): Seen => {
  if (at <= seenAt(seen, key)) return seen
  return { since: seen.since, at: trimmed(Object.entries({ ...seen.at, [key]: at })) }
}

const sensible = (time: number): boolean => Number.isFinite(time) && time >= earliest

const own = (at: Readonly<Record<string, number>>, key: string): number | undefined =>
  Object.hasOwn(at, key) ? at[key] : undefined

// What two devices read, together: each conversation as far as either read it, from the
// earlier of their starts, so a device that came later shows what neither read as news, as the
// first does. Returns `seen` itself where `theirs` adds nothing.
export const mergeSeen = (seen: Seen, theirs: Seen): Seen => {
  const since = sensible(theirs.since) ? Math.min(seen.since, theirs.since) : seen.since
  const added = Object.entries(theirs.at).filter(
    ([key, at]) => sensible(at) && at > since && at > (own(seen.at, key) ?? since),
  )
  if (since === seen.since && added.length === 0) return seen
  return { since, at: trimmed(Object.entries({ ...seen.at, ...Object.fromEntries(added) })) }
}

// The record as the runner keeps it: `since`, and how far each conversation was read, nested
// by the parts of its key (project, session, terminal, then the conversation), which share
// much of their text: from about 90 conversations, each in a terminal of its own, to 300 in
// one. Where not all fit, the ones read latest go, and `since` moves up to the latest of the
// rest: a device that takes it reads news exactly from there, and only what nobody opened from
// before then as read. A device keeps its own others. Its text is the same for the same record
// on every device.
type Nested = { [part: string]: number | Nested }

// A part a JSON object can't hold as its own.
const unsafe = (part: string): boolean => part === "__proto__"

const nest = (since: number, entries: readonly (readonly [string, number])[]): string => {
  const at: Nested = Object.create(null) as Nested
  for (const [key, time] of entries.toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const parts = key.split("/")
    if (parts.some(unsafe)) continue
    const last = parts.pop()!
    let node: Nested | undefined = at
    for (const part of parts) {
      const next: number | Nested | undefined = node[part]
      node =
        next === undefined
          ? (node[part] = Object.create(null) as Nested)
          : typeof next === "number"
            ? undefined
            : next
      if (!node) break
    }
    // A key that is another's beginning has no place of its own; ids hold no slashes, so none is.
    if (node && node[last] === undefined) node[last] = time
  }
  return JSON.stringify({ since, at })
}

const encoded = new WeakMap<Seen, string>()

export const encodeSeen = (seen: Seen): string => {
  const known = encoded.get(seen)
  if (known !== undefined) return known
  const since = Math.max(seen.since, earliest)
  const entries = latestFirst(
    Object.entries(seen.at).filter(([, at]) => sensible(at) && at > since),
  )
  // The first `count` conversations, read latest, from the latest of the rest.
  const textOf = (count: number): string =>
    nest(
      count < entries.length ? Math.max(since, entries[count]![1]) : since,
      entries.slice(0, count),
    )
  // The most whose text fits.
  let text = textOf(0)
  for (let low = 1, high = entries.length; low <= high;) {
    const middle = Math.floor((low + high) / 2)
    const tried = textOf(middle)
    if (tried.length <= runnerLength) {
      text = tried
      low = middle + 1
    } else high = middle - 1
  }
  encoded.set(seen, text)
  return text
}

// Reads the runner's copy as tolerantly as local storage's: what can't be read is nothing.
export const decodeSeen = (text: string): Seen | null => {
  let stored: { since?: unknown; at?: unknown } | null
  try {
    stored = JSON.parse(text) as typeof stored
  } catch {
    return null
  }
  if (typeof stored?.since !== "number" || !sensible(stored.since)) return null
  const at: Record<string, number> = {}
  const walk = (node: unknown, path: string, depth: number): void => {
    if (!node || typeof node !== "object" || depth > 8) return
    for (const [part, value] of Object.entries(node)) {
      if (unsafe(part)) continue
      const key = path === "" ? part : `${path}/${part}`
      if (typeof value === "number") {
        if (sensible(value)) at[key] = value
      } else walk(value, key, depth + 1)
    }
  }
  walk(stored.at, "", 0)
  return { since: stored.since, at }
}

const told = new WeakMap<Seen, Seen>()

// Whether what this device gives the runner says anything `theirs` doesn't: a start earlier,
// or a conversation read further. Judged by what each says rather than by their text, so two
// builds that write it differently, or one that keeps what another passes over, settle.
export const seenTells = (seen: Seen, theirs: Seen): boolean => {
  let given = told.get(seen)
  if (!given) {
    given = decodeSeen(encodeSeen(seen)) ?? { since: Infinity, at: {} }
    told.set(seen, given)
  }
  if (given.since < theirs.since) return true
  return Object.entries(given.at).some(([key, at]) => at > (own(theirs.at, key) ?? theirs.since))
}

// Changes this device didn't make, taken from another device or another window: they never
// go to the runner by themselves.
let taking = 0
const quietly = (run: () => void): void => {
  taking += 1
  try {
    run()
  } finally {
    taking -= 1
  }
}

// Copies of the record kept by several runners merge, as two devices' do: what was read on any
// counts as read. A copy that can't be read gives way to the other.
mergePersonBy(seenPersonKey, (mine, theirs) => {
  const a = decodeSeen(mine)
  const b = decodeSeen(theirs)
  if (!a) return theirs
  if (!b) return mine
  return encodeSeen(mergeSeen(a, b))
})

// Follows the person's record on the runner: another device's, as it comes, merges into this
// one's, and this one's reads go there a moment after the person reads, or at once where
// merging found the runner lacking what this device has. A device the runner has none for yet
// gives it its own. Returns the stop.
export const followSeen = (store: MutableStore<Seen>): (() => void) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const save = (): void => {
    if (taking > 0) return
    clearTimeout(timer)
    timer = setTimeout(() => savePerson(seenPersonKey), seenSaveDelay)
  }
  const unregister = registerPerson({
    key: seenPersonKey,
    read: () => encodeSeen(store.getSnapshot()),
    write: (text) => {
      const theirs = text === null ? null : decodeSeen(text)
      if (!theirs) return
      quietly(() => store.update((current) => mergeSeen(current, theirs)))
      // The runner's copy lacks what this device has: it goes there, merged.
      if (seenTells(store.getSnapshot(), theirs)) savePerson(seenPersonKey)
    },
  })
  const stop = store.subscribe(save)
  return () => {
    clearTimeout(timer)
    stop()
    unregister()
  }
}

let shared: MutableStore<Seen> | null = null

// The app's one record, read once, written as it changes, read again as another window
// writes it, and followed on the runner.
export const seenStore = (): MutableStore<Seen> => {
  if (shared) return shared
  const store = createStore(readSeen(Date.now()))
  store.subscribe(() => writeSeen(store.getSnapshot()))
  followSeen(store)
  window.addEventListener("storage", (event) => {
    // The window that wrote it sends it.
    if (event.key === seenStorageKey && event.newValue !== null)
      quietly(() => store.update(() => readSeen(Date.now())))
  })
  shared = store
  return store
}

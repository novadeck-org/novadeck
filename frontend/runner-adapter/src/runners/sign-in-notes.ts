import {
  noteSource,
  ordered,
  type Inbox,
  type InboxEntry,
  type InboxState,
} from "@novadeck/core/inbox"
import type { SignedInBrowser } from "@novadeck/core/page"
import type { Store } from "@novadeck/core/store"
import type { DeviceSignIn } from "@novadeck/protocol"
import { hasCode, type Runner } from "@novadeck/runner-client"

// The Inbox's note of each browser that signed in (architecture/multi-runner-3b-ui.md, "The
// seam"): every machine followed tells its sign-ins (`devices.signIns`, live, again after each
// reconnection), and the person is told of each once: an unread one is an open Update of no
// terminal, "<name> signed in through <machine>", and reading it marks it read on its machine for
// every frontend (`devices.readSignIns`). One read here stays as history while this frontend runs;
// one read before, or elsewhere, isn't shown, so the runner's last sixteen don't crowd the agents'
// history out. A page isn't told of its own sign-in. Only while following is on (the Experimental
// `machines` switch). A note names the device as it is called now, from the browsers listed
// (read only while an unread note shows), and as it was at sign-in once it is gone. Only a
// machine's owner marks its notes read there (revision 48): this frontend where it isn't (a page,
// another machine's) keeps its reads to itself, while it runs.

type FeedRunner = Pick<Runner, "devices" | "supports">

export type SignInNotesOptions = {
  // The machines followed, by runner id, the own one first.
  readonly machines: () => readonly string[]
  // This frontend's runner on a machine, where it reaches it now.
  readonly runnerOf: (machine: string) => FeedRunner | undefined
  // The machine's word, as the note names it.
  readonly wordOf: (machine: string) => string
  // This browser's own device, where this frontend is a page: its sign-in is no news to it.
  readonly self?: () => { readonly machine: string; readonly device: string } | undefined
  // The browsers signed in through the machines followed, by the name each has now.
  readonly browsers?: Store<readonly SignedInBrowser[] | null>
  // How often it looks again for machines reached or left.
  readonly everyMs?: number
}

export type SignInNotes = {
  readonly entries: Store<readonly InboxEntry[]>
  readonly follow: (on: boolean) => void
  // Whether an Inbox entry is one of these notes.
  readonly owns: (id: string) => boolean
  readonly read: (ids: readonly string[]) => void
  readonly close: () => void
}

const prefix = "signin:"
const noteId = (machine: string, id: string): string => `${prefix}${machine}:${id}`
const partsOf = (id: string): { readonly machine: string; readonly id: string } | undefined => {
  if (!id.startsWith(prefix)) return undefined
  const rest = id.slice(prefix.length)
  const at = rest.indexOf(":")
  return at < 1 ? undefined : { machine: rest.slice(0, at), id: rest.slice(at + 1) }
}

type Feed = {
  readonly runner: FeedRunner
  readonly feed: AsyncIterableIterator<DeviceSignIn[], undefined>
  items: readonly DeviceSignIn[]
}

export const signInNote = (machine: string, word: string, item: DeviceSignIn): InboxEntry => ({
  kind: "update",
  update: {
    type: "signed-in",
    subject: `${item.device.name} signed in through ${word}`,
    body: "Not you? Sign it out in Preferences → Machines → Browsers.",
    machine,
  },
  id: noteId(machine, item.id),
  source: noteSource(word, item.device.name),
  at: item.at,
  stopped: false,
  seen: item.read,
  ...(item.read && { settled: { how: "read", at: item.at } }),
})

// The notes by the names they show, to tell whether any changed.
const namesOf = (entries: readonly InboxEntry[]): string =>
  JSON.stringify(entries.map((entry) => [entry.id, entry.source.title]))

export const signInNotes = (options: SignInNotesOptions): SignInNotes => {
  const { machines, runnerOf, wordOf, self = () => undefined, browsers, everyMs = 5000 } = options
  const feeds = new Map<string, Feed>()
  // Read here, until the machine's feed says so; and every one read here while this runs, kept as
  // history.
  const readHere = new Set<string>()
  const readSince = new Set<string>()
  const listeners = new Set<() => void>()
  let entries: readonly InboxEntry[] = []
  let on = false
  let closed = false
  let timer: ReturnType<typeof setInterval> | undefined
  // The browsers list, followed while an unread note shows: reading it asks every machine again
  // and again.
  let unnamed: (() => void) | undefined

  // The device as it is called now, else as it was when it signed in.
  const named = (machine: string, item: DeviceSignIn): DeviceSignIn => {
    const name = browsers
      ?.getSnapshot()
      ?.find((browser) => browser.through === machine && browser.id === item.device.id)?.name
    return name === undefined || name === item.device.name
      ? item
      : { ...item, device: { ...item.device, name } }
  }

  const noted = (): readonly InboxEntry[] => {
    const me = self()
    return [...feeds].flatMap(([machine, { items }]) =>
      items
        .filter((item) => !(me?.machine === machine && me.device === item.device.id))
        .filter((item) => !item.read || readSince.has(noteId(machine, item.id)))
        .map((item) =>
          signInNote(
            machine,
            wordOf(machine),
            named(machine, readHere.has(noteId(machine, item.id)) ? { ...item, read: true } : item),
          ),
        ),
    )
  }

  // The list is followed only while an unread note may need a name from it.
  const followNames = (): void => {
    if (entries.some((entry) => !entry.seen) && !closed) unnamed ??= browsers?.subscribe(renamed)
    else {
      unnamed?.()
      unnamed = undefined
    }
  }

  const publish = (): void => {
    entries = noted()
    followNames()
    for (const listener of listeners) listener()
  }

  // The list read again: told only where a note's name changed, as it is read every few seconds.
  const renamed = (): void => {
    if (namesOf(noted()) !== namesOf(entries)) publish()
  }

  const end = (machine: string): void => {
    const feed = feeds.get(machine)
    if (!feed) return
    feeds.delete(machine)
    void feed.feed.return?.().catch(() => {})
  }

  const begin = (machine: string, runner: FeedRunner): void => {
    const feed: Feed = { runner, feed: runner.devices.signIns(), items: [] }
    feeds.set(machine, feed)
    void (async () => {
      try {
        for await (const items of feed.feed) {
          if (feeds.get(machine) !== feed) return
          feed.items = items
          for (const item of items) if (item.read) readHere.delete(noteId(machine, item.id))
          publish()
        }
      } catch {
        // A feed that ends with its connection starts again with the machine's next runner.
      } finally {
        if (feeds.get(machine) === feed) {
          feeds.delete(machine)
          publish()
        }
      }
    })()
  }

  // Each machine reached has its feed, over the runner this frontend reaches it by now.
  const reconcile = (): void => {
    const wanted = on && !closed ? machines() : []
    let changed = false
    for (const machine of feeds.keys())
      if (!wanted.includes(machine) || runnerOf(machine) !== feeds.get(machine)?.runner) {
        end(machine)
        changed = true
      }
    for (const machine of wanted) {
      if (feeds.has(machine)) continue
      const runner = runnerOf(machine)
      if (runner?.supports("devices.signIns")) begin(machine, runner)
    }
    if (changed) publish()
  }

  const start = (): void => {
    reconcile()
    if (timer === undefined && on && !closed) timer = setInterval(reconcile, everyMs)
  }
  const stop = (): void => {
    clearInterval(timer)
    timer = undefined
    reconcile()
  }

  return {
    entries: {
      getSnapshot: () => entries,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
    follow: (next) => {
      if (next === on || closed) return
      on = next
      if (on) start()
      else stop()
    },
    owns: (id) => partsOf(id) !== undefined,
    read: (ids) => {
      const by = new Map<string, string[]>()
      for (const id of ids) {
        const parts = partsOf(id)
        if (!parts || readHere.has(id)) continue
        readHere.add(id)
        readSince.add(id)
        by.set(parts.machine, [...(by.get(parts.machine) ?? []), parts.id])
      }
      if (by.size === 0) return
      publish()
      // Not read there (not reached now, or it didn't take it): it shows unread again, to read
      // once more. Refused, as only the owner marks them read: read here, and unread there for
      // the owner to read.
      const unread = (machine: string, raw: readonly string[]): void => {
        for (const id of raw) {
          readHere.delete(noteId(machine, id))
          readSince.delete(noteId(machine, id))
        }
        publish()
      }
      for (const [machine, raw] of by) {
        const runner = runnerOf(machine)
        if (!runner) unread(machine, raw)
        else
          void runner.devices
            .readSignIns(raw)
            .catch((error: unknown) => hasCode(error, "FORBIDDEN") || unread(machine, raw))
      }
    },
    close: () => {
      closed = true
      stop()
      unnamed?.()
      unnamed = undefined
      listeners.clear()
    },
  }
}

// The Inbox with the sign-in notes among its entries, newest first; opening or reading one marks
// it read on its machine. Every other call goes to `inbox` as it was.
export const withSignInNotes = (inbox: Inbox, notes: SignInNotes): Inbox => {
  let last: { inner: InboxState; notes: readonly InboxEntry[]; state: InboxState } | undefined
  const snapshot = (): InboxState => {
    const inner = inbox.state.getSnapshot()
    const shown = notes.entries.getSnapshot()
    if (last?.inner !== inner || last.notes !== shown)
      last = {
        inner,
        notes: shown,
        state:
          shown.length === 0 ? inner : { ...inner, items: ordered([...inner.items, ...shown]) },
      }
    return last.state
  }
  return {
    ...inbox,
    state: {
      getSnapshot: snapshot,
      subscribe: (listener) => {
        const stops = [inbox.state.subscribe(listener), notes.entries.subscribe(listener)]
        return () => {
          for (const stop of stops) stop()
        }
      },
    },
    answer: (id, answer) => {
      if (!notes.owns(id)) return inbox.answer(id, answer)
      if (answer.kind === "update") notes.read([id])
    },
    see: (id) => {
      if (!notes.owns(id)) return inbox.see(id)
    },
    read: (ids) => {
      const mine = ids.filter(notes.owns)
      if (mine.length > 0) notes.read(mine)
      const theirs = ids.filter((id) => !notes.owns(id))
      if (theirs.length > 0) inbox.read?.(theirs)
    },
  }
}

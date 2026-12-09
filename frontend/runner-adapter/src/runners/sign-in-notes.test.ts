import type { Inbox, InboxEntry, InboxState } from "@novadeck/core/inbox"
import type { SignedInBrowser } from "@novadeck/core/page"
import { createStore, type Store } from "@novadeck/core/store"
import type { DeviceSignIn } from "@novadeck/protocol"
import { WireError } from "@novadeck/wire"
import { vi } from "vitest"

import { context, describe, expect, it } from "../test"
import { signInNotes, withSignInNotes } from "./sign-in-notes"

// The Inbox's note of each browser that signed in through a machine followed.

const own = "0b9d6c43-0000-4000-8000-000000000001"
const vps = "6f0d8a1e-0000-4000-8000-000000000002"

const signIn = (id: string, name: string, at: number, read = false): DeviceSignIn => ({
  id,
  device: { id: `device-${id}-000000000`.slice(0, 22), name },
  at,
  read,
})

// A machine's runner whose feed the test pushes, as the runner tells each change.
const feedRunner = (supported = true) => {
  const pushes: ((items: DeviceSignIn[]) => void)[] = []
  let ended = false
  const queue: DeviceSignIn[][] = []
  const waiting: ((result: IteratorResult<DeviceSignIn[], undefined>) => void)[] = []
  const feed: AsyncIterableIterator<DeviceSignIn[], undefined> = {
    [Symbol.asyncIterator]() {
      return this
    },
    next: () =>
      new Promise((resolve) => {
        const items = queue.shift()
        if (items) resolve({ value: items, done: false })
        else if (ended) resolve({ value: undefined, done: true })
        else waiting.push(resolve)
      }),
    return: async () => {
      ended = true
      for (const resolve of waiting.splice(0)) resolve({ value: undefined, done: true })
      return { value: undefined, done: true }
    },
  }
  pushes.push((items) => {
    const resolve = waiting.shift()
    if (resolve) resolve({ value: items, done: false })
    else queue.push(items)
  })
  const readSignIns = vi.fn<(ids: readonly string[]) => Promise<void>>(async () => {})
  const runner = {
    supports: () => supported,
    devices: { signIns: vi.fn<() => typeof feed>(() => feed), readSignIns },
  }
  return {
    runner: runner as never,
    signIns: runner.devices.signIns,
    readSignIns,
    push: (items: DeviceSignIn[]) => pushes[0]!(items),
    end: () => void feed.return?.(),
    ended: () => ended,
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const words: Record<string, string> = { [own]: "laptop", [vps]: "vps" }

describe("sign-in notes", () => {
  it("names each unread sign-in as an open note of no terminal, under its machine", async () => {
    const here = feedRunner()
    const notes = signInNotes({
      machines: () => [own],
      runnerOf: () => here.runner,
      wordOf: (machine) => words[machine]!,
    })
    notes.follow(true)
    here.push([signIn("a", "Firefox on Linux", 2000), signIn("b", "Safari on iPhone", 1000, true)])
    await settle()
    // One read before (here or by another frontend) isn't news, nor history to crowd out the
    // agents'.
    const [open, ...rest] = notes.entries.getSnapshot()
    expect(rest).toEqual([])
    expect(open).toMatchObject({
      kind: "update",
      update: { type: "signed-in", subject: "Firefox on Linux signed in through laptop" },
      at: 2000,
      seen: false,
      source: { terminalId: "", projectName: "laptop", title: "Firefox on Linux" },
    })
    expect(open!.settled).toBeUndefined()
    notes.close()
  })

  it("keeps one read here as history, once its machine says it is read", async () => {
    const here = feedRunner()
    const notes = signInNotes({
      machines: () => [own],
      runnerOf: () => here.runner,
      wordOf: (machine) => words[machine]!,
    })
    notes.follow(true)
    here.push([signIn("a", "Firefox on Linux", 2000)])
    await settle()
    notes.read([notes.entries.getSnapshot()[0]!.id])
    here.push([signIn("a", "Firefox on Linux", 2000, true)])
    await settle()
    expect(notes.entries.getSnapshot()).toMatchObject([{ seen: true, settled: { how: "read" } }])
    notes.close()
  })

  it("names the device as it is called now, as it was once it is gone", async () => {
    const here = feedRunner()
    const listed = createStore<readonly SignedInBrowser[] | null>(null)
    let watching = 0
    const browsers: Store<readonly SignedInBrowser[] | null> = {
      getSnapshot: listed.getSnapshot,
      subscribe: (listener) => {
        watching += 1
        const stop = listed.subscribe(listener)
        return () => {
          watching -= 1
          stop()
        }
      },
    }
    const notes = signInNotes({
      machines: () => [own],
      runnerOf: () => here.runner,
      wordOf: (machine) => words[machine]!,
      browsers,
    })
    notes.follow(true)
    // Nothing to name: the list, which asks every machine, isn't read.
    here.push([])
    await settle()
    expect(watching).toBe(0)
    const item = signIn("a", "Firefox on Linux", 2000)
    here.push([item])
    await settle()
    expect(watching).toBe(1)
    const subjects = () =>
      notes.entries.getSnapshot().map((each) => (each.kind === "update" ? each.update.subject : ""))
    expect(subjects()).toEqual(["Firefox on Linux signed in through laptop"])
    const browser = (id: string, through: string, name: string) =>
      ({ id, name, through, thisOne: false }) as SignedInBrowser
    listed.update(() => [
      browser(item.device.id, vps, "Elsewhere"),
      browser(item.device.id, own, "Work laptop"),
    ])
    expect(subjects()).toEqual(["Work laptop signed in through laptop"])
    expect(notes.entries.getSnapshot()[0]!.source.title).toBe("Work laptop")
    // Read again every few seconds, the same names tell no one.
    let told = 0
    const stop = notes.entries.subscribe(() => (told += 1))
    listed.update((each) => [...each!])
    expect(told).toBe(0)
    stop()
    // Signed out, it is no longer listed.
    listed.update(() => [])
    expect(subjects()).toEqual(["Firefox on Linux signed in through laptop"])
    // Read here, it stays as history, and the list is left alone.
    notes.read([notes.entries.getSnapshot()[0]!.id])
    expect(notes.entries.getSnapshot()).toHaveLength(1)
    expect(watching).toBe(0)
    notes.close()
  })

  it("tells a page nothing of its own sign-in", async () => {
    const here = feedRunner()
    const mine = signIn("a", "Firefox on Linux", 2000)
    const notes = signInNotes({
      machines: () => [own],
      runnerOf: () => here.runner,
      wordOf: (machine) => words[machine]!,
      self: () => ({ machine: own, device: mine.device.id }),
    })
    notes.follow(true)
    here.push([mine, signIn("b", "Safari on iPhone", 3000)])
    await settle()
    expect(notes.entries.getSnapshot().map((each) => each.source.title)).toEqual([
      "Safari on iPhone",
    ])
    notes.close()
  })

  it("leaves one unread where its machine can't be reached to read it", async () => {
    const there = feedRunner()
    let reached: unknown = there.runner
    const notes = signInNotes({
      machines: () => [vps],
      runnerOf: () => reached as never,
      wordOf: (machine) => words[machine]!,
    })
    notes.follow(true)
    there.push([signIn("x", "Chrome on Windows", 3000)])
    await settle()
    const [note] = notes.entries.getSnapshot()
    reached = undefined
    notes.read([note!.id])
    expect(there.readSignIns).not.toHaveBeenCalled()
    expect(notes.entries.getSnapshot()[0]!.settled).toBeUndefined()
    notes.close()
  })

  it("marks one read on the machine it came through, and shows it read at once", async () => {
    const here = feedRunner()
    const there = feedRunner()
    const notes = signInNotes({
      machines: () => [own, vps],
      runnerOf: (machine) => (machine === own ? here.runner : there.runner),
      wordOf: (machine) => words[machine]!,
    })
    notes.follow(true)
    there.push([signIn("x", "Chrome on Windows", 3000)])
    await settle()
    const [note] = notes.entries.getSnapshot()
    expect(note).toMatchObject({ update: { subject: "Chrome on Windows signed in through vps" } })
    notes.read([note!.id])
    expect(here.readSignIns).not.toHaveBeenCalled()
    expect(there.readSignIns).toHaveBeenCalledWith(["x"])
    expect(notes.entries.getSnapshot()[0]!.settled?.how).toBe("read")
    notes.close()
  })

  it("shows one unread again where its machine didn't take the read", async () => {
    const here = feedRunner()
    here.readSignIns.mockRejectedValueOnce(new Error("Not connected."))
    const notes = signInNotes({
      machines: () => [own],
      runnerOf: () => here.runner,
      wordOf: (machine) => words[machine]!,
    })
    notes.follow(true)
    here.push([signIn("a", "Firefox on Linux", 2000)])
    await settle()
    notes.read([notes.entries.getSnapshot()[0]!.id])
    await settle()
    expect(notes.entries.getSnapshot()[0]!.settled).toBeUndefined()
    notes.close()
  })

  it("keeps one read here where only its machine's owner may mark it read", async () => {
    const here = feedRunner()
    here.readSignIns.mockRejectedValueOnce(new WireError("FORBIDDEN", "Only the owner."))
    const notes = signInNotes({
      machines: () => [own],
      runnerOf: () => here.runner,
      wordOf: (machine) => words[machine]!,
    })
    notes.follow(true)
    here.push([signIn("a", "Firefox on Linux", 2000)])
    await settle()
    notes.read([notes.entries.getSnapshot()[0]!.id])
    await settle()
    expect(notes.entries.getSnapshot()[0]!.settled?.how).toBe("read")
    // Its machine tells it unread still, for the owner: read here all the same.
    here.push([signIn("a", "Firefox on Linux", 2000)])
    await settle()
    expect(notes.entries.getSnapshot()[0]!.settled?.how).toBe("read")
    notes.close()
  })

  context("while following is off", () => {
    it("tells none, and ends the feeds it had", async () => {
      const here = feedRunner()
      const notes = signInNotes({
        machines: () => [own],
        runnerOf: () => here.runner,
        wordOf: (machine) => words[machine]!,
      })
      expect(here.signIns).not.toHaveBeenCalled()
      notes.follow(true)
      here.push([signIn("a", "Firefox on Linux", 2000)])
      await settle()
      expect(notes.entries.getSnapshot()).toHaveLength(1)
      notes.follow(false)
      expect(here.ended()).toBe(true)
      expect(notes.entries.getSnapshot()).toEqual([])
      notes.close()
    })
  })

  it("asks no feed of a runner too old to tell sign-ins", () => {
    const old = feedRunner(false)
    const notes = signInNotes({
      machines: () => [own],
      runnerOf: () => old.runner,
      wordOf: (machine) => words[machine]!,
    })
    notes.follow(true)
    expect(old.signIns).not.toHaveBeenCalled()
    notes.close()
  })

  it("opens a machine's feed again over the runner it is reached by next", async () => {
    vi.useFakeTimers()
    try {
      const first = feedRunner()
      const second = feedRunner()
      let reached = first.runner
      const notes = signInNotes({
        machines: () => [own, vps],
        runnerOf: (machine) => (machine === vps ? reached : undefined),
        wordOf: (machine) => words[machine]!,
        everyMs: 1000,
      })
      notes.follow(true)
      expect(first.signIns).toHaveBeenCalledTimes(1)
      reached = second.runner
      await vi.advanceTimersByTimeAsync(1000)
      expect(first.ended()).toBe(true)
      expect(second.signIns).toHaveBeenCalledTimes(1)
      notes.close()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("the Inbox with sign-in notes", () => {
  const entry = (id: string, at: number): InboxEntry => ({
    kind: "update",
    update: { type: "told", subject: id, body: "" },
    id,
    source: {
      projectId: "p",
      workspaceSessionId: "s",
      terminalId: "t",
      handle: "moth",
      agent: "claude",
      title: "Work",
      projectName: "novadeck",
    },
    at,
    stopped: false,
    seen: false,
  })
  const inboxOf = (items: InboxEntry[]) => {
    const state = createStore<InboxState>({ items, answering: {}, failed: {} })
    return {
      state,
      inbox: {
        state,
        answer: vi.fn<Inbox["answer"]>(),
        see: vi.fn<Inbox["see"]>(),
        read: vi.fn<NonNullable<Inbox["read"]>>(),
      } satisfies Inbox,
    }
  }

  it("lists the notes among the agents' entries, newest first, and routes their reads", async () => {
    const here = feedRunner()
    const notes = signInNotes({
      machines: () => [own],
      runnerOf: () => here.runner,
      wordOf: (machine) => words[machine]!,
    })
    notes.follow(true)
    const { inbox } = inboxOf([entry("told-1", 1000), entry("told-3", 3000)])
    const merged = withSignInNotes(inbox, notes)
    const seen: number[] = []
    merged.state.subscribe(() => seen.push(merged.state.getSnapshot().items.length))
    here.push([signIn("a", "Firefox on Linux", 2000)])
    await settle()
    const items = merged.state.getSnapshot().items
    expect(items.map((each) => each.at)).toEqual([3000, 2000, 1000])
    expect(seen.at(-1)).toBe(3)
    const note = items[1]!.id
    merged.answer(note, { kind: "update", action: "read" })
    merged.see(note)
    merged.read?.([note, "told-1"])
    expect(inbox.answer).not.toHaveBeenCalled()
    expect(inbox.see).not.toHaveBeenCalled()
    expect(inbox.read).toHaveBeenCalledWith(["told-1"])
    expect(here.readSignIns).toHaveBeenCalledWith(["a"])
    merged.answer("told-3", { kind: "update", action: "read" })
    expect(inbox.answer).toHaveBeenCalledWith("told-3", { kind: "update", action: "read" })
    notes.close()
  })
})

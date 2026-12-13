import type { LinkingResult, Machine, MachineLinking } from "@novadeck/core/machines"
import { createStore, type Store } from "@novadeck/core/store"
import { readInviteCode, type Machine as LinkedMachine } from "@novadeck/protocol"
import { hasCode, type Runner } from "@novadeck/runner-client"

import { consume } from "../streams"

// Linking the machines this frontend follows to each other (architecture/multi-runner-frontend.md,
// "Linking from the frontend"; step 3.7): one hop from here reaches every machine only while each
// two are linked directly, so a machine added here is linked to every other one followed, and a
// pair that isn't can be finished. A pair links by an invite on one runner and a join on the other:
// the one others can reach makes the invite (a desktop's runner makes none). Every call goes to a
// runner over this frontend's own connection to it, as a device of each.

// A runner this frontend reaches: the own one, or a machine followed and reached.
export type LinkingParty = {
  readonly id: string
  readonly runner: Pick<Runner, "machines">
}

export type LinkingOptions = {
  readonly own: LinkingParty
  // The machines followed and reached now, the own runner not among them.
  readonly reached: () => readonly LinkingParty[]
  // The machines followed, as the page lists them: their words, and when they change.
  readonly machines: Store<readonly Machine[]>
  // How long `add` waits for this frontend to reach the machine it added (20 s).
  readonly reachMs?: number
}

export type Linking = MachineLinking & { readonly stop: () => void }

// What a failed call tells the person: the runner's own words where it gave some.
const why = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : "Something went wrong."

// A remove of a link one runner still kept: done too where it's gone already (NOT_FOUND), as
// when the other runner, having removed it, told this one to forget it meanwhile.
const gone = (removing: Promise<unknown>): Promise<void> =>
  removing.then(
    () => {},
    (error: unknown) => {
      if (!hasCode(error, "NOT_FOUND")) throw error
    },
  )

// Links two runners: an invite on one, a join on the other. The other way round is tried where
// the first makes no invite (it has no address others reach it at) or its join fails (the other
// can't reach that address); what the join said is told before what the invite did.
const pair = async (one: LinkingParty, other: LinkingParty): Promise<void> => {
  let notInvited: unknown
  let notJoined: unknown
  for (const [inviting, joining] of [
    [one, other],
    [other, one],
  ] as const) {
    let invite: Awaited<ReturnType<Runner["machines"]["invite"]>>
    try {
      // eslint-disable-next-line no-await-in-loop -- The second asks only where the first can't.
      invite = await inviting.runner.machines.invite()
    } catch (error) {
      // The other side's refusal is the one to tell: this side's was asked first.
      notInvited = error
      continue
    }
    try {
      // eslint-disable-next-line no-await-in-loop -- As above.
      await joining.runner.machines.join(invite.url, invite.invite)
      return
    } catch (error) {
      notJoined ??= error
    }
  }
  throw notJoined ?? notInvited
}

// How long `add` waits for each runner to say what it links to before linking it to them.
const listedMs = 5_000

export const machineLinking = (options: LinkingOptions): Linking => {
  const { own, reached, machines, reachMs = 20_000 } = options
  // Each runner reached, by id: the machines it links to, as it last said; and what stops it.
  const lists = new Map<string, ReadonlySet<string>>()
  const watches = new Map<string, () => void>()
  const sources = new Map<string, LinkingParty["runner"]>()
  const waiting = new Set<() => void>()
  const unlinked = createStore<Readonly<Record<string, readonly string[]>>>({})
  // Who waits for a runner's list (`listed`).
  const heard = new Set<() => void>()
  let stopped = false

  const parties = (): readonly LinkingParty[] => [own, ...reached()]

  const wordOf = (id: string): string =>
    machines.getSnapshot().find((machine) => machine.id === id)?.word ?? "another machine"

  // Each two runners reached that both said what they link to, and one doesn't list the other.
  const settle = (): void => {
    const known = parties().filter((party) => lists.has(party.id))
    const next: Record<string, string[]> = {}
    for (const one of known)
      for (const other of known) {
        if (one.id === other.id) continue
        if (lists.get(one.id)!.has(other.id) && lists.get(other.id)!.has(one.id)) continue
        ;(next[one.id] ??= []).push(other.id)
      }
    if (JSON.stringify(next) !== JSON.stringify(unlinked.getSnapshot())) unlinked.update(() => next)
  }

  // Follows what each runner reached links to, as runners are reached and lost.
  const sync = (): void => {
    if (stopped) return
    const now = new Map(parties().map((party) => [party.id, party]))
    for (const [id, stop] of watches)
      if (!now.has(id) || sources.get(id) !== now.get(id)?.runner) {
        stop()
        watches.delete(id)
        sources.delete(id)
        lists.delete(id)
      }
    for (const [id, party] of now) {
      if (watches.has(id)) continue
      const changes = party.runner.machines.watch()
      const stop = () => void changes.return?.()?.catch(() => {})
      watches.set(id, stop)
      sources.set(id, party.runner)
      void consume(changes, (linked: readonly LinkedMachine[]) => {
        if (stopped || watches.get(id) !== stop) return
        lists.set(id, new Set(linked.map((machine) => machine.id)))
        settle()
        for (const listener of heard) listener()
      })
    }
    settle()
  }
  const unsubscribe = machines.subscribe(sync)
  sync()

  // Resolves once each of `ids` said what it links to, or after `listedMs`.
  const listed = (ids: readonly string[]): Promise<void> =>
    new Promise((resolve) => {
      const check = () => {
        if (!ids.every((id) => lists.has(id))) return
        done()
      }
      const done = () => {
        clearTimeout(timer)
        heard.delete(check)
        waiting.delete(done)
        resolve()
      }
      const timer = setTimeout(done, listedMs)
      heard.add(check)
      waiting.add(done)
      check()
    })

  // Links `party` to each runner reached it isn't linked to, as both said. A link one of them
  // still keeps, the other having forgotten it, goes first: neither links again while it stands.
  const linkAll = async (
    party: LinkingParty,
    only?: ReadonlySet<string>,
  ): Promise<LinkingResult> => {
    const linked: string[] = []
    const failed: { word: string; why: string }[] = []
    for (const other of parties()) {
      if (stopped) break
      if (other.id === party.id || (only && !only.has(other.id))) continue
      const kept = lists.get(party.id)?.has(other.id) === true
      const keptThere = lists.get(other.id)?.has(party.id) === true
      if (kept && keptThere) continue
      try {
        /* eslint-disable no-await-in-loop -- One pair at a time, as each runner joins in turn. */
        if (kept) await gone(party.runner.machines.remove(other.id))
        if (keptThere) await gone(other.runner.machines.remove(party.id))
        await pair(party, other)
        /* eslint-enable no-await-in-loop */
        linked.push(wordOf(other.id))
      } catch (error) {
        failed.push({ word: wordOf(other.id), why: why(error) })
      }
    }
    return { word: wordOf(party.id), linked, failed }
  }

  // The machine `id`, where this frontend reaches it now.
  const reachedBy = (id: string): LinkingParty | undefined =>
    reached().find((party) => party.id === id)

  // The machine `id` once this frontend reaches it, or undefined after `reachMs`.
  const reachedOne = (id: string): Promise<LinkingParty | undefined> =>
    new Promise((resolve) => {
      if (stopped) {
        resolve(undefined)
        return
      }
      const now = reachedBy(id)
      if (now) {
        resolve(now)
        return
      }
      const done = (party: LinkingParty | undefined) => {
        clearTimeout(timer)
        stop()
        waiting.delete(cancel)
        resolve(party)
      }
      const stop = machines.subscribe(() => {
        const party = reachedBy(id)
        if (party) done(party)
      })
      const cancel = () => done(undefined)
      const timer = setTimeout(cancel, reachMs)
      waiting.add(cancel)
    })

  return {
    unlinked,
    add: async (code, onLinked) => {
      const read = readInviteCode(code)
      if (read === undefined)
        throw new Error("That isn't an invite code: copy it whole from the other runner.")
      const added = await own.runner.machines.join(read.url, read.invite)
      if (stopped) return { word: added.word, linked: [], failed: [], unreached: true }
      onLinked?.(added.id)
      const party = await reachedOne(added.id)
      if (party === undefined || stopped)
        return { word: added.word, linked: [], failed: [], unreached: true }
      // Every other machine reached, the own runner linked to it already by the join; once each
      // said what it links to, as two may be linked already.
      const others = new Set(reached().map(({ id }) => id))
      others.delete(added.id)
      await listed([added.id, ...others])
      const result = await linkAll(party, others)
      return { ...result, word: added.word }
    },
    finish: async (id) => {
      const party = parties().find((each) => each.id === id)
      if (party === undefined) return { word: wordOf(id), linked: [], failed: [], unreached: true }
      return linkAll(party)
    },
    rename: async (id, word) => {
      await own.runner.machines.rename(id, word)
      // Every other runner reached that holds a word for it takes the same; one that holds none
      // (NOT_FOUND) has nothing to rename.
      const kept: string[] = []
      for (const party of reached()) {
        if (party.id === id) continue
        try {
          // eslint-disable-next-line no-await-in-loop -- One runner at a time.
          await party.runner.machines.rename(id, word)
        } catch (error) {
          if (!hasCode(error, "NOT_FOUND"))
            kept.push(`${wordOf(party.id)} kept its old word. ${why(error)}`)
        }
      }
      if (kept.length > 0) throw new Error(["Renamed here.", ...kept].join(" "))
    },
    stop: () => {
      stopped = true
      unsubscribe()
      for (const cancel of waiting) cancel()
      waiting.clear()
      heard.clear()
      for (const stop of watches.values()) stop()
      watches.clear()
      sources.clear()
    },
  }
}

// Two runners' messaging, linked by a stand-in for the links (links/messages.ts) that carries
// each post, answer and follow change as the wire would, read through the contract's schemas.
import { randomUUID } from "node:crypto"

import type { ActivityEvent } from "@novadeck/harness-core/events"
import {
  followChange,
  linkedAgent,
  linkPost,
  linkPostAnswer,
  terminalMessages,
  type AgentName,
  type LinkedAgent,
} from "@novadeck/protocol"

import type { Binding } from "../harnesses/bindings.js"
import { harnesses } from "../harnesses/registry.js"
import { followRoot, type Root } from "../harnesses/roots.js"
import { describe, expect, it } from "../test.js"
import type { Place } from "./addresses.js"
import { isHanded } from "./messages.js"
import { Messaging } from "./messaging.js"
import { memoryMessages } from "./records.js"
import type { LinkedRunner, Remotes } from "./remotes.js"
import type { SendAnswer } from "./sending.js"

type Clock = { now: number }

const binding = (agent: AgentName, sessionId: string): Binding => ({
  agent,
  sessionId,
  instance: "1",
})

const started = (bound: Binding, at: number): ActivityEvent => ({
  type: "turn-started",
  agent: bound.agent,
  sessionId: bound.sessionId,
  instance: bound.instance,
  startedAt: at,
  cause: "prompt",
})

const context = (stdout: string | null) =>
  (JSON.parse(stdout!) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput
    .additionalContext

// One runner's messaging, its projects, and its terminals with their agents bound.
const runner = (self: LinkedRunner, projects: readonly Place[], clock: Clock) => {
  const records = { ...memoryMessages(), projects: () => projects }
  const messaging = new Messaging({
    records,
    now: () => clock.now,
    sweepMs: 0,
    restoreMs: 0,
    platform: "linux",
  })
  const roots = new Map<string, Root | null>()
  const follow = (terminalId: string, bound: Binding) => {
    const { root, changes } = followRoot(roots.get(terminalId) ?? null, bound, [], {
      mode: harnesses[bound.agent].messaging.root,
      statusLine: false,
      awaited: (sessionId) => messaging.awaits(terminalId, sessionId),
    })
    roots.set(terminalId, root)
    messaging.rooted(terminalId, changes)
  }
  const terminals = new Map<string, { handle: string; bound: Binding }>()
  // A terminal of `project`, its agent bound.
  const open = (handle: string, project: Place, agent: AgentName) => {
    const id = randomUUID()
    const bound = binding(agent, `s-${handle}`)
    messaging.register(id, { projectId: project.id, sessionId: randomUUID() }, handle, null)
    follow(id, bound)
    terminals.set(handle, { handle, bound })
    return id
  }
  // The terminal's agent's next prompt: what its hook prints.
  const prompt = (terminalId: string, handle: string) => {
    const { bound } = terminals.get(handle)!
    follow(terminalId, bound)
    return messaging.ask(terminalId, {
      agent: bound.agent,
      event: "UserPromptSubmit",
      events: [started(bound, clock.now)],
      deadline: clock.now + 3_000,
      version: null,
    })
  }
  // The runner's roster of agents, as its link serves it.
  const roster = (): LinkedAgent[] =>
    messaging.remote.rostered().map(({ asleep, untrusted, ...entry }) =>
      linkedAgent.parse({
        ...entry,
        title: null,
        summary: null,
        state: entry.agent ? (asleep ? "asleep" : "idle") : null,
        ...(untrusted && { untrusted: true }),
        for: null,
        waiting: null,
        waitingFor: null,
      }),
    )
  return { self, projects, messaging, records, open, prompt, roster }
}

type Side = ReturnType<typeof runner>

// The links between two runners: each one's `Remotes`, carrying what the other is told through
// the contract's schemas, while `up`.
const link = (a: Side, b: Side) => {
  const state = { up: true }
  const waiters = new Set<() => void>()
  const remotes = (from: Side, to: Side): Remotes & { flush: () => void } => {
    const flush = () => {
      if (!state.up) return
      const { linked } = from.messaging.remote
      for (const thread of linked.pending(to.self.id))
        for (const action of thread.link!.pending) {
          to.messaging.remote.linked.passedOn(from.self.id, thread.link!.thread, action)
          linked.passed(thread.id, action)
        }
      for (const message of linked.unaccepted(to.self.id)) {
        const post = linked.postOf(message.id)
        if (!post) continue
        const answer = to.messaging.remote.linked.arrive(linkPost.parse(post), from.self)
        linked.answered(message.id, linkPostAnswer.parse(answer))
      }
      for (const waiter of waiters) waiter()
    }
    return {
      places: () => to.projects.map((place) => ({ ...place, runner: to.self })),
      agentsIn: (runnerId, projectId) =>
        runnerId === to.self.id ? to.roster().filter((agent) => agent.projectId === projectId) : [],
      runner: (runnerId) => (runnerId === to.self.id ? to.self : undefined),
      listed: (terminalId) => to.roster().some((agent) => agent.terminalId === terminalId),
      reachable: () => state.up,
      post: () => queueMicrotask(flush),
      pass: () => queueMicrotask(flush),
      resume: () => queueMicrotask(flush),
      settle: (ids, ms) =>
        new Promise<void>((resolve) => {
          const check = () => {
            const waiting = ids.some((id) => from.messaging.remote.unaccepted(id))
            if (!state.up || !waiting) done()
          }
          const timer = setTimeout(() => done(), ms)
          const done = () => {
            clearTimeout(timer)
            waiters.delete(check)
            resolve()
          }
          waiters.add(check)
          check()
        }),
      flush,
    }
  }
  const toB = remotes(a, b)
  const toA = remotes(b, a)
  a.messaging.remote.connect(toB)
  b.messaging.remote.connect(toA)
  // What each runner's follow tells the other of the posts it accepted from it.
  const follow = () => {
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const)
      for (const change of to.messaging.remote.linked.everything(from.self.id).values())
        from.messaging.remote.linked.followed(to.self.id, followChange.parse(change))
  }
  return {
    state,
    follow,
    flush: () => {
      toB.flush()
      toA.flush()
    },
  }
}

const laptop: LinkedRunner = { id: randomUUID(), name: "laptop", word: "laptop" }
const vps: LinkedRunner = { id: randomUUID(), name: "vps", word: "vps" }

const linked = () => {
  const clock = { now: 1_000_000 }
  const novadeck = { id: randomUUID(), name: "Novadeck" }
  const api = { id: randomUUID(), name: "Api" }
  const a = runner(laptop, [novadeck], clock)
  const b = runner(vps, [api], clock)
  const moth = a.open("moth", novadeck, "claude")
  const owl = b.open("owl", api, "codex")
  const links = link(a, b)
  return { clock, a, b, moth, owl, links, novadeck, api }
}

const ok = (answer: SendAnswer) => {
  if (!answer.ok) throw new Error(answer.reason)
  return answer
}

describe("messages between two linked runners", () => {
  it("reaches an agent on the other runner by handle@project, and its reply comes back", async () => {
    const { a, b, moth, owl, links } = linked()
    const sent = ok(
      (await a.messaging.remote.settled(
        a.messaging.sendAny(moth, { to: "owl@api", text: "Review a.ts" }),
      )) as SendAnswer,
    )
    expect(sent).toMatchObject({
      to: "owl@api",
      state: "queued",
      route: expect.stringContaining("on vps, another machine"),
    })
    expect(sent.id).toMatch(/^m-[a-z0-9]{24}$/)
    // The recipient's runner keeps it as an ordinary message from a remote sender.
    const kept = b.records.messages().find(({ id }) => id === sent.id)!
    expect(kept).toMatchObject({
      state: "queued",
      from: { kind: "agent", handle: "moth", project: "novadeck", runner: laptop.id },
      to: { terminalId: owl, handle: "owl", project: "api" },
    })
    // Delivered there by its own harness's hook, signed with its sender's address.
    expect(context(b.prompt(owl, "owl").stdout)).toContain(
      `<message id="${sent.id}" from="moth@novadeck" agent="Claude Code"`,
    )
    // The sender's runner follows it there.
    links.follow()
    const here = a.records.messages().find(({ id }) => id === sent.id)!
    expect(isHanded(here) && here.handed).toMatchObject({ state: "leased" })
    // The two runners know the thread by one id; each keeps its own row for it.
    const [mine] = a.records.threads()
    const [theirs] = b.records.threads()
    expect(mine!.link!.thread).toBe(theirs!.link!.thread)
    expect(mine!.link).toMatchObject({ runner: vps.id, word: "api" })
    expect(theirs!.link).toMatchObject({ runner: laptop.id, word: "novadeck" })

    // The reply goes back to the sender's address, in the same shared thread.
    const reply = ok(
      (await b.messaging.remote.settled(
        b.messaging.sendAny(owl, { to: "moth@novadeck", text: "Done." }),
      )) as SendAnswer,
    )
    expect(reply).toMatchObject({ to: "moth@novadeck", state: "queued" })
    expect(context(a.prompt(moth, "moth").stdout)).toContain(
      `<message id="${reply.id}" from="owl@api" agent="Codex"`,
    )
    expect(a.records.threads()).toHaveLength(1)
    expect(b.records.threads()).toHaveLength(1)
  })

  it("lists the other runner's projects among the others, and their agents by address", () => {
    const { a, moth } = linked()
    const listed = a.messaging.agents(moth)
    expect(listed.ok && listed.text).toContain("Other projects: api.")
    const there = a.messaging.agents(moth, undefined, { in: "api" })
    expect(there.ok && there.text).toContain("@owl@api: Codex, idle")
  })

  it("keeps what can't be posted while the link is down, and posts it in order once up", async () => {
    const { a, b, moth, links } = linked()
    links.state.up = false
    const first = ok(
      (await a.messaging.remote.settled(
        a.messaging.sendAny(moth, { to: "owl@api", text: "one" }),
      )) as SendAnswer,
    )
    const second = ok(
      (await a.messaging.remote.settled(
        a.messaging.sendAny(moth, { to: "owl@api", text: "two" }),
      )) as SendAnswer,
    )
    expect(first).toMatchObject({
      state: "queued",
      route: expect.stringContaining("once vps can be reached"),
    })
    expect(a.messaging.remote.linked.waitingFor(vps.id)).toBe(2)
    expect(b.records.messages()).toEqual([])
    links.state.up = true
    links.flush()
    expect(b.records.messages().map(({ id, text }) => [id, text])).toEqual([
      [first.id, "one"],
      [second.id, "two"],
    ])
    expect(a.messaging.remote.linked.waitingFor(vps.id)).toBe(0)
  })

  it("keeps posts in the queue, held, while the person pauses messaging", async () => {
    const { a, b, moth, links } = linked()
    a.messaging.pause(true)
    const held = ok(
      (await a.messaging.remote.settled(
        a.messaging.sendAny(moth, { to: "owl@api", text: "later" }),
      )) as SendAnswer,
    )
    expect(held).toMatchObject({ state: "held", held: "paused" })
    links.flush()
    expect(b.records.messages()).toEqual([])
    // As the runner API serves it to the UI.
    const [thread] = terminalMessages.parse(a.messaging.list(moth, "moth")).threads
    expect(thread?.messages[0]).toMatchObject({
      state: "held",
      held: "paused",
      to: { handle: "owl", runner: { id: vps.id, name: "vps" } },
      handed: { to: { id: vps.id, name: "vps" }, acceptedAt: null },
    })
    expect(thread?.shared).toMatch(/^[a-z0-9]{24}$/)
    a.messaging.pause(false)
    await Promise.resolve()
    expect(b.records.messages().map(({ text }) => text)).toEqual(["later"])
  })

  it("refuses inside the call when the other runner refuses: nothing is kept on either side", async () => {
    const { a, b, moth, owl } = linked()
    // The roster this runner holds still lists it, but the terminal there closed.
    const roster = b.roster()
    b.messaging.unregister(owl, true)
    const remotes = a.messaging.remote.remotes as { agentsIn: Remotes["agentsIn"] }
    const { agentsIn } = remotes
    remotes.agentsIn = (runnerId, projectId) =>
      runnerId === vps.id ? roster.filter((agent) => agent.projectId === projectId) : []
    try {
      expect(
        await a.messaging.remote.settled(a.messaging.sendAny(moth, { to: "owl@api", text: "hi" })),
      ).toEqual({
        ok: false,
        reason: "@owl@api is no longer open on vps. Call agents to see who is there now.",
      })
    } finally {
      remotes.agentsIn = agentsIn
    }
    expect(a.records.messages()).toEqual([])
    expect(b.records.messages()).toEqual([])
  })

  it("makes what waits for a removed link gone, and tells its sender once", async () => {
    const { a, moth, links } = linked()
    links.state.up = false
    const sent = ok(
      (await a.messaging.remote.settled(
        a.messaging.sendAny(moth, { to: "owl@api", text: "hi" }),
      )) as SendAnswer,
    )
    a.messaging.remote.linked.unlinked(vps.id)
    expect(a.messaging.remote.linked.waitingFor(vps.id)).toBe(0)
    const next = a.messaging.send(moth, { to: "owl@api", text: "again" })
    expect(next.ok && next.gone).toEqual([{ id: sent.id, to: "owl@api" }])
  })

  it("keeps a message gone once the person stopped its thread, though its post is accepted after", async () => {
    const { a, b, moth, owl, links } = linked()
    links.state.up = false
    const sent = ok(
      (await a.messaging.remote.settled(
        a.messaging.sendAny(moth, { to: "owl@api", text: "hi" }),
      )) as SendAnswer,
    )
    // Its post is in flight when the person stops the thread here.
    const post = a.messaging.remote.linked.postOf(sent.id)!
    a.messaging.stop(a.records.threads()[0]!.id)
    const answer = b.messaging.remote.linked.arrive(linkPost.parse(post), laptop)
    a.messaging.remote.linked.answered(sent.id, linkPostAnswer.parse(answer))
    const after = a.records.messages().find(({ id }) => id === sent.id)!
    expect(isHanded(after) && after.handed.state).toBe("gone")
    expect(a.messaging.remote.linked.unaccepted(vps.id)).toEqual([])
    // The stop reaches the other runner once the link is up, before its agent takes it.
    links.state.up = true
    links.flush()
    expect(b.prompt(owl, "owl").stdout ?? "").not.toContain(sent.id)
  })

  it("takes a post only from the other runner's own terminals, into threads shared with it", () => {
    const { a, moth, novadeck } = linked()
    const fox = a.open("fox", novadeck, "codex")
    ok(a.messaging.send(moth, { to: "fox", text: "local hello" }) as SendAnswer)
    const first = a.prompt(fox, "fox")
    a.messaging.acknowledge(fox, first.leaseId!)
    const [local] = a.records.threads()
    const post = (from: string, id: string) =>
      linkPost.parse({
        id,
        thread: "b".repeat(24),
        hop: 2,
        run: 0,
        quiet: false,
        from: {
          terminalId: from,
          handle: "moth",
          projectId: novadeck.id,
          project: '"/>',
          agent: "claude",
        },
        to: { terminalId: fox, handle: "fox" },
        text: "from afar",
        age: 0,
      })
    // Speaking for a terminal of this runner's: refused.
    expect(() => a.messaging.remote.linked.arrive(post(moth, `m-${"a".repeat(24)}`), vps)).toThrow(
      /this runner's own/,
    )
    // From one of its own, though with this runner's handle and project: a thread of its own.
    expect(
      a.messaging.remote.linked.arrive(post(randomUUID(), `m-${"c".repeat(24)}`), vps).ok,
    ).toBe(true)
    expect(a.records.threads().find(({ id }) => id === local!.id)?.link).toBeUndefined()
    // Its project's word can't end the attribute it is written in.
    expect(context(a.prompt(fox, "fox").stdout)).toContain('from="moth@&quot;/&gt;"')
    // Its stop stops the thread it shares, never the local one.
    a.messaging.remote.linked.passedOn(vps.id, "b".repeat(24), "stop")
    expect(a.records.threads().find(({ id }) => id === local!.id)?.stoppedAt).toBeNull()
  })

  it("settles both runners on one thread for a pair after an outage, so a stop reaches the other", async () => {
    // Which end's id is the smaller one is chance: each round draws it again.
    const round = async () => {
      const { a, b, clock, moth, owl, links } = linked()
      ok(
        (await a.messaging.remote.settled(
          a.messaging.sendAny(moth, { to: "owl@api", text: "one" }),
        )) as SendAnswer,
      )
      links.state.up = false
      // The reply waits on the other runner; the thread lapses here, and a new one begins.
      clock.now += 9 * 60_000
      await b.messaging.remote.settled(
        b.messaging.sendAny(owl, { to: "moth@novadeck", text: "reply" }),
      )
      clock.now += 3 * 60_000
      await a.messaging.remote.settled(a.messaging.sendAny(moth, { to: "owl@api", text: "two" }))
      links.state.up = true
      links.flush()
      links.flush()
      // Every thread either end goes on with goes by the one id.
      const live = (side: typeof a) =>
        side.records
          .threads()
          .filter(({ lastAt }) => clock.now - lastAt <= 10 * 60_000)
          .map((thread) => thread.link!.thread)
      expect(new Set([...live(a), ...live(b)]).size).toBe(1)
      // The person stops, here, the thread its agent's latest message went in: there too.
      const two = a.records.messages().find(({ text }) => text === "two")!
      a.messaging.stop(two.thread)
      links.flush()
      expect(b.records.threads().some(({ stoppedAt }) => stoppedAt !== null)).toBe(true)
    }
    await Promise.all(Array.from({ length: 8 }, round))
  })

  it("tells a long hold on the other runner once, though each word of it comes a little late", async () => {
    const { a, clock, moth } = linked()
    const sent = ok(
      (await a.messaging.remote.settled(
        a.messaging.sendAny(moth, { to: "owl@api", text: "hi" }),
      )) as SendAnswer,
    )
    const word = (seconds: number) =>
      a.messaging.remote.linked.followed(
        vps.id,
        followChange.parse({
          type: "message",
          id: sent.id,
          state: "queued",
          held: null,
          deliveredAgo: null,
          waits: { why: "away", for: seconds },
        }),
      )
    clock.now += 200_000
    word(199.998)
    expect(a.messaging.heldFrom(moth)).toHaveLength(1)
    // The next poll's word, 5 ms in flight: the same hold.
    clock.now += 1_000
    word(200.995)
    expect(a.messaging.heldFrom(moth)).toEqual([])
  })

  it("tells the sender once when the other runner hasn't taken its message for 3 minutes", async () => {
    const { a, clock, moth, links } = linked()
    links.state.up = false
    const sent = ok(
      (await a.messaging.remote.settled(
        a.messaging.sendAny(moth, { to: "owl@api", text: "hi" }),
      )) as SendAnswer,
    )
    clock.now += 2 * 60_000
    expect(a.messaging.heldFrom(moth)).toEqual([])
    clock.now += 60_000
    const [told] = a.messaging.heldFrom(moth)
    expect(told).toContain(sent.id)
    expect(told).toContain("not reached vps, another machine")
    clock.now += 60_000
    expect(a.messaging.heldFrom(moth)).toEqual([])
  })

  it("keeps at most 50 messages for another machine's agent while that machine can't be reached", async () => {
    const { a, clock, moth, links } = linked()
    links.state.up = false
    for (let each = 0; each < 50; each++) {
      // A minute apart, under the rates.
      clock.now += 60_000
      ok(a.messaging.sendAny(moth, { to: "owl@api", text: `n${each}` }) as SendAnswer)
    }
    clock.now += 60_000
    const refused = a.messaging.sendAny(moth, { to: "owl@api", text: "one more" }) as SendAnswer
    expect(refused.ok).toBe(false)
    expect(!refused.ok && refused.reason).toContain("already has 50 messages waiting")
  })

  it("says a message's sender on the other runner closed, once its roster no longer lists it", async () => {
    const { a, b, moth, owl } = linked()
    ok(
      (await b.messaging.remote.settled(
        b.messaging.sendAny(owl, { to: "moth@novadeck", text: "bye" }),
      )) as SendAnswer,
    )
    b.messaging.unregister(owl, true)
    const delivered = context(a.prompt(moth, "moth").stdout)
    expect(delivered).toContain(`from="owl@api"`)
    expect(delivered).toContain('closed="its terminal closed after sending this')
  })

  it("says why an agent on the other runner whose hooks aren't trusted there can't be sent to", async () => {
    const { a, b, moth, api } = linked()
    const lynx = randomUUID()
    b.messaging.register(lynx, { projectId: api.id, sessionId: randomUUID() }, "lynx", null)
    b.messaging.untrusted(lynx, "codex")
    const answer = (await a.messaging.remote.settled(
      a.messaging.sendAny(moth, { to: "lynx@api", text: "hi" }),
    )) as SendAnswer
    expect(answer.ok).toBe(false)
    expect(!answer.ok && answer.reason).toContain(
      "@lynx@api has no agent Novadeck can deliver to: Codex runs there, but Novadeck's hooks aren't trusted",
    )
  })

  it("stops a shared thread on both runners, dropping what waits unaccepted", async () => {
    const { a, b, moth, owl, links } = linked()
    ok(
      (await a.messaging.remote.settled(
        a.messaging.sendAny(moth, { to: "owl@api", text: "hi" }),
      )) as SendAnswer,
    )
    links.state.up = false
    const waiting = ok(
      (await a.messaging.remote.settled(
        a.messaging.sendAny(moth, { to: "owl@api", text: "more" }),
      )) as SendAnswer,
    )
    const [thread] = a.records.threads()
    a.messaging.stop(thread!.id)
    // What waited unaccepted goes, and the stop waits to be passed on.
    const dropped = a.records.messages().find(({ id }) => id === waiting.id)!
    expect(isHanded(dropped) && dropped.handed).toMatchObject({ state: "gone", gone: "stopped" })
    expect(a.records.threads()[0]!.link!.pending).toEqual(["stop"])
    links.state.up = true
    links.flush()
    expect(a.records.threads()[0]!.link!.pending).toEqual([])
    expect(b.records.messages().map(({ text }) => text)).toEqual(["hi"])
    // The other runner holds it stopped too: its agent's reply is refused.
    expect(b.messaging.send(owl, { to: "moth@novadeck", text: "back" })).toEqual({
      ok: false,
      reason: expect.stringContaining("The user stopped your thread with @moth@novadeck"),
    })
  })
})

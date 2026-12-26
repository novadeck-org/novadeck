import type { ActivityEvent } from "@novadeck/harness-core/events"
import type { Report } from "@novadeck/harness-core/report"
import { loadProbe } from "@novadeck/harness-core/testing/probes"
import {
  agentActivity,
  agentLimits,
  maxTurnError,
  maxTurnFilePath,
  maxTurnFiles,
  type AgentName,
} from "@novadeck/protocol"

import { describe, expect, it } from "../test.js"
import { adapterFolder } from "../testing/adapters.js"
import {
  apply,
  blocking,
  boundSince,
  escapeVerdictMs,
  ordered,
  started,
  subagentRef,
  summary,
  withLimit,
  type Activity,
} from "./activity.js"
import type { Binding } from "./bindings.js"
import { harnesses } from "./registry.js"

type Scenario = { events: { event: string; payload: Report["payload"] }[] }
const scenario = (agent: AgentName, name: string): Scenario =>
  (
    loadProbe(adapterFolder(agent), "interactive.probe.json") as {
      scenarios: { [name: string]: Scenario }
    }
  ).scenarios[name]!

/**
 * A captured scenario's activity as the runner would track it: each hook decoded in order,
 * the first session it names bound, and every later fact applied to that binding.
 */
const replay = (agent: AgentName, name: string) => {
  let binding: Binding | undefined
  let activity: Activity | undefined
  const states: ReturnType<typeof summary>[] = []
  scenario(agent, name).events.forEach(({ event, payload }, index) => {
    const report: Report = {
      terminalId: "t",
      token: "0".repeat(48),
      agent,
      event,
      seq: index,
      instance: null,
      env: { cursor: false },
      payload,
    }
    for (const fact of harnesses[agent].decode(report)) {
      if (fact.type === "session-observed") {
        if (!binding) {
          binding = { agent, sessionId: fact.sessionId, instance: null }
          activity = started(fact.startedAt, harnesses[agent].wakes)
        }
        continue
      }
      if (fact.type === "telemetry-observed") continue
      const next = binding && activity && apply(activity, binding, fact)
      if (next) states.push(summary((activity = next)))
    }
  })
  return { states, last: activity && summary(activity) }
}

// Idle once its turn ended as `lastTurn` says, whenever it ended.
const idle = (lastTurn: Omit<NonNullable<ReturnType<typeof summary>["lastTurn"]>, "at">) => ({
  state: "idle",
  attention: { pending: 0, kind: null },
  subagents: [],
  planning: false,
  background: null,
  waiting: null,
  lastTurn: { ...lastTurn, at: expect.any(Number) },
})

// What a turn running shows: no end yet.
const ongoing = { lastTurn: null }

// A completed turn, its reply as the captured hook named it.
const replied = {
  outcome: "completed",
  reply: "<text>",
  error: null,
  limit: null,
  files: [] as string[],
} as const

describe("activity from captured hooks", () => {
  it("waits on the person while Claude Code asks, and works again once allowed", () => {
    const { states, last } = replay("claude", "allow")
    expect(states).toContainEqual({
      state: "working",
      attention: { pending: 1, kind: "permission" },
      subagents: [],
      planning: false,
      background: null,
      waiting: null,
      ...ongoing,
    })
    expect(last).toEqual(idle(replied))
  })

  it("asks a question through Claude Code's AskUserQuestion, and settles on the answer", () => {
    const { states, last } = replay("claude", "question")
    expect(states).toContainEqual({
      state: "working",
      attention: { pending: 1, kind: "question" },
      subagents: [],
      planning: false,
      background: null,
      waiting: null,
      ...ongoing,
    })
    expect(last).toEqual(idle(replied))
  })

  it("keeps a denied Claude Code request waiting, as nothing reports the denial", () => {
    expect(replay("claude", "deny").last).toEqual({
      state: "working",
      attention: { pending: 1, kind: "permission" },
      subagents: [],
      planning: false,
      background: null,
      waiting: null,
      ...ongoing,
    })
  })

  it("ends a Codex turn on Interrupt, settling the request it denied", () => {
    const { states, last } = replay("codex", "deny-then-interrupt")
    expect(states).toContainEqual({
      state: "working",
      attention: { pending: 1, kind: "permission" },
      subagents: [],
      planning: false,
      background: null,
      waiting: null,
      ...ongoing,
    })
    expect(last).toEqual(
      idle({
        outcome: "interrupted",
        reply: null,
        error: null,
        limit: null,
        files: [],
      }),
    )
  })

  it("settles an approved Codex request, whose result no longer describes the call", () => {
    const { states, last } = replay("codex", "approve")
    expect(states).toContainEqual({
      state: "working",
      attention: { pending: 1, kind: "permission" },
      subagents: [],
      planning: false,
      background: null,
      waiting: null,
      ...ongoing,
    })
    expect(states).toContainEqual({
      state: "working",
      attention: { pending: 0, kind: null },
      subagents: [],
      planning: false,
      background: null,
      waiting: null,
      ...ongoing,
    })
    expect(last).toEqual(idle(replied))
  })

  it("plans in Claude Code's plan mode, and waits on the person to review the plan", () => {
    const { last } = replay("claude", "plan")
    expect(last).toMatchObject({
      planning: true,
      attention: { pending: 1, kind: "plan" },
    })
  })

  it("works through Antigravity's model calls and idles at Stop", () => {
    const { states } = replay("agy", "clear")
    expect(states[0]).toEqual({
      state: "working",
      attention: { pending: 0, kind: null },
      subagents: [],
      planning: false,
      background: null,
      waiting: null,
      ...ongoing,
    })
    // Its Stop names no reply; its transcript does, which the runner reads apart.
    expect(states).toContainEqual(
      idle({ outcome: "completed", reply: null, error: null, limit: null, files: [] }),
    )
  })
})

const fact = (fields: Partial<ActivityEvent> & Pick<ActivityEvent, "type">) =>
  ({ agent: "claude", sessionId: "s", instance: "7", startedAt: 5, ...fields }) as ActivityEvent

/** The ids of the requests waiting. */
const ids = (activity: Activity) => activity.pending.map(({ requestId }) => requestId)

describe("applying activity", () => {
  const binding: Binding = { agent: "claude", sessionId: "s", instance: "7" }

  it("ignores another session's facts, and another process's", () => {
    expect(
      apply(started(0), binding, fact({ type: "turn-started", sessionId: "t" })),
    ).toBeUndefined()
    expect(
      apply(started(0), binding, fact({ type: "turn-started", instance: "8" })),
    ).toBeUndefined()
  })

  it("takes, once bound, a hook fired with the one that bound it, however late its shell started", () => {
    // The status line that bound the session fired at 6 000 and its relay started at
    // 10 000; the PreInvocation fired with it, its relay starting at 9 000, ahead of the
    // binding's but heard after it.
    const bound = started(boundSince({ startedAt: 10_000, firedAt: 6_000 }))
    const turn = fact({ type: "turn-started", startedAt: 9_000 })
    expect(apply(bound, binding, turn)?.state).toBe("working")
    // A hook that started well before the binding fired is older than the session's facts.
    expect(apply(bound, binding, fact({ type: "turn-started", startedAt: 5_000 }))).toBeUndefined()
    // Where the binding's firing isn't told, from shortly before its relay started.
    const told = started(boundSince({ startedAt: 10_000 }))
    expect(apply(told, binding, fact({ type: "turn-started", startedAt: 9_800 }))?.state).toBe(
      "working",
    )
    expect(apply(told, binding, fact({ type: "turn-started", startedAt: 9_700 }))).toBeUndefined()
  })

  it("ignores a fact from a hook that started before the latest applied", () => {
    const working = apply(started(0), binding, fact({ type: "turn-started", startedAt: 10 }))!
    expect(
      apply(working, binding, fact({ type: "turn-ended", outcome: "completed", startedAt: 9 })),
    ).toBeUndefined()
  })

  const request = (requestId: string, actor: string | null, startedAt = 5) =>
    fact({
      type: "attention-requested",
      requestId,
      actor,
      toolName: "Bash",
      kind: "permission",
      startedAt,
    })
  // A result's hook starts after its request's, which these ask by 8.
  const result = (requestId: string, actor: string | null, toolName = "Bash", loose = false) =>
    fact({
      type: "attention-resolved",
      requestId,
      actor,
      toolName,
      loose,
      outcome: "allowed",
      startedAt: 9,
    })

  it("keeps the tool's input a request asked with, and the screen it came from", () => {
    const input = { command: "ls" }
    const asked = apply(started(0), binding, {
      ...request("a:Bash:1", null),
      input,
      screen: true,
    } as ActivityEvent)!
    expect(asked.pending[0]).toMatchObject({ input, screen: true })
    // One only the screen tells resumes no turn: an idle agent stays idle.
    expect(asked.state).toBe("idle")
    expect(apply(started(0), binding, request("a:Bash:1", null))!.state).toBe("working")
    expect(apply(asked, binding, result("a:Bash:1", null))?.pending).toEqual([])
  })

  it("keeps a request only the screen tells through the root's turns, as its screen still shows it", () => {
    // As Codex draws a spawned agent's MCP form in its root's screen while the root works on
    // (probed 2026-11-20, 0.170.0): the root's turn ends, and the next starts, under it.
    const shown = { ...request("form", null, 6), screen: true } as ActivityEvent
    const asked = apply(apply(started(0), binding, request("own", null))!, binding, shown)!
    expect(ids(asked)).toEqual(["own", "form"])
    const ended = apply(
      asked,
      binding,
      fact({ type: "turn-ended", outcome: "completed", startedAt: 10 }),
    )!
    // The root's own request, which its hooks told, is settled with its turn; not the form.
    expect(ids(ended)).toEqual(["form"])
    const next = apply(ended, binding, fact({ type: "turn-started", startedAt: 11 }))!
    expect(ids(next)).toEqual(["form"])
  })

  it("keeps one actor's request waiting while another actor's calls finish", () => {
    const waiting = apply(started(0), binding, request("a:Bash:1", "a"))!
    // Another subagent's own call of the same tool, which needed no permission.
    expect(apply(waiting, binding, result("b:Bash:2", "b"))).toBeUndefined()
    expect(apply(waiting, binding, result("a:Bash:1", "a"))?.pending).toEqual([])
  })

  it("keeps requests of one turn whatever order their hooks arrive in", () => {
    const later = apply(started(0), binding, request("b", null, 7))!
    const both = apply(later, binding, request("a", null, 6))!
    expect(summary(both).attention.pending).toBe(2)
  })

  it("drops a request from a turn already over", () => {
    const over = apply(
      started(0),
      binding,
      fact({ type: "turn-ended", outcome: "completed", startedAt: 10 }),
    )!
    expect(apply(over, binding, request("a", null, 9))).toBeUndefined()
  })

  it("settles the root's own requests when its turn ends, as a faked Stop would too", () => {
    const working = apply(started(0), binding, fact({ type: "turn-started", startedAt: 1 }))!
    const waiting = apply(working, binding, request("a", null, 5))!
    const ended = apply(
      waiting,
      binding,
      fact({ type: "turn-ended", outcome: "completed", startedAt: 10 }),
    )!
    expect(ended.pending).toEqual([])
    expect(summary(ended).attention).toEqual({ pending: 0, kind: null })
  })

  it("settles a question loosely by its actor and tool, as its answered call changed", () => {
    const asked = apply(
      started(0),
      binding,
      fact({
        type: "attention-requested",
        requestId: "q1",
        actor: null,
        toolName: "AskUserQuestion",
        kind: "question",
      }),
    )!
    expect(apply(asked, binding, result("q2", "sub", "AskUserQuestion", true))).toBeUndefined()
    expect(apply(asked, binding, result("q2", null, "AskUserQuestion", true))?.pending).toEqual([])
  })

  it("settles loosely only a request asked since the result's floor", () => {
    // As Codex's rejected script command does, whose script started at 6: the older request
    // is another call's, still pending.
    const both = apply(
      apply(started(0), binding, request("old", null, 5))!,
      binding,
      request("new", null, 7),
    )!
    const denied = { ...result("script", null, "Bash", true), since: 6 } as ActivityEvent
    expect(ids(apply(both, binding, denied)!)).toEqual(["old"])
    expect(apply(apply(started(0), binding, request("old", null, 5))!, binding, denied)).toBe(
      undefined,
    )
  })

  const subagent = (type: "subagent-started" | "subagent-stopped", actor: string, startedAt = 5) =>
    fact(
      type === "subagent-started"
        ? { type, actor, actorType: "explorer", startedAt }
        : { type, actor, startedAt },
    )

  it("tracks subagents across turns, as a background one outlives the turn that began it", () => {
    const running = apply(started(0), binding, subagent("subagent-started", "a"))!
    expect(apply(running, binding, subagent("subagent-started", "a"))).toBeUndefined()
    const next = apply(
      apply(running, binding, fact({ type: "turn-ended", outcome: "completed", startedAt: 8 }))!,
      binding,
      fact({ type: "turn-started", startedAt: 9 }),
    )!
    expect(summary(next).subagents).toEqual([{ id: subagentRef("a"), type: "explorer" }])
    // Its stop's hook started before the turn did; subagents answer to no turn.
    expect(summary(apply(next, binding, subagent("subagent-stopped", "a", 7))!).subagents).toEqual(
      [],
    )
  })

  // A background subagent from before the turn, and the root, each asking.
  const asking = () => {
    const background = apply(started(0), binding, subagent("subagent-started", "bg", 3))!
    const turn = apply(background, binding, fact({ type: "turn-started", startedAt: 4 }))!
    return apply(
      apply(turn, binding, request("bg:Bash:1", "bg", 6))!,
      binding,
      request("root:Bash:1", null, 7),
    )!
  }

  it("keeps a background subagent's request past the root's turn start, end, idle and escape", () => {
    for (const boundary of [
      fact({ type: "turn-started", startedAt: 10 }),
      fact({ type: "turn-ended", outcome: "completed", startedAt: 10 }),
      fact({ type: "turn-idle", startedAt: 10 }),
      fact({ type: "turn-escaped", startedAt: 10 }),
    ]) {
      const next = apply(asking(), binding, boundary)!
      expect(ids(next), boundary.type).toEqual(["bg:Bash:1"])
      expect(summary(next).attention, boundary.type).toEqual({
        pending: 1,
        kind: "permission",
      })
    }
  })

  // The root asking without waiting, as Codex's async question, in a turn from 4.
  const detached = () =>
    apply(apply(started(0), binding, fact({ type: "turn-started", startedAt: 4 }))!, binding, {
      ...request("q:async", null, 6),
      toolName: "request_user_input_async",
      kind: "question",
      detached: true,
    } as ActivityEvent)!

  it("keeps a detached request past the turn's end, idle, escape and the turns it doesn't start", () => {
    for (const boundary of [
      fact({ type: "turn-ended", outcome: "completed", startedAt: 10 }),
      fact({ type: "turn-ended", outcome: "interrupted", startedAt: 10 }),
      fact({ type: "turn-idle", startedAt: 10 }),
      fact({ type: "turn-escaped", startedAt: 10 }),
      // The person's prompt queued while the turn runs, and a turn Novadeck or the
      // harness starts.
      fact({ type: "turn-started", cause: "prompt", startedAt: 10 }),
      fact({ type: "turn-started", cause: "doorbell", nonce: "n", startedAt: 10 }),
    ]) {
      const next = apply(detached(), binding, boundary)!
      expect(ids(next), boundary.type).toEqual(["q:async"])
      expect(summary(next).attention, boundary.type).toEqual({
        pending: 1,
        kind: "question",
        detached: 1,
      })
    }
    const ended = apply(
      detached(),
      binding,
      fact({ type: "turn-ended", outcome: "completed", startedAt: 10 }),
    )!
    const rung = apply(
      ended,
      binding,
      fact({ type: "turn-started", cause: "doorbell", nonce: "n", startedAt: 11 }),
    )!
    expect(ids(rung)).toEqual(["q:async"])
  })

  it("settles a detached request at the person's prompt once no turn runs", () => {
    const ended = apply(
      detached(),
      binding,
      fact({ type: "turn-ended", outcome: "completed", startedAt: 10 }),
    )!
    const next = apply(
      ended,
      binding,
      fact({ type: "turn-started", cause: "prompt", startedAt: 11 }),
    )!
    expect(ids(next)).toEqual([])
  })

  it("settles the detached requests asked before the person's Enter on a prompt into the running turn", () => {
    // Asked at 6 and at 8000. Codex drops the first as they press Enter at 7000, and keeps
    // the second, though the prompt's hook comes only at 10000 (probed 2026-12-26, 0.180.0).
    const asked = apply(detached(), binding, {
      ...request("q:later", null, 8_000),
      toolName: "request_user_input_async",
      kind: "question",
      detached: true,
    } as ActivityEvent)!
    const steer = (enteredAt: number, cause: "prompt" | "harness" = "prompt") =>
      ids(
        apply(asked, binding, fact({ type: "turn-started", cause, enteredAt, startedAt: 10_000 }))!,
      )
    expect(steer(7_000)).toEqual(["q:later"])
    // Pressed as the question's hook still ran, before it showed.
    expect(steer(8_100)).toEqual(["q:later"])
    expect(steer(5)).toEqual(["q:async", "q:later"])
    expect(steer(9_500)).toEqual([])
    expect(steer(9_500, "harness")).toEqual(["q:async", "q:later"])
  })

  it("settles a detached request at its own result, from whichever turn", () => {
    const later = apply(
      apply(
        detached(),
        binding,
        fact({ type: "turn-ended", outcome: "completed", startedAt: 10 }),
      )!,
      binding,
      fact({ type: "turn-started", cause: "doorbell", nonce: "n", startedAt: 11 }),
    )!
    // Its reply's hook started before the latest turn's fence, which a root request's
    // result must not cross, but it answers to no turn.
    const settled = apply(later, binding, {
      ...result("q:async", null, "request_user_input_async"),
      startedAt: 9,
    })!
    expect(ids(settled)).toEqual([])
  })

  // The root asking two questions without waiting, each answered on its own.
  const inParts = () =>
    apply(apply(started(0), binding, fact({ type: "turn-started", startedAt: 4 }))!, binding, {
      ...request("q:parts", null, 6),
      toolName: "request_user_input_async",
      kind: "question",
      detached: true,
      parts: ["Which color?", "Which label?"],
    } as ActivityEvent)!

  it("settles a request asked in parts once each part has its answer, in any order", () => {
    const answer = (part: number) => ({
      ...result("q:parts", null, "request_user_input_async"),
      part,
    })
    const half = apply(inParts(), binding, answer(1))!
    expect(half.pending).toMatchObject([{ requestId: "q:parts", answered: [1] }])
    // The same part again changes nothing it settles.
    expect(apply(half, binding, answer(1))!.pending).toHaveLength(1)
    expect(apply(half, binding, answer(0))!.pending).toEqual([])
  })

  it("settles only the parts a prompt after the turn quotes, leaving other detached requests", () => {
    const ended = apply(
      apply(inParts(), binding, {
        ...request("q:other", null, 7),
        toolName: "request_user_input_async",
        kind: "question",
        detached: true,
        parts: ["Ship it?"],
      } as ActivityEvent)!,
      binding,
      fact({ type: "turn-ended", outcome: "completed", startedAt: 10 }),
    )!
    const quoted = apply(
      ended,
      binding,
      fact({ type: "turn-started", cause: "prompt", answers: ["Which color?"], startedAt: 11 }),
    )!
    expect(quoted.pending.map(({ requestId, answered }) => [requestId, answered])).toEqual([
      ["q:parts", [0]],
      ["q:other", undefined],
    ])
    const both = apply(
      ended,
      binding,
      fact({
        type: "turn-started",
        cause: "prompt",
        answers: ["Which color?", "Which label?"],
        startedAt: 11,
      }),
    )!
    expect(ids(both)).toEqual(["q:other"])
    // One that answers some other question leaves them all, as an answer to one does the rest.
    const other = apply(
      ended,
      binding,
      fact({ type: "turn-started", cause: "prompt", answers: ["Unrelated?"], startedAt: 11 }),
    )!
    expect(ids(other)).toEqual(["q:parts", "q:other"])
    const next = apply(
      ended,
      binding,
      fact({ type: "turn-started", cause: "prompt", startedAt: 11 }),
    )!
    expect(ids(next)).toEqual([])
  })

  it("settles the detached requests asked before the last one a prompt after the turn answers", () => {
    // Codex asked twice, the second replacing the first before an answer came, then its turn
    // ended; the person answers the second, and Codex shows neither in the turn that starts
    // (seen 2026-12-17, 0.178.0).
    const ended = apply(
      apply(inParts(), binding, {
        ...request("q:other", null, 7),
        toolName: "request_user_input_async",
        kind: "question",
        detached: true,
        parts: ["Ship it?"],
      } as ActivityEvent)!,
      binding,
      fact({ type: "turn-ended", outcome: "completed", startedAt: 10 }),
    )!
    const later = apply(
      ended,
      binding,
      fact({ type: "turn-started", cause: "prompt", answers: ["Ship it?"], startedAt: 11 }),
    )!
    expect(ids(later)).toEqual([])
    expect(summary(later).attention).toEqual({ pending: 0, kind: null })
    // A message starting a turn isn't the person's word: the questions wait on them still.
    const rung = apply(
      ended,
      binding,
      fact({ type: "turn-started", cause: "doorbell", startedAt: 11 }),
    )!
    expect(ids(rung)).toEqual(["q:parts", "q:other"])
    // Nor does the person's prompt while the turn runs, with no word of when they sent it.
    const running = apply(
      inParts(),
      binding,
      fact({ type: "turn-started", cause: "prompt", answers: ["Which color?"], startedAt: 11 }),
    )!
    expect(running.pending.map(({ requestId, answered }) => [requestId, answered])).toEqual([
      ["q:parts", undefined],
    ])
  })

  it("puts the requests that hold the agent ahead of a detached one asked before them", () => {
    const both = apply(detached(), binding, request("root:Bash:1", null, 7))!
    expect(ordered(both.pending).map(({ requestId }) => requestId)).toEqual([
      "root:Bash:1",
      "q:async",
    ])
    expect(summary(both).attention).toEqual({ pending: 2, kind: "permission", detached: 1 })
  })

  it("lets only the requests that aren't detached block the agent's prompt", () => {
    const both = apply(detached(), binding, request("root:Bash:1", null, 7))!
    expect(blocking(both.pending).map(({ requestId }) => requestId)).toEqual(["root:Bash:1"])
    expect(blocking(detached().pending)).toEqual([])
    expect(blocking(undefined)).toEqual([])
  })

  it("settles a background subagent's request at its own resolution or stop", () => {
    const ended = apply(
      asking(),
      binding,
      fact({ type: "turn-ended", outcome: "completed", startedAt: 10 }),
    )!
    expect(apply(ended, binding, result("bg:Bash:1", "bg"))?.pending).toEqual([])
    expect(apply(ended, binding, subagent("subagent-stopped", "bg", 12))?.pending).toEqual([])
  })

  it("settles the requests of the subagents an interrupted turn ended, and of none running", () => {
    const running = apply(asking(), binding, subagent("subagent-started", "fg", 5))!
    const both = apply(
      apply(running, binding, request("fg:Bash:1", "fg", 8))!,
      binding,
      // A subagent never seen starting, or already stopped: nothing else would settle it.
      request("gone:Bash:1", "gone", 8),
    )!
    const stopped = apply(
      both,
      binding,
      fact({ type: "turn-ended", outcome: "interrupted", startedAt: 10 }),
    )!
    expect(ids(stopped)).toEqual(["bg:Bash:1"])
  })

  it("ignores a stop for a subagent never seen starting, as internal agents send", () => {
    expect(
      summary(apply(started(0), binding, subagent("subagent-stopped", "x"))!).subagents,
    ).toEqual([])
  })

  it("ends the subagents an interrupted turn started, and keeps a background one", () => {
    const background = apply(started(0), binding, subagent("subagent-started", "bg", 3))!
    const turn = apply(background, binding, fact({ type: "turn-started", startedAt: 10 }))!
    const running = apply(turn, binding, subagent("subagent-started", "fg", 12))!
    const stopped = apply(
      running,
      binding,
      fact({ type: "turn-ended", outcome: "interrupted", startedAt: 20 }),
    )!
    expect(summary(stopped).subagents).toEqual([{ id: subagentRef("bg"), type: "explorer" }])
    // Its start's hook began before the interrupt, but its report came after.
    expect(apply(stopped, binding, subagent("subagent-started", "late", 15))).toBeUndefined()
    expect(apply(stopped, binding, subagent("subagent-started", "fg", 12))).toBeUndefined()
    expect(apply(stopped, binding, subagent("subagent-started", "next", 25))).toBeDefined()
  })

  it("keeps the subagents an interrupted turn started where they run on, as Codex's do", () => {
    // The person's Esc on a Codex root's turn leaves the agents it spawned running (probed
    // 2026-11-20, 0.170.0), whose end never wakes it.
    const turn = apply(
      { ...started(0), wakes: false },
      binding,
      fact({ type: "turn-started", startedAt: 10 }),
    )!
    const running = apply(turn, binding, subagent("subagent-started", "spawned", 12))!
    const stopped = apply(
      running,
      binding,
      fact({ type: "turn-ended", outcome: "interrupted", keepsSubagents: true, startedAt: 20 }),
    )!
    expect(summary(stopped)).toMatchObject({
      state: "idle",
      subagents: [{ id: subagentRef("spawned"), type: "explorer" }],
      lastTurn: { outcome: "interrupted" },
    })
  })

  it("keeps a subagent out whose stop arrived before its start", () => {
    const gone = apply(started(0), binding, subagent("subagent-stopped", "a", 12))!
    expect(summary(gone).subagents).toEqual([])
    expect(apply(gone, binding, subagent("subagent-started", "a", 11))).toBeUndefined()
  })

  it("counts a resumed subagent again, under the id it kept", () => {
    const first = apply(started(0), binding, subagent("subagent-started", "r", 11))!
    const done = apply(first, binding, subagent("subagent-stopped", "r", 20))!
    const resumed = apply(done, binding, subagent("subagent-started", "r", 31))!
    expect(summary(resumed).subagents).toEqual([{ id: subagentRef("r"), type: "explorer" }])
    expect(
      summary(apply(resumed, binding, subagent("subagent-stopped", "r", 40))!).subagents,
    ).toEqual([])
    // The first run's stop, arriving again, changes nothing.
    expect(apply(done, binding, subagent("subagent-stopped", "r", 20))).toBeUndefined()
  })

  it("keeps a late start out after a turn is interrupted twice", () => {
    const turn = apply(started(0), binding, fact({ type: "turn-started", startedAt: 10 }))!
    const once = apply(
      turn,
      binding,
      fact({ type: "turn-ended", outcome: "interrupted", startedAt: 25 }),
    )!
    const twice = apply(
      once,
      binding,
      fact({ type: "turn-ended", outcome: "interrupted", startedAt: 26 }),
    )!
    expect(apply(twice, binding, subagent("subagent-started", "late", 20))).toBeUndefined()
  })

  it("keeps one plan per actor waiting, and settles it though edited in review", () => {
    const plan = (requestId: string, startedAt: number) =>
      fact({
        type: "attention-requested",
        requestId,
        actor: null,
        toolName: "ExitPlanMode",
        kind: "plan",
        startedAt,
      })
    const revised = apply(apply(started(0), binding, plan("p1", 5))!, binding, plan("p2", 6))!
    expect(summary(revised).attention).toEqual({ pending: 1, kind: "plan" })
    const approved = apply(revised, binding, result("p3", null, "ExitPlanMode", true))!
    expect(summary(approved).attention).toEqual({ pending: 0, kind: null })
  })

  it("plans as the latest hook to name the mode said, whatever order they arrive in", () => {
    const mode = (planning: boolean, startedAt: number) =>
      fact({ type: "mode-observed", planning, startedAt })
    const planning = apply(started(0), binding, mode(true, 10))!
    expect(summary(planning).planning).toBe(true)
    expect(apply(planning, binding, mode(false, 9))).toBeUndefined()
    expect(summary(apply(planning, binding, mode(false, 11))!).planning).toBe(false)
  })

  it("carries no id or kind longer than the protocol takes", () => {
    const long = "x".repeat(agentLimits.name + 50)
    expect(apply(started(0), binding, subagent("subagent-started", long))).toBeUndefined()
    const typed = apply(
      started(0),
      binding,
      fact({ type: "subagent-started", actor: "a", actorType: long }),
    )!
    expect(summary(typed).subagents[0]?.type).toHaveLength(agentLimits.name)
    expect(agentActivity.safeParse(summary(typed)).success).toBe(true)
  })

  it("keeps a subagent's request when it asks again, as its parallel calls show dialogs together", () => {
    const ended = apply(
      asking(),
      binding,
      fact({ type: "turn-ended", outcome: "completed", startedAt: 10 }),
    )!
    // Its call's result, of a call it ran alongside, or another actor's request: none
    // tells that its dialog closed.
    expect(apply(ended, binding, { ...result("bg:Read:2", "bg"), startedAt: 12 })).toBeUndefined()
    const other = apply(ended, binding, request("fg:Bash:1", "fg", 12))!
    expect(ids(other)).toEqual(["bg:Bash:1", "fg:Bash:1"])
    // Nor does its own next request: both dialogs may show.
    const again = apply(ended, binding, request("bg:Bash:2", "bg", 12))!
    expect(ids(again)).toEqual(["bg:Bash:1", "bg:Bash:2"])
    expect(summary(again).attention).toEqual({ pending: 2, kind: "permission" })
    // An older one, arriving after the newer one, waits too.
    expect(ids(apply(again, binding, request("bg:Bash:0", "bg", 8))!)).toEqual([
      "bg:Bash:1",
      "bg:Bash:2",
      "bg:Bash:0",
    ])
  })

  it("keeps a running subagent's request asked before the root's Stop, and drops the root's", () => {
    const ended = apply(
      asking(),
      binding,
      fact({ type: "turn-ended", outcome: "completed", startedAt: 10 }),
    )!
    // Hooks that started before the Stop, reported after it.
    const late = apply(ended, binding, request("bg:Edit:1", "bg", 9))!
    expect(ids(late)).toEqual(["bg:Bash:1", "bg:Edit:1"])
    expect(late.state).toBe("idle")
    expect(apply(ended, binding, request("root:Edit:1", null, 9))).toBeUndefined()
    // One never seen starting runs from its request on; one seen stopping after it asked
    // waits on the person no longer.
    expect(ids(apply(ended, binding, request("unseen:Edit:1", "unseen", 9))!)).toEqual([
      "bg:Bash:1",
      "unseen:Edit:1",
    ])
    const gone = apply(ended, binding, subagent("subagent-stopped", "gone", 9))!
    expect(apply(gone, binding, request("gone:Edit:1", "gone", 8))).toBeUndefined()
  })

  it("leaves the root idle when a background subagent asks after its Stop", () => {
    // As Codex's spawned agent asks after the root's turn ended (probed 2026-10-03, 0.159.3),
    // whose end never wakes the root.
    const ended = apply(
      { ...asking(), wakes: false },
      binding,
      fact({ type: "turn-ended", outcome: "completed", startedAt: 10 }),
    )!
    const asked = apply(ended, binding, request("bg:Bash:2", "bg", 12))!
    expect(summary(asked)).toMatchObject({ state: "idle", attention: { pending: 2 } })
    // The root's own request still says its turn runs.
    expect(apply(started(0), binding, request("root:Bash:1", null, 12))?.state).toBe("working")
  })

  it("settles a subagent's request its rollout says it aborted, and none it asked after", () => {
    // Codex fires no hook when Esc dismisses a spawned agent's request; its own rollout's
    // `turn_aborted` ends that subagent's turn, at the abort's time, as a stop.
    const turn = apply(
      apply(asking(), binding, fact({ type: "turn-ended", outcome: "completed", startedAt: 10 }))!,
      binding,
      fact({ type: "turn-started", startedAt: 11 }),
    )!
    expect(ids(turn)).toEqual(["bg:Bash:1"])
    const abort = subagent("subagent-stopped", "bg", 12)
    const aborted = apply(turn, binding, abort)!
    expect(ids(aborted)).toEqual([])
    // Its next turn's request, asked after the abort, waits, and runs it again.
    const again = apply(aborted, binding, request("bg:Bash:2", "bg", 13))!
    expect(ids(again)).toEqual(["bg:Bash:2"])
    expect(summary(again).subagents.map(({ id }) => id)).toEqual([subagentRef("bg")])
    // One asked after the abort, reported before it, outlives it.
    const later = apply(turn, binding, request("bg:Bash:3", "bg", 14))!
    expect(ids(apply(later, binding, abort)!)).toEqual(["bg:Bash:3"])
  })

  it("leaves a request asked again after a result whose hook started before it", () => {
    const again = apply(started(0), binding, request("a:Bash:1", "a", 10))!
    // The first time's result, its hook started before the second ask's.
    const early = fact({
      type: "attention-resolved",
      requestId: "a:Bash:1",
      actor: "a",
      toolName: "Bash",
      loose: false,
      outcome: "allowed",
      startedAt: 8,
    })
    expect(apply(again, binding, early)).toBeUndefined()
    expect(apply(again, binding, { ...early, startedAt: 11 })?.pending).toEqual([])
  })

  it("keeps as many subagents as the protocol takes", () => {
    let activity = started(0)
    for (let index = 0; index < agentLimits.subagents + 8; index += 1)
      activity = apply(activity, binding, subagent("subagent-started", `a${index}`)) ?? activity
    expect(activity.subagents).toHaveLength(agentLimits.subagents)
    expect(agentActivity.safeParse(summary(activity)).success).toBe(true)
  })

  it("takes in no subagent past the protocol's limit, by its start or its request", () => {
    let full = started(0)
    for (let index = 0; index < agentLimits.subagents; index += 1)
      full = apply(full, binding, subagent("subagent-started", `a${index}`, 1))!
    expect(apply(full, binding, subagent("subagent-started", "n", 9))).toBeUndefined()
    // Its request still waits on the person; it runs unlisted.
    const asked = apply(full, binding, request("n:Bash:1", "n", 9))!
    expect(ids(asked)).toEqual(["n:Bash:1"])
    expect(asked.subagents.map(({ id }) => id)).not.toContain("n")
    // One that stops makes room.
    const room = apply(full, binding, subagent("subagent-stopped", "a3", 8))!
    expect(apply(room, binding, subagent("subagent-started", "n", 9))?.subagents).toHaveLength(
      agentLimits.subagents,
    )
  })

  it("ends a Codex subagent whose turn aborted, and shows it again when a later turn of it starts", () => {
    // Esc on its request, or the root's close_agent, aborts a Codex subagent's turn, which
    // only its rollout records; its thread stays open, and a later turn of it starts with
    // its prompt's hook, no SubagentStart (probed 2026-11-20, 0.170.0).
    const ended = apply(
      asking(),
      binding,
      fact({ type: "turn-ended", outcome: "completed", startedAt: 10 }),
    )!
    const aborted = apply(ended, binding, subagent("subagent-stopped", "bg", 12))!
    expect(ids(aborted)).toEqual([])
    expect(summary(aborted).subagents).toEqual([])
    // The close's own hook, after the abort its rollout recorded, settles nothing more.
    expect(apply(aborted, binding, subagent("subagent-stopped", "bg", 11))).toBeUndefined()
    // A late hook of the aborted turn doesn't bring it back; its next turn does.
    expect(apply(aborted, binding, subagent("subagent-started", "bg", 11))).toBeUndefined()
    const again = apply(aborted, binding, subagent("subagent-started", "bg", 14))!
    expect(summary(again).subagents).toEqual([{ id: subagentRef("bg"), type: "explorer" }])
    // Its first turn's prompt, after its start, doubles no row.
    expect(apply(again, binding, subagent("subagent-started", "bg", 15))).toBeUndefined()
  })

  it("ends the subagents a list of what runs leaves out that started before it, children too", () => {
    // Claude Code's Stop lists its running subagents, nested ones too; one the person stopped
    // from its task list, and the children that died with it, fire no SubagentStop (probed
    // 2026-11-20, 2.1.328).
    const listed = (names: readonly string[], startedAt: number) =>
      fact({
        type: "subagents-listed",
        subagents: names.map((id) => ({ id, type: "explorer" })),
        startedAt,
      })
    let running = started(0)
    for (const [actor, at] of [
      ["parent", 3],
      ["child", 4],
      ["grandchild", 5],
      ["other", 6],
    ] as const)
      running = apply(running, binding, subagent("subagent-started", actor, at))!
    const asked = apply(running, binding, request("child:Bash:1", "child", 7))!
    // All listed: nothing changes.
    expect(
      apply(asked, binding, listed(["parent", "child", "grandchild", "other"], 8)),
    ).toBeUndefined()
    const after = apply(asked, binding, listed(["other"], 10))!
    expect(after.subagents.map(({ id }) => id)).toEqual(["other"])
    // What the gone asked waits on the person no longer.
    expect(ids(after)).toEqual([])
    // A late hook of theirs doesn't bring them back; a resumed run after the list does.
    expect(apply(after, binding, subagent("subagent-started", "parent", 9))).toBeUndefined()
    expect(
      apply(after, binding, subagent("subagent-started", "parent", 11))?.subagents.map(
        ({ id }) => id,
      ),
    ).toEqual(["other", "parent"])
    // One started after the list, its start racing it, runs on.
    const racing = apply(asked, binding, subagent("subagent-started", "new", 12))!
    expect(apply(racing, binding, listed([], 11))?.subagents.map(({ id }) => id)).toEqual(["new"])
  })

  it("takes in a subagent a list of what runs names that it held to have ended, unless it ended since", () => {
    // A subagent wrongly taken to have ended at an interrupt that ran on, as Claude Code's do,
    // shows again at the next Stop that lists it, with the kind the list gives.
    const listed = (startedAt: number) =>
      fact({
        type: "subagents-listed",
        subagents: [{ id: "bg", type: "general-purpose" }],
        startedAt,
      })
    const turn = apply(started(0), binding, fact({ type: "turn-started", startedAt: 10 }))!
    const running = apply(turn, binding, subagent("subagent-started", "bg", 12))!
    const dropped = apply(
      running,
      binding,
      fact({ type: "turn-ended", outcome: "interrupted", startedAt: 20 }),
    )!
    expect(summary(dropped).subagents).toEqual([])
    const healed = apply(dropped, binding, listed(30))!
    expect(summary(healed).subagents).toEqual([{ id: subagentRef("bg"), type: "general-purpose" }])
    // Its own stop, after the list, ends it.
    expect(
      summary(apply(healed, binding, subagent("subagent-stopped", "bg", 40))!).subagents,
    ).toEqual([])
    // A stop that came after the list was made, reported before it, keeps it out.
    const stopped = apply(dropped, binding, subagent("subagent-stopped", "bg", 35))
    expect(apply(stopped ?? dropped, binding, listed(30))).toBeUndefined()
    // Nor does a list add one it already runs.
    expect(apply(running, binding, listed(30))).toBeUndefined()
  })

  it("keeps each of a subagent's requests raised alongside until its own result", () => {
    // Parallel calls raise their dialogs together; hooks report in any order.
    const ended = apply(
      asking(),
      binding,
      fact({ type: "turn-ended", outcome: "completed", startedAt: 10 }),
    )!
    const b = apply(ended, binding, request("bg:Bash:b", "bg", 13))!
    // A's hook started first but reports after B's.
    const both = apply(b, binding, request("bg:Bash:a", "bg", 12))!
    expect(ids(both)).toEqual(["bg:Bash:1", "bg:Bash:b", "bg:Bash:a"])
    const bDone = apply(both, binding, { ...result("bg:Bash:b", "bg"), startedAt: 14 })!
    expect(ids(bDone)).toEqual(["bg:Bash:1", "bg:Bash:a"])
    expect(summary(bDone).attention.pending).toBe(2)
  })

  it("follows a subagent it never saw start from its request on, as one started before the binding", () => {
    const turn = apply(started(0), binding, fact({ type: "turn-started", startedAt: 4 }))!
    const asked = apply(turn, binding, request("pre:Bash:1", "pre", 6))!
    expect(summary(asked).subagents).toEqual([{ id: subagentRef("pre"), type: null }])
    // The root's turn ends; the subagent's dialog may still show.
    const ended = apply(
      asked,
      binding,
      fact({ type: "turn-ended", outcome: "completed", startedAt: 10 }),
    )!
    expect(ids(ended)).toEqual(["pre:Bash:1"])
    // Asked before that Stop, reported after it, it still waits.
    expect(ids(apply(ended, binding, request("pre2:Bash:1", "pre2", 9))!)).toEqual([
      "pre:Bash:1",
      "pre2:Bash:1",
    ])
    // Its stop settles it, as a running subagent's.
    expect(ids(apply(ended, binding, subagent("subagent-stopped", "pre", 12))!)).toEqual([])
  })
})

const interrupt = (payload: Report["payload"]): Report => ({
  terminalId: "t",
  token: "0".repeat(48),
  agent: "codex",
  event: "Interrupt",
  seq: 1,
  instance: null,
  env: { cursor: false },
  payload,
})

describe("an agent's mode", () => {
  it("comes from the root agent's hooks, not a subagent's", () => {
    const hook = (payload: Report["payload"]) =>
      harnesses.claude.decode({ ...interrupt(payload), agent: "claude", event: "UserPromptSubmit" })
    expect(hook({ session_id: "s", permission_mode: "plan" })).toContainEqual(
      expect.objectContaining({ type: "mode-observed", planning: true }),
    )
    expect(
      hook({ session_id: "s", agent_id: "a", permission_mode: "plan" }).map(({ type }) => type),
    ).not.toContain("mode-observed")
  })

  it("comes from Codex's rollout, as its hooks say default even in Plan Mode", () => {
    const hook = harnesses.codex.decode({
      ...interrupt({ session_id: "s", permission_mode: "default" }),
      event: "UserPromptSubmit",
    })
    expect(hook.map(({ type }) => type)).not.toContain("mode-observed")
  })
})

describe("a request its harness's reviewer decides", () => {
  const binding: Binding = { agent: "codex", sessionId: "s", instance: "7" }
  const codex = (fields: Partial<ActivityEvent> & Pick<ActivityEvent, "type">) =>
    fact({ agent: "codex", ...fields })
  const reviewer = (automatic: boolean, startedAt = 2) =>
    codex({ type: "reviewer-observed", automatic, startedAt })
  // As Codex's PermissionRequest asks, reviewable by its approval reviewer.
  const permission = (
    requestId: string,
    startedAt = 5,
    actor: string | null = null,
    reviewable = true,
  ) =>
    codex({
      type: "attention-requested",
      requestId,
      actor,
      toolName: "Bash",
      kind: "permission",
      subject: "ls",
      choices: [],
      ...(reviewable && { reviewable: true }),
      startedAt,
    })
  const steps = (...events: ActivityEvent[]): Activity =>
    events.reduce(
      (activity, event) => apply(activity, binding, event) ?? activity,
      apply(started(0), binding, codex({ type: "turn-started", startedAt: 1 }))!,
    )

  it("asks the person nothing while the reviewer decides it: the agent shows working", () => {
    const reviewing = steps(reviewer(true), permission("r1"))
    expect(reviewing.pending).toHaveLength(1)
    expect(summary(reviewing)).toMatchObject({
      state: "working",
      attention: { pending: 0, kind: null },
    })
    expect(blocking(reviewing.pending)).toEqual([])
    expect(ordered(reviewing.pending)).toEqual([])
  })

  it("settles as any other once the reviewer allowed or denied it", () => {
    const reviewing = steps(reviewer(true), permission("r1"))
    for (const outcome of ["allowed", "denied"] as const) {
      const settled = apply(
        reviewing,
        binding,
        codex({
          type: "attention-resolved",
          requestId: "r1",
          actor: null,
          toolName: "Bash",
          loose: false,
          outcome,
          startedAt: 9,
        }),
      )!
      expect(settled.pending).toEqual([])
    }
  })

  it("asks the person where they review, as the reviewer is off or never named", () => {
    for (const asked of [steps(reviewer(false), permission("r1")), steps(permission("r1"))])
      expect(summary(asked).attention).toEqual({ pending: 1, kind: "permission" })
  })

  it("is the reviewer's when the records naming it are read after the request's hook", () => {
    // The rollout is followed, read a moment after the hook that asks under it.
    const asked = steps(permission("r1", 5))
    expect(summary(asked).attention.pending).toBe(1)
    const reviewing = apply(asked, binding, reviewer(true, 2))!
    expect(summary(reviewing).attention.pending).toBe(0)
  })

  it("stays with whoever it was asked under when the reviewer changes later", () => {
    // `/permissions` handing reviews to the person mid-session leaves a reviewed request the
    // reviewer's, and the other way about: the person's dialog stays theirs.
    const reviewed = steps(reviewer(true, 2), permission("r1", 5), reviewer(false, 6))
    expect(summary(reviewed).attention.pending).toBe(0)
    const theirs = steps(reviewer(false, 2), permission("r1", 5), reviewer(true, 6))
    expect(summary(theirs).attention.pending).toBe(1)
    // A later request is the new reviewer's.
    expect(summary(apply(reviewed, binding, permission("r2", 7))!).attention.pending).toBe(1)
    expect(summary(apply(theirs, binding, permission("r2", 7))!).attention.pending).toBe(1)
  })

  it("is the reviewer's by a record written before the binding, as its rollout's backlog tells it", () => {
    const bound = apply(started(10), binding, codex({ type: "turn-started", startedAt: 11 }))!
    const asked = apply(bound, binding, permission("r1", 15))!
    expect(summary(apply(asked, binding, reviewer(true, 2))!).attention.pending).toBe(0)
  })

  it("takes no older word on the reviewer than the latest", () => {
    const latest = steps(reviewer(false, 4))
    expect(apply(latest, binding, reviewer(true, 3))).toBeUndefined()
  })

  it("waits on the person once its dialog shows after all", () => {
    const reviewing = steps(reviewer(true), permission("r1"))
    const shown = apply(reviewing, binding, codex({ type: "dialog-shown", requestId: "r1" }))!
    expect(summary(shown).attention).toEqual({ pending: 1, kind: "permission" })
    expect(ordered(shown.pending).map(({ requestId }) => requestId)).toEqual(["r1"])
    // A request already the person's, or none, is no news.
    expect(apply(shown, binding, codex({ type: "dialog-shown", requestId: "r1" }))).toBeUndefined()
    expect(
      apply(reviewing, binding, codex({ type: "dialog-shown", requestId: "r2" })),
    ).toBeUndefined()
  })

  it("leaves a request no reviewer may decide the person's, as a question", () => {
    const asked = steps(reviewer(true), permission("r1", 5, null, false))
    expect(summary(asked).attention.pending).toBe(1)
  })

  it("settles every request a loose result answers at once, of its tool, actor and time alone", () => {
    const asked = steps(
      codex({ type: "subagent-started", actor: "a", actorType: null, startedAt: 3 }),
      permission("before", 4),
      permission("r1", 6),
      permission("r2", 7),
      permission("sub", 7, "a"),
      permission("after", 12),
    )
    const result = {
      type: "attention-resolved",
      requestId: "script",
      actor: null,
      toolName: "Bash",
      loose: true,
      every: true,
      since: 5,
      outcome: "settled",
    } as const
    const left = apply(asked, binding, codex({ ...result, startedAt: 10 }))!
    expect(left.pending.map(({ requestId }) => requestId)).toEqual(["before", "sub", "after"])
    expect(apply(left, binding, codex({ ...result, startedAt: 10 }))).toBeUndefined()
  })

  it("asks the person nothing for a subagent's request either", () => {
    const asked = steps(
      reviewer(true),
      codex({ type: "subagent-started", actor: "a", actorType: null, startedAt: 3 }),
      permission("r1", 5, "a"),
    )
    expect(summary(asked).attention.pending).toBe(0)
  })
})

describe("a Codex subagent's interrupt", () => {
  it("ends its own work, not the turn", () => {
    expect(harnesses.codex.decode(interrupt({ session_id: "s", agent_id: "a" }))).toEqual([])
    expect(harnesses.codex.decode(interrupt({ session_id: "s" }))).toMatchObject([
      { type: "turn-ended", outcome: "interrupted" },
    ])
  })
})

type HookProbe = { events: { event: string; payload: Report["payload"] }[] }

describe("subagents from captured hooks", () => {
  for (const agent of ["claude", "codex"] as const)
    it(`start and stop under ${agent}'s root session, by their own id`, () => {
      const { events } = loadProbe(adapterFolder(agent), "hooks.probe.json") as HookProbe
      const facts = events.flatMap(({ event, payload }, seq) =>
        harnesses[agent]
          .decode({
            terminalId: "t",
            token: "0".repeat(48),
            agent,
            event,
            seq,
            instance: null,
            env: { cursor: false },
            payload,
          })
          .filter(({ type }) => type === "subagent-started" || type === "subagent-stopped"),
      )
      const start = events.find(({ event }) => event === "SubagentStart")!.payload
      expect(facts).toMatchObject([
        { type: "subagent-started", actor: start.agent_id, actorType: start.agent_type },
        { type: "subagent-stopped", actor: start.agent_id },
      ])
    })
})

describe("an agent waiting on what its turn left running", () => {
  const binding: Binding = { agent: "claude", sessionId: "s", instance: "7" }
  type Fields = Parameters<typeof fact>[0]
  const turn = (activity: Activity, startedAt: number, extra: object = {}) =>
    apply(activity, binding, fact({ type: "turn-started", startedAt, ...extra } as Fields))!
  const stop = (activity: Activity, startedAt: number, extra: object = {}) =>
    apply(
      activity,
      binding,
      fact({ type: "turn-ended", outcome: "completed", startedAt, ...extra } as Fields),
    )
  const subagentStarted = (activity: Activity, actor: string, startedAt: number) =>
    apply(
      activity,
      binding,
      fact({ type: "subagent-started", actor, actorType: "explorer", startedAt }),
    )!
  const none = { agents: 0, tasks: 0 }

  it("works on after a Stop that lists subagents still running, until a later turn ends with none", () => {
    const waiting = stop(turn(started(0), 1), 2, { background: { agents: 2, tasks: 1 } })!
    expect(waiting.state).toBe("idle")
    expect(summary(waiting)).toMatchObject({
      state: "working",
      background: { agents: 2, tasks: 1 },
    })
    // The work's end wakes it: its own turn runs, and says nothing of the wait.
    const woken = turn(waiting, 3, { cause: "harness" })
    expect(summary(woken)).toMatchObject({ state: "working", background: null })
    expect(summary(stop(woken, 4, { background: { agents: 1, tasks: 0 } })!)).toMatchObject({
      state: "working",
      background: { agents: 1, tasks: 0 },
    })
    expect(summary(stop(woken, 4, { background: none })!)).toMatchObject({
      state: "idle",
      background: null,
    })
  })

  it("shows a command left running without working on, as one may run for ever", () => {
    expect(summary(stop(turn(started(0), 1), 2, { background: { agents: 0, tasks: 2 } })!)).toEqual(
      expect.objectContaining({ state: "idle", background: { agents: 0, tasks: 2 } }),
    )
  })

  it("keeps working through a Stop Novadeck continued, until the continuation's own Stop", () => {
    const stopped = stop(turn(started(0), 1), 2, { background: none })!
    const continued = apply(stopped, binding, fact({ type: "turn-continued", startedAt: 2 }))!
    expect(summary(continued).state).toBe("working")
    // Only that Stop's: one after a later fact, or once working, changes nothing.
    expect(
      apply(continued, binding, fact({ type: "turn-continued", startedAt: 2 })),
    ).toBeUndefined()
    expect(apply(stopped, binding, fact({ type: "turn-continued", startedAt: 1 }))).toBeUndefined()
    // The record of the continued Stop, written after it, ends nothing, used up instead.
    // The continuation's root request waits on.
    const asking = apply(
      continued,
      binding,
      fact({
        type: "attention-requested",
        requestId: "root:Bash:1",
        actor: null,
        toolName: "Bash",
        kind: "permission",
        startedAt: 3,
      }),
    )!
    const used = stop(asking, 4, { recorded: true })!
    expect(summary(used)).toMatchObject({ state: "working", attention: { pending: 1 } })
    // Its own Stop ends it; should its hook's report never come, its record does.
    expect(summary(stop(used, 5, { background: none })!).state).toBe("idle")
    expect(summary(stop(used, 6, { recorded: true })!).state).toBe("idle")
  })

  it("uses up a continued Stop's record read only after the next Stop, leaving no skip over", () => {
    // Continued twice before the transcript is read: the first record comes behind the
    // second Stop's fence, yet still uses up its own skip.
    const first = apply(
      stop(turn(started(0), 1), 2, { background: none })!,
      binding,
      fact({ type: "turn-continued", startedAt: 2 }),
    )!
    const second = apply(
      stop(first, 5, { background: none })!,
      binding,
      fact({ type: "turn-continued", startedAt: 5 }),
    )!
    const read = stop(stop(second, 3, { recorded: true })!, 6, { recorded: true })!
    expect(read).toMatchObject({ state: "working", skips: 0 })
    // So the continuation's own record ends it, should its hook's report never come.
    expect(summary(stop(read, 8, { recorded: true })!).state).toBe("idle")
  })

  it("ends a continuation at the record naming its turn, used up for no Stop it continued", () => {
    // Codex keeps the turn's id through a continuation, and records only its real end.
    const codex: Binding = { agent: "codex", sessionId: "s", instance: "7" }
    const event = (fields: object) =>
      fact({ agent: "codex", ...fields } as Parameters<typeof fact>[0])
    const running = apply(
      started(0, false),
      codex,
      event({ type: "turn-started", startedAt: 1, turn: "moth" }),
    )!
    const stopped = apply(
      running,
      codex,
      event({ type: "turn-ended", outcome: "completed", startedAt: 2 }),
    )!
    const continued = apply(stopped, codex, event({ type: "turn-continued", startedAt: 2 }))!
    const recorded = (id: string) =>
      apply(
        continued,
        codex,
        event({ type: "turn-ended", outcome: "completed", startedAt: 9, recorded: true, turn: id }),
      )
    expect(recorded("ghost")).toBeUndefined()
    expect(summary(recorded("moth")!).state).toBe("idle")
  })

  it("ends a continuation at its Stop when Novadeck's continuing lapsed", () => {
    const stopped = stop(turn(started(0), 1), 2, { background: { agents: 1, tasks: 0 } })!
    const continued = apply(stopped, binding, fact({ type: "turn-continued", startedAt: 2 }))!
    const lapsed = apply(continued, binding, fact({ type: "turn-lapsed", startedAt: 2 }))!
    expect(summary(lapsed)).toMatchObject({ state: "working", background: { agents: 1 } })
    expect(lapsed.state).toBe("idle")
    // Told once: a turn not continued has nothing to lapse.
    expect(apply(lapsed, binding, fact({ type: "turn-lapsed", startedAt: 2 }))).toBeUndefined()
    expect(apply(stopped, binding, fact({ type: "turn-lapsed", startedAt: 2 }))).toBeUndefined()
  })

  it("counts the subagents still running where nothing says, only where their end wakes it", () => {
    const running = subagentStarted(turn(started(0), 1), "a", 2)
    // A failed turn's end, an interrupt of a later turn, an Escape: none says what runs.
    expect(
      summary(
        apply(running, binding, fact({ type: "turn-ended", outcome: "failed", startedAt: 3 }))!,
      ),
    ).toMatchObject({ state: "working", background: { agents: 1, tasks: 0 } })
    expect(
      summary(apply(running, binding, fact({ type: "turn-escaped", startedAt: 3 }))!),
    ).toMatchObject({ state: "working", background: { agents: 1, tasks: 0 } })
    // Codex's subagents never wake it.
    expect(summary(stop({ ...running, wakes: false }, 3)!)).toMatchObject({
      state: "idle",
      background: null,
    })
  })

  it("leaves out the subagents an interrupted turn ended, keeping an earlier background one", () => {
    const earlier = stop(subagentStarted(turn(started(0), 1), "bg", 2), 3)!
    const own = subagentStarted(turn(earlier, 4), "own", 5)
    const interrupted = apply(
      own,
      binding,
      fact({ type: "turn-ended", outcome: "interrupted", startedAt: 6 }),
    )!
    expect(summary(interrupted)).toMatchObject({
      state: "working",
      background: { agents: 1, tasks: 0 },
    })
  })

  it("works on only while an idle status line newer than the Stop counts subagents running", () => {
    const agy: Binding = { agent: "agy", sessionId: "s", instance: "7" }
    const listed = (activity: Activity, startedAt: number, agents: number) =>
      apply(
        activity,
        agy,
        fact({ agent: "agy", type: "turn-idle", startedAt, background: { agents, tasks: 0 } }),
      )
    const ended = (activity: Activity, startedAt: number, more: boolean) =>
      apply(
        activity,
        agy,
        fact({
          agent: "agy",
          type: "turn-ended",
          outcome: "completed",
          startedAt,
          background: { agents: 0, tasks: 0, ...(more && { more: true }) },
        }),
      )!
    const working = apply(
      started(0),
      agy,
      fact({ agent: "agy", type: "turn-started", startedAt: 1 }),
    )!
    // Its Stop says only that something runs on: it works on until its status line,
    // drawn just after, counts the subagents among it.
    const waiting = ended(working, 2, true)
    expect(summary(waiting)).toMatchObject({
      state: "working",
      background: { agents: 0, tasks: 0 },
    })
    const counted = listed(waiting, 3, 2)!
    expect(summary(counted)).toMatchObject({
      state: "working",
      background: { agents: 2, tasks: 0 },
    })
    expect(listed(counted, 4, 2)).toBeUndefined()
    // One drawn before the Stop says nothing of what it left.
    expect(listed(waiting, 1, 3)).toBeUndefined()
    expect(summary(listed(waiting, 3, 0)!)).toMatchObject({
      state: "idle",
      background: { agents: 0, tasks: 0 },
    })
    // Its subagents done, what else its Stop said runs, as a command, which may run for
    // ever, stays, keeping nothing working.
    expect(summary(listed(counted, 5, 0)!)).toMatchObject({
      state: "idle",
      background: { agents: 0, tasks: 0 },
    })
    // Counted, with nothing else said to run, none listed ends it.
    const abnormal = apply(
      working,
      agy,
      fact({ agent: "agy", type: "turn-idle", startedAt: 3, background: { agents: 1, tasks: 0 } }),
    )!
    expect(summary(abnormal)).toMatchObject({ state: "working", background: { agents: 1 } })
    expect(summary(listed(abnormal, 4, 0)!)).toMatchObject({ state: "idle", background: null })
    // With nothing left running, a stale one listing a subagent starts no wait.
    expect(listed(ended(working, 2, false), 3, 1)).toBeUndefined()
  })

  it("shows the subagents a working status line counts while the turn runs, until it ends", () => {
    const agy: Binding = { agent: "agy", sessionId: "s", instance: "7" }
    const working = (activity: Activity, startedAt: number, running: number) =>
      apply(activity, agy, fact({ agent: "agy", type: "turn-working", startedAt, running }))
    const begun = apply(
      started(0),
      agy,
      fact({ agent: "agy", type: "turn-started", startedAt: 1 }),
    )!
    expect(summary(begun).background).toBeNull()
    const two = working(begun, 2, 2)!
    expect(summary(two)).toMatchObject({ state: "working", background: { agents: 2, tasks: 0 } })
    // Said again, it changes nothing; a later count replaces it, and none clears it.
    expect(working(two, 3, 2)).toBeUndefined()
    expect(summary(working(two, 3, 1)!).background).toEqual({ agents: 1, tasks: 0 })
    expect(summary(working(two, 3, 0)!).background).toBeNull()
    // One from before the turn started is a fact of an earlier turn.
    expect(working(begun, 0, 2)).toBeUndefined()
    // The turn's end drops it, whatever a later working snapshot says.
    const ended = apply(
      two,
      agy,
      fact({
        agent: "agy",
        type: "turn-ended",
        outcome: "completed",
        startedAt: 4,
        background: { agents: 0, tasks: 0 },
      }),
    )!
    expect(summary(ended)).toMatchObject({ state: "idle", background: null })
    expect(working(ended, 5, 2)).toBeUndefined()
  })

  it("ends a turn its records tell ended, once, leaving its hook's Stop to say what runs", () => {
    const running = subagentStarted(turn(started(0), 1), "a", 2)
    const recorded = stop(running, 5, { recorded: true })!
    expect(summary(recorded)).toMatchObject({
      state: "working",
      background: { agents: 1, tasks: 0 },
    })
    // The hook's own Stop, whose hook started before the record was written, still counts.
    expect(summary(stop(recorded, 4, { background: { agents: 1, tasks: 2 } })!)).toMatchObject({
      background: { agents: 1, tasks: 2 },
    })
    // After the hook's Stop, or once idle, the record says nothing new.
    expect(stop(stop(running, 4, { background: none })!, 5, { recorded: true })).toBeUndefined()
    // Nor does one of a turn already over.
    expect(stop(turn(recorded, 6), 5, { recorded: true })).toBeUndefined()
  })

  it("ends only the turn its records name, where both name one", () => {
    const codex: Binding = { agent: "codex", sessionId: "s", instance: "7" }
    const running = apply(
      started(0, false),
      codex,
      fact({ agent: "codex", type: "turn-started", startedAt: 1, turn: "fox" }),
    )!
    const ended = (id: string) =>
      apply(
        running,
        codex,
        fact({
          agent: "codex",
          type: "turn-ended",
          outcome: "failed",
          startedAt: 9,
          recorded: true,
          turn: id,
        }),
      )
    // Codex wrote an earlier failed turn's record late.
    expect(ended("moth")).toBeUndefined()
    expect(summary(ended("fox")!)).toMatchObject({ state: "idle", background: null })
  })
})

describe("how an agent's latest turn ended", () => {
  const binding: Binding = { agent: "claude", sessionId: "s", instance: "7" }
  type Fields = Parameters<typeof fact>[0]
  const on = (activity: Activity, fields: object) =>
    apply(activity, binding, fact(fields as Fields))!
  const turn = (activity: Activity, startedAt: number) =>
    on(activity, { type: "turn-started", cause: "prompt", startedAt })
  const stop = (activity: Activity, startedAt: number, extra: object = {}) =>
    on(activity, { type: "turn-ended", outcome: "completed", startedAt, ...extra })
  const running = turn(started(0), 1)

  it("says nothing before the first turn ends, nor while one runs", () => {
    expect(summary(started(0)).lastTurn).toBeNull()
    expect(summary(running).lastTurn).toBeNull()
    expect(summary(turn(stop(running, 2, { reply: "Done." }), 3)).lastTurn).toBeNull()
  })

  it("tells a completed turn with the start of the agent's reply, where its hook named it", () => {
    expect(summary(stop(running, 2, { reply: "Fixed the flaky spec." })).lastTurn).toEqual({
      outcome: "completed",
      reply: "Fixed the flaky spec.",
      at: 2,
      error: null,
      limit: null,
      files: [],
    })
    expect(summary(stop(running, 2)).lastTurn).toEqual({
      outcome: "completed",
      reply: null,
      at: 2,
      error: null,
      limit: null,
      files: [],
    })
    const failed = stop(running, 2, { outcome: "failed" })
    expect(summary(failed).lastTurn).toEqual({
      outcome: "failed",
      reply: null,
      at: 2,
      error: null,
      limit: null,
      files: [],
    })
  })

  it("tells the person's interrupt, an Escape and an idle without a Stop apart from completion", () => {
    const interrupted = stop(running, 2, { outcome: "interrupted" })
    expect(summary(interrupted).lastTurn?.outcome).toBe("interrupted")
    const escaped = on(running, { type: "turn-escaped", startedAt: 2 })
    expect(summary(escaped).lastTurn?.outcome).toBe("interrupted")
    const none = { agents: 0, tasks: 0 }
    const quiet = on(running, { type: "turn-idle", startedAt: 2, background: none })
    expect(summary(quiet).lastTurn).toEqual({
      outcome: "unknown",
      reply: null,
      at: 2,
      error: null,
      limit: null,
      files: [],
    })
  })

  it("tells the end while subagents it left run, the agent working on", () => {
    const background = { agents: 2, tasks: 0 }
    const waiting = stop(running, 2, { reply: "Waiting on two agents.", background })
    expect(summary(waiting)).toMatchObject({
      state: "working",
      lastTurn: {
        outcome: "completed",
        reply: "Waiting on two agents.",
        at: 2,
        error: null,
        limit: null,
        files: [],
      },
    })
  })

  it("hides a continued Stop's end while the continuation runs, and tells it should it lapse", () => {
    const continued = on(stop(running, 2, { reply: "First answer." }), {
      type: "turn-continued",
      startedAt: 2,
    })
    expect(summary(continued).lastTurn).toBeNull()
    const lapsed = on(continued, { type: "turn-lapsed", startedAt: 2 })
    expect(summary(lapsed).lastTurn).toEqual({
      outcome: "completed",
      reply: "First answer.",
      at: 2,
      error: null,
      limit: null,
      files: [],
    })
  })

  it("keeps the end its records told when the hook's own Stop comes after, taking its reply", () => {
    const recorded = stop(running, 3, { recorded: true })
    expect(summary(recorded).lastTurn).toEqual({
      outcome: "completed",
      reply: null,
      at: 3,
      error: null,
      limit: null,
      files: [],
    })
    expect(summary(stop(recorded, 4, { reply: "All green." })).lastTurn).toEqual({
      outcome: "completed",
      reply: "All green.",
      at: 3,
      error: null,
      limit: null,
      files: [],
    })
  })

  it("tells a Stop that comes with no turn seen starting as an end of its own", () => {
    // As when the hook of the turn's start never came: its end is a new one all the same.
    const first = stop(running, 2, { reply: "First." })
    expect(summary(stop(first, 5, { reply: "Second." })).lastTurn).toEqual({
      outcome: "completed",
      reply: "Second.",
      at: 5,
      error: null,
      limit: null,
      files: [],
    })
  })
})

const outcome = (activity: Activity) => summary(activity).lastTurn

describe("a turn the person's Escape ended", () => {
  const binding: Binding = { agent: "claude", sessionId: "s", instance: "7" }
  type Fields = Parameters<typeof fact>[0]
  const on = (activity: Activity, fields: object) =>
    apply(activity, binding, fact(fields as Fields))!
  const turn = (activity: Activity, startedAt: number) =>
    on(activity, { type: "turn-started", cause: "prompt", startedAt })
  const stop = (activity: Activity, startedAt: number, extra: object = {}) =>
    on(activity, { type: "turn-ended", outcome: "completed", startedAt, ...extra })
  const escaped = (activity: Activity, startedAt: number) =>
    on(activity, { type: "turn-escaped", startedAt })
  const lapsed = (activity: Activity, startedAt: number) =>
    on(activity, { type: "turn-escape-lapsed", startedAt })

  // A turn that started at 10, its Escape at 20.
  const stopped = escaped(turn(started(0), 10), 20)

  it("reads interrupted from the Escape at once, before its harness says anything", () => {
    expect(summary(stopped)).toMatchObject({ state: "idle" })
    expect(outcome(stopped)).toEqual({
      outcome: "interrupted",
      reply: null,
      at: 20,
      error: null,
      limit: null,
      files: [],
    })
  })

  it("reads completed once the window passes with a Stop told since, its reply as the last turn's", () => {
    const told = stop(stopped, 25, { reply: "Too late." })
    // Claude Code's Stop fires too when it took the Escape just after the reply: not yet.
    expect(outcome(told)).toEqual({
      outcome: "interrupted",
      reply: null,
      at: 20,
      error: null,
      limit: null,
      files: [],
    })
    expect(outcome(lapsed(told, 20))).toEqual({
      outcome: "completed",
      reply: "Too late.",
      at: 25,
      error: null,
      limit: null,
      files: [],
    })
  })

  it("reads completed at once on the Stop of a harness with no other word on the turn", () => {
    const antigravity = escaped(turn(started(0, true, false), 10), 20)
    expect(outcome(stop(antigravity, 25, { reply: "Too late." }))).toEqual({
      outcome: "completed",
      reply: "Too late.",
      at: 25,
      error: null,
      limit: null,
      files: [],
    })
    // Nor is there a window left to wait out.
    expect(lapsed(stop(antigravity, 25), 20)).toBeUndefined()
  })

  it("reads completed at once when the harness's own record says the turn finished", () => {
    const told = stop(stopped, 25, { reply: "Too late." })
    expect(outcome(stop(told, 30, { recorded: true }))).toEqual({
      outcome: "completed",
      reply: "Too late.",
      at: 25,
      error: null,
      limit: null,
      files: [],
    })
    // Its record with no Stop told yet is the end too.
    expect(outcome(stop(stopped, 30, { recorded: true }))).toEqual({
      outcome: "completed",
      reply: null,
      at: 30,
      error: null,
      limit: null,
      files: [],
    })
  })

  it("counts a Stop that started before the key, though told after it, as the same turn's", () => {
    const told = stop(stopped, 19, { reply: "Too late." })
    expect(outcome(lapsed(told, 20))).toEqual({
      outcome: "completed",
      reply: "Too late.",
      at: 21,
      error: null,
      limit: null,
      files: [],
    })
  })

  it("reads interrupted when the harness records the interruption, though a Stop came first", () => {
    const told = stop(stopped, 25, { reply: "Too late." })
    const interrupted = stop(told, 30, { outcome: "interrupted" })
    expect(outcome(interrupted)).toEqual({
      outcome: "interrupted",
      reply: null,
      at: 30,
      error: null,
      limit: null,
      files: [],
    })
    // Nothing is left to lapse, so the Stop held before is never the end.
    expect(lapsed(interrupted, 20)).toBeUndefined()
    // Nor does a record of the interruption: it names the Escape's own end.
    const recorded = stop(told, 30, { outcome: "interrupted", recorded: true })
    expect(outcome(recorded)).toEqual({
      outcome: "interrupted",
      reply: null,
      at: 20,
      error: null,
      limit: null,
      files: [],
    })
    expect(lapsed(recorded, 20)).toBeUndefined()
  })

  it("reads interrupted when the harness says so with no Stop", () => {
    const interrupted = stop(stopped, 22, { outcome: "interrupted" })
    expect(outcome(interrupted)).toEqual({
      outcome: "interrupted",
      reply: null,
      at: 22,
      error: null,
      limit: null,
      files: [],
    })
  })

  it("reads interrupted when the window passes with nothing said", () => {
    const quiet = lapsed(stopped, 20)
    expect(outcome(quiet)).toEqual({
      outcome: "interrupted",
      reply: null,
      at: 20,
      error: null,
      limit: null,
      files: [],
    })
    // The window is closed: a lapse again changes nothing.
    expect(
      apply(quiet, binding, fact({ type: "turn-escape-lapsed", startedAt: 20 })),
    ).toBeUndefined()
  })

  it("reads completed when the window passes with no Stop, but a reply its transcript holds", () => {
    // Antigravity on Windows, its reply come just as the key did.
    const antigravity = escaped(turn(started(0, true, false), 10), 20)
    const kept = on(antigravity, { type: "turn-escape-lapsed", startedAt: 20, reply: "Too late." })
    expect(summary(kept)).toMatchObject({ state: "idle" })
    expect(outcome(kept)).toEqual({
      outcome: "completed",
      reply: "Too late.",
      at: 21,
      error: null,
      limit: null,
      files: [],
    })
    // The window is closed: a lapse again changes nothing.
    expect(lapsed(kept, 20)).toBeUndefined()
    // A Stop told since stays the end, its own reply with it.
    const told = stop(stopped, 25, { reply: "Told." })
    expect(
      outcome(on(told, { type: "turn-escape-lapsed", startedAt: 20, reply: "Too late." })),
    ).toEqual({
      outcome: "completed",
      reply: "Told.",
      at: 25,
      error: null,
      limit: null,
      files: [],
    })
  })

  it("does not count a Stop from an earlier turn", () => {
    const earlier = turn(stop(turn(started(0), 1), 5, { reply: "First." }), 10)
    const second = escaped(earlier, 20)
    // The earlier turn's Stop, told late: it started before this turn did.
    expect(
      apply(second, binding, fact({ type: "turn-ended", outcome: "completed", startedAt: 8 })),
    ).toBeUndefined()
    expect(outcome(lapsed(second, 20))).toEqual({
      outcome: "interrupted",
      reply: null,
      at: 20,
      error: null,
      limit: null,
      files: [],
    })
    // Codex names the turn each record is of.
    const codex: Binding = { agent: "codex", sessionId: "s", instance: "7" }
    const named = apply(
      apply(
        started(0, false),
        codex,
        fact({ agent: "codex", type: "turn-started", startedAt: 10, turn: "fox" }),
      )!,
      codex,
      fact({ agent: "codex", type: "turn-escaped", startedAt: 20 }),
    )!
    expect(
      apply(
        named,
        codex,
        fact({
          agent: "codex",
          type: "turn-ended",
          outcome: "completed",
          startedAt: 25,
          turn: "moth",
        }),
      ),
    ).toBeUndefined()
  })

  it("leaves a lapse of an earlier Escape, and a Stop after the window, to the turn they belong to", () => {
    const quiet = lapsed(stopped, 20)
    // A reply the harness took a long time to finish still ends the turn, as before.
    expect(outcome(stop(quiet, 40, { reply: "Late." }))).toEqual({
      outcome: "completed",
      reply: "Late.",
      at: 40,
      error: null,
      limit: null,
      files: [],
    })
    // A new turn's own Escape is not closed by the earlier one's lapse.
    const next = escaped(turn(quiet, 50), 60)
    expect(
      apply(next, binding, fact({ type: "turn-escape-lapsed", startedAt: 20 })),
    ).toBeUndefined()
  })

  it("goes on with a Stop Novadeck continued after the Escape, held or settled", () => {
    const continued = (activity: Activity, at: number) =>
      on(activity, { type: "turn-continued", startedAt: at })
    // Claude Code: the Stop is held; its record of the continued Stop ends nothing.
    const held = continued(stop(stopped, 25, { reply: "First." }), 25)
    expect(summary(held)).toMatchObject({ state: "working", lastTurn: null })
    expect(held).toMatchObject({ continued: true, skips: 1, turnAt: 25 })
    expect(
      apply(
        held,
        binding,
        fact({ type: "turn-ended", outcome: "completed", startedAt: 30, recorded: true }),
      ),
    ).toMatchObject({ state: "working", skips: 0 })
    // Antigravity: its Stop settled the turn at once, though it started before the key.
    const antigravity = escaped(turn(started(0, true, false), 10), 20)
    const settled = continued(stop(antigravity, 19, { reply: "First." }), 19)
    expect(summary(settled)).toMatchObject({ state: "working", lastTurn: null })
    expect(settled).toMatchObject({ continued: true, skips: 1, turnAt: 19 })
    // Should the continuation lapse, the Stop's end stands.
    expect(outcome(on(settled, { type: "turn-lapsed", startedAt: 19 }))).toMatchObject({
      outcome: "completed",
      reply: "First.",
    })
  })

  it("corrects a turn taken as completed when the harness then records its interruption", () => {
    const completed = lapsed(stop(stopped, 30, { reply: "Too late." }), 20)
    expect(outcome(completed)).toMatchObject({ outcome: "completed" })
    // Claude Code's marker, polled after the window's lapse; Codex's record with no hook.
    for (const extra of [{}, { recorded: true }]) {
      const corrected = stop(completed, 110, { outcome: "interrupted", ...extra })
      expect(outcome(corrected)).toMatchObject({ outcome: "interrupted", reply: null })
      expect(outcome(corrected)!.at).toBeGreaterThan(outcome(completed)!.at)
    }
    // A record long after the key is not this turn's.
    expect(
      apply(
        completed,
        binding,
        fact({
          type: "turn-ended",
          outcome: "interrupted",
          recorded: true,
          startedAt: 20 + escapeVerdictMs + 1,
        }),
      ),
    ).toBeUndefined()
  })

  it("takes a failed end after the Escape as the turn's", () => {
    expect(outcome(stop(stopped, 25, { outcome: "failed" }))).toMatchObject({ outcome: "failed" })
  })

  it("keeps a record's turn and word that it was recorded, so the hook's Stop says more of the end", () => {
    const recorded = stop(stopped, 30, { recorded: true, reply: "Done." })
    expect(outcome(recorded)).toEqual({
      outcome: "completed",
      reply: "Done.",
      at: 30,
      error: null,
      limit: null,
      files: [],
    })
    expect(recorded.lastTurn?.recorded).toBe(true)
    expect(outcome(stop(recorded, 35, { reply: "Done, fully." }))).toEqual({
      outcome: "completed",
      reply: "Done, fully.",
      at: 30,
      error: null,
      limit: null,
      files: [],
    })
  })

  it("gives up the Escape when the turn goes on, so its Stop ends it as any other", () => {
    const asking = on(stopped, {
      type: "attention-requested",
      requestId: "a",
      actor: null,
      toolName: "Bash",
      kind: "permission",
      subject: null,
      choices: [],
      startedAt: 30,
    })
    expect(summary(asking).state).toBe("working")
    expect(outcome(stop(asking, 40, { reply: "Done." }))).toEqual({
      outcome: "completed",
      reply: "Done.",
      at: 40,
      error: null,
      limit: null,
      files: [],
    })
  })
})

describe("what a turn wrote and how it failed", () => {
  const binding: Binding = { agent: "claude", sessionId: "s", instance: "7" }
  type Fields = Parameters<typeof fact>[0]
  const on = (activity: Activity, fields: object) =>
    apply(activity, binding, fact(fields as Fields))!
  const turn = (activity: Activity, startedAt: number, cause = "prompt") =>
    on(activity, { type: "turn-started", cause, startedAt })
  const wrote = (activity: Activity, path: string, startedAt: number) =>
    on(activity, { type: "file-touched", actor: null, path, startedAt })
  const stop = (activity: Activity, startedAt: number, extra: object = {}) =>
    on(activity, { type: "turn-ended", outcome: "completed", startedAt, ...extra })

  it("names the files a turn wrote once each, first written first, until the turn ends", () => {
    let activity = turn(started(0), 1)
    activity = wrote(activity, "/w/a.ts", 2)
    activity = wrote(activity, "/w/b.ts", 3)
    // Written again, it is still named once, but it is the latest now.
    const again = apply(
      activity,
      binding,
      fact({ type: "file-touched", actor: null, path: "/w/a.ts", startedAt: 4 } as Fields),
    )!
    expect(again.files).toEqual(["/w/a.ts", "/w/b.ts"])
    expect(again.wrote).toBe("/w/a.ts")
    expect(summary(activity).lastTurn).toBeNull()
    expect(summary(stop(activity, 5)).lastTurn?.files).toEqual(["/w/a.ts", "/w/b.ts"])
  })

  const asked = (
    activity: Activity,
    requestId: string,
    writes: readonly string[] | undefined,
    startedAt: number,
    extra: object = {},
  ) =>
    on(activity, {
      type: "attention-requested",
      requestId,
      actor: null,
      toolName: "apply_patch",
      kind: "permission",
      subject: null,
      choices: [],
      ...(writes && { writes }),
      startedAt,
      ...extra,
    })
  const settled = (activity: Activity, path: string, startedAt: number, settles = true) =>
    on(activity, {
      type: "file-touched",
      actor: null,
      path,
      startedAt,
      ...(settles && { settles }),
    })
  const waiting = (activity: Activity) => activity.pending.map(({ requestId }) => requestId)

  it("a write's permission: settles the request that asked for the file, and only that one", () => {
    let activity = turn(started(0), 1)
    activity = asked(asked(activity, "a", ["/w/a.ts"], 2), "b", ["/w/b.ts"], 3)
    activity = settled(activity, "/w/a.ts", 4)
    expect(waiting(activity)).toEqual(["b"])
    // A file nobody asked about settles nothing, and is still named.
    activity = settled(activity, "/w/c.ts", 5)
    expect(waiting(activity)).toEqual(["b"])
    expect(activity.files).toEqual(["/w/a.ts", "/w/c.ts"])
  })

  it("a write's permission: compares whole paths, never a part of one", () => {
    let activity = turn(started(0), 1)
    activity = asked(activity, "a", ["/w/a.ts"], 2)
    for (const path of ["/w/data.ts", "/w/a.tsx", "/w/x/a.ts", "/w/..a.ts"])
      activity = settled(activity, path, 3)
    expect(waiting(activity)).toEqual(["a"])
    // A directory named `..foo` is a directory, not a way out of one.
    const dotted = asked(turn(started(0), 1), "d", ["/w/..foo/a.ts"], 2)
    expect(waiting(settled(dotted, "/w/..foo/a.ts", 3))).toEqual([])
    expect(waiting(settled(dotted, "/foo/a.ts", 3))).toEqual(["d"])
  })

  it("a write's permission: settles no permission that names no file, whatever its call holds", () => {
    const activity = asked(turn(started(0), 1), "c", undefined, 2, {
      toolName: "Bash",
      input: { command: "cat /w/a.ts" },
    })
    expect(waiting(settled(activity, "/w/a.ts", 3))).toEqual(["c"])
  })

  it("a write's permission: settles on a rollout's word alone, never on a hook's", () => {
    const activity = asked(turn(started(0), 1), "a", ["/w/a.ts"], 2)
    expect(
      apply(
        activity,
        binding,
        fact({ type: "file-touched", actor: null, path: "/w/a.ts", startedAt: 3 } as Fields),
      )?.pending,
    ).toEqual(activity.pending)
  })

  it("a write's permission: settles no request asked after the write", () => {
    let activity = turn(started(0), 1)
    activity = asked(activity, "late", ["/w/a.ts"], 9)
    expect(waiting(settled(activity, "/w/a.ts", 4))).toEqual(["late"])
  })

  it("a write's permission: takes every file it names, and the latest of two asking for the same one", () => {
    let activity = turn(started(0), 1)
    activity = asked(activity, "old", ["/w/a.ts"], 2)
    activity = asked(activity, "multi", ["/w/m.ts", "/w/a.ts"], 3)
    activity = settled(activity, "/w/a.ts", 4)
    expect(waiting(activity)).toEqual(["old"])
    const several = settled(
      asked(turn(started(0), 1), "m", ["/w/m.ts", "/w/n.ts"], 2),
      "/w/n.ts",
      3,
    )
    expect(waiting(several)).toEqual([])
  })

  it("a write's permission: compares Windows paths across separators and case, on any host", () => {
    const activity = asked(turn(started(0), 1), "w", ["C:\\Work\\a.ts", "C:\\Work\\src\\b.ts"], 2)
    expect(waiting(settled(activity, "c:/work/A.ts", 3))).toEqual([])
    expect(waiting(settled(activity, "C:/WORK/src/b.ts", 3))).toEqual([])
    expect(waiting(settled(activity, "C:\\Work\\src\\c.ts", 3))).toEqual(["w"])
    // A UNC share is a Windows path too.
    const unc = asked(turn(started(0), 1), "u", ["\\\\host\\share\\a.ts"], 2)
    expect(waiting(settled(unc, "\\\\host\\share\\a.ts", 3))).toEqual([])
  })

  it("a write's permission: compares POSIX paths as they are, on any host", () => {
    // Case matters, and a backslash-less path is not resolved against a drive.
    const activity = asked(turn(started(0), 1), "p", ["/w/src/a.ts"], 2)
    expect(waiting(settled(activity, "/w/SRC/a.ts", 3))).toEqual(["p"])
    expect(waiting(settled(activity, "/w/src/../src/a.ts", 3))).toEqual([])
  })

  it("a write's permission: is as Codex's decoder tells a patch's files, from the directory it asked in", () => {
    const patch = [
      "*** Begin Patch",
      "*** Add File: a.ts",
      "+x",
      "*** Add File: /abs/b.ts",
      "+y",
      "*** End Patch",
    ]
    const report: Report = {
      terminalId: "t",
      token: "0".repeat(48),
      agent: "codex",
      event: "PermissionRequest",
      seq: 2,
      instance: null,
      env: { cursor: false },
      payload: {
        session_id: "s",
        cwd: "/w",
        tool_name: "apply_patch",
        tool_input: { command: patch.join("\n") },
      },
    }
    const codex: Binding = { agent: "codex", sessionId: "s", instance: null }
    const [request] = harnesses.codex.decode(report)
    const activity = apply(turn(started(0), 1), codex, request as ActivityEvent)!
    expect(activity.pending).toMatchObject([{ writes: ["/w/a.ts", "/abs/b.ts"] }])
    const write = fact({
      type: "file-touched",
      agent: "codex",
      instance: null,
      actor: null,
      path: "/abs/b.ts",
      startedAt: 3,
      settles: true,
    } as Fields)
    expect(waiting(apply(activity, codex, write)!)).toEqual([])
  })

  it("a write's permission: leaves a Claude write's PostToolUse to settle only its own request", () => {
    let activity = turn(started(0), 1)
    for (const [id, startedAt] of [
      ["a", 2],
      ["b", 3],
    ] as const)
      activity = asked(activity, id, undefined, startedAt, {
        toolName: "Write",
        input: { file_path: `/w/${id}.ts` },
      })
    activity = on(activity, {
      type: "attention-resolved",
      requestId: "a",
      actor: null,
      toolName: "Write",
      loose: false,
      outcome: "allowed",
      startedAt: 4,
    })
    activity = settled(activity, "/w/a.ts", 5, false)
    expect(waiting(activity)).toEqual(["b"])
  })

  it("keeps as many files as the protocol takes and ignores a path too long to show", () => {
    let activity = turn(started(0), 1)
    for (let n = 0; n < maxTurnFiles + 4; n++)
      activity =
        apply(
          activity,
          binding,
          fact({
            type: "file-touched",
            actor: null,
            path: `/w/${n}.ts`,
            startedAt: 2 + n,
          } as Fields),
        ) ?? activity
    activity =
      apply(
        activity,
        binding,
        fact({
          type: "file-touched",
          actor: null,
          path: `/${"x".repeat(maxTurnFilePath)}`,
          startedAt: 30,
        } as Fields),
      ) ?? activity
    const ended = summary(stop(activity, 40))
    expect(agentActivity.safeParse(ended).success).toBe(true)
    const { files } = ended.lastTurn!
    expect(files).toHaveLength(maxTurnFiles)
    expect(files[0]).toBe("/w/0.ts")
    expect(files.at(-1)).toBe(`/w/${maxTurnFiles - 1}.ts`)
  })

  it("empties the files when a new turn starts, but not when the turn already ran", () => {
    let activity = wrote(turn(started(0), 1), "/w/a.ts", 2)
    // A call that resumes the running turn (Antigravity's) adds to it.
    activity = wrote(turn(activity, 3, "call"), "/w/b.ts", 4)
    expect(summary(stop(activity, 5)).lastTurn?.files).toEqual(["/w/a.ts", "/w/b.ts"])
    const ended = stop(activity, 5)
    expect(summary(stop(turn(ended, 6), 7)).lastTurn?.files).toEqual([])
    // A continued Stop resumes the same turn: its files stay.
    const continued = on(ended, { type: "turn-continued", startedAt: 5 })
    expect(summary(stop(wrote(continued, "/w/c.ts", 6), 7)).lastTurn?.files).toEqual([
      "/w/a.ts",
      "/w/b.ts",
      "/w/c.ts",
    ])
  })

  it("ignores a file older than the turn's start, and one told while no turn ran", () => {
    const ended = stop(turn(started(0), 10), 12)
    expect(
      apply(
        turn(started(0), 10),
        binding,
        fact({ type: "file-touched", actor: null, path: "/w/old.ts", startedAt: 5 } as Fields),
      ),
    ).toBeUndefined()
    expect(
      apply(
        ended,
        binding,
        fact({ type: "file-touched", actor: null, path: "/w/old.ts", startedAt: 5 } as Fields),
      ),
    ).toBeUndefined()
  })

  it("adds a file told after the turn's Stop to that turn's files, until a new turn starts", () => {
    let activity = wrote(turn(started(0), 10), "/w/a.ts", 11)
    activity = stop(activity, 20)
    // Written in the turn, read late (Codex's rollout), or by a subagent running on.
    activity = wrote(activity, "/w/b.ts", 15)
    expect(
      apply(
        activity,
        binding,
        fact({ type: "file-touched", actor: null, path: "/w/b.ts", startedAt: 16 } as Fields),
      ),
    ).toBeUndefined()
    expect(summary(activity).lastTurn?.files).toEqual(["/w/a.ts", "/w/b.ts"])
    expect(summary(turn(activity, 30)).lastTurn).toBeNull()
    expect(summary(stop(turn(activity, 30), 31)).lastTurn?.files).toEqual([])
  })

  it("keeps the files of a call that resumes a turn an Escape ended", () => {
    let activity = wrote(turn(started(0), 10), "/w/a.ts", 11)
    activity = on(activity, { type: "turn-escaped", startedAt: 12 })
    activity = turn(activity, 13, "call")
    expect(summary(stop(wrote(activity, "/w/b.ts", 14), 15)).lastTurn?.files).toEqual([
      "/w/a.ts",
      "/w/b.ts",
    ])
  })

  it("tells a failed turn's error, trimmed to what the wire holds, and no error of any other", () => {
    const failed = stop(turn(started(0), 1), 2, {
      outcome: "failed",
      error: "x".repeat(maxTurnError + 1000),
    })
    expect(agentActivity.safeParse(summary(failed)).success).toBe(true)
    expect(summary(failed).lastTurn?.error).toHaveLength(maxTurnError)
    expect(summary(stop(turn(started(0), 1), 2, { error: "ignored" })).lastTurn?.error).toBeNull()
    expect(summary(stop(turn(started(0), 1), 2, { outcome: "failed" })).lastTurn?.error).toBeNull()
  })

  it("keeps every character whole where text is cut to the wire's limits", () => {
    const emoji = "😀"
    // The limit falls inside the emoji: the cut keeps one unit fewer, never half of it.
    const error = stop(turn(started(0), 1), 2, {
      outcome: "failed",
      error: `${"x".repeat(maxTurnError - 1)}${emoji}tail`,
    })
    expect(summary(error).lastTurn?.error).toBe("x".repeat(maxTurnError - 1))

    const long = `${"x".repeat(agentLimits.name - 1)}${emoji}tail`
    const sub = on(turn(started(0), 1), {
      type: "subagent-started",
      actor: "a",
      actorType: long,
      startedAt: 3,
    })
    expect(sub.subagents[0]?.type).toBe("x".repeat(agentLimits.name - 1))

    const detached = on(turn(started(0), 1), {
      type: "attention-requested",
      requestId: "q",
      actor: null,
      toolName: "request_user_input_async",
      kind: "question",
      detached: true,
      parts: [long],
      startedAt: 4,
    })
    expect(detached.pending[0]?.parts).toEqual(["x".repeat(agentLimits.name - 1)])
    // The prompt quoting the whole text still settles the part it was cut from.
    const quoted = apply(
      stop(detached, 5),
      binding,
      fact({ type: "turn-started", cause: "prompt", answers: [long], startedAt: 6 }),
    )!
    expect(quoted.pending).toEqual([])
  })

  it("keeps the error and the limit of an end when the hook's Stop fills it in, the records told it first", () => {
    const records = stop(turn(started(0), 1), 2, {
      outcome: "failed",
      recorded: true,
      error: "out of quota",
      limited: true,
    })
    const limited = withLimit(records, { minutes: 300, resetsAt: 9_000, spent: true })!
    const hook = stop(limited, 3, { outcome: "failed" })
    expect(summary(hook).lastTurn).toMatchObject({
      at: 2,
      error: "out of quota",
      limit: { minutes: 300, resetsAt: 9_000 },
    })
    // The summary says the end hit a limit even where no window is known, and only then.
    expect(summary(hook).lastTurn?.limited).toBe(true)
    expect(
      summary(stop(turn(started(0), 1), 2, { outcome: "failed" })).lastTurn,
    ).not.toHaveProperty("limited")
    // Told by the hook alone, it shows the same.
    const first = stop(turn(started(0), 1), 2, { outcome: "failed", error: "rate limited" })
    expect(summary(first).lastTurn).toMatchObject({ error: "rate limited", limit: null })
    // An end told another way drops them.
    expect(summary(stop(limited, 3, { outcome: "interrupted" })).lastTurn).toMatchObject({
      error: null,
      limit: null,
    })
  })

  it("lets a window used up replace a latch picked as the most used, and no other", () => {
    const ended = stop(turn(started(0), 1), 2)
    const guessed = withLimit(ended, { minutes: 300, resetsAt: 5, spent: false })!
    const fixed = withLimit(guessed, { minutes: 10_080, resetsAt: 9, spent: true })!
    expect(summary(fixed).lastTurn?.limit).toEqual({ minutes: 10_080, resetsAt: 9 })
    expect(withLimit(fixed, { minutes: 1, resetsAt: 1, spent: true })).toBeUndefined()
  })

  it("latches a limit on the last turn only once, while none runs, and drops it with the next turn", () => {
    const running = turn(started(0), 1)
    expect(withLimit(running, { minutes: null, resetsAt: 9, spent: true })).toBeUndefined()
    const ended = stop(running, 2)
    const latched = withLimit(ended, { minutes: null, resetsAt: 9, spent: true })!
    expect(summary(latched).lastTurn?.limit).toEqual({ minutes: null, resetsAt: 9 })
    expect(withLimit(latched, { minutes: 5, resetsAt: 10, spent: true })).toBeUndefined()
    expect(summary(turn(latched, 3)).lastTurn).toBeNull()
  })
})

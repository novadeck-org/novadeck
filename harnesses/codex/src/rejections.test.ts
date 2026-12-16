import type { HarnessEvent } from "@novadeck/harness-core/events"
import type { Report } from "@novadeck/harness-core/report"
import { loadProbe } from "@novadeck/harness-core/testing/probes"
import { describe, expect, it } from "vitest"

import { newCalls, scriptCommands } from "./rejections.js"
import { hook } from "./report.test-support.js"
import { rolloutEvents, subagentEvents } from "./rollout.js"

type Record = { timestamp: string; type: string; payload: { [key: string]: unknown } }
type Scenario = {
  hooks: { event: string; payload: Report["payload"] }[]
  rollout: Record[]
  novadeckSawBefore: { activity: { attention: { pending: number } } }
  toolOutputSeenByModel: string
}
const probe = loadProbe(import.meta.dirname, "rejected.probe.json") as {
  scenarios: {
    code: Scenario
    tool: Scenario
    subagent: Omit<Scenario, "novadeckSawBefore">
    "patch-tool": Omit<Scenario, "toolOutputSeenByModel">
    "patch-code": Pick<Scenario, "hooks" | "rollout">
    yielded: Pick<Scenario, "hooks" | "rollout">
  }
}
const session = { sessionId: "s", instance: "7" }

// The request its PermissionRequest hook asked.
const asked = (scenario: Pick<Scenario, "hooks">) => {
  const { payload } = scenario.hooks.find(({ event }) => event === "PermissionRequest")!
  const [request] = hook("PermissionRequest", { ...payload, session_id: "s" })
  return request?.type === "attention-requested" ? request.requestId : undefined
}

// Its rollout's records as lines, dated a second apart from `at` on.
const lines = (records: readonly Record[], at = Date.parse("2026-12-13T10:00:00Z")) =>
  records.map((record, index) =>
    JSON.stringify({ ...record, timestamp: new Date(at + index * 1000).toISOString() }),
  )

const settled = (events: readonly HarnessEvent[]) =>
  events.filter((event) => event.type === "attention-resolved")

const replay = (from: readonly string[]) => {
  const calls = newCalls()
  return settled(from.flatMap((line) => rolloutEvents(line, session, calls)))
}

// A code-mode script's call, and its output.
const script = (input: string, at = "2026-12-13T10:00:00Z") =>
  JSON.stringify({
    timestamp: at,
    type: "response_item",
    payload: { type: "custom_tool_call", call_id: "call_s", name: "exec", input },
  })
const output = (text: string, at = "2026-12-13T10:00:05Z") =>
  JSON.stringify({
    timestamp: at,
    type: "response_item",
    payload: {
      type: "custom_tool_call_output",
      call_id: "call_s",
      output: [{ type: "input_text", text }],
    },
  })
// A `wait` on a yielded script's cell, and its output.
const wait = (call: string, cell: string) =>
  JSON.stringify({
    timestamp: "2026-12-13T10:00:06Z",
    type: "response_item",
    payload: {
      type: "function_call",
      name: "wait",
      call_id: call,
      arguments: JSON.stringify({ cell_id: cell, yield_time_ms: 1000 }),
    },
  })
const waited = (call: string, text: string) =>
  JSON.stringify({
    timestamp: "2026-12-13T10:00:07Z",
    type: "response_item",
    payload: { type: "function_call_output", call_id: call, output: text },
  })
const rejection =
  'exec_command failed: CreateProcess { message: "Rejected(\\"This action was rejected due to unacceptable risk.\\")" }'

describe("a command Codex's approval reviewer rejected, as captured", () => {
  for (const mode of ["tool", "code"] as const) {
    it(`settles the request it asked about, denied, in ${mode} mode`, () => {
      const scenario = probe.scenarios[mode]
      // No hook and no item said so: the request was left waiting.
      expect(scenario.hooks.map(({ event }) => event)).not.toContain("PostToolUse")
      expect(scenario.novadeckSawBefore.activity.attention.pending).toBe(1)
      expect(replay(lines(scenario.rollout))).toEqual([
        {
          type: "attention-resolved",
          agent: "codex",
          ...session,
          startedAt: Date.parse("2026-12-13T10:00:02Z"),
          requestId: asked(scenario),
          actor: null,
          toolName: "Bash",
          loose: false,
          outcome: "denied",
        },
      ])
    })
  }

  it("settles a subagent's own, from its own rollout", () => {
    const { subagent } = probe.scenarios
    const { payload } = subagent.hooks.find(({ event }) => event === "PermissionRequest")!
    const actor = String(payload.agent_id)
    const calls = newCalls()
    const events = lines(subagent.rollout).flatMap((line) =>
      subagentEvents(line, session, actor, 0, calls),
    )
    expect(settled(events)).toEqual([
      expect.objectContaining({
        requestId: asked(subagent),
        actor,
        loose: false,
        outcome: "denied",
      }),
    ])
    // Not the root's: its rollout's records are no request of the root's.
    expect(replay(lines(subagent.rollout))).not.toContainEqual(
      expect.objectContaining({ requestId: asked(subagent) }),
    )
  })

  it("settles a yielded script's, from the output of the wait on its cell", () => {
    const { yielded } = probe.scenarios
    const [call, yielding, waitCall, waitOutput] = lines(yielded.rollout)
    expect(replay([call!, yielding!])).toEqual([])
    expect(replay([call!, yielding!, waitCall!, waitOutput!])).toEqual([
      expect.objectContaining({ requestId: asked(yielded), loose: false, outcome: "denied" }),
    ])
  })

  it("reads only the output of a call it saw, once", () => {
    const [, , answer] = lines(probe.scenarios.tool.rollout)
    expect(replay([answer!])).toEqual([])
    const [call, , out] = lines(probe.scenarios.code.rollout)
    expect(replay([call!, out!, out!])).toHaveLength(1)
  })

  it("ignores a subagent's call from before its turn started", () => {
    const at = Date.parse("2026-12-13T10:00:00Z")
    const calls = newCalls()
    const events = lines(probe.scenarios.tool.rollout, at).flatMap((line) =>
      subagentEvents(line, session, "a1", at + 1000, calls),
    )
    expect(settled(events)).toEqual([])
  })
})

describe("a code-mode script's rejected commands", () => {
  it("settles each command it writes out, as none waits on the person once it ended", () => {
    const events = replay([
      script(
        'text(await Promise.allSettled([tools.exec_command({cmd:"gh pr checks 44"}), tools.exec_command({cmd:"gh pr checks 46"})]))',
      ),
      output(
        `[{"status":"fulfilled"},{"status":"rejected","reason":${JSON.stringify(rejection)}}]`,
      ),
    ])
    expect(events).toEqual([
      expect.objectContaining({ requestId: hookId("gh pr checks 44"), loose: false }),
      expect.objectContaining({ requestId: hookId("gh pr checks 46"), loose: false }),
    ])
  })

  it("settles the oldest Bash requests since it started for commands it builds as it runs", () => {
    const events = replay([
      script(
        "text(await Promise.allSettled([44,46].map(n=>tools.exec_command({cmd:`gh pr checks ${n}`}))))",
      ),
      output(`${JSON.stringify(rejection)} ${JSON.stringify(rejection)}`),
    ])
    expect(events).toEqual([
      expect.objectContaining({ loose: true, since: Date.parse("2026-12-13T09:59:59Z") }),
      expect.objectContaining({ loose: true, since: Date.parse("2026-12-13T09:59:59Z") }),
    ])
    expect(new Set(events.map((event) => "requestId" in event && event.requestId)).size).toBe(2)
  })

  it("settles nothing for a script whose commands all ran", () => {
    expect(
      replay([
        script('text(await tools.exec_command({cmd:"ls"}))'),
        output("Script completed\nOutput:\n"),
      ]),
    ).toEqual([])
  })

  it("settles a command a PermissionRequest hook denied, which its answer settled already", () => {
    const events = replay([
      script('text(await tools.exec_command({cmd:"ls"}))'),
      output(
        'Script error:\nexec_command failed: CreateProcess { message: "Rejected(\\"The chat said: not today\\")" }',
      ),
    ])
    expect(events).toEqual([expect.objectContaining({ requestId: hookId("ls") })])
  })

  it("settles nothing while it runs on yielded, and its commands once a wait sees it end", () => {
    const source = 'await tools.exec_command({cmd:"a"}); await tools.exec_command({cmd:"b"})'
    const calls = newCalls()
    const read = (line: string) => settled(rolloutEvents(line, session, calls))
    expect(read(script(source))).toEqual([])
    // `a` was rejected, and `b` still waits on its approval as the script yields.
    expect(read(output(`Script running with cell ID 7\nOutput:\n${rejection}`))).toEqual([])
    expect(read(wait("call_w1", "7"))).toEqual([])
    expect(read(waited("call_w1", "Script running with cell ID 7\nOutput:\n"))).toEqual([])
    expect(read(wait("call_w2", "7"))).toEqual([])
    expect(read(waited("call_w2", "Script completed\nOutput:\n"))).toEqual([
      expect.objectContaining({ requestId: hookId("a"), loose: false }),
      expect.objectContaining({ requestId: hookId("b"), loose: false }),
    ])
    // Its cell is followed no longer.
    expect(read(waited("call_w2", "Script completed\nOutput:\n"))).toEqual([])
  })

  it("counts a rejection a wait's output tells, after the script yielded", () => {
    const events = replay([
      script("await tools.exec_command({cmd:`git push ${remote}`})"),
      output("Script running with cell ID 9\nOutput:\n"),
      wait("call_w", "9"),
      waited("call_w", `Script failed\nOutput:\nScript error:\n${rejection}`),
    ])
    expect(events).toEqual([expect.objectContaining({ loose: true })])
  })

  it("leaves a wait on a cell it never saw yield alone", () => {
    expect(replay([wait("call_w", "3"), waited("call_w", `Script failed\n${rejection}`)])).toEqual(
      [],
    )
  })

  it("takes no command's printed text that quotes a rejection for one", () => {
    expect(
      replay([
        script('text(await tools.exec_command({cmd:"cat fixture.json"}))'),
        output(`Script completed\nOutput:\n${JSON.stringify(JSON.stringify(rejection))}`),
      ]),
    ).toEqual([])
  })
})

describe("a patch Codex's approval reviewer rejected, as captured", () => {
  it("settles its apply_patch request by the patch its shell's heredoc holds", () => {
    const scenario = probe.scenarios["patch-tool"]
    expect(scenario.novadeckSawBefore.activity.attention.pending).toBe(1)
    expect(replay(lines(scenario.rollout))).toEqual([
      expect.objectContaining({
        requestId: asked(scenario),
        actor: null,
        toolName: "apply_patch",
        loose: false,
        outcome: "denied",
      }),
    ])
  })

  it("settles the actor's oldest apply_patch request for a script's, whose call it can't name", () => {
    const scenario = probe.scenarios["patch-code"]
    expect(replay(lines(scenario.rollout))).toEqual([
      expect.objectContaining({ actor: null, toolName: "apply_patch", loose: true }),
    ])
  })

  it("settles a subagent's from its own rollout", () => {
    const calls = newCalls()
    const events = lines(probe.scenarios["patch-tool"].rollout).flatMap((line) =>
      subagentEvents(line, session, "a1", 0, calls),
    )
    expect(settled(events)).toEqual([
      expect.objectContaining({ actor: "a1", toolName: "apply_patch", loose: false }),
    ])
  })

  it("leaves a patch that applied, or still waits, alone", () => {
    const [call, item] = lines(probe.scenarios["patch-tool"].rollout)
    for (const status of ["completed", "inProgress"]) {
      const record = JSON.parse(item!) as Record
      const changed = { ...record.payload, item: { ...(record.payload.item as object), status } }
      expect(replay([call!, JSON.stringify({ ...record, payload: changed })])).toEqual([])
    }
  })
})

describe("a shell_command's rejection", () => {
  it("settles its request by the command its call names", () => {
    const call = (type: string, fields: { readonly [key: string]: unknown }) =>
      JSON.stringify({
        timestamp: "2026-12-13T10:00:00Z",
        type: "response_item",
        payload: { type, call_id: "call_c", ...fields },
      })
    expect(
      replay([
        call("function_call", {
          name: "shell_command",
          arguments: JSON.stringify({ command: "git push" }),
        }),
        call("function_call_output", {
          output: rejection.replace("exec_command", "shell_command"),
        }),
      ]),
    ).toEqual([expect.objectContaining({ requestId: hookId("git push"), loose: false })])
  })
})

describe("the commands a script writes out", () => {
  it("reads each kind of string literal, with its escapes", () => {
    expect(
      scriptCommands(
        [
          `tools.exec_command({cmd:"echo \\"hi\\"\\n", workdir:"/w"})`,
          `tools.exec_command({cmd:'it\\'s "here"'})`,
          "tools.exec_command({ cmd: `a\\`b` })",
          `tools.exec_command({"cmd":"quoted key"})`,
        ].join(";"),
      ),
    ).toEqual(['echo "hi"\n', `it's "here"`, "a`b", "quoted key"])
    expect(
      scriptCommands(
        [
          String.raw`tools.exec_command({cmd:'\\\''})`,
          String.raw`tools.exec_command({cmd:"\x41B\u{43}\'"})`,
          "tools.exec_command({cmd:`one \\\ntwo $HOME`})",
        ].join(";"),
      ),
    ).toEqual(["\\'", "ABC'", "one two $HOME"])
  })

  it("leaves out a command built as it runs, and names one written twice once", () => {
    expect(
      scriptCommands(
        'tools.exec_command({cmd:`ls ${dir}`}); tools.exec_command({cmd}); tools.exec_command({cmd:"ls"}); tools.exec_command({cmd:"ls"})',
      ),
    ).toEqual(["ls"])
  })

  it("leaves out what only looks like one: a commented-out line, a string, a sum", () => {
    expect(
      scriptCommands(
        [
          '// tools.exec_command({cmd: "commented out"})',
          'const s = "cmd: \\"fake\\""',
          'tools.exec_command({cmd:"a" + " b"})',
          'tools.exec_command({workdir:"/w", cmd:"real"})',
        ].join("\n"),
      ),
    ).toEqual(["real"])
  })
})

// The request a root PermissionRequest for this command asks.
const hookId = (command: string) => {
  const [request] = hook("PermissionRequest", { tool_name: "Bash", tool_input: { command } })
  return request?.type === "attention-requested" ? request.requestId : undefined
}

describe("input sent to a running command, as captured", () => {
  const { scenarios } = loadProbe(import.meta.dirname, "reviewed-calls.probe.json") as {
    scenarios: { [name: string]: Pick<Scenario, "hooks" | "rollout"> }
  }
  const requested = ({ hooks }: Pick<Scenario, "hooks">) => {
    const { payload } = hooks.find(
      ({ event, payload: { tool_name: tool } }) =>
        event === "PermissionRequest" && tool === "write_stdin",
    )!
    const [request] = hook("PermissionRequest", { ...payload, session_id: "s" })
    return request?.type === "attention-requested" ? request.requestId : undefined
  }
  const inputs = (events: readonly HarnessEvent[]) =>
    settled(events).filter((event) => "toolName" in event && event.toolName === "write_stdin")

  for (const [name, outcome] of [
    ["stdin-tool-allow", "settled"],
    ["stdin-tool-deny", "denied"],
    // The person's own yes tells no more than the reviewer's.
    ["stdin-tool-person", "settled"],
  ] as const)
    it(`settles its request by its call's output (${name})`, () => {
      const scenario = scenarios[name]!
      // No hook said it was decided: the request was left waiting until the turn's end.
      expect(
        scenario.hooks.filter(({ event }) => event === "PostToolUse").map(({ payload }) => payload),
      ).toEqual([])
      expect(inputs(replay(lines(scenario.rollout)))).toEqual([
        expect.objectContaining({ requestId: requested(scenario), loose: false, outcome }),
      ])
    })

  for (const name of ["stdin-code-allow", "stdin-code-deny", "stdin-code-person"])
    it(`settles each a script asked once the script ends (${name})`, () => {
      const at = Date.parse("2026-12-15T10:00:00Z")
      const events = replay(lines(scenarios[name]!.rollout, at))
      expect(inputs(events)).toEqual([
        expect.objectContaining({ loose: true, every: true, since: at - 1000 }),
      ])
    })

  it("waits for a yielded script to end, and reads one that runs a stored helper", () => {
    const helper = script('await eval(load("send"))("y")')
    expect(inputs(replay([helper, output("Script completed\nOutput:\n")]))).toHaveLength(1)
    const going = [helper, output("Script running with cell ID 3\nOutput:\n"), wait("w", "3")]
    expect(inputs(replay(going))).toEqual([])
    expect(inputs(replay([...going, waited("w", "Script completed\nOutput:\n")]))).toHaveLength(1)
  })

  it("settles those of scripts side by side once the last ends, from when the first was called", () => {
    // Which of them asked can't be told, so none is settled while one may still wait.
    const side = (call: string, at: string) =>
      script("tools.write_stdin({})", at).replace("call_s", call)
    const ends = (call: string, text: string) => output(text).replace("call_s", call)
    const both = [
      side("call_a", "2026-12-13T10:00:00Z"),
      ends("call_a", "Script running with cell ID 3\nOutput:\n"),
      side("call_b", "2026-12-13T10:00:03Z"),
      ends("call_b", "Script running with cell ID 4\nOutput:\n"),
      wait("w1", "3"),
      waited("w1", "Script completed\nOutput:\n"),
    ]
    expect(inputs(replay(both))).toEqual([])
    expect(
      inputs(replay([...both, wait("w2", "4"), waited("w2", "Script completed\nOutput:\n")])),
    ).toEqual([expect.objectContaining({ every: true, since: Date.parse("2026-12-13T09:59:59Z") })])
    // One of an earlier turn, never waited on again, holds up none of the next turn's.
    const started = JSON.stringify({
      timestamp: "2026-12-13T10:01:00Z",
      type: "event_msg",
      payload: { type: "task_started" },
    })
    const next = [side("call_c", "2026-12-13T10:01:01Z"), ends("call_c", "Script completed\n")]
    expect(inputs(replay([...both, started, ...next]))).toHaveLength(1)
  })

  it("settles the same input sent twice side by side with the last of them", () => {
    const sends = (call: string) =>
      JSON.stringify({
        timestamp: "2026-12-13T10:00:00Z",
        type: "response_item",
        payload: {
          type: "function_call",
          name: "write_stdin",
          call_id: call,
          arguments: JSON.stringify({ session_id: 7, chars: "y\n" }),
        },
      })
    const first = [sends("c1"), sends("c2"), waited("c1", "Process running")]
    expect(inputs(replay(first))).toEqual([])
    expect(inputs(replay([...first, waited("c2", "Process running")]))).toHaveLength(1)
  })

  it("says nothing of a script that sends none", () => {
    expect(
      inputs(
        replay([
          script('text(await tools.exec_command({cmd:"ls"}))'),
          output("Script completed\nOutput:\n"),
        ]),
      ),
    ).toEqual([])
  })
})

import { type ChildProcess, spawn } from "node:child_process"
import { once } from "node:events"
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { type Report } from "@novadeck/harness-core/report"
import { dialogTextLimits } from "@novadeck/protocol"
import { relayPath } from "@novadeck/relay"

import { agents, harnesses } from "../harnesses/registry.js"
import { describe, expect, it as base } from "../test.js"
import { hostless, ownHome } from "../testing/host.js"
import { hookVariables, prune, relayHook, windowsWords } from "./hook.js"
import { installShellFiles } from "./install.js"
import { listenForReports, unanswered, unheard, type Ack, type HookAnswer } from "./reports.js"
import { gatedRelayConfig, relayConfig } from "./scripts.js"

type Fixture = {
  endpoint: string
  reports: Report[]
  /** When the runner took each report, in epoch milliseconds. */
  received: number[]
  /** The deadline each ask came with, by its report's event. */
  deadlines: { event: string; seq: number; deadline: number }[]
  /** What the runner answers an ask with; unheard unless a test says otherwise. */
  answer: { current: HookAnswer }
  acks: Ack[]
  /** Runs the hook as an agent would for `event`, and resolves with what it printed. */
  run: (agent: string, payload: unknown, env: NodeJS.ProcessEnv, event: string) => Promise<string>
  /** Runs the hook as an agent would for `event`, and resolves once it exits. */
  hook: (
    agent: string,
    payload: unknown,
    env?: NodeJS.ProcessEnv,
    event?: string,
  ) => Promise<number | null>
}

// The relay's configuration, as the runner writes it beside the relay.
const relayConfigFile = join(mkdtempSync(join(tmpdir(), "novadeck-relay-config-")), "relay.json")
writeFileSync(relayConfigFile, JSON.stringify(relayConfig))
// …and while the shipping gate is on.
const gatedConfigFile = join(mkdtempSync(join(tmpdir(), "novadeck-relay-gated-")), "relay.json")
writeFileSync(gatedConfigFile, JSON.stringify(gatedRelayConfig))

const terminalId = "00000000-0000-4000-8000-000000000001"
// Shaped like a runner's token: 48 hex digits.
const token = "0123456789abcdef".repeat(3)
const session = "11111111-2222-4333-8444-555555555555"

const it = base.extend<{ fixture: Fixture }>({
  fixture: async ({ resources }, use) => {
    const reports: Report[] = []
    const received: number[] = []
    const deadlines: Fixture["deadlines"] = []
    const answer = { current: unheard }
    const acks: Ack[] = []
    const listening = await listenForReports({
      report: (report) => {
        reports.push(report)
        received.push(Date.now())
      },
      ask: (report, deadline) => {
        reports.push(report)
        deadlines.push({ event: report.event, seq: report.seq, deadline })
        return Promise.resolve(answer.current)
      },
      ack: (ack) => acks.push(ack),
      call: () => Promise.resolve(unanswered),
      tools: () => {},
      // The shipping gate answers opencode's PreToolUse here, as it does while it is on.
      gating: (agent, event) => (agent === "opencode" || agent === "pi") && event === "PreToolUse",
    })
    resources.defer(() => listening.close())
    const hook: Fixture["hook"] = (agent, payload, env = {}, event) =>
      new Promise((resolve) => {
        const child = spawn(
          relayPath,
          ["hook", "--config", relayConfigFile, agent, ...(event ? [event] : [])],
          {
            env: hostless({
              NOVADECK_TERMINAL_ID: terminalId,
              NOVADECK_REPORT: listening.endpoint,
              NOVADECK_REPORT_TOKEN: token,
              CURSOR_VERSION: "",
              CODEX_THREAD_ID: "",
              ...env,
            }),
            stdio: ["pipe", "pipe", "inherit"],
          },
        )
        let printed = ""
        child.stdout.on("data", (data: Buffer) => (printed += data.toString()))
        void finished(child).then((code) => {
          // Claude Code shows some hooks' output to the model; Antigravity reads it as JSON,
          // and denies a tool whose PreToolUse answer does not say "ask".
          const quiet = event === "PreToolUse" ? '{"decision":"ask"}\n' : "{}\n"
          resolve(printed === (agent === "agy" ? quiet : "") ? code : -1)
        })
        child.stdin.end(typeof payload === "string" ? payload : JSON.stringify(payload))
      })
    const run: Fixture["run"] = (agent, payload, env, event) =>
      new Promise((resolve) => {
        const child = spawn(relayPath, ["hook", "--config", relayConfigFile, agent, event], {
          env: hostless({
            NOVADECK_TERMINAL_ID: terminalId,
            NOVADECK_REPORT: listening.endpoint,
            NOVADECK_REPORT_TOKEN: token,
            ...env,
          }),
          stdio: ["pipe", "pipe", "inherit"],
        })
        let printed = ""
        child.stdout.on("data", (data: Buffer) => (printed += data.toString()))
        void finished(child).then(() => resolve(printed))
        child.stdin.end(JSON.stringify(payload))
      })
    await use({
      endpoint: listening.endpoint,
      reports,
      received,
      deadlines,
      answer,
      acks,
      hook,
      run,
    })
  },
})

// Runs the hook launcher as an agent's hook command does, cmd running it on Windows, and
// resolves what it printed.
const launched = (launcher: string, args: readonly string[], env: NodeJS.ProcessEnv) =>
  new Promise<string>((resolve) => {
    const [command, given] =
      process.platform === "win32"
        ? [process.env.COMSPEC || "cmd.exe", ["/d", "/c", launcher, ...args]]
        : [launcher, args]
    const child = spawn(command, given, {
      env: hostless(env),
      stdio: ["pipe", "pipe", "inherit"],
    })
    let printed = ""
    child.stdout.on("data", (data: Buffer) => (printed += data.toString()))
    void finished(child).then(() => resolve(printed))
    // cmd's own answer reads none of it.
    child.stdin.on("error", () => {})
    child.stdin.end(JSON.stringify({ conversationId: session }))
  })

/**
 * The child's exit code once it has exited and its output has ended: an exit may come
 * before the last of what it printed has been read, as it can on a busy machine.
 */
const finished = async (child: ChildProcess): Promise<number | null> => {
  const [[code]] = await Promise.all([
    once(child, "exit") as Promise<[number | null]>,
    child.stdout ? once(child.stdout, "end") : Promise.resolve(),
  ])
  return code
}

const start = (fields: object = {}) => ({
  hook_event_name: "SessionStart",
  source: "startup",
  session_id: session,
  cwd: "/work",
  ...fields,
})

describe("agent hook", () => {
  it("forwards its event and the agent's payload to its terminal, with its token", async ({
    fixture,
  }) => {
    expect(await fixture.hook("claude", start(), {}, "SessionStart")).toBe(0)
    // The words of the agent process that ran it, if one of its ancestors is (`launch`), are
    // whatever this machine's are, and so is when it started (`processStart`).
    expect(
      fixture.reports.map((report) => ({ ...report, launch: undefined, processStart: undefined })),
    ).toEqual([
      {
        terminalId,
        token,
        agent: "claude",
        event: "SessionStart",
        seq: expect.any(Number),
        instance: expect.toSatisfy((value) => value === null || /^\d+$/.test(String(value))),
        env: { cursor: false },
        payload: start(),
      },
    ])
  })

  it("takes the event from the payload when its command names none", async ({ fixture }) => {
    await fixture.hook("claude", start({ hook_event_name: "Stop" }))
    expect(fixture.reports[0]?.event).toBe("Stop")
  })

  it("names the Claude Code process that ran it", async ({ fixture }) => {
    await fixture.hook("claude", start(), { CLAUDE_PID: "4242" }, "SessionStart")
    expect(fixture.reports[0]?.instance).toBe("4242")
  })

  // Linux and macOS tell a process's name and parent; Windows doesn't.
  it.runIf(process.platform === "linux" || process.platform === "darwin")(
    "names the nearest ancestor with its agent's name, as started through a symlink",
    async ({ fixture, resources }) => {
      // bash, by a symlink named codex, running the hook as Codex runs its hooks, as a
      // package manager installs a program by a symlink to the file it runs. bash stays the
      // hook's parent, as the command goes on after it.
      const directory = mkdtempSync(join(tmpdir(), "novadeck-codex-"))
      resources.defer(() => rmSync(directory, { recursive: true, force: true }))
      const codex = join(directory, "codex")
      symlinkSync("/bin/bash", codex)
      const pid = await new Promise<number | undefined>((resolve) => {
        const child = spawn(
          codex,
          ["-c", `"${relayPath}" hook --config '${relayConfigFile}' codex SessionStart; true`],
          {
            env: hostless({
              CLAUDE_PID: "",
              NOVADECK_TERMINAL_ID: terminalId,
              NOVADECK_REPORT: fixture.endpoint,
              NOVADECK_REPORT_TOKEN: token,
            }),
            stdio: ["pipe", "ignore", "inherit"],
          },
        )
        child.stdin.end(JSON.stringify(start()))
        child.on("exit", () => resolve(child.pid))
      })
      await expect.poll(() => fixture.reports[0]?.instance).toBe(String(pid))
    },
  )

  // A copy of cmd named agy stands in for Antigravity, and runs the hook in a cmd of its
  // own, as Antigravity runs its hooks: the shell the agent started for it.
  it.runIf(process.platform === "win32")(
    "names its agent's process on Windows, and when the agent started the hook's shell",
    async ({ fixture, resources }) => {
      const directory = mkdtempSync(join(tmpdir(), "novadeck-agy-"))
      resources.defer(() =>
        rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }),
      )
      const agy = join(directory, "agy.exe")
      copyFileSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cmd.exe"), agy)
      const before = Date.now()
      const pid = await new Promise<number | undefined>((resolve) => {
        const child = spawn(
          agy,
          [
            "/d",
            "/c",
            `cmd /d /c ""${relayPath}" hook --config "${relayConfigFile}" agy PreInvocation"`,
          ],
          {
            env: hostless({
              CLAUDE_PID: "",
              NOVADECK_TERMINAL_ID: terminalId,
              NOVADECK_REPORT: fixture.endpoint,
              NOVADECK_REPORT_TOKEN: token,
            }),
            stdio: ["pipe", "ignore", "inherit"],
            windowsVerbatimArguments: true,
          },
        )
        child.stdin.end(JSON.stringify(start()))
        child.on("exit", () => resolve(child.pid))
      })
      await expect.poll(() => fixture.reports[0]?.instance).toBe(String(pid))
      const { seq, firedAt } = fixture.reports[0]!
      expect(firedAt).toBeDefined()
      expect(firedAt!).toBeLessThanOrEqual(seq)
      // The inner cmd started after its agy did, which the test started.
      expect(firedAt!).toBeGreaterThanOrEqual(before - 50)
    },
  )

  it("forwards only what tells nested agents apart of its environment", async ({ fixture }) => {
    await fixture.hook(
      "codex",
      start(),
      { CURSOR_VERSION: "1.0", CODEX_THREAD_ID: "t" },
      "SessionStart",
    )
    expect(fixture.reports[0]?.env).toEqual({ cursor: true, codexThread: "t" })
  })

  it("cuts long text short, so a report stays small", async ({ fixture }) => {
    await fixture.hook("claude", start({ prompt: "x".repeat(10_000) }), {}, "UserPromptSubmit")
    expect(String(fixture.reports[0]?.payload.prompt)).toHaveLength(4096)
  })

  it("reports when it started, in wall-clock milliseconds", async ({ fixture }) => {
    const began = Date.now()
    await fixture.hook("claude", start(), {}, "SessionStart")
    const [report] = fixture.reports
    // The relay's clock and Node's agree within a few milliseconds, not to the fraction.
    expect(report!.seq).toBeGreaterThan(began - 50)
    expect(report!.seq).toBeLessThan(fixture.received[0]! + 50)
  })

  it("orders reports by when each hook started", async ({ fixture }) => {
    await fixture.hook("claude", start(), {}, "SessionStart")
    await fixture.hook("claude", start({ source: "clear" }), {}, "SessionStart")
    const [first, second] = fixture.reports
    expect(second!.seq).toBeGreaterThan(first!.seq)
  })

  it("exits quietly outside Novadeck's terminals and on anything malformed", async ({
    fixture,
  }) => {
    expect(await fixture.hook("claude", start(), { NOVADECK_TERMINAL_ID: "" })).toBe(0)
    expect(await fixture.hook("claude", "not json")).toBe(0)
    expect(await fixture.hook("claude", "42")).toBe(0)
    expect(await fixture.hook("gemini", start())).toBe(0)
    expect(fixture.reports).toEqual([])
  })

  it("reads its agent's whole payload even outside Novadeck, so the agent can write it", async () => {
    const written = await new Promise<Error | undefined>((resolve) => {
      const child = spawn(relayPath, ["hook", "--config", relayConfigFile, "claude", "Stop"], {
        env: { PATH: process.env.PATH },
        stdio: ["pipe", "ignore", "inherit"],
      })
      let failed: Error | undefined
      child.stdin.on("error", (error) => (failed = error))
      child.on("exit", () => resolve(failed))
      child.stdin.end(
        JSON.stringify({
          hook_event_name: "Stop",
          padding: "x".repeat(500_000),
        }),
      )
    })
    expect(written).toBeUndefined()
  })

  it("waits for an unanswering runner, through its launcher, only as long as the hook may", async ({
    resources,
  }) => {
    // A runner that takes the hook and never answers; reading on, so it hears the hook go.
    const directory = mkdtempSync(join(tmpdir(), "novadeck-silent-"))
    resources.defer(() => rmSync(directory, { recursive: true, force: true }))
    // As the runner's endpoint: a named pipe on Windows, a socket elsewhere.
    const endpoint =
      process.platform === "win32"
        ? `\\\\.\\pipe\\novadeck-silent-${process.pid}-${Date.now()}`
        : join(directory, "reports.sock")
    const silent = createServer((socket) => socket.resume())
    await new Promise<void>((resolve) => silent.listen(endpoint, resolve))
    resources.defer(() => new Promise<void>((resolve) => silent.close(() => resolve())))
    // The launcher as agents run it, which tells the relay which hooks ask.
    const { launcher } = await installShellFiles(join(directory, "shell"), ownHome(directory))
    const took = async (event: string) => {
      const began = performance.now()
      await launched(launcher, ["agy", event], {
        NOVADECK_TERMINAL_ID: terminalId,
        NOVADECK_REPORT: endpoint,
        NOVADECK_REPORT_TOKEN: token,
      })
      return performance.now() - began
    }
    // Two seconds to report, as the runner answers a report at once.
    const reported = await took("PostToolUse")
    expect(reported).toBeGreaterThan(1_500)
    expect(reported).toBeLessThan(3_500)
    // An ask has longer, for the runner to lease and answer by its deadline.
    expect(await took("Stop")).toBeGreaterThan(3_500)
  }, 30_000)

  it("still answers Antigravity through its launcher when its relay is missing", async ({
    resources,
  }) => {
    const directory = mkdtempSync(join(tmpdir(), "novadeck-norelay-"))
    resources.defer(() => rmSync(directory, { recursive: true, force: true }))
    const paths = await installShellFiles(join(directory, "shell"), ownHome(directory))
    rmSync(paths.relay)
    const env = {
      NOVADECK_TERMINAL_ID: terminalId,
      NOVADECK_REPORT: "gone",
      NOVADECK_REPORT_TOKEN: token,
    }
    // Nothing, not `{}`, which denies a tool: it leaves the call to the person's policy.
    expect((await launched(paths.launcher, ["agy", "PreToolUse"], env)).trim()).toBe("")
    expect((await launched(paths.launcher, ["agy", "Stop"], env)).trim()).toBe("{}")
    expect(await launched(paths.launcher, ["claude", "Stop"], env)).toBe("")
  })

  it("still answers Antigravity through its launcher when what the relay reads is missing", async ({
    resources,
  }) => {
    const directory = mkdtempSync(join(tmpdir(), "novadeck-noconfig-"))
    resources.defer(() => rmSync(directory, { recursive: true, force: true }))
    const paths = await installShellFiles(join(directory, "shell"), ownHome(directory))
    rmSync(paths.relayConfig)
    const env = {
      NOVADECK_TERMINAL_ID: terminalId,
      NOVADECK_REPORT: "gone",
      NOVADECK_REPORT_TOKEN: token,
    }
    // Nothing, not `{}`, which denies a tool: it leaves the call to the person's policy.
    expect((await launched(paths.launcher, ["agy", "PreToolUse"], env)).trim()).toBe("")
  })

  it("gives up within its limit when its agent never closes its input", async ({ fixture }) => {
    const began = performance.now()
    const printed = await new Promise<string>((resolve) => {
      const child = spawn(relayPath, ["hook", "--config", relayConfigFile, "agy", "PreToolUse"], {
        env: hostless({
          NOVADECK_TERMINAL_ID: terminalId,
          NOVADECK_REPORT: fixture.endpoint,
          NOVADECK_REPORT_TOKEN: token,
        }),
        stdio: ["pipe", "pipe", "inherit"],
      })
      let out = ""
      child.stdout.on("data", (data: Buffer) => (out += data.toString()))
      void finished(child).then(() => resolve(out))
      child.stdin.write("{")
    })
    expect(printed).toBe('{"decision":"ask"}\n')
    expect(performance.now() - began).toBeLessThan(8_000)
    expect(fixture.reports).toEqual([])
  }, 15_000)

  it("answers Antigravity with JSON, letting its policy decide on tools", async ({ fixture }) => {
    const payload = {
      conversationId: session,
      workspacePaths: ["/work"],
      modelName: "auto",
    }
    expect(await fixture.hook("agy", payload, {}, "PreInvocation")).toBe(0)
    expect(await fixture.hook("agy", payload, {}, "PreToolUse")).toBe(0)
    expect(await fixture.hook("agy", payload, { NOVADECK_TERMINAL_ID: "" }, "PreToolUse")).toBe(0)
    expect(fixture.reports.map(({ event }) => event)).toEqual(["PreInvocation", "PreToolUse"])
  })

  // Each runs in Git Bash on Windows, as Claude Code runs a status line there.
  it("shows the person's own Claude Code status line after forwarding its snapshot", async ({
    fixture,
  }) => {
    const home = mkdtempSync(join(tmpdir(), "novadeck-claude-home-"))
    writeFileSync(
      join(home, "settings.json"),
      JSON.stringify({
        statusLine: { type: "command", command: "cat >/dev/null; echo mine" },
      }),
    )
    const printed = await fixture.run(
      "claude",
      { session_id: session, cwd: home, rate_limits: {} },
      { CLAUDE_CONFIG_DIR: home },
      "StatusLine",
    )
    rmSync(home, { recursive: true, force: true })
    expect(printed.trim()).toBe("mine")
    expect(fixture.reports.map(({ event }) => event)).toEqual(["StatusLine"])
  })

  it("cuts off a status line that takes too long, keeping what it printed", async ({ fixture }) => {
    const home = mkdtempSync(join(tmpdir(), "novadeck-claude-home-"))
    const pidFile = join(home, "pid")
    writeFileSync(
      join(home, "settings.json"),
      JSON.stringify({
        statusLine: {
          type: "command",
          // Git Bash's pids are its own; Windows' is in /proc.
          command:
            process.platform === "win32"
              ? `echo partial; sleep 30 & cat /proc/$!/winpid > '${pidFile}'; wait`
              : `echo partial; echo $$ > '${pidFile}'; exec sleep 30`,
        },
      }),
    )
    const started = performance.now()
    const printed = await fixture.run(
      "claude",
      { session_id: session, cwd: home },
      { CLAUDE_CONFIG_DIR: home },
      "StatusLine",
    )
    expect(performance.now() - started).toBeLessThan(8_000)
    expect(printed.trim()).toBe("partial")
    const pid = Number(readFileSync(pidFile, "utf8"))
    const alive = () => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }
    await expect.poll(alive, { timeout: 3_000 }).toBe(false)
    rmSync(home, { recursive: true, force: true })
  }, 15_000)

  it("cuts off a status line whose background process holds its output", async ({ fixture }) => {
    const home = mkdtempSync(join(tmpdir(), "novadeck-claude-home-"))
    writeFileSync(
      join(home, "settings.json"),
      JSON.stringify({
        statusLine: {
          type: "command",
          command: "cat >/dev/null; (sleep 30 &); echo bg",
        },
      }),
    )
    const printed = await fixture.run(
      "claude",
      { session_id: session, cwd: home },
      { CLAUDE_CONFIG_DIR: home },
      "StatusLine",
    )
    rmSync(home, { recursive: true, force: true })
    expect(printed.trim()).toBe("bg")
  }, 15_000)

  // A multiplexer can outlive Novadeck, its terminals still naming the runner gone.
  it.skipIf(process.platform === "win32")(
    "shows the person's own status line even when Novadeck can't be reached",
    async ({ fixture, resources }) => {
      const home = mkdtempSync(join(tmpdir(), "novadeck-claude-home-"))
      resources.defer(() => rmSync(home, { recursive: true, force: true }))
      writeFileSync(
        join(home, "settings.json"),
        JSON.stringify({
          statusLine: { type: "command", command: "cat >/dev/null; echo mine" },
        }),
      )
      const printed = await fixture.run(
        "claude",
        { session_id: session, cwd: home },
        {
          CLAUDE_CONFIG_DIR: home,
          NOVADECK_REPORT: join(tmpdir(), "novadeck-missing", "reports.sock"),
        },
        "StatusLine",
      )
      expect(printed.trim()).toBe("mine")
    },
  )

  it("shows no status line of its own when the person has none", async ({ fixture }) => {
    const home = mkdtempSync(join(tmpdir(), "novadeck-claude-home-"))
    const printed = await fixture.run(
      "claude",
      { session_id: session, cwd: home },
      { CLAUDE_CONFIG_DIR: home },
      "StatusLine",
    )
    rmSync(home, { recursive: true, force: true })
    expect(printed).toBe("")
  })

  it("gives up without blocking the agent when Novadeck is gone", async ({ fixture }) => {
    const code = await fixture.hook("claude", start(), {
      NOVADECK_REPORT: join(tmpdir(), "novadeck-missing", "reports.sock"),
    })
    expect(code).toBe(0)
  })
})

describe("agent hook asking", () => {
  const lease = "abcdefghijklmnopqrstuvwx"

  it("asks at a Stop, prints the runner's answer, then acknowledges its lease", async ({
    fixture,
  }) => {
    const stdout = `${JSON.stringify({ decision: "block", reason: "<novadeck-messages/>" })}\n`
    fixture.answer.current = { leaseId: lease, stdout }
    const payload = { hook_event_name: "Stop", session_id: session }
    await expect(fixture.run("claude", payload, {}, "Stop")).resolves.toBe(stdout)
    await expect.poll(() => fixture.acks).toEqual([{ terminalId, token, leaseId: lease }])
    // Its deadline leaves time, after the runner's answer, to print it and acknowledge.
    const [asked] = fixture.deadlines
    expect(asked?.event).toBe("Stop")
    expect(asked!.deadline - asked!.seq).toBeGreaterThan(2_000)
    expect(asked!.deadline - asked!.seq).toBeLessThanOrEqual(4_000)
    expect(fixture.reports).toMatchObject([{ event: "Stop", payload }])
  })

  it("asks at each harness's prompt time, printing exactly what the runner says", async ({
    fixture,
  }) => {
    const inject = `${JSON.stringify({ injectSteps: [{ ephemeralMessage: "m" }] })}\n`
    fixture.answer.current = { leaseId: null, stdout: inject }
    await expect(
      fixture.run("agy", { conversationId: session, invocationNum: 0 }, {}, "PreInvocation"),
    ).resolves.toBe(inject)
    fixture.answer.current = { leaseId: null, stdout: "" }
    await expect(
      fixture.run("codex", { session_id: session, prompt: "hi" }, {}, "UserPromptSubmit"),
    ).resolves.toBe("")
    // Nothing leased, nothing to acknowledge.
    expect(fixture.acks).toEqual([])
    expect(fixture.deadlines.map(({ event }) => event)).toEqual([
      "PreInvocation",
      "UserPromptSubmit",
    ])
  })

  it("asks at a tool call too, in the short wait of a report, printing the runner's answer", async ({
    fixture,
  }) => {
    const stdout = `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: "<novadeck-messages/>",
      },
    })}\n`
    fixture.answer.current = { leaseId: lease, stdout }
    const payload = {
      hook_event_name: "PostToolUse",
      session_id: session,
      tool_name: "Bash",
    }
    await expect(fixture.run("claude", payload, {}, "PostToolUse")).resolves.toBe(stdout)
    await expect.poll(() => fixture.acks).toEqual([{ terminalId, token, leaseId: lease }])
    // A hook that runs after every tool never holds one up for an ask's 4 s.
    const [asked] = fixture.deadlines
    expect(asked?.event).toBe("PostToolUse")
    expect(asked!.deadline - asked!.seq).toBeLessThanOrEqual(2_000)
    expect(asked!.deadline - asked!.seq).toBeGreaterThan(1_000)
  })

  it("only reports the hooks that don't ask", async ({ fixture }) => {
    fixture.answer.current = { leaseId: lease, stdout: "x" }
    await expect(fixture.run("claude", start(), {}, "SessionStart")).resolves.toBe("")
    await expect(fixture.run("agy", { conversationId: session }, {}, "PostToolUse")).resolves.toBe(
      "{}\n",
    )
    expect(fixture.deadlines).toEqual([])
    expect(fixture.reports).toHaveLength(2)
  })

  it("prints what it would without Novadeck when the runner doesn't answer", async ({
    fixture,
  }) => {
    // Unheard: the runner failed, or was too slow.
    await expect(fixture.run("agy", { conversationId: session }, {}, "Stop")).resolves.toBe("{}\n")
    await expect(
      fixture.run("claude", { hook_event_name: "Stop", session_id: session }, {}, "Stop"),
    ).resolves.toBe("")
    // Novadeck gone: Antigravity still gets its JSON.
    await expect(
      fixture.run(
        "agy",
        { conversationId: session },
        { NOVADECK_REPORT: join(tmpdir(), "novadeck-missing.sock") },
        "Stop",
      ),
    ).resolves.toBe("{}\n")
    expect(fixture.acks).toEqual([])
  })
})

describe("opencode's hook with the shipping gate on", () => {
  // As the plugin runs it for a `bash` call: the runner's answer, or what the relay prints for none.
  const ran = (
    fixture: Fixture,
    command: string,
    env: NodeJS.ProcessEnv = {},
    config = gatedConfigFile,
    { agent = "opencode", tool = "bash" }: { agent?: string; tool?: string } = {},
  ) =>
    new Promise<string>((resolve) => {
      const child = spawn(relayPath, ["hook", "--config", config, agent, "PreToolUse"], {
        env: hostless({
          NOVADECK_TERMINAL_ID: terminalId,
          NOVADECK_REPORT: fixture.endpoint,
          NOVADECK_REPORT_TOKEN: token,
          ...env,
        }),
        stdio: ["pipe", "pipe", "inherit"],
      })
      let printed = ""
      child.stdout.on("data", (data: Buffer) => (printed += data.toString()))
      void finished(child).then(() => resolve(printed))
      child.stdin.end(
        JSON.stringify({
          hook_event_name: "PreToolUse",
          cwd: "/work",
          session_id: "ses_1",
          tool_name: tool,
          call_id: "toolu_1",
          tool_input: { command, description: "d" },
        }),
      )
    })
  const refusal = (printed: string) => JSON.parse(printed) as { decision: string; reason: string }

  it("asks the runner for a shell command's PreToolUse, with the whole raw command, and prints its answer", async ({
    fixture,
  }) => {
    const stdout = `${JSON.stringify({ decision: "deny", reason: "Novadeck: ask first." })}\n`
    fixture.answer.current = { leaseId: null, stdout }
    await expect(ran(fixture, "git push origin main")).resolves.toBe(stdout)
    const [asked] = fixture.deadlines
    expect(asked?.event).toBe("PreToolUse")
    expect(asked!.deadline - asked!.seq).toBeGreaterThan(2_000)
    expect(fixture.reports).toMatchObject([
      {
        agent: "opencode",
        event: "PreToolUse",
        payload: { tool_name: "bash", tool_input: { command: "git push origin main" } },
      },
    ])
  })

  it("acknowledges the lease of a permitted command's silent answer once the relay printed it", async ({
    fixture,
  }) => {
    // The permit is spent on this acknowledgement (opencode's default asks nothing).
    fixture.answer.current = { leaseId: "lease-1", stdout: "" }
    await expect(ran(fixture, "git push -f origin main")).resolves.toBe("")
    expect(fixture.acks.map((ack) => ack.leaseId)).toEqual(["lease-1"])
  })

  it("refuses what looks like shipping where the runner gave no answer, and nothing else", async ({
    fixture,
  }) => {
    // Unheard: the runner failed, or was too slow. opencode's default runs a command its hook
    // says nothing of, so every shipping shape is refused, not only the shim's two.
    for (const command of [
      "gh pr create --title t",
      "cd /w && gh pr merge 5 --squash",
      "git push origin main",
      "git push -f origin main",
      "gh pr edit 5 --base release",
      "gh release create v1",
    ])
      // eslint-disable-next-line no-await-in-loop -- One hook after another.
      expect(refusal(await ran(fixture, command)), command).toMatchObject({ decision: "deny" })
    await expect(ran(fixture, "git status")).resolves.toBe("{}\n")
    // No runner at all, and a payload too big to send, say nothing of a shape either.
    const gone = { NOVADECK_REPORT: join(tmpdir(), "novadeck-missing.sock") }
    expect(refusal(await ran(fixture, "gh pr create", gone)).reason).toContain("Novadeck")
    await expect(ran(fixture, "ls", gone)).resolves.toBe("{}\n")
    // Too big to send is read by its start, and a command cut there may hide any shape.
    const long = (program: string) => `${program} "${"x".repeat(1_500_000)}"`
    expect(refusal(await ran(fixture, long("gh pr create --body"))).decision).toBe("deny")
    expect(refusal(await ran(fixture, long("echo"))).decision).toBe("deny")
  })

  it("prints what it always did while the gate is off", async ({ fixture }) => {
    await expect(ran(fixture, "gh pr create", {}, relayConfigFile)).resolves.toBe("{}\n")
  })

  it("gates pi's PowerShell tool as its bash: asked of the runner, and refused by shape without one, in any case", async ({
    fixture,
  }) => {
    const pi = { agent: "pi", tool: "powershell" }
    const stdout = `${JSON.stringify({ decision: "deny", reason: "Novadeck: ask first." })}\n`
    fixture.answer.current = { leaseId: null, stdout }
    await expect(ran(fixture, "git push origin main", {}, gatedConfigFile, pi)).resolves.toBe(
      stdout,
    )
    const [asked] = fixture.deadlines
    expect(asked!.deadline - asked!.seq).toBeGreaterThan(2_000)
    expect(fixture.reports).toMatchObject([
      {
        agent: "pi",
        event: "PreToolUse",
        payload: { tool_name: "powershell", tool_input: { command: "git push origin main" } },
      },
    ])
    // Unheard: no dialog stands behind pi's hook, so every shipping shape is refused.
    fixture.answer.current = unheard
    for (const command of [
      "GIT.EXE push origin main",
      "gh pr create --title t",
      "git push -f origin main",
    ])
      // eslint-disable-next-line no-await-in-loop -- One hook after another.
      expect(refusal(await ran(fixture, command, {}, gatedConfigFile, pi)), command).toMatchObject({
        decision: "deny",
      })
    await expect(ran(fixture, "Get-ChildItem", {}, gatedConfigFile, pi)).resolves.toBe("{}\n")
  })
})

// A hook's shell under Codex, started at `startedAt` where told.
const shell = (startedAt?: number) => [
  { pid: 20, name: "pwsh", ...(startedAt !== undefined && { startedAt }) },
  { pid: 30, name: "codex", startedAt: 0 },
]

describe("the words of a Windows command line", () => {
  it("part at spaces outside quotes, and keep backslashes but before a quote", () => {
    expect(windowsWords('a  "b c"\td')).toEqual(["a", "b c", "d"])
    expect(windowsWords('x C:\\dir\\file "C:\\dir with\\\\"')).toEqual([
      "x",
      "C:\\dir\\file",
      "C:\\dir with\\",
    ])
    expect(windowsWords('say \\"hi\\" ""')).toEqual(["say", '"hi"', ""])
    expect(windowsWords('"a ""b"" c"')).toEqual(['a "b" c'])
    expect(windowsWords("")).toEqual([])
    expect(windowsWords('"unclosed one')).toEqual(["unclosed one"])
  })
})

describe("reading a relay's hook", () => {
  const hook = (given: object = {}) => ({
    agent: "codex",
    event: "SessionStart",
    seq: 1_000,
    ancestors: [],
    env: {},
    payload: JSON.stringify(start()),
    ...given,
  })

  it("names the nearest ancestor with its agent's name, and Claude Code by its own pid", async () => {
    const ancestors = [
      { pid: 10, name: "sh" },
      { pid: 20, name: "codex" },
      { pid: 30, name: "codex" },
    ]
    expect(relayHook(hook({ ancestors }))?.report.instance).toBe("20")
    expect(relayHook(hook({ ancestors: [{ pid: 10, name: "sh" }] }))?.report.instance).toBe(null)
    const claude = hook({
      agent: "claude",
      ancestors,
      env: { CLAUDE_PID: "4242" },
    })
    expect(relayHook(claude)?.report.instance).toBe("4242")
  })

  it("reports when its agent process started, where the relay read it", () => {
    const ancestors = [
      { pid: 10, name: "sh", startedAt: 5_000 },
      { pid: 20, name: "codex", startedAt: 1_000 },
    ]
    expect(relayHook(hook({ ancestors }))?.report.processStart).toBe(1_000)
    // Claude Code's own pid names its process, whatever it is called.
    expect(
      relayHook(hook({ agent: "claude", env: { CLAUDE_PID: "10" }, ancestors }))?.report
        .processStart,
    ).toBe(5_000)
    expect(relayHook(hook({ ancestors: [{ pid: 20, name: "codex" }] }))?.report).not.toHaveProperty(
      "processStart",
    )
    // Where no agent process is named, no start is guessed.
    expect(
      relayHook(hook({ ancestors: [{ pid: 10, name: "sh", startedAt: 1 }] }))?.report,
    ).not.toHaveProperty("processStart")
  })

  it("reports the words its agent process was started with, as the relay read them", () => {
    const ancestors = [
      { pid: 10, name: "sh", args: ["-c", "hook"] },
      { pid: 20, name: "codex", args: ["--model", "gpt-5", "-a", "never"] },
    ]
    expect(relayHook(hook({ ancestors }))?.report.launch).toEqual([
      "--model",
      "gpt-5",
      "-a",
      "never",
    ])
    // Claude Code's own pid names its process, whatever it is called.
    const claude = hook({ agent: "claude", env: { CLAUDE_PID: "10" }, ancestors })
    expect(relayHook(claude)?.report.launch).toEqual(["-c", "hook"])
    expect(relayHook(hook({ ancestors: [{ pid: 20, name: "codex" }] }))?.report).not.toHaveProperty(
      "launch",
    )
    expect(relayHook(hook())?.report).not.toHaveProperty("launch")
  })

  it("reads the line Windows keeps of its agent process as that platform's programs do", () => {
    const line =
      '"C:\\Program Files\\codex.exe" --model gpt-5 -c "title=a b" --add-dir "C:\\x y\\\\"'
    const ancestors = [{ pid: 20, name: "codex", commandLine: line }]
    expect(relayHook(hook({ ancestors }), "win32")?.report.launch).toEqual([
      "--model",
      "gpt-5",
      "-c",
      "title=a b",
      "--add-dir",
      "C:\\x y\\",
    ])
  })

  it("drops the last word of a Windows line the relay cut, which may be partial", () => {
    const line = "codex.exe --model gpt-5 --ask-for-approval nev"
    const told = (commandLineCut: boolean) => [
      { pid: 20, name: "codex", commandLine: line, commandLineCut },
    ]
    expect(relayHook(hook({ ancestors: told(true) }), "win32")?.report.launch).toEqual([
      "--model",
      "gpt-5",
      "--ask-for-approval",
    ])
    expect(relayHook(hook({ ancestors: told(false) }), "win32")?.report.launch).toEqual([
      "--model",
      "gpt-5",
      "--ask-for-approval",
      "nev",
    ])
  })

  it("drops what an ancestor was started with when it is too long to be whole, keeping the ancestor", () => {
    const long = "x".repeat(5000)
    const ancestors = [
      { pid: 20, name: "codex", args: ["--model", long] },
      { pid: 30, name: "sh", commandLine: long },
    ]
    const found = relayHook(hook({ ancestors }))
    expect(found?.report.instance).toBe("20")
    expect(found?.report).not.toHaveProperty("launch")
  })

  it("takes only an event its harness asks on for an ask, never a name objects carry", () => {
    expect(relayHook(hook({ agent: "claude", event: "Stop" }))?.deadline).toBeTypeOf("number")
    for (const event of ["constructor", "toString", "__proto__", "hasOwnProperty"])
      expect(relayHook(hook({ agent: "claude", event }))?.deadline).toBeUndefined()
  })

  it("names an agent by its own pid only where its harness's pidVariable says so", () => {
    const ancestors = [{ pid: 20, name: "codex" }]
    // Codex sets none: a CLAUDE_PID it inherited from a Claude Code above it names not it.
    expect(relayHook(hook({ ancestors, env: { CLAUDE_PID: "4242" } }))?.report.instance).toBe("20")
    // Claude Code without one falls back to its nearest ancestor too.
    const claude = hook({ agent: "claude", ancestors: [{ pid: 30, name: "claude" }] })
    expect(relayHook(claude)?.report.instance).toBe("30")
  })

  it("names pi on Windows by the pid its extension gives, where its process is node", () => {
    // pi's extension spawns the hook with shell: true, under cmd, under pi's node.exe.
    const ancestors = [
      { pid: 10, name: "cmd", startedAt: 900, args: ["/d", "/s", "/c", "hook"] },
      { pid: 20, name: "node", startedAt: 400, args: ["C:\\pi\\cli.js", "--model", "a/b"] },
    ]
    const named = hook({ agent: "pi", ancestors, env: { NOVADECK_PI_PID: "20" } })
    expect(relayHook(named, "win32")?.report).toMatchObject({ instance: "20", processStart: 400 })
    // Without it, no ancestor is named pi: none is told.
    expect(relayHook(hook({ agent: "pi", ancestors }), "win32")?.report.instance).toBeNull()
  })

  it("is forwarded every harness's pidVariable by the relay", () => {
    for (const { pidVariable } of Object.values(harnesses))
      if (pidVariable !== undefined) expect(hookVariables).toContain(pidVariable)
  })

  it("tells when the agent fired it: when the shell it started the hook in started", () => {
    // The relay under the hook launcher's cmd, under PowerShell, under Codex.
    const ancestors = [
      { pid: 10, name: "cmd", startedAt: 900 },
      { pid: 20, name: "pwsh", startedAt: 400 },
      { pid: 30, name: "codex", startedAt: 100 },
    ]
    expect(relayHook(hook({ ancestors }), "win32")?.report.firedAt).toBe(400)
    // Claude Code, by its own pid.
    const claude = hook({ agent: "claude", ancestors, env: { CLAUDE_PID: "30" } })
    expect(relayHook(claude, "win32")?.report.firedAt).toBe(400)
    // The relay started by the agent itself: its own start.
    const direct = [{ pid: 30, name: "codex", startedAt: 100 }]
    expect(relayHook(hook({ ancestors: direct }), "win32")?.report.firedAt).toBe(1_000)
  })

  it("tells no firing where it can't, or where the shell's start makes no sense", () => {
    const firedAt = (ancestors: object[]) => relayHook(hook({ ancestors }), "win32")?.report.firedAt
    expect(firedAt(shell())).toBeUndefined()
    // Not the agent's: no firing either.
    expect(firedAt([{ pid: 20, name: "pwsh", startedAt: 400 }])).toBeUndefined()
    // After the relay started, past what clocks read apart may differ.
    expect(firedAt(shell(1_020))).toBe(1_000)
    expect(firedAt(shell(1_200))).toBeUndefined()
    // Longer before it than any shell takes to start.
    expect(firedAt(shell(1_000 - 61_000))).toBeUndefined()
  })

  it("tells no firing on Windows where the process below the agent isn't its hooks' shell", () => {
    // A wrapper named codex, with Codex itself, node, below it: Codex runs hooks in PowerShell.
    const wrapped = [
      { pid: 10, name: "pwsh", startedAt: 900 },
      { pid: 20, name: "node", startedAt: 400 },
      { pid: 30, name: "codex", startedAt: 300 },
    ]
    expect(relayHook(hook({ ancestors: wrapped }), "win32")?.report.firedAt).toBeUndefined()
    // Antigravity runs them in cmd.
    const agy = [
      { pid: 20, name: "cmd", startedAt: 400 },
      { pid: 30, name: "agy", startedAt: 300 },
    ]
    expect(
      relayHook(hook({ agent: "agy", event: "Stop", ancestors: agy }), "win32")?.report.firedAt,
    ).toBe(400)
  })

  it("tells no firing where a shell starts at once, as the hook's own start tells", () => {
    // Under a wrapper named codex that doesn't exec it, the agent itself is the ancestor
    // below the one named codex, started long before the hook.
    const wrapped = [
      { pid: 20, name: "node", startedAt: 400 },
      { pid: 30, name: "codex", startedAt: 300 },
    ]
    for (const platform of ["linux", "darwin"] as const)
      expect(relayHook(hook({ ancestors: wrapped }), platform)?.report.firedAt).toBeUndefined()
  })

  it("cuts a payload too large to keep harder, and drops one too large even then", async () => {
    const wide = Object.fromEntries(
      Array.from({ length: 100 }, (_, index) => [`k${index}`, "x".repeat(1_000)]),
    )
    const cut = relayHook(hook({ payload: JSON.stringify(wide) }))
    expect(String(cut?.report.payload.k0)).toHaveLength(200)
    const deep = Object.fromEntries(
      Array.from({ length: 100 }, (_, index) => [
        `k${index}`,
        Array.from({ length: 50 }, () => "x".repeat(200)),
      ]),
    )
    expect(relayHook(hook({ payload: JSON.stringify(deep) }))).toBeUndefined()
  })

  it("asks at the harness's asking events, with time left to print and acknowledge", async () => {
    const asked = relayHook(hook({ event: "Stop", seq: 1_000.4 }))
    expect(asked?.deadline).toBe(4_500)
    expect(relayHook(hook())?.deadline).toBeUndefined()
  })

  it("keeps to the deadline the relay names, within the most an ask has", () => {
    // A relay that gives up sooner is never answered after it.
    expect(relayHook(hook({ event: "Stop", seq: 1_000, deadline: 3_000 }))?.deadline).toBe(2_500)
    expect(relayHook(hook({ event: "Stop", seq: 1_000, deadline: 9_000 }))?.deadline).toBe(4_500)
    expect(relayHook(hook({ event: "Stop", seq: 1_000, deadline: "later" }))?.deadline).toBe(4_500)
  })

  it("tells the relay what each agent prints without Novadeck, as its harness does", () => {
    for (const agent of agents) {
      for (const [event, text] of Object.entries(harnesses[agent].messaging.silent)) {
        expect(relayConfig.fallbacks[agent]?.[event]).toBe(text.trimEnd())
      }
      // A tool call's hook asks the runner but keeps the relay's short wait.
      expect(relayConfig.asks[agent]).toEqual(
        Object.entries(harnesses[agent].messaging.asks)
          .filter(([, kind]) => kind !== "tool")
          .map(([event]) => event),
      )
    }
  })

  it("asks at a tool call's hook, with time left to print and acknowledge", () => {
    expect(relayHook(hook({ agent: "claude", event: "PostToolUse", seq: 1_000 }))?.deadline).toBe(
      4_500,
    )
    expect(
      relayHook(
        hook({
          agent: "codex",
          event: "PostToolUse",
          seq: 1_000,
          deadline: 3_000,
        }),
      )?.deadline,
    ).toBe(2_500)
  })

  it("reads nothing of an unknown agent or a payload agents don't send", async () => {
    expect(relayHook(hook({ agent: "gemini" }))).toBeUndefined()
    expect(relayHook(hook({ payload: "[1]" }))).toBeUndefined()
    expect(relayHook(hook({ seq: "soon" }))).toBeUndefined()
  })
})

describe("a pruned copy of a hook's payload", () => {
  it("cuts text to the limit, never through an emoji", () => {
    expect(prune("abc😀", 0, 4)).toBe("abc")
    expect(prune("abc😀", 0, 5)).toBe("abc😀")
    expect(prune({ list: ["ab😀"] }, 0, 3)).toEqual({ list: ["ab"] })
  })

  it("keeps the fields named whole, at any depth, and cuts the rest", () => {
    const long = "x".repeat(20_000)
    expect(prune({ tool_input: { command: long, description: long } }, 0, 10, ["command"])).toEqual(
      { tool_input: { command: long, description: "x".repeat(10) } },
    )
  })

  it("keeps a command only one past what a dialog shows, so one longer reads as nothing", () => {
    const pruned = prune({ command: "x".repeat(200_000) }, 0, 10, ["command"]) as {
      command: string
    }
    expect(pruned.command.length).toBeGreaterThan(dialogTextLimits.detail)
  })

  it("keeps a command too long past the limit, whatever emoji the cut falls in", () => {
    const at = dialogTextLimits.detail
    const command = `${"x".repeat(at)}😀 and the rest`
    const shifted = `${"x".repeat(at + 1)}😀 and the rest`
    for (const each of [command, shifted]) {
      const pruned = prune({ command: each }, 0, 10, ["command"]) as { command: string }
      expect(pruned.command.length).toBeGreaterThan(at)
    }
  })

  it("keeps only text right at a field named whole, as what's under one is no command", () => {
    const long = "x".repeat(20_000)
    expect(prune({ command: { nested: long } }, 0, 10, ["command"])).toEqual({
      command: { nested: "x".repeat(10) },
    })
  })
})

describe("a hook's report", () => {
  const hook = (agent: string, payload: unknown) => ({
    agent,
    event: "PermissionRequest",
    seq: 1_000,
    ancestors: [],
    env: {},
    payload: JSON.stringify(payload),
  })

  it.each([
    ["claude", { tool_input: { command: "x".repeat(50_000) } }],
    ["codex", { tool_input: { command: "x".repeat(50_000) } }],
    ["agy", { toolCall: { args: { CommandLine: "x".repeat(50_000) } } }],
  ])("keeps the command %s asks about whole", (agent, payload) => {
    expect(relayHook(hook(agent, payload), "linux")?.report.payload).toEqual(payload)
  })

  it("keeps a long script of line breaks whole, however it grows as JSON", () => {
    const command = `${"\n".repeat(30_000)}done`
    const report = relayHook(hook("claude", { tool_input: { command } }), "linux")?.report
    expect(report?.payload).toEqual({ tool_input: { command } })
  })

  it("cuts the commands too of a report with more of them than it can hold", () => {
    const tasks = Array.from({ length: 12 }, () => ({ command: "x".repeat(60_000) }))
    const report = relayHook(hook("claude", { background_tasks: tasks }), "linux")?.report
    expect(JSON.stringify(report).length).toBeLessThan(60_000)
  })

  it("keeps the command when the rest of a report runs past what it holds", () => {
    const payload = { tool_input: { command: "run it" }, rest: Array(50).fill("y".repeat(4096)) }
    const report = relayHook(hook("claude", payload), "linux")?.report
    expect(report?.payload).toMatchObject({ tool_input: { command: "run it" } })
  })
})

import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { MessageChannel } from "node:worker_threads"

import type { AccountAnswer, Install } from "@novadeck/harness-core/harness"
import type { AgentName, AgentTelemetry } from "@novadeck/protocol"
import { connectRunner } from "@novadeck/runner-client"
import { messagePort } from "@novadeck/wire/client"
import { servePort } from "@novadeck/wire/server"
import { vi } from "vitest"

import { createRunner } from "../index.js"
import { describe, expect, it } from "../test.js"
import { hostless } from "../testing/host.js"
import { AccountReadings, atLeast, type AskAccount } from "./account-limits.js"

type Limits = AgentTelemetry["limits"]

const home = join("/", "home", "person")
const install: Install = {
  env: { PATH: "/usr/bin", ANTHROPIC_API_KEY: "a key" },
  home,
  platform: "linux",
  plugin: join(home, "plugins"),
}
const weekly = (used: number): Limits => [{ minutes: 10_080, used, resetsAt: 9_000 }]
const every = 600

// The readings over a clock the case moves, programs it places and asks it answers: each
// agent's next answers in turn, then none, and the version its program prints.
const setup = (
  answers: Partial<Record<AgentName, (AccountAnswer | null)[]>> = {},
  options: { versions?: Partial<Record<AgentName, string | null>>; missing?: AgentName[] } = {},
) => {
  let now = 1_000
  const stamps = new Map<string, string>()
  const asked: { agent: string; args: readonly string[]; env: NodeJS.ProcessEnv }[] = []
  type Asked = (
    program: string,
    reading: { readonly args: readonly string[] },
    env: NodeJS.ProcessEnv,
    platform: NodeJS.Platform,
    timeoutMs: number,
    signal?: AbortSignal,
  ) => Promise<unknown>
  const signals: (AbortSignal | undefined)[] = []
  const ask = vi.fn<Asked>(async (program, reading, env, _platform, _timeoutMs, signal) => {
    const agent = program.slice("/bin/".length) as AgentName
    asked.push({ agent, args: reading.args, env })
    signals.push(signal)
    const versions = options.versions ?? {}
    if (reading.args[0] === "--version") return agent in versions ? versions[agent] : "9.9.9"
    return answers[agent]?.shift() ?? null
  }) as unknown as AskAccount
  const readings = new AccountReadings(
    async (agent) => (options.missing?.includes(agent) ? undefined : install),
    {
      ask,
      program: async (agent) => `/bin/${agent}`,
      stamp: async (program) => stamps.get(program) ?? "first",
      everyMs: every,
      now: () => now,
    },
  )
  return {
    readings,
    asked,
    signals,
    // The agents asked for their accounts, without the asks for a version.
    accounts: () => asked.filter(({ args }) => args[0] !== "--version").map(({ agent }) => agent),
    released: (agent: AgentName, stamp: string) => stamps.set(`/bin/${agent}`, stamp),
    tick: (ms: number) => (now += ms),
  }
}
// Lets the install lookup and the asks, each a promise the fakes answer at once, settle.
const flush = async () => {
  for (let turn = 0; turn < 5; turn += 1)
    // eslint-disable-next-line no-await-in-loop -- Each turn lets the next promise settle.
    await new Promise((resolve) => setImmediate(resolve))
}

describe("asking each agent for its account with no terminal open", () => {
  it("asks every agent that has an ask once a client follows, and keeps what each tells", async ({
    resources,
  }) => {
    const { readings, accounts } = setup({
      claude: [{ limits: weekly(0.4) }],
      codex: [{ limits: weekly(0.56) }],
      agy: [{ limits: weekly(0.1) }],
    })
    const client = new AbortController()
    resources.defer(() => client.abort())
    expect(readings.list()).toEqual([])
    readings.followed(client.signal)
    await flush()
    // opencode and pi run on other makers' accounts: their programs have nothing to ask.
    expect(accounts().toSorted()).toEqual(["agy", "claude", "codex"])
    expect(readings.list()).toEqual([
      { agent: "claude", limits: weekly(0.4), at: 1_000 },
      { agent: "codex", limits: weekly(0.56), at: 1_000 },
      { agent: "agy", limits: weekly(0.1), at: 1_000 },
    ])
  })

  it("asks nobody until a client follows, and no more once the last one leaves", async () => {
    vi.useFakeTimers()
    try {
      const { readings, accounts, tick } = setup()
      await vi.advanceTimersByTimeAsync(every * 3)
      expect(accounts()).toEqual([])
      const [first, second] = [new AbortController(), new AbortController()]
      readings.followed(first.signal)
      readings.followed(second.signal)
      await vi.advanceTimersByTimeAsync(0)
      expect(accounts()).toHaveLength(3)
      first.abort()
      tick(every)
      await vi.advanceTimersByTimeAsync(every)
      expect(accounts()).toHaveLength(6)
      second.abort()
      tick(every)
      await vi.advanceTimersByTimeAsync(every * 3)
      expect(accounts()).toHaveLength(6)
    } finally {
      vi.useRealTimers()
    }
  })

  it("asks a client that follows within the wait nothing new", async ({ resources }) => {
    const { readings, accounts, tick } = setup({ codex: [{ limits: weekly(0.5) }] })
    const [first, second] = [new AbortController(), new AbortController()]
    resources.defer(() => second.abort())
    readings.followed(first.signal)
    await flush()
    first.abort()
    tick(every - 1)
    readings.followed(second.signal)
    await flush()
    expect(accounts()).toHaveLength(3)
    expect(readings.list()).toEqual([{ agent: "codex", limits: weekly(0.5), at: 1_000 }])
  })

  it("asks again a wait after its last ask, though its client left and another came since", async () => {
    vi.useFakeTimers()
    try {
      const { readings, accounts, tick } = setup()
      const [first, second] = [new AbortController(), new AbortController()]
      readings.followed(first.signal)
      await vi.advanceTimersByTimeAsync(0)
      tick(every - 100)
      await vi.advanceTimersByTimeAsync(every - 100)
      first.abort()
      readings.followed(second.signal)
      await vi.advanceTimersByTimeAsync(0)
      expect(accounts()).toHaveLength(3)
      tick(100)
      await vi.advanceTimersByTimeAsync(100)
      expect(accounts()).toHaveLength(6)
      second.abort()
    } finally {
      vi.useRealTimers()
    }
  })

  it("waits out the rest where its timer rings before the clock says the wait is over", async () => {
    vi.useFakeTimers()
    try {
      const { readings, accounts, tick } = setup()
      const client = new AbortController()
      readings.followed(client.signal)
      await vi.advanceTimersByTimeAsync(0)
      // The timer's clock is a moment ahead of the one the asks are timed by.
      tick(every - 1)
      await vi.advanceTimersByTimeAsync(every)
      expect(accounts()).toHaveLength(3)
      tick(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(accounts()).toHaveLength(6)
      client.abort()
    } finally {
      vi.useRealTimers()
    }
  })

  it("asks at once where the clock was set back to before its last ask", async () => {
    vi.useFakeTimers()
    try {
      const { readings, accounts, tick } = setup()
      const first = new AbortController()
      readings.followed(first.signal)
      await vi.advanceTimersByTimeAsync(0)
      first.abort()
      expect(accounts()).toHaveLength(3)
      tick(-every * 30)
      const second = new AbortController()
      readings.followed(second.signal)
      await vi.advanceTimersByTimeAsync(0)
      expect(accounts()).toHaveLength(6)
      second.abort()
    } finally {
      vi.useRealTimers()
    }
  })

  it("ends the asks under way as the runner stops, and asks no more", async () => {
    vi.useFakeTimers()
    try {
      const { readings, accounts, signals, tick } = setup()
      readings.followed(new AbortController().signal)
      await vi.advanceTimersByTimeAsync(0)
      expect(signals.every((signal) => signal?.aborted === false)).toBe(true)
      readings.close()
      expect(signals.every((signal) => signal?.aborted === true)).toBe(true)
      tick(every)
      await vi.advanceTimersByTimeAsync(every * 2)
      readings.followed(new AbortController().signal)
      await vi.advanceTimersByTimeAsync(0)
      expect(accounts()).toHaveLength(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps a model's own window a partial answer says nothing of, until it resets", async () => {
    vi.useFakeTimers()
    try {
      const fable = { minutes: 10_080, used: 0.3, resetsAt: 1_000 + every * 2, scope: "Fable" }
      const { readings, tick } = setup({
        claude: [
          { limits: [...weekly(0.4), fable] },
          { limits: weekly(0.5), partial: true },
          { limits: weekly(0.6), partial: true },
        ],
      })
      const client = new AbortController()
      readings.followed(client.signal)
      await vi.advanceTimersByTimeAsync(0)
      tick(every)
      await vi.advanceTimersByTimeAsync(every)
      expect(readings.list()).toEqual([
        { agent: "claude", limits: [...weekly(0.5), fable], at: 1_000 + every },
      ])
      tick(every)
      await vi.advanceTimersByTimeAsync(every)
      expect(readings.list()).toEqual([
        { agent: "claude", limits: weekly(0.6), at: 1_000 + every * 2 },
      ])
      client.abort()
    } finally {
      vi.useRealTimers()
    }
  })

  it("drops a model's own window a whole answer leaves out, as one of another account", async () => {
    vi.useFakeTimers()
    try {
      const fable = { minutes: 10_080, used: 1, resetsAt: 1_000 + every * 9, scope: "Fable" }
      const { readings, tick } = setup({
        claude: [{ limits: [...weekly(0.4), fable] }, { limits: weekly(0) }],
      })
      const client = new AbortController()
      readings.followed(client.signal)
      await vi.advanceTimersByTimeAsync(0)
      tick(every)
      await vi.advanceTimersByTimeAsync(every)
      expect(readings.list()).toEqual([{ agent: "claude", limits: weekly(0), at: 1_000 + every }])
      client.abort()
    } finally {
      vi.useRealTimers()
    }
  })

  it("tells its followers of each reading, with when it was read", async ({ resources }) => {
    vi.useFakeTimers()
    try {
      const { readings, tick } = setup({
        codex: [{ limits: weekly(0.5) }, { limits: weekly(0.6) }],
      })
      const told = vi.fn<() => void>()
      readings.follow(told)
      const client = new AbortController()
      resources.defer(() => client.abort())
      readings.followed(client.signal)
      await vi.advanceTimersByTimeAsync(0)
      expect(told).toHaveBeenCalledTimes(1)
      tick(every)
      await vi.advanceTimersByTimeAsync(every)
      expect(told).toHaveBeenCalledTimes(2)
      expect(readings.list()).toEqual([{ agent: "codex", limits: weekly(0.6), at: 1_000 + every }])
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps what it knew, as old as it is, when an ask fails or couldn't tell", async ({
    resources,
  }) => {
    vi.useFakeTimers()
    try {
      const { readings, tick } = setup({ codex: [{ limits: weekly(0.5) }, null, "failed"] })
      const client = new AbortController()
      resources.defer(() => client.abort())
      readings.followed(client.signal)
      await vi.advanceTimersByTimeAsync(0)
      const told = vi.fn<() => void>()
      readings.follow(told)
      for (let asks = 0; asks < 2; asks += 1) {
        tick(every)
        // eslint-disable-next-line no-await-in-loop -- One ask after the other.
        await vi.advanceTimersByTimeAsync(every)
      }
      expect(readings.list()).toEqual([{ agent: "codex", limits: weekly(0.5), at: 1_000 }])
      expect(told).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it("drops an account that says it has none to tell, as one signed out since", async ({
    resources,
  }) => {
    vi.useFakeTimers()
    try {
      const { readings, tick } = setup({
        claude: [{ limits: weekly(0.5) }, "none"],
        codex: [{ limits: [] }],
      })
      const client = new AbortController()
      resources.defer(() => client.abort())
      readings.followed(client.signal)
      await vi.advanceTimersByTimeAsync(0)
      // An account with no windows has nothing to show either.
      expect(readings.list().map(({ agent }) => agent)).toEqual(["claude"])
      tick(every)
      await vi.advanceTimersByTimeAsync(every)
      expect(readings.list()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it("asks an agent that isn't installed nothing", async ({ resources }) => {
    const { readings, accounts } = setup(
      { claude: [{ limits: weekly(0.5) }] },
      { missing: ["codex", "agy"] },
    )
    const client = new AbortController()
    resources.defer(() => client.abort())
    readings.followed(client.signal)
    await flush()
    expect(accounts()).toEqual(["claude"])
  })

  it("points each program at the person's own account", async ({ resources }) => {
    const { readings, asked } = setup()
    const client = new AbortController()
    resources.defer(() => client.abort())
    readings.followed(client.signal)
    await flush()
    const claude = asked.find(({ agent }) => agent === "claude")
    // A key in their environment would answer for another account than their login's.
    expect(claude?.env).toEqual({ PATH: "/usr/bin" })
  })

  it("asks a release older than its ask nothing, and looks again once it is updated", async ({
    resources,
  }) => {
    vi.useFakeTimers()
    try {
      const versions: Partial<Record<AgentName, string | null>> = { agy: "1.5.30" }
      const { readings, asked, accounts, released, tick } = setup(
        { agy: [{ limits: weekly(0.2) }] },
        { versions },
      )
      const client = new AbortController()
      resources.defer(() => client.abort())
      readings.followed(client.signal)
      await vi.advanceTimersByTimeAsync(0)
      expect(accounts()).not.toContain("agy")
      tick(every)
      await vi.advanceTimersByTimeAsync(every)
      // The release at its path is asked its version once.
      expect(asked.filter(({ args }) => args[0] === "--version")).toHaveLength(1)
      versions.agy = "1.6.3"
      released("agy", "second")
      tick(every)
      await vi.advanceTimersByTimeAsync(every)
      expect(accounts()).toContain("agy")
      expect(readings.list()).toEqual([
        { agent: "agy", limits: weekly(0.2), at: 1_000 + 2 * every },
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it("asks a program that names no version nothing, and asks its version again", async ({
    resources,
  }) => {
    vi.useFakeTimers()
    try {
      const { readings, asked, accounts, tick } = setup({}, { versions: { agy: null } })
      const client = new AbortController()
      resources.defer(() => client.abort())
      readings.followed(client.signal)
      await vi.advanceTimersByTimeAsync(0)
      tick(every)
      await vi.advanceTimersByTimeAsync(every)
      expect(accounts()).not.toContain("agy")
      expect(asked.filter(({ args }) => args[0] === "--version")).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("a client following the accounts", () => {
  it("is told what each program answered, which the runner asks only once it follows", async ({
    resources,
  }) => {
    const root = mkdtempSync(join(tmpdir(), "novadeck-accounts-"))
    resources.defer(() => rmSync(root, { recursive: true, force: true }))
    const person = join(root, "home")
    mkdirSync(person)
    const asked: string[] = []
    // Codex answers; the others give no answer, Antigravity not even its version.
    const ask = (async (program: string) => {
      asked.push(program)
      return program === "/bin/codex" ? { limits: weekly(0.56) } : null
    }) as AskAccount
    const runner = createRunner({
      database: join(root, "runner.sqlite"),
      shell: join(root, "shell"),
      agents: { home: person, env: hostless({ HOME: person }), login: false },
      accounts: { ask, program: async (agent) => `/bin/${agent}` },
    })
    resources.defer(() => runner.close())
    const { port1, port2 } = new MessageChannel()
    servePort(runner.sessions, port1)
    const client = await connectRunner(messagePort(() => Promise.resolve(port2)))
    resources.defer(() => client.close())
    await client.agents.list()
    expect(asked).toEqual([])
    expect(client.supports("agents.limits")).toBe(true)
    const limits = client.agents.limits()
    resources.defer(async () => void (await limits.return?.()))
    let seen = await limits.next()
    while ((seen.value ?? []).length === 0)
      // eslint-disable-next-line no-await-in-loop -- Each value of the feed, in turn.
      seen = await limits.next()
    expect(seen.value).toEqual([{ agent: "codex", limits: weekly(0.56), at: expect.any(Number) }])
    await expect
      .poll(() => asked.toSorted(), { timeout: 5_000 })
      .toEqual(["/bin/agy", "/bin/claude", "/bin/codex"])
  })
})

describe("comparing releases", () => {
  it("reads each part as a number, a missing one as nought", () => {
    expect(atLeast("1.6.1", "1.6.1")).toBe(true)
    expect(atLeast("1.10.0", "1.6.1")).toBe(true)
    expect(atLeast("2", "1.6.1")).toBe(true)
    expect(atLeast("1.6", "1.6.1")).toBe(false)
    expect(atLeast("1.5.32", "1.6.1")).toBe(false)
  })
})

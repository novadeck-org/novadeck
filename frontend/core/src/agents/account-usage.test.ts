import { createTerminalState } from "../state"
import { context, describe, expect, it } from "../test"
import { terminalFixture, workspaceFixture } from "../testing"
import type { AgentUsage, TerminalMetadata, Workspace } from "../types"
import {
  accountKey,
  accountUsage,
  movedOrder,
  nextAccountChange,
  staleAfter,
  type AccountReading,
  resetText,
  runningSeats,
  sameAccounts,
  sameSeats,
} from "./account-usage"
import { noTelemetry, setUsage } from "./telemetry"

const hour = 3_600_000

// A running agent and what it reported; without limits, it reported nothing.
const agent = (
  id: string,
  program: string,
  limits?: AgentUsage["limits"],
  model: string | null = null,
) => ({
  id,
  program,
  limits,
  model,
})

const usageOf = (
  agents: readonly ReturnType<typeof agent>[],
  now: number,
  order?: readonly string[],
) =>
  accountUsage(
    agents.map(({ id, program }) => ({ context: "project/initial", id, program })),
    {
      "project/initial": Object.fromEntries(
        agents.flatMap(({ id, limits, model }) =>
          limits ? [[id, { context: null, limits, model, effort: null }]] : [],
        ),
      ),
    },
    now,
    order,
  )

describe("the account's subscription usage", () => {
  it("says each agent's windows once, shortest first, in a steady order of agents", () => {
    const accounts = usageOf(
      [
        agent("1", "claude", [
          { minutes: 10_080, used: 0.18, resetsAt: 9 * hour },
          { minutes: 300, used: 0.42, resetsAt: 2 * hour },
        ]),
        agent("2", "codex", [{ minutes: 300, used: 0.67, resetsAt: hour }]),
      ],
      0,
    )
    // Codex is used more, but how much never moves a subscription.
    expect(accounts.map((account) => account.name)).toEqual(["Claude Code", "Codex"])
    expect(accounts[0]!.windows.map((window) => window.name)).toEqual(["5h", "7d"])
    expect(accounts[0]!.busiest).toMatchObject({ name: "5h", used: 0.42 })
  })

  it("takes the newer of two terminals' readings of a window", () => {
    const [claude] = usageOf(
      [
        agent("1", "claude", [{ minutes: 300, used: 0.9, resetsAt: hour }]),
        agent("2", "claude", [{ minutes: 300, used: 0.1, resetsAt: 6 * hour }]),
        agent("3", "claude", [{ minutes: 300, used: 0.2, resetsAt: 6 * hour }]),
      ],
      0,
    )
    expect(claude!.windows).toEqual([
      { key: "5h#0", name: "5h", label: "5h", minutes: 300, used: 0.2, resetsAt: 6 * hour },
    ])
  })

  it("keeps two windows of the same length in one reading apart, as two quotas", () => {
    // Antigravity's weekly quotas: one untouched, one nearly used up.
    const [agy] = usageOf(
      [
        agent("1", "agy", [
          { minutes: 10_080, used: 0, resetsAt: 9 * hour },
          { minutes: 10_080, used: 0.95, resetsAt: 6 * hour },
        ]),
      ],
      0,
    )
    expect(agy!.windows.map(({ used }) => used)).toEqual([0, 0.95])
    expect(agy!.busiest.used).toBe(0.95)
  })

  it("tells a model's own window from the account's of the same length, after it", () => {
    // Claude Code's weekly Fable window, read by one terminal, beside the week of another.
    const [claude] = usageOf(
      [
        agent(
          "1",
          "claude",
          [
            { minutes: 10_080, used: 0.93, resetsAt: 9 * hour, scope: "Fable" },
            { minutes: 300, used: 0.4, resetsAt: hour },
          ],
          "Fable 5.2",
        ),
        agent("2", "claude", [
          { minutes: 10_080, used: 0.21, resetsAt: 9 * hour },
          { minutes: 10_080, used: 0.9, resetsAt: 9 * hour, scope: "Fable" },
        ]),
      ],
      0,
    )
    expect(claude!.windows.map(({ label, used }) => [label, used])).toEqual([
      ["5h", 0.4],
      ["7d", 0.21],
      ["Fable", 0.93],
    ])
    expect(claude!.windows[2]).toMatchObject({ name: "7d", scope: "Fable", key: "7d Fable#0" })
    expect(claude!.busiest).toMatchObject({ label: "Fable", used: 0.93 })
  })

  it("shows at a glance what limits the work under way, not a model's that none runs", () => {
    const fable = { minutes: 10_080, used: 1, resetsAt: 9 * hour, scope: "Fable" }
    const [claude] = usageOf(
      [agent("1", "claude", [{ minutes: 300, used: 0.4, resetsAt: hour }, fable], "Opus 5.5")],
      0,
    )
    expect(claude!.busiest).toMatchObject({ label: "5h", used: 0.4 })
    expect(claude!.windows.map(({ label }) => label)).toEqual(["5h", "Fable"])
  })

  it("names a model's windows by their length too where it has more than one", () => {
    const spark = { used: 0.1, resetsAt: hour, scope: "Spark" }
    const [codex] = usageOf(
      [
        agent("1", "codex", [
          { ...spark, minutes: 300 },
          { ...spark, minutes: 10_080 },
        ]),
      ],
      0,
    )
    expect(codex!.windows.map(({ label }) => label)).toEqual(["5h Spark", "7d Spark"])
  })

  it("shows no model window for an account that reports none", () => {
    const [claude] = usageOf(
      [agent("1", "claude", [{ minutes: 10_080, used: 0.2, resetsAt: hour }])],
      0,
    )
    expect(claude!.windows.map(({ label }) => label)).toEqual(["7d"])
  })

  it("leaves out a window once it has reset, and terminals that run no agent or report nothing", () => {
    const accounts = usageOf(
      [
        agent("1", "claude", [{ minutes: 300, used: 0.9, resetsAt: hour }]),
        agent("2", "zsh", [{ minutes: 300, used: 0.5, resetsAt: null }]),
        agent("3", "codex"),
      ],
      2 * hour,
    )
    expect(accounts).toEqual([])
  })

  it("names when the soonest window resets", () => {
    const accounts = usageOf(
      [
        agent("1", "claude", [
          { minutes: 300, used: 0.4, resetsAt: hour },
          { minutes: 10_080, used: 0.1, resetsAt: null },
        ]),
      ],
      0,
    )
    expect(nextAccountChange(accounts)).toBe(hour)
  })

  it("says when a window resets: how long from now within a day, the weekday further off", () => {
    const now = new Date(2026, 9, 7, 14, 16).getTime()
    // The time itself is in the viewer's locale, as is the weekday: "Fri", or "pt." in Polish.
    expect(resetText(now + 2 * hour + 14 * 60_000, now)).toMatch(/^in 2h 14m · \S/)
    expect(resetText(now + 48 * 60_000, now)).toMatch(/^in 48m · \S/)
    const friday = new Date(2026, 9, 9, 9, 0)
    const weekday = friday.toLocaleDateString(undefined, { weekday: "short" })
    const text = resetText(friday.getTime(), now)
    expect(text.startsWith(`${weekday} `), text).toBe(true)
    expect(text.length).toBeGreaterThan(weekday.length + 1)
  })

  it("counts the hours left within a day, though the reset is on tomorrow's date", () => {
    const evening = new Date(2026, 9, 7, 22).getTime()
    const tomorrow = new Date(2026, 9, 8, 8).getTime()
    expect(resetText(tomorrow, evening)).toMatch(/^in 10h 0m · \S/)
    // Past a day, by the calendar: the weekday up to five days off, the days counted after.
    const weekday = new Date(2026, 9, 9).toLocaleDateString(undefined, { weekday: "short" })
    expect(resetText(new Date(2026, 9, 9, 9).getTime(), evening).startsWith(`${weekday} `)).toBe(
      true,
    )
    expect(resetText(new Date(2026, 9, 13, 9).getTime(), evening)).toMatch(/^in 6d · \S/)
  })

  it("keeps the order the person left, and remembers agents not shown now", () => {
    const terminals = [
      agent("1", "claude", [{ minutes: 300, used: 0.4, resetsAt: null }]),
      agent("2", "codex", [{ minutes: 300, used: 0.4, resetsAt: null }]),
    ]
    const shown = usageOf(terminals, 0)
    const order = movedOrder(shown, ["agy", "claude"], 1, 0)
    expect(order).toEqual(["codex", "claude", "agy"])
    expect(usageOf(terminals, 0, order).map((account) => account.program)).toEqual([
      "codex",
      "claude",
    ])
  })
})

describe("subscriptions on more than one machine", () => {
  const limit = (used: number) => [{ minutes: 300, used, resetsAt: hour }]
  const seat = (id: string, machine?: string) => ({
    context: "project/initial",
    id,
    program: "claude",
    ...(machine !== undefined && { machine }),
  })
  const telemetry = {
    "project/initial": {
      "1": { context: null, limits: limit(0.2), model: null, effort: null },
      "2": { context: null, limits: limit(0.7), model: null, effort: null },
    },
  }
  const machines = { here: "me", words: { vps: "vps" } }

  it("keeps one harness's account on each machine apart, naming the other machine", () => {
    const accounts = accountUsage([seat("1"), seat("2", "vps")], telemetry, 0, [], machines)
    expect(
      accounts.map((account) => [account.name, account.machine, account.busiest.used]),
    ).toEqual([
      ["Claude Code", undefined, 0.2],
      ["Claude Code on vps", "vps", 0.7],
    ])
  })

  it("counts a terminal that names the own runner as the own machine's", () => {
    const accounts = accountUsage([seat("1", "me"), seat("2", "vps")], telemetry, 0, [], machines)
    expect(accounts.map((account) => account.machine)).toEqual([undefined, "vps"])
  })

  it("names no machine while the harness runs on one", () => {
    const accounts = accountUsage([seat("2", "vps")], telemetry, 0, [], machines)
    expect(accounts.map((account) => account.name)).toEqual(["Claude Code"])
  })

  it("orders by the bare program key at home and a qualified one elsewhere", () => {
    const seats = [seat("1"), seat("2", "vps")]
    const shown = accountUsage(seats, telemetry, 0, [], machines)
    expect(shown.map(accountKey)).toEqual(["claude", "claude@vps"])
    const order = movedOrder(shown, [], 1, 0)
    expect(order).toEqual(["claude@vps", "claude"])
    expect(
      accountUsage(seats, telemetry, 0, order, machines).map((account) => account.machine),
    ).toEqual(["vps", undefined])
    // An order saved before machines still places the own account.
    expect(
      accountUsage(seats, telemetry, 0, ["codex", "claude"], machines).map(accountKey),
    ).toEqual(["claude", "claude@vps"])
  })

  it("places another machine's account the person never moved where its harness is", () => {
    // Claude Code only on vps, Codex here; the saved order puts Codex first.
    const seats = [seat("2", "vps"), { context: "project/initial", id: "3", program: "codex" }]
    const both = {
      "project/initial": {
        ...telemetry["project/initial"],
        "3": { context: null, limits: limit(0.1), model: null, effort: null },
      },
    }
    expect(accountUsage(seats, both, 0, ["codex", "claude"], machines).map(accountKey)).toEqual([
      "codex",
      "claude@vps",
    ])
    expect(accountUsage(seats, both, 0, ["claude", "codex"], machines).map(accountKey)).toEqual([
      "claude@vps",
      "codex",
    ])
  })
})

describe("the terminals that report to the account", () => {
  // A session whose first terminal runs Claude Code in `state`, beside a shell.
  const workspaceOf = (state: "running" | "idle"): Workspace => {
    const base = workspaceFixture()
    const seat: TerminalMetadata =
      state === "running"
        ? {
            ...terminalFixture(1, "~/project"),
            process: "claude",
            state,
            agent: { working: false },
          }
        : { ...terminalFixture(1, "~/project"), process: "claude", state }
    const [project] = base.projects
    return {
      ...base,
      projects: [
        {
          ...project!,
          history: [
            {
              ...project!.history[0]!,
              state: createTerminalState([seat, terminalFixture(2, "~/project")], "grid", "grid"),
            },
          ],
        },
      ],
    }
  }

  it("are the running ones, by the session that holds them", () => {
    const workspace = workspaceOf("running")
    const [project] = workspace.projects
    const [session] = project!.history
    expect(runningSeats(workspace)).toContainEqual({
      context: `${project!.id}/${session!.id}`,
      id: session!.state.roster.terminals[0]!.id,
      program: "claude",
    })
    expect(runningSeats(workspace).every((seat) => seat.program === "claude")).toBe(true)
  })

  it("leave out Nova's, which runs on Novadeck's model, not the person's pi account", () => {
    const base = workspaceOf("running")
    const [project] = base.projects
    const [session] = project!.history
    const [seat] = session!.state.roster.terminals
    const nova = { ...seat!, process: "pi", nova: true } as TerminalMetadata
    const own = { ...seat!, id: "own", process: "pi" } as TerminalMetadata
    const workspace: Workspace = {
      ...base,
      projects: [
        {
          ...project!,
          history: [
            {
              ...session!,
              state: createTerminalState([nova, own], "grid", "grid"),
            },
          ],
        },
      ],
    }
    expect(runningSeats(workspace).map((each) => each.id)).toEqual(["own"])
  })

  it("leave out terminals that are not running, whatever they once reported", () => {
    const workspace = workspaceOf("idle")
    expect(runningSeats(workspace)).toEqual([])
  })

  it("are the same when each says the same, though read again", () => {
    const seat = { context: "p/s", id: "1", program: "claude" }
    expect(sameSeats([seat], [{ ...seat }])).toBe(true)
    expect(sameSeats([seat], [{ ...seat, program: "codex" }])).toBe(false)
    expect(sameSeats([seat], [])).toBe(false)
  })

  it("leave the accounts as they were when a report moves nothing they show", () => {
    const reading = (occupied: number) =>
      accountUsage(
        [{ context: "p/s", id: "1", program: "claude" }],
        {
          "p/s": {
            "1": {
              context: { occupied, capacity: 200_000 },
              limits: [{ minutes: 300, used: 0.4, resetsAt: hour }],
              model: null,
              effort: null,
            },
          },
        },
        0,
      )
    expect(sameAccounts(reading(1), reading(2))).toBe(true)
  })

  it("change them when a window's use or reset moves", () => {
    const reading = (used: number, resetsAt: number) =>
      accountUsage(
        [{ context: "p/s", id: "1", program: "claude" }],
        {
          "p/s": {
            "1": {
              context: null,
              limits: [{ minutes: 300, used, resetsAt }],
              model: null,
              effort: null,
            },
          },
        },
        0,
      )
    expect(sameAccounts(reading(0.4, hour), reading(0.5, hour))).toBe(false)
    expect(sameAccounts(reading(0.4, hour), reading(0.4, 2 * hour))).toBe(false)
    expect(sameAccounts(reading(0.4, hour), [])).toBe(false)
  })
})

describe("an account the runner read", () => {
  const at = 1_000_000
  const reading = (
    used: number,
    change: Partial<AccountReading> = {},
    resetsAt = at + 10 * hour,
  ): AccountReading => ({
    program: "codex",
    at,
    limits: [{ minutes: 300, used, resetsAt }],
    ...change,
  })
  const read = (readings: readonly AccountReading[], now = at) =>
    accountUsage([], noTelemetry, now, [], { words: {} }, readings)
  const running = (program: string, machine?: string) => ({
    context: "p/s",
    id: "1",
    program,
    ...(machine !== undefined && { machine }),
  })

  context("with no terminal running", () => {
    it("shows while something of it is used, saying when it was read", () => {
      const [account] = read([reading(0.3)])
      expect(account).toMatchObject({ program: "codex", reading: { at, stale: false } })
      expect(account!.busiest.used).toBe(0.3)
    })

    it("is left out with nothing used, or too little to show as 1%", () => {
      expect(read([reading(0)])).toEqual([])
      expect(read([reading(0.004)])).toEqual([])
      expect(read([reading(0.005)])).toHaveLength(1)
    })

    it("is left out once its used window has reset", () => {
      expect(read([reading(0.3, {}, at)])).toEqual([])
    })

    it("is left out for an agent Novadeck doesn't know", () => {
      expect(read([reading(0.3, { program: "newer" })])).toEqual([])
    })

    it("turns stale once its reading is older than fifteen minutes", () => {
      expect(read([reading(0.3)], at + staleAfter)[0]!.reading!.stale).toBe(false)
      expect(read([reading(0.3)], at + staleAfter + 1)[0]!.reading!.stale).toBe(true)
    })

    it("changes next as it turns stale, then as its window resets", () => {
      expect(nextAccountChange(read([reading(0.3)]))).toBe(at + staleAfter)
      expect(nextAccountChange(read([reading(0.3)], at + staleAfter + 1))).toBe(at + 10 * hour)
    })
  })

  context("with a terminal of it running", () => {
    const telemetry = setUsage(noTelemetry, "p/s", "1", {
      context: null,
      limits: [{ minutes: 300, used: 0.2, resetsAt: at + 10 * hour }],
      model: null,
      effort: null,
    })
    const merged = (readings: readonly AccountReading[], now = at) =>
      accountUsage([running("codex")], telemetry, now, [], { words: {} }, readings)

    it("takes of each window the newer reading, or the more used one", () => {
      expect(merged([reading(0.5)])[0]!.busiest.used).toBe(0.5)
      expect(merged([reading(0.1)])[0]!.busiest.used).toBe(0.2)
      expect(merged([reading(0.1, {}, at + 11 * hour)])[0]!.busiest.used).toBe(0.1)
    })

    it("takes a reset told a moment apart as the same window's, so the more used one stands", () => {
      // The terminal's older report tells the reset a little later than the fresh reading.
      expect(merged([reading(0.8, {}, at + 10 * hour - 1_000)])[0]!.busiest.used).toBe(0.8)
      expect(merged([reading(0.8, {}, at + 10 * hour + 400)])[0]!.busiest.used).toBe(0.8)
      expect(merged([reading(0.1, {}, at + 10 * hour + 400)])[0]!.busiest.used).toBe(0.2)
    })

    it("is never stale", () => {
      expect(merged([reading(0.5)], at + hour)[0]).not.toHaveProperty("reading")
    })

    it("shows with nothing used, as its terminals report it", () => {
      const seats = [running("codex")]
      const shown = accountUsage(seats, noTelemetry, at, [], { words: {} }, [reading(0)])
      expect(shown.map((account) => account.program)).toEqual(["codex"])
    })
  })

  context("of another machine", () => {
    const machines = { here: "me", words: { vps: "vps" } }

    it("is apart from the own one, named by its machine", () => {
      const shown = accountUsage([], noTelemetry, at, [], machines, [
        reading(0.3),
        reading(0.4, { machine: "vps" }),
      ])
      expect(shown.map((account) => account.name)).toEqual(["Codex", "Codex on vps"])
    })

    it("takes this machine's id as the own one", () => {
      const shown = accountUsage([], noTelemetry, at, [], machines, [
        reading(0.3, { machine: "me" }),
      ])
      expect(shown.map(accountKey)).toEqual(["codex"])
    })

    it("turns stale though the own machine's terminal of that agent runs", () => {
      const shown = accountUsage([running("codex")], noTelemetry, at + hour, [], machines, [
        reading(0.3),
        reading(0.4, { machine: "vps" }),
      ])
      expect(shown.map((account) => account.reading?.stale)).toEqual([undefined, true])
    })
  })
})

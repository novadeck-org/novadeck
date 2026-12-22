import { describe, expect, it } from "../test.js"
import type { Record } from "./record.js"
import { WakeAsks } from "./wake-asks.js"

const cut = { claude: { sessionId: "one", seq: 1, turn: "running" } } as const
const rested = { claude: { sessionId: "one", seq: 1 } }

const setup = () => {
  const calls: string[] = []
  const records = new Map<string, Record>()
  const quiet = new Map<string, number>()
  const asks = new WakeAsks({
    messaging: () => ({
      quiet: (id: string, since: number) => void quiet.set(id, since),
      unquiet: (id: string) => void quiet.delete(id),
      notice: (id: string) => !!calls.push(`notice ${id}`),
    }),
    record: (id) => records.get(id),
    forgetTurns: (id) => void calls.push(`forget ${id}`),
    wake: (id) => void calls.push(`wake ${id}`),
  })
  asks.begin(new Map([["a", { agent: "claude", turn: "running" }]]), 0, 100)
  const opened = (extra: Partial<Record> = {}): Record => {
    const record = {
      summary: { id: "a" },
      agents: cut,
      bound: null,
      changed: false,
      resumeClaim: "claude:one",
      resumeTold: undefined,
      resumeTurn: "running",
      woken: 1,
      ...extra,
    } as unknown as Record
    records.set("a", record)
    return record
  }
  return { asks, calls, quiet, opened }
}

describe("the wakes the person is asked about", () => {
  it("let no agent's message wake one before the answer, and those sent after it once left asleep", () => {
    const { asks, calls, quiet } = setup()
    expect(quiet.get("a")).toBe(Number.POSITIVE_INFINITY)
    asks.answer(["a"], false, 200)
    expect(quiet.get("a")).toBe(200)
    expect(calls).toEqual(["forget a"])
  })

  it("wake one the person agrees to, once, whoever answers after", () => {
    const { asks, calls, quiet } = setup()
    asks.answer(["a"], true)
    asks.answer(["a"], false)
    expect(calls).toEqual(["wake a"])
    expect(quiet.has("a")).toBe(false)
  })

  it("tell one opened before the answer nothing until the person agrees", () => {
    const { asks, calls, opened } = setup()
    const record = opened()
    asks.started(record)
    expect(record.resumeTurn).toBeUndefined()
    asks.answer(["a"], true)
    expect(record.resumeTurn).toBe("running")
    expect(calls).toEqual([])
  })

  it("let the cut turn go from one opened but not yet bound, so it isn't asked about again", () => {
    const { asks, calls, opened } = setup()
    const record = opened()
    asks.started(record)
    asks.answer(["a"], false)
    expect(record.agents).toEqual(rested)
    expect(record.changed).toBe(true)
    expect(calls).toEqual(["forget a"])
  })

  it("leave the turn one opened meanwhile runs now", () => {
    const { asks, calls, opened } = setup()
    const record = opened({ bound: {} as Record["bound"] })
    asks.started(record)
    asks.answer(["a"], false)
    expect(record.agents).toEqual(cut)
    expect(calls).toEqual([])
  })

  it("tell one nothing whose shell was starting as the person left it asleep", () => {
    const { asks, opened } = setup()
    asks.answer(["a"], false)
    const record = opened()
    asks.started(record)
    expect(record.resumeTurn).toBeUndefined()
    expect(record.agents).toEqual(rested)
  })
})

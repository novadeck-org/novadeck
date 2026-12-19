import type { OwedWakes, WakesAnswer } from "@novadeck/protocol"

import { describe, expect, it } from "../test"
import { channel } from "../testing/channel"
import { createRunnerWakes } from "./wakes"

const setup = (supported = true) => {
  const lists = channel<OwedWakes>()
  const answers: WakesAnswer[] = []
  let settled = 0
  const made = createRunnerWakes(
    {
      supports: () => supported,
      terminals: {
        wakes: () => lists.iterator,
        answerWakes: async (answer) => void answers.push(answer),
      },
    },
    { track: (work) => work, settled: () => (settled += 1) },
  )
  const stop = made.follow()
  const list = async (...ids: string[]) => {
    lists.push(ids.map((terminalId) => ({ terminalId, agent: "claude", why: "running" })))
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  const pending = () => made.wakes.pending.getSnapshot().map(({ terminalId }) => terminalId)
  return { ...made, answers, stop, list, pending, settled: () => settled }
}

describe("The agents a stop cut short", () => {
  it("are asked about until the person answers for each", async () => {
    const app = setup()
    await app.list("a", "b")
    expect(app.pending()).toEqual(["a", "b"])
    expect(app.asked("a")).toBe(true)
    app.wakes.answer(["a"], true)
    expect(app.pending()).toEqual(["b"])
    expect(app.settled()).toBe(1)
    app.wakes.answer(["b"], false)
    expect(app.answers).toEqual([
      { terminalIds: ["a"], wake: true },
      { terminalIds: ["b"], wake: false },
    ])
  })

  it("go once another window answered", async () => {
    const app = setup()
    await app.list("a")
    await app.list()
    expect(app.pending()).toEqual([])
    expect(app.settled()).toBe(1)
  })

  it("are none of a runner from before it asked", async () => {
    const app = setup(false)
    await app.list("a")
    expect(app.pending()).toEqual([])
  })
})

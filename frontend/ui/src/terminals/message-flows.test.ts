import {
  noMessages,
  type AgentMessage,
  type MessageParty,
  type MessagesState,
} from "@novadeck/core/messages"
import { createStore } from "@novadeck/core/store"

import { describe, expect, it } from "../test"
import { createFlows, flowMs } from "./message-flows"

const fox: MessageParty = { kind: "agent", terminalId: "id-fox", handle: "fox", agent: null }
const moth: MessageParty = { kind: "agent", terminalId: "id-moth", handle: "moth", agent: null }

const message = (id: string, deliveredAt: number | null): AgentMessage => ({
  id,
  hop: 1,
  from: fox,
  to: moth,
  text: id,
  sentAt: 0,
  state: deliveredAt === null ? "queued" : "delivered",
  held: null,
  deliveredAt,
})

// moth's listing, holding these messages from fox.
const listed = (messages: readonly AgentMessage[]): MessagesState => ({
  ...noMessages,
  terminals: {
    "p/s/id-moth": {
      terminalId: "id-moth",
      handle: "moth",
      agent: true,
      threads: [
        {
          id: "t",
          peer: fox,
          hops: messages.length,
          idle: 0,
          held: false,
          heldFor: null,
          messages,
        },
      ],
    },
  },
})

// A clock the test moves by hand.
const clock = () => {
  const due: { at: number; run: () => void }[] = []
  let now = 0
  return {
    schedule: (run: () => void, ms: number) => due.push({ at: now + ms, run }),
    pass: (ms: number) => {
      now += ms
      for (const each of due.filter((item) => item.at <= now)) {
        due.splice(due.indexOf(each), 1)
        each.run()
      }
    },
  }
}

describe("the messages flowing now", () => {
  it("holds a delivery for as long as its pulse runs", () => {
    const state = createStore(listed([message("m-1", null)]))
    const time = clock()
    const flows = createFlows(state, time.schedule)
    const stop = flows.subscribe(() => {})
    state.update(() => listed([message("m-1", 5)]))
    expect(flows.getSnapshot()).toMatchObject([{ id: "m-1", from: "id-fox" }])
    time.pass(flowMs)
    expect(flows.getSnapshot()).toEqual([])
    stop()
  })

  it("plays nothing delivered before anything watched", () => {
    const state = createStore(listed([message("m-1", null)]))
    const flows = createFlows(state, clock().schedule)
    state.update(() => listed([message("m-1", 5)]))
    const stop = flows.subscribe(() => {})
    state.update((now) => ({ ...now, paused: true }))
    expect(flows.getSnapshot()).toEqual([])
    stop()
  })

  it("keeps the newest dozen in a burst", () => {
    const ids = Array.from({ length: 15 }, (_, i) => `m-${i}`)
    const state = createStore(listed(ids.map((id) => message(id, null))))
    const flows = createFlows(state, clock().schedule)
    const stop = flows.subscribe(() => {})
    state.update(() => listed(ids.map((id) => message(id, 5))))
    expect(flows.getSnapshot().map((flow) => flow.id)).toEqual(ids.slice(3))
    stop()
  })
})

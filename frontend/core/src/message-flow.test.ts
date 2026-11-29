import { arrivals } from "./message-flow"
import {
  noMessages,
  type AgentMessage,
  type MessageParty,
  type MessagesState,
  type TerminalThreads,
} from "./messages"
import { describe, expect, it } from "./test"

const agent = (handle: string): MessageParty => ({
  kind: "agent",
  terminalId: `id-${handle}`,
  handle,
  agent: null,
})
const person: MessageParty = { kind: "person" }

const message = (
  id: string,
  from: MessageParty,
  to: MessageParty,
  deliveredAt: number | null = null,
): AgentMessage => ({
  id,
  hop: 1,
  from,
  to,
  text: id,
  sentAt: 0,
  state: deliveredAt === null ? "queued" : "delivered",
  held: null,
  deliveredAt,
})

// A terminal's listing: its one thread with `peer`, holding these messages.
const listing = (
  handle: string,
  peer: MessageParty,
  messages: readonly AgentMessage[],
): TerminalThreads => ({
  terminalId: `id-${handle}`,
  handle,
  agent: true,
  threads: [
    {
      id: `t-${handle}`,
      peer,
      hops: messages.length,
      idle: 0,
      held: false,
      heldFor: null,
      messages,
    },
  ],
})

const state = (terminals: Readonly<Record<string, TerminalThreads>>): MessagesState => ({
  ...noMessages,
  terminals,
})

describe("arrivals", () => {
  it("says which message reached which terminal, and from whom", () => {
    const sent = message("m-1", agent("fox"), agent("moth"))
    const before = state({ "p/s/id-moth": listing("moth", agent("fox"), [sent]) })
    const after = state({
      "p/s/id-moth": listing("moth", agent("fox"), [
        { ...sent, state: "delivered", deliveredAt: 5 },
      ]),
    })
    expect(arrivals(before, after)).toEqual([
      {
        id: "m-1",
        to: { projectId: "p", workspaceSessionId: "s", terminalId: "id-moth" },
        from: "id-fox",
      },
    ])
  })

  it("says an Inbox answer came from the person", () => {
    const before = state({ "p/s/id-moth": listing("moth", person, []) })
    const after = state({
      "p/s/id-moth": listing("moth", person, [message("m-a", person, agent("moth"), 5)]),
    })
    expect(arrivals(before, after)).toMatchObject([{ id: "m-a", from: null }])
  })

  it("plays nothing a terminal's first listing brings, nor what was delivered before", () => {
    const old = message("m-old", agent("fox"), agent("moth"), 1)
    expect(
      arrivals(noMessages, state({ "p/s/id-moth": listing("moth", agent("fox"), [old]) })),
    ).toEqual([])
    const listed = state({ "p/s/id-moth": listing("moth", agent("fox"), [old]) })
    const again = state({
      "p/s/id-moth": listing("moth", agent("fox"), [
        old,
        message("m-q", agent("fox"), agent("moth")),
      ]),
    })
    expect(arrivals(listed, again)).toEqual([])
  })

  it("counts a message once, from its receiver's listing, never the sender's", () => {
    const sent = message("m-1", agent("moth"), agent("fox"))
    const delivered = { ...sent, state: "delivered" as const, deliveredAt: 5 }
    const before = state({
      "p/s/id-moth": listing("moth", agent("fox"), [sent]),
      "p/s/id-fox": listing("fox", agent("moth"), [sent]),
    })
    const after = state({
      "p/s/id-moth": listing("moth", agent("fox"), [delivered]),
      "p/s/id-fox": listing("fox", agent("moth"), [delivered]),
    })
    expect(arrivals(before, after)).toMatchObject([
      { id: "m-1", to: { terminalId: "id-fox" }, from: "id-moth" },
    ])
  })
})

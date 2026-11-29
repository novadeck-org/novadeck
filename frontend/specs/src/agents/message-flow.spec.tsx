import { agentWrites } from "../support/backend"
import { openMessagesDemo } from "../support/messages"
import { chooseView } from "../support/workspace"
import { describe, expect, it } from "../test"

// Messages flowing along the wires (message-flow.css): as an agent receives one, a pulse runs
// from its sender to it and is gone a moment later.

const pulses = (within: string): Element[] => [
  ...document.querySelectorAll(`${within} .message-flow-pulse`),
]

describe("A message reaching an agent", () => {
  it("runs a pulse along the rail from the sender's tab into the receiver's, then leaves nothing", async () => {
    await openMessagesDemo()
    agentWrites("crow", "raven", "Done on my side.")
    await expect.poll(() => pulses(".message-flow").length).toBe(1)
    const [pulse] = pulses(".message-flow")
    // It runs, over a trace of its way, and lands.
    expect(
      [...pulse!.querySelectorAll("polyline")].map((line) => line.getAttribute("class")),
    ).toEqual(["message-flow-trace", "message-flow-comet", "message-flow-landing"])
    await expect.poll(() => pulses(".message-flow").length, { timeout: 5000 }).toBe(0)
  })

  it("runs through the Grid's gutters between the windows, and only lands on the tab", async () => {
    await openMessagesDemo()
    await chooseView("Grid")
    agentWrites("crow", "moth", "Two notes on CartSummary.")
    await expect.poll(() => pulses(".grid-message-flow").length).toBe(1)
    expect(pulses(".grid-message-flow")[0]!.hasAttribute("data-lands-only")).toBe(false)
    expect(pulses(".message-flow")[0]?.hasAttribute("data-lands-only")).toBe(true)
  })
})

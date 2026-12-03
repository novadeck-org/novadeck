import { describe, expect, it } from "vitest"

import { split } from "./duplex.js"
import { fakeChannel } from "./testing.js"

const context = describe

const bytes = (...values: number[]) => Uint8Array.from(values)

describe("split", () => {
  it("tags what each half sends with the half of the far end it is for", () => {
    const { channel, sent } = fakeChannel()
    const { client, server } = split(channel)
    client.send("call")
    server.send("answer")
    client.send(bytes(1, 2))
    expect(sent).toEqual(["qcall", "ranswer", bytes(0x71, 1, 2)])
  })

  it("hands each frame to the half it is for, without its tag", () => {
    const far = fakeChannel()
    const { client, server } = split(far.channel)
    const calls: unknown[] = []
    const answers: unknown[] = []
    client.listen((data) => answers.push(data))
    server.listen((data) => calls.push(data))
    far.receive("qcall")
    far.receive("ranswer")
    far.receive(bytes(0x72, 9).buffer)
    expect(calls).toEqual(["call"])
    expect(answers).toEqual(["answer", bytes(9)])
  })

  context("when a half has no reader yet", () => {
    it("keeps its frames, in order, until it has one", () => {
      const far = fakeChannel()
      const { server } = split(far.channel)
      far.receive("qfirst")
      far.receive("qsecond")
      const calls: unknown[] = []
      server.listen((data) => calls.push(data))
      far.receive("qthird")
      expect(calls).toEqual(["first", "second", "third"])
      expect(far.channel.open).toBe(true)
    })

    it("ends the channel past the frames it keeps: no reader is coming", () => {
      const far = fakeChannel()
      split(far.channel)
      for (let frame = 0; frame < 16; frame += 1) far.receive("qcall")
      expect(far.channel.open).toBe(true)
      far.receive("qcall")
      expect(far.channel.open).toBe(false)
    })

    it("ends the channel past the bytes it keeps", () => {
      const far = fakeChannel()
      split(far.channel)
      const call = (length: number) => {
        const frame = new Uint8Array(length + 1)
        frame[0] = 0x71
        return frame.buffer
      }
      far.receive(call(512 * 1024))
      expect(far.channel.open).toBe(true)
      far.receive(call(600 * 1024))
      expect(far.channel.open).toBe(false)
    })

    it("keeps nothing for the client half: an answer before a call ends the channel", () => {
      const far = fakeChannel()
      split(far.channel)
      far.receive("ranswer")
      expect(far.channel.open).toBe(false)
    })
  })

  it("ends the channel on a frame it can't place, as from a client that speaks untagged", () => {
    for (const frame of ['{"i":"0"}', "", bytes(0x7b, 1).buffer, new ArrayBuffer(0), 42]) {
      const far = fakeChannel()
      split(far.channel).server.listen(() => {})
      far.receive(frame)
      expect({ frame, open: far.channel.open }).toEqual({ frame, open: false })
    }
  })

  it("shares the channel's fate: closing either half closes it, and both see it closed", async () => {
    const far = fakeChannel()
    const { client, server } = split(far.channel)
    client.close()
    expect(far.channel.open).toBe(false)
    expect(server.open).toBe(false)
    await expect(server.closed).resolves.toBeUndefined()
  })

  it("gives a half one reader", () => {
    const { server } = split(fakeChannel().channel)
    server.listen(() => {})
    expect(() => server.listen(() => {})).toThrow("one reader")
  })
})

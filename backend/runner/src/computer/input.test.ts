import { agentNames } from "@novadeck/protocol"
import { vi } from "vitest"

import type { Record } from "../terminals/record.js"
import { describe, expect, it } from "../test.js"
import { fromWindow, writeInput } from "./input.js"

describe("Computer input", () => {
  it.each(agentNames)(
    "allows ordinary %s typing but refuses keys in a pending dialog",
    async (agent) => {
      const input = vi.fn<(data: string) => void>()
      const terminalId = "target"
      const pending: unknown[] = []
      const record = {
        summary: { id: terminalId },
        terminal: { input },
        bound: { binding: { agent }, activity: { pending } },
      } as unknown as Record
      const send = (data: string) =>
        fromWindow({ terminalId, by: "agent" }, () => writeInput(record, data))
      send("draft")
      for (const kind of ["permission", "question", "plan"]) {
        pending.push({ kind })
        expect(() => send("1")).toThrow("Only the person")
        expect(() => send("\r")).toThrow("Only the person")
        pending.pop()
      }
      const waiting = fromWindow({ terminalId, by: "agent" }, async () => {
        await Promise.resolve()
        writeInput(record, "\r")
      })
      pending.push({ kind: "permission" })
      await expect(waiting).rejects.toThrow("Only the person")
      fromWindow({ terminalId }, () => writeInput(record, "phone"))
      expect(input.mock.calls.map(([text]) => text)).toEqual(["draft", "phone"])
    },
  )

  it("refuses a chat submission or interrupt that would set a question aside", () => {
    const run = vi.fn<() => void>()
    expect(() =>
      fromWindow({ terminalId: "target", by: "agent", setAside: ["question"] }, run),
    ).toThrow("Only the person")
    expect(run).not.toHaveBeenCalled()
  })
})

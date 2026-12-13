import { connect } from "@novadeck/wire/client"
import { vi } from "vitest"

import { runLinkCommand } from "./link-command.js"
import { describe, expect, it } from "./test.js"

vi.mock("@novadeck/wire/client", async (original) => ({
  ...(await original<typeof import("@novadeck/wire/client")>()),
  connect: vi.fn<typeof connect>(),
}))

const self = { id: "00000000-0000-4000-8000-000000000001", name: "server" }
const peer = { id: "00000000-0000-4000-8000-000000000002", name: "laptop" }
const setup = (machines: string | undefined, shared: boolean) => {
  const view = {
    slot: "a".repeat(26),
    self,
    members: [self, ...(shared ? [peer] : [])].map((runner) => ({ runner })),
  }
  const pool = vi.fn<() => Promise<typeof view>>().mockResolvedValue(view)
  const client = {
    preferences: { get: async () => ({ values: { machines } }) },
    machines: { pool },
    tunnel: {
      status: async () => ({ connected: true }),
      get: async () => ({ relay: null }),
      invite: async () => ({ url: "https://abc.relay.example/#pair=2.ABCD", expiresAt: 0 }),
    },
  }
  const close = vi.fn<() => void>()
  vi.mocked(connect).mockResolvedValue({ session: () => ({ client }), close } as never)
  const lines: string[] = []
  const run = () =>
    runLinkCommand(["tunnel", "invite"], { token: "link-command-test-only" }, (line) =>
      lines.push(line),
    )
  return { client, close, lines, run }
}

describe("the server command's pairing scope", () => {
  for (const [machines, shared, expected] of [
    ["true", true, true],
    ["false", true, false],
    [undefined, true, false],
    ["true", false, false],
  ] as const)
    it(`uses shared words only with Machines=${machines} and shared=${shared}`, async () => {
      const command = setup(machines, shared)
      expect(await command.run()).toBe(0)
      const [warning, promise] = command.lines.slice(-2)
      expect(warning).toBe(
        expected
          ? "Whoever uses it first gets the terminals on all your machines. Treat it like a password."
          : "Whoever uses it first gets this computer's terminals. Treat it like a password.",
      )
      expect(promise).toContain(
        expected
          ? "access to your machines, terminals included"
          : "access to this computer, terminals included",
      )
      expect(command.client.machines.pool).toHaveBeenCalledTimes(machines === "true" ? 1 : 0)
      expect(command.close).toHaveBeenCalledOnce()
    })

  it("keeps the original words when an older runner cannot report shared membership", async () => {
    const command = setup("true", true)
    command.client.machines.pool.mockRejectedValue(new Error("UNSUPPORTED"))
    expect(await command.run()).toBe(0)
    expect(command.lines.at(-2)).toContain("this computer's terminals")
  })
})

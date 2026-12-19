import { inviteCode } from "@novadeck/protocol"

import { DomainError } from "../errors.js"
import { describe, expect, it } from "../test.js"
import { runCommand, usage, type CommandRunner } from "./commands.js"

const invite = {
  runner: { id: "00000000-0000-4000-8000-000000000001", name: "laptop" },
  url: "wss://laptop.example/api/link",
  invite: "nvi_one.secret",
  expiresAt: Date.UTC(2026, 11, 19, 12),
}

// A runner with Machines on, and the joins it was asked for.
const asked = (overrides: Partial<CommandRunner["links"]> = {}, machines = true) => {
  const joins: string[][] = []
  const ways: unknown[] = []
  const lines: string[] = []
  const runner: CommandRunner = {
    machines: () => machines,
    links: {
      invite: async (way) => {
        ways.push(way)
        return invite
      },
      join: async (address, code) => {
        joins.push([address, code])
        return { name: "vps", word: "vps-2" }
      },
      ...overrides,
    },
  }
  return {
    joins,
    ways,
    lines,
    run: (...args: string[]) => runCommand(args, runner, (line) => lines.push(line)),
  }
}

describe("novadeck's commands", () => {
  it("print an invite's code alone on the last line, so it can be copied or piped", async () => {
    const { run, lines } = asked()
    expect(await run("invite")).toBe(0)
    expect(lines[0]).toContain("links another computer to laptop")
    expect(lines.at(-1)).toBe(inviteCode(invite))
  })

  it("leave how an invite is reached to the runner, unless told which", async () => {
    const { run, ways } = asked()
    await run("invite")
    await run("invite", "--relay")
    await run("invite", "--direct")
    expect(ways).toEqual([undefined, "relay", "direct"])
    for (const args of [["--other"], ["--relay", "--direct"], ["toString"]])
      // eslint-disable-next-line no-await-in-loop -- One command after another.
      expect(await run("invite", ...args)).toBe(2)
    expect(ways).toHaveLength(3)
  })

  it("join with a whole code, and name the machine as the app does", async () => {
    const { run, lines, joins } = asked()
    expect(await run("join", inviteCode(invite))).toBe(0)
    expect(joins).toEqual([[invite.url, invite.invite]])
    expect(lines).toEqual(["Linked to vps-2."])
  })

  it("refuse text that is no code before reaching for any computer", async () => {
    const { run, lines, joins } = asked()
    expect(await run("join", "laptop")).toBe(1)
    expect(lines).toEqual(["That isn't an invite code. Copy all of it from the other computer."])
    expect(joins).toEqual([])
  })

  it("do nothing while Machines is off, and say where it's turned on", async () => {
    for (const args of [["invite"], ["join", inviteCode(invite)]]) {
      const { run, lines, joins } = asked({}, false)
      // eslint-disable-next-line no-await-in-loop -- Two commands, one after another.
      expect(await run(...args)).toBe(1)
      expect(lines.join()).toContain("Turn on Use Machines in Preferences > Machines.")
      expect(joins).toEqual([])
    }
  })

  it("say why the runner refused, and leave any other failure to the caller", async () => {
    const refused = asked({
      invite: () => {
        throw new DomainError("CONFLICT", "No address.")
      },
    })
    expect(await refused.run("invite")).toBe(1)
    expect(refused.lines).toEqual(["No address."])
    const broken = asked({ join: () => Promise.reject(new Error("a bug")) })
    await expect(broken.run("join", inviteCode(invite))).rejects.toThrow("a bug")
  })

  it("show how they're used, as a mistake unless help was asked for", async () => {
    for (const [code, ...args] of [
      [0, "help"],
      [2, "join"],
      [2, "invite", "now"],
      [2, "later"],
    ] as const) {
      const { run, lines } = asked()
      // eslint-disable-next-line no-await-in-loop -- A few commands, one after another.
      expect(await run(...args)).toBe(code)
      expect(lines).toEqual(usage)
    }
  })
})

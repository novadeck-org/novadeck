// What `novadeck <command>` does for the person in a shell on this computer, against the runner
// already running here: `invite` prints a code another computer links to this one with, and
// `join <code>` links this one to the computer that made a code. The words a server's own
// command prints are link-command.ts's, which asks a server's runner over its API.
import { inviteCode, readInviteCode, type Machine, type MachineInvite } from "@novadeck/protocol"

import { DomainError } from "../errors.js"

/** The commands `novadeck` hands the runner; anything else is the app's own. */
export const runnerCommands = ["invite", "join", "help"] as const

/** How the computer that takes an invite reaches this one: through a relay, or directly. */
export type InviteWay = "relay" | "direct"

/** What the commands ask of the runner. */
export type CommandRunner = {
  /** Whether the person's Machines switch is on here. */
  machines(): boolean
  readonly links: {
    invite(way?: InviteWay): Promise<MachineInvite>
    join(address: string, invite: string): Promise<Pick<Machine, "name" | "word">>
  }
}

export const usage = [
  "Usage: novadeck <command>",
  "",
  "  invite        Print a code that links another computer to this one",
  // In quotes, as zsh may read the code's # as a pattern.
  '  join "<code>" Link this computer to the one that made the code',
  "  help          Show this",
  "",
  "An invite uses Direct access where it's on in Preferences > Machines, and otherwise the relay",
  "set there. To pick for one invite: novadeck invite --direct, or novadeck invite --relay.",
]

const ways: ReadonlyMap<string, InviteWay> = new Map([
  ["--relay", "relay"],
  ["--direct", "direct"],
])

const machinesOff = "Machines is off. Turn on Use Machines in Preferences > Machines."

/** Runs `args` against `runner`, writing each line to `out`; resolves the exit code. */
export const runCommand = async (
  args: readonly string[],
  runner: CommandRunner,
  out: (line: string) => void,
): Promise<number> => {
  const [command, ...rest] = args
  const say = (code: number, ...lines: readonly string[]): number => {
    for (const line of lines) out(line)
    return code
  }
  if (command === "help" && rest.length === 0) return say(0, ...usage)
  const joining = command === "join" && rest.length === 1
  const way = ways.get(rest[0] ?? "")
  const inviting =
    command === "invite" && (rest.length === 0 || (rest.length === 1 && way !== undefined))
  if (!joining && !inviting) return say(2, ...usage)
  if (!runner.machines()) return say(1, machinesOff)
  try {
    if (joining) {
      const code = readInviteCode(rest[0]!)
      if (code === undefined)
        return say(1, "That isn't an invite code. Copy all of it from the other computer.")
      const machine = await runner.links.join(code.url, code.invite)
      return say(0, `Linked to ${machine.word}.`)
    }
    const invite = await runner.links.invite(way)
    return say(
      0,
      `This code links another computer to ${invite.runner.name}. It works once, until ${new Date(invite.expiresAt).toLocaleTimeString()}.`,
      'On the other computer, paste it in Preferences > Machines or run novadeck join "<code>".',
      "",
      inviteCode(invite),
    )
  } catch (error) {
    if (error instanceof DomainError) return say(1, error.message)
    throw error
  }
}

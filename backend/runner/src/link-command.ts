// The runner's link commands, for a runner no UI reaches, as one on a server: `invite` prints
// an invite code for another runner to join with, `join <code>` links to the runner that made
// one, and `sign-in` prints a sign-in link for a phone or browser (turning Machines on). Each
// asks the runner already running here, over its own API, as the owner.
import {
  answerReaders,
  compatibility,
  contract,
  inviteCode,
  readInviteCode,
} from "@novadeck/protocol"
import { connect, websocket } from "@novadeck/wire/client"

import type { ServerOptions } from "./server.js"

/** The commands `cli.ts` hands here, by their first argument. */
export const linkCommands = ["invite", "join", "sign-in"] as const

const usage =
  "Usage: the runner's command with invite, sign-in, or join <invite code>, as pnpm --filter @novadeck/runner start invite"

/**
 * Runs `args` (`invite`, or `join <code>`) against the runner listening as `config` says,
 * writing what to show to `out`; resolves the exit code.
 */
export const runLinkCommand = async (
  args: readonly string[],
  config: ServerOptions,
  out: (line: string) => void,
): Promise<number> => {
  const [command, code] = args
  if (config.token === undefined) {
    out("Set NOVADECK_TOKEN, as for the runner itself: the command asks the runner with it.")
    return 1
  }
  const joining = command === "join" ? readInviteCode(code ?? "") : undefined
  if (command !== "invite" && command !== "sign-in" && joining === undefined) {
    out(
      command === "join"
        ? "That isn't an invite code: copy it whole from the other runner."
        : usage,
    )
    return 1
  }
  const host =
    config.hostname === "0.0.0.0" || config.hostname === undefined ? "127.0.0.1" : config.hostname
  const at = host.includes(":") ? `[${host}]` : host
  let connection
  try {
    connection = await connect({
      contract,
      transport: websocket(`ws://${at}:${config.port ?? 8787}/api/rpc`, { token: config.token }),
      revision: compatibility.revision,
      oldestServer: compatibility.oldestRunner,
      outputs: answerReaders,
      signal: AbortSignal.timeout(10_000),
    })
  } catch {
    out(
      `No runner answered at ${at}:${config.port ?? 8787}: start it first, with the same settings.`,
    )
    return 1
  }
  try {
    const { client } = connection.session()
    if (joining !== undefined) {
      const machine = await client.machines.join(joining)
      out(`Linked to ${machine.name}, as "${machine.word}".`)
      return 0
    }
    if (command === "sign-in") {
      // Asking for a sign-in on one's own server is opting in: the command turns the person's
      // Machines switch on, stamped now as a change in a window is, so a server no desktop
      // follows yet works too.
      const { values } = await client.preferences.get()
      if (values.machines !== "true") {
        await client.preferences.set({
          key: "machines",
          value: "true",
          writer: "novadeck-runner sign-in",
          at: Date.now(),
        })
        out(
          "Machines is on now; it shows in Preferences > Experimental on your other machines too.",
        )
      }
      const link = await client.devices.invite()
      out(
        `A sign-in link for a phone or browser, good once until ${new Date(link.expiresAt).toLocaleTimeString()}.`,
      )
      out(`Open it there, or type the code ${link.code} on the page.`)
      out("")
      out(link.url)
      return 0
    }
    const invite = await client.machines.invite()
    out(
      `An invite to link to ${invite.runner.name}, good until ${new Date(invite.expiresAt).toLocaleTimeString()}.`,
    )
    out(
      "On the other runner, paste it into Preferences > Machines, or give it to the runner's command after join.",
    )
    out("")
    out(inviteCode(invite))
    return 0
  } catch (error) {
    out(error instanceof Error ? error.message : String(error))
    return 1
  } finally {
    connection.close()
  }
}

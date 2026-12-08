// The runner's link commands, for a runner no UI reaches, as one on a server: `invite` prints
// an invite code for another runner to join with, `join <code>` links to the runner that made
// one, `sign-in` prints a sign-in link for a phone or browser (turning Machines on), and
// `tunnel on|off|status|invite|forget` reaches it from a phone anywhere, through a relay. Each
// asks the runner already running here, over its own API, as the owner.
import {
  answerReaders,
  compatibility,
  contract,
  inviteCode,
  readInviteCode,
} from "@novadeck/protocol"
import { connect, websocket } from "@novadeck/wire/client"
import { renderUnicodeCompact } from "uqr"

import type { ServerOptions } from "./server.js"

/** The commands `cli.ts` hands here, by their first argument. */
export const linkCommands = ["invite", "join", "sign-in", "tunnel"] as const

const usage =
  "Usage: the runner's command with invite, sign-in, join <invite code>, or tunnel on|off|status|invite|forget, as pnpm --filter @novadeck/runner start invite"

// What `tunnel` takes after it.
const tunnelCommands = ["on", "off", "status", "invite", "forget"] as const

type Client =
  Awaited<ReturnType<typeof connect<typeof contract>>> extends {
    session(): { client: infer C }
  }
    ? C
    : never

/** Resolves once the tunnel is connected or names a problem, or at `until`. */
const settled = async (client: Client, until: number): Promise<void> => {
  const status = await client.tunnel.status()
  if (status.connected || status.problem !== undefined || Date.now() >= until) return
  await new Promise((resolve) => setTimeout(resolve, 250))
  return settled(client, until)
}

/** The tunnel's command (`tunnel on|off|status|invite|forget`), as the owner. */
const runTunnel = async (
  client: Client,
  command: (typeof tunnelCommands)[number],
  out: (line: string) => void,
): Promise<number> => {
  if (command === "on" || command === "off") {
    await client.tunnel.set({ enabled: command === "on" })
    out(
      command === "on" ? "The tunnel is on." : "The tunnel is off; every phone's connection ended.",
    )
    if (command === "off") return 0
    // Until the relay admits this computer or says why not, up to 10 s, so the status says how
    // it went.
    await settled(client, Date.now() + 10_000)
  }
  if (command === "forget") {
    const { phones } = await client.tunnel.forget()
    out(`Every phone was forgotten (${phones} signed out). The slot is new: pair again.`)
    return 0
  }
  if (command === "invite") {
    const link = await client.tunnel.invite()
    out(
      `A pairing link for a phone, good once until ${new Date(link.expiresAt).toLocaleTimeString()}.`,
    )
    out("Scan it with the phone's camera, or open the link there.")
    out("")
    out(renderUnicodeCompact(link.url, { border: 2, ecc: "M" }))
    out(link.url)
    return 0
  }
  const status = await client.tunnel.status()
  out(`Tunnel: ${status.enabled ? "on" : "off"}`)
  out(`Relay: ${status.relay}${status.mode === null ? "" : ` (${status.mode} mode)`}`)
  // The origin is known once the relay's layout is read.
  if (status.slot !== null)
    out(`Slot: ${status.slot}${status.origin === null ? "" : ` at ${status.origin}`}`)
  out(`Connected: ${status.connected ? "yes" : "no"}; relay ${status.relayState}`)
  if (status.problem !== undefined) out(status.problem)
  out(`Phones paired: ${status.phones}`)
  return 0
}

/**
 * Runs `args` (`invite`, `sign-in`, `join <code>` or `tunnel <command>`) against the runner listening as `config` says,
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
  const tunnelCommand =
    command === "tunnel" ? tunnelCommands.find((each) => each === (code ?? "status")) : undefined
  if (command === "tunnel" && tunnelCommand === undefined) {
    out("Usage: tunnel on, off, status, invite or forget.")
    return 1
  }
  if (
    command !== "invite" &&
    command !== "sign-in" &&
    joining === undefined &&
    tunnelCommand === undefined
  ) {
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
    if (tunnelCommand !== undefined) return await runTunnel(client, tunnelCommand, out)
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

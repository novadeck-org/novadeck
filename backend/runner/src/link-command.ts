// The runner's link commands, for a runner no UI reaches, as one on a server: `invite` prints
// an invite code for another runner to join with, `join <code>` links to the runner that made
// one, `sign-in` prints a sign-in link for a phone or browser (turning Machines on), `sign-ins`
// tells who signed in lately and marks them read, `sign-out <device>` signs one of them out,
// and `tunnel on|off|status|invite|forget` reaches it from a phone anywhere, through a relay. Each asks the runner already running here,
// over its own API, as the owner.
import {
  answerReaders,
  compatibility,
  contract,
  inviteCode,
  readInviteCode,
} from "@novadeck/protocol"
import type { Device, DeviceSignIn } from "@novadeck/protocol"
import {
  forgetDescription,
  localPairingWarning,
  pairingWarning,
  promiseText,
  takeOverDescription,
} from "@novadeck/protocol/tunnel-words"
import { connect, websocket } from "@novadeck/wire/client"
import { renderUnicodeCompact } from "uqr"

import type { ServerOptions } from "./server.js"

/** The commands `cli.ts` hands here, by their first argument. */
export const linkCommands = ["invite", "join", "sign-in", "sign-ins", "sign-out", "tunnel"] as const

const usage =
  "Usage: the runner's command with invite, sign-in, sign-ins, sign-out <device>, join <invite code>, or tunnel <command>, as pnpm --filter @novadeck/runner start invite"

// What `tunnel` takes after it.
const tunnelCommands = ["on", "off", "status", "invite", "forget", "secret", "take-over"] as const

const tunnelUsage =
  "Usage: tunnel on, off, status, invite, forget, secret (the relay's owner secret, read from the input) or take-over [--yes]."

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

/** The first line `input` gives, with no line ending. */
const readLine = async (input: NodeJS.ReadableStream): Promise<string> => {
  let text = ""
  for await (const chunk of input) {
    text += String(chunk)
    if (text.includes("\n")) break
  }
  return text.split(/\r?\n/)[0]!
}

/**
 * What `tunnel forget` says before it acts, as Preferences' confirm does: a relay that serves
 * each computer at its own address (no binding) gives a new one, and a one-computer relay keeps
 * its address and says what a hacked computer calls for there. Nothing while the relay's layout
 * isn't known (no origin), where Preferences offers no Forget and either could be wrong.
 */
export const forgetWords = (
  status: Pick<Status, "origin" | "binding" | "phones">,
): string | undefined =>
  status.origin === null ? undefined : forgetDescription(status.phones, status.binding === null)

/**
 * What `tunnel take-over` says before it asks: Preferences' confirm where the relay serves
 * another computer, as only then does Preferences offer it; else what taking over does, without
 * claiming another computer holds it.
 */
export const takeOverWords = (status: Pick<Status, "binding">): string =>
  status.binding === "other"
    ? takeOverDescription
    : "Taking the relay over moves it to this computer: any computer it serves now is cut off, and its phones stop reaching it."

/**
 * A pairing link as `tunnel invite` prints it: its QR code, the link and the code, then what
 * Preferences says under its code: what the code gives, and whom the phone's page trusts
 * (`relay`, null for Novadeck's).
 */
export const printInvite = (
  link: { readonly url: string; readonly expiresAt: number },
  relay: string | null,
  out: (line: string) => void,
  shared = false,
): void => {
  out(
    `A pairing link for a phone, good once until ${new Date(link.expiresAt).toLocaleTimeString()}.`,
  )
  out("Scan it with the phone's camera, or open the link there. Any earlier link stops working.")
  out("")
  // A quiet zone of 4 modules, as the QR spec asks, so every scanner finds it.
  out(renderUnicodeCompact(link.url, { border: 4, ecc: "M" }))
  out(link.url)
  // The code, for a phone that has the slot's page already: typed into its sign-in form.
  out(`Or type the code ${link.url.slice(link.url.lastIndexOf(".") + 1)} on the phone's page.`)
  out("")
  out(shared ? pairingWarning : localPairingWarning)
  out(promiseText(relay, shared))
}

// A plain link or a slot belonging to this server alone does not share its terminals.
const sharedPairing = async (client: Client): Promise<boolean> => {
  try {
    const { values } = await client.preferences.get()
    if (values.machines !== "true") return false
    const view = await client.machines.pool()
    return view.slot !== null && view.members.some((member) => member.runner.id !== view.self.id)
  } catch {
    // Older runners and an unavailable pool cannot establish that this server is shared.
    return false
  }
}

/**
 * The tunnel's command, as the owner: `on` (waiting up to 10 s for the relay, and failing
 * unless it admits this computer), `off`, `status`, `invite`, `forget`, `secret` (an owner-mode
 * relay's secret, read from `input` so it's in no shell history or process list) and
 * `take-over` (a relay that serves one computer at a time serves this one, once the person
 * confirms: `--yes`, or y at the prompt).
 */
const runTunnel = async (
  client: Client,
  command: (typeof tunnelCommands)[number],
  out: (line: string) => void,
  input: NodeJS.ReadableStream,
  yes: boolean,
): Promise<number> => {
  const before = await client.tunnel.status()
  if (command === "take-over") {
    // Said before anything changes: the other computer loses the relay.
    out(takeOverWords(before))
    if (!yes) {
      if (!("isTTY" in input && input.isTTY === true)) {
        out("Run it again with --yes to take it over.")
        return 1
      }
      out("Take it over? (y/N)")
      if (!/^\s*y(es)?\s*$/i.test(await readLine(input))) {
        out("Nothing changed.")
        return 1
      }
    }
  }
  if (command === "off") {
    if (!before.enabled) return (out("The tunnel is off already."), 0)
    await client.tunnel.set({ enabled: false })
    out("The tunnel is off; every phone's connection ended.")
    return 0
  }
  if (command === "forget") {
    if (before.slot === null) return (out("Nothing to forget: the tunnel was never on."), 0)
    const said = forgetWords(before)
    if (said !== undefined) out(said)
    const { phones } = await client.tunnel.forget()
    out(`Every phone was forgotten (${phones} signed out). The slot is new: pair again.`)
    return 0
  }
  if (command === "secret") {
    if ("isTTY" in input && input.isTTY === true) out("Paste the relay's secret, then Enter:")
    const secret = await readLine(input)
    await client.tunnel.set({ secret })
    out("The relay's secret is set; it's tried at the next admission.")
    return 0
  }
  if (command === "invite") {
    const link = await client.tunnel.invite()
    printInvite(link, (await client.tunnel.get()).relay, out, await sharedPairing(client))
    return 0
  }
  if (command === "on" || command === "take-over") {
    if (command === "on") await client.tunnel.set({ enabled: true })
    else await client.tunnel.set({ rebind: true })
    out(command === "on" ? "The tunnel is on." : "This computer takes the relay over.")
    // Until the relay admits this computer or says why not, up to 10 s.
    await settled(client, Date.now() + 10_000)
    const after = await client.tunnel.status()
    printStatus(after, out)
    if (after.connected) return 0
    if (after.problem === undefined) out("Not connected yet after 10 s: see tunnel status.")
    return 1
  }
  printStatus(before, out)
  return 0
}

type Status = Awaited<ReturnType<Client["tunnel"]["status"]>>

const printStatus = (status: Status, out: (line: string) => void): void => {
  out(`Tunnel: ${status.enabled ? "on" : "off"}`)
  out(`Relay: ${status.relay}${status.mode === null ? "" : ` (${status.mode} mode)`}`)
  // The origin is known once the relay's layout is read.
  if (status.slot !== null)
    out(`Slot: ${status.slot}${status.origin === null ? "" : ` at ${status.origin}`}`)
  out(`Connected: ${status.connected ? "yes" : "no"}; relay ${status.relayState}`)
  if (status.problem !== undefined) out(status.problem)
  if (status.binding === "other")
    out("tunnel take-over makes the relay serve this computer instead; the other one is cut off.")
  out(`Phones paired: ${status.phones}`)
}

// How `sign-ins` names the command that signs one device out, in its hint.
const signOutCommand = "novadeck-server sign-out"

// How long a start of a device's id names it: `sign-out` takes no shorter one.
const shortestId = 4

/**
 * What `sign-out` takes to name `device` among `devices`, as `sign-ins`' hint prints it: its name
 * where no other is called the same, else the start of its id, 8 characters. A name the shell
 * would split or read is quoted; spaces alone aren't, as `sign-out` joins its words.
 */
export const signOutWord = (device: Pick<Device, "id" | "name">, devices: readonly Device[]) => {
  const named = devices.filter(({ name }) => name.toLowerCase() === device.name.toLowerCase())
  if (named.length > 1) return device.id.slice(0, 8)
  // No `=`: zsh reads a word starting with it as a command's path.
  return /^[\w.,:@%+/-]+( [\w.,:@%+/-]+)*$/.test(device.name)
    ? device.name
    : `'${device.name.replaceAll("'", "'\\''")}'`
}

/**
 * The device `words` name among `devices`: by its exact name, else by the start of its id (as a
 * hint names one whose name another shares, so no name in another case takes its place), else by
 * its name in any case; or what to say where none, or several, are.
 */
export const deviceNamed = (
  words: string,
  devices: readonly Device[],
): { readonly device: Device } | { readonly said: readonly string[] } => {
  const exact = devices.filter(({ name }) => name === words)
  const byId = words.length >= shortestId ? devices.filter(({ id }) => id.startsWith(words)) : []
  const found =
    exact.length > 0
      ? exact
      : byId.length > 0
        ? byId
        : devices.filter(({ name }) => name.toLowerCase() === words.toLowerCase())
  if (found.length === 1) return { device: found[0]! }
  if (found.length > 1)
    return {
      said: [
        `${found.length} devices go by ${words}. Sign one out by the start of its id:`,
        ...found.map(
          ({ id, name, createdAt }) =>
            `${id.slice(0, 8)}  ${name}, signed in ${new Date(createdAt).toLocaleString()}`,
        ),
      ],
    }
  if (devices.length === 0) return { said: ["No phone or browser is signed in here."] }
  return {
    said: [
      `No device here is called ${words}. Signed in now: ${devices.map(({ name }) => name).join(", ")}.`,
    ],
  }
}

/**
 * Signs the device `words` names out, as the owner (`devices.revoke`): its sessions end at once,
 * so a tab of it open now drops to the sign-in page.
 */
const signOut = async (
  client: Client,
  words: string,
  out: (line: string) => void,
): Promise<number> => {
  const found = deviceNamed(words, await client.devices.list())
  if ("said" in found) {
    for (const line of found.said) out(line)
    return 1
  }
  await client.devices.revoke({ id: found.device.id })
  out(`Signed out ${found.device.name}. Any tab it has open ends now.`)
  return 0
}

/**
 * The phones and browsers that signed in lately, newest first, those not read yet marked new, and
 * then read: the owner's word that the person was told (revision 48), as only the owner gives it,
 * and on a server no desktop follows, this command is where the owner is. Each new one still
 * signed in ends it with how to sign it out, as the Inbox's note does.
 */
const signIns = async (client: Client, out: (line: string) => void): Promise<number> => {
  const feed = await client.devices.signIns()
  let told: readonly DeviceSignIn[]
  try {
    // The feed's first answer is the whole list.
    const first = await feed.next()
    told = first.done === true ? [] : first.value
  } finally {
    await feed.return?.(undefined)
  }
  if (told.length === 0) {
    out("No phone or browser has signed in here lately.")
    return 0
  }
  for (const { device, at, read } of told)
    out(`${new Date(at).toLocaleString()}  ${device.name}${read ? "" : "  (new)"}`)
  const unread = told.filter(({ read }) => !read)
  if (unread.length === 0) return 0
  // Read first, so the hints below can't keep the person's word from being given.
  await client.devices.readSignIns({ ids: unread.map(({ id }) => id) })
  // Named as they are now, once each: one renamed, or signed out since, is named so or not at all.
  const devices = await client.devices.list()
  const fresh = [...new Set(unread.map(({ device }) => device.id))]
    .map((id) => devices.find((device) => device.id === id))
    .filter((device) => device !== undefined)
  if (fresh.length > 0) out("")
  for (const device of fresh)
    out(`Not you? Sign it out: ${signOutCommand} ${signOutWord(device, devices)}`)
  return 0
}

/**
 * Runs `args` (`invite`, `sign-in`, `sign-ins`, `sign-out <device>`, `join <code>` or
 * `tunnel <command>`) against the runner listening as `config` says, writing what to show to
 * `out`; resolves the exit code.
 */
export const runLinkCommand = async (
  args: readonly string[],
  config: ServerOptions,
  out: (line: string) => void,
  // Where `tunnel secret` reads the secret from.
  input: NodeJS.ReadableStream = process.stdin,
): Promise<number> => {
  const [command, code] = args
  if (config.token === undefined) {
    out("Set NOVADECK_TOKEN, as for the runner itself: the command asks the runner with it.")
    return 1
  }
  const joining = command === "join" ? readInviteCode(code ?? "") : undefined
  const tunnelCommand =
    command === "tunnel" ? tunnelCommands.find((each) => each === (code ?? "status")) : undefined
  // Only take-over takes a word after it: --yes.
  const yes = tunnelCommand === "take-over" && args[2] === "--yes"
  if (command === "tunnel" && (tunnelCommand === undefined || args.length > (yes ? 3 : 2))) {
    out(tunnelUsage)
    return 1
  }
  // The device's name may be several words.
  const device = command === "sign-out" ? args.slice(1).join(" ").trim() : undefined
  if (device === "") {
    out("Usage: sign-out <device>, by the name sign-ins prints, or the start of its id.")
    return 1
  }
  if (
    command !== "invite" &&
    command !== "sign-in" &&
    command !== "sign-ins" &&
    device === undefined &&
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
    if (tunnelCommand !== undefined) return await runTunnel(client, tunnelCommand, out, input, yes)
    if (joining !== undefined) {
      const machine = await client.machines.join(joining)
      out(`Linked to ${machine.name}, as "${machine.word}".`)
      return 0
    }
    if (command === "sign-ins") return await signIns(client, out)
    if (device !== undefined) return await signOut(client, device, out)
    if (command === "sign-in") {
      // Asking for a sign-in on one's own server is opting in: the command turns the person's
      // Machines switch on, stamped now as a change in a window is, so a server no desktop
      // follows yet works too.
      const { values } = await client.preferences.get()
      if (values.machines !== "true") {
        await client.preferences.set({
          key: "machines",
          value: "true",
          writer: "sign-in command",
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

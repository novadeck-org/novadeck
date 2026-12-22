import { z } from "zod"

import { id, name } from "./fields.js"
import { openEnum } from "./open.js"
import { poolKeyResult } from "./pool-device.js"
import { poolLinkSince, poolRecoverySince } from "./pool-fields.js"
import { serverState } from "./server.js"

// Machines: other runners this one is linked to, each over one connection both call on
// (dev-docs/backend-api.md, "Machines"; architecture/multi-runner.md, step 1).

/** How many runners one runner links to at once. */
export const maxMachines = 64

/** How many of a machine's projects `machine.projects` lists. */
export const maxMachineProjects = 1000

/** A runner's id, as its handshake's `server` names it: kept for good by its workspace. */
export const runnerId = z.uuid()

/** A runner as another knows it: its id, and the name it gives itself. */
export const runnerRef = z.strictObject({ id: runnerId, name: z.string().min(1).max(64) })

/** The short word a machine goes by on this runner, as "vps": a project's word's shape. */
export const machineWord = z.string().min(1).max(64)

/**
 * Where a link stands, as this runner sees it: `connected` both ways; `partly-linked` one way
 * only; `connecting` before its first connection; `unreachable` while it can't be reached;
 * `refused` when the other side refused it (its credential revoked, or another runner
 * answered), which linking again mends; `incompatible` when either is too old for the other.
 */
export const machineState = openEnum(
  ["connecting", "connected", "partly-linked", "unreachable", "refused", "incompatible"],
  { since: 35, unknown: { fallback: "unreachable" } },
)

/**
 * Why a phone or browser can't come in through a machine (`door.reason`): it has no public
 * address (NOVADECK_PUBLIC_URL), no page build, the person's Machines switch is off there, it is
 * a desktop app (no listener), or it can't be reached.
 */
export const doorReasons = ["no-address", "no-page", "off", "desktop", "unreachable"] as const

/**
 * Where a phone or browser comes in through a machine (revision 39): `{ url }`, its page's URL,
 * or `{ reason }`, why it can't; one of the two. A runner says its own (`devices.door`), and
 * tells it to the runners linked to it.
 */
export const door = z.strictObject({
  url: z
    .string()
    .max(2048)
    .regex(/^https?:\/\/[^\s]+$/)
    .optional(),
  reason: openEnum(doorReasons, { since: 39, unknown: { fallback: "unreachable" } }).optional(),
})

/** Readiness for pool access, independent of an ordinary messaging link. */
export const machinePool = openEnum(
  [
    "pending",
    "ready",
    "outdated",
    "insecure-link",
    "merge-required",
    "update-relay",
    "slot-full",
    "conflict",
  ],
  { since: poolRecoverySince, unknown: { fallback: "pending" } },
)

/** A linked runner, as `machines.list` lists it. */
export const machine = z.strictObject({
  // The other runner's id: the real key; its name, as it last said; and its word here.
  id: runnerId,
  name: z.string().min(1).max(64),
  word: machineWord,
  // Where this runner dials it; null where it dials here.
  url: z.string().max(2048).nullable(),
  state: machineState,
  // When the link was made, in epoch ms.
  since: z.number(),
  // The projects it has that this runner doesn't, as its roster last said, kept while it can't
  // be reached; and how many messages this runner keeps for its agents that it hasn't accepted
  // yet (since 36).
  projects: z.array(z.strictObject({ id, name })).max(maxMachineProjects).optional(),
  waiting: z.number().int().nonnegative().optional(),
  // Where a phone or browser comes in through it, as it last told this runner, or why not
  // (since 39); `unreachable` while its link is down.
  door: door.optional(),
  // Its updates, where it is a server install, as it last told this runner: null where it isn't
  // one; absent from one before revision 49. Not updated while the link is down.
  server: serverState.nullable().optional(),
  // Since 52: pool access is distinct from the ordinary messaging link's state.
  pool: machinePool.optional(),
  // Older desktops see the existing conflict state for a rejected join.
  poolProblem: openEnum(
    ["link-again", "sharing-settings", "member-limit", "admission-full", "conflict"],
    {
      since: poolLinkSince,
      unknown: { fallback: "conflict" },
    },
  ).optional(),
  // Since 55, only after an explicit refusal. Older apps keep the pending row.
  machinesOff: z.literal(true).optional(),
  blocking: runnerRef.optional(),
})

/** An invite another runner joins with: one use, ten minutes, shown to the person. */
export const machineInvite = z.strictObject({
  // The runner that made it, and the address the other dials it at.
  runner: runnerRef,
  url: z.string().min(1).max(2048),
  invite: z.string().min(1).max(512),
  // When it stops being good, in epoch ms.
  expiresAt: z.number(),
})

/** What `link.pair` answers: who paired, and the credential the caller dials with from now. */
export const pairedLink = z.strictObject({
  runner: runnerRef,
  credential: z.string().min(1).max(512),
  // Since 50: this newly issued credential was paired over the dialler's verified wss.
  securePair: z.literal(true).optional(),
})

/** Why a frontend got no credential on a linked machine (`machineCredential.refused`). */
export const credentialRefusals = [
  // That machine signed it out (its row revoked there): only the person asking again mints over.
  "signed-out",
  // The link to it isn't up now.
  "unreachable",
  // It runs a Novadeck too old to mint one (below revision 37).
  "outdated",
] as const

/**
 * A device credential a linked runner minted for one of the person's frontends
 * (`machines.credential`): the credential it dials that runner with, or null, with why
 * (`refused`).
 */
export const machineCredential = z.strictObject({
  credential: z.string().min(1).max(512).nullable(),
  // Set where the credential is a ticket, as a web page is given (revision 39): good for one
  // handshake there until then, in epoch ms, and kept nowhere.
  expiresAt: z.number().optional(),
  refused: openEnum(credentialRefusals, {
    since: 37,
    unknown: { fallback: "unreachable" },
  }).optional(),
})

/**
 * What a linked runner answers `link.device`: the credential it minted, or null for a revoke,
 * or where the person signed the device out there and didn't ask to sign in again.
 */
export const linkedCredential = z
  .strictObject({
    credential: z.string().min(1).max(512).nullable(),
    // Set where it is a ticket, for a web page (`machineCredential.expiresAt`).
    expiresAt: z.number().optional(),
    keyResult: poolKeyResult.optional(),
  })
  .refine(
    (answer) =>
      answer.keyResult === undefined ||
      (answer.credential === null && answer.expiresAt === undefined),
    "A key result never carries a credential or ticket expiry.",
  )

export type Machine = z.infer<typeof machine>
export type Door = z.infer<typeof door>
export type DoorReason = (typeof doorReasons)[number]
export type MachineCredential = z.infer<typeof machineCredential>
export type LinkedCredential = z.infer<typeof linkedCredential>
export type CredentialRefusal = (typeof credentialRefusals)[number]
export type MachineState = z.infer<typeof machineState>
export type MachineInvite = z.infer<typeof machineInvite>
export type RunnerRef = z.infer<typeof runnerRef>

/**
 * Where a computer is reached through a relay: its slot there, the slot's origin, and its own
 * public key (base64url), which only it can answer for, whatever the relay does.
 */
export type RelayAddress = {
  readonly origin: string
  readonly slot: string
  readonly hostKey: string
}

const linkPath = "/api/link"

/**
 * A relay address as a link URL, the one form a machine's address is kept, listed and invited in:
 * `wss://<the slot's host>/api/link?slot=<slot>&host=<key>`.
 */
export const relayLinkUrl = ({ origin, slot, hostKey }: RelayAddress): string =>
  `${origin.replace(/^http/, "ws")}${linkPath}?slot=${slot}&host=${hostKey}`

/** The relay address a link URL holds, or `undefined` for one dialled directly. */
export const readRelayLink = (link: string): RelayAddress | undefined => {
  let url: URL
  try {
    url = new URL(link)
  } catch {
    return undefined
  }
  if (!/^(ws|http)s?:$/.test(url.protocol) || url.pathname !== linkPath) return undefined
  const slot = url.searchParams.get("slot")
  const hostKey = url.searchParams.get("host")
  if (slot === null || !/^[a-z2-7]{26}$/.test(slot)) return undefined
  if (hostKey === null || !/^[\w-]{43}$/.test(hostKey)) return undefined
  const secure = url.protocol === "wss:" || url.protocol === "https:"
  return { origin: `${secure ? "https" : "http"}://${url.host}`, slot, hostKey }
}

/**
 * An invite as one line the person copies to the other runner, its address and its invite
 * together: `<url>#<invite>`. A link URL keeps no fragment, so the last `#` divides them.
 */
export const inviteCode = ({ url, invite }: { readonly url: string; readonly invite: string }) =>
  `${url}#${invite}`

/** The address and invite a code holds, or `undefined` for text that isn't one. */
export const readInviteCode = (
  text: string,
): { readonly url: string; readonly invite: string } | undefined => {
  const code = text.trim()
  const at = code.lastIndexOf("#")
  if (at <= 0 || at === code.length - 1) return undefined
  const url = code.slice(0, at)
  const invite = code.slice(at + 1)
  if (!/^(wss?|https?):\/\/\S+$/.test(url) || /\s/.test(invite)) return undefined
  return { url, invite }
}

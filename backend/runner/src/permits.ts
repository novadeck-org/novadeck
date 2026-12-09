import { contract } from "@novadeck/protocol"
import type { Permission, ProvenSession } from "@novadeck/wire/server"

import { mintForbidden } from "./devices/devices.js"

type Node = { readonly [key: string]: unknown }
const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null

// Every procedure's dotted path, with its scope, as its meta says (`.meta({ scope })`).
const scopes = (node: unknown, path: readonly string[] = []): [string, unknown][] => {
  if (!isNode(node)) return []
  if ("~orpc" in node) {
    const meta = (node["~orpc"] as { readonly meta?: Node }).meta
    return [[path.join("."), meta?.scope]]
  }
  return Object.entries(node).flatMap(([key, child]) => scopes(child, [...path, key]))
}

// The procedures of a scope, by dotted path.
const scoped = (wanted: string): ReadonlySet<string> =>
  new Set(
    scopes(contract)
      .filter(([, scope]) => scope === wanted)
      .map(([path]) => path),
  )

/** The procedures only a linked runner may call, by dotted path: those scoped to links. */
export const linkScoped: ReadonlySet<string> = scoped("link")

/** What a device that marks sign-ins read is told: only the owner does (revision 48). */
export const readSignInsForbidden = "Only Novadeck on this computer can mark sign-ins read."

/** What a device that calls a procedure scoped to the owner (`host.*`, `tunnel.*`) is told. */
export const hostForbidden = "Only the app that started this runner, or its owner, can do this."

// The only call an invite may make, and the first a link must make on each connection.
const pairing = "link.pair"
const greeting = "link.hello"

// The procedures only the owner may call, by dotted path, with what anyone else is told.
const ownersOnly: ReadonlyMap<string, string> = new Map([
  ["devices.mint", mintForbidden],
  // A device's sign-in is news for the person (revision 48): one that signed in by a link someone
  // else saw would otherwise read its own note before they do.
  ["devices.readSignIns", readSignInsForbidden],
  // Where this computer is reached is its own app's to say: a phone that came in through the
  // listener can't point it, or the links made at its address, somewhere else.
  ["listener.set", "Only Novadeck on this computer can change who reaches it."],
  ...[...scoped("owner")].map((path): [string, string] => [path, hostForbidden]),
])

/**
 * What a session may call of the runner's contract, which the wire's gate asks before each
 * call (`SessionsOptions.permits`); a refused call is `FORBIDDEN` and the connection goes on.
 * The procedures scoped to links (`linkScoped`) are a linked runner's alone, and it may call
 * nothing else: `link.hello` first on each connection (`greeted` says whether it passed), then
 * the rest, but never `link.pair`, which is an invite's, its only call. The owner may call
 * everything else. A device may call everything else but what only the owner may
 * (`ownersOnly`): it adds no device, doesn't set the listener, and calls none of the procedures
 * scoped to the owner (`host.*`, `tunnel.*`). Which devices it may revoke turns on the id it
 * gives, so that rule stays `Devices.revoke`'s own. A principal no rule names is refused.
 */
export const permits = (
  session: ProvenSession,
  path: readonly string[],
  greeted: (session: ProvenSession) => boolean = () => false,
): Permission => {
  const { principal } = session
  const dotted = path.join(".")
  const linked = linkScoped.has(dotted)
  if ("invite" in principal) return dotted === pairing
  if ("link" in principal) {
    if (!linked || dotted === pairing) return false
    return dotted === greeting || greeted(session) || { forbidden: "Say link.hello first." }
  }
  if (linked) return false
  if ("owner" in principal) return true
  if ("device" in principal) {
    const forbidden = ownersOnly.get(dotted)
    return forbidden === undefined || { forbidden }
  }
  return refuse(principal)
}

// A principal of a kind no rule above names is refused. It takes `never`, so a kind added to
// `Principal` fails to compile here until it has a rule.
const refuse = (_principal: never): Permission => false

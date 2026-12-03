import type { Permission, ProvenSession } from "@novadeck/wire/server"

import { mintForbidden } from "./devices/devices.js"

// The procedures only the owner may call, by dotted path, with what anyone else is told.
const ownersOnly: ReadonlyMap<string, string> = new Map([["devices.mint", mintForbidden]])

/**
 * What a session may call of the runner's contract, which the wire's gate asks before each
 * call (`SessionsOptions.permits`); a refused call is `FORBIDDEN` and the connection goes on.
 * The owner may call everything. A device may call everything but what only the owner may
 * (`ownersOnly`): it adds no device. Which devices it may revoke turns on the id it gives, so
 * that rule stays `Devices.revoke`'s own. A linked runner and an invite call only what the
 * contract gives links, which it doesn't yet: they are refused everything. A principal no rule
 * names is refused.
 */
export const permits = (session: ProvenSession, path: readonly string[]): Permission => {
  const { principal } = session
  if ("owner" in principal) return true
  if ("device" in principal) {
    const forbidden = ownersOnly.get(path.join("."))
    return forbidden === undefined || { forbidden }
  }
  if ("link" in principal || "invite" in principal) return false
  return refuse(principal)
}

// A principal of a kind no rule above names is refused. It takes `never`, so a kind added to
// `Principal` fails to compile here until it has a rule.
const refuse = (_principal: never): Permission => false

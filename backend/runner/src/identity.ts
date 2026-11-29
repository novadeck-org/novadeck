// Who a runner is, which its handshake tells every client (`@novadeck/wire`'s `server`): an id
// the workspace keeps for good, where the epoch names only one lifetime, and a name a person
// knows it by, its machine's unless one is set (NOVADECK_RUNNER_NAME).
import { hostname } from "node:os"

import type { ServerIdentity } from "@novadeck/wire/server"

/** The most characters a runner's name has, as the handshake takes it. */
export const runnerNameMost = 64

// The name a runner falls back to where neither a name nor its machine's says anything.
const fallbackName = "Novadeck"

/**
 * `text` as a runner's name: on one line, its runs of white space, control and format characters
 * (as a zero-width space, or a right-to-left override that would turn it round) made one space, trimmed, and cut to `runnerNameMost` UTF-16 units, as the handshake counts them,
 * never inside a character; empty where nothing is left.
 */
export const runnerNameOf = (text: string): string => {
  let name = ""
  for (const character of text.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim()) {
    if (name.length + character.length > runnerNameMost) break
    name += character
  }
  return name.trim()
}

/** The runner's identity: its kept `id`, and `name` where one is set, else its machine's. */
export const runnerIdentity = (
  id: string,
  name: string | undefined,
  machine: () => string = hostname,
): ServerIdentity => {
  const machineName = (): string => {
    try {
      return runnerNameOf(machine())
    } catch {
      return ""
    }
  }
  return { id, name: (name !== undefined && runnerNameOf(name)) || machineName() || fallbackName }
}

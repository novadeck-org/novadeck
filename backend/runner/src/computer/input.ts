import { AsyncLocalStorage } from "node:async_hooks"

import { DomainError } from "../errors.js"
import type { Record } from "../terminals/record.js"

// Prompt delivery can wait for a queue and screen reads. Carry the source with
// this operation, never with the whole runner or the connected device.
const inputs = new AsyncLocalStorage<string>()
export const agentTyping = (id: string) => inputs.getStore() === id

export const fromWindow = <T>(
  input: { terminalId: string; by?: "agent" | undefined; setAside?: readonly string[] | undefined },
  run: () => T,
): T => {
  if (input.by !== "agent") return run()
  if (input.setAside?.length) throw pending()
  return inputs.run(input.terminalId, run)
}

const pending = () =>
  new DomainError(
    "CONFLICT",
    "Only the person can answer the request waiting in this terminal.",
    undefined,
    "pending",
  )

// Check again at the actual PTY write. A dialog can have opened since enqueue.
export const checkInput = (record: Pick<Record, "summary" | "bound">) => {
  if (agentTyping(record.summary.id) && record.bound?.activity.pending.length) throw pending()
}

const held = () => {
  throw new DomainError("CONFLICT", "This terminal is handling other input. Try again in a moment.")
}

export const writeInput = (record: Record, data: string) => {
  checkInput(record)
  // Never replay synthetic keys later, possibly into a new permission dialog.
  if (agentTyping(record.summary.id)) record.terminal.input(data, held)
  else record.terminal.input(data)
}

import type { AccountAnswer, AccountReading } from "@novadeck/harness-core/harness"
import { telemetryLimits } from "@novadeck/protocol"

import { quotaWindow } from "./status-line.js"

const fields = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}

const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : [])

/**
 * The account in what `agy usage --json` prints, one line: its quota groups, each with
 * buckets named as the status line names its quotas (`id`, "gemini-weekly"), with the
 * fraction left and when it resets (probed 2026-12-25, 1.6.3, fixtures/usage.probe.json).
 * A run that didn't succeed couldn't say. With no network it prints an error that is no
 * such line, and so no answer. Undefined for a line that isn't the answer.
 */
export const accountAnswer = (line: string): AccountAnswer | undefined => {
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return undefined
  }
  const { status, command } = fields(parsed)
  const { name, data } = fields(command)
  if (name !== "usage") return undefined
  if (status !== "SUCCESS") return "failed"
  const limits = list(fields(data).groups)
    .flatMap((group) => list(fields(group).buckets))
    .flatMap((bucket) => {
      const { id } = fields(bucket)
      return typeof id === "string" ? quotaWindow(id, bucket) : []
    })
  return { limits: limits.slice(0, telemetryLimits.windows) }
}

/**
 * Asking Antigravity for the person's own account with no session running: its `usage`
 * command, which checks the account's quota "without starting a conversation", so no model
 * is asked and nothing is spent (probed 2026-12-25, 1.6.3: 0 tokens, 0 turns, no server left
 * running, the answer in 2.8 s). The command came in 1.5.22, and from 1.6.1 no longer opens
 * the terminal or starts tmux as it runs headless (`agy changelog`); a release before that
 * isn't asked, and its account shows as its sessions' status lines tell it. It signs in as
 * the person's sessions do.
 */
export const accountReading: AccountReading = {
  args: ["usage", "--json"],
  input: "",
  read: accountAnswer,
  env: () => ({}),
  since: "1.6.1",
}

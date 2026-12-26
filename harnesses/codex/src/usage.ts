import { shortName } from "@novadeck/harness-core/decode"
import { isFields } from "@novadeck/harness-core/fields"
import type { AccountAnswer, AccountReading } from "@novadeck/harness-core/harness"
import { telemetryLimits, type AgentTelemetry } from "@novadeck/protocol"

type Limit = AgentTelemetry["limits"][number]

// The id Novadeck's ask goes by, which its answer names.
const requestId = 2

const number = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined

// A rate-limit window as the app-server says it: the percentage used, the window's length
// in minutes, and when it resets in epoch seconds; the rollout's, in the app-server's names.
const limit = (window: unknown): Limit | undefined => {
  if (!isFields(window)) return undefined
  const used = number(window.usedPercent)
  if (used === undefined) return undefined
  const length = number(window.windowDurationMins)
  const at = number(window.resetsAt)
  return {
    minutes: length !== undefined && length >= 1 ? Math.round(length) : null,
    used: Math.min(1, Math.max(0, used / 100)),
    resetsAt: at !== undefined ? at * 1000 : null,
  }
}

// One limit's snapshot: the account's own (`codex`, or none named), or a model's, by its
// name, else its id, as the rollout's snapshots are read (rollout.ts).
const snapshot = (value: unknown): Limit[] => {
  if (!isFields(value)) return []
  const id = shortName(value.limitId, telemetryLimits.scope)
  const scope =
    id === undefined || id === "codex"
      ? undefined
      : (shortName(value.limitName, telemetryLimits.scope) ?? id)
  return [limit(value.primary), limit(value.secondary)]
    .filter((each): each is Limit => each !== undefined)
    .map((each) => (scope === undefined ? each : { ...each, scope }))
}

/**
 * The account in the app-server's answer to `account/rateLimits/read`: each limit's
 * snapshot by its id (`rateLimitsByLimitId`), else the one it names alone (`rateLimits`),
 * each with a `primary` and a `secondary` window (probed 2026-12-25, 0.179.0,
 * fixtures/rate-limits.probe.json: a weekly window alone, as `primary`). An account that
 * isn't signed in to ChatGPT answers with an error that says so ("codex account
 * authentication required to read rate limits"): it has none to tell. Any other error, as a
 * release without the method or no network, couldn't say. Undefined for a line that isn't
 * the answer.
 */
export const accountAnswer = (line: string): AccountAnswer | undefined => {
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return undefined
  }
  if (!isFields(parsed) || parsed.id !== requestId) return undefined
  const { error, result } = parsed
  if (error !== undefined) {
    const message = isFields(error) && typeof error.message === "string" ? error.message : ""
    return /authentication required/i.test(message) ? "none" : "failed"
  }
  if (!isFields(result)) return "failed"
  const each = isFields(result.rateLimitsByLimitId) ? Object.values(result.rateLimitsByLimitId) : []
  const snapshots = each.length > 0 ? each : [result.rateLimits]
  return { limits: snapshots.flatMap(snapshot).slice(0, telemetryLimits.windows) }
}

/**
 * Asking Codex for the person's own account with no session running: its app-server, which
 * `codex app-server` runs on its own input and output, is told who asks and then asked
 * `account/rateLimits/read`. It starts no thread, so no model is asked, nothing is spent
 * and no rollout is written (probed 2026-12-25, 0.179.0: the answer came in 1.4 s, with no
 * process started). It ends with its input, before it answers if that closes at once, so the
 * input is held open. The account is the one its home's login names, `CODEX_HOME` as the
 * person's own environment sets it.
 */
export const accountReading: AccountReading = {
  args: ["app-server"],
  input: [
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { clientInfo: { name: "novadeck", version: "1" } },
    },
    { jsonrpc: "2.0", method: "initialized" },
    { jsonrpc: "2.0", id: requestId, method: "account/rateLimits/read" },
  ]
    .map((message) => `${JSON.stringify(message)}\n`)
    .join(""),
  held: true,
  read: accountAnswer,
  env: () => ({}),
}

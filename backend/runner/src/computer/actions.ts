import {
  computerAction,
  screenshotLongest as longest,
  type ComputerAction,
  type ComputerDiagnostics,
} from "@novadeck/protocol"
import { z } from "zod"

import { approvalWhy } from "../terminals/approvals.js"
import type { Act, Answer } from "./desktop.js"

export const request = z.strictObject({
  actions: z.array(computerAction).min(1).max(20),
  screenshotLongest: longest.optional(),
  why: approvalWhy,
})

type Run = {
  readonly seen: boolean
  readonly ended: () => string | undefined
  readonly act: (request: Act) => Promise<Answer>
}

type Measurement = ComputerDiagnostics & { action: ComputerAction["action"] }
type Result = Pick<Answer, "picture"> & { diagnostics?: Measurement[] } & (
    | { ok: true; text: string }
    | { ok: false; reason: string }
  )

// A portal can take nearly 2 ms per shifted character.
const typingMs = (action: ComputerAction) => (action.action === "type" ? 2 * action.text.length : 0)

// Leave time for the final picture and for the relay to deliver it within openCallMs.
export const perform = async (
  { actions, screenshotLongest }: z.infer<typeof request>,
  run: Run,
  end: number,
): Promise<Result> => {
  const callStart = performance.now()
  const diagnostics: Measurement[] = []
  const record = (action: ComputerAction["action"], details: ComputerDiagnostics | undefined) => {
    if (details && Object.keys(details).length) diagnostics.push({ action, ...details })
  }
  const measurements = () => (diagnostics.length ? { diagnostics } : {})
  let waits = actions.reduce((sum, a) => sum + (a.action === "wait" ? a.ms : 0), 0)
  let typing = actions.reduce((sum, a) => sum + typingMs(a), 0)
  let count = 0
  let failure: string | undefined
  for (const action of actions) {
    const now = Date.now()
    if (now >= end || (action.action === "wait" && now + action.ms >= end)) {
      failure = "There wasn't time to start it."
      break
    }
    if ("x" in action && !run.seen) {
      failure = "Positions need a screenshot from an earlier call."
      break
    }
    // A screenshot always comes last. Positions use only a picture the caller has seen.
    if (action.action !== "screenshot") {
      // Only typing reserves delivery time for later text. The desktop also
      // stops the hold at this deadline, so protect the current action's
      // delivery floor even when the remaining work won't all fit.
      let deadline = end
      if (action.action === "wait") waits -= action.ms
      else {
        const delivery = typingMs(action)
        typing -= delivery
        const reserve = waits + (action.action === "type" ? typing : 0)
        deadline = Math.max(end - reserve, Math.min(end, now + 5_000 + delivery))
      }
      // eslint-disable-next-line no-await-in-loop -- One action at a time, stopping at the first failure.
      const result = await run.act({ action, deadline, screenshotLongest })
      record(action.action, result.diagnostics)
      failure = run.ended() ?? result.error
      if (failure) break
    }
    count++
  }
  const done = failure
    ? `Completed ${count} of ${actions.length} actions. Action ${count + 1} (${actions[count]?.action}) failed. ${failure}`
    : count === 1
      ? "Completed one action."
      : `Completed all ${count} actions.`
  if (run.ended()) {
    const result: Result = { ok: false, reason: done, ...measurements() }
    logDiagnostics(result, callStart)
    return result
  }
  const shot = await run.act({
    action: { action: "screenshot" },
    deadline: end + 4_000,
    screenshotLongest,
  })
  record("screenshot", shot.diagnostics)
  const { picture, screen, error } = shot
  const ended = run.ended()
  if (ended || !picture || !screen) {
    const result: Result = {
      ok: false,
      reason: `${done} ${ended ?? error ?? "No screenshot came back."}`,
      ...measurements(),
    }
    logDiagnostics(result, callStart)
    return result
  }
  const text = `${done} Screen: ${screen.width} × ${screen.height} pixels.${screen.still ? "" : " The screen was still changing."}`
  const result: Result = {
    ...(failure ? { ok: false, reason: text } : { ok: true, text }),
    picture,
    ...measurements(),
  }
  logDiagnostics(result, callStart)
  return result
}

const percentile = (values: number[], pct: number) => {
  if (!values.length) return undefined
  const sorted = values.toSorted((a, b) => a - b)
  return sorted[Math.min(Math.ceil(sorted.length * pct) - 1, sorted.length - 1)]
}

const logDiagnostics = (result: Result, callStart: number) => {
  if (!process.env.NOVADECK_COMPUTER_DIAGNOSTICS) return
  const callMs = Math.round(performance.now() - callStart)
  const bytes = result.picture ? Math.ceil((result.picture.data.length * 3) / 4) : 0
  const entries = result.diagnostics ?? []
  const inputEntries = entries.filter((d) => d.inputMs != null)
  const screenshotEntries = entries.filter((d) => d.totalMs != null)
  const inputMs = inputEntries.map((d) => d.inputMs!)
  const captureMs = screenshotEntries.map((d) => d.captureMs!).filter((v) => v != null)
  const stabilizeMs = screenshotEntries.map((d) => d.stabilizeMs!).filter((v) => v != null)
  const encodeMs = screenshotEntries.map((d) => d.encodeMs!).filter((v) => v != null)
  // eslint-disable-next-line no-console -- opt-in diagnostic output
  console.warn(
    `[computer-diagnostics] callMs=${callMs} bytes=${bytes}` +
      ` actions=${entries.length}` +
      (inputMs.length
        ? ` inputMs:median=${percentile(inputMs, 0.5)} p95=${percentile(inputMs, 0.95)}`
        : "") +
      (captureMs.length
        ? ` captureMs:median=${percentile(captureMs, 0.5)} p95=${percentile(captureMs, 0.95)}`
        : "") +
      (stabilizeMs.length
        ? ` stabilizeMs:median=${percentile(stabilizeMs, 0.5)} p95=${percentile(stabilizeMs, 0.95)}`
        : "") +
      (encodeMs.length
        ? ` encodeMs:median=${percentile(encodeMs, 0.5)} p95=${percentile(encodeMs, 0.95)}`
        : ""),
  )
}

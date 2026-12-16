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

// Leave time for the final picture and for the relay to deliver it within openCallMs.
export const perform = async (
  { actions, screenshotLongest }: z.infer<typeof request>,
  run: Run,
  end: number,
): Promise<Result> => {
  const diagnostics: Measurement[] = []
  const record = (action: ComputerAction["action"], details: ComputerDiagnostics | undefined) => {
    if (details && Object.keys(details).length) diagnostics.push({ action, ...details })
  }
  const measurements = () => (diagnostics.length ? { diagnostics } : {})
  let waits = actions.reduce((sum, a) => sum + (a.action === "wait" ? a.ms : 0), 0)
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
      // Reserve later waits when pacing input. The desktop also stops the hold
      // at this deadline, so leave room for delivery even if the waits won't
      // all fit. A portal can take nearly 2 ms per shifted character.
      let deadline = end
      if (action.action === "wait") waits -= action.ms
      else {
        const floor = 5_000 + (action.action === "type" ? 2 * action.text.length : 0)
        deadline = Math.max(end - waits, Math.min(end, now + floor))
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
  if (run.ended()) return { ok: false, reason: done, ...measurements() }
  const shot = await run.act({ action: { action: "screenshot" }, deadline: end + 4_000, screenshotLongest })
  record("screenshot", shot.diagnostics)
  const { picture, screen, error } = shot
  const ended = run.ended()
  if (ended || !picture || !screen)
    return {
      ok: false,
      reason: `${done} ${ended ?? error ?? "No screenshot came back."}`,
      ...measurements(),
    }
  const text = `${done} Screen: ${screen.width} × ${screen.height} pixels.${screen.still ? "" : " The screen was still changing."}`
  return {
    ...(failure ? { ok: false, reason: text } : { ok: true, text }),
    picture,
    ...measurements(),
  }
}

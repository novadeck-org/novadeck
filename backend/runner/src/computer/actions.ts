import { computerAction, type ComputerAction } from "@novadeck/protocol"
import { z } from "zod"

import { approvalWhy } from "../terminals/approvals.js"
import type { Answer } from "./desktop.js"

export const request = z.strictObject({
  actions: z.array(computerAction).min(1).max(20),
  why: approvalWhy,
})

type Run = {
  readonly seen: boolean
  readonly active: () => boolean
  readonly act: (action: ComputerAction, deadline: number) => Promise<Answer>
}

// Leave time for the final picture and for the relay to deliver it within openCallMs.
export const perform = async (actions: ComputerAction[], run: Run) => {
  const end = Date.now() + 18_000
  const shot = () => run.act({ action: "screenshot" }, end + 4_000)
  let count = 0
  let failure: string | undefined
  for (const action of actions) {
    if (Date.now() >= end || (action.action === "wait" && Date.now() + action.ms >= end)) {
      failure = "There wasn't time to start it."
      break
    }
    if ("x" in action && !run.seen) {
      failure = "Positions need a screenshot from an earlier call."
      break
    }
    // A screenshot always comes last. Positions use only a picture the caller has seen.
    if (action.action !== "screenshot") {
      // eslint-disable-next-line no-await-in-loop -- One action at a time, stopping at the first failure.
      const result = await run.act(action, end)
      if (result.error || !run.active()) {
        failure = result.error ?? "Computer use stopped."
        break
      }
    }
    count++
  }
  const done = failure
    ? `Completed ${count} of ${actions.length} actions. Action ${count + 1} (${actions[count]?.action}) failed. ${failure}`
    : count === 1
      ? "Completed one action."
      : `Completed all ${count} actions.`
  if (!run.active()) return { ok: false, reason: done }
  const { picture, screen, error } = await shot()
  if (!run.active() || !picture || !screen)
    return { ok: false, reason: `${done} ${error ?? "No screenshot came back."}` }
  const text = `${done} Screen: ${screen.width} × ${screen.height} pixels.${screen.still ? "" : " The screen was still changing."}`
  return failure ? { ok: false, reason: text, picture } : { ok: true, text, picture }
}

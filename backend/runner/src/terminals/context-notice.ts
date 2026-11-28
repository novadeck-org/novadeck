import { noticeText } from "../messaging/notice-format.js"

/** What the agent's context holds, as its telemetry says; the capacity is null where unknown. */
export type Context = { readonly occupied: number; readonly capacity: number | null }

/**
 * How full an agent's context is when Novadeck tells it (70%), and how far it must fall
 * before it is told again (below 50%, as after a compaction).
 */
export const contextLimits = { warn: 0.7, rearm: 0.5 } as const

/**
 * Whether a reading of the context tells the agent now, and whether it has been told since
 * it last fell below `rearm`. A context of unknown capacity says nothing, so changes nothing.
 */
export const contextCheck = (
  told: boolean,
  context: Context | null,
): { readonly told: boolean; readonly fire: boolean } => {
  if (!context?.capacity) return { told, fire: false }
  const full = context.occupied / context.capacity
  if (told) return { told: full >= contextLimits.rearm, fire: false }
  return full >= contextLimits.warn ? { told: true, fire: true } : { told, fire: false }
}

/** What an agent is told as its context fills: the fact alone. */
export const contextNotice = ({ occupied, capacity }: Context & { capacity: number }): string =>
  noticeText("Context", {
    facts: `Your context is ${Math.round((occupied / capacity) * 100)}% full.`,
  })

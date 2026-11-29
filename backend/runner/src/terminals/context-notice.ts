import { defaultAgentMode, type AgentMode, type TerminalSummary } from "@novadeck/protocol"

import { noticeText } from "../messaging/notice-format.js"
import { mention } from "./handles.js"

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

/**
 * What an agent holds that a fresh agent carrying on its work would need handed on, or that
 * ends with its session: the agents it leads, the worktrees it owns and its open asks.
 */
export type Carried = {
  /** The handles of the agents it leads, running or asleep. */
  readonly leads: readonly string[]
  /** The branches of the worktrees it owns. */
  readonly worktrees: readonly string[]
  /** How many of its asks wait on the person. */
  readonly asks: number
}

export const nothingCarried: Carried = { leads: [], worktrees: [], asks: 0 }

/** What a terminal carries, from the terminals of its session and what it owns. */
export const carriedBy = (
  terminalId: string,
  terminals: Iterable<{ readonly summary: Pick<TerminalSummary, "handle" | "ledBy"> }>,
  worktrees: readonly { readonly branch: string }[],
  asks: number,
): Carried => ({
  leads: [...terminals]
    .filter(({ summary }) => summary.ledBy === terminalId)
    .map(({ summary }) => summary.handle)
    .toSorted(),
  worktrees: worktrees.map(({ branch }) => branch),
  asks,
})

const listed = (items: readonly string[]): string =>
  items.length === 1 ? items[0]! : `${items.slice(0, -1).join(", ")} and ${items.at(-1)!}`

// What it carries, as facts: whom it leads, what it owns and its open asks.
const carriedFacts = ({ leads, worktrees, asks }: Carried): string => {
  const parts = [
    ...(leads.length > 0 ? [`lead ${listed(leads.map(mention))}`] : []),
    ...(worktrees.length > 0
      ? [`own the worktree${worktrees.length === 1 ? "" : "s"} on ${listed(worktrees)}`]
      : []),
    ...(asks > 0 ? [`have ${asks === 1 ? "an open ask" : `${asks} open asks`} to the user`] : []),
  ]
  return parts.length === 0 ? "" : ` You ${listed(parts)}.`
}

// In a swarm, the two ways on from a filling context, both the agent's to pick: the harness
// compacts it and the agent carries on, or an agent it opens carries the rest of a long task
// on with a fresh context, handed what this one leads and owns. Said as facts and a reason,
// never as an order, so a compaction stays as good a pick, and a user's own way of handing
// work on, as their setup has it, is what the agent follows. Left to "N% full" alone, an
// agent compacts: nothing showed it another way on.
const swarmWays = ({ leads, worktrees }: Carried): string => {
  const what = [...(leads.length > 0 ? ["lead"] : []), ...(worktrees.length > 0 ? ["own"] : [])]
  const handed = what.length === 0 ? "" : `, then hand it what you ${what.join(" and ")}`
  return (
    " When the context fills, your harness compacts it into a summary, and you carry on here. " +
    "Or, if much of your task is left, an agent you open can carry it on with a fresh " +
    `context. Brief that agent on where things stand${handed}. Pick whichever serves the rest of the task.`
  )
}

/**
 * What an agent is told as its context fills: how full it is and what it carries; in a
 * swarm, also the two ways on, compacting or carrying the rest on in a fresh agent.
 */
export const contextNotice = (
  { occupied, capacity }: Context & { capacity: number },
  carried: Carried = nothingCarried,
  mode: AgentMode = defaultAgentMode,
): string =>
  noticeText("Context", {
    facts:
      `Your context is ${Math.round((occupied / capacity) * 100)}% full.` +
      carriedFacts(carried) +
      (mode === "swarm" ? swarmWays(carried) : ""),
  })

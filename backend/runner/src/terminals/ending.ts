import type { AgentName } from "@novadeck/protocol"
import type { ApartProcess } from "@novadeck/terminal/pty"

import { holderOf } from "../harnesses/bindings.js"
import { harnesses } from "../harnesses/registry.js"
import type { Record } from "./record.js"

// How long a closed terminal's agent and what it started, and on Windows all its programs, have
// to end by themselves, in milliseconds: on Windows, within the five seconds its CTRL_CLOSE_EVENT gives
// them, saving what they were writing. What is left then is ended. Shorter as the runner shuts
// down, which the app gives five seconds in all (apps/desktop/src/main/runner.ts): long enough
// for Claude Code to end a tool that ignores it, which takes it 1.7 s, and for agents to save,
// which takes under 0.9 s on Linux and macOS (#721).
export const treeGraceMs = 3_000
export const shutdownTreeGraceMs = 2_000

// How long ending terminals' trees may take in all as the runner shuts down, in
// milliseconds: every relay run, taskkill and grace then takes its time from this, within
// the five seconds the app gives the runner, with room for a shell's exit (its own 1 s wait)
// and for closing the rest of the runner after. On Linux and macOS an agent's processes take
// their share of it too: the 2 s grace, a listing, half a second for SIGTERM and a listing,
// about 2.6 s, and 3.15 s at most, if both listings past the bound take their whole limit.
export const shutdownTreesMs = 3_000

/**
 * The pid of the agent bound to this terminal, as its hooks told it, for a close or a quit
 * to follow what it started; the pty goes by it only if it still holds the foreground.
 * For a session its harness's background service runs, the process that shows it here.
 * Undefined with none yet: Codex and Antigravity bind at their first turn, before which they
 * have started no tool to leave behind.
 */
export const agentProcess = (record: Pick<Record, "bound"> | undefined): number | undefined => {
  const pid = Number((record?.bound && holderOf(record.bound.binding)) ?? Number.NaN)
  return Number.isSafeInteger(pid) && pid > 1 ? pid : undefined
}

/**
 * How long, in milliseconds, the agent bound to this terminal is left running before its end:
 * what its harness says it needs after a turn's end (`Harness.saveMs`) less what has passed
 * since its latest turn's end was told (`lastTurn.at`). None once it has had it, while it works
 * (ending a turn is a stop the person chose), or before any turn of its has ended.
 */
export const savingMs = (
  record: Pick<Record, "bound"> | undefined,
  now: number = Date.now(),
): number => {
  const bound = record?.bound
  const ended = bound?.activity.lastTurn?.at
  if (!bound || bound.activity.state !== "idle" || ended === undefined) return 0
  const save = harnesses[bound.binding.agent].saveMs
  return save === undefined ? 0 : Math.max(0, ended + save - now)
}

// The most a close waits for a working agent's turn to end after its Stop, in milliseconds
// (see `stopBeforeClose`): the turn's end is told by its Stop hook, within 0.3 s of the Escape
// measured on Antigravity 1.5.17, and a close that gets no word of it goes on as it would
// without the wait. Short, so the worst close (this, the save wait and the hangup) stays well
// within the 15 s the UI waits for a close's answer.
export const stopTurnMs = 2_000

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * Whether closing this terminal first stops its agent's turn: its harness resumes interrupted
 * conversations (`Harness.resumesInterrupted`) and the agent works, so ending its process now
 * would leave the turn for the next agent started there to carry on.
 */
export const stopsBeforeClose = (record: Pick<Record, "bound"> | undefined): boolean => {
  const bound = record?.bound
  return (
    bound != null &&
    bound.activity.state === "working" &&
    harnesses[bound.binding.agent].resumesInterrupted === true
  )
}

/**
 * Stops the working agent of a terminal being closed, as the person's Stop does (`Typing.stopForClose`),
 * and waits for its turn to end, at most `limit` milliseconds in all; what follows, the
 * `savingMs` wait and the hangup, then finds the conversation idle and saved. Never throws
 * and never waits past the limit: a Stop that fails or a turn that goes on leaves the close as it
 * is without this.
 */
export const stopBeforeClose = async (
  record: Pick<Record, "bound" | "summary">,
  typing: { stopForClose(terminalId: string): Promise<unknown> },
  limit: number = stopTurnMs,
): Promise<void> => {
  if (!stopsBeforeClose(record)) return
  const until = Date.now() + limit
  const stopped = async () => {
    await typing.stopForClose(record.summary.id)
    while (record.bound?.activity.state === "working" && Date.now() < until)
      // eslint-disable-next-line no-await-in-loop -- Looked at in turn.
      await sleep(25)
  }
  let timer: NodeJS.Timeout | undefined
  const limited = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, limit)
  })
  try {
    // The Stop's own waits count against the limit too.
    await Promise.race([stopped(), limited])
  } catch {
    // A Stop the agent refused: the close goes on as it would without it.
  } finally {
    clearTimeout(timer)
  }
}

// The most a quit waits for working agents' turns to end after their Stop, in milliseconds: the
// end is told within 0.3 s (`stopTurnMs`), and the app gives the runner five seconds in all.
export const quitTurnMs = 800

/**
 * Stops the turns of the agents whose harness would resume them by itself
 * (`Harness.resumesInterrupted`) as the runner shuts down, with the person's Escape, so none
 * carries on before the person says so when Novadeck is back. What each was doing is saved
 * before. Never throws, nor waits past the limit.
 */
export const stopBeforeQuit = async (
  records: Iterable<Pick<Record, "bound" | "terminal">>,
  limit: number = quitTurnMs,
): Promise<void> => {
  const working = Array.from(records).filter(stopsBeforeClose)
  if (working.length === 0) return
  for (const { terminal } of working)
    try {
      terminal.type("\u001b")
    } catch {
      // Its shell ended meanwhile.
    }
  const until = Date.now() + limit
  while (working.some(stopsBeforeClose) && Date.now() < until)
    // eslint-disable-next-line no-await-in-loop -- Looked at in turn.
    await sleep(25)
}

/**
 * What the harnesses of a terminal's agents run apart from it (`Harness.apart`), found by
 * each session's own transcript: the bound session's, and with none bound, each harness's
 * latest session there. A harness's service started from this terminal sits in its scope,
 * though its agent has ended, and the person's other sessions still use it, so what an agent
 * left there is ended around it (see the pty's `endLeft`).
 */
export const apartOf = async (
  record: Pick<Record, "bound" | "agents"> | undefined,
): Promise<readonly ApartProcess[]> => {
  if (!record) return []
  const binding = record.bound?.binding
  const sessions = binding
    ? [{ agent: binding.agent, sessionId: binding.sessionId }]
    : Object.entries(record.agents).flatMap(([agent, report]) =>
        report ? [{ agent: agent as AgentName, sessionId: report.sessionId }] : [],
      )
  const found = await Promise.all(
    sessions.map(async ({ agent, sessionId }) => {
      const apart = harnesses[agent].apart
      const report = record.agents[agent]
      if (!apart) return []
      const transcript = report?.sessionId === sessionId ? report.transcript : undefined
      return apart({ transcript }).catch(() => [])
    }),
  )
  return found.flat()
}

/**
 * What the terminal host follows as terminal `id` closes, by its record in `records`: its
 * agent (`agentProcess`), and what its agents' harnesses run apart from the terminal, which
 * the close leaves (`apartOf`). Taken as the close begins, so the binding it goes by is the one
 * the closed terminal had.
 */
export const closing = (records: {
  get(id: string): Pick<Record, "bound" | "agents"> | undefined
}) => ({
  follows: (id: string) => agentProcess(records.get(id)),
  apart: (id: string) => apartOf(records.get(id)),
  settle: (id: string) => savingMs(records.get(id)),
})

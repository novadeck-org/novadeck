import type { AgentName } from "@novadeck/protocol"

/**
 * A session its harness runs apart from any terminal, in a service the person's terminals
 * share, as Claude Code's background sessions: `job` is the folder the harness keeps it in,
 * its own for as long as it lives, whatever session or process it runs.
 */
export type Background = {
  readonly job: string
  /** Its service was started outside Novadeck, so its environment names no terminal. */
  readonly outside?: boolean
}

/**
 * What an agent hook forwards: the event its agent reported in a terminal, with a
 * bounded copy of the agent's payload. The agent's harness decodes the payload (its
 * adapter's `decode.ts`); nothing here reads it.
 */
export type Report = {
  readonly terminalId: string
  readonly token: string
  readonly agent: AgentName
  /** The hook event, as the agent names it: SessionStart, PreInvocation… */
  readonly event: string
  /** When the hook started, in epoch milliseconds: a later hook reports a larger one. */
  readonly seq: number
  /**
   * When the agent fired the hook, in epoch milliseconds: when the shell it started the
   * hook in started, at or before `seq`, which comes only once that shell has (on
   * Windows seconds later, cold); absent where the relay couldn't tell.
   */
  readonly firedAt?: number
  /** The agent process that ran the hook, as a pid; null where the platform hides it. */
  readonly instance: string | null
  /**
   * The words the agent process that ran the hook was started with, after its program,
   * where the relay could read them: from it, a harness's `launch.kept` tells the flags a
   * resume carries over (see `SessionObserved.launch`).
   */
  readonly launch?: readonly string[]
  /**
   * When the agent process that ran the hook started, in epoch milliseconds, where the relay
   * could read it (`instance` names it).
   */
  readonly processStart?: number
  /**
   * The background session the hook ran in, or an agent started from one: `terminalId` is then
   * only the terminal whose environment that service was started with, never the one that shows
   * the session, which the runner finds (`terminals/binding/moved.ts`).
   */
  readonly background?: Background
  /** What of the hook's environment tells nested agents apart. */
  readonly env: { readonly cursor: boolean; readonly codexThread?: string }
  readonly payload: { readonly [key: string]: unknown }
}

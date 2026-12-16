/**
 * The latest tool call each Grok session's PreToolUse named. A permission Notification
 * carries no tool: it is about that call, and the call's PostToolUse or a declined
 * StopCancelled names the same id.
 */

const maxSessions = 32

export type PendingCall = {
  readonly id: string
  readonly tool: string
  readonly input: unknown
}

const latest = new Map<string, PendingCall>()

/** Remembers `call` as the latest of `session`, keeping the newest sessions. */
export const remember = (session: string, call: PendingCall): void => {
  latest.delete(session)
  latest.set(session, call)
  while (latest.size > maxSessions) {
    const oldest = latest.keys().next().value
    if (oldest === undefined) break
    latest.delete(oldest)
  }
}

/** The latest call of `session`, as the one a permission prompt is about. */
export const recalled = (session: string): PendingCall | undefined => latest.get(session)

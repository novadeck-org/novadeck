import type { ServerState, ServerUpdateAnswer } from "@novadeck/protocol"

/**
 * What `server.*` answers with (revision 49; the router's `server` option): a server install's
 * `ServerUpdates`, or `noServer`.
 */
export type ServerCalls = {
  state(): ServerState | null
  watch(signal: AbortSignal): AsyncGenerator<ServerState | null>
  check(force: boolean): Promise<ServerState | null>
  startUpdate(): Promise<ServerUpdateAnswer>
}

/** A runner that isn't a server install, as a desktop app's or a dev run's. */
export const noServer: ServerCalls = {
  state: () => null,
  async *watch(signal) {
    yield null
    if (signal.aborted) return
    await new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    )
  },
  check: () => Promise.resolve(null),
  startUpdate: () =>
    Promise.resolve({
      ok: false,
      refused: "not-a-server",
      words: "This Novadeck isn't a server install. It updates as an app does.",
    }),
}

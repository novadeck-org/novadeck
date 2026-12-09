import type { ServerState, ServerUpdateAnswer } from "@novadeck/protocol"

/** What `server.*` answers with (revision 49; the router's `server` option). */
export type ServerCalls = {
  state(): ServerState | null
  watch(signal: AbortSignal): AsyncGenerator<ServerState | null>
  check(): Promise<ServerState | null>
  update(): Promise<ServerUpdateAnswer>
}

/** A runner that isn't a server install, as a desktop app's or a dev run's. */
export const noServer: ServerCalls = {
  state: () => null,
  // eslint-disable-next-line require-yield -- One null, then nothing more.
  async *watch(signal) {
    yield null
    if (signal.aborted) return
    await new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    )
  },
  check: () => Promise.resolve(null),
  update: () =>
    Promise.resolve({
      ok: false,
      refused: "not-a-server",
      words: "This Novadeck isn't a server install. It updates as an app does.",
    }),
}

/** A server install's calls, from its updates. */
export const serverCalls = (updates: {
  state(): ServerState
  watch(signal: AbortSignal): AsyncGenerator<ServerState>
  check(force: boolean): Promise<ServerState>
  startUpdate(): Promise<ServerUpdateAnswer>
}): ServerCalls => ({
  state: () => updates.state(),
  watch: (signal) => updates.watch(signal),
  check: () => updates.check(true),
  update: () => updates.startUpdate(),
})

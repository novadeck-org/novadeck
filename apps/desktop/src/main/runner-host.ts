import type { HostLaunch } from "@novadeck/protocol"
import type { Runner } from "@novadeck/runner-client"
import type { Transport } from "@novadeck/wire/client"

/** What the main process asks of its runner over its own connection (`host.*`). */
export type Control = (host: Runner["host"], signal: AbortSignal) => Promise<void>

export type HostRunner = Pick<Runner, "host" | "close">

/** The main process's connection to one start of the runner, as `followHost` makes it. */
export type HostConnection = {
  /**
   * Ends the runner over the connection (`host.close`), where it is up; false where it isn't
   * yet, so the parent port must. `fallback` is told where the call fails, as on a runner
   * that can't end that way.
   */
  close(fallback: () => void): boolean
  /** Drops the connection, as its runner is gone. */
  end(): void
}

// Long enough for a runner that waits on its data folder's lock (10 s) and then starts on a
// busy machine: the port is its only one, so a handshake given up on is never tried again.
const handshakeMs = 60_000

/**
 * Connects to one start of the runner over `transport`, the main process's end of the channel
 * whose other end it handed the runner, and follows it: hands over the transcript key once it is
 * known, and tells `working` whether its agents work, and, once each, `agentsFound` and
 * `agentRan` from its launch facts. The port is used once: the connection ends with the runner.
 */
export const followHost = (options: {
  readonly computer?: Control | undefined
  readonly transport: Transport
  readonly connect: (transport: Transport, options: { timeoutMs: number }) => Promise<HostRunner>
  readonly transcriptKey: Promise<string | null>
  readonly working: (working: boolean) => void
  readonly agentsFound: (found: boolean) => void
  readonly agentRan: () => void
  readonly warn: (message: string, error: unknown) => void
}): HostConnection => {
  const controller = new AbortController()
  let ended = false
  let client: HostRunner | undefined
  const quietly = (message: string) => (error: unknown) => {
    if (!ended) options.warn(message, error)
  }
  const launched = (() => {
    let found = false
    let ran = false
    return ({ agentsFound, agentRan }: HostLaunch) => {
      if (agentsFound !== null && !found) {
        found = true
        options.agentsFound(agentsFound)
      }
      if (agentRan && !ran) {
        ran = true
        options.agentRan()
      }
    }
  })()
  const follow = async (runner: HostRunner) => {
    void options
      .computer?.(runner.host, controller.signal)
      .catch(quietly("Desktop control stopped."))
    void options.transcriptKey
      .then((key) => (ended ? undefined : runner.host.transcriptKey(key)))
      .catch(quietly("The runner did not take the transcript key."))
    void (async () => {
      for await (const working of runner.host.working()) options.working(working)
    })().catch(quietly("Following whether agents work stopped."))
    void (async () => {
      for await (const facts of runner.host.launch()) launched(facts)
    })().catch(quietly("Following the runner's launch facts stopped."))
  }
  options.connect(options.transport, { timeoutMs: handshakeMs }).then((runner) => {
    if (ended) {
      void runner.close().catch(() => {})
      return
    }
    client = runner
    void follow(runner)
  }, quietly("The main process did not connect to its runner."))
  return {
    close(fallback) {
      controller.abort()
      if (client === undefined || ended) return false
      client.host.close().catch((error: unknown) => {
        if (ended) return
        options.warn("The runner did not end over its connection.", error)
        fallback()
      })
      return true
    },
    end() {
      ended = true
      controller.abort()
      void client?.close().catch(() => {})
      client = undefined
    },
  }
}

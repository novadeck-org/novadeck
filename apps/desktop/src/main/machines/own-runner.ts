import type { Machine } from "@novadeck/protocol"
import { connectRunner, type Runner } from "@novadeck/runner-client"
import { messagePort } from "@novadeck/wire/client"
import { mainPort } from "@novadeck/wire/electron"
import type { MessageChannelMain, MessagePortMain } from "electron"

import type { Mint } from "./links.js"

/**
 * The main process's own client of the runner, started on the first request for another
 * machine (never while the app follows none): it follows `machines.watch` for each machine's
 * link address, and asks the runner to mint credentials there.
 */
export type OwnRunner = {
  /**
   * The link address the own runner dials `machine` at: a string, or null where it can't be
   * dialled from here. Undefined for one it doesn't list, or when the runner didn't answer in
   * time. Starts the client if it isn't.
   */
  address(machine: string): Promise<string | null | undefined>
  mint: Mint
  /** Ends the client; later asks start no new one. */
  close(): Promise<void>
}

/** How long a request waits for the runner's first list of machines. */
const listMs = 10_000

/**
 * The runner's mint, `machines.credential` (revision 37), over `runner`. A runner too old to have
 * it mints nothing, as "outdated".
 */
export const mintOn =
  (runner: Runner): Mint =>
  async (machine, asked) =>
    runner.supports("machines.credential")
      ? runner.machines.credential(machine, asked)
      : { credential: null, refused: "outdated" }

export const ownRunner = (options: {
  /** Hands the runner a port to serve; false once it closes. */
  readonly deliver: (port: MessagePortMain) => boolean
  readonly channel: () => Pick<MessageChannelMain, "port1" | "port2">
  readonly connect?: typeof connectRunner
  readonly listMs?: number
  readonly warn?: (message: string, error: unknown) => void
}): OwnRunner => {
  const connect = options.connect ?? connectRunner
  let closing = false
  let started:
    | {
        runner: Promise<Runner>
        machines: Map<string, string | null>
        listed: Promise<void>
        abort: AbortController
      }
    | undefined
  const start = () => {
    const machines = new Map<string, string | null>()
    let listed!: () => void
    const first = new Promise<void>((resolve) => {
      listed = resolve
    })
    const abort = new AbortController()
    const runner = connect(
      messagePort(async () => {
        const { port1, port2 } = options.channel()
        if (closing || !options.deliver(port1)) {
          port1.close()
          port2.close()
          throw new Error("The runner is closing.")
        }
        return mainPort(port2)
      }),
      { signal: abort.signal },
    )
    runner.then(
      (connected) => {
        void (async () => {
          try {
            for await (const list of connected.machines.watch()) {
              machines.clear()
              for (const { id, url } of list as Machine[]) machines.set(id, url)
              listed()
            }
          } catch (error) {
            if (!closing) options.warn?.("The machines list stopped.", error)
          }
        })()
      },
      (error: unknown) => {
        // A client that never connected starts again on the next ask.
        if (started?.runner === runner) started = undefined
        if (!closing) options.warn?.("The runner did not connect.", error)
      },
    )
    started = { runner, machines, listed: first, abort }
    return started
  }
  return {
    async address(machine) {
      if (closing) return undefined
      const own = started ?? start()
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        own.runner.then(() => own.listed),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, options.listMs ?? listMs)
          timer.unref()
        }),
      ])
        .catch(() => {})
        .finally(() => clearTimeout(timer))
      return own.machines.get(machine)
    },
    async mint(machine, asked) {
      if (closing) throw Object.assign(new Error("Closing."), { code: "CONFLICT" })
      const own = started ?? start()
      return mintOn(await own.runner)(machine, asked)
    },
    async close() {
      closing = true
      const own = started
      started = undefined
      if (!own) return
      own.abort.abort()
      await (await own.runner.catch(() => undefined))?.close().catch(() => {})
    },
  }
}

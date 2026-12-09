import type { IncomingMessage } from "node:http"
import type { Duplex } from "node:stream"

import { maxMachines, maxWebSocketMessageBytes } from "@novadeck/protocol"

import { startHttpServer, type HttpOptions, type HttpServer } from "./http.js"
import { pageIn } from "./page.js"
import type { Runner, RunnerOptions } from "./runner.js"
import type { TerminalOptions } from "./terminals/index.js"

export type ServerOptions = HttpOptions &
  Readonly<{
    token?: string
    database?: string
    /** The name the runner's handshake gives; see `RunnerOptions.name`. */
    name?: string
    /** Where other runners reach this one to link; see `RunnerOptions.publicUrl`. */
    publicUrl?: string
    /** The tunnel's relay where the person names none (NOVADECK_TUNNEL_URL). */
    tunnelUrl?: string
    /** Another built copy of the channel library, in place of the package (NOVADECK_LINK_CLIENT). */
    linkClient?: string
    /** How this runner dials linked ones, for tests; see `RunnerOptions.linkSocket`. */
    linkSocket?: RunnerOptions["linkSocket"]
    /** Where agents are looked for and their login environment read; see `RunnerOptions.agents`. */
    agents?: RunnerOptions["agents"]
    /** The build's version; see `RunnerOptions.version`. */
    version?: string
    /** A packaged server install; see `RunnerOptions.server`. */
    server?: RunnerOptions["server"]
    /** Where the shell integration goes; see `RunnerOptions.shell`. */
    shell?: string
    /** Where pasted files go; see `RunnerOptions.uploads`. */
    uploads?: string
    /** Where saved dialogs go; see `RunnerOptions.dialogs`. */
    dialogs?: string
    /**
     * The file saved transcripts' key is kept in, made where missing (see
     * `loadTranscriptKeyFile`); without it no transcript is saved.
     */
    transcriptKeyFile?: string
    /** The relay agents start for Novadeck's MCP server and hooks; see `RunnerOptions.relay`. */
    relay?: string
    /** Where the tour's seed project and its library are; see `RunnerOptions.tour`. */
    tour?: RunnerOptions["tour"]
    /** Voice input's engine and where it installs; see `RunnerOptions.voice`. */
    voice?: RunnerOptions["voice"]
    /** Murmur's engine and where it installs; see `RunnerOptions.murmur`. */
    murmur?: RunnerOptions["murmur"]
    terminals?: TerminalOptions
  }>

/** A standalone runner's listener, which `superviseRunner` ends. */
export type Server = HttpServer &
  Readonly<{
    /** Saves every terminal's restore state now; nothing without a token, as there is no runner. */
    persist: () => void
  }>

// The path an upgrade asks for, without its query.
const pathOf = (request: IncomingMessage): string => {
  const url = request.url ?? "/"
  const query = url.indexOf("?")
  return query < 0 ? url : url.slice(0, query)
}

// A promise and what settles it, as `Promise.withResolvers` gives where the target has it.
const deferred = <T>() => {
  let resolve!: (value: T | Promise<T>) => void
  const promise = new Promise<T>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

/** Standalone runner: HTTP status plus a token-authenticated WebSocket runner API. */
export const startServer = async (options: ServerOptions = {}): Promise<Server> => {
  if (options.token === undefined) return { ...(await startHttpServer(options)), persist: () => {} }
  const [{ createRunner }, { loadTranscriptKeyFile }, { logs }] = await Promise.all([
    import("./index.js"),
    import("./transcript-key-file.js"),
    import("./log.js"),
  ])
  const keyFile = options.transcriptKeyFile
  // The key file is read, or made, only once the runner holds its data folder (`runner.lock`):
  // a runner refused the folder leaves nothing there.
  const { promise: transcriptKey, resolve: giveKey } = deferred<Uint8Array | null>()
  const runner = createRunner({
    ...(options.database !== undefined && { database: options.database }),
    ...(options.name !== undefined && { name: options.name }),
    ...(options.publicUrl !== undefined && { publicUrl: options.publicUrl }),
    // The tunnel: its relay and channel library where set, and phones anywhere load the same
    // build this listener serves.
    tunnel: {
      ...(options.tunnelUrl !== undefined && { relay: options.tunnelUrl }),
      ...(options.web !== undefined && { web: options.web }),
      ...(options.linkClient !== undefined && { link: options.linkClient }),
    },
    ...(options.linkSocket !== undefined && { linkSocket: options.linkSocket }),
    ...(options.agents !== undefined && { agents: options.agents }),
    // Phones and browsers come in on this listener, at its page, while there is a build of it.
    listener: {
      pageBuilt: () => pageIn(options.web),
    },
    ...(options.version !== undefined && { version: options.version }),
    ...(options.server !== undefined && { server: options.server }),
    ...(options.shell !== undefined && { shell: options.shell }),
    ...(options.uploads !== undefined && { uploads: options.uploads }),
    ...(options.dialogs !== undefined && { dialogs: options.dialogs }),
    ...(options.relay !== undefined && { relay: options.relay }),
    ...(options.tour !== undefined && { tour: options.tour }),
    ...(options.voice !== undefined && { voice: options.voice }),
    ...(options.murmur !== undefined && { murmur: options.murmur }),
    // The runner starts at once and keeps no transcript until the key settles.
    ...(keyFile !== undefined && { transcriptKey }),
    // A shared, network-reachable runner keeps a cap; the desktop runner has none.
    terminals: { maxTerminals: 32, ...options.terminals },
  })
  if (keyFile !== undefined)
    giveKey(
      loadTranscriptKeyFile({
        path: keyFile,
        platform: process.platform,
        log: logs.for("transcript-key"),
      }),
    )
  const token = options.token
  return { ...(await listenRunner(runner, { ...options, token })), persist: () => runner.persist() }
}

/**
 * A served runner's listener: the token-authenticated runner API on `/api/rpc`, and linked
 * runners on the link path, beside the HTTP status. Closing it closes the runner.
 */
export const listenRunner = (
  runner: Runner,
  options: HttpOptions & Readonly<{ token: string }>,
): Promise<HttpServer> => serveRunner(runner, options, () => runner.close())

/**
 * A desktop app's listener for other devices (`listener.set`), on a runner the app serves over
 * its port: devices and linked runners only, as no owner's token comes in over the network.
 * Closing it leaves the runner running.
 */
export const openRunner = (runner: Runner, options: HttpOptions): Promise<HttpServer> =>
  serveRunner(runner, options)

// The runner API and the link path on one listener; `closeRunner`, where the listener owns the
// runner, closes it on any failure to serve it and with the listener.
const serveRunner = async (
  runner: Runner,
  options: HttpOptions & Readonly<{ token?: string }>,
  closeRunner?: () => Promise<void>,
): Promise<HttpServer> => {
  const failed = async (error: unknown): Promise<never> => {
    await closeRunner?.()
    throw error
  }
  const [{ serveWebSocket, serveLinks, tokenCheck }, { linkPath }] = await Promise.all([
    import("@novadeck/wire/server"),
    import("./links/links.js"),
  ]).catch(failed)
  let sockets: ReturnType<typeof serveWebSocket>
  let linkSockets: ReturnType<typeof serveLinks>
  try {
    // The owner's token, where there is one, then a device's own credential (`devices` in the
    // contract), a ticket, or a page's cookie. The owner's is checked first and always, in
    // constant time, as before devices. A device a page signed in as is admitted only from that
    // page (its `Origin`).
    const owner = options.token === undefined ? () => false : tokenCheck(options.token)
    const origins = options.origins ?? ["http://127.0.0.1:5173"]
    sockets = serveWebSocket(runner.sessions, {
      path: "/api/rpc",
      verify: (token, upgrade) => owner(token) || (runner.device(token, upgrade) ?? false),
      // The origins set (CORS_ORIGINS), the runner's own page, and its devices' pages.
      origins: (origin) => origins.includes(origin) || runner.allows(origin),
      maxPayloadBytes: maxWebSocketMessageBytes,
      // Room for a terminal's largest initial snapshot, and the traffic beside it.
      sendBudgetBytes: runner.snapshotBytes + 8 * 1024 * 1024,
    })
    // Linked runners, on their own path: a link's credential or an invite, never the owner's
    // token or a device's, and no browser (no Origin is allowed).
    linkSockets = serveLinks(runner.sessions, {
      path: linkPath,
      verify: (token) => runner.links.verify(token),
      origins: [],
      maxPayloadBytes: maxWebSocketMessageBytes,
      sendBudgetBytes: 8 * 1024 * 1024,
      heartbeatMs: 15_000,
      maxConnections: 2 * maxMachines,
      arrived: (half, session) => runner.links.arrived(half, session),
    })
  } catch (error) {
    return failed(error)
  }
  const server = await startHttpServer(options, {
    // The runner's own page, while the person's Machines switch is on here.
    pageOn: () => runner.machines(),
    account: runner.account,
    attach: (listener) =>
      listener.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) =>
        (pathOf(request) === linkPath ? linkSockets : sockets).upgrade(request, socket, head),
      ),
    async close() {
      // The runner first, where the listener owns it: its last save is made while every shell
      // still runs, before the clients' sessions end, which can take a while.
      const closing = closeRunner?.()
      // Awaited below; until then a failure must not count as unhandled.
      closing?.catch(() => {})
      try {
        await Promise.all([sockets.close(), linkSockets.close()])
      } finally {
        await closing
      }
    },
  })
  // Its `runner.json` names the port it took, as one asked for 0 is known only now: only where
  // this is the runner's own listener. A desktop's listener for other devices (`openRunner`)
  // isn't, and its runner stays named with none, as the app reaches it over its port.
  if (closeRunner !== undefined) runner.listening(Number(new URL(server.origin).port))
  return server
}

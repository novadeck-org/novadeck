import { format } from "node:url"

import { serve, type ServerType } from "@hono/node-server"

import type { Account } from "./account.js"
import { createApp } from "./app.js"
import type { PageOptions } from "./page.js"

export type HttpOptions = Readonly<{
  hostname?: string
  port?: number
  origins?: readonly string[]
  /**
   * The folder holding the runner's own page, the web build (`NOVADECK_WEB`, else the runner's
   * `dist/web`); served at `/` only while the person's Machines switch is on (`servePage`).
   */
  web?: string
  /**
   * The command a person runs this runner by in its own shell, as `novadeck-server`
   * (`NOVADECK_SERVER_COMMAND`'s file name): `/api/status` says it, so the page names it as
   * where to make a sign-in code. None (a desktop app's runner, or one run from the repository)
   * names none.
   */
  command?: string
}>

type HttpService = {
  attach(server: ServerType): void
  close(): Promise<void>
  /** Whether the page is served now, read at each request; never, without a service. */
  pageOn?: PageOptions["enabled"]
  /** Signing a page in and out on the listener (`account.ts`). */
  account?: Account
}

export type HttpServer = Readonly<{
  origin: string
  close: () => Promise<void>
}>

const close = (server: ServerType): Promise<void> =>
  new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error)
      else resolve()
    })
  })

/**
 * Serves the HTTP status endpoint, plus an optional service on the same listener.
 * This entry stays free of native terminal code, so hosts can bundle it on its own.
 */
export const startHttpServer = async (
  options: HttpOptions = {},
  service?: HttpService,
): Promise<HttpServer> => {
  const hostname = options.hostname ?? "127.0.0.1"
  const port = options.port ?? 8787
  const pageOn = service?.pageOn
  const app = createApp({
    ...(options.origins && { origins: options.origins }),
    ...(pageOn !== undefined && { page: { folder: options.web, enabled: pageOn } }),
    ...(service?.account && { account: service.account }),
    ...(options.command !== undefined && { command: options.command }),
  })

  try {
    return await new Promise((resolve, reject) => {
      let closing: Promise<void> | undefined
      const server = serve(
        {
          fetch: app.fetch,
          hostname,
          port,
        },
        (info) => {
          server.off("error", reject)
          resolve({
            origin: format({ hostname, port: info.port, protocol: "http" }),
            close: () => {
              closing ??= (async () => {
                try {
                  await service?.close()
                } finally {
                  await close(server)
                }
              })()
              return closing
            },
          })
        },
      )

      server.once("error", reject)
      service?.attach(server)
    })
  } catch (error) {
    await service?.close()
    throw error
  }
}

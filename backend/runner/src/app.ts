import { Hono } from "hono"
import { cors } from "hono/cors"

import { serveAccount, type Account } from "./account.js"
import { servePage, type PageOptions } from "./page.js"

type AppOptions = Readonly<{
  origins?: readonly string[]
  /** The runner's own page at `/` (`servePage`); none, and `/` is 404. */
  page?: PageOptions
  /** Signing a page in and out (`POST /sign-in`, `/sign-out`); none, and both are 404. */
  account?: Account
  /** The command a person runs this runner by in its shell, which `/api/status` says (`HttpOptions`). */
  command?: string
}>

export const createApp = (options: AppOptions = {}): Hono => {
  const app = new Hono()

  app.use(
    "/api/*",
    cors({
      origin: [...(options.origins ?? ["http://127.0.0.1:5173"])],
    }),
  )
  app.get("/api/status", (context) =>
    context.json({
      status: "ready" as const,
      ...(options.command !== undefined && { command: options.command }),
    }),
  )
  app.all("/api/*", (context) => context.notFound())
  if (options.account !== undefined)
    serveAccount(app, {
      account: options.account,
      origins: options.origins ?? ["http://127.0.0.1:5173"],
    })
  if (options.page !== undefined) servePage(app, options.page)

  return app
}

import { Hono } from "hono"
import { cors } from "hono/cors"

import { serveAccount, type Account } from "./account.js"

type AppOptions = Readonly<{
  origins?: readonly string[]
  /** Signing a page in and out (`POST /sign-in`, `/sign-out`); none, and both are 404. */
  account?: Account
}>

export const createApp = (options: AppOptions = {}): Hono => {
  const app = new Hono()

  app.use(
    "/api/*",
    cors({
      origin: [...(options.origins ?? ["http://127.0.0.1:5173"])],
    }),
  )
  app.get("/api/status", (context) => context.json({ status: "ready" } as const))
  app.all("/api/*", (context) => context.notFound())
  if (options.account !== undefined)
    serveAccount(app, {
      account: options.account,
      origins: options.origins ?? ["http://127.0.0.1:5173"],
    })

  return app
}

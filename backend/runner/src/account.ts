// Signing a page in and out on the runner's listener (architecture/multi-runner-frontend.md,
// "Step 3b"): `POST /sign-in` trades a sign-in link's code for a device bound to the page, and
// answers the HttpOnly cookie the page's WebSocket is then proved by, as a 101 can't reliably
// set one; `POST /sign-out` signs that device out and clears the cookie. Page script never holds
// a credential: an XSS can drive the open session, but can't carry a key away.
//
// Only the runner's own page, or an origin it trusts (CORS_ORIGINS, as `pnpm dev:web`'s), may
// call either: the browser's Origin says which, and a trusted one elsewhere gets credentialed
// CORS. The cookie is SameSite=Strict, so another site's page can't send it either.

import { deviceName } from "@novadeck/protocol"
import type { Context, Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { cors } from "hono/cors"

import type { Devices, SignedIn } from "./devices/devices.js"

/** What the listener asks of the runner's devices to sign a page in and out. */
export type Account = Pick<Devices, "signIn" | "signOut" | "cookie" | "clearCookie" | "signsIn">

export type AccountOptions = {
  readonly account: Account
  /** The origins trusted besides the runner's own page (CORS_ORIGINS). */
  readonly origins: readonly string[]
}

// The largest body a sign-in takes: a code and a name, with room to spare.
const maxBody = 4096

// What each refusal is answered, by HTTP status.
const statuses = { code: 401, off: 403, origin: 403, full: 409 } as const

type Refused = keyof typeof statuses | "input" | "signed-out"

const refuse = (context: Context, error: Refused, status: 400 | 401 | 403 | 409) =>
  context.json({ error }, status, { "Cache-Control": "no-store" })

// The code and name a sign-in's body gives, or none for a body that isn't one.
const readBody = async (
  context: Context,
): Promise<{ readonly code: string; readonly name: string } | undefined> => {
  const length = Number(context.req.header("content-length") ?? "0")
  if (!Number.isFinite(length) || length > maxBody) return undefined
  const text = await context.req.text()
  if (text.length > maxBody) return undefined
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return undefined
  }
  if (typeof body !== "object" || body === null) return undefined
  const { code, name } = body as { code?: unknown; name?: unknown }
  const named = deviceName.safeParse(name)
  if (typeof code !== "string" || code.length > 256 || !named.success) return undefined
  return { code, name: named.data }
}

/** Serves `POST /sign-in` and `POST /sign-out` on `app`. */
export const serveAccount = (app: Hono, options: AccountOptions): void => {
  const { account, origins } = options
  // A trusted page elsewhere (dev:web's) calls with its cookies; the runner's own page is the
  // same origin and needs no CORS.
  const credentialed = cors({
    origin: (origin) => (origins.includes(origin) ? origin : null),
    credentials: true,
    allowMethods: ["POST"],
    allowHeaders: ["Content-Type"],
  })
  app.use("/sign-in", credentialed)
  app.use("/sign-out", credentialed)
  // Read no further than a sign-in's body can be, whether or not it says its length: anyone
  // may post here.
  const limited = bodyLimit({
    maxSize: maxBody,
    onError: (context) => refuse(context, "input", 400),
  })
  app.use("/sign-in", limited)
  app.use("/sign-out", limited)

  app.post("/sign-in", async (context) => {
    const origin = context.req.header("origin")
    if (!account.signsIn(origin, origins)) return refuse(context, "origin", 403)
    const body = await readBody(context)
    if (body === undefined) return refuse(context, "input", 400)
    const signedIn: SignedIn = account.signIn(
      body.code,
      body.name,
      origin,
      context.req.header("cookie"),
    )
    if ("refused" in signedIn) return refuse(context, signedIn.refused, statuses[signedIn.refused])
    return context.json({ device: signedIn.device }, 200, {
      "Set-Cookie": account.cookie(signedIn.credential, origin!),
      "Cache-Control": "no-store",
    })
  })

  app.post("/sign-out", (context) => {
    const origin = context.req.header("origin")
    if (!account.signsIn(origin, origins)) return refuse(context, "origin", 403)
    const signedOut = account.signOut(context.req.header("cookie"), origin)
    // Cleared either way: a cookie that proves nothing is no use kept.
    context.header("Set-Cookie", account.clearCookie(origin))
    context.header("Cache-Control", "no-store")
    return signedOut ? context.body(null, 204) : context.json({ error: "signed-out" }, 401)
  })
}

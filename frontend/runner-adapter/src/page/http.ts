import { WireError } from "@novadeck/wire"

// Signing the page in and out of its own runner (architecture/multi-runner-frontend.md, "Step
// 3b"): plain HTTP to the page's own address, as a WebSocket's answer can't reliably set a cookie.
// The runner answers a sign-in with an HttpOnly cookie the page's script never sees; the browser
// sends it with every request and every WebSocket to that address, in every tab.

/** The runner refused the code: wrong, used or too old (401), or not a code at all (400). */
export class CodeRefused extends Error {
  override readonly name = "CodeRefused"
}

/** The runner takes no sign-in now (`off`: Machines is off there; `full`: no room for another
 * device). The code stays good, to trade again once that changes. */
export class SignInClosed extends Error {
  override readonly name = "SignInClosed"
  constructor(readonly reason: "off" | "full") {
    super(`The runner takes no sign-in now (${reason}).`)
  }
}

const unreachable = (): WireError =>
  new WireError("DISCONNECTED", "Novadeck can't reach the runner.")

// How long a sign-in or sign-out waits for the runner's answer before it says it can't reach it.
const answerMs = 15_000

const post = async (fetcher: typeof fetch, url: URL, body: unknown): Promise<Response> => {
  try {
    return await fetcher(url, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(answerMs),
    })
  } catch {
    throw unreachable()
  }
}

// What a runner's refusal says, as `{error}`.
const errorOf = async (response: Response): Promise<string | undefined> => {
  try {
    const body = (await response.json()) as { error?: unknown } | null
    return typeof body?.error === "string" ? body.error : undefined
  } catch {
    return undefined
  }
}

// The device a sign-in made, as the runner answers it: its id, where the answer names one.
const deviceIdOf = async (response: Response): Promise<string | undefined> => {
  try {
    const body = (await response.json()) as { device?: { id?: unknown } } | null
    return typeof body?.device?.id === "string" ? body.device.id : undefined
  } catch {
    return undefined
  }
}

/**
 * Trades a sign-in code at `POST /sign-in` beside the page (`page` is its address), naming this
 * browser `name`; resolves the id of the device it made. Rejects with `CodeRefused` where the
 * runner refused the code itself (401, 400); with `SignInClosed` where it takes no sign-in now
 * (Machines off there, or no room for another device), the code still good; and as unreachable
 * otherwise: no answer in time, a 5xx, or any other refusal.
 */
export const httpSignIn =
  (page: string, fetcher: typeof fetch = fetch) =>
  async (code: string, name: string): Promise<string | undefined> => {
    const response = await post(fetcher, new URL("sign-in", page), { code, name })
    if (response.ok) return deviceIdOf(response)
    if (response.status === 401 || response.status === 400)
      throw new CodeRefused(`The runner refused the code (${response.status}).`)
    const error = await errorOf(response)
    if (error === "off" || error === "full") throw new SignInClosed(error)
    throw unreachable()
  }

/**
 * The command a person runs the page's runner by in its shell, as `GET /api/status` beside the
 * page says it (`novadeck-server`); null where it says none, or doesn't answer.
 */
export const httpCommand =
  (page: string, fetcher: typeof fetch = fetch) =>
  async (): Promise<string | null> => {
    try {
      const response = await fetcher(new URL("api/status", page), {
        cache: "no-store",
        signal: AbortSignal.timeout(answerMs),
      })
      const body = (await response.json()) as { command?: unknown } | null
      return response.ok && typeof body?.command === "string" && body.command.trim() !== ""
        ? body.command.trim()
        : null
    } catch {
      return null
    }
  }

/**
 * Signs this browser out at `POST /sign-out`: the runner revokes its device, ending it on every
 * machine it reached through here, and clears the cookie. A 401 is signed out already (the cookie
 * proved nothing, and is cleared). Rejects where it isn't signed out: no answer, or any other
 * refusal.
 */
export const httpSignOut =
  (page: string, fetcher: typeof fetch = fetch) =>
  async (): Promise<void> => {
    const response = await post(fetcher, new URL("sign-out", page), {})
    if (response.ok || response.status === 401) return
    throw unreachable()
  }

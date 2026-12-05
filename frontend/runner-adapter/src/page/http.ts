import { WireError } from "@novadeck/wire"

// Signing the page in and out of its own runner (architecture/multi-runner-frontend.md, "Step
// 3b"): plain HTTP to the page's own address, as a WebSocket's answer can't reliably set a cookie.
// The runner answers a sign-in with an HttpOnly cookie the page's script never sees; the browser
// sends it with every request and every WebSocket to that address, in every tab.

/** The runner refused the code: wrong, used, too old, or not taken there now. */
export class CodeRefused extends Error {
  override readonly name = "CodeRefused"
}

const unreachable = (): WireError =>
  new WireError("DISCONNECTED", "Novadeck can't reach the runner.")

const post = async (fetcher: typeof fetch, url: URL, body: unknown): Promise<Response> => {
  try {
    return await fetcher(url, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
  } catch {
    throw unreachable()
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
 * runner refused it (a 4xx), and as unreachable where it couldn't be asked (no answer, or a 5xx).
 */
export const httpSignIn =
  (page: string, fetcher: typeof fetch = fetch) =>
  async (code: string, name: string): Promise<string | undefined> => {
    const response = await post(fetcher, new URL("sign-in", page), { code, name })
    if (response.ok) return deviceIdOf(response)
    if (response.status >= 400 && response.status < 500)
      throw new CodeRefused(`The runner refused the code (${response.status}).`)
    throw unreachable()
  }

/**
 * Signs this browser out at `POST /sign-out`: the runner revokes its device, ending it on every
 * machine it reached through here, and clears the cookie. Rejects as unreachable where it
 * couldn't be asked.
 */
export const httpSignOut =
  (page: string, fetcher: typeof fetch = fetch) =>
  async (): Promise<void> => {
    const response = await post(fetcher, new URL("sign-out", page), {})
    if (!response.ok && response.status >= 500) throw unreachable()
  }

// The connect-src sources of these apps, with nothing of Vite: an app's policy reads them
// where its build runs and where its tests do.

/** A URL the app is configured with, and the setting that names it, for its errors. */
export type ConfiguredUrl = { readonly url: string | undefined; readonly name: string }

// A host a policy can name as it is: a DNS name or IPv4 address (letters, digits, dots and
// hyphens) or a bracketed IPv6 address. A URL's host may also hold `"`, `'`, `;`, `$` and `*`,
// which would end the page's attribute, start a directive or widen the source.
const sourceHost = /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:.]+\])$/i

// The origin of a runner a browser build connects to, which must be a WebSocket URL with a
// host a policy can name; none for a setting left out or blank.
const webSocketOrigin = (setting: ConfiguredUrl | undefined): string | undefined => {
  const url = setting?.url?.trim()
  if (!setting || !url) return undefined
  const parsed = URL.parse(url)
  if (parsed?.protocol !== "ws:" && parsed?.protocol !== "wss:") {
    throw new Error(`${setting.name} must be an absolute ws: or wss: URL`)
  }
  if (!sourceHost.test(parsed.hostname)) {
    throw new Error(
      `${setting.name} must name its host with letters, digits, dots and hyphens, or an IPv6 address`,
    )
  }
  return parsed.origin
}

/**
 * What a page a runner serves at its own address reaches: that runner (`'self'`, its
 * WebSocket included) and the other machines it follows, over `wss:` alone, since which they
 * are isn't known when it is built. Nothing on loopback, which on a phone is the phone.
 */
export const servedSources: readonly string[] = ["'self'", "wss:"]

/**
 * The connect-src sources of an app that talks to services on loopback, and, where
 * configured, to a WebSocket runner elsewhere. While served, the development server's
 * WebSocket on loopback too. A page built for a runner to serve (`served`) reaches only
 * `servedSources`.
 */
export const connectSources = (options: {
  readonly runner?: ConfiguredUrl
  readonly development: boolean
  readonly served?: boolean
}): readonly string[] => {
  if (options.served === true) return servedSources
  const sources = new Set(["'self'", "http://127.0.0.1:*"])
  if (options.development) sources.add("ws://127.0.0.1:*")
  const runner = webSocketOrigin(options.runner)
  if (runner) sources.add(runner)
  return [...sources]
}

/**
 * What a build reaches as it is configured: the runner `VITE_NOVADECK_RUNNER_URL` names, the
 * one a browser build connects to, and while served, the development server; or, built for a
 * runner to serve (`VITE_NOVADECK_SERVED=true`, as `pnpm build:server` builds it), only
 * `servedSources`.
 */
export const configuredSources = (build: {
  readonly command: string
  readonly env: Readonly<Record<string, string | undefined>>
}): readonly string[] =>
  connectSources({
    runner: { url: build.env.VITE_NOVADECK_RUNNER_URL, name: "VITE_NOVADECK_RUNNER_URL" },
    development: build.command === "serve",
    served: build.env.VITE_NOVADECK_SERVED === "true",
  })

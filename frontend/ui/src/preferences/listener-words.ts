import type { ListenerSettings, ListenerView } from "@novadeck/core/machine-links"

// What Preferences > Machines > This computer says of the listener for other devices: pure, so
// each line can be read beside its case.

// The port it takes until the person picks another: the server's own.
export const defaultListenerPort = 8787

export const listenerLabel = "Direct access to this computer"

export const listenerDescription = "Use your own address with Tailscale or a reverse proxy."

// Where the port is, and what to put in front of it.
export const listenerHelp = (port: number): string =>
  `Use Tailscale or a reverse proxy like Caddy to serve local port ${port} over HTTPS. Enter the address above.`

// The command that gives this computer an https address on a tailnet, in front of the port.
export const tailscaleCommand = (port: number): string => `tailscale serve --bg ${port}`

// How it stands now, as a line under the fields; none while it's off.
export const listenerStatus = (view: ListenerView): string | null =>
  view.state === "on" && view.settings ? `Available at ${view.settings.url}` : null

// The port as typed: a whole number from 1 to 65535, or null.
export const portOf = (text: string): number | null => {
  const port = Number(text.trim())
  return /^\d+$/.test(text.trim()) && port >= 1 && port <= 65_535 ? port : null
}

// The settings the fields say, or what's missing from them.
export const settingsOf = (
  url: string,
  port: string,
): { readonly settings: ListenerSettings } | { readonly missing: string } => {
  if (!url.trim()) return { missing: "Enter the address first." }
  const number = portOf(port)
  if (number === null) return { missing: "Enter a port from 1 to 65535." }
  return { settings: { url: url.trim(), port: number } }
}

// Whether the fields differ from what is kept, so there's something to save.
export const changed = (kept: ListenerSettings | null, url: string, port: string): boolean =>
  kept === null || kept.url !== url.trim() || String(kept.port) !== port.trim()

import type { ListenerSettings, ListenerView } from "@novadeck/core/machine-links"

// What Preferences > Machines > This computer says of the listener for other devices: pure, so
// each line can be read beside its case.

// The port it takes until the person picks another: the server's own.
export const defaultListenerPort = 8787

export const listenerLabel = "Let other devices reach this computer"

export const listenerDescription =
  "Your phone, a browser or another computer reaches Novadeck here, at the address below. Only while Novadeck runs here: once you quit, they can't until you open it again."

// Where the port is, and what to put in front of it.
export const listenerHelp = (port: number): string =>
  `Novadeck takes port ${port} on this computer only. Put https in front of it with Tailscale or a proxy such as Caddy, then give the address it answers at.`

// The command that gives this computer an https address on a tailnet, in front of the port.
export const tailscaleCommand = (port: number): string => `tailscale serve --bg ${port}`

// How it stands now, as a line under the fields; none while it's off.
export const listenerStatus = (view: ListenerView): string | null =>
  view.state === "on" && view.settings ? `On. Others open ${view.settings.url}` : null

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
  if (!url.trim()) return { missing: "Give the address others open first." }
  const number = portOf(port)
  if (number === null) return { missing: "The port is a number from 1 to 65535." }
  return { settings: { url: url.trim(), port: number } }
}

// Whether the fields differ from what is kept, so there's something to save.
export const changed = (kept: ListenerSettings | null, url: string, port: string): boolean =>
  kept === null || kept.url !== url.trim() || String(kept.port) !== port.trim()

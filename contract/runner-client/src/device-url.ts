import { readRelayLink } from "@novadeck/protocol"

const linkPath = "/api/link"
const devicePath = "/api/rpc"

/**
 * The address a machine's devices dial, from the link address its runner lists (`wss://host/api/link`):
 * the same host and any path prefix before it, ending in `/api/rpc`. Null for an address that
 * isn't a WebSocket one or doesn't end in the link path, or for a machine reached through a relay,
 * which no plain socket reaches.
 */
export const deviceUrl = (link: string): string | null => {
  if (readRelayLink(link) !== undefined) return null
  let url: URL
  try {
    url = new URL(link)
  } catch {
    return null
  }
  if (url.protocol !== "ws:" && url.protocol !== "wss:") return null
  if (!url.pathname.endsWith(linkPath)) return null
  url.pathname = `${url.pathname.slice(0, -linkPath.length)}${devicePath}`
  url.search = ""
  url.hash = ""
  return url.toString()
}

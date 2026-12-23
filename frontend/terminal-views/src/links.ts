import type { ViewLinks } from "@novadeck/emulator/browser"

// Apple platforms or the others, which differ in the modifier a link opens on.
type Platform = "mac" | "other"

const currentPlatform = (): Platform =>
  /Mac|iPhone|iPad/.test(navigator.platform) ? "mac" : "other"

type Click = Pick<MouseEvent, "button" | "ctrlKey" | "metaKey">

// A link opens on a primary ⌘-click on Apple platforms and Ctrl-click elsewhere, so a plain
// click still selects text or reaches a program that reads the mouse.
export const opensLink = (event: Click, platform: Platform): boolean =>
  event.button === 0 && (platform === "mac" ? event.metaKey : event.ctrlKey)

export const linkHint = (platform: Platform): string =>
  platform === "mac" ? "⌘-click to open" : "Ctrl-click to open"

// Only web pages leave the app; a terminal's output can name any scheme. An address that
// carries a login names its real host only after it, so it stays closed.
export const webLink = (text: string): string | undefined => {
  try {
    const url = new URL(text)
    if (url.username || url.password) return undefined
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined
  } catch {
    return undefined
  }
}

// The desktop app hands a page it opens to the system browser; a browser opens a tab.
const openPage = (url: string): void => void window.open(url, "_blank", "noopener,noreferrer")

// What hovering a link shows: where it goes, since a hyperlink's text can name another
// address, and the click that opens it.
export const linkTitle = (text: string, platform: Platform): string => {
  const url = webLink(text)
  return url ? `${url}\n${linkHint(platform)}` : text
}

// Links in a terminal, which the emulator wires: addresses in its text and the hyperlinks a
// program prints (OSC 8). Only web pages open, on the platform's click; a double-click opens one
// once, and both its presses are the app's.
export const linkOptions = ({ platform = currentPlatform(), open = openPage } = {}): ViewLinks => ({
  takes: (text, event) => webLink(text) !== undefined && opensLink(event, platform),
  open: (text, event) => {
    const url = webLink(text)
    if (url && event.detail < 2 && opensLink(event, platform)) open(url)
  },
  title: (text) => linkTitle(text, platform),
})

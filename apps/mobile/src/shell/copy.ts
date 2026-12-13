import type { AddResult, Blocked } from "../computers/plugin"

export const copy = {
  title: "Pair this phone with Novadeck",
  hint: "Scan the QR code in Preferences → Machines → From anywhere, or paste the pairing link.",
  pasteHint: "Paste the pairing link from Preferences → Machines → From anywhere.",
  warning: "Only use a code from your own machine. Don’t use one someone sent you.",
  moved:
    "This computer is now part of your Novadeck. Pair this phone again from any of your machines.",
  revoked: "This phone was signed out. Get a new code from one of your machines to pair it again.",
  restored: "Your pairing key stays on the original phone. Get a new code to pair this phone.",
  failed: "That link didn’t work. Get a new one from your machine.",
  unconfirmed:
    "This phone is unpaired. We couldn’t confirm sign-out. Sign this phone out from a machine in your Novadeck.",
  load: "Couldn’t load the page. Check your connection and open Novadeck on one of your machines.",
  process: "The page stopped. Open Novadeck again.",
  replace: "Replace this phone’s pairing?",
  unpair: "Unpair this phone?",
  replaceHint:
    "Novadeck will ask your current machines to sign this phone out, clear Novadeck’s data on this phone and open the new link.",
  unpairHint:
    "This asks your machines to sign this phone out and clears Novadeck’s data on this phone.",
  scan: "Scan",
  paste: "Paste",
  retry: "Try again",
  back: "Back",
  openInBrowser: "Open in browser",
} as const

export const blockedText: Record<Blocked | "error", string> = {
  updateWebView: "Update Android System WebView in the Play Store, then open Novadeck again.",
  locked: "Unlock your phone, then open Novadeck again.",
  error: "Couldn’t open this phone’s pairing. Try again.",
}
export const refusalText = (
  result: Extract<AddResult, { outcome: "refused" }>,
  browser: boolean,
) => {
  if (result.why === "notALink")
    return "That isn’t a pairing link. Use the link from Novadeck on your machine."
  if (result.why === "noCamera")
    return "Allow camera access in your phone’s settings, or paste the link."
  return (
    "That link is for " +
    (result.host ?? "another relay") +
    ". This app uses novadeck.link." +
    (browser ? "" : " Open the link in your phone’s browser.")
  )
}

import type { Blocked, ComputerState } from "../computers/plugin"
import type { AddNote, ListNote } from "./state"

// Every word the shell shows, in the app's one voice (VOICE.md): the fact, then what to do.

/** The relay the app is built for, as people read it. */
export const relay = "novadeck.link"

export const copy = {
  title: "Computers",
  empty: "No computers yet.",
  emptyHint: "Novadeck on your phone shows the Novadeck that runs on your computer.",
  pair: "Pair a computer",
  add: "Add a computer",
  back: "Back",
  notLoaded: "Couldn't load your computers.",
  retry: "Try again",
  edit: (name: string): string => `Name or remove ${name}`,
  addTitle: "Add a computer",
  addHint: "Scan the pairing code your computer's Novadeck shows, or paste its link.",
  addWarning: "Only add your own computer. If someone sent you this code, don't add it.",
  scan: "Scan",
  paste: "Paste",
  openInBrowser: "Open in browser",
  name: "Name",
  save: "Save",
  remove: "Remove",
  keep: "Keep",
  removeAsk: (name: string): string => `Remove ${name}?`,
  removeHint:
    "This phone forgets the computer and deletes what it kept for it. That doesn't sign the phone out on the computer. To do that, open the computer first and go to Preferences > About.",
} as const

export const stateLabel: Record<ComputerState, string | undefined> = {
  notFinished: "Not finished",
  paired: undefined,
  pairAgain: "Pair again",
}

export const blockedText: Record<Blocked, string> = {
  updateWebView:
    "Android System WebView is too old to keep each computer's data apart. Update it in the Play Store, then open Novadeck again.",
  locked: "Unlock your phone, then open Novadeck again.",
}

/** `handsOver` is whether the app offers to open another relay's link in the browser itself. */
export const addNoteText = (note: AddNote, handsOver: boolean): string => {
  switch (note.kind) {
    case "notALink":
      return "That isn't a Novadeck pairing link. Use the code or the link your computer shows."
    case "noCamera":
      return "Novadeck can't use the camera. Allow it in your phone's settings, or paste the link."
    case "otherRelay":
      return `That link is for ${note.host ?? "another relay"}. This app opens computers on ${relay}. ${
        handsOver
          ? "Open the link in your browser."
          : "Open the link in your phone's browser yourself."
      }`
    case "linkFailed":
      return "That link didn't work. Get a new one from your computer."
  }
}

export const listNoteText = (note: ListNote): string => {
  switch (note.kind) {
    case "alreadyAdded":
      return `${note.name} is already added.`
    case "removed":
      return note.gone
        ? `${note.name} is removed.`
        : `${note.name} is removed. Its data goes the next time Novadeck starts.`
    case "failed":
      return note.how === "load"
        ? `Couldn't load ${note.name}. Check your connection, and that the computer is on.`
        : `${note.name}'s page stopped. Open it again.`
    case "wentWrong":
      return "That didn't work. Try again."
  }
}

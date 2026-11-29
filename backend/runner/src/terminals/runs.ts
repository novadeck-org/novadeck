import { noticeText } from "../messaging/notice-format.js"
import { mention } from "./handles.js"
import { quotedText } from "./troubles.js"

/**
 * What an agent hears when its `open_terminal` with a command waits for the person: at once
 * that they were asked, then, as a notice, how they answered. The terminal opens only once
 * they confirm.
 */
const shown = (command: string): string => quotedText(command, 200)

export const runNotice = {
  opened: (handle: string, command: string): string =>
    noticeText("Terminals", {
      facts: `The user approved running ${shown(command)}. The terminal is open as ${mention(handle)}. The command started.`,
    }),
  declined: (command: string): string =>
    noticeText("Terminals", {
      facts: `The user declined running ${shown(command)}. No terminal opened and nothing ran.`,
    }),
  // The client went away before the person answered.
  gone: (command: string): string =>
    noticeText("Terminals", {
      facts:
        `Nothing ran. Novadeck's window went away before the user answered the ask to run ` +
        `${shown(command)}.`,
      actions: ["Ask again if it still should."],
    }),
  refused: (command: string, reason: string): string =>
    noticeText("Terminals", {
      facts: `The user approved running ${shown(command)}, but no terminal opened: ${reason}`,
    }),
}

/** What an agent hears when no window of Novadeck is open to ask the person. */
export const nobodyToRun = "Novadeck isn't open to ask the user, so no terminal opened."

/** What an agent hears when it asked to run a command and the person has not answered yet. */
export const waitingToRun =
  "A question about this terminal is still waiting for the user's answer, so nothing opened. " +
  "Try again once it is answered."

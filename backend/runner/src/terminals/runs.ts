import { noticeText } from "../messaging/notice-format.js"
import type { SendAnswer } from "../messaging/sending.js"
import { raiseHint } from "./approvals.js"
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

/** What an agent hears when it asked to run a command and the person has not answered yet. */
export const waitingToRun =
  "Your request to run another command is still waiting for the user's answer, so nothing " +
  "opened. Try again once it is answered." +
  raiseHint

/**
 * What an agent hears when its `open_agent` with flags of its own (`args`) waits for the
 * person, as `runNotice` for a command: `shown` is the agent and its flags as they were asked.
 */
/** Another start of an agent with its own flags while one waits, as `waitingToRun` for a command. */
export const waitingToStart =
  "Your request to start another agent with flags of its own is still waiting for the user's " +
  "answer, so nothing opened. Try again once it is answered." +
  raiseHint

/**
 * An agent's start with its own flags as the person reads it: the program and each word, in
 * double quotes where it holds a space or is empty, so each word shows where it ends.
 */
export const agentLine = (agent: string, args: readonly string[]): string =>
  [agent, ...args.map((word) => (word === "" || /\s/.test(word) ? `"${word}"` : word))].join(" ")

export const startNotice = {
  opened: (handle: string, line: string, task: SendAnswer | undefined): string =>
    noticeText("Terminals", {
      facts:
        `The user approved starting ${quotedText(line, 200)}. It is open as ${mention(handle)}.` +
        (task === undefined
          ? ""
          : task.ok
            ? ` Its task, message ${task.id}, waits for the agent's first session there.`
            : ` Its task wasn't sent: ${task.reason}`),
    }),
  declined: (line: string): string =>
    noticeText("Terminals", {
      facts: `The user declined starting ${quotedText(line, 200)}. No terminal opened.`,
    }),
  gone: (line: string): string =>
    noticeText("Terminals", {
      facts:
        "Nothing started. Novadeck's window went away before the user answered the ask to " +
        `start ${quotedText(line, 200)}.`,
      actions: ["Ask again if it still should."],
    }),
  refused: (line: string, reason: string): string =>
    noticeText("Terminals", {
      facts: `The user approved starting ${quotedText(line, 200)}, but no terminal opened: ${reason}`,
    }),
}

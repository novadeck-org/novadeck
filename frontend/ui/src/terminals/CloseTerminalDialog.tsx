import { programWord } from "@novadeck/core/terminals/agent-look"
import { closeReasons, type CloseReason } from "@novadeck/core/terminals/closing"
import { shellCommandCut } from "@novadeck/core/terminals/ending"
import { handleText } from "@novadeck/core/terminals/handle"
import type { TerminalMetadata } from "@novadeck/core/types"
import type { Leaves } from "@novadeck/core/works"
import { ConfirmDialog } from "@novadeck/toolkit/ConfirmDialog"
import { SubjectBar } from "@novadeck/toolkit/SubjectBar"
import { useState } from "react"

import { type CloseTeamRow, type CloseTeamTree } from "./close-team"
import { LeftWorktrees } from "./LeftWorktrees"
import { TerminalSubject } from "./TerminalSubject"

type CloseTerminalDialogProps = {
  // The terminal waiting to close, or null when nothing asks.
  readonly terminal: TerminalMetadata | null
  // Whether closing can be undone from History, which changes what is worth asking about.
  readonly keepsHistory: boolean
  // Whom the terminal leads, at any depth; none for a terminal that leads no one.
  readonly team: CloseTeamTree | null
  // Draws the team's rows, which read each teammate as its tab does (the app's to give).
  readonly teamRows: (rows: readonly CloseTeamRow[]) => React.ReactNode
  // The worktrees closing would leave, as they hold work that lives only there; none when all of
  // its worktrees go with it, or it has none. It can't be confirmed until that is known.
  readonly left: Leaves
  // Closes the terminal alone, or with its team; with `trash`, the worktrees it would leave go too.
  readonly onConfirm: (scope: "terminal" | "team", trash: boolean) => void
  readonly onCancel: () => void
  // Where focus goes back when the person keeps the terminal.
  readonly returnFocus: (terminalId: string) => HTMLElement | null
}

// What a sleeping or waking agent's terminal says: where the agent is, with its session saved.
const restingWords = (terminal: TerminalMetadata, then: string): string | undefined =>
  terminal.state === "sleeping"
    ? `${terminal.agent === "newer" ? "An agent" : programWord(terminal.agent, terminal.nova)} is asleep. Its session is saved. ${then}`
    : terminal.state === "starting" && terminal.restoredProcess
      ? `${programWord(terminal.restoredProcess, terminal.nova)} is waking up. Its session is saved. ${then}`
      : undefined

const commandSentence = (command: string | undefined): string =>
  `You’re running ${command ? `\`${command}\`` : "a command"} in the agent’s shell mode. Closing this terminal stops the command.`

const noRestore =
  "Once you close this terminal, you can’t restore the agent’s session from History."

// What closing it loses of its own; that it leads a team is the dialog's tree to say.
const sentences = (terminal: TerminalMetadata): Readonly<Record<CloseReason, string>> => ({
  program: `Closing this terminal stops ${terminal.process || "the program running here"}.`,
  working: "The agent is still working. Closing this terminal stops its turn.",
  command: commandSentence(shellCommandCut(terminal)),
  background:
    "Closing this terminal ends the agent’s background work and cancels any scheduled wake-ups. Restoring the terminal doesn’t restart them.",
  leads: "",
  unrestorable: restingWords(terminal, noRestore) ?? noRestore,
  asleep: restingWords(terminal, "Closing this terminal ends that session.") ?? "",
})

// What the dialog says, from the terminal as it is now: an agent's turn may end, or a program
// exit, while the question is up, and then nothing is left to lose. A lead's own reasons only,
// or nothing when it has none, since its team is listed under the title.
export const closeDescription = (
  terminal: TerminalMetadata,
  keepsHistory: boolean,
  leads = false,
): string | null => {
  const own = closeReasons(terminal, keepsHistory, leads).filter((reason) => reason !== "leads")
  if (own.length > 0) return own.map((reason) => sentences(terminal)[reason]).join(" ")
  if (leads) return null
  return keepsHistory
    ? "Nothing's running here. It goes to History, so you can bring it back."
    : sentences(terminal).program
}

const closeBar = (terminal: TerminalMetadata): React.JSX.Element => (
  <SubjectBar terminal>
    <TerminalSubject terminal={terminal} />
  </SubjectBar>
)

// Asks before closing a terminal that would lose something: a program still running in it,
// or, where History keeps closed terminals, an agent mid-turn, one waiting on background
// jobs, or one that can't be restored. A lead always asks, with its team listed, and
// closes with all of it or alone. So does one whose worktrees hold work that lives only there:
// they stay, unless the person has them trashed too.
// Cancel is focused first, as the safe choice; Escape and a click outside cancel too.
export const CloseTerminalDialog = ({
  terminal,
  keepsHistory,
  team,
  teamRows,
  left,
  onConfirm,
  onCancel,
  returnFocus,
}: CloseTerminalDialogProps): React.JSX.Element => {
  // The question up, kept while the dialog animates out.
  const [kept, setKept] = useState({ terminal, team, left })
  if (terminal !== null && (terminal !== kept.terminal || team !== kept.team || left !== kept.left))
    setKept({ terminal, team, left })
  // Each question starts with the worktrees staying.
  const [trash, setTrash] = useState(false)
  const [asked, setAsked] = useState(terminal?.id)
  if (asked !== terminal?.id) {
    setAsked(terminal?.id)
    if (terminal !== null) setTrash(false)
  }
  const led = kept.team !== null && kept.team.rows.length > 0 ? kept.team : null
  const leads = led !== null
  const checking = kept.left === "checking"
  // What the lead's close takes, under the words, then what closing leaves.
  const listing = (led || kept.left.length > 0) && (
    <>
      {led && teamRows(led.rows)}
      {led && keepsHistory && <p className="close-team-note">Closed terminals stay in History.</p>}
      <LeftWorktrees left={kept.left} trash={trash} onTrash={setTrash} />
    </>
  )
  return (
    <ConfirmDialog
      subject={terminal}
      bar={closeBar}
      title={() => (leads ? "Close this lead?" : "Close this terminal?")}
      description={(shown) => closeDescription(shown, keepsHistory, leads)}
      {...(listing && { body: () => listing })}
      {...(led
        ? {
            alternative: {
              label: kept.terminal?.handle
                ? `Close ${handleText(kept.terminal.handle)} only`
                : "Close it only",
              onSelect: () => onConfirm("terminal", trash),
              disabled: checking,
            },
          }
        : {})}
      confirmLabel={led ? `Close all ${led.total}` : "Close terminal"}
      confirmDisabled={checking}
      cancelLabel="Cancel"
      onConfirm={() => onConfirm(leads ? "team" : "terminal", trash)}
      onCancel={onCancel}
      returnFocus={(shown) => returnFocus(shown.id)}
      widthClassName="w-[min(420px,calc(100vw-32px))]"
    />
  )
}

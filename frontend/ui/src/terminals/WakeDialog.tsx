import type { OwedWake } from "@novadeck/core/port"
import type { TerminalMetadata, Workspace } from "@novadeck/core/types"
import { Checkbox } from "@novadeck/toolkit/Checkbox"
import { ConfirmDialog } from "@novadeck/toolkit/ConfirmDialog"
import { ModalList } from "@novadeck/toolkit/ModalList"
import { SubjectBar, SubjectDetail, SubjectName, SubjectSide } from "@novadeck/toolkit/SubjectBar"
import { Moon } from "lucide-react"
import { useState } from "react"

import { TerminalSubject } from "./TerminalSubject"

// An agent the dialog asks about, with its terminal and its project's name.
export type WakeRow = {
  readonly terminal: TerminalMetadata
  readonly project: string
  readonly why: OwedWake["why"]
}

// The agents asked about, as the workspace has them: one it doesn't know yet waits unshown.
export const wakeRows = (pending: readonly OwedWake[], workspace: Workspace): readonly WakeRow[] =>
  pending.flatMap(({ terminalId, why }) => {
    for (const project of workspace.projects)
      for (const session of project.history) {
        const terminal = session.state.roster.terminals.find((each) => each.id === terminalId)
        if (terminal) return [{ terminal, project: project.name, why }]
      }
    return []
  })

export const sameWakeRows = (a: readonly WakeRow[], b: readonly WakeRow[]): boolean =>
  a.length === b.length &&
  a.every((row, index) => {
    const other = b[index]!
    return row.terminal === other.terminal && row.project === other.project && row.why === other.why
  })

// What each was doing, at the end of its row.
const reasons: Record<OwedWake["why"], string> = {
  running: "mid-turn",
  waking: "waiting on its own task",
  messages: "messages waiting",
  newer: "working",
}

// The same for one agent, as the fact its question opens with.
const facts: Record<OwedWake["why"], string> = {
  running: "Novadeck stopped in the middle of its turn.",
  waking: "Novadeck stopped while it was waiting on its own task.",
  messages: "Novadeck stopped before it read its messages.",
  newer: "Novadeck stopped while it was working.",
}

// One agent's strip is its terminal's, with its project; several have their count.
const wakeBar = (rows: readonly WakeRow[]): React.JSX.Element => {
  const only = rows.length === 1 ? rows[0] : undefined
  if (only)
    return (
      <SubjectBar terminal>
        <TerminalSubject terminal={only.terminal} />
        <SubjectDetail end>
          <bdi>{only.project}</bdi>
        </SubjectDetail>
      </SubjectBar>
    )
  return (
    <SubjectBar>
      <SubjectSide>
        <Moon size={14} strokeWidth={1.5} aria-hidden="true" />
        <SubjectName>Asleep</SubjectName>
      </SubjectSide>
      <SubjectDetail end>{rows.length} agents</SubjectDetail>
    </SubjectBar>
  )
}

// Asks, as Novadeck opens again soon after it stopped, which of the agents it cut short carry
// on. Nothing wakes before the answer; Escape and a click outside leave them all asleep.
export const WakeDialog = ({
  rows,
  onAnswer,
}: {
  readonly rows: readonly WakeRow[]
  readonly onAnswer: (terminalIds: readonly string[], wake: boolean) => void
}): React.JSX.Element => {
  // The ones the person unticked; any asked about later starts ticked.
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set())
  // The question up, kept while the dialog animates out.
  const [kept, setKept] = useState(rows)
  if (rows.length > 0 && rows !== kept) setKept(rows)
  const only = kept.length === 1 ? kept[0] : undefined
  const ids = kept.map(({ terminal }) => terminal.id)
  // One agent has no box, so the question is about it whatever was unticked before.
  const picked = only ? ids : ids.filter((id) => !left.has(id))
  // Rows name their project only where the agents come from more than one.
  const projects = new Set(kept.map(({ project }) => project)).size
  const pick = (id: string, on: boolean): void =>
    setLeft((before) => {
      const next = new Set(before)
      if (on) next.delete(id)
      else next.add(id)
      return next
    })
  const list = (
    <ModalList className="wake-list" label="Agents">
      {kept.map(({ terminal, project, why }) => (
        <li key={terminal.id}>
          <label className="wake-row">
            <Checkbox checked={!left.has(terminal.id)} onChange={(on) => pick(terminal.id, on)} />
            <span className="wake-agent">
              <TerminalSubject terminal={terminal} />
              <span className="wake-why">
                {projects > 1 && (
                  <>
                    <bdi>{project}</bdi> ·{" "}
                  </>
                )}
                {reasons[why]}
              </span>
            </span>
          </label>
        </li>
      ))}
    </ModalList>
  )
  return (
    <ConfirmDialog
      // The question is the same while any is left, whatever changes in the rows.
      subject={rows.length > 0 ? "wake" : null}
      bar={() => wakeBar(kept)}
      title={() => (only ? "Wake this agent?" : "Wake these agents?")}
      description={() =>
        only
          ? `${facts[only.why]} If you wake it, it carries on and uses tokens.`
          : "Novadeck stopped before they were done. The ones you wake carry on and use tokens."
      }
      {...(only ? {} : { body: () => list })}
      confirmLabel={
        only
          ? "Wake agent"
          : picked.length === kept.length
            ? `Wake all ${kept.length}`
            : `Wake ${picked.length}`
      }
      confirmDisabled={picked.length === 0}
      cancelLabel="Leave asleep"
      onConfirm={() => {
        onAnswer(picked, true)
        const rest = ids.filter((id) => !picked.includes(id))
        if (rest.length > 0) onAnswer(rest, false)
      }}
      onCancel={() => onAnswer(ids, false)}
      focus="confirm"
      // An Enter typed ahead as the app opens can't answer it.
      armMs={500}
      widthClassName="w-[min(420px,calc(100vw-32px))]"
    />
  )
}

import type { OwedWake } from "@novadeck/core/port"
import { handleText } from "@novadeck/core/terminals/handle"
import type { TerminalMetadata, Workspace } from "@novadeck/core/types"
import { Checkbox } from "@novadeck/toolkit/Checkbox"
import { ConfirmDialog } from "@novadeck/toolkit/ConfirmDialog"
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

const reasons: Record<OwedWake["why"], string> = {
  running: "Was mid-turn",
  waking: "Was waiting on its own task",
  messages: "Has messages waiting",
  newer: "Was working",
}

const named = ({ terminal }: WakeRow): string =>
  terminal.handle ? handleText(terminal.handle) : "this agent"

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
  const ids = rows.map(({ terminal }) => terminal.id)
  const picked = ids.filter((id) => !left.has(id))
  const only = rows.length === 1 ? rows[0] : undefined
  const pick = (id: string, on: boolean): void =>
    setLeft((before) => {
      const next = new Set(before)
      if (on) next.delete(id)
      else next.add(id)
      return next
    })
  const list = (
    <ul className="wake-list" aria-label="Agents">
      {rows.map(({ terminal, project, why }) => (
        <li key={terminal.id}>
          <label className="wake-row">
            {!only && (
              <Checkbox checked={!left.has(terminal.id)} onChange={(on) => pick(terminal.id, on)} />
            )}
            <span className="wake-agent">
              <TerminalSubject terminal={terminal} />
              <span className="wake-why">
                <bdi>{project}</bdi> · {reasons[why]}
              </span>
            </span>
          </label>
        </li>
      ))}
    </ul>
  )
  return (
    <ConfirmDialog
      // The question is the same while any is left, whatever changes in the rows.
      subject={rows.length > 0 ? "wake" : null}
      title={() => (only ? `Wake ${named(only)}?` : "Wake these agents?")}
      description={() =>
        only
          ? "Novadeck stopped before it was done. Awake, it carries on and uses tokens."
          : "Novadeck stopped before they were done. Awake, they carry on and use tokens."
      }
      body={() => list}
      confirmLabel={only || picked.length === rows.length ? "Wake" : `Wake ${picked.length}`}
      confirmDisabled={picked.length === 0}
      cancelLabel="Leave asleep"
      onConfirm={() => {
        onAnswer(picked, true)
        const rest = ids.filter((id) => left.has(id))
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

import { SquareTerminal } from "lucide-react"
import { useEffect, useRef, useState, type ComponentType } from "react"

import { settingsCardClasses } from "./settings"

// A card of compact rows, one per agent or forge (settings.css, `.settings-compact`), so the
// page's other settings start on its first screen.
export const compactCardClasses = `${settingsCardClasses} settings-compact m-0 p-0`
export const compactRowClasses =
  "settings-row flex min-h-11 items-center justify-between gap-4 px-4 py-2 text-body"

// A mark in a small tile, the brand tile while its row is on (settings.css); an outline where
// what it stands for isn't installed.
export const RowTile = ({
  icon: Icon,
  missing = false,
}: {
  readonly icon: ComponentType<{ size?: number; strokeWidth?: number }>
  readonly missing?: boolean
}): React.JSX.Element => (
  <span
    className="choice-card-tile settings-row-tile flex size-7 flex-none items-center justify-center"
    data-missing={missing || undefined}
    aria-hidden="true"
  >
    <Icon size={16} strokeWidth={1.5} />
  </span>
)

// What isn't installed first goes last, each in its own order.
export const installedFirst = <T extends { readonly available: boolean }>(
  items: readonly T[],
): readonly T[] => [
  ...items.filter(({ available }) => available),
  ...items.filter(({ available }) => !available),
]

// A tool that isn't here: "Not installed" and Install, a quiet link. Install opens the row to the command its
// installer runs, whole so nothing it will do is hidden, and runs it in a terminal of the
// workspace only once asked to: Run in terminal. Screen readers hear the command with the button
// from the start. `id` names the row (`agent-claude`, `forge-github`): its label takes it, its
// note `${id}-note`. Install and Run carry `data-${mark}-install`, which a row that needs it
// focuses.
export const InstallRow = ({
  id,
  mark,
  label,
  icon,
  command,
  running,
  onInstall,
}: {
  readonly id: string
  readonly mark: "agent" | "forge"
  readonly label: string
  readonly icon: ComponentType<{ size?: number; strokeWidth?: number }>
  readonly command: string
  readonly running: boolean
  readonly onInstall: () => void
}): React.JSX.Element => {
  const [asking, setAsking] = useState(false)
  const install = useRef<HTMLButtonElement>(null)
  const run = useRef<HTMLButtonElement>(null)
  // Focus follows the step: to Run as the command opens, back to Install as it closes, so it is
  // never dropped out of the dialog. Nothing moves it on the first render.
  const shown = useRef(asking)
  useEffect(() => {
    if (shown.current === asking) return
    shown.current = asking
    ;(asking ? run : install).current?.focus()
  }, [asking])
  // An installer that starts meanwhile (from the welcome, or one still settling) closes the
  // command as it renders: Install now reads as installing, and nothing runs it twice.
  const [wasRunning, setWasRunning] = useState(running)
  if (running !== wasRunning) {
    setWasRunning(running)
    if (running) setAsking(false)
  }
  const noteId = `${id}-note`
  const marked = { [`data-${mark}-install`]: true }
  return (
    <li className={`${compactRowClasses} flex-wrap`}>
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <RowTile icon={icon} missing />
        <span id={id} className="settings-label">
          {label}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-3">
        {/* While it installs, its button says so. */}
        {!running && (
          <span className="settings-note text-control" aria-hidden="true">
            Not installed
          </span>
        )}
        {/* What Install reads out: the whole command, shown or not; a note to search too, so
            the command finds its row. */}
        <span id={noteId} className="settings-note sr-only">
          {running
            ? "Installing in a terminal of its own."
            : `Not installed. Install runs ${command}`}
        </span>
        {!asking && (
          <button
            ref={install}
            type="button"
            className="button link settings-row-action shrink-0 text-control"
            aria-label={running ? `Installing ${label}` : `Install ${label}`}
            aria-describedby={noteId}
            {...marked}
            // Still focusable while its installer runs, as a pending switch is, and announced so.
            aria-disabled={running || undefined}
            aria-busy={running || undefined}
            onClick={() => {
              if (!running) setAsking(true)
            }}
          >
            {running ? "Installing…" : "Install"}
          </button>
        )}
      </div>
      {asking && (
        <div
          className="settings-row-install flex basis-full flex-col items-start gap-2 pb-1"
          role="group"
          aria-label={`Install ${label}`}
        >
          <span className="settings-description text-control leading-5">
            Install runs this in a terminal of its own:
          </span>
          <code className="settings-command block w-full">{command}</code>
          <div className="flex gap-2">
            <button
              ref={run}
              type="button"
              className="button primary min-h-8 shrink-0 gap-1.5 px-3 text-control"
              {...marked}
              onClick={() => {
                setAsking(false)
                if (!running) onInstall()
              }}
            >
              <SquareTerminal size={13} aria-hidden="true" />
              Run in terminal
            </button>
            <button
              type="button"
              className="button min-h-8 shrink-0 px-3 text-control"
              onClick={() => setAsking(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </li>
  )
}

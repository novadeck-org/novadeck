import type { AgentName } from "@novadeck/core/harnesses"
import { AntigravityIcon } from "@novadeck/toolkit/icons/AntigravityIcon"
import { ClaudeIcon } from "@novadeck/toolkit/icons/ClaudeIcon"
import { CodexIcon } from "@novadeck/toolkit/icons/CodexIcon"
import { OpencodeIcon } from "@novadeck/toolkit/icons/OpencodeIcon"
import { PiIcon } from "@novadeck/toolkit/icons/PiIcon"
import { Switch } from "@novadeck/toolkit/Switch"
import { SquareTerminal } from "lucide-react"
import { useEffect, useRef, useState, type ComponentType } from "react"

import { agentLabels, agentLimit, agentLost, agentNote, type AgentSwitch } from "./agent-switches"
import { settingsCardClasses } from "./settings"

// Each agent's mark, as the welcome dialog's cards show it.
const icons: Readonly<Record<AgentName, ComponentType<{ size?: number; strokeWidth?: number }>>> = {
  claude: ClaudeIcon,
  codex: CodexIcon,
  agy: AntigravityIcon,
  opencode: OpencodeIcon,
  pi: PiIcon,
}

// An agent's row: one of the card's compact rows (settings.css, `.settings-agents`).
const agentRowClasses =
  "settings-row flex min-h-11 items-center justify-between gap-4 px-4 py-2 text-body"

// The agent's mark in a small tile, the brand tile while it is connected (settings.css); an
// outline where it isn't installed.
const Tile = ({
  agent,
  missing = false,
}: {
  readonly agent: AgentName
  readonly missing?: boolean
}): React.JSX.Element => {
  const Icon = icons[agent]
  return (
    <span
      className="choice-card-tile settings-agent-tile flex size-7 flex-none items-center justify-center"
      data-missing={missing || undefined}
      aria-hidden="true"
    >
      <Icon size={16} strokeWidth={1.5} />
    </span>
  )
}

// The installed agents first, then the ones waiting to be installed, each in its own order.
const installedFirst = (agents: readonly AgentSwitch[]): readonly AgentSwitch[] => [
  ...agents.filter(({ available }) => available),
  ...agents.filter(({ available }) => !available),
]

// The command that installs an agent that isn't here, where the backend knows one.
const installerOf = ({ available, installer }: AgentSwitch): string | undefined =>
  available ? undefined : installer

// One card, a compact row per agent, so the page's other settings start on its first screen.
// Each row's switch: on installs Novadeck's plugin into it, off removes it. An agent that is
// not installed, or one mid-change, cannot be switched. One not installed whose installer is
// known offers Install in place of its switch, where `onInstall` is given, and reads as
// installing while its installer runs. The installed agents come first.
export const AgentSwitches = ({
  agents,
  onChange,
  onInstall,
  installing,
}: {
  readonly agents: readonly AgentSwitch[]
  readonly onChange: (agent: AgentSwitch["agent"], connected: boolean) => void
  readonly onInstall?: ((agent: AgentName, command: string) => void) | undefined
  // The agents whose installer runs now.
  readonly installing?: ReadonlySet<AgentName> | undefined
}): React.JSX.Element => (
  <ul className={`${settingsCardClasses} settings-agents m-0 p-0`} aria-label="Agents">
    {installedFirst(agents).map((toggle) => {
      const label = agentLabels[toggle.agent]
      const installer = onInstall ? installerOf(toggle) : undefined
      if (installer)
        return (
          <InstallRow
            key={toggle.agent}
            agent={toggle.agent}
            label={label}
            command={installer}
            running={installing?.has(toggle.agent) === true}
            onInstall={() => onInstall?.(toggle.agent, installer)}
          />
        )
      const note = agentNote(toggle)
      const limit = agentLimit(toggle)
      const lost = agentLost(toggle)
      return (
        <li key={toggle.agent} className={agentRowClasses}>
          <div className="flex min-w-0 items-center gap-3">
            <Tile agent={toggle.agent} missing={!toggle.available} />
            <div className="flex min-w-0 flex-col gap-1">
              <span id={`agent-${toggle.agent}`} className="settings-label">
                {label}
              </span>
              {limit && (
                <span
                  id={`agent-${toggle.agent}-limit`}
                  className="settings-note text-control leading-5"
                  data-tone="warning"
                >
                  {limit}
                </span>
              )}
              {lost && (
                <span
                  id={`agent-${toggle.agent}-lost`}
                  className="settings-note text-control leading-5"
                  data-tone="warning"
                >
                  {lost}
                </span>
              )}
              {note && toggle.error && (
                <span
                  id={`agent-${toggle.agent}-note`}
                  className="settings-note text-control leading-5"
                  data-tone="danger"
                  role="alert"
                >
                  {note}
                </span>
              )}
            </div>
          </div>
          {/* A short state sits beside the switch, so the row keeps its height. */}
          <div className="flex shrink-0 items-center gap-3">
            {note && !toggle.error && (
              <span id={`agent-${toggle.agent}-note`} className="settings-note text-control">
                {note}
              </span>
            )}
            <Switch
              checked={toggle.connected}
              onChange={(connected) => onChange(toggle.agent, connected)}
              labelledBy={`agent-${toggle.agent}`}
              {...(note || limit || lost
                ? {
                    describedBy: [
                      note && `agent-${toggle.agent}-note`,
                      limit && `agent-${toggle.agent}-limit`,
                      lost && `agent-${toggle.agent}-lost`,
                    ]
                      .filter(Boolean)
                      .join(" "),
                  }
                : {})}
              disabled={!toggle.available || toggle.busy}
              busy={toggle.busy}
            />
          </div>
        </li>
      )
    })}
  </ul>
)

// An agent that isn't here: "Not installed" and Install in place of its switch. Install opens
// the row to the command its installer runs, whole so nothing it will do is hidden, and runs it
// in a terminal of the workspace only once asked to: Run in terminal. Screen readers hear the
// command with the button from the start.
const InstallRow = ({
  agent,
  label,
  command,
  running,
  onInstall,
}: {
  readonly agent: AgentName
  readonly label: string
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
  const noteId = `agent-${agent}-note`
  const commandId = `agent-${agent}-command`
  return (
    <li className={`${agentRowClasses} flex-wrap`}>
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <Tile agent={agent} missing />
        <span id={`agent-${agent}`} className="settings-label">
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
        {/* What Install reads out: the whole command, shown or not. */}
        {/* A note to search too, so the command finds its agent. */}
        <span id={noteId} className="settings-note sr-only">
          {running
            ? "Installing in a terminal of its own."
            : `Not installed. Install runs ${command}`}
        </span>
        {!asking && (
          <button
            ref={install}
            type="button"
            className="button min-h-8 shrink-0 px-3 text-control"
            aria-label={running ? `Installing ${label}` : `Install ${label}`}
            aria-describedby={noteId}
            // Focused from a row that needs this agent, as a switch is.
            data-agent-install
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
          id={commandId}
          className="settings-agent-install flex basis-full flex-col items-start gap-2 pb-1"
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
              // Focused from a row that needs this agent while its command is open.
              data-agent-install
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

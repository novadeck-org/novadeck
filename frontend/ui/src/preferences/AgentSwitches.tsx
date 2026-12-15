import type { AgentName } from "@novadeck/core/harnesses"
import { AntigravityIcon } from "@novadeck/toolkit/icons/AntigravityIcon"
import { ClaudeIcon } from "@novadeck/toolkit/icons/ClaudeIcon"
import { CodexIcon } from "@novadeck/toolkit/icons/CodexIcon"
import { OpencodeIcon } from "@novadeck/toolkit/icons/OpencodeIcon"
import { PiIcon } from "@novadeck/toolkit/icons/PiIcon"
import { Sparkles } from "lucide-react"
import { Switch } from "@novadeck/toolkit/Switch"
import type { ComponentType } from "react"

import { agentLabels, agentLimit, agentLost, agentNote, type AgentSwitch } from "./agent-switches"
import {
  compactCardClasses,
  compactRowClasses,
  installedFirst,
  InstallRow,
  RowTile,
} from "./CompactRows"

// Each agent's mark, as the welcome dialog's cards show it.
const icons: Readonly<Record<AgentName, ComponentType<{ size?: number; strokeWidth?: number }>>> = {
  claude: ClaudeIcon,
  codex: CodexIcon,
  agy: AntigravityIcon,
  opencode: OpencodeIcon,
  cursor: Sparkles,
  pi: PiIcon,
}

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
  idPrefix = "agent",
  listLabel = "Agents",
}: {
  readonly agents: readonly AgentSwitch[]
  readonly onChange: (agent: AgentSwitch["agent"], connected: boolean) => void
  readonly onInstall?: ((agent: AgentName, command: string) => void) | undefined
  // The agents whose installer runs now.
  readonly installing?: ReadonlySet<AgentName> | undefined
  // What its rows' ids start with, and the list's name: another machine's group (MachineAgents)
  // gives its own, as the page shows a group per machine.
  readonly idPrefix?: string
  readonly listLabel?: string
}): React.JSX.Element => (
  <ul className={compactCardClasses} aria-label={listLabel}>
    {installedFirst(agents).map((toggle) => {
      const label = agentLabels[toggle.agent]
      const installer = onInstall ? installerOf(toggle) : undefined
      if (installer)
        return (
          <InstallRow
            key={toggle.agent}
            id={`${idPrefix}-${toggle.agent}`}
            mark="agent"
            icon={icons[toggle.agent]}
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
        <li key={toggle.agent} className={compactRowClasses}>
          <div className="flex min-w-0 items-center gap-3">
            <RowTile icon={icons[toggle.agent]} missing={!toggle.available} />
            <div className="flex min-w-0 flex-col gap-1">
              <span id={`${idPrefix}-${toggle.agent}`} className="settings-label">
                {label}
              </span>
              {limit && (
                <span
                  id={`${idPrefix}-${toggle.agent}-limit`}
                  className="settings-note text-control leading-5"
                  data-tone="warning"
                >
                  {limit}
                </span>
              )}
              {lost && (
                <span
                  id={`${idPrefix}-${toggle.agent}-lost`}
                  className="settings-note text-control leading-5"
                  data-tone="warning"
                >
                  {lost}
                </span>
              )}
              {note && toggle.error && (
                <span
                  id={`${idPrefix}-${toggle.agent}-note`}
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
              <span id={`${idPrefix}-${toggle.agent}-note`} className="settings-note text-control">
                {note}
              </span>
            )}
            <Switch
              checked={toggle.connected}
              onChange={(connected) => onChange(toggle.agent, connected)}
              labelledBy={`${idPrefix}-${toggle.agent}`}
              {...(note || limit || lost
                ? {
                    describedBy: [
                      note && `${idPrefix}-${toggle.agent}-note`,
                      limit && `${idPrefix}-${toggle.agent}-limit`,
                      lost && `${idPrefix}-${toggle.agent}-lost`,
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

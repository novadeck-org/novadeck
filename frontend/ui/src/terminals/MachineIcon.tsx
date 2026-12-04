import { machineStateNote, reachable, type Machine } from "@novadeck/core/machines"
import type { LucideIcon } from "lucide-react"

// A terminal's program icon, and the machine it runs on where that isn't here: a corner of the
// icon is cut away and a small server sits in the gap, drawn with the icon's own pen, so the two
// read as one icon (machine-icon.css). Where its machine can't be reached, the icon dims and the
// server takes the warning ink: its terminal still runs there.
export const MachineIcon = ({
  icon: Icon,
  machine,
}: {
  readonly icon: LucideIcon
  readonly machine?: Machine | undefined
}): React.JSX.Element =>
  machine ? (
    <span
      className="machine-icon"
      data-machine={machine.word}
      data-machine-id={machine.id}
      data-reachable={reachable(machine)}
    >
      <Icon size={14} strokeWidth={1.5} className="machine-icon-program" />
      <svg
        className="machine-icon-server"
        width={14}
        height={14}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="16" y="16" width="7" height="7" rx="1.5" />
        <path d="M16 19.5h7" />
      </svg>
    </span>
  ) : (
    <Icon size={14} strokeWidth={1.5} />
  )

// How a terminal's description says where it runs, where that isn't here, and why its machine
// can't be reached now, as its header does.
export const machineWords = (machine: Machine | undefined): string | undefined => {
  if (!machine) return undefined
  const on = `runs on ${machine.word}`
  if (machine.state === "connected") return on
  if (machine.state === "unreachable") return `${on}, which can't be reached`
  return `${on}, ${machineStateNote[machine.state]}`
}

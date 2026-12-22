import type { Backend } from "@novadeck/core/port"
import { handleText } from "@novadeck/core/terminals/handle"
import { MonitorCog } from "lucide-react"
import { useState, useSyncExternalStore } from "react"

// Stays with the workspace across view changes and in Zen, even outside the agent's project.
export const ComputerUse = ({
  computer,
}: {
  readonly computer: NonNullable<Backend["computer"]>
}): React.JSX.Element | null => {
  const { state, stop } = computer
  const { holder, stopKey } = useSyncExternalStore(state.subscribe, state.getSnapshot)
  const [failed, setFailed] = useState<typeof holder>(null)
  if (!holder) return null
  return (
    <ComputerUseWidget
      handle={holder.handle}
      stopKey={stopKey ?? null}
      failed={failed === holder}
      onStop={() => {
        setFailed(null)
        void stop().catch(() => setFailed(holder))
      }}
    />
  )
}

/** The same control in the workspace and in the desktop's floating window. */
export const ComputerUseWidget = ({
  handle,
  stopKey,
  failed = false,
  onStop,
}: {
  readonly handle: string
  readonly stopKey: string | null
  readonly failed?: boolean
  readonly onStop: () => void
}): React.JSX.Element => (
  <div className="computer-use pointer-events-auto flex max-w-[calc(100vw-2rem)] items-center gap-2 py-1.5 pr-1.5 pl-3 text-body">
    <MonitorCog size={16} className="shrink-0" aria-hidden />
    <div className="flex min-w-0 flex-wrap items-center gap-x-2.5">
      <span role="status" className="min-w-0 [overflow-wrap:anywhere]">
        <strong>{handleText(handle)}</strong> is using your computer.
        {failed && " Couldn't stop it. Try again."}
      </span>
      {stopKey && <kbd className="hint whitespace-nowrap">{stopKey.replaceAll("+", " ")}</kbd>}
    </div>
    <button type="button" className="button primary h-7 shrink-0 gap-[5px] px-2" onClick={onStop}>
      Stop
    </button>
  </div>
)

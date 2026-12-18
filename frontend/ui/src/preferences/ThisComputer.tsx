import type { ListenerView, MachineListener } from "@novadeck/core/machine-links"
import { Network } from "lucide-react"
import { useEffect, useState, useSyncExternalStore } from "react"

import { AddonFailure, addonNoteClasses, addonRowClasses } from "./addon-parts"
import { RowTile } from "./CompactRows"
import { CopyCommand } from "./CopyCommand"
import {
  changed,
  defaultListenerPort,
  listenerDescription,
  listenerHelp,
  listenerLabel,
  listenerStatus,
  portOf,
  settingsOf,
  tailscaleCommand,
} from "./listener-words"
import { machineActionClasses, settingsCardClasses } from "./settings"

// Preferences > Machines > This computer (Experimental `machines`): letting phones, browsers and
// other machines reach this computer's Novadeck, at an address the person gives
// (architecture/runner-service.md, "Step 2"). Only a desktop app sets it, on its own computer
// (`view.settable`); elsewhere the section doesn't show.

// What a failed call tells the person: the runner's own words where it gave some.
const failureOf = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : "Something went wrong. Try again."

// The listener's view, read again each time the section shows.
export const useListener = (listener: MachineListener | undefined): ListenerView | null => {
  useEffect(() => listener?.refresh(), [listener])
  return useSyncExternalStore(
    listener?.view.subscribe ?? noView.subscribe,
    listener?.view.getSnapshot ?? noView.getSnapshot,
  )
}

const noView = { subscribe: () => () => {}, getSnapshot: () => null }

export const ThisComputer = ({
  listener,
  view,
}: {
  readonly listener: MachineListener
  readonly view: ListenerView
}): React.JSX.Element => {
  const kept = view.settings
  const [url, setUrl] = useState(kept?.url ?? "")
  const [port, setPort] = useState(String(kept?.port ?? defaultListenerPort))
  const [failure, setFailure] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const on = view.state !== "off"
  const run = (settings: Parameters<MachineListener["set"]>[0]): void => {
    setBusy(true)
    setFailure(null)
    // What is kept then shows in the fields: the section starts this card again on each change.
    listener
      .set(settings)
      .then(() => setExpanded(false))
      .catch((error: unknown) => setFailure(failureOf(error)))
      .finally(() => setBusy(false))
  }
  // Turned on, or saved, at what the fields say; what's missing is said instead.
  const listen = (): void => {
    const read = settingsOf(url, port)
    if ("missing" in read) setFailure(read.missing)
    else run(read.settings)
  }
  const status = listenerStatus(view)
  const shownPort = portOf(port) ?? defaultListenerPort
  return (
    <div className={settingsCardClasses}>
      <div className={addonRowClasses}>
        <RowTile icon={Network} />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span id="listener-label" className="settings-label">
            {listenerLabel}
          </span>
          <span id="listener-description" className={addonNoteClasses}>
            {status ?? listenerDescription}
          </span>
        </span>
        <button
          type="button"
          className={machineActionClasses}
          aria-expanded={expanded}
          disabled={busy}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Close" : on ? "Manage" : "Set up"}
        </button>
      </div>
      {expanded && (
        <>
          <form
            className={`${addonRowClasses} flex-wrap`}
            onSubmit={(event) => {
              event.preventDefault()
              listen()
            }}
          >
            <label className="field flex min-h-8 min-w-0 flex-1 items-center px-2.5">
              <input
                className="field-input min-w-0 flex-1 text-control"
                aria-label="Address others open"
                placeholder="https://laptop.tailnet.ts.net"
                spellCheck={false}
                autoComplete="off"
                inputMode="url"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
              />
            </label>
            <label className="field flex min-h-8 w-24 shrink-0 items-center px-2.5">
              <input
                className="field-input min-w-0 flex-1 text-control"
                aria-label="Port on this computer"
                inputMode="numeric"
                autoComplete="off"
                value={port}
                onChange={(event) => setPort(event.target.value)}
              />
            </label>
            {(!on || changed(kept, url, port)) && (
              <button type="submit" className={machineActionClasses} disabled={busy}>
                Save
              </button>
            )}
            {on && (
              <button
                type="button"
                className={machineActionClasses}
                disabled={busy}
                onClick={() => run(null)}
              >
                Turn off
              </button>
            )}
          </form>
          <div className={addonRowClasses}>
            <span className="flex min-w-0 flex-1 flex-col gap-1.5">
              <span className={addonNoteClasses}>{listenerHelp(shownPort)}</span>
              <CopyCommand
                ghost
                command={tailscaleCommand(shownPort)}
                label="Tailscale's command"
              />
            </span>
          </div>
        </>
      )}
      {(failure ?? (view.state === "failed" ? view.failure : undefined)) && (
        <div className={addonRowClasses}>
          <AddonFailure>{failure ?? view.failure ?? ""}</AddonFailure>
        </div>
      )}
    </div>
  )
}

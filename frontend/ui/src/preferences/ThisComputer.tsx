import type { ListenerView, MachineListener } from "@novadeck/core/machine-links"
import { Switch } from "@novadeck/toolkit/Switch"
import { useEffect, useState, useSyncExternalStore } from "react"

import { AddonFailure, addonNoteClasses, addonRowClasses } from "./addon-parts"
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
import { settingsCardClasses } from "./settings"

// Preferences > Machines > This computer (Experimental `machines`): letting phones, browsers and
// other machines reach this computer's Novadeck, at an address the person gives
// (architecture/runner-service.md, "Step 2"). Only a desktop app sets it, on its own computer
// (`view.settable`); elsewhere the section doesn't show.

const buttonClasses = "button min-h-8 shrink-0 px-3 text-control"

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
  const on = view.state !== "off"
  const run = (settings: Parameters<MachineListener["set"]>[0]): void => {
    setBusy(true)
    setFailure(null)
    listener
      .set(settings)
      .then(
        // What is kept shows in the fields, as the runner writes the address out.
        (next) => {
          if (next.settings === null) return
          setUrl(next.settings.url)
          setPort(String(next.settings.port))
        },
        (error: unknown) => setFailure(failureOf(error)),
      )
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
        <span className="flex min-w-0 flex-col gap-1">
          <span id="listener-label" className="settings-label">
            {listenerLabel}
          </span>
          <span id="listener-description" className={addonNoteClasses}>
            {listenerDescription}
          </span>
        </span>
        <Switch
          checked={on}
          onChange={(next) => (next ? listen() : run(null))}
          labelledBy="listener-label"
          describedBy="listener-description"
          disabled={busy}
        />
      </div>
      <form
        className={addonRowClasses}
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
        {on && changed(kept, url, port) && (
          <button type="submit" className={buttonClasses} disabled={busy}>
            Save
          </button>
        )}
      </form>
      <div className={addonRowClasses}>
        <span className="flex min-w-0 flex-1 flex-col gap-1.5">
          <span className={addonNoteClasses}>{listenerHelp(shownPort)}</span>
          <CopyCommand command={tailscaleCommand(shownPort)} label="Tailscale's command" />
        </span>
      </div>
      {status && !failure && (
        <div className={addonRowClasses}>
          <span className={addonNoteClasses} role="status">
            {status}
          </span>
        </div>
      )}
      {(failure ?? (view.state === "failed" ? view.failure : undefined)) && (
        <div className={addonRowClasses}>
          <AddonFailure>{failure ?? view.failure ?? ""}</AddonFailure>
        </div>
      )}
    </div>
  )
}

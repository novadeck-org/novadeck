import {
  serverUpdateView,
  type ServerUpdate,
  type ServerUpdatePress,
  type ServerUpdates,
} from "@novadeck/core/server-update"
import {
  ownServerUpdateKey,
  serverUpdatePresses,
  setServerUpdatePress,
} from "@novadeck/core/server-update-press"
import { LoaderCircle } from "lucide-react"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"

import { AddonFailure, addonNoteClasses, addonRowClasses, AddonRow } from "./addon-parts"
import { settingsCardClasses } from "./settings"

// A server's update in Preferences > Machines (architecture/server-update.md): on its own page
// ("This server") and on its row among the linked machines. It says what the server runs and
// whether a newer release is out, offers Update now, then follows the update through the
// server's restart to how it ended.

// What a failed call tells the person: the runner's own words where it gave some.
const failureOf = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : "Something went wrong."

const buttonClasses = "button min-h-8 shrink-0 px-3 text-control"

// The time, moved on every few seconds while an update this app started waits on the server,
// so the row turns to "hasn't answered" once it has been away too long.
const useNow = (ticking: boolean): number => {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!ticking) return undefined
    const timer = setInterval(() => setNow(Date.now()), 5_000)
    return () => clearInterval(timer)
  }, [ticking])
  return now
}

// The update part of a server's card: what it runs and whether a newer one is out, Update now,
// the update's steps, and how it ended. `id` is the linked machine's; absent for this app's own
// runner. `word` names the server in the button's label.
export const ServerUpdateRow = ({
  update,
  updates,
  id,
  word,
  reachable,
}: {
  readonly update: ServerUpdate
  readonly updates: ServerUpdates
  readonly id?: string
  readonly word: string
  readonly reachable: boolean
}): React.JSX.Element => {
  const key = id ?? ownServerUpdateKey
  const press = useSyncExternalStore(
    serverUpdatePresses.subscribe,
    () => serverUpdatePresses.getSnapshot()[key] ?? null,
  )
  const [failure, setFailure] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const now = useNow(press !== null || (!reachable && update.running !== null))
  // Since when the app has lost the server: a server away too long after its update is said to
  // be so, counted from then rather than from the press, as a download may take its time.
  const [lostAt, setLostAt] = useState<number | null>(() => (reachable ? null : Date.now()))
  useEffect(() => {
    const at = Date.now()
    const timer = setTimeout(() => setLostAt((since) => (reachable ? null : (since ?? at))), 0)
    return () => clearTimeout(timer)
  }, [reachable])
  const away = reachable ? null : (lostAt ?? now)
  const view = serverUpdateView(update, {
    press,
    away,
    now,
    name: id === undefined ? "This server" : word,
  })
  // Told once: an ending stays on the row until the person leaves the page, and the next press
  // starts from it.
  const ended = view.kind === "updated" || view.kind === "failed"
  const start = (): void => {
    setStarting(true)
    setFailure(null)
    setServerUpdatePress(key, {
      from: update.version,
      at: Date.now(),
      lastAt: update.last?.at ?? null,
    })
    updates
      .update(id)
      .catch((error: unknown) => {
        setServerUpdatePress(key, null)
        setFailure(failureOf(error))
      })
      .finally(() => setStarting(false))
  }
  const offered = view.kind === "available" || view.kind === "failed"
  return (
    <>
      <div className={addonRowClasses}>
        <span
          className="flex min-w-0 flex-1 flex-col gap-1"
          role="status"
          data-server-update={view.kind}
        >
          {view.title && <span>{view.title}</span>}
          {view.text && <span className={addonNoteClasses}>{view.text}</span>}
        </span>
        {view.kind === "updating" && (
          <span
            className="settings-description shrink-0"
            role="progressbar"
            aria-label={`Updating ${word}`}
          >
            <LoaderCircle size={16} strokeWidth={1.6} className="motion-safe:animate-spin" />
          </span>
        )}
        {offered && (
          <button
            type="button"
            className={buttonClasses}
            aria-label={`${view.kind === "failed" ? "Try updating" : "Update"} ${word} now`}
            disabled={starting || !reachable}
            onClick={start}
          >
            {view.kind === "failed" ? "Try again" : "Update now"}
          </button>
        )}
      </div>
      {failure && (
        <div className={addonRowClasses}>
          <AddonFailure>{failure}</AddonFailure>
        </div>
      )}
      {ended && press && <EndedPress pressKey={key} press={press} />}
    </>
  )
}

// Forgets the press once its ending was shown and the person moved on: the row leaving
// (Preferences closed, another page) clears it, so the next visit starts from the server's state.
// Checked a moment after the effect's cleanup, as React runs a new effect's cleanup and the effect
// again at once in development (Strict Mode), which isn't the row leaving.
const EndedPress = ({
  pressKey,
  press,
}: {
  readonly pressKey: string
  readonly press: ServerUpdatePress
}): null => {
  const shown = useRef(false)
  useEffect(() => {
    shown.current = true
    return () => {
      shown.current = false
      setTimeout(() => {
        // Not a newer press, as a Try again made since.
        if (!shown.current && serverUpdatePresses.getSnapshot()[pressKey] === press)
          setServerUpdatePress(pressKey, null)
      }, 0)
    }
  }, [pressKey, press])
  return null
}

// Preferences > Machines' first section on a server's own page: the server this page is served
// by, and its update. Absent where the app's own runner is no server.
export const ThisServer = ({
  updates,
}: {
  readonly updates: ServerUpdates
}): React.JSX.Element | null => {
  const update = useSyncExternalStore(updates.here.subscribe, updates.here.getSnapshot)
  if (!update) return null
  return (
    <div className={settingsCardClasses}>
      <AddonRow
        scope="server"
        id="update"
        label="Novadeck on this server"
        description={`${update.channel === "stable" ? "Follows stable releases" : "Follows every release, prereleases too"}. An update restarts the server, and its terminals come back.`}
      />
      <ServerUpdateRow update={update} updates={updates} word="this server" reachable />
    </div>
  )
}

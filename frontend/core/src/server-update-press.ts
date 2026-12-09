import type { ServerUpdatePress } from "./server-update"
import { createStore } from "./store"

// The updates this app started on servers (server-update.ts), by machine ("" for its own
// runner), kept until their ending is told: in the window, not a row, as Preferences closes and
// the server's own page swaps the app for its sign-in screen while the server restarts, and both
// read them. The own runner's is also kept in the tab's session, for the reload that loads the
// new version's page.
export const ownServerUpdateKey = ""
const sessionKey = "novadeck:server-update-press"

const readOwn = (): ServerUpdatePress | null => {
  try {
    const kept = JSON.parse(sessionStorage.getItem(sessionKey) ?? "null") as unknown
    return typeof kept === "object" &&
      kept !== null &&
      typeof (kept as ServerUpdatePress).from === "string" &&
      typeof (kept as ServerUpdatePress).at === "number" &&
      (typeof (kept as ServerUpdatePress).lastAt === "number" ||
        (kept as ServerUpdatePress).lastAt === null)
      ? (kept as ServerUpdatePress)
      : null
  } catch {
    return null
  }
}

export const serverUpdatePresses = createStore<Readonly<Record<string, ServerUpdatePress>>>(
  ((own) => (own ? { [ownServerUpdateKey]: own } : {}))(readOwn()),
)

export const setServerUpdatePress = (key: string, press: ServerUpdatePress | null): void => {
  const { [key]: _, ...rest } = serverUpdatePresses.getSnapshot()
  serverUpdatePresses.update(() => (press ? { ...rest, [key]: press } : rest))
  if (key !== ownServerUpdateKey) return
  try {
    if (press) sessionStorage.setItem(sessionKey, JSON.stringify(press))
    else sessionStorage.removeItem(sessionKey)
  } catch {
    // A tab without storage: the ending is still told until a reload.
  }
}

// Forgets every press, as a new window starts with none: for tests.
export const forgetServerUpdatePresses = (): void => {
  for (const key of Object.keys(serverUpdatePresses.getSnapshot())) setServerUpdatePress(key, null)
}

// How long after its press an update of the own server still explains it going away.
export const serverUpdatePressRecentMs = 30 * 60_000

// Whether an update of the own server was pressed in this tab lately, as of `now`.
export const ownServerUpdatePressed = (
  pressed: Readonly<Record<string, ServerUpdatePress>>,
  now: number,
): boolean => {
  const press = pressed[ownServerUpdateKey]
  return press !== undefined && now - press.at < serverUpdatePressRecentMs
}

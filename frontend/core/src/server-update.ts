import type { Store } from "./store"

// Updating a Novadeck server (novadeck-server, dev-docs/server.md) from the app, behind the
// Experimental Machines switch (architecture/server-update.md): the server's own page, and every
// app it's linked to, say when a newer release is out on its channel, and Update now runs what
// `novadeck-server update` runs there. Any device signed in to the server can press it, as any
// can run that command in one of its terminals.

// Which releases a server's `update` follows: the newest stable one, or the newest of all.
export type ServerChannel = "stable" | "prerelease"

// Where an update under way is. `restarting` is the last step: the server goes away, and comes
// back on the new version.
export type ServerUpdateStep =
  | "starting"
  | "downloading"
  | "verifying"
  | "installing"
  | "restarting"

// A server's update, as the server says it.
// - `version`, `channel`: what it runs, and what its updates follow.
// - `blocked`: it can't update itself from here, as it doesn't run as its service (started by
//   hand); `novadeck-server update` there still works.
// - `newest`: the newest release on its channel when a check last went through (the same as
//   `version` when nothing is newer); null before one did. `checkedAt` is when the last check
//   ran, and `checkFailed` why it didn't go through, in the server's words (null when it did).
// - `running`: an update under way: its step, and the version it installs once known.
// - `last`: how the server's last update ended, kept across its restart, so an ending the app
//   didn't see live is still told. Null when it never updated.
export type ServerUpdate = {
  readonly version: string
  readonly channel: ServerChannel
  readonly blocked: boolean
  readonly newest: string | null
  readonly checkedAt: number | null
  readonly checkFailed: string | null
  readonly running: { readonly step: ServerUpdateStep; readonly to: string | null } | null
  readonly last: ServerUpdateResult | null
}

// `to` is null for an update that found nothing newer after all.
export type ServerUpdateResult =
  | {
      readonly ok: true
      readonly from: string
      readonly to: string | null
      readonly at: number
    }
  | {
      readonly ok: false
      readonly from: string
      readonly to: string | null
      readonly why: string
      readonly at: number
    }

export type ServerUpdates = {
  // This app's own runner, while it's a server; null while it isn't (a desktop app's runner) or
  // hasn't said yet.
  readonly here: Store<ServerUpdate | null>
  // The linked machines that are servers, by link id (machine-links.ts), as each last said; a
  // machine missing is no server, or hasn't said.
  readonly linked: Store<Readonly<Record<string, ServerUpdate>>>
  // Starts updating this app's own runner (no id) or a linked one. Resolves once the update has
  // started there, and its steps come on `here` or `linked`; rejects, in words to show, when it
  // can't (already updating, nothing newer, not a server, out of reach).
  readonly update: (id?: string) => Promise<void>
}

// Whether a newer release than the one it runs is out on its channel.
export const updateAvailable = (update: ServerUpdate): boolean =>
  update.newest !== null && newer(update.newest, update.version)

// Whether `a` is a newer version than `b`: compared part by part as numbers, `1.21.10` after
// `1.21.9`, and a release after its own prerelease (`1.22.0` after `1.22.0-beta.3`).
export const newer = (a: string, b: string): boolean => compareVersions(a, b) > 0

const compareVersions = (a: string, b: string): number => {
  const [mainA = "", preA] = a.replace(/^v/, "").split("-", 2)
  const [mainB = "", preB] = b.replace(/^v/, "").split("-", 2)
  const partsA = mainA.split(".").map(Number)
  const partsB = mainB.split(".").map(Number)
  for (let i = 0; i < Math.max(partsA.length, partsB.length); i++) {
    const diff = (partsA[i] ?? 0) - (partsB[i] ?? 0)
    if (Number.isNaN(diff)) return 0
    if (diff !== 0) return diff
  }
  if (preA === preB) return 0
  if (preA === undefined) return 1
  if (preB === undefined) return -1
  return preA.localeCompare(preB, "en", { numeric: true })
}

// An update this app started on a server: the version it ran then, when (this app's clock), and
// the `at` of the server's `last` then, so an older ending (the failure a Try again follows) isn't
// taken for this one's. Server times are only compared with each other, never with this app's.
export type ServerUpdatePress = {
  readonly from: string
  readonly at: number
  readonly lastAt: number | null
}

// How long a server pressed to update may stay away before the row says it didn't come back.
export const serverUpdateGoneMs = 3 * 60_000

// What a server's row says of its update: a title where there's news (null while it simply runs
// the newest), the line under it, and whether it offers Update now (`available`, and `failed`
// again as Try again). `press` is the update this app started there, kept until its ending is
// told; `reachable` whether the app reaches the server now; `now` the time.
export type ServerUpdateView = {
  readonly kind: "current" | "blocked" | "available" | "updating" | "gone" | "updated" | "failed"
  readonly title: string | null
  readonly text: string
}

const stepText: Record<ServerUpdateStep, string> = {
  starting: "Starting.",
  downloading: "Downloading.",
  verifying: "Checking the download.",
  installing: "Installing.",
  restarting: "Restarting. Novadeck reconnects on its own.",
}

const updating = (to: string | null, step: ServerUpdateStep): ServerUpdateView => ({
  kind: "updating",
  title: to === null ? "Updating" : `Updating to ${to}`,
  text: stepText[step],
})

export const serverUpdateView = (
  update: ServerUpdate,
  {
    press,
    reachable,
    now,
    name,
  }: {
    readonly press: ServerUpdatePress | null
    readonly reachable: boolean
    readonly now: number
    // The server as the copy names it: its word in the machines list, "This server" on its own
    // page. A sentence starts with it as it is.
    readonly name: string
  },
): ServerUpdateView => {
  const { last, running } = update
  if (press !== null && !reachable)
    return now - press.at >= serverUpdateGoneMs
      ? {
          kind: "gone",
          title: "Not back yet",
          text: `${name} hasn't answered since its update started. Check its service there: journalctl --user -u novadeck-server.`,
        }
      : updating(running?.to ?? update.newest, "restarting")
  if (running) return updating(running.to, running.step)
  // The ending of the update pressed here: the one that started from the version it ran then.
  if (press !== null && last !== null && last.from === press.from && last.at !== press.lastAt) {
    if (last.ok)
      return last.to === null || last.to === last.from
        ? {
            kind: "updated",
            title: "Nothing newer after all",
            text: `${name} runs ${update.version}, the newest on ${update.channel}.`,
          }
        : { kind: "updated", title: `Updated to ${last.to}`, text: "" }
    return {
      kind: "failed",
      title: last.to === null ? "Couldn't update" : `Couldn't update to ${last.to}`,
      text: `${sentence(last.why)} ${name} still runs ${update.version}.`,
    }
  }
  // Pressed, and not under way yet: the server is starting it.
  if (press !== null) return updating(update.newest, "starting")
  if (updateAvailable(update))
    return update.blocked
      ? {
          kind: "blocked",
          title: "Update available",
          text: `${update.newest} is out on ${update.channel}. ${name} runs ${update.version}, started by hand, so update it there with novadeck-server update.`,
        }
      : {
          kind: "available",
          title: "Update available",
          text: `${update.newest} is out on ${update.channel}. ${name} runs ${update.version}.`,
        }
  if (update.checkFailed !== null)
    return {
      kind: "current",
      title: null,
      text: `Runs ${update.version}. Couldn't check for a newer one. ${sentence(update.checkFailed)}`,
    }
  return {
    kind: "current",
    title: null,
    text:
      update.newest === null
        ? `Runs ${update.version}, on ${update.channel}.`
        : `Runs ${update.version}, the newest on ${update.channel}.`,
  }
}

// A reason as a sentence: a capital to start, a stop to end.
const sentence = (text: string): string => {
  const trimmed = text.trim()
  if (!trimmed) return ""
  const capital = trimmed[0]!.toUpperCase() + trimmed.slice(1)
  return /[.!?]$/.test(capital) ? capital : `${capital}.`
}

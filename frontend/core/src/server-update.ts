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
// - `newest`: the newest release on its channel, as the last check found it (the same as
//   `version` when nothing is newer); null before a check, and after one that failed.
//   `checkedAt` is when the last check ran, and `checkFailed` why it didn't go through, in the
//   server's words (null when it did).
// - `available`: the server's own word that `newest` is newer than what it runs: its update
//   installs exactly when this says so, so the app never compares versions itself.
// - `running`: an update under way: its step, and the version it installs once known.
// - `last`: how the server's last update ended, kept across its restart, so an ending the app
//   didn't see live is still told. Null when it never updated.
export type ServerUpdate = {
  readonly version: string
  readonly channel: ServerChannel
  readonly blocked: boolean
  readonly newest: string | null
  readonly available: boolean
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

// Whether a newer release than the one it runs is out on its channel, as the server says.
export const updateAvailable = (update: ServerUpdate): boolean =>
  update.available && update.newest !== null

// An update this app started on a server: the version it ran then, when (this app's clock), and
// the `at` of the server's `last` then, so an older ending (the failure a Try again follows) isn't
// taken for this one's. Server times are only compared with each other, never with this app's.
export type ServerUpdatePress = {
  readonly from: string
  readonly at: number
  readonly lastAt: number | null
}

// How long a server that went away while updating may stay away before the row says it didn't
// come back: counted from when the app lost it, so a slow download is no reason.
export const serverUpdateGoneMs = 3 * 60_000

// What the app says of a server that went away for its update and hasn't come back.
export const serverGoneText = (name: string): string =>
  `${name} hasn't answered since its update restarted it. Check its service there: journalctl --user -u novadeck-server.`

// A channel as the copy says it.
const channelText = (channel: ServerChannel): string =>
  channel === "stable" ? "stable" : "the prerelease channel"

// What a server's row says of its update: a title where there's news (null while it simply runs
// the newest), the line under it, and whether it offers Update now (`available`, and `failed`
// again as Try again). `press` is the update this app started there, kept until its ending is
// told; `away` since when the app has lost the server (null while it reaches it); `now` the time.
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
    away,
    now,
    name,
  }: {
    readonly press: ServerUpdatePress | null
    readonly away: number | null
    readonly now: number
    // The server as the copy names it: its word in the machines list, "This server" on its own
    // page. A sentence starts with it as it is.
    readonly name: string
  },
): ServerUpdateView => {
  const { last, running } = update
  const channel = channelText(update.channel)
  // An update under way, as the server says it now.
  if (running && away === null) return updating(running.to, running.step)
  // The ending of the update pressed here: the one that started from the version it ran then.
  // It stays told through a blip in the link, until the row goes.
  if (press !== null && last !== null && last.from === press.from && last.at !== press.lastAt) {
    if (last.ok)
      return last.to === null || last.to === last.from
        ? {
            kind: "updated",
            title: "Nothing newer after all",
            text: `${name} runs ${update.version}, the newest on ${channel}.`,
          }
        : { kind: "updated", title: `Updated to ${last.to}`, text: "" }
    return {
      kind: "failed",
      title: last.to === null ? "Couldn't update" : `Couldn't update to ${last.to}`,
      text: `${sentence(last.why)} ${name} still runs ${update.version}.`,
    }
  }
  // Lost while updating, as it does for the restart: back on its own, else said once it's been
  // away too long, whoever pressed.
  if (away !== null && (press !== null || running))
    return now - away >= serverUpdateGoneMs
      ? { kind: "gone", title: "Not back yet", text: serverGoneText(name) }
      : updating(running?.to ?? update.newest, "restarting")
  // Pressed, and not under way yet: the server is starting it.
  if (press !== null) return updating(update.newest, "starting")
  if (updateAvailable(update)) {
    const out = `${update.newest} is out on ${channel}.`
    if (update.blocked)
      return {
        kind: "blocked",
        title: "Update available",
        text: `${out} ${name} runs ${update.version} outside its service. Update it there with novadeck-server update.`,
      }
    return {
      kind: "available",
      title: "Update available",
      text:
        away === null
          ? `${out} ${name} runs ${update.version}.`
          : `${out} ${name} runs ${update.version}. Update now works once ${name} is connected.`,
    }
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
        ? `Runs ${update.version}, on ${channel}.`
        : `Runs ${update.version}, the newest on ${channel}.`,
  }
}

// A reason as a sentence: a capital to start, a stop to end.
const sentence = (text: string): string => {
  const trimmed = text.trim()
  if (!trimmed) return ""
  const capital = trimmed[0]!.toUpperCase() + trimmed.slice(1)
  return /[.!?]$/.test(capital) ? capital : `${capital}.`
}

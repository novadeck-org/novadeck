import { z } from "zod"

import { openEnum } from "./open.js"

// A headless server's updates (revision 49; dev-docs/server.md, "Updating from a frontend"): what
// it runs, the newest release on its channel, and an update a frontend starts, which runs what
// `novadeck-server update` does and restarts the server.

/** The revision `server.*` and a roster's `server` change came in. */
export const serverUpdateSince = 49

/** The releases `novadeck-server update` follows: stable ones, or every one. */
export const serverChannels = ["stable", "prerelease"] as const

/**
 * Where an update stands: none running (`idle`); the unit that runs it starting; the release's
 * files coming; their checksums and attestation checked; the release put in place; the service
 * restarting, which ends the connection; or `failed`, with words.
 */
export const serverUpdatePhases = [
  "idle",
  "starting",
  "downloading",
  "verifying",
  "installing",
  "restarting",
  "failed",
] as const

/**
 * Why a check found no newest release: GitHub can't be reached; the channel's newest shipped
 * without the server (as a stable release whose server build failed); or else.
 */
export const serverCheckFailures = ["unreachable", "no-server", "other"] as const

/**
 * Why `server.update` started none: this runner isn't a server install, or it doesn't run as its
 * service (started by hand, or with no systemd user manager); an update runs already; nothing
 * newer; or a check failed, as `serverCheckFailures` says.
 */
export const serverUpdateRefusals = [
  "not-a-server",
  "no-service",
  "updating",
  "up-to-date",
  "unreachable",
  "no-server",
  "other",
] as const

const version = z.string().min(1).max(64)
const words = z.string().max(500)

/** A server install's state, as `server.state` and `server.watch` tell it. */
export const serverState = z.strictObject({
  // The release it runs, and the channel `novadeck-server update` follows.
  version,
  channel: openEnum(serverChannels, { since: serverUpdateSince, unknown: { fallback: "stable" } }),
  // Why it can't update itself from here, or null.
  blocked: openEnum(["no-service"], {
    since: serverUpdateSince,
    unknown: { fallback: "no-service" },
  }).nullable(),
  // The newest release on the channel as last checked (at most hourly), or null before the
  // first check; `version` null with `failed` where the check failed.
  newest: z
    .strictObject({
      version: version.nullable(),
      checkedAt: z.number(),
      failed: z
        .strictObject({
          reason: openEnum(serverCheckFailures, {
            since: serverUpdateSince,
            unknown: { fallback: "other" },
          }),
          words,
        })
        .optional(),
    })
    .nullable(),
  // Whether the newest is newer than the release it runs.
  available: z.boolean(),
  // The update running now, if any: its phase, since when (epoch ms), the release it goes to
  // once known, and, where it failed, why.
  update: z.strictObject({
    phase: openEnum(serverUpdatePhases, {
      since: serverUpdateSince,
      unknown: { fallback: "starting" },
    }),
    since: z.number(),
    to: version.optional(),
    words: words.optional(),
  }),
  // How the last update that ended ended, kept across the restart: `from` is the release the
  // server ran when it began, `to` the one it went to (null where it never knew), with words
  // where it failed. One that found nothing newer is ok, to its own release.
  last: z
    .strictObject({
      at: z.number(),
      from: version,
      to: version.nullable(),
      ok: z.boolean(),
      words: words.optional(),
    })
    .optional(),
})

/** What `server.update` answers at once: the update started, or why not. */
export const serverUpdateAnswer = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true) }),
  z.strictObject({
    ok: z.literal(false),
    refused: openEnum(serverUpdateRefusals, {
      since: serverUpdateSince,
      unknown: { fallback: "other" },
    }),
    words,
  }),
])

export type ServerState = z.infer<typeof serverState>
export type ServerChannel = (typeof serverChannels)[number]
export type ServerUpdatePhase = (typeof serverUpdatePhases)[number]
export type ServerCheckFailure = (typeof serverCheckFailures)[number]
export type ServerUpdateRefusal = (typeof serverUpdateRefusals)[number]
export type ServerUpdateAnswer = z.infer<typeof serverUpdateAnswer>

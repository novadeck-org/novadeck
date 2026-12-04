import { z } from "zod"

// The person's own preferences, which follow them from device to device: the runner keeps
// each by its key as the UI wrote it, without reading it, and tells every client of each
// change (dev-docs/backend-api.md, "Preferences"). What a preference means, and its default, is
// the UI's: it reads each value tolerantly, so an older or newer UI's never trips it.

// How many keys the runner keeps, and how long a value (JSON text) may be.
export const maxPreferences = 64
export const maxPreferenceLength = 16_384

/** A preference's name, as "appearance" or "sidebar-order". */
export const preferenceKey = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/)

/** A preference's value as the UI wrote it: JSON text, which the runner doesn't read. */
export const preferenceValue = z.string().min(1).max(maxPreferenceLength)

/**
 * When a value was set, in epoch ms on the hybrid clock runners keep it by: a person's own
 * change is stamped newer than what the runner held, so it is never ignored; one carried from
 * another runner keeps its own. Values from before revision 37 count as 0.
 */
export const stamp = z.number().nonnegative()

/** How many forgotten preferences a runner keeps, apart from `maxPreferences`, by their stamp. */
export const maxForgottenPreferences = 256

/**
 * The preferences as they are, or as they changed: `values` by key, a key whose preference
 * was forgotten as null; `revision`, which every change raises; and `writer`, the client
 * whose change it was, where one client's alone (`preferences.set`). From revision 37, `at`
 * stamps each key in `values` (see `stamp`), and `get` and `watch`'s first answer list the
 * forgotten keys a runner keeps as null, so another runner's older value doesn't bring one back.
 */
export const preferenceChange = z.strictObject({
  values: z.record(preferenceKey, preferenceValue.nullable()),
  revision: z.number().int().nonnegative(),
  writer: z.string().min(1).max(64).nullable(),
  at: z.record(preferenceKey, stamp).optional(),
})

export type PreferenceChange = z.infer<typeof preferenceChange>

// How long the person asked the desktop app to keep the computer awake, when the footer's cup
// says otherwise than "While agents work": `until` is when it ends, in ms since the epoch, or
// null for "Until you turn it off". `hours` is the length picked, "For 1 hour" or "For 3 hours",
// which the menu checks; `until` alone, as a later menu may set, checks none. No choice at all
// (null where this is kept) is "While agents work".
export type AwakeFor = { readonly until: number | null; readonly hours?: 1 | 3 }

// What the desktop app is told: Preferences' switch (`on`, which holds while an agent is at
// work), whether to hold whatever agents do as well (`always`), and when that ends (`until`,
// null for never); agents at work keep the computer awake after it.
// The core can't import the protocol's wire contracts, so this mirrors its `KeepAwakeWish`,
// which frontend/runner-adapter/src/desktop/app.test.ts checks it fits.
export type KeepAwakeWish = {
  readonly on: boolean
  readonly always: boolean
  readonly until: number | null
}

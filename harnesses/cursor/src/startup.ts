import type { PromptShown } from "@novadeck/harness-core/events"
import type { Harness } from "@novadeck/harness-core/harness"

export const heldScreen: NonNullable<Harness["heldScreen"]> = () => undefined

export const signedOut: NonNullable<Harness["signedOut"]> = () => false

export const title = (): PromptShown | undefined => undefined

export const screenVersion = (): string | undefined => undefined

/** Scaffold: no screen version probe yet; marker unused until live-slice lands. */
export const screenMarker: NonNullable<Harness["screenMarker"]> = { text: "agent", columns: 5 }
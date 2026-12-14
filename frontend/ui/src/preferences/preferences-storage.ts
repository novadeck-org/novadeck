import type { AwakeFor } from "@novadeck/core/desktop/keep-awake"
import { viewModes } from "@novadeck/core/state"
import {
  appScales,
  screenReaderPreferences,
  terminalColumnChoices,
  type PreferencesValue,
  type TerminalColumns,
} from "@novadeck/core/types"

import { soundChoiceOf } from "../sounds"
import { appearancePreferenceOf, defaultPreference } from "../theme/apply"
import { themes } from "../theme/themes"
import { fontSizeRange } from "./settings"

export const preferencesStorageKey = "novadeck.preferences"

// A saved size is a whole number in range, as the slider makes; a number out of range or
// between steps (an older or hand-edited file) is brought to the nearest, anything else is
// the default.
export const fontSizeOf = (saved: unknown): number =>
  typeof saved === "number" && Number.isFinite(saved)
    ? Math.min(fontSizeRange.max, Math.max(fontSizeRange.min, Math.round(saved)))
    : fontSizeRange.fallback

// A saved font family is a name as the computer lists it: text of a sensible length with no
// control characters. Anything else is the bundled font, "". A family that is no longer
// installed stays saved, so it returns when the font does.
export const fontFamilyOf = (saved: unknown): string => {
  if (typeof saved !== "string") return ""
  const name = saved.trim()
  // oxlint-disable-next-line no-control-regex -- Control characters are what this refuses.
  return name.length <= 200 && !/[\u0000-\u001f\u007f-\u009f]/.test(name) ? name : ""
}

// The preferences that follow the person from device to device (core's person.ts), by their
// names on the runner. The rest are this device's: its text, its scale, its sounds and
// notifications, its screen reader, its windows. Machines is one switch for the person, on
// every machine they follow: a runner reads it to let a phone or browser sign in.
export const personPreferences = {
  appearance: "appearance",
  enabledViews: "enabled-views",
  chatView: "chat-view",
  agentAvatars: "agent-avatars",
  machines: "machines",
} as const satisfies Partial<Record<keyof PreferencesValue, string>>

// What a page saved before Keep awake left Experimental: its row (`keepAwakeOffered`) and its
// switch (`keepAwake`, on by default, so saved on everywhere).
// And what the first build of Line width saved (`terminalColumns`), its default of 120 columns
// with any other change, so 120 there is no pick.
type SavedPreferences = Partial<PreferencesValue> & {
  readonly keepAwakeOffered?: unknown
  readonly keepAwake?: unknown
  readonly terminalColumns?: unknown
}

// A saved line width, if it is one of Preferences' choices.
const widthChoice = (value: unknown): TerminalColumns | undefined =>
  terminalColumnChoices.find((each) => each === value)

// The line width the person picked: as saved, else what the first build saved unless that was
// its default. None otherwise, so terminals take today's default.
export const terminalWidthOf = (saved: SavedPreferences): TerminalColumns | undefined => {
  const earlier = widthChoice(saved.terminalColumns)
  return widthChoice(saved.terminalWidth) ?? (earlier === 120 ? undefined : earlier)
}

// Keep awake is off unless turned on: as saved, else on only where the person turned on its
// Experimental row and left its switch on.
const stayAwakeOf = (saved: SavedPreferences): boolean =>
  typeof saved.stayAwake === "boolean"
    ? saved.stayAwake
    : saved.keepAwakeOffered === true && saved.keepAwake !== false

// A saved cup choice is a time to keep awake until (ms since the epoch, still ahead) or none
// (`until: null`, until the person turns it off). One already past, or anything else, is no
// choice: the computer is kept awake while agents work, as with the switch alone. It is kept
// only while the switch is on.
export const stayAwakeForOf = (saved: unknown, on: boolean, now: number): AwakeFor | null => {
  if (!on || typeof saved !== "object" || saved === null) return null
  const { until, hours } = saved as { readonly until?: unknown; readonly hours?: unknown }
  if (until === null) return { until: null }
  if (typeof until !== "number" || !Number.isSafeInteger(until) || until <= now) return null
  return hours === 1 || hours === 3 ? { until, hours } : { until }
}

// Saved preferences as the app takes them: each it can read, the default for the rest.
export const preferencesFrom = (
  saved: Partial<PreferencesValue> | null | undefined,
  now: number = Date.now(),
): PreferencesValue => {
  const defaults: PreferencesValue = {
    fontSize: fontSizeRange.fallback,
    fontFamily: "",
    enabledViews: [...viewModes],
    appearance: defaultPreference(themes),
    notifyNeeds: true,
    notifyFinished: true,
    sound: true,
    soundVolume: 0.6,
    soundChoice: "theme",
    ligatures: false,
    screenReader: "auto",
    chatView: false,
    agentAvatars: false,
    toastBeside: true,
    machines: false,
    stayAwake: false,
    stayAwakeFor: null,
    appScale: 100,
  }
  if (typeof saved !== "object" || saved === null) return defaults
  const enabledViews = Array.isArray(saved?.enabledViews)
    ? viewModes.filter((mode) => saved.enabledViews!.includes(mode))
    : defaults.enabledViews
  const stayAwake = stayAwakeOf(saved)
  const terminalWidth = terminalWidthOf(saved)
  return {
    enabledViews: enabledViews.length ? enabledViews : defaults.enabledViews,
    fontSize: fontSizeOf(saved?.fontSize),
    fontFamily: fontFamilyOf(saved?.fontFamily),
    ...(terminalWidth !== undefined && { terminalWidth }),
    appearance: appearancePreferenceOf(saved?.appearance, themes),
    notifyNeeds: typeof saved?.notifyNeeds === "boolean" ? saved.notifyNeeds : defaults.notifyNeeds,
    notifyFinished:
      typeof saved?.notifyFinished === "boolean" ? saved.notifyFinished : defaults.notifyFinished,
    sound: typeof saved?.sound === "boolean" ? saved.sound : defaults.sound,
    soundVolume:
      typeof saved?.soundVolume === "number" && Number.isFinite(saved.soundVolume)
        ? Math.min(1, Math.max(0, saved.soundVolume))
        : defaults.soundVolume,
    soundChoice: soundChoiceOf(saved?.soundChoice),
    ligatures: typeof saved?.ligatures === "boolean" ? saved.ligatures : defaults.ligatures,
    screenReader:
      screenReaderPreferences.find((choice) => choice === saved?.screenReader) ??
      defaults.screenReader,
    chatView: typeof saved?.chatView === "boolean" ? saved.chatView : defaults.chatView,
    agentAvatars:
      typeof saved?.agentAvatars === "boolean" ? saved.agentAvatars : defaults.agentAvatars,
    toastBeside: typeof saved?.toastBeside === "boolean" ? saved.toastBeside : true,
    machines: saved?.machines === true,
    stayAwake,
    stayAwakeFor: stayAwakeForOf(saved?.stayAwakeFor, stayAwake, now),
    // A saved scale the app doesn't offer is the normal one.
    appScale: appScales.find((scale) => scale === saved?.appScale) ?? defaults.appScale,
  }
}

export const readPreferences = (): PreferencesValue => {
  try {
    return preferencesFrom(
      JSON.parse(
        localStorage.getItem(preferencesStorageKey) ?? "null",
      ) as Partial<PreferencesValue> | null,
    )
  } catch {
    return preferencesFrom(null)
  }
}

export const writePreferences = (preferences: PreferencesValue): void => {
  try {
    localStorage.setItem(preferencesStorageKey, JSON.stringify(preferences))
  } catch {
    /* Preferences still apply when storage is unavailable. */
  }
}

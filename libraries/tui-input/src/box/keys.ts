import { setTimeout as sleep } from "node:timers/promises"

import type { ScreenText } from "@novadeck/emulator/headless"

import type { BoxProfile, InputBox } from "./box.js"
import { hidesText } from "./box.js"
import { cursorAtEnd, toEnd } from "./leftover.js"
import { pause } from "./pause.js"
import { sameText } from "./text.js"

/** What pressing keys in a box needs of its terminal. */
export type BoxKeysHost = {
  /** Throws where keys may not go now, as a request waits. */
  readonly admit: () => void
  /** Writes keys as they are; false once the terminal is gone. */
  readonly write: (keys: string) => boolean
  /** The screen once it has drawn all pending output; undefined once the terminal is gone. */
  readonly screen: () => Promise<ScreenText | undefined>
  /** Whether the person's input is still held. */
  readonly holding: () => boolean
}

/** How long keys may take to show, and how often the screen is looked at, in milliseconds. */
export type BoxKeysTiming = { readonly pollMs: number; readonly keysMs: number }

/**
 * What a `pause` waits to see change: the box's mode and text where `profile` reads one, as
 * the rest of the screen may move by itself (a turn's working indicator), else every row.
 */
export const keysMark = (screen: ScreenText, profile?: BoxProfile): string => {
  const box = profile?.read(screen)
  return box ? `${box.mode}\n${box.text}` : screen.rows.join("\n")
}

/**
 * Waits out a `pause`: a few polls, then on until `look` differs from `before`, as the program
 * took the keys written since, for at most `keysMs`. A fixed wait alone was too short on a
 * loaded Windows runner: opencode took its Ctrl-C after the Backspace behind it had come, and
 * lost that Backspace, its box left empty in its shell mode (run 46561648182). Past `keysMs`
 * the rest goes all the same, and what the screen then reaches decides. False where the rest
 * mustn't go: the terminal is gone (`look` gives undefined), or the person's keys are no longer
 * held, which a key written now could land among.
 */
export const tookKeys = async (
  look: () => Promise<string | undefined>,
  holding: () => boolean,
  timing: BoxKeysTiming,
  before: string,
): Promise<boolean> => {
  await sleep(4 * timing.pollMs)
  const until = Date.now() + timing.keysMs
  for (;;) {
    if (!holding()) return false
    // eslint-disable-next-line no-await-in-loop -- The screen is looked at in turn.
    const now = await look()
    if (now === undefined) return false
    if (now !== before || Date.now() >= until) return true
    // eslint-disable-next-line no-await-in-loop -- As above.
    await sleep(timing.pollMs)
  }
}

/**
 * Writes the keys once and gives the screen `reached` holds of on two reads running, within
 * `keysMs`; undefined where it didn't, or the keys couldn't be written. It never presses them
 * again: a harness that changed ends in a refusal, not a run of keys into who knows what. At a
 * `pause` it waits for the box `profile` reads (the screen, without one) to show the keys
 * before it (`tookKeys`).
 */
export const pressKeys = async (
  host: BoxKeysHost,
  timing: BoxKeysTiming,
  keys: string,
  reached: (screen: ScreenText) => boolean,
  profile?: BoxProfile,
): Promise<ScreenText | undefined> => {
  host.admit()
  const look = async () => {
    const screen = await host.screen()
    return screen && keysMark(screen, profile)
  }
  const parts = keys.split(pause)
  let before: string | undefined
  for (const [at, part] of parts.entries()) {
    // eslint-disable-next-line no-await-in-loop -- Each part waits for the one before.
    if (before !== undefined && !(await tookKeys(look, host.holding, timing, before)))
      return undefined
    if (at < parts.length - 1) {
      // eslint-disable-next-line no-await-in-loop -- What the next part's wait compares to.
      before = await look()
      if (before === undefined) return undefined
    }
    if (!host.write(part)) return undefined
  }
  // The last look starts once `keysMs` is up: one begun before a stall (a loaded runner's)
  // reads the screen ahead of what the program drew in it.
  const until = Date.now() + timing.keysMs
  let seen = false
  for (let looked = Date.now(); looked < until && host.holding();) {
    looked = Date.now()
    // eslint-disable-next-line no-await-in-loop -- The screen is looked at in turn.
    await sleep(timing.pollMs)
    // eslint-disable-next-line no-await-in-loop -- As above.
    const after = await host.screen()
    if (!after) return undefined
    const fits = reached(after)
    if (fits && seen) return after
    seen = fits
  }
  return undefined
}

/**
 * The screen with the cursor after what the box holds, seen so; undefined where it can't be.
 * A box that may show only a tail may hold the cursor in a part it scrolled to, whose last row
 * is no end of its text: no key is pressed to get there. On that last row's end the cursor can't
 * be told from one at the text's end.
 */
export const cursorEnded = async (
  host: BoxKeysHost,
  timing: BoxKeysTiming,
  profile: BoxProfile,
  box: InputBox,
  screen: ScreenText,
): Promise<ScreenText | undefined> => {
  if (cursorAtEnd(profile, box, screen)) return screen
  const keys = toEnd(box, screen)
  if (keys === undefined || hidesText(profile, box, screen.rows.length)) return undefined
  return await pressKeys(host, timing, keys, (after) => {
    const read = profile.read(after)
    return read !== undefined && sameText(read.text, box.text)
      ? cursorAtEnd(profile, read, after)
      : false
  })
}

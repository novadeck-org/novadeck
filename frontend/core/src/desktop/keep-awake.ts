// How long the person asked the desktop app to keep the computer awake whatever agents do, from
// the footer's cup: `until` is when it ends, in ms since the epoch, or null for "Until you turn
// it off". `hours` is the length picked, "For 1 hour" or "For 3 hours", which the menu checks;
// `until` alone, as a later menu may set, checks none. No choice at all (null where this is
// kept) holds only while agents work, as the switch always does.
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

/** A hold that keeps the computer from sleeping on its own until it is released. */
export type Hold = { release(): void }

/** The clock and timer the wish's end is kept by, as the globals unless a test gives its own. */
export type Clock = {
  now(): number
  after(ms: number, run: () => void): unknown
  cancel(timer: unknown): void
}

const systemClock: Clock = {
  now: () => Date.now(),
  after: (ms, run) => setTimeout(run, ms),
  cancel: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
}

// The longest a timer waits before the wish's end is checked against the clock again. Timers
// stop while the computer sleeps, and the clock may be set, so a long wait would end late.
const longestWait = 60_000

const noWish: KeepAwakeWish = { on: false, always: false, until: null }

/**
 * Keeps the computer awake as the person wishes (Preferences and the footer's cup, which the
 * page reports): `hold` takes a hold while the wish is on and an agent is at work (which the
 * runner reports), or it holds whatever agents do (`always`) and its `until` hasn't come. The
 * hold is released as soon as neither is so: when the last agent rests, at `until` by the app's
 * own timer, or at `end`. `changed` hears each change of whether a hold is taken. The
 * screen still dims, turns off and locks as it would; only the computer's own sleep waits.
 * The desktop app's main process holds by it, and the preview's stand-in follows the same rule.
 */
export const createKeepAwake = (
  hold: () => Hold,
  { clock = systemClock, changed }: { clock?: Clock; changed?: (holding: boolean) => void } = {},
) => {
  let wished: KeepAwakeWish = noWish
  let working = false
  let held: Hold | undefined
  let timer: unknown
  const settle = (): void => {
    if (timer !== undefined) clock.cancel(timer)
    timer = undefined
    // The time `always` has left; it ends that alone, never what agents at work hold.
    const left = !wished.always || wished.until === null ? Infinity : wished.until - clock.now()
    const should = wished.on && (working || (wished.always && left > 0))
    const was = held !== undefined
    if (should) held ??= hold()
    else {
      held?.release()
      held = undefined
    }
    if (wished.on && left > 0 && left !== Infinity)
      timer = clock.after(Math.min(left, longestWait), settle)
    if (was !== (held !== undefined)) changed?.(held !== undefined)
  }
  return {
    /** What the person wishes, as the page last said. */
    wish(next: KeepAwakeWish): void {
      wished = next
      settle()
    },
    /** Whether an agent is at work, as the runner last said. */
    working(value: boolean): void {
      working = value
      settle()
    },
    /** Whether a hold is taken now. */
    holding: (): boolean => held !== undefined,
    /** Checks the wish's end against the clock again, as the computer wakes from sleep. */
    recheck: settle,
    /** Releases any hold, as the app quits. */
    end(): void {
      wished = noWish
      settle()
    },
  }
}

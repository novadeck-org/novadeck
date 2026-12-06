import { setTimeout as sleep } from "node:timers/promises"

import type { ScreenText } from "@novadeck/emulator/headless"

import { boxRules, enterHold, isEmpty, tailOf, type BoxProfile } from "./box/box.js"
import { changedRows, checkPaste, findLine } from "./box/paste.js"
import { sameText } from "./box/text.js"
import type { InputEntry } from "./queue.js"
import { bracketedPaste, calmMs, freshNonce, gate, type Readiness } from "./typing.js"

/** What the typist needs of one live terminal. */
export type TypingTarget = {
  /** Writes to the terminal; false once it is gone. */
  readonly type: (data: string) => boolean
  /** The screen once it has drawn all pending output; undefined once the terminal is gone. */
  readonly screen: () => Promise<ScreenText | undefined>
  /** When its window was last resized, in epoch milliseconds; 0 before any resize. */
  readonly resizedAt: number
  /** Whether the program typed to holds the foreground; undefined where that can't be told. */
  readonly holdsForeground: () => Promise<boolean | undefined>
}

/** Every duration the typist uses, in milliseconds. */
export type Timing = {
  readonly now: () => number
  /** How often the screen is looked at after the test paste. */
  readonly pollMs: number
  /** How long the test paste may take to show. */
  readonly pasteMs: number
  /**
   * How long the screen is watched before the test paste for rows that change by
   * themselves (a clock, a timer, a subagent's output).
   */
  readonly watchMs: number
  /** How long a row's changes count towards its ticking. */
  readonly tickWindowMs: number
  /** How long a screen must be still before anything is typed. */
  readonly calmMs: number
  /** How much longer than its test paste a delivery holds the person's input. */
  readonly inputCapMs: number
  /** The longest a delivery holds the app's resizes. */
  readonly sizeCapMs: number
}

/** Where the typist tells what it decided, line by line. */
export type Trace = (line: string) => void

/**
 * Where the cursor stood on a screen, and the rows a ruled box would lie between there, found
 * as `ruledBox` finds them but on the screen as it is: a profile that reads another (Antigravity
 * blanks its subagents' panel first) or no ruled box at all (Codex) may differ. Facts, never the
 * screen's text, as a doorbell line holds.
 */
const cursorFact = ({ rows, columns, cursor }: ScreenText): string => {
  const { top, bottom } = boxRules(rows)
  const inside = top >= 0 && bottom - top >= 2 && cursor.row > top && cursor.row < bottom
  return `cursor ${cursor.row},${cursor.column} of ${rows.length}x${columns}, box rules ${top},${bottom}, cursor ${inside ? "inside" : "outside"}`
}

/** How many changed rows a failed paste check names, at most. */
const namedRows = 12

/** Whether a row shows nothing. */
const blank = (row: string | undefined): boolean => (row ?? "").trim() === ""

/**
 * What changed on the screen as a paste's check read it, for the trace of one that failed: the
 * rows that changed, each as it appeared, went or changed, and the rows the line took. Facts
 * alone, never the rows' text, which may hold a message's.
 */
export const changeFacts = (
  before: readonly string[],
  after: readonly string[],
  line: string,
): string => {
  const rows = changedRows(before, after)
  const named = rows
    .slice(0, namedRows)
    .map((at) => `${at} ${blank(before[at]) ? "appeared" : blank(after[at]) ? "went" : "changed"}`)
  const more = rows.length > namedRows ? `, ${rows.length - namedRows} more` : ""
  const found = findLine(after, line)
  const at = found.map(({ first, last }) => `${first}-${last}`).join(" and ") || "none"
  return `rows changed ${named.join(", ") || "none"}${more} of ${after.length} (was ${before.length}); line at ${at}`
}

/**
 * How long the test paste may take to show by default on `platform`, in milliseconds. A loaded
 * Windows runner stalls the runner for a second at a time (probed on CI), so the screen is
 * looked at less often than the test paste's check needs: more time there.
 */
export const pasteMsOn = (platform: NodeJS.Platform): number =>
  platform === "win32" ? 4_000 : 1_500

/**
 * How much longer than its test paste a delivery holds the person's input, in milliseconds: a
 * safety cap, with room for the last looks and the Enter.
 */
export const inputCapMs = 1_500

/**
 * The longest a delivery holds the app's resizes by default, in milliseconds: the caller's
 * backstop for a hold it never settles, which a caller that waits longer than this for the
 * program to confirm the line sets beyond its wait (`Timing.sizeCapMs`).
 */
export const sizeCapMs = 8_000

/** A look at the screen, with how long it has been still. */
export type Look = {
  readonly screen: ScreenText
  /** When the screen was read. */
  readonly at: number
  /** How long the screen has been still, a resize counting as a change, in milliseconds. */
  readonly calmFor: number
  /** When that calm began. */
  readonly calmSince: number
  /** Whether it has lasted the calm period. */
  readonly calm: boolean
}

/** Why a delivery that was begun did not end with its Enter pressed. */
export type DeliveryFailure =
  /** The input box showed text, or something else in its place, as the delivery began. */
  | "no-input-box"
  /** The terminal went. */
  | "gone"
  /** The line did not show alone in the box, twice running, in time. */
  | "not-landed"
  /** The line landed, but the hold lapsed, the delivery was superseded or the write failed. */
  | "not-pressed"

/** Enter was pressed; `settle` lets the app's resizes go, when the caller is done waiting. */
export type Entered = {
  readonly entered: true
  readonly nonce: string
  readonly settle: () => void
}

/** The delivery began and failed. */
export type DeliveryFailed = {
  readonly entered: false
  readonly started: true
  readonly nonce: string
  readonly reason: DeliveryFailure
  /** Whether the failure counts: not when nothing was pasted. */
  readonly counted: boolean
}

/** Nothing was begun, and nothing typed: the screen is not calm after all, a resize came, or `start` said no. */
export type NotBegun = {
  readonly entered: false
  readonly started: false
  readonly reason: "restless" | "resized" | "declined"
}

export type Delivered = Entered | DeliveryFailed | NotBegun

export type Typist = {
  /**
   * Reads the screen, observes its rows and measures the calm; undefined once the terminal is
   * gone.
   */
  readonly look: () => Promise<Look | undefined>
  /**
   * The gate on a look: bracketed paste, foreground, input box, and the caller's `veto`, which
   * says true when typing must not go on.
   */
  readonly ready: (look: Look, veto?: () => boolean) => Promise<Readiness>
  /**
   * Pastes the line `line(nonce)` as a test, in the entry's turn, with the person's input held
   * until its Enter, and presses Enter only once the line shows alone, twice running, and while the
   * hold is still in force and `still(nonce)`. `start` is asked just before the hold, with the
   * nonce: false ends it untried. `vanish`, asked after the screen was watched, says whether a
   * block of text may vanish as the line lands. A hold is settled on failure, and on a throw
   * (the screen's), which passes on.
   */
  readonly deliver: (
    entry: InputEntry,
    line: (nonce: string) => string,
    options: {
      readonly vanish?: () => boolean
      /** When the calm that led here began: a resize after it puts the delivery off. */
      readonly calmSince: number
      readonly start: (nonce: string) => boolean
      readonly still: (nonce: string) => boolean
    },
  ) => Promise<Delivered>
  /** Enter alone, for a line left by a failed delivery, while the hold is in force and `still`. */
  readonly submit: (
    entry: InputEntry,
    nonce: string,
    still: (nonce: string) => boolean,
  ) => Promise<Entered | DeliveryFailed>
  /** Drops what it saw of the terminal, which is gone. */
  readonly forget: () => void
}

/** Types into `target`: the mechanics of ringing an idle program, without any of when to. */
export const createTypist = (
  target: TypingTarget,
  options: {
    /**
     * How the program draws its input box, asked at each look: it may change over the
     * terminal's life. Without the option the gate can't tell whether the box shows; a getter
     * that answers undefined (no program's box to read) says it does not.
     */
    readonly profile?: () => BoxProfile | undefined
    /**
     * Whether the program's input box is looked at before and as a delivery begins (default
     * true); false only for a stand-in TUI that draws none.
     */
    readonly boxCheck?: boolean
    readonly timing?: Partial<Timing>
    readonly trace?: Trace
  },
): Typist => {
  const timing: Timing = {
    now: Date.now,
    pollMs: 50,
    pasteMs: pasteMsOn(process.platform),
    watchMs: 1_100,
    tickWindowMs: 10_000,
    calmMs,
    inputCapMs,
    sizeCapMs,
    ...options.timing,
  }
  const { now, pollMs, pasteMs, watchMs, tickWindowMs } = timing
  const boxCheck = options.boxCheck ?? true
  const trace = options.trace ?? (() => {})
  /** Whether the box shows, empty and taking a prompt, as the profile reads it; undefined without the option. */
  const check = (screen: ScreenText): boolean | undefined => {
    if (!options.profile) return undefined
    const profile = options.profile()
    const box = profile?.read(screen)
    return (
      box !== undefined &&
      box.mode === "prompt" &&
      isEmpty(box) &&
      profile?.overlay(screen) === false
    )
  }

  /** What shows of the line, where the box is too short for all of it (`tailOf`). */
  const tail = (screen: ScreenText, text: string): string | undefined => {
    const profile = options.profile?.()
    const box = profile?.read(screen)
    return profile && box ? tailOf(profile, box, screen.rows.length, text) : undefined
  }

  /**
   * Whether the box holds the line and nothing else, taking a prompt, with no view over it, as
   * the profile reads it: the paste's check finds the line once on the screen, which a key of the
   * person's that the program echoed only as the line landed shares a row with. A box too short
   * for the line shows its end, and started empty, so that is the line. True where the box isn't
   * looked at (no profile option, or `boxCheck` off).
   */
  /**
   * Whether a paste that the program collapses to a placeholder (`BoxProfile.collapses`) landed:
   * an empty box before, nothing but the placeholder after, in its prompt mode with no view over
   * it. The line is not on the screen then, only what stands for it.
   */
  const placeheld = (before: ScreenText, after: ScreenText, text: string): boolean => {
    const profile = options.profile?.()
    if (!profile || !boxCheck || profile.collapses?.(text) !== true) return false
    const was = profile.read(before)
    const read = profile.read(after)
    return (
      was !== undefined &&
      was.mode === "prompt" &&
      isEmpty(was) &&
      read !== undefined &&
      read.mode === "prompt" &&
      profile.collapsed(read) &&
      !profile.overlay(after)
    )
  }

  const alone = (screen: ScreenText, text: string): boolean => {
    if (!options.profile || !boxCheck) return true
    const profile = options.profile()
    const box = profile?.read(screen)
    return (
      box !== undefined &&
      box.mode === "prompt" &&
      (sameText(box.text, text) || tail(screen, text) !== undefined) &&
      profile?.overlay(screen) === false
    )
  }

  /** The rows as the calm and the paste's check read them (`BoxProfile.still`). */
  const stillRows = (rows: readonly string[]): readonly string[] =>
    options.profile?.()?.still?.(rows) ?? rows

  /** The rows of the screen as last seen, and when each row changed, lately. */
  let seen: { rows: readonly string[]; changes: Map<number, number[]> } | undefined
  /** The screen's text as last seen, and since when it has read so. */
  let calm: { text: string; since: number } | undefined

  /** Notes which rows of the screen changed since it was last seen. */
  const observe = (rows: readonly string[], at: number): void => {
    const changes = seen?.changes ?? new Map<number, number[]>()
    if (seen)
      for (const row of changedRows(seen.rows, rows))
        changes.set(row, [...(changes.get(row) ?? []), at])
    seen = { rows, changes }
  }

  /** The rows that changed at least twice lately, with nothing of ours to cause it: ticking. */
  const ticking = (at: number): ReadonlySet<number> => {
    const rows = new Set<number>()
    const changes = seen?.changes
    if (!changes) return rows
    for (const [row, times] of changes) {
      const lately = times.filter((time) => at - time <= tickWindowMs)
      if (lately.length === 0) changes.delete(row)
      else changes.set(row, lately)
      if (lately.length >= 2) rows.add(row)
    }
    return rows
  }

  /**
   * Watches the screen for `watchMs` and returns the rows that tick by themselves;
   * undefined when some other row changed meanwhile, or the terminal is gone.
   */
  const watch = async (): Promise<ReadonlySet<number> | undefined> => {
    const began = now()
    const until = began + watchMs
    while (now() < until) {
      // eslint-disable-next-line no-await-in-loop -- The screen is looked at in turn.
      await sleep(Math.min(pollMs, Math.max(until - now(), 1)))
      // eslint-disable-next-line no-await-in-loop -- As above.
      const screen = await target.screen()
      if (!screen) return undefined
      observe(screen.rows, now())
    }
    const rows = ticking(now())
    const changes = seen?.changes ?? new Map<number, number[]>()
    for (const [row, times] of changes)
      if (!rows.has(row) && times.some((time) => time >= began)) return undefined
    return rows
  }

  const look = async (): Promise<Look | undefined> => {
    const screen = await target.screen()
    if (!screen) return undefined
    const at = now()
    observe(screen.rows, at)
    const text = stillRows(screen.rows).join("\n")
    const calmSince = calm?.text === text ? calm.since : at
    calm = { text, since: calmSince }
    // A resize ends the calm too: the TUI may not have redrawn for it yet.
    const calmFor = at - Math.max(calmSince, target.resizedAt)
    return { screen, at, calmFor, calmSince: at - calmFor, calm: calmFor >= timing.calmMs }
  }

  const ready = async (looked: Look, veto?: () => boolean): Promise<Readiness> => {
    const { screen } = looked
    const foreground = await target.holdsForeground()
    const inputBox = boxCheck ? check(screen) : undefined
    const verdict = gate(
      {
        vetoed: veto?.() ?? false,
        calmMs: looked.calmFor,
        bracketedPaste: screen.bracketedPaste,
        foreground,
        ...(inputBox !== undefined && { inputBox }),
      },
      timing.calmMs,
    )
    // Facts alone, as the doorbell's line holds, never what the screen shows: where the cursor
    // stood against the screen's size and whether it lay inside the rules a ruled box would lie
    // between on the screen as it is, as a box the cursor isn't in reads as none.
    const shown = inputBox === false ? `, ${cursorFact(screen)}` : ""
    trace(
      `gate ${verdict} (foreground ${String(foreground)}, input box ${String(inputBox)}, bracketed paste ${screen.bracketedPaste}${shown})`,
    )
    return verdict
  }

  const deliver: Typist["deliver"] = async (entry, line, delivery) => {
    // Watch the screen for rows that change by themselves, which the paste's check then
    // lets be. A change in any other row means the screen is not calm after all.
    const rows = await watch()
    if (rows === undefined) return { entered: false, started: false, reason: "restless" }
    const nonce = freshNonce()
    const text = line(nonce)
    trace(`ring ${nonce} begins (ticking rows ${[...rows].join(",") || "none"})`)
    // Whether a block of text may vanish as the line lands, as a program's first screen may
    // clear its banner: the caller says when.
    const vanish = delivery.vanish?.() ?? false
    if (target.resizedAt > delivery.calmSince)
      return { entered: false, started: false, reason: "resized" }
    if (!delivery.start(nonce)) return { entered: false, started: false, reason: "declined" }
    const hold = entry.hold({ inputMs: pasteMs + timing.inputCapMs, sizeMs: timing.sizeCapMs })
    let pressed = false
    let reason: DeliveryFailure = "gone"
    try {
      const before = await target.screen()
      // The box is looked at again now, on every platform: a key of the person's or a view
      // since the calm may have left text in it or something else in its place.
      if (before && boxCheck && check(before) === false) {
        hold.settle()
        return {
          entered: false,
          started: true,
          nonce,
          reason: "no-input-box",
          counted: false,
        }
      }
      if (before && target.type(bracketedPaste(text))) {
        reason = "not-landed"
        const until = now() + pasteMs
        // Where the program may take an Enter soon after a paste of keys as a line break in it.
        const pasteWindow = enterHold(options.profile?.())
        let landed: string | undefined
        let landedAt = 0
        while (delivery.still(nonce)) {
          // eslint-disable-next-line no-await-in-loop -- The screen is looked at in turn.
          await sleep(pollMs)
          // eslint-disable-next-line no-await-in-loop -- As above.
          const after = await target.screen()
          if (!after) {
            reason = "gone"
            break
          }
          // What the program counts up by itself, redrawn as the paste lands, is no change.
          const settled = stillRows(after.rows)
          const shown = settled.join("\n")
          const end = boxCheck ? tail(after, text) : undefined
          // What the box's text is read from: Codex draws a dim arrow into its first row. On so
          // short a screen a program redraws what's above the box as it grows (Claude Code's
          // history, at 14 rows), and the box is what says where the line went.
          const checked = end
            ? checkPaste(before.bright, after.bright, end, { ticking: rows, still: stillRows })
            : checkPaste(before.rows, after.rows, text, { vanish, ticking: rows, still: stillRows })
          const arrived = checked.accepted || (end !== undefined && checked.reason === "elsewhere")
          const accepted = placeheld(before, after, text) || (arrived && alone(after, text))
          if (!accepted && now() >= until) {
            // The rows as the check read them, so a row it lets be names no change.
            const facts = end
              ? changeFacts(stillRows(before.bright), stillRows(after.bright), end)
              : changeFacts(stillRows(before.rows), settled, text)
            trace(
              `ring ${nonce}: paste not accepted: ${arrived ? "not alone in the box" : checked.reason}; ${facts}`,
            )
          }
          // Accepted twice running on the same screen, so it isn't caught mid-draw, and for
          // the program's `enterHold`.
          if (accepted && landed === shown && now() - landedAt >= pasteWindow) {
            trace(`ring ${nonce}: paste accepted, Enter`)
            pressed = hold.holding() && delivery.still(nonce) && target.type("\r")
            reason = "not-pressed"
            break
          }
          const next = accepted ? shown : undefined
          if (next !== landed) landedAt = now()
          landed = next
          if (now() >= until) break
        }
      }
    } catch (error) {
      // A throw (the screen's) ends the delivery as any other end does: the resizes go on.
      hold.settle()
      throw error
    } finally {
      hold.release()
    }
    if (!pressed) {
      hold.settle()
      return {
        entered: false,
        started: true,
        nonce,
        reason,
        counted: true,
      }
    }
    return { entered: true, nonce, settle: hold.settle }
  }

  const submit: Typist["submit"] = async (entry, nonce, still) => {
    const hold = entry.hold({ inputMs: pasteMs + timing.inputCapMs, sizeMs: timing.sizeCapMs })
    let pressed = false
    try {
      pressed = hold.holding() && still(nonce) && target.type("\r")
    } finally {
      hold.release()
    }
    if (!pressed) {
      hold.settle()
      return {
        entered: false,
        started: true,
        nonce,
        reason: "not-pressed",
        counted: true,
      }
    }
    return { entered: true, nonce, settle: hold.settle }
  }

  return {
    look,
    ready,
    deliver,
    submit,
    forget: () => {
      seen = undefined
      calm = undefined
    },
  }
}

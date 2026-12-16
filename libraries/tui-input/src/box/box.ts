import type { ScreenText } from "@novadeck/emulator/headless"

import { compact, endsText, imageCount } from "./text.js"

/**
 * What a program's input box holds, as a profile reads it off the screen. Only a profile
 * knows how its program draws the box; callers only ask what it holds.
 */
export type InputBox = {
  /**
   * What the box holds, one line per row, with its prompt marker and indent taken off;
   * empty for an empty box, whatever faint suggestion it shows.
   */
  readonly text: string
  /**
   * Whether the box is in its shell mode (`!`), where Enter runs what it holds as a
   * command, or takes a prompt: told by the marker leading its first row, and checked
   * against the program's footer, so a footer in shell mode over a prompt's marker reads
   * as no box at all.
   */
  readonly mode: "prompt" | "shell"
  /** The rows of the screen it spans, first to last. */
  readonly first: number
  readonly last: number
  /** Whether it draws, apart from the text, that it shows only part of what it holds. */
  readonly scrolled?: true
  /**
   * Whether it runs to the screen's last row, its closing frame below the screen: what stands
   * over it took the rows it would have grown into. It may hold more than it shows.
   */
  readonly clipped?: true
  /**
   * Whether it shows nothing but holds more than an empty box does: rows of blank lines typed,
   * maybe under words scrolled out of sight. A blank box is one row tall.
   */
  readonly blanks?: true
}

/**
 * The row a program shows while a turn runs, as a profile reads it: its words, and whether they
 * say the turn is ending, as a hook run at its end. Programs pick new words for each turn.
 */
export type TurnStatus = {
  readonly words: string
  readonly ending: boolean
  /** How long the turn has run, in seconds, where the row shows it. */
  readonly seconds?: number
}

/**
 * Whether `now` shows a turn other than the one `before` showed: a status row that isn't an
 * ending one, after none, after an ending one, or with its clock gone back, or, with no clock,
 * other words. A turn a program starts by itself, from its queue, fires no hook: this is how
 * its screen tells of it.
 */
export const newTurn = (before: TurnStatus | undefined, now: TurnStatus | undefined): boolean => {
  if (now === undefined || now.ending) return false
  if (before?.ending) return true
  // With no row before it, one is new only as it starts: not a turn's own row seen late.
  if (before === undefined) return now.seconds === undefined || now.seconds <= 1
  // A turn's clock only goes on, and a new one's starts again; its words may change within a
  // turn, so they tell only where no clock shows.
  if (now.seconds !== undefined && before.seconds !== undefined) return now.seconds < before.seconds
  return now.words !== before.words
}

/** The markers leading a box's first row: in its prompt mode, and in its shell mode. */
export type Markers = { readonly prompt: string; readonly shell: string }

/** How a program draws its input box, as its profile knows it. */
export type BoxProfile = {
  /** How its input box reads off a screen; undefined where the screen shows none. */
  readonly read: (screen: ScreenText) => InputBox | undefined
  /**
   * Whether the box holds nothing but the placeholder the program shows for a long paste
   * (`[Pasted text #1 +39 lines]`), which stands for the pasted text.
   */
  readonly collapsed: (box: InputBox) => boolean
  /**
   * Whether the box says it shows only part of its text, where it has words for that, as
   * Antigravity's `↑ 10 more lines`. Omitted where it doesn't.
   */
  readonly cut?: (box: InputBox) => boolean
  /** What such a box shows of its text, without the rows that say it is cut. */
  readonly uncut?: (text: string) => string
  /**
   * Whether a box's text holds, anywhere in it, what stands for more than it shows: a paste's
   * placeholder or an attached image. Words read off the box then aren't all it holds, and
   * erasing it loses the rest.
   */
  readonly stands: (text: string) => boolean
  /**
   * The keys that clear the text a box holds, for a program that puts text back in its box
   * (an interrupted prompt, messages queued behind a turn): written only over text seen
   * there, as a program's Escape twice may open a picker over an empty box. Omitted where
   * nothing comes back, and nothing is pressed. The screen it was read from comes too,
   * where the keys depend on what the program has taken of an earlier try: a first Escape
   * that says "Esc again to clear", and a pair of them written over that clears the box and
   * then opens a picker.
   */
  readonly clear?: (box: InputBox, screen?: ScreenText) => string
  /**
   * The keys that empty the box whether or not a turn runs, for text Novadeck left there:
   * `clear` may be Escape, which stops a running turn. Written once, with the cursor on the
   * box's last row, and read back: a program that took them otherwise shows it. Omitted where
   * no such keys are known: its box is never emptied so.
   */
  readonly erase?: (box: InputBox) => string
  /**
   * Whether the program takes a bracketed paste as keys, on `platform` (this one where left
   * out), so that a line break in a paste is an Enter unless it comes in what the program takes
   * for a burst of typing: it submits what the box holds, with nothing of the paste. Omitted
   * where a paste is always text.
   */
  readonly pastesAsKeys?: (platform?: NodeJS.Platform) => boolean
  /**
   * Where the program reads a paste as keys (`pastesAsKeys`), how long after them it may still
   * take an Enter as a line break in the paste, which then stays in its box unsent: an Enter
   * waits until the paste has shown this long (see `enterHold`). None where omitted.
   */
  readonly pasteWindowMs?: number
  /**
   * Whether the screen shows a prompt just sent as taken: its first line echoed in the history,
   * and what the program draws once it has (opencode's assistant row, or its queued badge). A
   * program that drops what is typed for a moment after its Enter, while it takes the prompt, is
   * given none before this says so; the wait is bounded. `before` is the screen the paste started\n   * from, so an earlier prompt with the same words is not taken for this one. Omitted where keys are never lost so.
   */
  readonly echoed?: (screen: ScreenText, text: string, before?: ScreenText) => boolean
  /**
   * Whether a text pasted after a draft is preceded by its blank line as a paste of its own: a
   * program that drops the line breaks leading a paste it collapses to a placeholder
   * (opencode's `[Pasted ~4 lines]`) would otherwise join the two. Omitted where the break goes
   * in the paste itself.
   */
  readonly breakApart?: boolean
  /**
   * How many columns before the end of the text a program draws its cursor there; none where
   * omitted.
   */
  readonly caret?: number
  /** How far a word may reach on a row of the box's text, on a screen `columns` wide. */
  readonly textWidth: (columns: number) => number
  /**
   * How many columns the box's rows have on `screen`: fewer than the screen's where the program
   * draws a pane beside the one holding its box, and the screen's where omitted.
   */
  readonly columns?: (screen: ScreenText) => number
  /**
   * How the box takes a shell command (`!` typed in an empty box, then the command pasted):
   * `expands` where Enter runs a command it shows as a placeholder as the text the
   * placeholder stands for, false where it would run the placeholder's own text.
   */
  readonly shell: {
    readonly expands: boolean
    /**
     * Whether a command given to a program with no conversation yet starts one, as some
     * do; false where it runs without one, or the conversation exists before any command.
     */
    readonly starts: boolean
    /**
     * Whether the program's footer rows say the box is in its shell mode: the cross-check
     * of the marker, for the box reader and for tests that only have a screen's text.
     */
    readonly footer: (rows: readonly string[]) => boolean
    /**
     * The command to give the shell mode for `command` as written, where its shell runs
     * one otherwise than sh (cmd on Windows); as written where omitted, and
     * undefined for one that can't run there as written means. `env` is the environment the
     * agent's shells start from, whose PATH may pick the shell (the runner's own where omitted).
     */
    readonly command?: (
      command: string,
      platform?: NodeJS.Platform,
      env?: NodeJS.ProcessEnv,
    ) => string | undefined
    /**
     * The keys that leave its shell mode, emptying the box, whether or not a turn runs, with
     * the cursor on the box's last row. Omitted where no such keys are known.
     */
    readonly leave?: (box: InputBox) => string
    /**
     * What a shell command does when Enter comes while a turn works: `queues` it until the
     * turn ends, `runs` it at once, or `drops` it, the box emptied and the command never run.
     * Queued where omitted. A command Novadeck sends is not sent mid-turn to a program that drops it.
     */
    readonly midTurn?: "queues" | "runs" | "drops"
  }
  /**
   * Whether the screen shows, just above the box, the program's word that whoever types
   * pressed Escape to stop the turn, where it may say so of a turn whose reply it kept;
   * omitted where something other than the screen tells.
   */
  readonly interrupted?: (screen: ScreenText) => boolean | undefined
  /**
   * Whether the screen shows a view, panel or search of the program beside or over its
   * conversation whose field or footer looks like its input box, so an empty box read off
   * it is not the program's own prompt: a line pasted there would go to the view, and its
   * Enter act in it.
   */
  readonly overlay: (screen: ScreenText) => boolean
  /**
   * Whether the screen shows the interrupt armed: for a program whose first Escape only arms
   * it, saying so ("esc again to interrupt"), and whose second, while that shows, stops the
   * turn. The first Escape is written alone, counting no stop; the second goes once this says so, and
   * none where it never does (the turn ended, or the Escape closed a menu). Omitted where one Escape stops a turn.
   */
  readonly armed?: (screen: ScreenText) => boolean
  /**
   * The key that stops a running turn, Escape where omitted. Grok Build stops on Ctrl+C;
   * Escape only names that key on screen.
   */
  readonly stop?: string
  /**
   * How long an empty box must stay empty, in milliseconds, before an interrupt decides the
   * program put nothing back. The shared wait where omitted. A program that puts the stopped
   * turn's prompt back slowly needs longer than that wait.
   */
  readonly restoreCalmMs?: number
  /**
   * Whether the screen shows a turn running that Escape would stop, as the program's own status
   * row says: where `armed` is set, an interrupt whose first Escape arms nothing (the turn's row
   * is gone) stops waiting for it at once. Omitted where `armed` is.
   */
  readonly working?: (screen: ScreenText) => boolean
  /**
   * Whether the screen shows messages queued behind the running turn, which the program
   * holds until the turn ends (or steers the turn with).
   */
  readonly queued: (screen: ScreenText) => boolean
  /**
   * The status row of the turn the screen shows running; undefined where none shows. Omitted
   * where the program's queue fires a hook as its turn starts, so nothing needs the screen.
   */
  readonly status?: (screen: ScreenText) => TurnStatus | undefined
  /**
   * How an interrupt takes what is queued into the empty box, before its first Escape, where
   * the program drains its queue as its turn ends, faster than any Escape: `keys` move it,
   * and where nothing was queued by then they recall an earlier prompt instead, which
   * `recalled` reads off the screen and `leave` undoes. They don't go where `blocked` says, a
   * panel of the program's being up. Omitted where Escape does it.
   */
  readonly takeQueued?: {
    readonly keys: string
    readonly recalled: (screen: ScreenText) => boolean
    readonly leave: string
    readonly blocked: (screen: ScreenText) => boolean
    /**
     * For a program whose keys bring a queued message back as a placeholder, not its text: the
     * lines of the one message the screen shows queued, in full, as they stand there (the screen
     * before the keys). The first screen with the text back in the box can confirm which rows
     * went into it. Undefined where there is not exactly one message or its lines are unclear.
     */
    readonly shown?: (before: ScreenText, taken: ScreenText) => readonly string[] | undefined
    /** Whether the screen still shows a message queued: after the keys, the queue didn't come whole into the box. */
    readonly waiting?: (screen: ScreenText) => boolean
    /** How many lines a placeholder in the box stands for, as it says; undefined where it names no count. */
    readonly stands?: (text: string) => number | undefined
  }
  /**
   * Whether prompts queued behind a turn may not show on its screen: pi shows one only once a
   * person's extensions are through with it, which may take a while, and its record tells of none
   * before it runs. An interrupt then counts the host's account of prompts it gave and the record
   * hasn't told of as a queue (`InterruptHost.queuedUnseen`), and waits, the person's keys held,
   * for what the program puts back. Omitted where its screen shows every prompt queued.
   */
  readonly unseenQueue?: true
  /**
   * When the screen says an interrupt's first Escape would go wrong yet, and how long, in
   * milliseconds, that Escape waits for it to say otherwise, then goes all the same. A turn
   * that ends during the wait takes the Escape with it, unless messages were queued behind
   * that turn. `holds` is given the prompt of a person's turn (`InterruptHost.prompt`), and
   * may be asked of any screen. Omitted where it can go at once.
   */
  readonly escapeHold?: {
    readonly holds: (screen: ScreenText, prompt?: string) => boolean
    readonly ms: number
  }
  /**
   * Whether a paste of the text certainly shows as a placeholder, however small the
   * screen; false where it may show whole.
   */
  readonly collapses: (text: string) => boolean
  /**
   * How many rows the box may take on a screen of `rows` rows, with what the program
   * draws around it kept: a paste that shows whole and needs more has no first row to read.
   */
  readonly room: (rows: number) => number
  /**
   * How many rows the box shows of a text taller than that on a screen of `rows` rows: it
   * shows the text's tail, so a box that tall may hold only the end of what was put in it.
   * Omitted where the program's box shows all (or grows to `room`).
   */
  readonly viewport?: (rows: number) => number
  /**
   * How the program takes an image file's path pasted alone, as an image in its prompt;
   * omitted where it takes none (a prompt with images is refused).
   */
  readonly images?: ProfileImages
  /**
   * The rows as the screen's calm reads them, without what the program redraws by itself
   * while idle at its prompt, as an elapsed time it counts up each second; omitted where it
   * redraws nothing so. Only what ticks while no turn runs: a running turn's spinner still
   * says the screen isn't calm.
   */
  readonly still?: (rows: readonly string[]) => readonly string[]
}

/** How a program shows and takes back the images pasted into its prompt (see `BoxProfile.images`). */
export type ProfileImages = {
  /** How many images the screen shows in the prompt about to be sent. */
  readonly attached: (screen: ScreenText) => number
  /** Whether Enter sends a prompt of images with no words; false where it does nothing. */
  readonly alone: boolean
  /**
   * The keys that take every image back out of the prompt on `screen`, as a person would;
   * undefined where none are safe on it (a key that would stop a turn that runs).
   */
  readonly discard: (screen: ScreenText) => string | undefined
  /**
   * The words to type where the image's `ordinal`th (from 1) stands among a prompt's words,
   * for a program that shows no placeholder of its own there: the model reads the image's
   * place from them. Omitted where the program shows a placeholder at the image's place.
   */
  readonly typed?: (ordinal: number) => string
  /**
   * What to paste between two images with no words between them, for a program whose image is
   * the path itself (pi shows the path as text, and two would run together as one word);
   * nothing where omitted.
   */
  readonly after?: string
}

/**
 * The images of a program that shows each in its box as a placeholder (`[Image #1]`), after the
 * words and taking up the box's rows: a Ctrl-U per row empties it, placeholders and all.
 */
export const placeholderImages = (
  read: (screen: ScreenText) => InputBox | undefined,
): ProfileImages => ({
  attached: (screen) => imageCount(read(screen)?.text ?? ""),
  alone: true,
  discard: (screen) => {
    const box = read(screen)
    return box && eraseRows(box)
  },
})

/** The fewest rows a profile's viewport can be and say a box is full by its height. */
const minViewport = 2

/**
 * Whether the box is as tall as the viewport lets it be on a screen of `rows` rows, so it may
 * show only the tail of what it holds. A text exactly that tall shows whole, which can't be
 * told from one taller. A viewport of one row is every box's: on a screen too small to know
 * it, none is.
 */
export const fillsViewport = (profile: BoxProfile, box: InputBox, rows: number): boolean => {
  const viewport = profile.viewport?.(rows) ?? Infinity
  return viewport >= minViewport && box.last - box.first + 1 >= viewport
}

/**
 * Whether the box may hold more than it shows: as tall as its viewport, or saying so itself.
 * What it shows then isn't all that keys would act on, so nothing may go by those words alone.
 */
export const hidesText = (profile: BoxProfile, box: InputBox, rows: number): boolean =>
  box.clipped === true || fillsViewport(profile, box, rows) || profile.cut?.(box) === true

/**
 * What shows of `text` in a box that hides the rest of it, without the rows that say so; undefined
 * unless the box hides text and what it shows is the end of `text`. A line that ends in its
 * nonce can be told by that end. A clipped box shows its start, never only an end: what it
 * hides is under the screen, so only the whole of `text` there is `text`, and that is no tail.
 */
export const tailOf = (
  profile: BoxProfile,
  box: InputBox,
  rows: number,
  text: string,
): string | undefined => {
  if (box.clipped || !hidesText(profile, box, rows)) return undefined
  const shown = profile.uncut?.(box.text) ?? box.text
  return endsText(shown, text) ? shown : undefined
}

/** Whether the box shows the tail of `text`, as a box shows a text taller than its viewport. */
export const showsTail = (
  profile: BoxProfile,
  box: InputBox,
  rows: number,
  text: string,
): boolean => fillsViewport(profile, box, rows) && endsText(box.text, text)

/**
 * Ctrl-U from the box's last row up, Backspace joining each row to the one above: Ctrl-U kills
 * no more than the row the cursor is on. It stops no turn, as Escape or Ctrl-C would (probed
 * 2026-11-06 on all three harnesses, idle and mid-turn, on one line, several, a wrapped line and
 * a placeholder, fixtures/leftover.probe.json).
 */
export const eraseRows = ({ first, last }: InputBox): string =>
  `${"\x15\x7f".repeat(last - first)}\x15`

/**
 * Leaves a box's shell mode: a Backspace in the empty box, as it leaves the mode where a
 * command typed the `!` back out; a command is erased first (same probe). Escape would stop a
 * running turn, and leaves the mode in only one harness then.
 */
export const leaveShell = (box: InputBox): string =>
  isEmpty(box) ? "\x7f" : `${eraseRows(box)}\x7f`

/**
 * How long a first line must be for a program that takes a paste as keys to have taken it for a
 * paste by the first line break, which is an Enter otherwise. Long lines always were on Codex
 * on Windows in CI, and no shorter one is known to be, so what is shorter goes no further.
 */
const pasteFirstLine = 16

/**
 * Whether `text` can go in a paste to this program with no line break in it becoming an Enter:
 * always where a paste is text, and where it's keys, with one line, or a long first one.
 */
export const pastesWhole = (profile: BoxProfile, text: string): boolean => {
  if (!profile.pastesAsKeys?.()) return true
  const lines = text.split(/\r\n?|\n/)
  return lines.length === 1 || (lines[0]?.length ?? 0) >= pasteFirstLine
}

/**
 * How long a paste must have shown in the box before the Enter that sends it, on `platform`
 * (this one where left out): the program's `pasteWindowMs` where it reads a paste as keys, else
 * none. The window runs from the paste's last key, which came before the paste showed, so an
 * Enter this long after the first sight of it comes past the window.
 */
export const enterHold = (
  profile: BoxProfile | undefined,
  platform: NodeJS.Platform = process.platform,
): number => (profile?.pastesAsKeys?.(platform) === true ? (profile.pasteWindowMs ?? 0) : 0)

/** Whether the box holds nothing. */
export const isEmpty = (box: InputBox): boolean =>
  compact(box.text) === "" && !box.blanks && !box.scrolled && !box.clipped

/**
 * Whether the keys that take what is queued may go on `screen`: only where it shows a queue,
 * in a box that reads empty in its prompt mode with no view over it. Over a draft they would
 * merge it with what they bring, and a queued row alone doesn't rule that out everywhere:
 * Claude Code draws it in its shell mode's box and under its shortcuts panel too (`blocked`).
 */
export const takesQueue = (profile: BoxProfile, screen: ScreenText): boolean => {
  const box = profile.read(screen)
  return (
    box !== undefined &&
    box.mode === "prompt" &&
    isEmpty(box) &&
    profile.queued(screen) &&
    !profile.overlay(screen) &&
    profile.takeQueued?.blocked(screen) !== true
  )
}

/**
 * The text of the rows `first` to `last`, whose first row starts with one of `markers`: the rows
 * as drawn undimmed, as a faint placeholder suggestion is not what was typed. Faint text is
 * still taken for content where the cursor is not right behind the marker, as a box with
 * text in it has it elsewhere. Undefined where the first row starts with neither marker.
 */
const read = (
  screen: ScreenText,
  first: number,
  last: number,
  markers: Markers,
): InputBox | undefined => {
  const rows = screen.rows.slice(first, last + 1)
  const mode = rows[0]?.startsWith(markers.prompt)
    ? "prompt"
    : rows[0]?.startsWith(markers.shell)
      ? "shell"
      : undefined
  if (mode === undefined) return undefined
  const marker = markers[mode]
  const lit = screen.bright.slice(first, last + 1)
  const lines = (shown: readonly string[]): string =>
    shown
      .map((row, index) =>
        (index === 0 ? row.slice(marker.length) : row).replace(/^[ \u00a0]{1,2}/, ""),
      )
      .join("\n")
      .trimEnd()
  const text = lines(lit)
  const faint = lines(rows)
  const home = screen.cursor.row === first && screen.cursor.column <= marker.length + 1
  // The cursor's cell over a placeholder's first letter is drawn undimmed (a hint such as
  // "Press up to edit queued messages" read as "P"): with the cursor at home and the rest
  // of the text faint, it is the placeholder, not a draft of one letter.
  const letter = compact(text).length === 1 && compact(faint).length > 1 && home
  if (compact(text) !== "" && !letter) return { text, mode, first, last }
  const blanks = compact(faint) === "" && last > first
  return {
    text: compact(faint) === "" || home ? "" : faint,
    mode,
    first,
    last,
    ...(blanks && { blanks }),
  }
}

/** Whether a row starts with a box's marker, in either mode. */
const leads = (row: string | undefined, markers: Markers): boolean =>
  row !== undefined && (row.startsWith(markers.prompt) || row.startsWith(markers.shell))

/**
 * The box, unless the program's footer says its shell mode (`shell`) over a box whose
 * marker says it takes a prompt: a screen half drawn, or one not known, reads as no box.
 * The other way round is no contradiction: the footer gives way to other hints (a
 * "paste again to expand" under a pasted command), while a marker of `!` is only
 * ever the shell mode's.
 */
export const agreeing = (box: InputBox | undefined, shell: boolean): InputBox | undefined =>
  box && !(shell && box.mode === "prompt") ? box : undefined

/**
 * The rows of a screen that show anything, from the one the cursor is on (in the box, or the
 * field of a view) down, and at least the last `count` of them: the box's footer and what a
 * view draws under it, where a profile says which view it is in (`BoxProfile.overlay`),
 * however many rows a status line takes; never the conversation above. A cursor far above
 * the foot (more than `reach` rows) is no anchor.
 */
export const footerRows = (screen: ScreenText, count = 4, reach = 12): readonly string[] => {
  const shown = screen.rows.map((row, at) => ({ row, at })).filter(({ row }) => row.trim() !== "")
  const below = shown.filter(({ at }) => at >= screen.cursor.row)
  const near = screen.rows.length - screen.cursor.row <= reach
  const last = shown.slice(-count)
  return (near && below.length > last.length ? below : last).map(({ row }) => row)
}

/**
 * A box's rule that says how many of its rows it scrolled away on that side, as Claude Code
 * draws from 2.1.326 where its box shows only part of what it holds: `─── ↑ 18 more ───` over
 * it, `─── ↓ 1 more ───` under it, the words dim; 2.1.325 drew a plain rule there (probed
 * 2026-11-17, e2e/probes/scrolled-box.e2e.ts, harnesses/claude fixtures/scrolled-box.probe.json).
 */
const scrollRule = /^─{3,} [↑↓] \d+ more ─{3,}$/

/** A box's top rule saying rows of it scrolled away above (`scrollRule`). */
const scrolledAbove = /^─{3,} ↑ \d+ more ─{3,}$/

/** Whether a row is a horizontal rule, or a box's rule that says it scrolled (`scrollRule`). */
export const rule = (row: string | undefined): boolean => {
  const trimmed = (row ?? "").trim()
  return /^─{8,}$/.test(trimmed) || scrollRule.test(trimmed)
}

/**
 * A named session's top rule (`claude -n`, `/rename`): Claude Code draws the name at the rule's
 * right end with one `─` after it, past the scroll's words when there are some
 * (`─────── named session ─`, `─── ↑ 8 more ───── named session ─`); a name too long for the
 * row takes all of it from the second column, cut with `…` (` a very long session na… ─`).
 * Probed 2026-12-07 on 2.1.337, from 30 to 100 columns.
 */
const namedRule = /^(─+(?: [↑↓] \d+ more ─+)?) \S(?:.*\S)? ─\s*$/
const cutName = /^ \S.*… ─\s*$/

/**
 * A row as the box's rules are read: a named session's rule with its name taken out, a run of
 * `─` long enough to read as a rule standing in for it; any other row as it is.
 */
const unnamed = (row: string | undefined): string => {
  const text = row ?? ""
  const rest = cutName.test(text) ? "" : namedRule.exec(text)?.[1]
  return rest === undefined ? text : `${rest}${"─".repeat(8)}`
}

/**
 * Whether a row is a rule from the screen's first column, as a box's frame is drawn: a row of
 * `─` in the box's text is indented under its marker, and a row of it in a reply or a draft
 * would otherwise read as the box's top.
 */
const frameRule = (row: string | undefined): boolean => {
  const text = unnamed(row)
  return /^─{8,}\s*$/.test(text) || scrollRule.test(text.trimEnd())
}

/**
 * The rows a ruled box would lie between: the lowest rule, and the nearest rule from the first
 * column above it; -1 for one not found. A named session's top rule counts as the lowest when
 * the box's own bottom is off the screen (`clippedBox`).
 */
export const boxRules = (rows: readonly string[]): { top: number; bottom: number } => {
  const bottom = rows.findLastIndex((row) => rule(unnamed(row)))
  return { top: bottom < 0 ? -1 : rows.slice(0, bottom).findLastIndex(frameRule), bottom }
}

/**
 * A box drawn between two horizontal rules, its first row led by one of `markers` (`❯`, `>`): the
 * lowest rule on the screen and the nearest rule from the first column above it, the cursor
 * between them.
 * It starts at the nearest row led by a marker at or above the cursor, so rows a TUI's
 * redraw left stale between the rules above its first row (it counts a wide character's
 * width differently, and erases the wrong rows) are no part of it. History above the
 * rules, a spinner, and the footer below do not matter.
 */
export const ruledBox = (screen: ScreenText, markers: Markers): InputBox | undefined => {
  const { top, bottom } = boxRules(screen.rows)
  const { cursor } = screen
  if (bottom >= 0 && cursor.row > bottom) return clippedBox(screen, bottom, markers)
  if (top < 0 || bottom - top < 2) return undefined
  if (cursor.row <= top || cursor.row >= bottom) return undefined
  const scrolled = [top, bottom].some((at) => scrollRule.test(unnamed(screen.rows[at]).trim()))
  for (let first = cursor.row; first > top; first -= 1)
    if (leads(screen.rows[first], markers)) {
      const box = read(screen, first, bottom - 1, markers)
      return box && scrolled ? { ...box, scrolled: true } : box
    }
  return scrolledAbove.test(unnamed(screen.rows[top]).trim())
    ? unmarkedBox(screen, top + 1, bottom - 1, markers)
    : undefined
}

/**
 * A box whose first line scrolled away above, its marker with it, as its top rule says
 * (`scrolledAbove`): Claude Code from 2.1.326 draws the rows it shows indented alike, where
 * 2.1.325 led the first of them with `❯` (probed 2026-11-17, a reply of ten rows on 40×12).
 * Every row from `first` to `last` is a line of its body or blank; blank alone, it holds what
 * scrolled away, as `scrolled` says. Its mode can't be read: it reads as a prompt, which a
 * footer that says shell mode then disowns (`agreeing`); one whose footer gives way to another
 * hint reads as a prompt all the same, a draft taller than its box.
 */
const unmarkedBox = (
  screen: ScreenText,
  first: number,
  last: number,
  markers: Markers,
): InputBox | undefined => {
  const rows = screen.rows.slice(first, last + 1)
  if (!rows.every((row) => row.trim() === "" || bodyRow(row))) return undefined
  // Its first row read as led by the marker, which stands as wide as the indent it replaces.
  const led = (row: string | undefined) =>
    `${markers.prompt}${(row ?? "").slice(markers.prompt.length)}`
  const marked = {
    ...screen,
    rows: screen.rows.map((row, at) => (at === first ? led(row) : row)),
    bright: screen.bright.map((row, at) => (at === first ? led(row) : row)),
  }
  const box = read(marked, first, last, markers)
  return box && { ...box, scrolled: true }
}

/** Whether a row is a line of a box's body: indented under its marker, and showing text. */
const bodyRow = (row: string | undefined): boolean => /^ {2}.*\S/.test(row ?? "")

/**
 * A ruled box whose text took the screen's last rows and pushed its closing rule off the
 * screen, as Claude Code's does when what stands over it (a feedback draft's card, a notice)
 * leaves it no room to grow upwards: its top rule from the first column is the lowest rule, its
 * marker's row right under it, and every row from there to the screen's end, the cursor's
 * among them, a line of its body. It shows text, and may hold more (`clipped`). A row of
 * anything else under the rule, a blank one included, is no such box.
 */
const clippedBox = (screen: ScreenText, top: number, markers: Markers): InputBox | undefined => {
  const { rows } = screen
  const first = top + 1
  const last = rows.length - 1
  if (!frameRule(rows[top]) || !leads(rows[first], markers)) return undefined
  if (!rows.slice(first + 1).every(bodyRow)) return undefined
  const box = read(screen, first, last, markers)
  return box && compact(box.text) !== "" ? { ...box, clipped: true } : undefined
}

/**
 * A box drawn with no frame, its first row led by one of `markers`: rows indented under the
 * marker go up from the cursor to it, and on down from the cursor to the first row that is
 * not one (a blank row, before the program's footer), as a cursor moved up a draft leaves
 * lines of it below. Blank lines in a draft leave blank rows inside it, so the rows down to the
 * program's footer go with it too, where any shows text: the footer is the last rows drawn,
 * under a blank row. Where a row among them isn't a line of a body, there's no telling what
 * it is, and no box reads. The history above is no part of it: it ends at the nearest row led
 * by a marker.
 */
export const markedBox = (screen: ScreenText, markers: Markers): InputBox | undefined => {
  const { cursor } = screen
  let first = cursor.row
  for (; first >= 0; first -= 1) {
    const row = screen.rows[first] ?? ""
    if (leads(row, markers)) break
    // The body is indented under the marker, however much more the typed lines
    // are; a blank line may lie inside it, but the cursor's own row holds text, or the
    // cursor is elsewhere.
    const body = bodyRow(row) || (row.trim() === "" && first !== cursor.row)
    if (!body) return undefined
  }
  if (first < 0) return undefined
  let last = cursor.row
  while (bodyRow(screen.rows[last + 1])) last += 1
  const drawn = screen.rows.findLastIndex((row) => row.trim() !== "")
  let footer = drawn
  while (footer > last + 1 && (screen.rows[footer - 1] ?? "").trim() !== "") footer -= 1
  const between = screen.rows.slice(last + 1, footer - 1)
  const lower = between.findLastIndex((row) => row.trim() !== "")
  if (lower >= 0) {
    if (!between.every((row) => row.trim() === "" || bodyRow(row))) return undefined
    last += 1 + lower
  }
  return read(screen, first, last, markers)
}

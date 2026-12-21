import type { ScreenText } from "@novadeck/emulator/headless"
import type { SliceProfile } from "@novadeck/harness-core/slices"
import {
  agreeing,
  eraseRows,
  footerRows,
  leaveShell,
  placeholderImages,
  rule,
  ruledBox,
  type BoxProfile,
  type InputBox,
  type Markers,
  type TurnStatus,
} from "@novadeck/tui-input/box"

import { signedOut } from "./startup.js"

/** The markers leading its box's first row: `❯` as a prompt, `!` in its shell mode. */
const markers: Markers = { prompt: "❯", shell: "!" }

/**
 * Whether its footer says the box is in its shell mode (`!`), where Enter runs what it
 * holds as a command: its last row says so, "! for shell mode" (probed 2.1.287 and 2.1.291, fixtures/shell-mode.probe.json).
 */
export const shellFooter = (rows: readonly string[]): boolean => {
  const last = rows.findLast((row) => row.trim() !== "")
  return last !== undefined && /^! for shell mode(\s|$)/.test(last.trim())
}

/** Whether its footer says one more Escape clears the box: "Esc again to clear". */
export const clearPending = (rows: readonly string[]): boolean =>
  rows.slice(rows.findLastIndex(rule) + 1).some((row) => /^\s*Esc again to clear\b/.test(row))

/**
 * Whether it shows a view over its conversation: the agents view Left opens, whose "describe
 * a task for a new session" field reads as an empty box and whose Enter starts a session;
 * the prompt history search Ctrl-R opens; the detailed transcript Ctrl-O toggles (probed
 * 2.1.287 in the e2e sandbox, 2026-10-16). With text in that field its footer says Enter creates
 * a session, then how to clear it, or on a narrow screen returns or opens (2.1.316, 2026-11-07),
 * and the text ends as a line in a box would, so only that tells them apart. From 2.1.323 the
 * clear is "esc×2 to clear", or the vim mode outside NORMAL ("-- INSERT --"), and a wide screen
 * may put a hint between ("paste again to expand") (read in its bundle, 2026-11-13). 2.1.341
 * writes "esc twice to clear", and the history search's footer "ctrl+s to change scope" (probed
 * 2026-12-10, fixtures/box-2-1-341.probe.json). For 800 ms
 * after one Escape there its footer reads "Esc again to clear" alone, as the box's does, which
 * this doesn't tell apart (not probed). Without text the field shows its placeholder, which
 * reads as a draft, whatever the footer. All of it is read under the box (the field), as
 * `footerRows` holds the box too and a line or a draft in it may say these words; the
 * transcript and the history search show no box, and have `footerRows` read (from the cursor
 * down, or the last few rows) (2.1.316, 2026-11-07, fixtures/ring-reading.probe.json).
 */
const overlay = (screen: ScreenText): boolean => {
  const shown = read(screen)
  const under = shown ? screen.rows.slice(shown.last + 1) : footerRows(screen)
  return under.some(
    (row) =>
      /enter to return · space to reply|Esc to cancel · ctrl\+s to scope|ctrl\+s to change|Showing detailed transcript/.test(
        row,
      ) ||
      /^\s*enter to (?:create · (?:[^·\n]+ · )*(?:esc(?:×2| twice)? to clear|-- [A-Z][A-Z ]* --)|(?:return|open|resume) · \? for shortcuts)/.test(
        row,
      ),
  )
}

/**
 * A row of its agents list under the footer, of a background agent (`◯`, selected or not):
 * its elapsed time and whatever follows it, as tokens, count up each second while it runs
 * (probed 2026-10-19, 2.1.287, fixtures/background-prompt.probe.json `changing`; #325
 * showed `3h 40m 8s · ↓ 708.9k tokens`).
 */
const agentRow = /^(\s*(?:❯ )?◯ .*?)\s+(?:\d+d )?(?:\d+h )?(?:\d+m )?\d+(?:\.\d+)?s(?: · .*)?$/

/**
 * The keys that end its card for a feedback draft it queued (its `SendFeedback` tool), which
 * stays until the person dismisses it: `✻ Bug report drafted: <title>`, a preview of the
 * details, then a row of keys, all in a round frame (`unframed`), which reads by whether the box
 * holds text, so every paste rewrites it, far from the box. Read in its bundle (2.1.322, `yCe`; a key's name as `Esc`), and seen on a
 * terminal whose rings all failed as `elsewhere` from its first draft on (2026-11-10). Idle, with
 * the box empty and with text, either with `+N more queued` after it; asking to send unreviewed,
 * after its question; and a send that failed, after its error. Each pair but the last is of one
 * length, so the row wraps alike in a narrow pane, at other words.
 */
const draftKeyForms = [
  "1 to review · 2 to send · 0 to dismiss",
  "clear text to review, send, or dismiss",
  "2 to send · Esc to back",
  "clear text to answer it",
  "1 to review & retry · Esc to dismiss",
  "1 to review or discard · Esc to dismiss",
  "Esc to dismiss",
  "clear text to open review or dismiss",
  "clear text to open review or to dismiss",
  "clear text to dismiss",
]
const draftKeys = new RegExp(
  `(^|\\s)(?:${draftKeyForms.map((form) => form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})((?: · \\+\\d+ more queued)?)$`,
)

/**
 * A row as what a card's round frame holds: the text between its sides, and its top or bottom
 * edge blank, as a gap between runs. Claude Code frames its feedback draft's card so (its
 * `borderStyle: "round"`, `paddingX: 1`), unless it draws without borders: `│ <text> │` rows
 * between `╭─…─╮` and `╰─…─╯`, its sides outside the text, so its keys don't end a row
 * (2.1.322 and 2.1.323 bundles; seen 2026-11-13, a reply that failed as `elsewhere` beside one).
 */
const unframed = (row: string): string => {
  if (/^\s*(?:╭─*╮|╰─*╯)\s*$/.test(row)) return ""
  return /^\s*│(.*)│\s*$/.exec(row)?.[1] ?? row
}

/**
 * A run of rows that ends in a feedback draft's keys, wrapped or not, framed or not, as one row
 * with the keys read alike, and the rest of the run blank, so where the keys wrapped doesn't count.
 */
const draftCards = (shown: readonly string[]): readonly string[] => {
  const out = [...shown]
  const rows = shown.map(unframed)
  let start = 0
  for (let end = 0; end <= rows.length; end++) {
    if (end < rows.length && rows[end]!.trim() !== "") continue
    const joined = rows
      .slice(start, end)
      .map((row) => row.trim())
      .join(" ")
    const found = end > start ? draftKeys.exec(joined) : null
    if (found) {
      out[start] = `${joined.slice(0, found.index)}${found[1]}feedback draft keys${found[2]}`
      out.fill("", start + 1, end)
    }
    start = end + 1
  }
  return out
}

/**
 * The rows without what changes by itself while it idles, a background agent's elapsed time,
 * and without what a paste changes that says nothing of where it went: a feedback draft's keys.
 */
const still = (rows: readonly string[]): readonly string[] =>
  draftCards(rows.map((row) => row.replace(agentRow, "$1")))

/**
 * Its fresh prompt's suggestion: `Try "…"` on the box's one row, the cursor at the box's start.
 * It draws the suggestion dim, which the screen's bright rows leave out, unless it draws no style
 * at all (the environment's NO_COLOR, or a CI variable, turns colour off): then the suggestion
 * reads as a draft and no ring is ever typed. Where the cursor stands at the start of a row
 * that is exactly a suggestion's shape, it is one; a draft the person moved the cursor home in
 * must also be that shape to read as empty, and anything else in the box is theirs. Only where
 * nothing on the screen is dim: with colour on, the suggestion is dim and already left out, so
 * that shape in bright text is the person's own. Probed 2026-11-16, 2.1.325
 * (fixtures/monochrome-prompt.probe.json).
 */
const suggestion = (box: InputBox, screen: ScreenText): boolean =>
  // A row the next continues keeps its trailing blanks, which its bright twin never does.
  screen.rows.every((row, at) => row.trimEnd() === screen.bright[at]) &&
  box.mode === "prompt" &&
  box.first === box.last &&
  screen.cursor.row === box.first &&
  screen.cursor.column <= markers.prompt.length + 1 &&
  /^Try "[^"\n]+"$/.test(box.text.trim())

/** How its box reads off a screen. */
const read = (screen: ScreenText) => {
  const found = agreeing(ruledBox(screen, markers), shellFooter(screen.rows))
  return found && suggestion(found, screen) ? { ...found, text: "" } : found
}

/** Whether the screen shows messages queued behind the running turn. */
const queued = (screen: ScreenText): boolean => {
  // In its box or under it: the same words may stand in the conversation above.
  const first = read(screen)?.first
  return (
    first !== undefined &&
    screen.rows.slice(first).some((row) => row.includes("Press up to edit queued messages"))
  )
}

/**
 * The lines of the one message the screen shows queued above its box (probed 2.1.328, 2026-11-19):
 * `❯ first line`, the rest indented two columns, then `  ⎿  Queued · ctrl+x ctrl+s to send now`.
 * While its prompt hook runs the hint is absent. In that case the rows that vanish
 * on Up tell which message went into the box. The caller checks the lines against
 * both the paste's line count and the original prompt, so wrapped rows do not match.
 */
const queuedHints = (
  screen: ScreenText,
): { above: readonly string[]; hints: number[] } | undefined => {
  const first = read(screen)?.first
  if (first === undefined) return undefined
  const above = screen.rows.slice(0, first)
  return { above, hints: above.flatMap((row, at) => (/^\s*⎿\s+Queued\b/.test(row) ? [at] : [])) }
}

/** Whether the screen shows a queued message's hint above its box. */
const queuedShown = (screen: ScreenText): boolean => (queuedHints(screen)?.hints.length ?? 0) > 0

const queuedMessage = (screen: ScreenText, taken: ScreenText): readonly string[] | undefined => {
  const found = queuedHints(screen)
  if (!found || found.hints.length > 1) return undefined
  const { above, hints } = found
  const end =
    hints[0] ??
    above.findLastIndex(
      (row) => statusRow.test(row) && row.includes("running UserPromptSubmit hook"),
    )
  if (end < 0) return undefined
  // A message still in its prompt hook may stand under the hint with none of its own.
  if (above.slice(end + 1).some((row) => row.startsWith("❯ "))) return undefined
  const start = above.slice(0, end).findLastIndex((row) => row.startsWith("❯ "))
  if (start < 0) return undefined
  const rows = above.slice(start, end)
  if (!hints.length) {
    // 2.1.346 shows the words before it labels them Queued. Don't wait for
    // the hook: the turn could end and send them. Require the edit hint,
    // just this block blanked by Up, and everything above it unchanged.
    if (!queued(screen) || queued(taken) || queuedShown(taken)) return undefined
    const before = still(above.slice(0, start))
    const after = still(taken.rows.slice(0, start))
    if (before.some((row, at) => row !== after[at])) return undefined
    if (rows.some((_, at) => taken.rows[start + at]?.trim() !== "")) return undefined
  }
  const lines: string[] = []
  for (const [at, row] of rows.entries()) {
    if (at === 0) lines.push(row.slice(2).trimEnd())
    else if (row.trim() === "") lines.push("")
    else if (row.startsWith("  ")) lines.push(row.slice(2).trimEnd())
    else return undefined
  }
  while (lines.at(-1) === "") lines.pop()
  return lines
}

/**
 * Its status row, while a turn runs: one of its spinner's marks, its words for the turn ending in
 * `…`, and in brackets its clock and what the turn is doing. It stands last over the box, but
 * for the effort row and a tip under it: a reply above may hold what reads the same, and an idle
 * screen has the turn's summary there. Its Stop hook shows as `running Stop hook`, and then the
 * row goes, or gives way to the next turn's, with its clock at `0s`, where the turn's end started
 * one from its queue. A turn it took a queued message into goes on as one. Its words may change
 * as a turn starts, and may be the person's own (`spinnerVerbs`) or a task's (2.1.316, 2026-11-07,
 * e2e/probes/queued-busy.e2e.ts).
 */
const status = (screen: ScreenText): TurnStatus | undefined => {
  const first = read(screen)?.first
  if (first === undefined) return undefined
  // Above the box's top rule, where it stands at the row's start: what stands under it is set
  // in, its effort row, a tip, a task list's rows, a hint.
  const row = screen.rows
    .slice(0, Math.max(first - 1, 0))
    .findLast((each) => each.trim() !== "" && !/^\s/.test(each))
  const found = row === undefined ? null : statusRow.exec(row)
  if (!found) return undefined
  const clock = /\((?:[^)]*· )?(?:(\d+)h )?(?:(\d+)m )?(\d+)s\b/.exec(row!)
  const seconds = clock
    ? Number(clock[1] ?? 0) * 3600 + Number(clock[2] ?? 0) * 60 + Number(clock[3])
    : undefined
  return {
    words: (found[1] ?? found[2])!.trim(),
    ending: /running Stop hook/.test(row!),
    ...(seconds !== undefined && { seconds }),
  }
}

/**
 * A status row: one of its spinner's marks, then its words for the turn up to `…`. 2.1.353 on
 * macOS draws a still `●` there for every turn (`● Forging…` as it starts, then `● Forging… (1s ·
 * ↓ 1 tokens)`, `● Sock-hopping… (running UserPromptSubmit hooks… 1/2 · 3s · ↓ 1 tokens)`, seen
 * in E2E, 2026-12-21). A reply starts with `●` too, so with that mark the row reads as one only
 * with its clock in brackets after the words, or as one word alone, as a turn starts.
 */
const statusRow =
  /^\s*(?:[·✢✳✶✻✽*]\s+([^…]+?)|●\s+([^\s…]+(?=…\s*$)|[^…]+?(?=… \((?:[^)]*· )?(?:\d+h )?(?:\d+m )?\d+s\b)))…/

/**
 * Whether messages queued behind the turn may still be in their `UserPromptSubmit` hooks:
 * its spinner, under the latest of them, says "running UserPromptSubmit hooks… 1/2" (hooks
 * of the event, not messages), and "ctrl+x ctrl+s to send now" stands under that message
 * once they are through (fixtures/queued-hooks.probe.json, 2.1.316). The spinner names only
 * the latest event, so a tool's hook takes it over while theirs still run: any hook's words
 * count. The hooks of two messages overlap. Escape meanwhile kills them and runs them again
 * one message at a time, so that the second Escape gives back only the first, or both with
 * the chat left reading `working` (probed 2026-11-06, 2.1.316).
 * The hint beside a hook's words is that hook's alone: the messages are through, or, beside
 * the turn's own hook, run theirs only as they are sent, whenever Escape comes, so there is
 * nothing to wait for. Only the hint's last words are read, as its keys can be rebound.
 */
const queueing = (screen: ScreenText): boolean => {
  if (!queued(screen)) return false
  const above = screen.rows.slice(0, read(screen)?.first ?? 0)
  const under = above.slice(above.findLastIndex((row) => row.startsWith("❯ ")) + 1)
  return (
    under.some((row) => /running \w+ hook/.test(row)) &&
    !under.some((row) => row.includes("to send now"))
  )
}

/**
 * Claude Code's input box: between two `─` rules, `❯ ` leading its first row and the rest
 * indented (probed 2.1.287 and 2.1.292, fixtures/input-box.probe.json). It sits at the
 * bottom whatever the turn does above it, a long or multi-line paste grows it upwards, and
 * a paste of more than three lines shows as `[Pasted text #1 +39 lines]`, and one of more
 * than about 800 characters (800 showed, 900 did not) as `[Pasted text #5]`. Below the
 * box it keeps two rules' worth and a footer row or two, and its agents list while
 * background agents run.
 */
export const box: BoxProfile = {
  read,
  // From 2.1.326 a rule of its box says where it scrolled rows away, so it holds more than it
  // shows; 2.1.325 drew plain rules, and only `viewport` tells (probed 2026-11-17,
  // fixtures/scrolled-box.probe.json).
  cut: ({ scrolled }) => scrolled === true,
  takeQueued: {
    // Up, which its box offers: it moves everything queued to the box at once, a message
    // still in its prompt hook too (whose hook runs out harmlessly), before any Escape. An
    // Escape instead races the queue's drain as the turn ends: a message in the real queue,
    // there once its hook has ended, then starts a turn of its own, which fires no hook
    // (probed 2026-11-06, 2.1.316, cursor keys in normal mode, `e2e/probes/queued-stop-cause.e2e.ts`).
    keys: "\x1b[A",
    // With nothing queued Up recalls the latest prompt, under this rule, which Down leaves. From
    // 2.1.326 the rule may say after it how many rows scrolled away (" · ↑ 3 more", its bundle).
    recalled: (screen) =>
      screen.rows.some((row) => /^─+ History \d+\/\d+(?: · [↑↓] \d+ more)? ─+$/.test(row.trim())),
    leave: "\x1b[B",
    // Its shortcuts panel, `?`, shows under an empty box, the queued row still up; this row of
    // it stays whole however narrow the screen wraps the rest (fixtures/queued-box.probe.json).
    blocked: (screen) =>
      screen.rows
        .slice(screen.rows.findLastIndex(rule) + 1)
        .some((row) => row.includes("/ for commands")),
    // From 2.1.328 Up brings a message of more than three lines back as `[Pasted text #1 +4
    // lines]`, which the box can't say the words of: the screen did, above the box, before it.
    shown: queuedMessage,
    waiting: queuedShown,
    stands: (text) => {
      const count = /^\[Pasted text #\d+ \+(\d+) lines?\]$/.exec(text.trim())?.[1]
      return count === undefined ? undefined : Number(count)
    },
  },
  // Enter runs a command shown as a placeholder as the text it stands for. It binds its session
  // before any command, so none starts one (`starts`).
  // Queues until the turn ends (probed 2026-10-07, 2.1.287; dev-docs/harness-coverage.md).
  shell: {
    expands: true,
    starts: false,
    footer: shellFooter,
    leave: leaveShell,
    midTurn: "queues",
  },
  // On 80 and 120 columns a word reaches 76 and 116, and one too long for a row fills the rest
  // of the row it starts on, to the same column (fixtures/leftover.probe.json).
  textWidth: (columns) => columns - 4,
  stands: (text) => /\[(?:Pasted text #\d+|Image\s+#\d+)/.test(text),
  // A pasted image file's path alone becomes `[Image #N]` in its box, ahead of the words (probed
  // 2026-11-08, 2.1.316, e2e/probes/image-box.e2e.ts); Ctrl-U empties the box.
  images: placeholderImages(read),
  collapsed: ({ text }) => /^\[Pasted text #\d+(?: \+\d+ lines?)?\]$/.test(text.trim()),
  // Escape twice, over text seen in the box only; it clears a restored prompt or the queued
  // messages an Escape put back, of any number of lines (probed 2026-10-07). Where its footer
  // already says "Esc again to clear", a first Escape of an earlier pair has come and one
  // more clears it: a second would land on the empty box and open the rewind picker (seen on
  // Windows CI, when the first pair was still being taken after half a second).
  clear: (_box, screen) => (clearPending(screen?.rows ?? []) ? "\x1b" : "\x1b\x1b"),
  erase: eraseRows,
  overlay,
  queued,
  status,
  // Hooks overlap, so this is a slow hook's time however many messages are queued (probed
  // 2026-11-06, a hook 1.3 s slow; one on Windows CI took about 1.25 s to start).
  escapeHold: { holds: queueing, ms: 5_000 },
  collapses: (text) => text.split("\n").length > 3 || text.length > 900,
  room: (rows) => rows - 4,
  // Probed on 24, 40 and 60 rows: 7, 15 and 25 (2.1.287, `e2e/probes/interrupted-paste.e2e.ts`);
  // 3 from 12 to 17 rows (2026-11-07, `e2e/probes/reply-overflow.e2e.ts`). Below 12 a text of
  // three rows pushes the box's frame off the screen, and it reads as no box.
  viewport: (rows) => Math.max(Math.floor(rows / 2) - 5, 3),
  still,
}

/**
 * Where it draws its own: on the alternate screen (its fullscreen renderer) `/` and `@` show
 * as five rows over the transcript, right above the box; on the normal screen (its classic
 * renderer, `/tui default`) the list runs under the box to the screen's end. A view takes the
 * box's place in both. Its `/login` asks for a code in the rows it draws, and shows the end of
 * what is typed (probed 2.1.316 and 2.1.318, fixtures/live-slice.probe.json).
 */
export const slice: SliceProfile = {
  agent: "claude",
  side: (screen) => (screen.alternate ? "above" : "below"),
  // Signed out, its footer says so beside an empty box: the person has a sign-in to do.
  notice: signedOut,
  // Whole across rows, as a narrow screen wraps it.
  secret: (rows) =>
    rows
      .map((row) => row.trim())
      .join(" ")
      .includes("Paste code here"),
}

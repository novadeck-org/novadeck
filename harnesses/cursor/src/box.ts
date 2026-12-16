import type { ScreenText } from "@novadeck/emulator/headless"
import type { SliceProfile } from "@novadeck/harness-core/slices"
import {
  agreeing,
  placeholderImages,
  ruledBox,
  type BoxProfile,
  type InputBox,
  type Markers,
} from "@novadeck/tui-input/box"

/** Grok Build prompt marker (probed 2.0.21: rounded frame, `❯` prompt row). */
const markers: Markers = { prompt: "❯", shell: "!" }

const frameTop = /^\s*╭[─-].*[─-]╮\s*$/
const frameBottom = /^\s*╰[─-].*[─-]╯\s*$/

const markerAt = (row: string | undefined): number | undefined => {
  if (!row) return undefined
  const at = row.indexOf(markers.prompt)
  if (at < 0 || !row.slice(0, at).includes("│")) return undefined
  return at
}

const lineInFrame = (row: string, at: number): string =>
  row
    .slice(at + markers.prompt.length)
    .replace(/[│\s]+$/u, "")
    .trim()

/** Grok's boxed prompt (`╭…╮` … `╰… model · always-approve ─╯`). */
const grokBox = (screen: ScreenText): InputBox | undefined => {
  const { rows, bright } = screen
  const bottom = rows.findLastIndex((row) => frameBottom.test(row))
  if (bottom < 0) return undefined
  const top = rows.slice(0, bottom).findLastIndex((row) => frameTop.test(row))
  if (top < 0 || bottom <= top + 1) return undefined
  for (let first = bottom - 1; first > top; first -= 1) {
    const at = markerAt(rows[first])
    if (at === undefined) continue
    const lit = bright[first] ?? rows[first]!
    const text = lineInFrame(lit, at)
    const mode = rows[first]!.slice(at).startsWith(markers.shell) ? "shell" : "prompt"
    let last = first
    for (let row = first + 1; row < bottom; row += 1) {
      const line = rows[row]
      if (line === undefined || frameBottom.test(line) || frameTop.test(line)) break
      if (markerAt(line) !== undefined) break
      if (line.includes("│")) last = row
    }
    return { text, mode, first, last }
  }
  return undefined
}

const read = (screen: ScreenText): InputBox | undefined =>
  agreeing(grokBox(screen) ?? ruledBox(screen, markers), shellFooter(screen.rows))

/**
 * Shell mode footer: the hint row under the box names shell (probed 2.0.21, fixtures/input-box.probe.json).
 */
export const shellFooter = (rows: readonly string[]): boolean => {
  const last = rows.findLast((row) => row.trim() !== "")
  return last !== undefined && /!\s*for\s+shell|shell\s+mode/i.test(last)
}

/** A long paste stands as `[Pasted: N lines]` or `[Pasted: N KB]`. */
const pasted = /^\[Pasted:/

/** A dialog drawn over the conversation; the welcome card still leaves the prompt box usable. */
const overlay = (screen: ScreenText): boolean => screen.rows.some((row) => modalTitle.test(row))

/**
 * Dialog title rows (`  Pick a model   esc`), as `/models` and the command palette draw them.
 */
export const modalTitle = /^ {2,}[A-Z][A-Za-z0-9 /]+[A-Za-z0-9] {3,}esc(?:\/enter)?\s*$/

const emptyBox = (): string => "\x03"

const boxTop = (rows: readonly string[]): number => {
  const bottom = rows.findLastIndex((row) => frameBottom.test(row))
  if (bottom < 0) return rows.length
  return rows.slice(0, bottom).findLastIndex((row) => frameTop.test(row))
}

const historyPrompt = /^\s+❯ \S/

const promptsAbove = (screen: ScreenText | undefined): number => {
  if (!screen) return 0
  const top = boxTop(screen.rows)
  if (top < 0) return 0
  return screen.rows.slice(0, top).filter((row) => historyPrompt.test(row)).length
}

export const box: BoxProfile = {
  read,
  images: placeholderImages(read),
  shell: {
    expands: false,
    starts: false,
    footer: shellFooter,
    leave: () => "\x7f",
    midTurn: "drops",
  },
  textWidth: (columns) => Math.max(columns - 12, 40),
  stands: (text) => pasted.test(text.trim()),
  collapsed: ({ text }) => pasted.test(text.trim()),
  clear: emptyBox,
  erase: emptyBox,
  breakApart: true,
  overlay,
  echoed: (screen, _text, before) => promptsAbove(screen) > promptsAbove(before),
  // Ctrl+C cancels a running turn. Escape does not: it only draws "Press Ctrl+c to cancel".
  // The stopped prompt comes back into the box a few seconds later, and a second Ctrl+C
  // discards it (probed 2026-12-16, 2.0.21).
  stop: "\x03",
  restoreCalmMs: 8_000,
  working: (screen) =>
    screen.rows.some((row) => /Waiting for response/i.test(row) || /\[stop\]/i.test(row)),
  // A follow-up given while a turn runs (probed 2026-12-16, 2.0.21): `▾ Queued 1` over
  // `#1 Queued beta`, the box left empty. `▸` is the same row folded.
  queued: (screen) => screen.rows.some((row) => /^\s*[▾▸] Queued \d+\s*$/.test(row)),
  collapses: (text) => {
    const trimmed = text.replaceAll(/\r\n?/g, "\n").trim()
    return trimmed.split("\n").length >= 3 || trimmed.length > 150
  },
  room: (rows) => Math.max(Math.floor(rows / 4), 1),
  viewport: (rows) => Math.max(Math.floor(rows / 4), 1),
}

const secretTitle =
  /^ {2,}[A-Za-z ]*\b(?:API key|token|secret|password|code)\b[A-Za-z ]* {3,}esc\s*$/i

export const slice: SliceProfile = {
  agent: "cursor",
  side: () => "above",
  secret: (rows) =>
    rows.some((row) => secretTitle.test(row)) &&
    rows.some((row) => /^\s+enter submit\s*$/i.test(row)),
}

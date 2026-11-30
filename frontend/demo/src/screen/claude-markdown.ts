import { cells } from "@novadeck/emulator/width"

import type { Block } from "./screen"
import { span, wrap, type Line } from "./vt"

// Claude Code's drawing of a reply that holds a Markdown table, as its TUI lays it out at the
// screen's width (Claude Code 2.1.332's table, read from its own code and checked against it
// at 114, 80, 60 and 40 columns): its paragraphs after `● `, and the table boxed, every row ruled,
// each column as wide as its widest cell where the screen has room, else shrunk in proportion
// to how much its cells would wrap, never below its longest word, its cells wrapped in place
// and centred top to bottom, the header centred. Where its longest words can't fit either, they
// are cut to columns that do. Where a cell would then take more than four lines, or the box is
// still too wide, the table is drawn as a list, one `Header: value` per line and a rule between
// rows. Only the table is Claude Code's: prose around it is drawn as plain text, inline
// Markdown and all. The demo's other replies are plain text, as before: no demo agent says
// other Markdown, and this draws only what was checked.

// Claude Code's own measures: a column is at least `least` wide, the table leaves `margin`
// columns of the screen, and a cell takes at most `tallest` lines.
const least = 3
const margin = 4
const tallest = 4

type Align = "left" | "center" | "right"
type Table = {
  readonly header: readonly string[]
  readonly rows: readonly (readonly string[])[]
  readonly align: readonly (Align | null)[]
}
type Part = { readonly kind: "text"; readonly text: string } | ({ readonly kind: "table" } & Table)

const cellsOf = (line: string): string[] => {
  const parts = line.trim().split("|")
  if (parts[0]!.trim() === "") parts.shift()
  if (parts.length && parts.at(-1)!.trim() === "") parts.pop()
  return parts.map((part) => part.trim())
}
const delimiter = /^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/
const alignOf = (cell: string): Align | null =>
  cell.startsWith(":") && cell.endsWith(":")
    ? "center"
    : cell.endsWith(":")
      ? "right"
      : cell.startsWith(":")
        ? "left"
        : null

// The reply's paragraphs and tables, in order.
const partsOf = (text: string): Part[] => {
  const lines = text.split("\n")
  const parts: Part[] = []
  let prose: string[] = []
  const flush = (): void => {
    if (prose.length) parts.push({ kind: "text", text: prose.join("\n") })
    prose = []
  }
  // Inside a fenced block a table is code, not a table.
  let fenced = false
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at]!
    const next = lines[at + 1]
    if (line.trim().startsWith("```")) fenced = !fenced
    if (
      !fenced &&
      line.trim().startsWith("|") &&
      next !== undefined &&
      delimiter.test(next) &&
      cellsOf(next).length === cellsOf(line).length
    ) {
      flush()
      const header = cellsOf(line)
      const align = cellsOf(next).map(alignOf)
      const rows: string[][] = []
      at += 2
      while (at < lines.length && lines[at]!.trim().startsWith("|")) {
        const row = cellsOf(lines[at]!)
        rows.push(header.map((_, column) => row[column] ?? ""))
        at += 1
      }
      at -= 1
      parts.push({ kind: "table", header, rows, align })
    } else if (line.trim() === "") flush()
    else prose.push(line)
  }
  flush()
  return parts
}

/** Whether a reply holds a Markdown table, which Claude Code draws as a table. */
export const holdsTable = (text: string): boolean =>
  partsOf(text).some((part) => part.kind === "table")

// wrap-ansi's word wrap, which Claude Code's cells go through, for text without escapes:
// words keep the space before them where it fits, and with `hard` a word wider than the column
// is cut; `trim` drops the spaces each line starts and ends with.
const wrapWords = (
  text: string,
  columns: number,
  { hard, trim }: { readonly hard: boolean; readonly trim: boolean },
): string[] => {
  if (trim && text.trim() === "") return [""]
  const words = text.split(" ")
  const rows = [""]
  const last = (): string => rows.at(-1)!
  const cut = (word: string): void => {
    let visible = cells(last())
    const characters = [...word]
    characters.forEach((character, index) => {
      const size = cells(character)
      if (visible + size <= columns) rows[rows.length - 1] = last() + character
      else {
        rows.push(character)
        visible = 0
      }
      visible += size
      if (visible === columns && index < characters.length - 1) {
        rows.push("")
        visible = 0
      }
    })
    if (!visible && last().length > 0 && rows.length > 1) rows[rows.length - 2] += rows.pop()!
  }
  words.forEach((word, index) => {
    if (trim) rows[rows.length - 1] = last().trimStart()
    let used = cells(last())
    const size = cells(word)
    if (index !== 0) {
      if (used >= columns && !trim) {
        rows.push("")
        used = 0
      }
      if (used > 0 || !trim) {
        rows[rows.length - 1] = `${last()} `
        used += 1
      }
    }
    if (hard && size > columns) {
      const breaksHere = 1 + Math.floor((size - (columns - used) - 1) / columns)
      const breaksNext = Math.floor((size - 1) / columns)
      if (breaksNext < breaksHere) rows.push("")
      cut(word)
      return
    }
    if (used + size > columns && used > 0 && size > 0) rows.push("")
    rows[rows.length - 1] = last() + word
  })
  return trim ? rows.map((row) => row.trimEnd()) : rows
}

// A cell's lines at a column's width, as Claude Code wraps it.
const linesOf = (
  text: string,
  width: number,
  options: { readonly hard?: boolean; readonly trim?: boolean } = {},
): string[] => {
  if (width <= 0) return [text]
  const trimmed = text.trimEnd()
  if (!options.trim && cells(trimmed) <= width) return [trimmed]
  const lines = trimmed
    .split("\n")
    .flatMap((line) =>
      wrapWords(line, width, { hard: options.hard ?? false, trim: options.trim ?? false }),
    )
    .filter((line) => line.length > 0)
  return lines.length > 0 ? lines : [""]
}

// The longest word of a cell: the narrowest its column goes without cutting it.
const longestWord = (text: string): number =>
  Math.max(least, ...text.split(/\s+/).map((word) => cells(word)))

const padded = (text: string, width: number, align: Align): string => {
  const room = Math.max(0, width - cells(text))
  const before = align === "right" ? room : align === "center" ? Math.floor(room / 2) : 0
  return `${" ".repeat(before)}${text}${" ".repeat(room - before)}`
}

const sum = (widths: readonly number[]): number => widths.reduce((total, each) => total + each, 0)

// The table as Claude Code boxes it at `width`, or nothing where it draws it as a list.
const boxed = (table: Table, width: number): string[] | undefined => {
  const all = [table.header, ...table.rows]
  const count = table.header.length
  const natural = table.header.map((_, column) =>
    Math.max(least, ...all.map((row) => cells(row[column]!))),
  )
  const room = Math.max(width - (1 + count * 3) - margin, count * least)
  let widths = natural
  let hard = false
  if (sum(natural) > room) {
    const narrowest = table.header.map((_, column) =>
      Math.max(...all.map((row) => longestWord(row[column]!))),
    )
    if (sum(narrowest) <= room) {
      const spare = room - sum(narrowest)
      const wraps = natural.map((each, column) => each - narrowest[column]!)
      const wrapping = sum(wraps)
      widths = narrowest.map((each, column) =>
        wrapping === 0 ? each : each + Math.floor((wraps[column]! / wrapping) * spare),
      )
    } else {
      hard = true
      let cap = room - (count - 1) * least
      while (sum(narrowest.map((each) => Math.min(each, cap))) > room) cap -= 1
      widths = narrowest.map((each) => Math.min(each, cap))
    }
  }
  const laid = all.map((row) => row.map((cell, column) => linesOf(cell, widths[column]!, { hard })))
  if (laid.some((row) => row.some((cell) => cell.length > tallest))) return undefined
  const rule = ([left, middle, right]: readonly [string, string, string]): string =>
    `${left}${widths.map((each) => "─".repeat(each + 2)).join(middle)}${right}`
  const rowLines = (row: readonly string[][], header: boolean): string[] => {
    const height = Math.max(1, ...row.map((cell) => cell.length))
    const tops = row.map((cell) => Math.floor((height - cell.length) / 2))
    return Array.from({ length: height }, (_, line) =>
      row.reduce((drawn, cell, column) => {
        const text = cell[line - tops[column]!] ?? ""
        const align = header ? "center" : (table.align[column] ?? "left")
        return `${drawn} ${padded(text, widths[column]!, align)} │`
      }, "│"),
    )
  }
  const between = rule(["├", "┼", "┤"])
  const lines = [rule(["┌", "┬", "┐"])]
  laid.forEach((row, index) => {
    lines.push(...rowLines(row, index === 0))
    // Under the header always, and between rows.
    if (index === 0 || index < laid.length - 1) lines.push(between)
  })
  lines.push(rule(["└", "┴", "┘"]))
  if (Math.max(...lines.map((line) => cells(line))) > width - margin) return undefined
  return lines
}

// The table as Claude Code lists it where it can't box it: each row's cells as `Header: value`
// lines, a value too long for its line going on under it, and a rule between rows.
const listed = (table: Table, width: number): Line[] => {
  const room = width - margin
  const divider: Line = [span("─".repeat(Math.min(room, 40)))]
  // A table with no rows lists its header's cells as values with no header.
  const rows = table.rows.length ? table.rows : [table.header]
  const headers = table.rows.length ? table.header : []
  const lines: Line[] = []
  for (const row of rows) {
    const drawn: Line[] = []
    row.forEach((cell, column) => {
      const header = headers[column] ?? ""
      const value = cell.replace(/\s+/g, " ").trim()
      if (!header && !value) return
      const first = header ? room - cells(`${header}: `) : room
      const wrapped = linesOf(value, Math.max(first, 10), { trim: true })
      const rest =
        wrapped.length > 1
          ? linesOf(wrapped.slice(1).join(" "), room - 2, { trim: true })
          : ([] as string[])
      drawn.push(
        header ? [span(`${header}:`, "bold"), span(` ${wrapped[0] ?? ""}`)] : [span(wrapped[0]!)],
      )
      for (const line of rest) if (line.trim()) drawn.push([span(`  ${line}`)])
    })
    if (!drawn.length) continue
    if (lines.length) lines.push(divider)
    lines.push(...drawn)
  }
  return lines
}

const gap: Line = []
const indent = [span("  ")]

// The reply as Claude Code draws it: after a blank row, its first paragraph behind `● `, the
// rest under it two columns in, a blank row between parts.
export const claudeReplyBlock =
  (text: string): Block =>
  (width) => {
    const parts = partsOf(text)
    const lines: Line[] = [gap]
    parts.forEach((part, index) => {
      if (index > 0) lines.push(gap)
      const first = index === 0 ? [span("● ")] : indent
      if (part.kind === "text") {
        lines.push(...wrap([span(part.text)], width, { first, rest: indent }))
        return
      }
      const drawn: Line[] = boxed(part, width)?.map((line) => [span(line)]) ?? listed(part, width)
      drawn.forEach((line, at) => lines.push([...(at === 0 ? first : indent), ...line]))
    })
    return lines
  }

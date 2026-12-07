import type { ScreenText } from "@novadeck/emulator/headless"
import { describe, expect, it } from "vitest"

import {
  agreeing,
  boxRules,
  footerRows,
  hidesText,
  isEmpty,
  markedBox,
  ruledBox,
  tailOf,
  type BoxProfile,
  type Markers,
} from "./box.js"

const markers: Markers = { prompt: "❯", shell: "!" }
const line = "─".repeat(20)

/** A screen of `rows`, the cursor at `row` and `column`, with nothing dim unless `bright` says. */
const screen = (
  rows: readonly string[],
  row: number,
  column: number,
  bright: readonly string[] = rows,
): ScreenText => ({
  rows,
  bright,
  bracketedPaste: true,
  alternate: false,
  columns: 40,
  cursor: { row, column },
})

describe("ruledBox", () => {
  const rows = ["history", line, "❯ hello", "  world", line, "footer"]

  it("reads the text between the lowest pair of rules, the cursor inside", () => {
    const box = ruledBox(screen(rows, 3, 7), markers)
    expect(box).toEqual({ text: "hello\nworld", mode: "prompt", first: 2, last: 3 })
    expect(box && isEmpty(box)).toBe(false)
  })

  // Claude Code draws a named session's name (`claude -n`, `/rename`) at its top rule's right
  // end; these rules are as 2.1.337 drew them at 30 to 100 columns (probed 2026-12-07).
  describe("in a named session, its name in the top rule", () => {
    const named = (rule: string) => ["history", rule, "❯ hello", line]
    const hello = { text: "hello", mode: "prompt", first: 2, last: 2 }

    it("reads the box under the name, however little rule the name leaves", () => {
      const rules = [
        `${"─".repeat(84)} named session ─`,
        `${"─".repeat(7)} my-feature-branch-session-name ─`,
        `${"─".repeat(35)} 🚀 rocket 名前 session ─`,
        " a very long session name that will not fit in a narrow t… ─",
      ]
      for (const rule of rules) expect(ruledBox(screen(named(rule), 2, 7), markers)).toEqual(hello)
    })

    it("reads the rule's scroll beside the name", () => {
      const over = `─── ↑ 8 more ${"─".repeat(71)} named session ─`
      const drawn = ["history", over, "  line 9", "  line 10", line]
      expect(ruledBox(screen(drawn, 3, 10), markers)).toEqual({
        text: "line 9\nline 10",
        mode: "prompt",
        first: 2,
        last: 3,
        scrolled: true,
      })
    })

    it("reads the box pushed off the screen's bottom from its named rule", () => {
      const clipped = ["history", `${"─".repeat(20)} named session ─`, "❯ hello", "  world"]
      expect(ruledBox(screen(clipped, 3, 7), markers)).toMatchObject({
        text: "hello\nworld",
        clipped: true,
      })
    })
  })

  it("reads no box with the cursor outside the rules", () => {
    expect(ruledBox(screen(rows, 5, 0), markers)).toBeUndefined()
  })

  it("reads a faint suggestion as an empty box", () => {
    const faint = { ...screen([line, "❯ try this", line], 1, 2), bright: [line, "❯", line] }
    const box = ruledBox(faint, markers)
    expect(box?.text).toBe("")
  })

  it("takes a faint suggestion for text only where the cursor is not at home", () => {
    const suggested = [line, "❯ try this", line]
    const faint = [line, "❯", line]
    expect(ruledBox(screen(suggested, 1, 2, faint), markers)?.text).toBe("")
    expect(ruledBox(screen(suggested, 1, 3, faint), markers)?.text).toBe("try this")
    const two = [line, "❯ try", "  this", line]
    const dim = [line, "❯", "", line]
    expect(ruledBox(screen(two, 1, 2, dim), markers)?.text).toBe("")
    expect(ruledBox(screen(two, 2, 2, dim), markers)?.text).toBe("try\nthis")
  })

  it("reads a placeholder's one lit letter under the cursor as no draft, a draft's not", () => {
    const hint = [line, "❯ Press up", line]
    const lit = [line, "❯ P", line]
    expect(ruledBox(screen(hint, 1, 2, lit), markers)?.text).toBe("")
    // The cursor away from home, or the rest not faint: a draft of one letter.
    expect(ruledBox(screen(hint, 1, 5, lit), markers)?.text).toBe("P")
    expect(ruledBox(screen([line, "❯ x", line], 1, 2), markers)?.text).toBe("x")
    // A draft longer than a letter, with the cursor sent home: still the person's draft.
    expect(ruledBox(screen([line, "❯ hello", line], 1, 2), markers)?.text).toBe("hello")
  })

  it("reads its mode off the marker leading the first row", () => {
    const shell = ruledBox(screen([line, "! ls -l", line], 1, 7), markers)
    expect(shell).toEqual({ text: "ls -l", mode: "shell", first: 1, last: 1 })
    const prompt = ruledBox(screen([line, "❯ ! not", line], 1, 7), markers)
    expect(prompt).toEqual({ text: "! not", mode: "prompt", first: 1, last: 1 })
  })

  it("takes off the marker of the mode it read, whatever its width", () => {
    const wide: Markers = { prompt: ">", shell: "!!" }
    const box = ruledBox(screen([line, "!! ls", line], 1, 5), wide)
    expect(box).toEqual({ text: "ls", mode: "shell", first: 1, last: 1 })
  })

  it("spans down to the closing rule, the cursor on any of its rows", () => {
    const framed = [line, "❯ a", "  b", line]
    expect(ruledBox(screen(framed, 1, 3), markers)).toEqual({
      text: "a\nb",
      mode: "prompt",
      first: 1,
      last: 2,
    })
  })

  it("starts at the nearest marked row above the cursor, stale rows aside", () => {
    const stale = [line, "❯ stale", "junk", "❯ real", "  more", line]
    expect(ruledBox(screen(stale, 4, 6), markers)).toEqual({
      text: "real\nmore",
      mode: "prompt",
      first: 3,
      last: 4,
    })
    expect(ruledBox(screen([line, "plain", line], 1, 3), markers)).toBeUndefined()
    expect(ruledBox(screen([line, line], 0, 0), markers)).toBeUndefined()
  })

  describe("pushed off the screen's bottom, its closing rule with it", () => {
    const clipped = ["history", line, "❯ hello", "  big", "  world"]

    it("reads the text from its top rule to the screen's end, as clipped", () => {
      const box = ruledBox(screen(clipped, 4, 7), markers)
      expect(box).toEqual({
        text: "hello\nbig\nworld",
        mode: "prompt",
        first: 2,
        last: 4,
        clipped: true,
      })
      expect(box && isEmpty(box)).toBe(false)
      expect(ruledBox(screen(clipped.slice(0, 3), 2, 7), markers)).toMatchObject({
        text: "hello",
        clipped: true,
      })
    })

    it("may hide more than it shows", () => {
      const box = ruledBox(screen(clipped, 4, 7), markers)!
      const profile = { viewport: () => 99 } as unknown as BoxProfile
      expect(hidesText(profile, box, clipped.length)).toBe(true)
      // It shows its start, never only an end: nothing of it is a tail, whatever the line.
      for (const text of ["hello big world", "big world", "hello big world and more"])
        expect(tailOf(profile, box, clipped.length, text)).toBeUndefined()
    })

    it("reads none where a row under the marker's isn't a line of its body", () => {
      for (const last of ["", "footer", " one space"])
        expect(ruledBox(screen([...clipped, last], 4, 7), markers)).toBeUndefined()
      expect(ruledBox(screen(["history", line, "plain", "  world"], 3, 7), markers)).toBeUndefined()
      expect(ruledBox(screen(["history", `  ${line}`, "❯ hello"], 2, 7), markers)).toBeUndefined()
    })

    it("reads none where it shows no text, or the cursor stands on its rule", () => {
      expect(ruledBox(screen(["history", line, "❯ "], 2, 2), markers)).toBeUndefined()
      expect(ruledBox(screen(clipped, 1, 0), markers)).toBeUndefined()
    })
  })

  // Claude Code from 2.1.326 says on a rule where its box scrolled rows away, dim; 2.1.325 drew
  // a plain rule there (both seen in the e2e rig, 2026-11-17).
  describe("whose rule says it scrolled rows away", () => {
    const over = "─── ↑ 7 more ────────────"
    const under = "─── ↓ 1 more ────────────"
    const dim = (row: string) => row.replace(/[↑↓] \d+ more/, (words) => " ".repeat(words.length))

    it("reads the rules as its own, and says it shows only part of what it holds", () => {
      // A draft under blank lines, the cursor moved up over them: its words are below.
      const drawn = ["history", line, "❯ ", "  ", "  ", under]
      const box = ruledBox(screen(drawn, 2, 1, drawn.map(dim)), markers)
      expect(box).toMatchObject({ mode: "prompt", first: 2, last: 4, scrolled: true })
      const plain = ruledBox(screen([...drawn.slice(0, -1), line], 2, 1), markers)
      expect(plain).toMatchObject({ first: 2, last: 4 })
      expect(plain?.scrolled).toBeUndefined()
      // Its scrolled box may hide more, where a profile reads `scrolled` so.
      const profile = { cut: ({ scrolled }) => scrolled === true } as BoxProfile
      expect(hidesText(profile, box!, drawn.length)).toBe(true)
    })

    it("reads the rows under a rule that says its first line went above, its marker with it", () => {
      const drawn = [
        "● Worked on.",
        over,
        "  changelog and say so in the",
        "  changelog, thanks.",
        line,
      ]
      const box = ruledBox(screen(drawn, 3, 20, drawn.map(dim)), markers)
      expect(box).toEqual({
        text: "changelog and say so in the\nchangelog, thanks.",
        mode: "prompt",
        first: 2,
        last: 3,
        scrolled: true,
      })
      // A tail of what was typed, where a profile reads `scrolled` as cut.
      const profile = { cut: ({ scrolled }) => scrolled === true } as BoxProfile
      const typed = "Merge it and say so in the changelog and say so in the changelog, thanks."
      expect(tailOf(profile, box!, drawn.length, typed)).toBe(box!.text)
    })

    it("reads none under a plain rule without a marker, or with a row that isn't its body; blank ones as hiding text", () => {
      const drawn = ["● Worked on.", line, "  changelog, thanks.", line]
      expect(ruledBox(screen(drawn, 2, 10), markers)).toBeUndefined()
      expect(
        ruledBox(screen([drawn[0]!, over, "plain words", line], 2, 5), markers),
      ).toBeUndefined()
      // Blank rows alone under it hold what scrolled away: a draft, not an empty box.
      expect(ruledBox(screen([drawn[0]!, over, "  ", line], 2, 1), markers)).toMatchObject({
        text: "",
        scrolled: true,
      })
      // Rows scrolled away below say nothing of its first row.
      expect(ruledBox(screen([drawn[0]!, line, "  words", under], 2, 3), markers)).toBeUndefined()
    })

    it("takes such a rule as a rule, and words with it in a draft for text", () => {
      expect(boxRules(["history", over, "❯ hi", under])).toEqual({ top: 1, bottom: 3 })
      // Indented under the marker, it is a line of the draft.
      const framed = ["history", line, "❯ first", `  ${under}`, "  last", line]
      expect(ruledBox(screen(framed, 4, 4), markers)?.text).toBe(`first\n${under}\nlast`)
    })
  })

  it("takes a row of ─ in the text, indented under the marker, for text, not the top rule", () => {
    const framed = ["history", line, "❯ first", `  ${line}`, "  last", line, "footer"]
    for (const row of [2, 4])
      expect(ruledBox(screen(framed, row, 4), markers)).toEqual({
        text: `first\n${line}\nlast`,
        mode: "prompt",
        first: 2,
        last: 4,
      })
  })
})

describe("markedBox", () => {
  it("reads rows indented under the marker, up from the cursor", () => {
    const box = markedBox(screen(["old", "› hi", "  there"], 2, 7), { prompt: "›", shell: "!" })
    expect(box).toEqual({ text: "hi\nthere", mode: "prompt", first: 1, last: 2 })
  })

  it("reads no box where history sits between the cursor and a marker", () => {
    const rows = ["› hi", "output", "  more"]
    expect(markedBox(screen(rows, 2, 6), { prompt: "›", shell: "!" })).toBeUndefined()
  })

  it("takes a blank line for part of the body, but not on the cursor's own row", () => {
    const marked: Markers = { prompt: "›", shell: "!" }
    const body = markedBox(screen(["› a", "", "  b"], 2, 3), marked)
    expect(body).toEqual({ text: "a\n\nb", mode: "prompt", first: 0, last: 2 })
    expect(markedBox(screen(["› a", ""], 1, 0), marked)).toBeUndefined()
    expect(markedBox(screen(["› a", " b"], 1, 2), marked)).toBeUndefined()
    expect(markedBox(screen(["  x"], 0, 3), marked)).toBeUndefined()
  })

  it("reads the lines of a draft below the cursor, down to the blank row above the footer", () => {
    const marked: Markers = { prompt: "›", shell: "!" }
    const rows = ["› ", "  hello", "  world", "", "  model · /work/project"]
    // The draft's first line is empty, the cursor at its start: no empty box.
    const box = markedBox(screen(rows, 0, 2), marked)
    expect(box).toEqual({
      text: "\nhello\nworld",
      mode: "prompt",
      first: 0,
      last: 2,
    })
    expect(box && isEmpty(box)).toBe(false)
    // An empty box, its footer under a blank row, reads empty.
    const empty = markedBox(screen(["› ", "", "  model · /work/project"], 0, 2), marked)
    expect(empty).toEqual({ text: "", mode: "prompt", first: 0, last: 0 })
  })

  it("reads lines of a draft under blank rows as its own, the cursor above them", () => {
    const marked: Markers = { prompt: "›", shell: "!" }
    const footer = ["", "  model · /work/project", "  ? for shortcuts"]
    const box = markedBox(screen(["› ", "", "", "  MY DRAFT", ...footer], 0, 2), marked)
    expect(box).toEqual({ text: "\n\n\nMY DRAFT", mode: "prompt", first: 0, last: 3 })
    // A row there that is no line of a body can't be told: no box, nothing rung over it.
    expect(markedBox(screen(["› ", "", "", "stray", ...footer], 0, 2), marked)).toBeUndefined()
  })
})

describe("agreeing", () => {
  it("refuses a prompt-marked box under a footer that says shell mode", () => {
    const box = { text: "", mode: "prompt", first: 0, last: 0 } as const
    expect(agreeing(box, true)).toBeUndefined()
    expect(agreeing(box, false)).toBe(box)
  })
})

describe("footerRows", () => {
  it("gives the rows from the cursor down, at least the last few", () => {
    const rows = ["a", "b", "c", "", "d", "e", "f"]
    expect(footerRows(screen(rows, 1, 0), 2)).toEqual(["b", "c", "d", "e", "f"])
    expect(footerRows(screen(rows, 6, 0), 2)).toEqual(["e", "f"])
  })

  it("takes a cursor within reach of the foot for an anchor, and a far one for none", () => {
    const rows = Array.from({ length: 15 }, (_, at) => `r${at}`)
    expect(footerRows(screen(rows.slice(0, 14), 2, 0))).toHaveLength(12)
    expect(footerRows(screen(rows, 2, 0))).toEqual(["r11", "r12", "r13", "r14"])
  })
})

describe("boxRules", () => {
  it("finds the lowest rule and the nearest rule from the first column above it", () => {
    const bar = "─".repeat(20)
    expect(boxRules([bar, "> draft", `  ${bar}`, "  more", bar, "footer"])).toEqual({
      top: 0,
      bottom: 4,
    })
    expect(boxRules(["> draft", bar])).toEqual({ top: -1, bottom: 1 })
    expect(boxRules(["> draft", "footer"])).toEqual({ top: -1, bottom: -1 })
  })

  it("takes a named session's rule for a frame, but no text or other titled rule", () => {
    const named = `${"─".repeat(12)} named session ─`
    expect(boxRules([named, "> draft", line])).toEqual({ top: 0, bottom: 2 })
    for (const row of [
      "named session ─",
      `  ${named}`,
      `─── History 1/1 ${"─".repeat(12)}`,
      `── ⠙ Working ${"─".repeat(12)}`,
    ])
      expect(boxRules([row, "> draft", line])).toEqual({ top: -1, bottom: 2 })
  })
})

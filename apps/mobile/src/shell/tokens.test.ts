// @vitest-environment node
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, it } from "../test"

// The shell's colours are copies: it depends on no other package, so it can't import the
// theme. This holds each copy to its source, the desktop app's default theme.

const shell = readFileSync(join(import.meta.dirname, "shell.css"), "utf8")
const theme = readFileSync(
  join(import.meta.dirname, "../../../../frontend/ui/src/theme/coolant.css"),
  "utf8",
)

/** The colour tokens a block of CSS declares, by name. */
const tokens = (block: string): Record<string, string> =>
  Object.fromEntries(
    [...block.matchAll(/^\s*(--color-[a-z-]+):\s*([^;]+);/gm)].map(([, name, value]) => [
      name,
      value,
    ]),
  )

/** The body of the first rule whose selector line matches. */
const rule = (css: string, selector: RegExp): string => {
  const start = css.search(selector)
  if (start === -1) throw new Error(`No rule for ${selector}`)
  const open = css.indexOf("{", start)
  return css.slice(open + 1, css.indexOf("\n}", open))
}

const copies = {
  light: tokens(rule(shell, /^:root \{/m)),
  dark: tokens(rule(shell, /^ {2}:root \{/m)),
}
const sources = {
  light: tokens(
    rule(theme, /^:root:where\(:not\(\[data-theme\]\), \[data-theme="coolant"\]\) \{/m),
  ),
  dark: tokens(
    rule(
      theme,
      /^:root:where\(:not\(\[data-theme\]\), \[data-theme="coolant"\]\)\[data-scheme="dark"\] \{/m,
    ),
  ),
}

describe("the shell's colours", () => {
  it("are the default theme's, in each scheme", () => {
    for (const scheme of ["light", "dark"] as const) {
      expect(Object.keys(copies[scheme]).length).toBeGreaterThan(5)
      for (const [name, value] of Object.entries(copies[scheme]))
        expect(`${scheme} ${name}: ${sources[scheme][name]}`).toBe(`${scheme} ${name}: ${value}`)
    }
  })

  it("name the same tokens in both schemes", () => {
    expect(Object.keys(copies.dark)).toEqual(Object.keys(copies.light))
  })

  it("are plain values, which every phone's web view draws", () => {
    for (const value of [...Object.values(copies.light), ...Object.values(copies.dark)])
      expect(value).toMatch(/^#[0-9a-f]{6}$/)
  })
})

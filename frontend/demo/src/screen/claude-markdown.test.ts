import { describe, expect, it } from "vitest"

import { tableReply } from "../videos/launch"
import { itemBlock } from "./agent"
import { claudeReplyBlock, holdsTable } from "./claude-markdown"
import type { Block } from "./screen"

// What a block draws at `width`, row by row, as plain text.
const drawn = (block: Block, width: number): string[] =>
  block(width).map((line) =>
    line
      .map((part) => part.text)
      .join("")
      .trimEnd(),
  )

// Claude Code 2.1.332's own drawing of the launch demo's table reply, captured from its TUI in
// tmux at each width, from the reply's first row down to the table's end: boxed whole at 114,
// its cells wrapped to fit at 80, words cut to fit at 60, and listed, row by row, at 40.
const probed: Record<number, readonly string[]> = {
  114: [
    "● The drawer opens from the header on every page. I timed it on a throttled phone (4x CPU, Fast 4G), median of 20",
    "  opens, the first and the repeats:",
    "",
    "  ┌────────────────────┬──────────┬────────┬────────┬────────┬───────────────────┐",
    "  │       Route        │   Page   │ First  │ Repeat │   JS   │       Note        │",
    "  ├────────────────────┼──────────┼────────┼────────┼────────┼───────────────────┤",
    "  │ /                  │ Home     │ 182 ms │ 41 ms  │ 6.2 kB │ Prefetch on hover │",
    "  ├────────────────────┼──────────┼────────┼────────┼────────┼───────────────────┤",
    "  │ /products/[slug]   │ Product  │ 204 ms │ 44 ms  │ 6.2 kB │ Add to cart opens │",
    "  ├────────────────────┼──────────┼────────┼────────┼────────┼───────────────────┤",
    "  │ /categories/[slug] │ Category │ 176 ms │ 39 ms  │ 6.2 kB │ Same as home      │",
    "  ├────────────────────┼──────────┼────────┼────────┼────────┼───────────────────┤",
    "  │ /search            │ Search   │ 231 ms │ 52 ms  │ 6.2 kB │ Results re-render │",
    "  ├────────────────────┼──────────┼────────┼────────┼────────┼───────────────────┤",
    "  │ /checkout          │ Checkout │ n/a    │ n/a    │ 0 kB   │ Cart is the page  │",
    "  └────────────────────┴──────────┴────────┴────────┴────────┴───────────────────┘",
  ],
  80: [
    "● The drawer opens from the header on every page. I timed it on a throttled",
    "  phone (4x CPU, Fast 4G), median of 20 opens, the first and the repeats:",
    "",
    "  ┌────────────────────┬──────────┬───────┬────────┬───────┬────────────────┐",
    "  │       Route        │   Page   │ First │ Repeat │  JS   │      Note      │",
    "  ├────────────────────┼──────────┼───────┼────────┼───────┼────────────────┤",
    "  │ /                  │ Home     │ 182   │ 41 ms  │ 6.2   │ Prefetch on    │",
    "  │                    │          │ ms    │        │ kB    │ hover          │",
    "  ├────────────────────┼──────────┼───────┼────────┼───────┼────────────────┤",
    "  │ /products/[slug]   │ Product  │ 204   │ 44 ms  │ 6.2   │ Add to cart    │",
    "  │                    │          │ ms    │        │ kB    │ opens          │",
    "  ├────────────────────┼──────────┼───────┼────────┼───────┼────────────────┤",
    "  │ /categories/[slug] │ Category │ 176   │ 39 ms  │ 6.2   │ Same as home   │",
    "  │                    │          │ ms    │        │ kB    │                │",
    "  ├────────────────────┼──────────┼───────┼────────┼───────┼────────────────┤",
    "  │ /search            │ Search   │ 231   │ 52 ms  │ 6.2   │ Results        │",
    "  │                    │          │ ms    │        │ kB    │ re-render      │",
    "  ├────────────────────┼──────────┼───────┼────────┼───────┼────────────────┤",
    "  │ /checkout          │ Checkout │ n/a   │ n/a    │ 0 kB  │ Cart is the    │",
    "  │                    │          │       │        │       │ page           │",
    "  └────────────────────┴──────────┴───────┴────────┴───────┴────────────────┘",
  ],
  60: [
    "● The drawer opens from the header on every page. I timed it",
    "  on a throttled phone (4x CPU, Fast 4G), median of 20",
    "  opens, the first and the repeats:",
    "",
    "  ┌─────────┬─────────┬───────┬────────┬─────┬─────────┐",
    "  │  Route  │  Page   │ First │ Repeat │ JS  │  Note   │",
    "  ├─────────┼─────────┼───────┼────────┼─────┼─────────┤",
    "  │         │         │ 182   │        │ 6.2 │ Prefetc │",
    "  │ /       │ Home    │ ms    │ 41 ms  │  kB │ h on    │",
    "  │         │         │       │        │     │ hover   │",
    "  ├─────────┼─────────┼───────┼────────┼─────┼─────────┤",
    "  │ /produc │         │ 204   │        │ 6.2 │ Add to  │",
    "  │ ts/[slu │ Product │ ms    │ 44 ms  │  kB │ cart    │",
    "  │ g]      │         │       │        │     │ opens   │",
    "  ├─────────┼─────────┼───────┼────────┼─────┼─────────┤",
    "  │ /catego │ Categor │ 176   │        │ 6.2 │ Same as │",
    "  │ ries/[s │ y       │ ms    │ 39 ms  │  kB │  home   │",
    "  │ lug]    │         │       │        │     │         │",
    "  ├─────────┼─────────┼───────┼────────┼─────┼─────────┤",
    "  │         │         │ 231   │        │ 6.2 │ Results │",
    "  │ /search │ Search  │ ms    │ 52 ms  │  kB │  re-ren │",
    "  │         │         │       │        │     │ der     │",
    "  ├─────────┼─────────┼───────┼────────┼─────┼─────────┤",
    "  │ /checko │ Checkou │       │        │ 0   │ Cart is │",
    "  │ ut      │ t       │ n/a   │ n/a    │ kB  │  the    │",
    "  │         │         │       │        │     │ page    │",
    "  └─────────┴─────────┴───────┴────────┴─────┴─────────┘",
  ],
  40: [
    "● The drawer opens from the header on",
    "  every page. I timed it on a throttled",
    "  phone (4x CPU, Fast 4G), median of 20",
    "  opens, the first and the repeats:",
    "",
    "  Route: /",
    "  Page: Home",
    "  First: 182 ms",
    "  Repeat: 41 ms",
    "  JS: 6.2 kB",
    "  Note: Prefetch on hover",
    "  ────────────────────────────────────",
    "  Route: /products/[slug]",
    "  Page: Product",
    "  First: 204 ms",
    "  Repeat: 44 ms",
    "  JS: 6.2 kB",
    "  Note: Add to cart opens",
    "  ────────────────────────────────────",
    "  Route: /categories/[slug]",
    "  Page: Category",
    "  First: 176 ms",
    "  Repeat: 39 ms",
    "  JS: 6.2 kB",
    "  Note: Same as home",
    "  ────────────────────────────────────",
    "  Route: /search",
    "  Page: Search",
    "  First: 231 ms",
    "  Repeat: 52 ms",
    "  JS: 6.2 kB",
    "  Note: Results re-render",
    "  ────────────────────────────────────",
    "  Route: /checkout",
    "  Page: Checkout",
    "  First: n/a",
    "  Repeat: n/a",
    "  JS: 0 kB",
    "  Note: Cart is the page",
  ],
}

describe("Claude Code's drawing of a reply that holds a table", () => {
  it.each([114, 80, 60, 40])("draws it at %i columns as Claude Code does", (width) => {
    expect(drawn(claudeReplyBlock(tableReply), width)).toEqual(["", ...probed[width]!])
  })

  it("bolds the headers of the list it draws where even cut words can't fit the table", () => {
    const lines = claudeReplyBlock(tableReply)(40)
    const route = lines.find((line) => line.some((part) => part.text === "Route:"))!
    expect(route.find((part) => part.text === "Route:")!.style).toEqual(["bold"])
  })

  it("rules a table with no rows under its header, and boxes no table inside a fenced block", () => {
    expect(drawn(claudeReplyBlock("| Route | Page |\n| --- | --- |"), 114)).toEqual([
      "",
      "● ┌───────┬──────┐",
      "  │ Route │ Page │",
      "  ├───────┼──────┤",
      "  └───────┴──────┘",
    ])
    expect(holdsTable("```\n| a | b |\n| --- | --- |\n```")).toBe(false)
    expect(holdsTable("| a | b |\n| --- |")).toBe(false)
  })

  it("draws a Claude Code reply's table so, and any other reply, or harness's, as plain text", () => {
    const item = (text: string) =>
      ({
        id: "reply",
        at: 0,
        role: "assistant",
        kind: "text",
        text,
        truncated: false,
        tool: null,
        call: null,
        author: null,
        run: null,
        outcome: null,
        scripted: false,
        interrupted: false,
        ring: null,
      }) as const
    expect(holdsTable(tableReply)).toBe(true)
    expect(holdsTable("Done. | not a table |")).toBe(false)
    expect(drawn(itemBlock(item(tableReply), "claude"), 114)).toEqual(["", ...probed[114]!])
    expect(drawn(itemBlock(item(tableReply), "codex"), 114)).toContain(
      "| / | Home | 182 ms | 41 ms | 6.2 kB | Prefetch on hover |",
    )
    expect(drawn(itemBlock(item("All done."), "claude"), 114)).toEqual(["", "All done."])
  })
})

/* eslint-disable no-await-in-loop -- A scenario's steps run in order, each after the one before. */
import { writeFileSync } from "node:fs"
import { join } from "node:path"

import type { SliceChange } from "@novadeck/protocol"

import { setups } from "./agents/index.js"
import { describe, e2e, expect, gated, supported } from "./fixture.js"
import { answers, lacking, start } from "./scenarios.js"

// The live slice against each real harness: what it draws at its input shows as rows of its
// screen, whichever side of its box it draws on, and goes when it closes. With
// `NOVADECK_E2E_HARNESS=latest` this is what tells of a harness that moved what it draws.

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const rows = (change: SliceChange | undefined): string =>
  change?.slice?.rows.map((row) => row.map(({ text }) => text).join("")).join("\n") ?? ""

// The rows with their styles: a harness that marks its selected row by colour alone (opencode's
// menus) moves the mark with no change of text.
const styled = (change: SliceChange | undefined): string =>
  JSON.stringify(change?.slice?.rows ?? [])

// The row its mark is on: the one row styled unlike every other, or -1.
const markAt = (change: SliceChange | undefined): number => {
  const looks = (change?.slice?.rows ?? []).map((row) =>
    JSON.stringify(
      row.map(({ fg, bg, bold, inverse, underline }) => [fg, bg, bold, inverse, underline]),
    ),
  )
  return looks.findIndex((look) => looks.filter((other) => other === look).length === 1)
}

for (const setup of setups) {
  describe.skipIf(!supported)(`live slice of ${setup.name}`, () => {
    const it = e2e(setup)
    it("shows a menu and a command's view, and clears with them", async ({ e2e: run }) => {
      const view = setup.view ?? "/permissions"
      run.model.use(() => undefined)
      // A file for its @ menu to list: pi lists the project's files alone, none in an empty one.
      writeFileSync(join(run.sandbox.project, "notes.txt"), "notes\n")
      const t = await start(run, setup)
      const { terminals } = run.deck
      const keys = (data: string) => terminals.write({ terminalId: t.id, data }, "e2e")
      const seen: SliceChange[] = []
      const controller = new AbortController()
      const reading = (async () => {
        for await (const change of terminals.slice(t.id, controller.signal)) seen.push(change)
      })()
      const waits = async (met: (latest: SliceChange | undefined) => boolean, ms: number) => {
        for (let waited = 0; waited < ms; waited += 100) {
          if (met(seen.at(-1))) return true
          await sleep(100)
        }
        return met(seen.at(-1))
      }
      const until = async (what: string, met: (latest: SliceChange | undefined) => boolean) => {
        if (await waits(met, 15_000)) return
        throw new Error(`The slice never showed ${what}. Its screen:\n${await t.screen()}`)
      }
      // A look at the screen of its own, as a new reader that asks for the whole screen gets.
      const look = async (): Promise<SliceChange | undefined> => {
        const stop = new AbortController()
        try {
          for await (const change of terminals.slice(t.id, stop.signal, true)) return change
          return undefined
        } finally {
          stop.abort()
        }
      }
      // The screen at rest goes first: a menu is told against it.
      await sleep(500)
      keys("/")
      await until("the / menu", (latest) => latest?.slice?.reason === "menu")
      const menu = rows(seen.at(-1))
      const marked = styled(seen.at(-1))
      expect(menu).toMatch(/\/[a-z-]+/)
      expect(seen.at(-1)?.slice?.columns).toBe(terminals.get(t.id).cols)
      const moved = (latest: SliceChange | undefined) => styled(latest) !== marked
      keys("\x1b[B")
      // opencode 1.19.6 on macOS has twice drawn nothing for 15 s after a Down reached it with
      // its / menu open, and passed when run again (`e2e-opencode-macos-slice-mark-stuck` in
      // scripts/flakes/register.json, with what was ruled out). After 5 s without a move, a
      // look of the test's own first rules out a draw the slice missed; then a second Down
      // goes, and the log tells where the mark settled: two rows down, the first Down was taken
      // and never drawn; one row, it was lost (by opencode, or on its way there).
      if (!(await waits(moved, 5000))) {
        const told = seen.at(-1)
        const shown = await look()
        if (!shown) throw new Error("A look at the screen found no slice to read")
        if (styled(shown) !== styled(told))
          throw new Error(
            `A look at the screen found a change the slice hadn't told 5 s after the Down: a draw it missed, or one that came just then. It told\n${rows(told)}\nand the look shows\n${rows(shown)}`,
          )
        keys("\x1b[B")
        if (!(await waits(moved, 15_000))) {
          // Twice no draw (seen once, 12-10): a Backspace, which closes the menu, tells whether
          // opencode still takes keys and draws (stopped moving the mark alone) or neither (its
          // screen stalled, or its input).
          const stuck = await t.screen()
          keys("\x7f")
          const closes = await waits((latest) => latest?.slice === null, 10_000)
          // A look of its own, so that a draw the slice missed isn't taken for a stall.
          const after = closes ? undefined : await look()
          const then = closes
            ? "closed the menu"
            : after === undefined || after.slice === null
              ? "closed the menu, which the slice never told"
              : styled(after) === styled(seen.at(-1))
                ? "drew nothing for 10 s either, a look of the test's own agreeing"
                : "drew a change the slice never told"
          throw new Error(
            `The slice never showed the mark move, a second Down sent; a Backspace then ${then}. Its screen:\n${stuck}`,
          )
        }
        // Where the mark settles: a first Down drawn late may come a frame apart from the second.
        await sleep(500)
        // On stderr, which the job's log keeps for a test that passes, as it doesn't the console's.
        process.stderr.write(
          `${setup.name}: no draw 5 s after a Down in its / menu; a second Down moved the mark from row ${markAt(told)} to row ${markAt(seen.at(-1))}\n`,
        )
      }
      // Backspacing the key closes its menu on every harness; pi's Ctrl-U leaves it open.
      keys("\x7f")
      await until("the menu close", (latest) => latest?.slice === null)
      await sleep(300)
      keys(view)
      // Its rows name the command, with its `/` or without (pi's list `→ settings`).
      const named = (latest: SliceChange | undefined) => rows(latest).includes(view.slice(1))
      await until("the filtered menu", named)
      await sleep(300)
      keys("\r")
      await until("the command's view", (latest) => latest?.slice?.reason === "view")
      keys("\x1b")
      await until("the view close", (latest) => latest?.slice === null)
      await sleep(300)

      // As the chat does: the person's keys through `agents.keys`, Enter on its own.
      const pass = (data: string) => terminals.keys({ terminalId: t.id, keys: data })
      for (const key of view.slice(0, 5)) {
        pass(key)
        await sleep(90)
      }
      await until("the menu, by keys", named)
      pass("\x1b[B")
      await sleep(300)
      pass("\x1b[A")
      await sleep(300)
      pass("\x7f\x7f\x7f\x7f")
      await sleep(300)
      for (const key of view.slice(1, 5)) {
        pass(key)
        await sleep(90)
      }
      await sleep(400)
      pass("\r")
      // Antigravity completes the row into its box, and takes a second Enter to run it.
      for (let waited = 0; waited < 30; waited += 1) {
        if (seen.at(-1)?.slice?.reason === "view") break
        await sleep(100)
      }
      if (seen.at(-1)?.slice?.reason !== "view") pass("\r")
      await until("the view, by keys", (latest) => latest?.slice?.reason === "view")
      pass("\x1b")
      await until("the view close, by keys", (latest) => latest?.slice === null)
      await sleep(300)

      // A mention: the words before it go as they are, and the menu comes up behind them.
      pass("look at @")
      await until("the @ menu", (latest) => latest?.slice?.reason === "menu")
      pass("\x15")
      await until("the @ menu close", (latest) => latest?.slice === null)
      controller.abort()
      await reading
    })

    gated(it, lacking(setup, "approval"))(
      "leaves a dialog the chat answers to the chat",
      async ({ e2e: run }) => {
        const { approval } = setup
        run.model.use(answers("Make the file", (call) => approval!.request(call)))
        const t = await start(run, setup)
        const { terminals } = run.deck
        await t.submit("Make the file")
        await t.until(approval!.shows)
        for (let waited = 0; waited < 100; waited += 1) {
          if ((await t.detail()).requests.length > 0) break
          await sleep(100)
        }
        expect(() => terminals.keys({ terminalId: t.id, keys: "/" })).toThrow(/waits on the person/)
      },
    )
  })
}

/* eslint-disable no-await-in-loop -- A scenario's steps run in order, each after the one before. */
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { box as codexBox } from "@novadeck/harness-codex/box"
import { isEmpty } from "@novadeck/tui-input/box"

import { harnesses } from "../harnesses/registry.js"
import { imagePaste } from "../terminals/image-paste.js"
import { setups } from "./agents/index.js"
import { item, prompted } from "./chat-prompts.js"
import { describe, e2e, expect, gated, supported } from "./fixture.js"
import { picture } from "./pictures.js"
import { replies, lacking, own, start, through } from "./scenarios.js"

// The chat's images, the same for every harness (see messaging.e2e.ts for the rule on parity).
// Their own file, so the Windows quirks job runs them with a spaced uploads folder.

for (const setup of setups) {
  describe.skipIf(!supported)(setup.name, () => {
    const it = e2e(setup)

    // The chat's images: saved on the runner by `terminals.upload`, then pasted into the box
    // on their own before the words, each as the harness takes a pasted image file. A name with
    // a space makes the path one (the runner's folder may hold spaces too, on macOS and
    // Windows), which Codex and Antigravity take only quoted or escaped.
    for (const { what, images, words } of [
      {
        what: "an image with a space in its name",
        images: ["my shot.png"],
        words: "Read this one",
      },
      { what: "two images", images: ["one.png", "two shot.png"], words: "Compare these two" },
    ])
      gated(it, lacking(setup, "image"))(
        `gives its agent a prompt with ${what}, which the model receives with the words`,
        async ({ e2e: run }) => {
          run.model.use(replies(words, "Seen."))
          const t1 = await start(run, setup)
          const calls = run.model.mark()
          const mark = t1.mark()

          const settled = await prompted(
            t1,
            words,
            images.map((name) => ({ name, data: picture })),
          )
          await t1.until("Seen.")
          await settled()
          await through(t1, ["working", "settled"], { after: mark })

          const call = await run.model.waitFor(
            (each) =>
              !each.side &&
              each.turns.some((one) => one.role === "user" && one.text.includes(words)),
            { after: calls },
          )
          const user = call.turns.findLast((one) => one.role === "user" && one.text.includes(words))
          expect(
            user?.role === "user" ? (user.images ?? 0) : -1,
            "the images it passed to the model",
          ).toBe(images.length)
          // The record keeps each image's place in the words, or beside them.
          const record = await item(t1, "user", (text) => text.includes(words))
          if (setup.image!.inline)
            expect(record).toMatch(new RegExp(`\\[Image #?${images.length}\\]`))
        },
      )

    // The chat's images among the words: the words before one, the image, the words after, so
    // the model reads where each belongs. Claude Code and Codex show the placeholder at the
    // image's place themselves; Antigravity shows none, so the runner types it.
    for (const { what, images, words, at } of [
      {
        what: "an image among its words",
        images: ["one.png"],
        words: "See this:  and fix it",
        at: [10],
      },
      {
        what: "two images among its words, the last ending the text",
        images: ["one.png", "two shot.png"],
        words: "Compare  with  please ",
        at: [8, 15],
      },
      {
        what: "an image ahead of the words and another among them",
        images: ["one.png", "two.png"],
        words: "Look at  here",
        at: [0, 8],
      },
    ])
      gated(it, lacking(setup, "image"))(
        `gives its agent a prompt with ${what}, each where the person put it`,
        async ({ e2e: run }) => {
          run.model.use(replies(words.trim().split(/\s+/)[0]!, "Seen."))
          const t1 = await start(run, setup)
          const calls = run.model.mark()
          const mark = t1.mark()

          const settled = await prompted(
            t1,
            words,
            images.map((name) => ({ name, data: picture })),
            at,
          )
          await t1.until("Seen.")
          await settled()
          await through(t1, ["working", "settled"], { after: mark })

          // The words and the placeholders in the order they were put, as the model got them
          // and as the record keeps them, whichever harness's.
          const pieces = [...at, words.length].map((end, index) =>
            words.slice(index === 0 ? 0 : at[index - 1], end).trim(),
          )
          // Where the harness reads a paste as keys (Codex on Windows) a path after words is only
          // text, so the runner sends the images first, and the record holds them ahead.
          const held = !(setup.agent === "codex" && codexBox.pastesAsKeys?.() === true)
          const flat = (text: string) =>
            text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")
          const placed = new RegExp(
            held
              ? pieces.map(flat).join("\\s*\\[Image #?\\d+\\]\\s*")
              : `(?:\\s*\\[Image #?\\d+\\])+\\s*${flat(pieces.filter(Boolean).join(" "))}`,
          )
          const call = await run.model.waitFor(
            (each) =>
              !each.side && each.turns.some((one) => one.role === "user" && placed.test(one.text)),
            { after: calls },
          )
          const user = call.turns.findLast((one) => one.role === "user" && placed.test(one.text))
          expect(
            user?.role === "user" ? (user.images ?? 0) : -1,
            "the images it passed to the model",
          ).toBe(images.length)
          expect(await item(t1, "user", (text) => placed.test(text))).toMatch(placed)
        },
      )

    // Twenty lines of words, then the image, then words: every harness would show them as a
    // placeholder, which the box can't be checked against, so the image goes first as if it had
    // no place, and the prompt is sent all the same.
    gated(it, lacking(setup, "image"))(
      "sends a prompt whose words before an image are too long to paste whole, with the image ahead",
      async ({ e2e: run }) => {
        const before = Array.from({ length: 20 }, (_, i) => `line${i + 1}`).join("\n")
        run.model.use(replies("line1", "Seen."))
        const t1 = await start(run, setup)
        const calls = run.model.mark()
        const mark = t1.mark()
        const words = `${before}\nthen this: and that`
        const settled = await prompted(
          t1,
          words,
          [{ name: "one.png", data: picture }],
          [before.length + 11],
        )
        await t1.until("Seen.")
        await settled()
        await through(t1, ["working", "settled"], { after: mark })
        const call = await run.model.waitFor(
          (each) =>
            !each.side &&
            each.turns.some((one) => one.role === "user" && one.text.includes("line20")),
          { after: calls },
        )
        const user = call.turns.findLast(
          (one) => one.role === "user" && one.text.includes("line20"),
        )
        expect(user?.role === "user" ? (user.images ?? 0) : -1).toBe(1)
        expect(user?.text).toContain("line19\nline20")
      },
    )

    // A file pasted into the agent's own terminal, or dropped on it: the screen types its path as
    // a shell reads it as one word, then a space, in a bracketed paste of its own
    // (`pasteFiles` in libraries/terminal/src/view/paste.ts, whose `shellPath` `imagePaste`
    // mirrors). A folder and a name with spaces make it a path the harness must take escaped.
    gated(it, lacking(setup, "image"))(
      "takes as the image its escaped path, pasted into its terminal as a paste or drop of the file types it",
      async ({ e2e: run }) => {
        run.model.use(replies("Read this", "Seen."))
        const folder = join(run.sandbox.project, "dropped here")
        mkdirSync(folder, { recursive: true })
        const path = join(folder, "my shot.png")
        writeFileSync(path, picture)
        const t1 = await start(run, setup)
        const calls = run.model.mark()
        const type = (data: string) => run.deck.terminals.write({ terminalId: t1.id, data }, "e2e")

        // Codex on Windows reads a paste as keys, and a stall among them, as a loaded machine
        // makes, ends what it takes for a paste early: the path stays as typed words, for good
        // (seen on Windows CI, 2026-12-23, 0.179.0). A person would paste it again, as the runner
        // does for the chat's images (`pastedAgain`): only where the box holds the whole path as
        // words, it is emptied and the same paste written again, twice at most. The image must
        // show all the same, and the last try waits its time out, so a failure shows the screen.
        const profile = harnesses[setup.agent].box
        const keys = profile.pastesAsKeys?.() === true
        const squeezed = (text: string) => text.replace(/\s+/g, "")
        const inBox = async () => {
          const screen = await t1.screenText()
          return screen && profile.read(screen)
        }
        const paste = async (again: number): Promise<void> => {
          type(`\x1b[200~${imagePaste(path)} \x1b[201~`)
          if (!keys || again === 0) return void (await t1.until(setup.image!.shows))
          let since: number | undefined
          const attached = await t1.poll(async () => {
            if ((await t1.screen()).includes(setup.image!.shows)) return true
            const box = await inBox()
            if (!box || squeezed(box.text) !== squeezed(imagePaste(path))) since = undefined
            else since ??= Date.now()
            // Words that stay as they are for 3 s: Codex has taken them for typing.
            return since !== undefined && Date.now() - since >= 3000 ? false : undefined
          }, "its box to show the image")
          if (attached) return
          // Said in the log, so a redo that comes every run is seen rather than passing slower.
          console.warn(`${t1.id}: the image's path stayed as typed words; pasting it again`)
          type("\x15")
          await t1.poll(async () => {
            const box = await inBox()
            return box && isEmpty(box) ? true : undefined
          }, "its box to be emptied of the path")
          return paste(again - 1)
        }
        await paste(2)
        type("Read this")
        await t1.until("Read this")
        // As a person pauses before Enter: words that come at once read to Codex as a paste, and an
        // Enter within 120 ms of them is no submit (`PASTE_ENTER_SUPPRESS_WINDOW`), which from
        // 0.174.0 still holds once they are drawn (seen in CI, 2026-12-04).
        await new Promise((resolve) => setTimeout(resolve, 500))
        type("\r")
        await t1.until("Seen.")

        const call = await run.model.waitFor(
          (each) =>
            !each.side &&
            each.turns.some((one) => one.role === "user" && one.text.includes("Read this")),
          { after: calls },
        )
        const user = call.turns.findLast(
          (one) => one.role === "user" && one.text.includes("Read this"),
        )
        expect(user?.role === "user" ? (user.images ?? 0) : -1, "the image it passed").toBe(1)
      },
    )

    it(
      setup.image?.alone === false
        ? "refuses images with no words, writing nothing, where Enter would send none"
        : "sends images with no words",
      async ({ e2e: run }) => {
        run.model.use(own(() => ({ text: "Seen." })))
        const t1 = await start(run, setup)
        const image = [{ name: "shot.png", data: picture }]
        if (setup.image?.alone === false) {
          await expect(t1.prompt("", image)).rejects.toMatchObject({ code: "PROMPT_REFUSED" })
          expect(await t1.screen()).not.toContain("media attached")
          return
        }
        // Followed like any prompt: its receipt settles on the record item of its placeholders.
        const settled = await prompted(t1, "", image)
        await t1.until("Seen.")
        await settled()
      },
    )
  })
}

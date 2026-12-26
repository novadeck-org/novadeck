import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import { sideToggle } from "@novadeck/harness-codex/box"
import type { AgentDetail, AgentName, RequestAnswer } from "@novadeck/protocol"

import { harnesses } from "../harnesses/registry.js"
import type { Question } from "./agents/agent.js"
import { setups } from "./agents/index.js"
import { withScreen, type DeckTerminal } from "./deck.js"
import { describe, e2e, expect, gated, supported, type E2E } from "./fixture.js"
import { asked, text, type Rule } from "./model/script.js"
import type { FakeModel } from "./model/server.js"
import { picture } from "./pictures.js"
import {
  allowLabel,
  answers,
  deliveries,
  delivered,
  lacking,
  own,
  result,
  running,
  sends,
  sent,
  start,
  through,
  refuseLabel,
  withoutSandbox,
} from "./scenarios.js"

// Answering an agent's requests from the chat, through the dialog in its TUI, the same for
// every harness (see messaging.e2e.ts for the rule on parity): `agents.detail` shows each
// request's dialog as the harness's adapter read it from the screen, `agents.answer`
// presses its keys, and the model's next call says what the dialog took (dev-docs/backend-api.md,
// "agents.answer").

type Dialog = NonNullable<AgentDetail["requests"][number]["dialog"]>
type Choices = Extract<Dialog, { type: "choices" }>
type Form = Extract<Dialog, { type: "form" }>
type Questions = Extract<Dialog, { type: "questions" }>

/**
 * Waits until the terminal's first request shows a dialog of `type`, and returns it with the
 * request's ref. A dialog of another type, as raw while the harness runs its hooks before it
 * draws, is waited past; one that stays fails the wait, saying what showed.
 */
const dialogOf = async (
  terminal: DeckTerminal,
  type: Dialog["type"],
): Promise<{ ref: string; dialog: Dialog }> => {
  let seen = "nothing"
  try {
    return await terminal.poll(
      async () => {
        const [request] = (await terminal.detail()).requests
        seen = JSON.stringify(request?.dialog ?? null).slice(0, 600)
        return request?.dialog?.type === type
          ? { ref: request.ref, dialog: request.dialog }
          : undefined
      },
      `its request to show a ${type} dialog`,
      60_000,
    )
  } catch (error) {
    throw new Error(`${String(error)}\nLast dialog seen: ${seen}`, { cause: error })
  }
}

/** The id of the dialog an answer names. */
const idOf = ({ dialog }: { dialog: Dialog }): string =>
  dialog.type === "raw" || dialog.type === "newer" ? dialog.type : dialog.id

/** The dialog of `type`, or a failure showing what it was instead. */
const choices = ({ dialog }: { dialog: Dialog }): Choices => {
  if (dialog.type !== "choices") throw new Error(`Expected choices, got ${JSON.stringify(dialog)}`)
  return dialog
}
const questionsOf = ({ dialog }: { dialog: Dialog }): Questions => {
  if (dialog.type !== "questions")
    throw new Error(`Expected questions, got ${JSON.stringify(dialog)}`)
  return dialog
}

const formOf = ({ dialog }: { dialog: Dialog }): Form => {
  if (dialog.type !== "form") throw new Error(`Expected a form, got ${JSON.stringify(dialog)}`)
  return dialog
}

/** The option of the dialog whose label matches. */
const option = (dialog: Choices, label: RegExp, words: boolean | undefined = undefined) => {
  const found = dialog.options.find(
    (each) => label.test(each.label) && (words === undefined || (each.text !== null) === words),
  )
  if (!found) throw new Error(`No option ${label} in ${JSON.stringify(dialog)}`)
  return found
}

/** Waits until Novadeck lists no request waiting on the terminal's agent. */
const unrequested = (terminal: DeckTerminal) =>
  terminal.poll(
    async () => ((await terminal.detail()).requests.length === 0 ? true : undefined),
    "its request to be gone",
    30_000,
  )

/** The model's first call after `calls` whose latest tool result holds `words`. */
const resulting = (model: FakeModel, words: string, calls: number) =>
  model.waitFor((call) => result(call)?.includes(words) === true, { after: calls })

const colour: Question = {
  question: "Which color should the button be?",
  header: "Color",
  multiSelect: false,
  options: [
    { label: "Blue", description: "The house color." },
    { label: "Green", description: "Calmer." },
  ],
}
const size: Question = {
  question: "Which size should the button be?",
  header: "Size",
  multiSelect: false,
  options: [
    { label: "Small", description: "Compact." },
    { label: "Large", description: "Roomy." },
  ],
}
const features: Question = {
  question: "Which features should be enabled?",
  header: "Features",
  multiSelect: true,
  options: [
    { label: "Auth", description: "Login." },
    { label: "Billing", description: "Payments." },
    { label: "Search", description: "Full text." },
  ],
}

// A script far taller than any screen, whose first and last rows name what it writes, with
// what a script holds: blank lines, indents, tabs, quotes and more than ASCII.
const tallScript = [
  "cat <<'E' > tall.txt",
  ...Array.from({ length: 170 }, (_, n) =>
    n % 25 === 24 ? "" : `${n % 3 === 0 ? "    " : ""}("row ${n}", 'tall', "… more")\tend`,
  ),
  "E",
  "echo wrote the tall file",
].join("\n")

/** The model's ending of a turn once a tool's result came. */
const noted: Rule = own((call) => (result(call) !== undefined ? { text: "Noted." } : undefined))

/** The dialog stub a scenario puts in a harness's place: it reads nothing. */
const stubbed = <T>(agent: AgentName, dialogs: unknown, body: () => Promise<T>) => {
  const harness = harnesses[agent] as { dialogs?: unknown }
  const before = harness.dialogs
  harness.dialogs = dialogs
  return body().finally(() => {
    harness.dialogs = before
  })
}

for (const setup of setups) {
  describe.skipIf(!supported)(setup.name, () => {
    const it = e2e(setup)
    const { approval, asking, planning } = setup

    gated(it, lacking(setup, "approval"))(
      "answers a permission yes from the chat, and the tool runs",
      async ({ e2e: run }) => {
        run.model.use(
          answers("Make the file", (call) => approval!.request(call)),
          noted,
        )
        const t1 = await start(run, setup)

        await t1.prompt("Make the file")
        const request = await dialogOf(t1, "choices")
        const yes = option(choices(request), allowLabel(setup), false)
        await t1.answer(request.ref, { dialog: idOf(request), type: "choice", option: yes.id })

        await t1.until("Noted.")
        await unrequested(t1)
      },
    )

    gated(it, lacking(setup, "approval"))(
      "answers a permission no from the chat, which refuses the tool",
      async ({ e2e: run }) => {
        run.model.use(
          answers("Make the file", (call) => approval!.request(call)),
          noted,
        )
        const t1 = await start(run, setup)

        await t1.prompt("Make the file")
        const request = await dialogOf(t1, "choices")
        const no = option(choices(request), refuseLabel(setup))
        await t1.answer(request.ref, { dialog: idOf(request), type: "choice", option: no.id })

        await t1.until(approval!.denied)
        await unrequested(t1)
      },
    )

    gated(it, lacking(setup, "approval"))(
      "rings the agent at once for a message after a permission answered yes from the chat",
      async ({ e2e: run }) => {
        run.model.use(
          answers("Make the file", (call) => approval!.request(call)),
          sends("Tell moth the news", "moth", "The build is green."),
          own((call) => (sent(call, "moth") ? { text: "Told moth." } : undefined)),
          own((call) => (delivered(call, "fox") ? { text: "Got the news." } : undefined)),
          noted,
        )
        const t1 = await start(run, setup)
        const t2 = await start(run, setup)
        const from1 = t1.mark()
        const calls = run.model.mark()

        await t1.prompt("Make the file")
        const request = await dialogOf(t1, "choices")
        const yes = option(choices(request), allowLabel(setup), false)
        await t1.answer(request.ref, { dialog: idOf(request), type: "choice", option: yes.id })
        await t1.until("Noted.")
        // The answer's own keys left no draft: its turn ends Settled, not Drafting.
        const done = await through(t1, ["working", "settled"], { after: from1 })

        // So a message is rung from Settled, as any after a turn the person's prompt ran.
        await t2.submit("Tell moth the news")
        await through(t1, ["ringing", "working"], { after: done!.index })
        const rung = await run.model.waitFor((call) => delivered(call, "fox"), { after: calls })
        expect(deliveries(rung)).toEqual([{ from: "fox", text: "The build is green." }])
        await t1.until("Got the news.")
      },
    )

    gated(it, lacking(setup, "approval"))(
      "rings the agent for a message after a permission answered no from the chat",
      async ({ e2e: run }) => {
        run.model.use(
          answers("Make the file", (call) => approval!.request(call)),
          sends("Tell moth the news", "moth", "The build is green."),
          own((call) => (sent(call, "moth") ? { text: "Told moth." } : undefined)),
          own((call) => (delivered(call, "fox") ? { text: "Got the news." } : undefined)),
          noted,
        )
        const t1 = await start(run, setup)
        const t2 = await start(run, setup)
        const from1 = t1.mark()
        const calls = run.model.mark()

        await t1.prompt("Make the file")
        const request = await dialogOf(t1, "choices")
        const no = option(choices(request), refuseLabel(setup))
        // Codex's no is its Escape, which ends the turn with no Stop: Unknown, until the
        // screen shows its box empty.
        await t1.answer(request.ref, { dialog: idOf(request), type: "choice", option: no.id })
        await t1.until(approval!.denied)
        await unrequested(t1)

        // However the turn ended, the message is rung, not left waiting on its next prompt.
        await t2.submit("Tell moth the news")
        await through(t1, ["ringing", "working"], { after: from1 })
        const rung = await run.model.waitFor((call) => delivered(call, "fox"), { after: calls })
        expect(deliveries(rung)).toEqual([{ from: "fox", text: "The build is green." }])
        await t1.until("Got the news.")
      },
    )

    gated(it, lacking(setup, "approval"))(
      "answers a command taller than its screen from the chat, showing all of it",
      async ({ e2e: run }) => {
        run.model.use(
          answers("Make the file", (call) => running(approval!.request(call), tallScript)),
          noted,
        )
        const t1 = await start(run, setup)

        await t1.prompt("Make the file")
        const request = await dialogOf(t1, "choices")
        expect(choices(request).detail).toBe(tallScript)
        const yes = option(choices(request), allowLabel(setup), false)
        await t1.answer(request.ref, { dialog: idOf(request), type: "choice", option: yes.id })

        await t1.until("Noted.")
        await unrequested(t1)
      },
    )

    gated(it, lacking(setup, "approval"))(
      "refuses a command taller than its screen from the chat",
      async ({ e2e: run }) => {
        run.model.use(
          answers("Make the file", (call) => running(approval!.request(call), tallScript)),
          noted,
        )
        const t1 = await start(run, setup)

        await t1.prompt("Make the file")
        const request = await dialogOf(t1, "choices")
        const no = option(choices(request), refuseLabel(setup))
        await t1.answer(request.ref, { dialog: idOf(request), type: "choice", option: no.id })

        await t1.until(approval!.denied)
        await unrequested(t1)
      },
    )

    gated(it, lacking(setup, "approval"))(
      "answers a permission no with the person's words where its dialog takes them",
      async ({ e2e: run, skip }) => {
        run.model.use(
          answers("Make the file", (call) => approval!.request(call)),
          noted,
        )
        const t1 = await start(run, setup)
        const calls = run.model.mark()

        await t1.prompt("Make the file")
        const request = await dialogOf(t1, "choices")
        const dialog = choices(request)
        const telling = dialog.options.find(
          (each) => refuseLabel(setup).test(each.label) && each.text !== null,
        )
        if (!telling) return skip(`${setup.name}'s permission dialog has no no that takes words`)
        const words = "Use a different file name"
        await t1.answer(request.ref, {
          dialog: idOf(request),
          type: "choice",
          option: telling.id,
          text: words,
        })

        // The model hears them, as the tool's refusal or as the person's next prompt.
        await run.model.waitFor((call) => text(call).includes(words), { after: calls })
        await unrequested(t1)
      },
    )

    gated(it, lacking(setup, "approval"))(
      "keeps the person's keys out of the dialog it answers, and out of other terminals",
      async ({ e2e: run }) => {
        run.model.use(
          answers("Make the file", (call) => approval!.request(call)),
          noted,
        )
        const t1 = await start(run, setup)
        const t2 = await start(run, setup)
        const calls = run.model.mark()

        await t1.prompt("Make the file")
        const request = await dialogOf(t1, "choices")
        const yes = option(choices(request), allowLabel(setup), false)
        // The person types in both while it goes on: the keys before its hold reach the
        // dialog, which takes none of them, and those during it are dropped.
        const typing = { on: true }
        const typist = (async () => {
          while (typing.on) {
            t1.press("z")
            // eslint-disable-next-line no-await-in-loop -- A key every so often.
            await sleep(15)
          }
        })()
        t2.press("elsewhere")
        await t1.answer(request.ref, { dialog: idOf(request), type: "choice", option: yes.id })
        typing.on = false
        await typist

        await t1.until("Noted.")
        await t2.until("elsewhere")
        // Its prompt line only: the sandbox's folder, whose name is random, is on its
        // screen too, and may hold "zz" itself (seen in CI: /tmp/novadeck-e2e-k8fzz3).
        const prompt = (await t2.screen()).split("\n").filter((line) => line.includes("elsewhere"))
        expect(prompt.join("\n")).not.toContain("z")
        // What the dialog took was the answer alone: no result of the model's holds their keys.
        await sleep(1000)
        expect(
          run.model.calls
            .slice(calls)
            .filter((call) => withoutSandbox(result(call) ?? "", run.sandbox.root).includes("zz")),
        ).toEqual([])
        // Typed while the answer held their keys, they were dropped, not replayed into
        // what came next; typed once it was done, they arrive.
        await sleep(500)
        t1.press("qq")
        await t1.until(/(?:^|\n)\s*[❯›>┃]\s*qq\s*(?:\n|$)/)
      },
    )

    gated(it, lacking(setup, "approval"))(
      "falls back to the dialog's text, pressing nothing, where its adapter doesn't recognise it",
      async ({ e2e: run }) => {
        run.model.use(
          answers("Make the file", (call) => approval!.request(call)),
          noted,
        )
        const t1 = await start(run, setup)
        const calls = run.model.mark()

        await stubbed(setup.agent, { read: () => undefined }, async () => {
          await t1.prompt("Make the file")
          // The screen is still, and nothing reads: raw, with what the terminal shows.
          const request = await dialogOf(t1, "raw")
          expect(request.dialog).toMatchObject({ type: "raw", reason: "unrecognized" })
          const shown = request.dialog.type === "raw" ? request.dialog.text : ""
          expect(shown).toMatch(approval!.shows)

          // Answering it presses nothing: the dialog stays as it was.
          await expect(
            t1.answer(request.ref, { dialog: idOf(request), type: "choice", option: "1" }),
          ).rejects.toMatchObject({ code: "CONFLICT" })
          await sleep(1000)
          expect(await t1.screen()).toMatch(approval!.shows)
          expect(run.model.calls.slice(calls).filter((call) => result(call) !== undefined)).toEqual(
            [],
          )
        })

        // The person answers it in the terminal, as ever.
        t1.press(approval!.deny)
        await t1.until(approval!.denied)
        await unrequested(t1)
      },
    )

    gated(it, lacking(setup, "approval"))(
      "shows its dialog raw as unsupported where its harness has no adapter",
      async ({ e2e: run }) => {
        run.model.use(
          answers("Make the file", (call) => approval!.request(call)),
          noted,
        )
        const t1 = await start(run, setup)

        await stubbed(setup.agent, undefined, async () => {
          await t1.prompt("Make the file")
          const request = await dialogOf(t1, "raw")
          expect(request.dialog).toMatchObject({ type: "raw", reason: "unsupported" })
          await expect(
            t1.answer(request.ref, { dialog: idOf(request), type: "choice", option: "1" }),
          ).rejects.toMatchObject({ code: "CONFLICT" })
          expect(await t1.screen()).toMatch(approval!.shows)
        })

        t1.press(approval!.deny)
        await t1.until(approval!.denied)
      },
    )

    gated(it, lacking(setup, "questions"))(
      "answers a question by option from the chat",
      async ({ e2e: run }) => {
        run.model.use(
          answers("Ask me", (call) => asking!.questions(call, [colour])),
          noted,
        )
        const t1 = await start(run, setup)
        await asking!.enter?.(t1)
        const calls = run.model.mark()

        await t1.prompt("Ask me about the button")
        const request = await dialogOf(t1, "questions")
        const [question] = questionsOf(request).questions
        const green = question!.options.find(({ label }) => label === "Green")!
        await t1.answer(request.ref, {
          dialog: idOf(request),
          type: "questions",
          answers: [{ question: question!.id, options: [green.id] }],
        })

        const told = await resulting(run.model, "Green", calls)
        expect(result(told)).not.toContain("Blue")
        await t1.until("Noted.")
        await unrequested(t1)
      },
    )

    gated(it, lacking(setup, "questions", "multiSelect"))(
      "answers a question with several options from the chat",
      async ({ e2e: run }) => {
        run.model.use(
          answers("Ask me", (call) => asking!.questions(call, [features])),
          noted,
        )
        const t1 = await start(run, setup)
        await asking!.enter?.(t1)
        const calls = run.model.mark()

        await t1.prompt("Ask me about the features")
        const request = await dialogOf(t1, "questions")
        const [question] = questionsOf(request).questions
        expect(question!.multiSelect).toBe(true)
        const picked = question!.options
          .filter(({ label }) => label === "Auth" || label === "Search")
          .map(({ id }) => id)
        await t1.answer(request.ref, {
          dialog: idOf(request),
          type: "questions",
          answers: [{ question: question!.id, options: picked }],
        })

        const told = await resulting(run.model, "Auth", calls)
        expect(result(told)).toContain("Search")
        expect(result(told)).not.toContain("Billing")
        await t1.until("Noted.")
      },
    )

    // Narrow, as a chat beside others leaves its terminal: a harness's footer wraps there.
    for (const columns of [null, 52]) {
      gated(it, lacking(setup, "questions"))(
        `answers a question in the person's own words from the chat${columns ? ` on ${columns} columns` : ""}`,
        async ({ e2e: run }) => {
          run.model.use(
            answers("Ask me", (call) => asking!.questions(call, [colour])),
            noted,
          )
          const t1 = await start(run, setup)
          if (columns) t1.resize(columns, 40)
          await asking!.enter?.(t1)
          const calls = run.model.mark()

          await t1.prompt("Ask me about the button")
          const request = await dialogOf(t1, "questions")
          const [question] = questionsOf(request).questions
          expect(question!.text).toBe(true)
          const words = "Purple with sparkles"
          const answer: RequestAnswer = {
            dialog: idOf(request),
            type: "questions",
            answers: [{ question: question!.id, options: [], text: words }],
          }
          await t1.answer(request.ref, answer)

          await resulting(run.model, words, calls)
          await t1.until("Noted.")
          await unrequested(t1)
        },
      )
    }

    gated(it, lacking(setup, "questions"))(
      "sets a question aside to talk it over from the chat",
      async ({ e2e: run }) => {
        run.model.use(
          answers("Ask me", (call) => asking!.questions(call, [colour])),
          noted,
        )
        const t1 = await start(run, setup)
        await asking!.enter?.(t1)
        const calls = run.model.mark()

        await t1.prompt("Ask me about the button")
        const request = await dialogOf(t1, "questions")
        expect(questionsOf(request).chat).not.toBeNull()
        const words = "Before I choose, what do the colours cost?"
        await t1.answer(request.ref, { dialog: idOf(request), type: "chat", text: words })

        // The agent hears them, as the question's answer or as the person's next message.
        await run.model.waitFor((call) => text(call).includes(words), { after: calls })
        await unrequested(t1)
      },
    )

    gated(
      it,
      lacking(setup, "questions") ??
        (setup.agent === "agy" ? "its field takes the words with the answer" : undefined),
    )(
      "sets a question aside, then takes the next prompt from the chat's box",
      async ({ e2e: run }) => {
        run.model.use(
          answers("Ask me", (call) => asking!.questions(call, [colour])),
          noted,
        )
        const t1 = await start(run, setup)
        await asking!.enter?.(t1)
        const calls = run.model.mark()

        await t1.prompt("Ask me about the button")
        const request = await dialogOf(t1, "questions")
        expect(questionsOf(request).chat).toBe("prompt")
        await t1.answer(request.ref, { dialog: idOf(request), type: "chat" })
        await unrequested(t1)

        // The chat's box sends the person's words on their own, as any prompt.
        const words = "Before I choose, what do the colours cost?"
        await t1.prompt(words)
        await run.model.waitFor((call) => text(call).includes(words), { after: calls })
      },
    )

    gated(it, lacking(setup, "questions", "multiSelect"))(
      "answers two questions of one call from the chat, the first a multi-select",
      async ({ e2e: run }) => {
        run.model.use(
          answers("Ask me", (call) => asking!.questions(call, [features, colour])),
          noted,
        )
        const t1 = await start(run, setup)
        await asking!.enter?.(t1)
        const calls = run.model.mark()

        await t1.prompt("Ask me about the button")
        const request = await dialogOf(t1, "questions")
        const [many, one] = questionsOf(request).questions
        expect(many!.multiSelect).toBe(true)
        const id = (question: typeof many, label: string) =>
          question!.options.find((each) => each.label === label)!.id
        await t1.answer(request.ref, {
          dialog: idOf(request),
          type: "questions",
          answers: [
            { question: many!.id, options: [id(many, "Auth"), id(many, "Search")] },
            { question: one!.id, options: [id(one, "Green")] },
          ],
        })

        const told = await resulting(run.model, "Green", calls)
        expect(result(told)).toContain("Auth")
        expect(result(told)).toContain("Search")
        expect(result(told)).not.toContain("Billing")
        await t1.until("Noted.")
        await unrequested(t1)
      },
    )

    gated(it, lacking(setup, "questions"))(
      "sets two questions aside to talk them over from the chat",
      async ({ e2e: run }) => {
        // The second a multi-select where the harness has them.
        const second = asking?.multiSelect === true ? features : size
        run.model.use(
          answers("Ask me", (call) => asking!.questions(call, [colour, second])),
          noted,
        )
        const t1 = await start(run, setup)
        await asking!.enter?.(t1)
        const calls = run.model.mark()

        await t1.prompt("Ask me about the button")
        const request = await dialogOf(t1, "questions")
        expect(questionsOf(request).chat).not.toBeNull()
        const words = "Before I choose, what do the colours cost?"
        await t1.answer(request.ref, { dialog: idOf(request), type: "chat", text: words })

        await run.model.waitFor((call) => text(call).includes(words), { after: calls })
        await unrequested(t1)
      },
    )

    gated(
      it,
      lacking(setup, "questions", "multiSelect") ??
        (harnesses[setup.agent].messaging.questionEscape === "interrupts"
          ? "its Escape in a question ends the turn"
          : undefined),
    )(
      "keeps the request through an Escape that skips one of its questions, and sets the rest aside",
      async ({ e2e: run }) => {
        run.model.use(
          answers("Ask me", (call) => asking!.questions(call, [colour, features])),
          noted,
        )
        const t1 = await start(run, setup)
        await asking!.enter?.(t1)

        await t1.prompt("Ask me about the button")
        await dialogOf(t1, "questions")
        // The person's Escape skips the first question; the second still waits on them.
        t1.press("\x1b")
        await sleep(2000)
        expect((await t1.detail()).requests).toHaveLength(1)
        expect(t1.summary().activity?.state).toBe("working")
        // Its dialog is still read, and the chat sets the question left aside with words.
        const calls = run.model.mark()
        const request = await dialogOf(t1, "questions")
        const words = "Before I choose, what do the features cost?"
        await t1.answer(request.ref, { dialog: idOf(request), type: "chat", text: words })
        await run.model.waitFor((call) => text(call).includes(words), { after: calls })
        await unrequested(t1)
      },
    )

    // The chat's own Send while a question waits sets it aside and gives the words, in one
    // step (`agents.prompt` with `setAside`): Escape, then the words as a prompt, where Escape
    // ends the turn (Claude Code, Codex); the words as the answer of the question on screen,
    // through its Write-in, where Escape only skips it (Antigravity).
    for (const [shape, extra] of [
      ["one question", []],
      ["two questions", [size]],
    ] as const)
      gated(it, lacking(setup, "questions"))(
        `sends over ${shape} from the chat, setting it aside`,
        async ({ e2e: run }) => {
          const words = "Forget the button, tell me about the footer instead."
          run.model.use(
            own((call) => (text(call).includes(words) ? { text: "Heard you." } : undefined)),
            answers("Ask me", (call) => asking!.questions(call, [colour, ...extra])),
            noted,
          )
          const t1 = await start(run, setup)
          await asking!.enter?.(t1)

          await t1.prompt("Ask me about the button")
          const request = await dialogOf(t1, "questions")
          const calls = run.model.mark()
          const since = Date.now()
          const given = await t1.prompt(words, [], undefined, [request.ref])
          const took = Date.now() - since

          // The model's first call after the Send carries the words: no turn ran on before them.
          const heard = await run.model.waitFor((call) => !call.side, { after: calls })
          expect(text(heard)).toContain(words)
          await t1.until("Heard you.")
          await unrequested(t1)
          if (harnesses[setup.agent].messaging.questionEscape === "skips") {
            // The words are the question's answer, in the tool's own result: no prompt.
            expect(result(heard)).toContain(words)
            expect(given.tracked).toBe(false)
          } else {
            expect(result(heard)).toBeUndefined()
            expect(given.tracked).toBe(true)
          }
          console.info(`${setup.name}: sent over ${shape} in ${took} ms`)
        },
      )

    gated(it, lacking(setup, "questions"))(
      "still refuses a prompt or a Stop over a question without setting it aside",
      async ({ e2e: run }) => {
        run.model.use(
          answers("Ask me", (call) => asking!.questions(call, [colour])),
          noted,
        )
        const t1 = await start(run, setup)
        await asking!.enter?.(t1)

        await t1.prompt("Ask me about the button")
        const request = await dialogOf(t1, "questions")
        const calls = run.model.mark()
        const pending = { code: "CONFLICT", reason: "pending" }
        await expect(t1.prompt("Something else")).rejects.toMatchObject(pending)
        await expect(t1.interrupt()).rejects.toMatchObject(pending)
        // Nor does a Send or Stop that names another question than the one waiting.
        const other = "Aaaaaaaaaaaaaaaa"
        await expect(t1.prompt("Something else", [], undefined, [other])).rejects.toMatchObject(
          pending,
        )
        await expect(t1.interrupt([other])).rejects.toMatchObject(pending)
        // The question still waits, its dialog as it was, and the model heard nothing.
        await sleep(500)
        const [still] = (await t1.detail()).requests
        expect(still?.ref).toBe(request.ref)
        expect(still?.dialog?.type).toBe("questions")
        expect(run.model.calls.slice(calls).filter((call) => !call.side)).toHaveLength(0)
      },
    )

    gated(it, lacking(setup, "approval"))(
      "refuses to set a permission request aside, for a Send or a Stop",
      async ({ e2e: run }) => {
        run.model.use(
          answers("Make the file", (call) => approval!.request(call)),
          noted,
        )
        const t1 = await start(run, setup)

        await t1.prompt("Make the file")
        const request = await dialogOf(t1, "choices")
        const pending = { code: "CONFLICT", reason: "pending" }
        // Even named, an approval is no question to set aside.
        await expect(
          t1.prompt("Something else", [], undefined, [request.ref]),
        ).rejects.toMatchObject(pending)
        await expect(t1.interrupt([request.ref])).rejects.toMatchObject(pending)
        // Nothing was pressed: the approval still waits, as it showed.
        await sleep(500)
        expect((await t1.detail()).requests[0]?.ref).toBe(request.ref)
        expect(await t1.screen()).toMatch(approval!.shows)
        t1.press(approval!.deny)
        await t1.until(approval!.denied)
      },
    )

    gated(it, lacking(setup, "questions"))(
      "sends words with an image over a question where they go as a prompt, and refuses them where they go as its answer",
      async ({ e2e: run }) => {
        const words = "Look at this instead."
        run.model.use(
          own((call) => (text(call).includes(words) ? { text: "Heard you." } : undefined)),
          answers("Ask me", (call) => asking!.questions(call, [colour])),
          noted,
        )
        const t1 = await start(run, setup)
        await asking!.enter?.(t1)

        await t1.prompt("Ask me about the button")
        const request = await dialogOf(t1, "questions")
        const image = [{ name: "shot.png", data: picture }]
        if (harnesses[setup.agent].messaging.questionEscape === "skips") {
          await expect(t1.prompt(words, image, undefined, [request.ref])).rejects.toMatchObject({
            code: "CONFLICT",
            reason: "question-words-only",
          })
          // Nothing was pressed: the question still waits.
          await sleep(500)
          expect((await t1.detail()).requests[0]?.ref).toBe(request.ref)
          return
        }
        const calls = run.model.mark()
        await t1.prompt(words, image, undefined, [request.ref])
        // The turn's own call: Claude Code's side call that titles the session quotes the
        // words too, and may come for a later prompt as well (2.1.337's did, before the turn's).
        const heard = await run.model.waitFor((call) => !call.side && text(call).includes(words), {
          after: calls,
        })
        const turn = heard.turns.findLast(
          (each) => each.role === "user" && each.text.includes(words),
        )
        expect(turn?.role === "user" ? (turn.images ?? 0) : 0).toBeGreaterThan(0)
        await t1.until("Heard you.")
        await unrequested(t1)
      },
    )

    gated(it, lacking(setup, "plan"))("approves a plan from the chat", async ({ e2e: run }) => {
      planning!.seed?.(run.sandbox)
      run.model.use(...planning!.rules(run.sandbox, "Plan the button"))
      const t1 = await start(run, setup)
      await planning!.enter?.(t1)
      const calls = run.model.mark()

      await t1.prompt("Plan the button")
      const request = await dialogOf(t1, "choices")
      const dialog = choices(request)
      // The plan it asks about is the terminal's plan item, which the Inbox's sheet shows.
      await t1.poll(
        async () => {
          const item = run.deck.items
            .bar(t1.id)
            .find((each) => each.kind === "plan" && each.plan?.role === "root")
          const content = item && (await run.deck.items.load(item.id, false))
          return content?.state === "ready" &&
            content.content.kind === "plan" &&
            content.content.text.includes("Do the thing")
            ? true
            : undefined
        },
        "its plan on the terminal's bar",
        30_000,
      )
      const approve = dialog.options.find(
        (each) => /^(Yes|Approve)/.test(each.label) && each.text === null,
      )
      if (!approve) throw new Error(`No approval in ${JSON.stringify(dialog)}`)
      await t1.answer(request.ref, { dialog: idOf(request), type: "choice", option: approve.id })

      await run.model.waitFor((call) => planning!.approved.test(text(call)), { after: calls })
      await unrequested(t1)
      // Its record says so, or, in Codex's, that the next turn left plan mode.
      await t1.poll(
        async () => {
          const notes = (await t1.transcript()).flatMap(({ note }) => (note ? [note] : []))
          return (
            (setup.agent === "codex"
              ? notes.some((note) => note.type === "mode" && note.mode === "default")
              : notes.some((note) => note.type === "plan-approved")) || undefined
          )
        },
        "the plan's approval in its transcript",
        30_000,
      )
    })

    gated(it, lacking(setup, "plan"))(
      "rejects a plan with the person's feedback from the chat",
      async ({ e2e: run }) => {
        planning!.seed?.(run.sandbox)
        run.model.use(...planning!.rules(run.sandbox, "Plan the button"))
        const t1 = await start(run, setup)
        await planning!.enter?.(t1)
        const calls = run.model.mark()

        await t1.prompt("Plan the button")
        const request = await dialogOf(t1, "choices")
        const dialog = choices(request)
        const feedback = dialog.options.find((each) => each.text !== null)
        if (!feedback) throw new Error(`No option takes feedback in ${JSON.stringify(dialog)}`)
        const words = "Add a rollback step please"
        await t1.answer(request.ref, {
          dialog: idOf(request),
          type: "choice",
          option: feedback.id,
          text: words,
        })

        // The agent hears it, in the tool's result or as the person's next prompt, and the
        // plan wasn't approved.
        const heard = await run.model.waitFor((call) => text(call).includes(words), {
          after: calls,
        })
        expect(planning!.approved.test(text(heard))).toBe(false)
        await unrequested(t1)
      },
    )

    gated(it, lacking(setup, "forms"))(
      "accepts a form an MCP server asks for, with the person's values",
      async ({ e2e: run }) => {
        const server = join(run.sandbox.root, "mcp-elicit-server.mjs")
        copyFileSync(join(import.meta.dirname, "mcp-elicit-server.mjs"), server)
        setup.forms!.prepare(run.sandbox, server)
        run.model.use(
          answers("Ask now", (call) => setup.forms!.ask(call)),
          noted,
        )
        const t1 = await start(run, setup)
        const calls = run.model.mark()

        await t1.prompt("Ask now")
        const request = await dialogOf(t1, "form")
        const form = formOf(request)
        expect(form.message).toContain("Tell us about yourself")
        const ids = Object.fromEntries(form.fields.map((field) => [field.label, field]))
        expect(ids.Name?.kind).toBe("text")
        expect(ids.Name?.required).toBe(true)
        expect(ids.Age?.kind).toBe("number")
        expect(ids.Subscribe?.kind).toBe("boolean")
        expect(ids.Color?.kind).toBe("choice")
        await t1.answer(request.ref, {
          dialog: idOf(request),
          type: "form",
          action: "accept",
          values: {
            [ids.Name!.id]: "Ada",
            [ids.Age!.id]: 36,
            [ids.Subscribe!.id]: true,
            [ids.Color!.id]: "Green",
          },
        })

        // What the server received is what the model read back.
        const told = await resulting(run.model, "elicited", calls)
        const got = result(told)!
        expect(got).toContain('"action":"accept"')
        expect(got).toContain('"name":"Ada"')
        expect(got).toContain('"age":36')
        expect(got).toContain('"subscribe":true')
        expect(got).toContain('"color":"Green"')
        await t1.until("Noted.")
        await unrequested(t1)
      },
    )

    gated(it, lacking(setup, "forms"))(
      "declines a form an MCP server asks for",
      async ({ e2e: run }) => {
        const server = join(run.sandbox.root, "mcp-elicit-server.mjs")
        copyFileSync(join(import.meta.dirname, "mcp-elicit-server.mjs"), server)
        setup.forms!.prepare(run.sandbox, server)
        run.model.use(
          answers("Ask now", (call) => setup.forms!.ask(call)),
          noted,
        )
        const t1 = await start(run, setup)
        const calls = run.model.mark()

        await t1.prompt("Ask now")
        const request = await dialogOf(t1, "form")
        formOf(request)
        await t1.answer(request.ref, {
          dialog: idOf(request),
          type: "form",
          action: "decline",
          values: {},
        })

        const told = await resulting(run.model, "elicited", calls)
        expect(result(told)).toContain('"action":"decline"')
        await t1.until("Noted.")
        await unrequested(t1)
      },
    )

    gated(it, lacking(setup, "approval"))(
      "approves two identical queued commands from the chat in turn, each running once",
      async ({ e2e: run }) => {
        // The same call twice at once: the harness queues two identical dialogs.
        run.model.use(
          answers("Run it twice", (call) => {
            const [one] = approval!.request(call).calls ?? []
            return { calls: [one!, one!] }
          }),
          own((call) => {
            const results = call.turns.filter((turn) => turn.role === "tool")
            return results.length >= 2 ? { text: "Both ran." } : undefined
          }),
        )
        const t1 = await start(run, setup)
        await t1.prompt("Run it twice")

        const first = await dialogOf(t1, "choices")
        const yes = option(choices(first), allowLabel(setup), false)
        await t1.answer(first.ref, { dialog: idOf(first), type: "choice", option: yes.id })

        // The second one's dialog shows, for a request of its own or, where the harness
        // folds identical calls into one request, for the same.
        const second = await t1.poll(
          async () => {
            const [next] = (await t1.detail()).requests
            return next?.dialog?.type === "choices" && approval!.shows.test(await t1.screen())
              ? { ref: next.ref, dialog: next.dialog }
              : undefined
          },
          "the second request to show its dialog",
          60_000,
        )
        const again = option(choices(second), allowLabel(setup), false)
        await t1.answer(second.ref, { dialog: idOf(second), type: "choice", option: again.id })

        await t1.until("Both ran.")
        await unrequested(t1)
        // Each ran once: the model saw two results, no more.
        const last = run.model.calls.findLast((call) => !call.side)!
        expect(last.turns.filter((turn) => turn.role === "tool")).toHaveLength(2)
      },
    )
  })
}

// Codex's async question (`request_user_input_async`) asks without stopping the turn; only
// Codex has such a tool (Claude Code's and Antigravity's questions stop the turn, and are
// answered above), and the tool inventory guard fails on any harness that offers a new
// one. While the turn runs it is answered through Codex's picker; once the turn has ended,
// Codex has dropped it, and the answer goes as the plain prompt Codex itself sends then.
const codexSetup = setups.find(({ agent }) => agent === "codex")
describe.skipIf(!supported || !codexSetup)("Codex's async question", () => {
  const it = e2e(codexSetup!)

  /** Answers, saying what the screen showed should the answer fail. */
  const answering = async (terminal: DeckTerminal, ref: string, answer: RequestAnswer) => {
    try {
      await terminal.answer(ref, answer)
    } catch (error) {
      throw new Error(`${String(error)}\nIts screen:\n${await terminal.screen()}`, { cause: error })
    }
  }
  const asking = {
    questions: [{ title: "Which color should the button be?", options: ["Blue", "Green"] }],
  }

  const twoAsked = {
    questions: [...asking.questions, { title: "What should its label say?" }],
  }

  /** The model asks on "Ask me about the button", holding the turn `holdMs` after. */
  const rules = (holdMs: number, input: typeof twoAsked = asking): Rule[] => [
    own((call) =>
      asked(call, "Ask me about the button") && call.turns.at(-1)?.role === "user"
        ? { calls: [{ name: "request_user_input_async", input }] }
        : undefined,
    ),
    own(async (call) => {
      if (!/accepted/.test(result(call) ?? "")) return undefined
      await sleep(holdMs)
      return { text: "Finished the request." }
    }),
    own((call) => {
      const last = call.turns.at(-1)
      if (last?.role !== "user") return undefined
      if (/question_reply[\s\S]*"answer":"Large"/.test(last.text)) return { text: "Labelled." }
      if (/question_reply[\s\S]*"answer":"Green"/.test(last.text)) return { text: "Going green." }
      if (last.text.includes("> Which color should the button be?\n\nPurple"))
        return { text: "Going purple." }
      return undefined
    }),
  ]

  it("answers it from the chat while the turn runs, through Codex's picker", async ({
    e2e: run,
  }) => {
    run.model.use(...rules(30_000))
    const t1 = await start(run, codexSetup!)
    await t1.prompt("Ask me about the button")
    const request = await dialogOf(t1, "questions")
    const [question] = questionsOf(request).questions
    const green = question!.options.find(({ label }) => label === "Green")!
    await answering(t1, request.ref, {
      dialog: idOf(request),
      type: "questions",
      answers: [{ question: question!.id, options: [green.id] }],
    })
    await t1.until("Going green.", 60_000)
    await unrequested(t1)
  })

  it("answers several questions of one call from the chat, an option and words", async ({
    e2e: run,
  }) => {
    run.model.use(...rules(30_000, twoAsked))
    const t1 = await start(run, codexSetup!)
    await t1.prompt("Ask me about the button")
    const request = await dialogOf(t1, "questions")
    const [color, label] = questionsOf(request).questions
    expect(label!.question).toBe("What should its label say?")
    const blue = color!.options.find(({ label: name }) => name === "Blue")!
    await answering(t1, request.ref, {
      dialog: idOf(request),
      type: "questions",
      answers: [
        { question: color!.id, options: [blue.id] },
        { question: label!.id, options: [], text: "Large" },
      ],
    })
    await t1.until("Labelled.", 60_000)
    await unrequested(t1)
    // Both answers went in as Codex's replies, not as prompts after the turn.
    const replies = run.model.calls
      .flatMap((call) => call.turns)
      .filter((turn) => turn.role === "user" && turn.text.includes("question_reply"))
      .map((turn) => turn.text)
      .join("\n")
    expect(replies).toContain('"answer":"Blue"')
    expect(replies).toContain('"answer":"Large"')
  })

  it("keeps it answerable once the turn ends, answering with Codex's own prompt", async ({
    e2e: run,
  }) => {
    run.model.use(...rules(0))
    const t1 = await start(run, codexSetup!)
    await t1.prompt("Ask me about the button")
    await t1.until("Finished the request.", 30_000)
    const request = await dialogOf(t1, "questions")
    const [question] = questionsOf(request).questions
    // Its Stop's hook may come a moment after its last words show.
    await t1.poll(
      async () => ((await t1.detail()).activity?.state === "idle" ? true : undefined),
      "its turn to end",
      30_000,
    )
    await answering(t1, request.ref, {
      dialog: idOf(request),
      type: "questions",
      answers: [{ question: question!.id, options: [], text: "Purple" }],
    })
    await t1.until("Going purple.", 60_000)
    await unrequested(t1)
  })

  /** Longer than a question may take to show once its hook starts, as a person reads it. */
  const shownMs = 1_500

  /** Codex runs a command, asks `input`, and runs another, all in one call. */
  const between = (input: typeof twoAsked): Rule[] => {
    const wait = (seconds: number) => ({
      name: "exec_command",
      input: { cmd: `sleep ${seconds}`, yield_time_ms: 30_000 },
    })
    return [
      own((call) =>
        asked(call, "Ask me about the button") && call.turns.at(-1)?.role === "user"
          ? { calls: [wait(5), { name: "request_user_input_async", input }, wait(9)] }
          : undefined,
      ),
      own(async (call) => {
        if (!call.turns.some(({ role }) => role === "tool")) return undefined
        await sleep(12_000)
        return { text: "Finished the request." }
      }),
    ]
  }

  /** Waits for the agent's requests to be gone while its turn still runs, not at its end. */
  const settledMidTurn = async (terminal: DeckTerminal) => {
    await unrequested(terminal)
    expect((await terminal.detail()).activity?.state).toBe("working")
  }

  it("settles it by the Enter of the message that came after it, past a command and an earlier message", async ({
    e2e: run,
  }) => {
    run.model.use(...between(asking))
    const t1 = await start(run, codexSetup!)
    await t1.prompt("Ask me about the button")
    await t1.until("Running sleep 5", 30_000)
    await t1.submit("/ps")
    await t1.submit("Use the small one")
    await t1.until("Running sleep 9", 30_000)
    await dialogOf(t1, "questions")
    await sleep(shownMs)
    await t1.submit("Green please")
    await settledMidTurn(t1)
  })

  it("settles the rest by a message sent after one was answered in Codex's picker", async ({
    e2e: run,
  }) => {
    run.model.use(...between(twoAsked))
    const t1 = await start(run, codexSetup!)
    await t1.prompt("Ask me about the button")
    await t1.until("Running sleep 9", 30_000)
    await sleep(shownMs)
    t1.press("\x1b[1;2D")
    await t1.until("1 of 2", 10_000)
    t1.press("2")
    await t1.until(/↳ > Which color/, 10_000)
    await t1.escape()
    await t1.submit("The rest is up to you")
    await settledMidTurn(t1)
  })

  // A message typed while the turn runs: Codex drops the questions asked before its Enter,
  // answered by it or not, and keeps one asked after, though its hook comes only later.
  it("lets the person's message into the running turn settle those asked before it, and no later one", async ({
    e2e: run,
  }) => {
    const [question] = asking.questions
    const later = { questions: [{ title: "Which shape should it be?", options: ["Round"] }] }
    run.model.use(
      own((call) =>
        asked(call, "Ask me about the button") && call.turns.at(-1)?.role === "user"
          ? { calls: [{ name: "request_user_input_async", input: asking }] }
          : undefined,
      ),
      own((call) =>
        call.turns.filter(({ role }) => role === "tool").length === 1
          ? {
              calls: [
                { name: "exec_command", input: { cmd: "sleep 8", yield_time_ms: 30_000 } },
                { name: "request_user_input_async", input: later },
              ],
            }
          : undefined,
      ),
      own(async (call) => {
        if (call.turns.at(-1)?.role !== "user" || !call.turns.some(({ role }) => role === "tool"))
          return undefined
        if (/question_reply[\s\S]*"answer":"Round"/.test(call.turns.at(-1)!.text))
          return { text: "Going round." }
        await sleep(15_000)
        return { text: "Finished the request." }
      }),
    )
    const t1 = await start(run, codexSetup!)
    await t1.prompt("Ask me about the button")
    await t1.until("Running sleep 8", 30_000)
    expect((await t1.detail()).requests.map(({ subject }) => subject)).toEqual([question!.title])
    await sleep(shownMs)
    await t1.submit("Green please")
    // Only the later one is left, and the chat answers it, as its panel shows it alone.
    await t1.poll(
      async () => {
        const subjects = (await t1.detail()).requests.map(({ subject }) => subject)
        return subjects.join() === later.questions[0]!.title ? true : undefined
      },
      "only the later question to be left",
      30_000,
    )
    const request = await dialogOf(t1, "questions")
    const [shape] = questionsOf(request).questions
    await answering(t1, request.ref, {
      dialog: idOf(request),
      type: "questions",
      answers: [{ question: shape!.id, options: [shape!.options[0]!.id] }],
    })
    await t1.until("Going round.", 60_000)
    await unrequested(t1)
  })

  it("lets the person's own prompt after the turn settle it, as Codex dropped it", async ({
    e2e: run,
  }) => {
    run.model.use(
      ...rules(0),
      own((call) => (asked(call, "Never mind") ? { text: "OK." } : undefined)),
    )
    const t1 = await start(run, codexSetup!)
    await t1.prompt("Ask me about the button")
    await t1.until("Finished the request.", 30_000)
    await dialogOf(t1, "questions")
    await t1.prompt("Never mind")
    await t1.until("OK.", 30_000)
    await unrequested(t1)
  })
})

// Claude Code's fullscreen renderer (`"tui": "fullscreen"`) keeps a dialog that comes while
// the person has its transcript scrolled up out of sight, under a "Waiting for your answer
// (ctrl+End) ↓" pill (`probes/fullscreen-scrolled.e2e.ts`). Codex hides one under its `/diff`
// pager instead (below); Antigravity draws its dialogs over its views. A question reads from what its hook asked, and the
// answer scrolls it into view first, leaving the screen alone until then.
const claudeSetup = setups.find(({ agent }) => agent === "claude")
describe.skipIf(!supported || !claudeSetup)("Claude Code's fullscreen view scrolled up", () => {
  const it = e2e(claudeSetup!)

  it("answers a question held below the view, scrolling it in only to answer", async ({
    e2e: run,
  }) => {
    const settings = join(run.sandbox.home, ".claude", "settings.json")
    writeFileSync(
      settings,
      JSON.stringify({ ...JSON.parse(readFileSync(settings, "utf8")), tui: "fullscreen" }),
    )
    const tall = Array.from({ length: 120 }, (_, n) => `Line ${n + 1}: as it stands.`).join("\n\n")
    let waited = false
    run.model.use(
      // A wait after the reply, for the test to scroll up before the question comes.
      answers("Show the plan", () => ({
        text: tall,
        calls: [{ name: "Bash", input: { command: "sleep 8", description: "Wait" } }],
      })),
      own((call) => {
        if (result(call) === undefined || waited) return undefined
        waited = true
        return { calls: [{ name: "AskUserQuestion", input: { questions: [colour] } }] }
      }),
      noted,
    )
    const t1 = await start(run, claudeSetup!)
    t1.resize(120, 33)
    await sleep(800)
    await t1.submit("Show the plan")
    await t1.until(/Line 120:/, 30_000)
    await sleep(800)
    t1.press("\x1b[5~")
    await sleep(300)
    t1.press("\x1b[5~")

    const request = await dialogOf(t1, "questions")
    const dialog = questionsOf(request)
    expect(dialog.questions[0]!.options.map(({ label }) => label)).toEqual(["Blue", "Green"])
    // Read without moving the person's view.
    expect(await t1.screen()).toContain("Waiting for your answer")
    const calls = run.model.calls.length
    await t1.answer(request.ref, {
      dialog: idOf(request),
      type: "questions",
      answers: [
        { question: dialog.questions[0]!.id, options: [dialog.questions[0]!.options[1]!.id] },
      ],
    })
    await resulting(run.model, "Green", calls)
    await unrequested(t1)
  })

  // A permission's options exist only on screen, so it can't be read from the pill. With no
  // window looking at the terminal, Novadeck scrolls it into view itself (Ctrl+End).
  const permissionBelowView = async (run: E2E) => {
    const settings = join(run.sandbox.home, ".claude", "settings.json")
    writeFileSync(
      settings,
      JSON.stringify({ ...JSON.parse(readFileSync(settings, "utf8")), tui: "fullscreen" }),
    )
    const tall = Array.from({ length: 120 }, (_, n) => `Line ${n + 1}: as it stands.`).join("\n\n")
    let waited = false
    run.model.use(
      answers("Show the plan", () => ({
        text: tall,
        calls: [{ name: "Bash", input: { command: "sleep 8", description: "Wait" } }],
      })),
      own((call) => {
        if (result(call) === undefined || waited) return undefined
        waited = true
        return {
          calls: [
            {
              name: "Bash",
              input: { command: "touch made-by-probe.txt", description: "Make a file" },
            },
          ],
        }
      }),
      noted,
    )
    const t1 = await start(run, claudeSetup!)
    t1.resize(120, 33)
    await sleep(800)
    await t1.submit("Show the plan")
    await t1.until(/Line 120:/, 30_000)
    await sleep(800)
    t1.press("\x1b[5~")
    await sleep(300)
    t1.press("\x1b[5~")
    return t1
  }

  it("scrolls a permission held below the view into view by itself, for a terminal nobody looks at", async ({
    e2e: run,
  }) => {
    const t1 = await permissionBelowView(run)
    const request = await dialogOf(t1, "choices")
    expect(choices(request).detail).toContain("touch made-by-probe.txt")
    const calls = run.model.calls.length
    const yes = option(choices(request), /^Yes/, false)
    await t1.answer(request.ref, { dialog: idOf(request), type: "choice", option: yes.id })
    await run.model.waitFor((call) => result(call) !== undefined, { after: calls })
    await unrequested(t1)
  })

  it("leaves a permission held below the view alone while a window has the terminal in sight", async ({
    e2e: run,
  }) => {
    const t1 = await permissionBelowView(run)
    run.deck.seen.report("e2e", [t1.id])
    // Raw, once the screen has been still: the pill stays, and nothing scrolled the dialog in.
    await dialogOf(t1, "raw")
    await sleep(2_000)
    expect((await t1.detail()).requests[0]?.dialog?.type).toBe("raw")
    expect(await t1.screen()).toContain("Waiting for your answer")
  })
})

// Codex's `/diff` pager takes the whole screen, and an approval asked while it is open is drawn
// under it, with nothing on screen to say so; `q` closes the pager and shows the dialog, and
// Escape would answer it (`probes/codex-hidden-dialog.e2e.ts`). With no window looking at the
// terminal, Novadeck presses `q` itself. Claude Code's and Antigravity's dialogs need no such
// key: Antigravity draws them over its own views. From 0.174.0 `/diff` opens a "Diff" tab in its
// sidebar beside the conversation instead, and an approval then takes the whole screen, nothing
// over it, so it answers with no key pressed (probed 0.174.0, 2026-12-04).
describe.skipIf(!supported || !codexSetup)("Codex's /diff pager over an approval", () => {
  const it = e2e(codexSetup!)

  it("closes the pager by itself for a terminal nobody looks at, and the approval answers", async ({
    e2e: run,
  }) => {
    let waited = false
    run.model.use(
      // A wait after the first call, for the pager to be opened before the approval is asked.
      answers("Run the thing", () => ({
        calls: [
          { name: "exec_command", input: { cmd: "sleep 8; echo slept", yield_time_ms: 30_000 } },
        ],
      })),
      own((call) => {
        if (result(call) === undefined || waited) return undefined
        waited = true
        return {
          calls: [
            {
              name: "exec_command",
              input: {
                cmd: "echo approved > probe-out.txt",
                sandbox_permissions: "require_escalated",
                justification: "Echo outside the sandbox",
              },
            },
          ],
        }
      }),
      noted,
    )
    const t1 = await start(run, codexSetup!)
    await t1.prompt("Run the thing")
    await sleep(3_000)
    await t1.submit("/diff")
    await t1.until(/q close|(?:^|│) Diff\s+×/m, 20_000)

    const request = await dialogOf(t1, "choices")
    expect(choices(request).detail).toContain("echo approved > probe-out.txt")
    const calls = run.model.calls.length
    const yes = option(choices(request), /^Yes, proceed/, false)
    // With its screen where it fails: one macOS run lost the dialog here (CI run 45668938761) and
    // left no screen to tell where the pager or the dialog was.
    await t1
      .answer(request.ref, { dialog: idOf(request), type: "choice", option: yes.id })
      .catch(async (error: unknown) => {
        throw await withScreen(error, t1.screen)
      })
    await run.model.waitFor((call) => result(call) !== undefined, { after: calls })
    await unrequested(t1)
  })
})

// A `/side` conversation in focus holds the root's approval out of view: from 0.171.0, on a
// screen of 100 columns or more, the root's pane beside it goes on showing the turn at work and
// nothing says an approval waits; on a narrower screen, and in 0.170.0, the side takes the whole
// screen, its footer saying "main needs approval". Ctrl-/ moves the focus to the root, which
// shows the approval, and does nothing while it shows (`probes/codex-side-dialog.e2e.ts`). With
// no window looking at the terminal, Novadeck presses it itself, and reads the approval in the
// root's pane alone. Claude Code's and Antigravity's `/btw` asides hold no dialog out of view.
// From 0.178.0 a `/side` opened while a command of the turn runs fails ("Failed to start side
// conversation: The server did not confirm the requested fork permissions or directories.", the
// same with no shim and no roots), so the side is opened between turns, left with Ctrl-/ for the
// root's prompt, and gone back to while its command runs: the approval comes as it did, with the
// side in focus (probed 2026-12-17, 0.178.0, `permissionSideAgain` in that probe).
describe.skipIf(!supported || !codexSetup)("Codex's /side conversation over an approval", () => {
  const it = e2e(codexSetup!)

  it("brings the root's approval into view for a terminal nobody looks at, and it answers", async ({
    e2e: run,
  }) => {
    let waited = false
    run.model.use(
      answers("Warm up", () => ({ text: "Warmed up." })),
      // A wait after the first call, for the focus to be back on the side before the approval.
      answers("Run the thing", () => ({
        calls: [
          { name: "exec_command", input: { cmd: "sleep 8; echo slept", yield_time_ms: 30_000 } },
        ],
      })),
      own((call) => {
        if (result(call) === undefined || waited) return undefined
        waited = true
        return {
          calls: [
            {
              name: "exec_command",
              input: {
                cmd: "echo approved > probe-out.txt",
                sandbox_permissions: "require_escalated",
                justification: "Echo outside the sandbox",
              },
            },
          ],
        }
      }),
      noted,
    )
    const t1 = await start(run, codexSetup!)
    // `/side` waits for the conversation to have started.
    await t1.submit("Warm up")
    await t1.until("Warmed up.")
    await t1.submit("/side")
    await t1.until(/Side from main thread|│ Side chat\s+×/, 20_000)
    t1.press(sideToggle())
    await t1.until("for side", 10_000)
    await t1.prompt("Run the thing")
    await sleep(2_000)
    t1.press(sideToggle())

    const request = await dialogOf(t1, "choices")
    expect(choices(request).detail).toContain("echo approved > probe-out.txt")
    const calls = run.model.calls.length
    const yes = option(choices(request), /^Yes, proceed/, false)
    await t1.answer(request.ref, { dialog: idOf(request), type: "choice", option: yes.id })
    await run.model.waitFor((call) => result(call) !== undefined, { after: calls })
    await unrequested(t1)
  })
})

// opencode's read of a file outside the project asks `external_directory`, and the read's own
// row above the dialog turns a braille spinner for as long as the dialog waits (probed 1.19.6,
// 2026-12-05): the screen never holds still, yet the dialog answers.
const opencodeSetup = setups.find(({ agent }) => agent === "opencode")
describe.skipIf(!supported || !opencodeSetup)("opencode's spinner over a permission", () => {
  const it = e2e(opencodeSetup!)

  it("answers the permission from the chat while the tool's row spins", async ({ e2e: run }) => {
    // Outside the home too, where opencode would write the folder as `~`.
    const elsewhere = join(run.sandbox.root, "elsewhere")
    mkdirSync(elsewhere)
    const outside = join(elsewhere, "outside.txt")
    writeFileSync(outside, "outside-line\n")
    run.model.use(
      answers("Read the outside file", () => ({
        calls: [{ name: "read", input: { filePath: outside } }],
      })),
      noted,
    )
    const t1 = await start(run, opencodeSetup!)
    await t1.prompt("Read the outside file")

    const request = await dialogOf(t1, "choices")
    expect(choices(request).title).toMatch(/^Access external directory /)
    const yes = option(choices(request), /^Allow once$/, false)
    await t1.answer(request.ref, { dialog: idOf(request), type: "choice", option: yes.id })
    await t1.until("Noted.")
    await unrequested(t1)
  })
})

// opencode wraps a long path in its permission dialog (probed 2026-12-06, 1.19.6): the subject onto
// rows indented under it, each pattern at its own indent, and its inline view shows only the
// patterns' first rows, where ctrl+f brings up the fullscreen view that shows them whole. On
// macOS the sandbox's temp folder alone wraps the subject (E2E run 47633051049); these wrap it
// on every platform.
describe.skipIf(!supported || !opencodeSetup)("opencode's long paths", () => {
  const it = e2e(opencodeSetup!)

  for (const { name, choice, folders } of [
    {
      name: "answers Allow always for a folder whose path wraps",
      choice: /^Allow always$/,
      folders: [
        "a-folder-with-a-rather-long-name-that-goes-on",
        "and another one with spaces in it",
        "elsewhere",
      ],
      windows: true,
    },
    {
      name: "answers in the fullscreen view a folder whose patterns the inline view cuts",
      choice: /^Allow once$/,
      folders: ["x".repeat(60), "y".repeat(70), "z ".repeat(30) + "z", "w".repeat(40)],
      // Some 340 characters, past the 260 a Windows path keeps to without long paths turned on.
      windows: false,
    },
  ].filter(({ windows }) => windows || process.platform !== "win32"))
    it(name, async ({ e2e: run }) => {
      const elsewhere = join(run.sandbox.root, ...folders)
      mkdirSync(elsewhere, { recursive: true })
      const outside = join(elsewhere, "outside.txt")
      writeFileSync(outside, "outside-line\n")
      run.model.use(
        answers("Read the outside file", () => ({
          calls: [{ name: "read", input: { filePath: outside } }],
        })),
        noted,
      )
      const t1 = await start(run, opencodeSetup!)
      await t1.prompt("Read the outside file")

      const request = await dialogOf(t1, "choices")
      expect(choices(request).title).toBe(`Access external directory ${elsewhere}`)
      const yes = option(choices(request), choice, false)
      await t1.answer(request.ref, { dialog: idOf(request), type: "choice", option: yes.id })
      await t1.until("Noted.")
      await unrequested(t1)
    })
})

// Wider than 120 columns opencode shows its sidebar beside the chat, its words on the dialog's rows
// too, past a gap (probed 2026-12-06, 1.19.6, at 140, 160 and 200 columns): its dialogs answer
// from the chat all the same.
describe.skipIf(!supported || !opencodeSetup)("opencode beside its sidebar", () => {
  const it = e2e(opencodeSetup!)

  it("answers a command's permission from the chat at 160 columns", async ({ e2e: run }) => {
    run.model.use(
      answers("Run the wide command", () => ({
        calls: [{ name: "bash", input: { command: "echo wide-approved", description: "Echo" } }],
      })),
      noted,
    )
    const t1 = await start(run, opencodeSetup!)
    t1.resize(160, 40)
    const calls = run.model.mark()
    await t1.prompt("Run the wide command")

    const request = await dialogOf(t1, "choices")
    expect(choices(request)).toMatchObject({ title: "Shell command", detail: "echo wide-approved" })
    const yes = option(choices(request), /^Allow once$/, false)
    await t1.answer(request.ref, { dialog: idOf(request), type: "choice", option: yes.id })
    await resulting(run.model, "wide-approved", calls)
    await t1.until("Noted.")
    await unrequested(t1)
  })

  it("answers a question from the chat at 160 columns", async ({ e2e: run }) => {
    run.model.use(
      answers("Ask me wide", () => ({
        calls: [
          {
            name: "question",
            input: {
              questions: [
                {
                  question: colour.question,
                  header: colour.header,
                  options: colour.options,
                  multiple: false,
                },
              ],
            },
          },
        ],
      })),
      noted,
    )
    const t1 = await start(run, opencodeSetup!)
    t1.resize(160, 40)
    const calls = run.model.mark()
    await t1.prompt("Ask me wide about the button")

    const request = await dialogOf(t1, "questions")
    const [question] = questionsOf(request).questions
    const green = question!.options.find(({ label }) => label === "Green")!
    await t1.answer(request.ref, {
      dialog: idOf(request),
      type: "questions",
      answers: [{ question: question!.id, options: [green.id] }],
    })
    const told = await resulting(run.model, "Green", calls)
    expect(result(told)).not.toContain("Blue")
    await t1.until("Noted.")
    await unrequested(t1)
  })
})

// opencode draws a path under the home folder with `~` (1.19.6): a read of a file in the home
// folder asks `← Access external directory ~`, and one in a folder under it `~/<folder>`, while
// the dialog's patterns stay whole. The runner tells the adapter the terminals' home folder.
describe.skipIf(!supported || !opencodeSetup)("opencode's paths under the home folder", () => {
  const it = e2e(opencodeSetup!)

  for (const [name, folder, drawn] of [
    ["in the home folder", [], "~"],
    ["in a folder under the home folder", ["outer"], "~/outer"],
  ] as const) {
    it(`answers the permission for a file ${name}, drawn as ${drawn}`, async ({ e2e: run }) => {
      const dir = join(run.sandbox.home, ...folder)
      mkdirSync(dir, { recursive: true })
      const outside = join(dir, "outside.txt")
      writeFileSync(outside, "outside-line\n")
      run.model.use(
        answers("Read the file at home", () => ({
          calls: [{ name: "read", input: { filePath: outside } }],
        })),
        noted,
      )
      const t1 = await start(run, opencodeSetup!)
      await t1.prompt("Read the file at home")

      const request = await dialogOf(t1, "choices")
      // Drawn with the platform's separator: `~\outer` on Windows.
      expect(choices(request).title).toBe(`Access external directory ${join("~", ...folder)}`)
      const yes = option(choices(request), /^Allow once$/, false)
      await t1.answer(request.ref, { dialog: idOf(request), type: "choice", option: yes.id })
      await t1.until("Noted.")
      await unrequested(t1)
    })
  }
})

// Antigravity cuts a file's path too long for its confirmation's row at the dialog's edge, with
// no mark and nothing of the rest anywhere (probed 2026-12-06, 1.5.24): a file outside the
// workspace under folders with long names, as macOS's temp folder makes of any path, asks this.
const agySetup = setups.find(({ agent }) => agent === "agy")
describe.skipIf(!supported || !agySetup)("Antigravity's long paths", () => {
  const it = e2e(agySetup!)

  for (const { tool, title, input, wrote } of [
    {
      tool: "write_file",
      title: "Allow creation of this file?",
      input: { Overwrite: false, Content: "hello\n" },
      wrote: "hello\n",
    },
    {
      tool: "edit_file",
      title: "Accept this file edit?",
      input: { Target: "hello", Replacement: "goodbye" },
      wrote: "goodbye\n",
    },
  ])
    it(`answers ${tool}'s confirmation of a file whose path the dialog cuts`, async ({
      e2e: run,
    }) => {
      const elsewhere = join(
        run.sandbox.root,
        "a-folder-with-a-rather-long-name-that-goes-on",
        "and another one with spaces in it",
        "elsewhere",
      )
      mkdirSync(elsewhere, { recursive: true })
      const file = join(elsewhere, "probe.txt")
      if (tool === "edit_file") writeFileSync(file, "hello\n")
      run.model.use(
        answers("Do the file", () => ({
          calls: [{ name: tool, input: { Path: file, ...input } }],
        })),
        noted,
      )
      const t1 = await start(run, agySetup!)
      await t1.prompt("Do the file")

      const request = await dialogOf(t1, "choices")
      expect(choices(request).title).toBe(title)
      expect(choices(request).detail?.split("\n")[0]).toBe(file)
      const yes = option(choices(request), /^Yes, (allow creation|accept this change)$/, false)
      await t1.answer(request.ref, { dialog: idOf(request), type: "choice", option: yes.id })
      await t1.until("Noted.")
      await unrequested(t1)
      expect(readFileSync(file, "utf8")).toBe(wrote)
    })
})

// An edit whose diff is taller than opencode's inline view, which shows its first rows only, where
// ctrl+f brings up the fullscreen view that shows more of it, or, taller still, its first rows
// under a scroll bar (1.19.6). The sandbox asks only for commands; this one asks for edits too.
describe.skipIf(!supported || !opencodeSetup)("opencode's tall edit", () => {
  const it = e2e(opencodeSetup!)

  for (const [name, length, columns] of [
    ["answers in the fullscreen view an edit whose diff the inline view cuts", 8, 120],
    ["answers in the fullscreen view an edit whose diff is taller than that view too", 80, 120],
    // Beside the sidebar, inline, and side by side in the fullscreen view: its right side starts
    // past two blank columns on every row where its line numbers have one digit, as the sidebar's
    // words do.
    ["answers an edit's diff drawn side by side at 160 columns", 8, 160],
    ["answers a tall edit's diff drawn side by side at 160 columns", 80, 160],
  ] as const)
    it(name, async ({ e2e: run }) => {
      const config = join(
        run.sandbox.env.XDG_CONFIG_HOME ?? join(run.sandbox.home, ".config"),
        "opencode",
        "opencode.json",
      )
      const json = JSON.parse(readFileSync(config, "utf8")) as { permission: object }
      writeFileSync(
        config,
        JSON.stringify({ ...json, permission: { ...json.permission, edit: "ask" } }),
      )
      const file = join(run.sandbox.project, "tall.txt")
      const before = Array.from({ length }, (_, n) => `line ${n}\n`).join("")
      const after = before.replaceAll("line", "row")
      writeFileSync(file, before)
      let edited = false
      run.model.use(
        answers("Edit the tall file", () => ({
          calls: [{ name: "read", input: { filePath: file } }],
        })),
        own((call) => {
          if (edited || !result(call)?.includes(`line ${length - 1}`)) return undefined
          edited = true
          return {
            calls: [
              { name: "edit", input: { filePath: file, oldString: before, newString: after } },
            ],
          }
        }),
        noted,
      )
      const t1 = await start(run, opencodeSetup!)
      if (columns !== 120) t1.resize(columns, 40)
      await t1.prompt("Edit the tall file")

      const request = await dialogOf(t1, "choices")
      expect(choices(request).title).toBe("Edit tall.txt")
      const yes = option(choices(request), /^Allow once$/, false)
      await t1.answer(request.ref, { dialog: idOf(request), type: "choice", option: yes.id })
      await t1.until("Noted.")
      await unrequested(t1)
      expect(readFileSync(file, "utf8")).toBe(after)
    })
})

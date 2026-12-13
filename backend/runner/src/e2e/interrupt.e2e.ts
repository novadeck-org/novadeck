import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import type { AgentSetup, Question } from "./agents/agent.js"
import { setups } from "./agents/index.js"
import type { DeckTerminal } from "./deck.js"
import { describe, e2e, expect, gated, supported, type E2E } from "./fixture.js"
import { asked, gate, latest } from "./model/script.js"
import { picture } from "./pictures.js"
import { answers, lacking, own, replies, result, start, through } from "./scenarios.js"

// The chat's Stop, `agents.interrupt`, never leaves the agent's TUI in a state the chat
// can't recover from: it presses Escape once, while a turn works or its queued messages go
// on, so no second Escape opens a rewind picker over an empty box (dev-docs/backend-api.md).

// Waits until the message queued last is through what its harness runs before it can send
// it, where its screen says (Claude Code's UserPromptSubmit hooks, over a second each on
// Windows CI), and a second more.
const queuedUp = async (terminal: DeckTerminal, setup: AgentSetup, prompt: string) => {
  if (setup.queued) await terminal.until(setup.queued(prompt))
  await sleep(1000)
}

// A prompt hook as slow as Claude Code's on Windows (over a second each), whose log in the
// project says it ran.
const slowHook = "slow-hook.cjs"
const slowHookLog = "slow-hook.log"
const seedSlowHook = ({ sandbox }: E2E, ms = 1300) =>
  writeFileSync(
    join(sandbox.project, slowHook),
    `const { appendFileSync } = require("node:fs")
const { join } = require("node:path")
appendFileSync(join(__dirname, ${JSON.stringify(slowHookLog)}), "ran\\n")
setTimeout(() => console.log("{}"), ${ms})
`,
  )

// A Stop hook as slow as a hook's shell can be on Windows, in the project's own settings,
// beside Novadeck's.
const seedSlowStopHook = ({ sandbox }: E2E) => {
  writeFileSync(
    join(sandbox.project, "slow-stop-hook.cjs"),
    `setTimeout(() => console.log("{}"), 1000)\n`,
  )
  mkdirSync(join(sandbox.project, ".claude"), { recursive: true })
  writeFileSync(
    join(sandbox.project, ".claude", "settings.local.json"),
    JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: "command", command: "node slow-stop-hook.cjs" }] }] },
    }),
  )
}

// A hook after each tool, long enough to stay on the spinner through the Stop.
const slowToolHook = "slow-tool-hook.cjs"
const seedSlowToolHook = ({ sandbox }: E2E) =>
  writeFileSync(join(sandbox.project, slowToolHook), `setTimeout(() => console.log("{}"), 6000)\n`)

for (const setup of setups) {
  describe.skipIf(!supported)(setup.name, () => {
    const it = e2e(setup)
    const slow = e2e.seeded({ promptHook: slowHook }, setup)
    const slowTool = e2e.seeded({ promptHook: slowHook, toolHook: slowToolHook }, setup)

    it("presses one Escape for a double Stop, leaving an empty prompt with no picker, and takes the next prompt", async ({
      e2e: run,
    }) => {
      const held = gate()
      run.model.use(
        replies("Carry on", "Carried on."),
        own(async (call) => {
          if (!asked(call, "Take your time")) return undefined
          await held.opened
          return { text: "Too late." }
        }),
      )
      const t1 = await start(run, setup)
      const calls = run.model.mark()
      const mark = t1.mark()

      await t1.prompt("Take your time")
      await run.model.waitFor((call) => !call.side && latest(call).includes("Take your time"), {
        after: calls,
      })
      await t1.reached("working", { after: mark })
      await Promise.all([t1.interrupt(), t1.interrupt()])
      await t1.reached("unknown", { after: mark })
      held.open()
      // Past the time a second Escape of Esc-Esc's would have taken to open the picker.
      await sleep(2500)
      const shown = await t1.screen()
      if (setup.rewind) expect(shown).not.toMatch(setup.rewind.shows)
      expect(shown).not.toContain("Too late.")

      // Nothing is left in the box: the next prompt goes alone, as a normal turn.
      const next = t1.mark()
      await t1.prompt("Carry on")
      await t1.until("Carried on.")
      await through(t1, ["working", "settled"], { after: next })
      expect(await t1.screen()).not.toMatch(setup.rewind?.shows ?? /(?!)/)
    })

    // The chat sends words with an image while the turn works, then presses Stop: Claude Code
    // and Antigravity put the message back in their box, Claude Code with its `[Image #1]`
    // placeholder, which the runner takes out of the words and answers as the file it came from.
    it("stops a turn with an image queued behind it, giving back the words and the image's file", async ({
      e2e: run,
    }) => {
      const held = gate()
      const queuedHeld = gate()
      run.model.use(
        replies("Carry on", "Carried on."),
        own(async (call) => {
          if (asked(call, "Queued beta")) {
            await queuedHeld.opened
            return { text: "Queued late." }
          }
          if (!asked(call, "Hold on")) return undefined
          await held.opened
          return { text: "Too late." }
        }),
      )
      const t1 = await start(run, setup)
      const calls = run.model.mark()
      const mark = t1.mark()

      // The turn is the chat's own image prompt, which a Stop may put back in the box too.
      await t1.prompt("Hold on", [{ name: "turn.png", data: picture }])
      await run.model.waitFor((call) => !call.side && latest(call).includes("Hold on"), {
        after: calls,
      })
      await t1.reached("working", { after: mark })
      await t1.prompt("Queued beta", [{ name: "shot.png", data: picture }])
      // Claude Code shows the message behind its image's placeholder, as `❯ [Image #1] Queued beta`.
      if (setup.agent === "claude") await t1.until("ctrl+x ctrl+s to send now")
      else await queuedUp(t1, setup, "Queued beta")
      await sleep(1000)
      const stopped = await t1.interrupt()
      // The harness takes the key a moment after it is written: its account of the interruption
      // shows before the held reply is let go, which must never show.
      const account = setup.interrupted("Hold on")
      await t1.poll(
        async () => {
          const shown = await t1.screen()
          return account.test(shown) || !shown.includes("Hold on") ? true : undefined
        },
        "the harness to take the interrupt",
        30_000,
      )
      held.open()
      queuedHeld.open()
      await sleep(2500)

      expect(stopped.returned).toBe(setup.queuedTaken ? null : "Queued beta")
      // Claude Code's box showed the image's placeholder; Antigravity lost the image with the Stop
      // and the runner names it by the words that came back; Codex's steer went to the agent.
      expect(stopped.images ?? []).toEqual(
        setup.queuedTaken ? [] : [expect.stringMatching(/shot\.png$/)],
      )
      expect(t1.summary().activity?.state).not.toBe("working")

      // The box is empty: the next prompt goes alone, as a normal turn.
      const next = t1.mark()
      await t1.prompt("Carry on")
      await t1.until("Carried on.")
      await through(t1, ["working", "settled"], { after: next })
    })

    // The same with the image among the words: Claude Code and Antigravity put the message back
    // in their box (Antigravity with the placeholder the runner typed for its image), and the
    // runner answers the words and the file, and where the image stood in them.
    it("stops a turn with an image among the words queued behind it, giving back where the image stood", async ({
      e2e: run,
    }) => {
      const held = gate()
      const queuedHeld = gate()
      run.model.use(
        replies("Carry on", "Carried on."),
        own(async (call) => {
          if (asked(call, "Queued")) {
            await queuedHeld.opened
            return { text: "Queued late." }
          }
          if (!asked(call, "Hold on")) return undefined
          await held.opened
          return { text: "Too late." }
        }),
      )
      const t1 = await start(run, setup)
      const calls = run.model.mark()
      const mark = t1.mark()

      // The turn is the chat's own prompt with an image among its words, which a Stop may put
      // back in the box too.
      await t1.prompt("Hold on  now", [{ name: "turn.png", data: picture }], [8])
      await run.model.waitFor((call) => !call.side && latest(call).includes("Hold on"), {
        after: calls,
      })
      await t1.reached("working", { after: mark })
      await t1.prompt("Queued  beta", [{ name: "shot.png", data: picture }], [7])
      if (setup.agent === "claude") await t1.until("ctrl+x ctrl+s to send now")
      else await queuedUp(t1, setup, "Queued")
      await sleep(1000)
      const stopped = await t1.interrupt()
      const account = setup.interrupted("Hold on")
      await t1.poll(
        async () => {
          const shown = await t1.screen()
          return account.test(shown) || !shown.includes("Hold on") ? true : undefined
        },
        "the harness to take the interrupt",
        30_000,
      )
      held.open()
      queuedHeld.open()
      await sleep(2500)

      // Codex's steer went to the agent: nothing came back.
      expect(stopped.returned).toBe(setup.queuedTaken ? null : "Queued  beta")
      expect(stopped.images ?? []).toEqual(
        setup.queuedTaken ? [] : [expect.stringMatching(/shot\.png$/)],
      )
      expect(stopped.at).toEqual(setup.queuedTaken ? undefined : [7])
      expect(t1.summary().activity?.state).not.toBe("working")

      // The box is empty: the next prompt goes alone, as a normal turn.
      const next = t1.mark()
      await t1.prompt("Carry on")
      await t1.until("Carried on.")
      await through(t1, ["working", "settled"], { after: next })
    })

    it("stops a turn that has a message queued behind it, and gives the queued words back out of the box", async ({
      e2e: run,
    }) => {
      const held = gate()
      const queuedHeld = gate()
      run.model.use(
        replies("Carry on", "Carried on."),
        own(async (call) => {
          // The queued message may start a turn of its own (Claude Code, Codex): held too.
          if (asked(call, "Queued beta")) {
            await queuedHeld.opened
            return { text: "Queued late." }
          }
          if (!asked(call, "Hold on")) return undefined
          await held.opened
          return { text: "Too late." }
        }),
      )
      const t1 = await start(run, setup)
      const calls = run.model.mark()
      const mark = t1.mark()

      await t1.prompt("Hold on")
      await run.model.waitFor((call) => !call.side && latest(call).includes("Hold on"), {
        after: calls,
      })
      await t1.reached("working", { after: mark })
      await t1.prompt("Queued beta")
      await queuedUp(t1, setup, "Queued beta")
      const stopped = await t1.interrupt()
      held.open()
      queuedHeld.open()
      await sleep(2500)

      // Antigravity and Claude Code hand the queued words back; Codex sent them as a
      // steer, which the second Escape stopped, and opencode into the session, unanswered.
      expect(stopped.returned).toBe(setup.queuedTaken ? null : "Queued beta")
      const shown = await t1.screen()
      if (setup.rewind) expect(shown).not.toMatch(setup.rewind.shows)
      expect(shown).not.toContain("Too late.")
      expect(shown).not.toContain("Queued late.")
      expect(t1.summary().activity?.state).not.toBe("working")

      // The box is empty: the next prompt goes alone, as a normal turn.
      const next = t1.mark()
      await t1.prompt("Carry on")
      await t1.until("Carried on.")
      await through(t1, ["working", "settled"], { after: next })
    })

    const fiveLines = async (run: E2E, ready: (terminal: DeckTerminal) => Promise<void>) => {
      const held = gate()
      const queuedHeld = gate()
      const message = "Queued beta\nsecond line\nthird line\nfourth line\nfifth line"
      run.model.use(
        replies("Carry on", "Carried on."),
        own(async (call) => {
          if (asked(call, "Queued beta")) {
            await queuedHeld.opened
            return { text: "Queued late." }
          }
          if (!asked(call, "Hold on")) return undefined
          await held.opened
          return { text: "Too late." }
        }),
      )
      const t1 = await start(run, setup)
      const calls = run.model.mark()
      const mark = t1.mark()

      await t1.prompt("Hold on")
      await run.model.waitFor((call) => !call.side && latest(call).includes("Hold on"), {
        after: calls,
      })
      await t1.reached("working", { after: mark })
      await t1.prompt(message)
      await ready(t1)
      const stopped = await t1.interrupt()
      held.open()
      queuedHeld.open()
      await sleep(2500)

      // Claude Code (from 2.1.328 it takes the queued message back as a paste) and Antigravity
      // give all five lines back, whole.
      expect(stopped.returned).toBe(message)
      const shown = await t1.screen()
      expect(shown).not.toContain("Queued late.")
      expect(shown).not.toMatch(/Pasted text/)
      expect(t1.summary().activity?.state).not.toBe("working")

      const next = t1.mark()
      await t1.prompt("Carry on")
      await t1.until("Carried on.")
      await through(t1, ["working", "settled"], { after: next })
    }

    gated(it, setup.queuedTaken)(
      "stops a turn with a five-line message queued behind it, and gives all five lines back",
      ({ e2e: run }) =>
        fiveLines(run, async (terminal) => {
          await terminal.until(setup.queueHint ?? /Press up to edit queued messages/)
          await sleep(1500)
        }),
    )

    gated(
      slow,
      setup.agent === "claude" ? undefined : "only Claude Code takes them back as a paste",
    )(
      "gives all five lines back while the queued message's prompt hook is still running",
      ({ e2e: run }) => {
        seedSlowHook(run, 3500)
        return fiveLines(run, midHook(run))
      },
    )

    // Claude Code takes the two back as one placeholder of both, whose lines are no one
    // prompt's: it can't be told word for word, so it stays in the box.
    gated(it, setup.agent === "claude" ? undefined : "only Claude Code takes them back as a paste")(
      "leaves two five-line messages queued behind a turn in the box as one placeholder, giving nothing back",
      async ({ e2e: run }) => {
        const held = gate()
        run.model.use(
          own(async (call) => {
            if (!asked(call, "Hold on")) return undefined
            await held.opened
            return { text: "Too late." }
          }),
          own((call) => (asked(call, "Queued") ? { text: "Queued late." } : undefined)),
        )
        const t1 = await start(run, setup)
        const calls = run.model.mark()
        const mark = t1.mark()
        await t1.prompt("Hold on")
        await run.model.waitFor((call) => !call.side && latest(call).includes("Hold on"), {
          after: calls,
        })
        await t1.reached("working", { after: mark })
        await t1.prompt("Queued beta\nsecond line\nthird line\nfourth line\nfifth line")
        await t1.until(setup.queueHint ?? /Press up to edit queued messages/)
        await t1.prompt("Queued gamma\nsecond line\nthird line\nfourth line\nfifth line")
        await sleep(2000)
        await expect(t1.interrupt()).rejects.toMatchObject({ code: "BOX_NOT_CLEARED" })
        held.open()
        await sleep(1000)
        expect((await run.deck.terminals.takeBox(t1.id)).returned).toBeNull()
        expect(await t1.screen()).toMatch(/\[Pasted text #\d+ \+\d+ lines\]/)
      },
    )

    // Two prompts queued behind a held turn, a Stop once `ready` says it may come: both come
    // back, or as a steer stop (Codex), and neither runs as a turn of its own.
    const twoQueued = async (
      run: E2E,
      ready: (terminal: DeckTerminal) => Promise<unknown>,
      {
        replyMidStop = false,
        inTool = false,
        enqueued = false,
        stopped: onStopped,
      }: {
        replyMidStop?: boolean
        inTool?: boolean
        /** Whether the first is through its hook, and so in the real queue, before the second. */
        enqueued?: boolean
        stopped?: () => void | Promise<void>
      } = {},
    ) => {
      const held = gate()
      const queuedHeld = gate()
      let queuedCalls = 0
      run.model.use(
        replies("Carry on", "Carried on."),
        own(async (call) => {
          if (asked(call, "Queued")) {
            queuedCalls += 1
            await queuedHeld.opened
            return { text: "Queued late." }
          }
          if (!asked(call, "Hold on")) return undefined
          if (inTool && !call.turns.some((turn) => turn.role === "tool"))
            return { calls: [{ name: "Bash", input: { command: "sleep 2", description: "Wait" } }] }
          await held.opened
          return { text: "Too late." }
        }),
      )
      const t1 = await start(run, setup)
      const calls = run.model.mark()
      const mark = t1.mark()

      await t1.prompt("Hold on")
      await run.model.waitFor((call) => !call.side && latest(call).includes("Hold on"), {
        after: calls,
      })
      await t1.reached("working", { after: mark })
      if (inTool) await t1.until("sleep 2")
      const beta = await t1.prompt("Queued beta")
      if (enqueued) await t1.until(setup.queued!("Queued beta"))
      const gamma = await t1.prompt("Queued gamma")
      await ready(t1)
      const stopping = t1.interrupt()
      if (replyMidStop) {
        await sleep(100)
        held.open()
      }
      const stopped = await stopping
      held.open()
      queuedHeld.open()
      await sleep(2500)
      await onStopped?.()

      expect(stopped.returned).toBe(
        setup.queuedTaken ? null : ["Queued beta", "Queued gamma"].join(setup.queuedJoin ?? "\n"),
      )
      // Words given back are the person's draft again, and none went: Claude Code's record
      // holds them, written as the queued turn started, which the chat shows no more.
      if (stopped.returned !== null) {
        const { prompts = [] } = await t1.detail()
        const left = prompts.filter(({ ref }) => ref === beta.ref || ref === gamma.ref)
        expect(left.map(({ state }) => state)).toEqual(["withdrawn", "withdrawn"])
        const items = await t1.transcript()
        for (const { item } of left)
          if (item !== null)
            expect(items.find((each) => each.index === item)?.text).toContain("Queued")
      }
      const shown = await t1.screen()
      if (!replyMidStop) expect(shown).not.toContain("Too late.")
      expect(shown).not.toContain("Queued late.")
      if (setup.rewind) expect(shown).not.toMatch(setup.rewind.shows)
      if (setup.queueing) expect(queuedCalls).toBe(0)

      const next = t1.mark()
      await t1.prompt("Carry on")
      await t1.until("Carried on.")
      await through(t1, ["working", "settled"], { after: next })
      // What the chat leaves out rests on this: a harness that starts to send them breaks it.
      if (stopped.returned !== null) {
        const last = run.model.calls.findLast((call) => !call.side)!
        expect(JSON.stringify(last.turns)).not.toContain("Queued")
      }
    }

    it("gives back both of two queued messages, or what was left of them", ({ e2e: run }) =>
      twoQueued(run, (terminal) => queuedUp(terminal, setup, "Queued gamma")))

    // The Stop lands with the hooks' screen up, where its harness has one: its words changed,
    // this fails rather than the hold going quietly. Elsewhere it lands as soon after.
    const midHook = (run: E2E) => async (terminal: DeckTerminal) => {
      expect(existsSync(join(run.sandbox.project, slowHookLog))).toBe(true)
      if (setup.queueing) await terminal.until(setup.queueing)
      else await sleep(300)
    }

    slow(
      "gives back both of two queued messages with their slow prompt hooks still running",
      ({ e2e: run }) => {
        seedSlowHook(run)
        return twoQueued(run, midHook(run))
      },
    )

    gated(slow, setup.queueing ? undefined : "it holds no Stop for queued messages")(
      "gives back both of two queued messages where the turn ends as the Stop waits on their hooks",
      ({ e2e: run }) => {
        seedSlowHook(run)
        return twoQueued(run, midHook(run), { replyMidStop: true })
      },
    )

    // A message in the real queue goes as the turn ends, whatever Escape comes then: what is
    // queued has to be out of the queue first. Each fails 5 of 5 where only Escape stops it
    // (#757, Linux, no CPU starved): the hook's time is what opens the race.
    gated(slow, setup.queueing ? undefined : "it holds no Stop for queued messages")(
      "gives back both of two queued messages where the first is through its hook and the turn ends as the Stop comes",
      ({ e2e: run }) => {
        seedSlowHook(run)
        return twoQueued(run, midHook(run), { replyMidStop: true, enqueued: true })
      },
    )

    gated(slow, setup.queueing ? undefined : "it holds no Stop for queued messages")(
      "gives back both of them where a slow Stop hook runs as the Stop comes",
      ({ e2e: run }) => {
        seedSlowHook(run)
        seedSlowStopHook(run)
        return twoQueued(run, midHook(run), { replyMidStop: true, enqueued: true })
      },
    )

    gated(slow, setup.queueing ? undefined : "its queue has no row a draft hides")(
      "leaves a draft in the box as it is, however much is queued",
      async ({ e2e: run }) => {
        seedSlowHook(run)
        const held = gate()
        run.model.use(
          own(async (call) => {
            if (!asked(call, "Hold on")) return undefined
            await held.opened
            return { text: "Too late." }
          }),
        )
        const t1 = await start(run, setup)
        const calls = run.model.mark()
        const mark = t1.mark()
        await t1.prompt("Hold on")
        await run.model.waitFor((call) => !call.side && latest(call).includes("Hold on"), {
          after: calls,
        })
        await t1.reached("working", { after: mark })
        await t1.prompt("Queued beta")
        await t1.until(setup.queued!("Queued beta"))
        t1.press("my own draft")
        await t1.until("my own draft")
        const stopped = await t1.interrupt()
        held.open()
        await sleep(2500)
        // Nothing was given back, and no queued words came into the box beside the draft.
        expect(stopped.returned).toBeNull()
        const box = (await t1.screen()).split("\n").filter((row) => row.includes("my own draft"))
        expect(box).toHaveLength(1)
        expect(box[0]).not.toContain("Queued")
      },
    )

    // The tool ends while the queued messages' hooks run, which outlast it, and its hook takes
    // over the spinner. A Stop that went at once would kill theirs, which run again: the own
    // prompt's hook and the two queued ones' are all the log may hold. A Stop that takes the
    // queue back first lets them run out, maybe after it.
    gated(slowTool, setup.toolHooking ? undefined : "its spinner tells of no tool's hook")(
      "gives back both of two queued messages where a tool's hook has taken over their spinner",
      async ({ e2e: run }) => {
        seedSlowHook(run, 3500)
        seedSlowToolHook(run)
        const ran = () => readFileSync(join(run.sandbox.project, slowHookLog), "utf8")
        const onSpinner = (terminal: DeckTerminal) => terminal.until(setup.toolHooking!)
        await twoQueued(run, onSpinner, {
          inTool: true,
          // Before the next prompt, whose own hook runs too.
          stopped: async () => {
            await expect.poll(ran, { timeout: 10_000 }).toBe("ran\nran\nran\n")
            await sleep(4_000)
            expect(ran()).toBe("ran\nran\nran\n")
          },
        })
      },
    )

    // Its words can't all be read, so they stay: nothing here may take them, not the Stop, not
    // the chat's own take of what the box holds. The next message goes along with them.
    for (const [what, message] of [
      ["a line", "Carry on"],
      ["a message that shows as a placeholder", `Carry on\n${"and on\n".repeat(40)}and on`],
      // Antigravity shows long paragraphs whole, taller than it has room for.
      [
        "a message taller than the box",
        `Carry on\n\n${`${"and on ".repeat(150)}\n\n`.repeat(3)}done`,
      ],
    ] as const)
      gated(it, setup.queuedTaken)(
        `leaves a queue taller than the box in it, for nothing to take, and ${what} takes it along`,
        async ({ e2e: run }) => {
          const held = gate()
          run.model.use(
            own((call) => (asked(call, "Carry on") ? { text: "Carried on." } : undefined)),
            own(async (call) => {
              if (!asked(call, "Hold on")) return undefined
              await held.opened
              return { text: "Too late." }
            }),
          )
          const t1 = await start(run, setup)
          const calls = run.model.mark()
          const mark = t1.mark()
          const lines = Array.from({ length: 30 }, (_, i) => `queued line ${i + 1}`)
          await t1.prompt("Hold on")
          await run.model.waitFor((call) => !call.side && latest(call).includes("Hold on"), {
            after: calls,
          })
          await t1.reached("working", { after: mark })
          await t1.prompt(lines.join("\n"))
          await t1.until(setup.queueHint ?? /Press up to edit queued messages/)
          await sleep(1500)
          await expect(t1.interrupt()).rejects.toMatchObject({ code: "BOX_NOT_CLEARED" })
          held.open()
          await sleep(1000)
          expect((await run.deck.terminals.takeBox(t1.id)).returned).toBeNull()
          // The queue is back in the box: as its text, or, from Claude Code 2.1.328, which
          // takes a queued message back as a paste, as its placeholder.
          expect(await t1.screen()).toMatch(
            setup.agent === "claude"
              ? /queued line 30|\[Pasted text #\d+ \+29 lines\]/
              : /queued line 30/,
          )

          const next = run.model.mark()
          await t1.prompt(message)
          const carried = await run.model.waitFor(
            (call) => !call.side && latest(call).includes("queued line 30"),
            { after: next },
          )
          for (const line of [lines[0]!, lines[9]!, lines[29]!]) {
            expect(latest(carried)).toContain(line)
          }
          expect(latest(carried)).toContain("Carry on")
        },
      )

    it("clears a long prompt put back in the box, though it shows only its tail, and gives nothing back", async ({
      e2e: run,
    }) => {
      const held = gate()
      run.model.use(
        replies("Carry on", "Carried on."),
        own(async (call) => {
          if (!asked(call, "Hold on")) return undefined
          await held.opened
          return { text: "Too late." }
        }),
      )
      const t1 = await start(run, setup)
      const calls = run.model.mark()
      const mark = t1.mark()
      const long = ["Hold on", ...Array.from({ length: 24 }, (_, i) => `line ${i + 2} of it`)]

      await t1.prompt(long.join("\n"))
      await run.model.waitFor((call) => !call.side && latest(call).includes("Hold on"), {
        after: calls,
      })
      await t1.reached("working", { after: mark })
      const stopped = await t1.interrupt()
      // Let go only once the agent has taken the Escape: Antigravity and Codex take the key a
      // moment after it is written, and a reply let go before then still draws, its turn
      // finished (probes/interrupt-held-reply.e2e.ts). Their own account of the
      // interruption says they took it, as Claude Code's does from 2.1.304; to 2.1.287 its
      // account is the prompt gone from the screen, which the runner clears from its box
      // before `interrupt` resolves.
      const account = setup.interrupted("Hold on")
      await t1.poll(
        async () => {
          const shown = await t1.screen()
          // Only Claude Code's account is the prompt gone: elsewhere a tall prompt's first
          // line may scroll off before the key is taken.
          const gone = setup.agent === "claude" && !shown.includes("Hold on")
          return account.test(shown) || gone ? true : undefined
        },
        "the harness to take the interrupt",
        30_000,
      )
      held.open()
      await sleep(1500)

      // The prompt is the chat's already: none of it goes back to the draft.
      expect(stopped.returned).toBeNull()
      expect(await t1.screen()).not.toContain("Too late.")

      // The box is empty: the next prompt goes alone, as a normal turn.
      const next = t1.mark()
      await t1.prompt("Carry on")
      await t1.until("Carried on.")
      await through(t1, ["working", "settled"], { after: next })
    })

    it("sends nothing for a Stop while idle, however often, so no picker opens", async ({
      e2e: run,
    }) => {
      run.model.use(replies("Carry on", "Carried on."))
      const t1 = await start(run, setup)

      await Promise.all([t1.interrupt(), t1.interrupt(), t1.interrupt()])
      await t1.interrupt()
      await sleep(1500)
      if (setup.rewind) expect(await t1.screen()).not.toMatch(setup.rewind.shows)

      const mark = t1.mark()
      await t1.prompt("Carry on")
      await t1.until("Carried on.")
      await through(t1, ["working", "settled"], { after: mark })
    })

    // The chat's own Stop while a question waits (`agents.interrupt` with `setAside`) sets it
    // aside and stops the agent in one step: an Escape that ends the turn there (Claude Code,
    // Codex), or one per question where it only skips them (Antigravity), whose turn then
    // runs on with the skipped answers until the Stop's own Escape ends it.
    for (const [shape, questions] of [
      ["one question", [colour]],
      ["two questions", [colour, size]],
    ] as const)
      gated(it, lacking(setup, "questions"))(
        `stops over ${shape} from the chat, setting it aside, with no picker after`,
        async ({ e2e: run }) => {
          const held = gate()
          run.model.use(
            replies("Carry on", "Carried on."),
            answers("Ask me", (call) => setup.asking!.questions(call, questions)),
            // A turn that goes on with the answer the Escape gave is held, for the Stop to end.
            own(async (call) => {
              if (result(call) === undefined) return undefined
              await held.opened
              return { text: "Too late." }
            }),
          )
          const t1 = await start(run, setup)
          await setup.asking!.enter?.(t1)

          await t1.prompt("Ask me about the button")
          const ref = await questionOf(t1)
          const since = Date.now()
          const stopped = await t1.interrupt([ref])
          const took = Date.now() - since
          expect(stopped.returned).toBeNull()
          expect((await t1.detail()).requests).toHaveLength(0)
          await t1.poll(
            () => (t1.summary().activity?.state === "working" ? undefined : true),
            "its turn to end",
            15_000,
          )
          // The harness takes the key a moment after it is written (Antigravity showed
          // "Interrupted" within 0.7 s), though the activity says the turn ended at once.
          await sleep(1500)
          held.open()
          // Past the time a second Escape would have taken to open a picker.
          await sleep(2500)
          const shown = await t1.screen()
          if (setup.rewind) expect(shown).not.toMatch(setup.rewind.shows)
          expect(shown).not.toContain("Too late.")
          console.info(`${setup.name}: stopped over ${shape} in ${took} ms`)

          const mark = t1.mark()
          await t1.prompt("Carry on")
          await t1.until("Carried on.")
          await through(t1, ["working", "settled"], { after: mark })
        },
      )
  })
}

/** Waits until the terminal's first request shows its questions' dialog; its ref. */
const questionOf = (terminal: DeckTerminal) =>
  terminal.poll(
    async () => {
      const [request] = (await terminal.detail()).requests
      return request?.dialog?.type === "questions" ? request.ref : undefined
    },
    "its question's dialog",
    60_000,
  )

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

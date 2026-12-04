// PROBE, not a test of Novadeck: what each harness does with a second prompt typed right after
// its first, at the moments Novadeck's prompt queue could type one: as the first one's Enter goes
// out, as its session binds (the queue's `bindDone`, which ends there once the program's echo of
// the first is overdue), and as its turn starts by its hooks. opencode sends a first prompt from
// its home screen, then moves to the session's screen, a box of its own, on a 50 ms timer, so
// keys typed before the move may be lost. The first prompt's reply is held throughout.
// Runs only with NOVADECK_E2E_PROBES=1, by path; PROBE_ONLY (a regular expression) picks the
// moments by name. Writes $PROBE_OUT/first-prompt-move-<agent>.json: for each moment, how the
// second prompt fared (`taken` in a call of its own, `merged` into the first's, `boxed` left in
// the box, `lost`), the calls' latest user words, and the screens just after it and at the end.
/* eslint-disable no-await-in-loop -- A probe's steps run in order. */
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { screenRecord } from "@novadeck/harness-core/testing/probes"

import { harnesses } from "../../harnesses/registry.js"
import { setups } from "../agents/index.js"
import { describe, e2e, supported } from "../fixture.js"
import { asked, gate, latest } from "../model/script.js"
import { own, replies, start } from "../scenarios.js"
import { paste, probing, sleep } from "./support.js"

const first = "Hold on"
const second = "And then"

type Moment = "enter" | "bind" | "turn"
const moments: readonly Moment[] = ["enter", "bind", "turn"]
const only = process.env.PROBE_ONLY ? new RegExp(process.env.PROBE_ONLY) : undefined

for (const setup of setups) {
  describe.skipIf(!supported || !probing)(
    `probe: a second prompt during ${setup.name}'s first`,
    () => {
      const it = e2e(setup)
      const out: Record<string, unknown> = { harness: setup.agent }
      for (const moment of moments.filter((each) => only === undefined || only.test(each)))
        it(`records a second prompt typed at the first one's ${moment}`, async ({ e2e: run }) => {
          const held = gate()
          run.model.use(
            own(async (call) => {
              if (!asked(call, first)) return undefined
              await held.opened
              return { text: "Held." }
            }),
            replies(second, "Then done."),
          )
          const t = await start(run, setup)
          const write = (data: string) =>
            run.deck.terminals.write({ terminalId: t.id, data }, "e2e")
          const calls = run.model.mark()
          const boundBefore = t.summary().agentRan
          const record: Record<string, unknown> = { boundBefore }
          try {
            write(paste(first))
            await sleep(100)
            write("\r")
            const enterAt = Date.now()
            // The moment, looked for every 5 ms.
            const reached = async (now: () => boolean): Promise<boolean> => {
              const until = Date.now() + 20_000
              while (Date.now() < until) {
                if (now()) return true
                await sleep(5)
              }
              return false
            }
            const found =
              moment === "enter"
                ? true
                : moment === "bind"
                  ? await reached(() => t.summary().agentRan)
                  : await reached(() => t.summary().activity?.state === "working")
            record.momentFound = found
            record.momentMs = Date.now() - enterAt
            write(paste(second))
            await sleep(100)
            write("\r")
            await sleep(3000)
            const after = await t.screenText()
            if (after) record.afterSecond = screenRecord(after)
            held.open()
            await run.model
              .waitFor((call) => !call.side && latest(call).includes(second), {
                after: calls,
                timeoutMs: 20_000,
              })
              .catch(() => undefined)
            await sleep(2000)
            const end = await t.screenText()
            if (end) record.end = screenRecord(end)
            const said = run.model.calls
              .slice(calls)
              .filter((call) => !call.side)
              .map((call) => latest(call))
            record.calls = said
            const boxed = end && harnesses[setup.agent].box.read(end)?.text.includes(second)
            record.outcome = said.some((words) => words.includes(first) && words.includes(second))
              ? "merged"
              : said.some((words) => words.includes(second))
                ? "taken"
                : boxed
                  ? "boxed"
                  : "lost"
            record.reachedWorking = t.summary().activity?.state
          } finally {
            held.open()
            out[moment] = record
            const dir = process.env.PROBE_OUT ?? "probe-out"
            mkdirSync(dir, { recursive: true })
            writeFileSync(
              join(dir, `first-prompt-move-${setup.agent}.json`),
              JSON.stringify(out, null, 2),
            )
          }
        })
    },
  )
}

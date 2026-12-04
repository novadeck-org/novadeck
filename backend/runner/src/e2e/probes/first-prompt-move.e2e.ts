// PROBE, not a test of Novadeck: what each harness does with a second prompt typed right after
// its first, at the moments Novadeck's prompt queue could type one: as the first one's Enter goes
// out, as its session binds (the queue's `bindDone`), as its turn starts by its hooks, and, where
// the box profile reads an echo (`echoed`), once it reads the first prompt's. opencode sends a
// first prompt from its home screen, then moves to the session's screen, a box of its own, on a
// 50 ms timer, so keys typed before the move may be lost. The first is a prompt typed as words,
// or, given through Novadeck's queue, a shell command (`!`) or an image alone. The first prompt's
// model call is held throughout. Runs only with NOVADECK_E2E_PROBES=1, by path; PROBE_ONLY (a
// regular expression) picks cases by name (`text-enter`, `shell-bind`, …).
// Writes $PROBE_OUT/first-prompt-move-<agent>.json: for each case how the second prompt fared,
// from the model's calls in order: `merged` (one prompt's words run into the other's, as typed in
// one box), `joined` (in the call that carried the first, apart from it, as a running turn takes
// a message), `ahead` (its call before the first's), `taken` (a call of its own, after the
// first's), `boxed` (left in the box), `lost`, or `first refused` (the queue refused the first,
// so the case probed nothing of the move); when the profile's `echoed` first read the first
// prompt as taken (`echoedMs`, from the Enter); each call's latest user words; and the screens
// just after the second prompt and at the end.
/* eslint-disable no-await-in-loop -- A probe's steps run in order. */
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { screenRecord } from "@novadeck/harness-core/testing/probes"

import { harnesses } from "../../harnesses/registry.js"
import { setups } from "../agents/index.js"
import { describe, e2e, supported } from "../fixture.js"
import { gate, latest } from "../model/script.js"
import { picture } from "../pictures.js"
import { own, start } from "../scenarios.js"
import { paste, probing, sleep } from "./support.js"

const first = "Hold on"
const shell = "!echo shell first"
const second = "And then"

type Kind = "text" | "shell" | "image"
type Moment = "enter" | "bind" | "turn" | "echo"
const cases: readonly (readonly [Kind, Moment])[] = [
  ["text", "enter"],
  ["text", "bind"],
  ["text", "turn"],
  ["text", "echo"],
  ["shell", "bind"],
  ["image", "bind"],
]
const only = process.env.PROBE_ONLY ? new RegExp(process.env.PROBE_ONLY) : undefined

for (const setup of setups) {
  describe.skipIf(!supported || !probing)(
    `probe: a second prompt during ${setup.name}'s first`,
    () => {
      const it = e2e(setup)
      const profile = harnesses[setup.agent].box
      const out: Record<string, unknown> = { harness: setup.agent }
      const picked = cases.filter(
        ([kind, moment]) =>
          (only === undefined || only.test(`${kind}-${moment}`)) &&
          (moment !== "echo" || profile.echoed !== undefined) &&
          (kind !== "shell" || profile.shell !== undefined),
      )
      for (const [kind, moment] of picked)
        it(`records a second prompt typed at a first ${kind} prompt's ${moment}`, async ({
          e2e: run,
        }) => {
          const held = gate()
          let holding = true
          run.model.use(
            own(async (call) => {
              if (call.side || latest(call).includes(second) || !holding) return undefined
              holding = false
              await held.opened
              return { text: "Held." }
            }),
            own((call) => (latest(call).includes(second) ? { text: "Then done." } : undefined)),
          )
          const t = await start(run, setup)
          const write = (data: string) =>
            run.deck.terminals.write({ terminalId: t.id, data }, "e2e")
          const calls = run.model.mark()
          const record: Record<string, unknown> = { boundBefore: t.summary().agentRan }
          const before = await t.screenText()
          const typed = kind === "text" ? first : kind === "shell" ? shell.slice(1) : ""
          let enterAt = Date.now()
          let echoedMs: number | undefined
          const watching = { on: true }
          // When the profile's echo reader first reads the first prompt as taken.
          const watch = (async () => {
            if (!profile.echoed) return
            while (watching.on && echoedMs === undefined) {
              const now = await t.screenText()
              if (now && profile.echoed(now, typed, before)) echoedMs = Date.now() - enterAt
              await sleep(10)
            }
          })()
          try {
            if (kind === "text") {
              write(paste(first))
              await sleep(100)
              write("\r")
              enterAt = Date.now()
            } else {
              // Through the queue, not awaited: its own waits are what's probed against.
              enterAt = Date.now()
              void t
                .prompt(
                  kind === "shell" ? shell : "",
                  kind === "image" ? [{ name: "shot.png", data: picture }] : [],
                )
                .catch((error: unknown) => {
                  record.firstRefused = String(error)
                })
            }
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
                  : moment === "turn"
                    ? await reached(() => t.summary().activity?.state === "working")
                    : await reached(() => echoedMs !== undefined)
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
            const opening = kind === "text" ? first : undefined
            const ofFirst = opening
              ? said.findIndex((words) => words.includes(opening))
              : said.findIndex((words) => !words.includes(second))
            const ofSecond = said.findIndex((words) => words.includes(second))
            const boxed = end && profile.read(end)?.text.includes(second)
            // A first prompt the queue refused, as one that found the second's keys in the box
            // on a session bound already, probed nothing of the move.
            record.outcome =
              record.firstRefused !== undefined
                ? "first refused"
                : ofSecond === -1
                  ? boxed
                    ? "boxed"
                    : "lost"
                  : said.some(
                        (words) =>
                          words.includes(`${first}${second}`) ||
                          words.includes(`${second}${first}`),
                      )
                    ? "merged"
                    : ofFirst === -1 || ofSecond > ofFirst
                      ? "taken"
                      : ofSecond === ofFirst
                        ? "joined"
                        : "ahead"
          } finally {
            watching.on = false
            await watch
            record.echoedMs = echoedMs
            held.open()
            out[`${kind}-${moment}`] = record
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

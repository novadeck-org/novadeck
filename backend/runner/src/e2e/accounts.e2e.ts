import { join } from "node:path"

import type { Install } from "@novadeck/harness-core/harness"

import { AccountReadings, type AskAccount } from "../harnesses/account-limits.js"
import { askProgram } from "../harnesses/limits-reading.js"
import { harnesses } from "../harnesses/registry.js"
import { setups } from "./agents/index.js"
import { describe, e2e, expect, supported } from "./fixture.js"

// The runner's ask for an agent's own account, with no terminal of it open
// (dev-docs/harness-coverage.md, "An account with no terminal open"), made of each real
// harness as the runner makes it: its program found on the sandbox's PATH and run from a
// folder of no project. The sandbox holds no login of the person's and reaches no maker, so
// no harness can tell windows here; what this checks is the system's part, which differs on
// each: that the program starts, as a .cmd file on Windows too, takes its input, held open
// where it needs that, answers or ends within the time an ask is given, and leaves no
// process behind (the fixture fails a test on any left in the sandbox). A harness with
// nothing to ask, which runs on other makers' accounts, is asked nothing.

type Asked = { readonly args: readonly string[]; readonly answer: unknown; readonly ms: number }

// What each harness answers where nobody is signed in: Claude Code and Codex say so
// themselves, which is the whole exchange, there and back; Antigravity prints an error in
// place of its answer, so its release, asked the same way, is what shows it ran.
const signedOut: Readonly<Record<string, unknown>> = { claude: "none", codex: "none", agy: null }

for (const setup of setups) {
  describe.skipIf(!supported)(setup.name, () => {
    const it = e2e(setup)

    it("is asked for its account with no session of it running, and leaves nothing behind", async ({
      e2e: run,
    }) => {
      const { sandbox } = run
      const install: Install = {
        env: sandbox.env,
        home: sandbox.home,
        platform: process.platform,
        plugin: join(sandbox.root, "data", "shell", "plugins", setup.agent),
      }
      const asked: Asked[] = []
      const ask: AskAccount = async (program, reading, env, platform, timeoutMs) => {
        const started = Date.now()
        const answer = await askProgram(program, reading, env, platform, timeoutMs)
        asked.push({ args: reading.args, answer, ms: Date.now() - started })
        return answer
      }
      const readings = new AccountReadings(
        async (agent) => (agent === setup.agent ? install : undefined),
        { ask },
      )
      const client = new AbortController()
      readings.followed(client.signal)
      const reading = harnesses[setup.agent].accountReading
      try {
        if (!reading) {
          await new Promise((resolve) => setTimeout(resolve, 2_000))
          expect(asked).toEqual([])
          return
        }
        const account = () => asked.find(({ args }) => args.join(" ") === reading.args.join(" "))
        await expect.poll(account, { timeout: 60_000, interval: 200 }).toBeDefined()
        // What it said goes to the run's log: the one place a release's change shows.
        console.log(`${setup.name} account ask:`, JSON.stringify(asked))
        // The pinned release is new enough to be asked, where the ask names one.
        if (reading.since)
          expect(asked.find(({ args }) => args[0] === "--version")?.answer).toEqual(
            expect.stringMatching(/^\d+\.\d+/),
          )
        expect(account()!.answer).toEqual(signedOut[setup.agent])
        // Well within the time an ask is given, which ends a program that hangs.
        expect(account()!.ms).toBeLessThan(25_000)
        // No login here, so no windows: nothing is kept, and no terminal came of it.
        expect(readings.list()).toEqual([])
        expect(run.deck.terminals.list()).toEqual([])
      } finally {
        client.abort()
      }
    })
  })
}

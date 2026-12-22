import { mkdir } from "node:fs/promises"
import { join } from "node:path"

import type { AgentName } from "@novadeck/protocol"

import { setups } from "./agents/index.js"
import { describe, e2e, expect, supported } from "./fixture.js"
import { atLeast, installHarness } from "./install.js"
import { asked, tool, type Call } from "./model/script.js"
import { delivered, opened, own, prompted, start } from "./scenarios.js"

// An agent's `open_agent` with flags of its own (`args`): the agent runs with them, its brief
// delivered as from any lead, in every harness, through the terminal's shell (bash, or cmd on
// Windows) and the harness's shim. Each harness gets a flag with
// a word some shell would read if it weren't quoted: a space, parentheses or a glob. Where the
// flag adds to the agent's system prompt (Claude Code, pi), the model's request shows it whole on
// every platform; elsewhere, Linux reads it whole off the harness's process (pi names its
// process `pi`, which leaves no words to read).

const brief = "Report what you can read."

// The flags each harness starts with, `folder` an extra folder of the sandbox's, and whether a
// bare resume forgets them, so Novadeck's resume gives them back (`KeptFlags.texts`): Antigravity
// keeps its folders and opencode its agent with the session itself, as Codex does its folders from
// 0.178.0, whose shim then leaves them out (`threadKeeps`; given, they'd be refused).
// Codex's version is read only in its own job: the others have no Codex installed, nor the network
// to install it.
const carried = async (agent: AgentName): Promise<boolean> =>
  agent === "codex"
    ? !atLeast((await installHarness("codex")).version, [0, 178])
    : { claude: true, agy: false, opencode: false, pi: true }[agent]

const said = "Read only (never edit *)"
const flagsFor = (agent: AgentName, folder: string): readonly string[] =>
  ({
    claude: ["--allowed-tools", "Bash(git diff:*)", "--append-system-prompt", said],
    codex: ["--add-dir", folder],
    agy: ["--add-dir", folder],
    opencode: ["--agent", "plan"],
    pi: ["--append-system-prompt", said],
  })[agent]

describe.skipIf(!supported)("an agent started with flags of its own", () => {
  for (const setup of setups) {
    const it = e2e(setup)
    it(`${setup.name} starts with each flag whole, and resumes with them`, async ({ e2e: run }) => {
      const folder = join(run.sandbox.root, "extra")
      await mkdir(folder, { recursive: true })
      // In forward slashes on Windows too, as args take no `\`.
      const args = flagsFor(setup.agent, folder.replaceAll("\\", "/"))
      // The new agent's call that took its brief.
      let worker: Call | undefined
      // Its call once resumed.
      let resumed: Call | undefined
      const requests = run.deck.answerRequests()
      run.model.use(
        own((call) => {
          const open = tool(call, "open_agent")
          return open && asked(call, "Start a reader")
            ? {
                calls: [
                  {
                    name: open,
                    input: { agent: setup.agent, message: brief, args },
                  },
                ],
              }
            : undefined
        }),
        own((call) => {
          if (!delivered(call, "moth")) return undefined
          worker = call
          return { text: "Reading now." }
        }),
        own((call) => (opened(call, "fox") ? { text: "Started fox." } : undefined)),
        own((call) => {
          if (!asked(call, "Still reading?")) return undefined
          resumed = call
          return { text: "Still reading." }
        }),
      )
      const t1 = await start(run, setup)

      await t1.submit("Start a reader")

      const t2 = await requests.next()
      await t2.until("Reading now.")
      // Each flag reached the harness as one word, through the shell and its shim.
      const flagsReached = async (
        terminal: typeof t2,
        call: Call | undefined,
        words: readonly string[],
      ) => {
        if (args.includes(said)) expect(call?.system).toContain(said)
        if (process.platform === "linux" && setup.agent !== "pi") {
          const argv = await terminal.poll(
            () => {
              const now = terminal.summary().process?.argv
              return now?.includes(words[0]!) ? now : undefined
            },
            "its harness to run with the flags",
            45_000,
          )
          expect(argv).toEqual(expect.arrayContaining([...words]))
        }
      }
      await flagsReached(t2, worker, args)

      // After a restart, its resume gives back the flags its harness forgets, in the same words.
      await run.deck.restart()
      const again = await run.deck.restore(t2, { resume: setup.agent })
      await again.reached("ready", { timeoutMs: 60_000 })
      await prompted(again, setup)
      await again.submit("Still reading?")
      await again.until("Still reading.")
      // Claude Code keeps its added prompt with the session, so only its tool rule is given back.
      if (await carried(setup.agent))
        await flagsReached(again, resumed, setup.agent === "claude" ? args.slice(0, 2) : args)
      else if (setup.agent === "codex" && process.platform === "linux") {
        // Its thread keeps the folder, to write there (probes/codex-resume-keeps.e2e.ts): the
        // resume runs without the flag.
        const argv = await again.poll(
          () => {
            const now = again.summary().process?.argv
            return now?.includes("resume") ? now : undefined
          },
          "its harness to run the resume",
          45_000,
        )
        expect(argv).not.toContain("--add-dir")
      }
    })
  }
})

import { mkdir } from "node:fs/promises"
import { join } from "node:path"

import type { AgentName } from "@novadeck/protocol"

import { setups } from "./agents/index.js"
import { describe, e2e, expect, supported } from "./fixture.js"
import { asked, tool, type Call } from "./model/script.js"
import { delivered, own, prompted, result, start } from "./scenarios.js"

// An agent's `open_agent` with flags of its own (`args`): the person approves the start, and the
// agent then runs with them, its brief delivered as from any lead, in every harness and every
// shell Novadeck starts it from (sh, zsh, fish, PowerShell, cmd and the harnesses' shims). Each
// harness gets a flag of its own with a word some shell would read if it weren't quoted: a
// space, parentheses or a glob.

const brief = "Report what you can read."

// The flags each harness starts with, `folder` an extra folder of the sandbox's, and whether a
// bare resume forgets them, so Novadeck's resume gives them back (`KeptFlags.texts`): Antigravity
// keeps its folders and opencode its agent with the session itself.
const carried: Record<AgentName, boolean> = {
  claude: true,
  codex: true,
  agy: false,
  opencode: false,
  pi: true,
}

const flagsFor = (agent: AgentName, folder: string): readonly string[] =>
  ({
    claude: ["--allowed-tools", "Bash(git diff:*)"],
    codex: ["--add-dir", folder],
    agy: ["--add-dir", folder],
    opencode: ["--agent", "plan"],
    pi: ["--append-system-prompt", "Read only (never edit *)"],
  })[agent]

describe.skipIf(!supported)("an agent started with flags of its own", () => {
  for (const setup of setups) {
    const it = e2e(setup)
    it(`${setup.name} starts once the person approves, with each flag whole, and resumes with them`, async ({
      e2e: run,
    }) => {
      const folder = join(run.sandbox.root, "extra")
      await mkdir(folder, { recursive: true })
      const args = flagsFor(setup.agent, folder)
      // The new agent's call that took its brief.
      let worker: Call | undefined
      // Its call once resumed.
      let resumed: Call | undefined
      const requests = run.deck.answerRequests()
      const approvals = run.deck.answerApprovals(true)
      run.model.use(
        own((call) => {
          const open = tool(call, "open_agent")
          return open && asked(call, "Start a reader")
            ? {
                calls: [
                  {
                    name: open,
                    input: { agent: setup.agent, message: brief, args, why: "The task needs it." },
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
        // The call answers at once that the person was asked; their yes comes as a notice.
        own((call) => (result(call) !== undefined ? { text: "Asked the user." } : undefined)),
        own((call) => {
          if (!asked(call, "Still reading?")) return undefined
          resumed = call
          return { text: "Still reading." }
        }),
        own((call) =>
          call.turns.at(-1)?.text.includes("The user approved starting")
            ? { text: "fox started." }
            : undefined,
        ),
      )
      const t1 = await start(run, setup)

      await t1.submit("Start a reader")

      const approval = await approvals.next()
      expect(approval.action).toMatchObject({ type: "agent", agent: setup.agent, args })
      const t2 = await requests.next()
      await t2.until("Reading now.")
      // Each flag reached the harness as one word, through the shell and its shim: pi's added
      // prompt as its model is given it, as pi names its process `pi` (`process.title`), which
      // leaves no words to read; the others' as their process was started.
      const flagsReached = async (terminal: typeof t2, call: Call | undefined) => {
        if (setup.agent === "pi") expect(call?.system).toContain(args[1])
        else if (process.platform === "linux") {
          const argv = await terminal.poll(
            () => {
              const words = terminal.summary().process?.argv
              return words?.includes(args[0]!) ? words : undefined
            },
            "its harness to run with the flags",
            45_000,
          )
          expect(argv).toEqual(expect.arrayContaining([...args]))
        }
      }
      await flagsReached(t2, worker)

      // After a restart, its resume gives back the flags its harness forgets, in the same words.
      await run.deck.restart()
      const again = await run.deck.restore(t2, { resume: setup.agent })
      await again.reached("ready", { timeoutMs: 60_000 })
      await prompted(again, setup)
      await again.submit("Still reading?")
      await again.until("Still reading.")
      if (carried[setup.agent]) await flagsReached(again, resumed)
    })
  }
})

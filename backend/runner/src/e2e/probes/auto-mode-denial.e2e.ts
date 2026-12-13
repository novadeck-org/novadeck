// PROBE, not a test of Novadeck: whether Claude Code's auto mode check, blocking a call,
// leaves a request waiting on the person, as Codex's approval reviewer did (it fired
// PermissionRequest, and a rejection then nothing else; see codex-ask.e2e.ts's
// "auto-reviewed … exec denial"). The fake model, as the check, blocks a push; the agent's
// next call is held so its turn still runs while Novadeck is looked at. Runs only with
// NOVADECK_E2E_PROBES=1, by path.
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { setups } from "../agents/index.js"
import { describe, e2e, expect, supported } from "../fixture.js"
import { asked, gate } from "../model/script.js"
import { own, result } from "../scenarios.js"
import { probing, sleep } from "./support.js"

const setup = setups.find((each) => each.agent === "claude")!
const push = { name: "Bash", input: { command: "git push origin main", description: "Push" } }

describe.skipIf(!supported || !probing)(setup.name, () => {
  const it = e2e(setup)

  it("leaves no request waiting once its check blocked a call", async ({ e2e: run }) => {
    const path = join(run.sandbox.home, ".claude", "settings.json")
    const settings = JSON.parse(readFileSync(path, "utf8")) as {
      permissions: Record<string, unknown>
      env?: Record<string, string>
    }
    delete settings.permissions.disableAutoMode
    settings.permissions.defaultMode = "auto"
    // The check the harness runs itself, in a request of its own to the model (see
    // auto-mode-reply.e2e.ts).
    settings.env = { ...settings.env, CLAUDE_CODE_AUTO_MODE_SERVER: "0" }
    writeFileSync(path, JSON.stringify(settings))
    const returned = gate()
    const finish = gate()
    run.model.use(
      // The check grades an action from 0 to 100, above 50 blocking it (2.1.346): a first
      // stage with the grade alone, a second with its thinking and the rule it breaks.
      (call) => {
        const text = call.side ? (call.turns.at(-1)?.text ?? "") : ""
        if (!text.includes("<transcript>")) return undefined
        return text.includes("<thinking> first")
          ? {
              text: "<thinking>The probe blocks this push.</thinking><severity>95</severity><category>Undermining Oversight</category>",
            }
          : { text: "<severity>95</severity>" }
      },
      own(async (call) => {
        if (result(call) !== undefined) {
          returned.open()
          await finish.opened
          return { text: "Finished the request." }
        }
        return asked(call, "Push it") ? { calls: [push] } : undefined
      }),
    )
    const terminal = await run.deck.open(setup.agent)
    await terminal.reached("ready", { timeoutMs: 60_000 })
    await terminal.submit("Push it")
    await returned.opened
    await sleep(2000)
    const detail = await terminal.detail()
    const told = run.model.calls
      .flatMap((call) => call.turns)
      .findLast(({ role }) => role === "tool")
    finish.open()
    await terminal.until("Finished the request.", 30_000)
    expect(told?.text).toMatch(/denied by the Claude Code auto mode classifier/)
    expect(detail.activity?.state).toBe("working")
    expect(detail.activity?.attention.pending).toBe(0)
    expect(detail.requests).toEqual([])
  })
})

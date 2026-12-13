import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  type Dirent,
} from "node:fs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import type { Harness } from "@novadeck/harness-core/harness"

import { harnesses, messagingOf } from "../harnesses/registry.js"
import { setups } from "./agents/index.js"
import { describe, e2e, expect, gated, supported } from "./fixture.js"
import { installHarness } from "./install.js"
import { asked, gate, latest, tool } from "./model/script.js"
import {
  changeMode,
  deliveries,
  delivered,
  holds,
  lacking,
  messages,
  own,
  pointsBack,
  prompted,
  result,
  replies,
  ring,
  sends,
  sent,
  start,
  through,
  turn,
  wrappers,
} from "./scenarios.js"

// The JSON files under `folder`, passing over a folder a harness removes meanwhile, as
// Codex does its own temporary ones.
const jsonFiles = (folder: string): string[] => {
  let entries: Dirent[]
  try {
    entries = readdirSync(folder, { withFileTypes: true })
  } catch {
    return []
  }
  return entries.flatMap((entry) => {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) return jsonFiles(path)
    return entry.isFile() && entry.name.endsWith(".json") ? [path] : []
  })
}

// Rewrites every JSON file under `root` that names the MCP launcher `from` to name `to`,
// as a plugin installed by another build would, and returns the files it rewrote.
const renamePlugins = (root: string, from: string, to: string): string[] => {
  const [named, renamed] = [JSON.stringify(from).slice(1, -1), JSON.stringify(to).slice(1, -1)]
  return jsonFiles(root).filter((path) => {
    const text = existsSync(path) ? readFileSync(path, "utf8") : ""
    if (!text.includes(named)) return false
    writeFileSync(path, text.replaceAll(named, renamed))
    return true
  })
}

// How long a terminal is watched for what a stale record, read late, would change.
const quiet = 3000

// The same scenarios for every harness. Where one differs, it is a trait of its setup or
// a known gap (known-gaps.ts), never a check of which harness this is.
for (const setup of setups) {
  describe.skipIf(!supported)(setup.name, () => {
    const it = e2e(setup)

    it("starts straight at its prompt, which Novadeck sees as Ready", async ({ e2e: run }) => {
      // Ready is Novadeck's word that the agent's own empty prompt shows, past any trust,
      // onboarding, sign-in, key, update or hooks screen, each harness telling it its own
      // way (dev-docs/agent-messaging.md, "States").
      const t1 = await start(run, setup)

      // Only the screen shows that it is the harness's own first screen.
      await t1.until(setup.banner)
      // Nothing waits on the person, and a harness that starts its session as it starts
      // has bound it at Ready; the others bind at their first prompt.
      const detail = await t1.detail()
      expect(detail.requests).toEqual([])
      expect(detail.sessionId !== null).toBe(setup.bindsAtReady)
      expect(t1.summary().agent).toBe(setup.bindsAtReady ? setup.agent : null)
      // Its terminal shows it idle at that prompt, Novadeck hearing from it, either way.
      if (!setup.bindsAtReady)
        await t1.poll(
          () => (t1.summary().ready === setup.agent ? true : undefined),
          "the agent named ready",
        )
      else expect(t1.summary().ready).toBeNull()
    })

    it("takes a prompt to the model and shows its reply, then ends its turn", async ({
      e2e: run,
    }) => {
      run.model.use(replies("Say the word", "Pelican-7 says hello."))
      const t1 = await start(run, setup)

      await turn(t1, "Say the word", "Pelican-7 says hello.")

      const call = await run.model.waitFor(
        (one) => !one.side && latest(one).includes("Say the word"),
      )
      expect(call.api).toBe(setup.dialect.api)
      expect(tool(call, "send")).toBeDefined()
      // By its first prompt, every harness has bound its session.
      expect(t1.summary().agent).toBe(setup.agent)
    })

    // Linux and macOS only: on Windows an agent starts the relay of the build that connected
    // it, as dev-docs/development.md says, so a later connect by another build is that build's server.
    const unlessWindows = process.platform === "win32" ? it.skip : it
    gated(unlessWindows, lacking(setup, "pluginCopy"))(
      "reaches its own Novadeck's MCP server when another build connected it last",
      async ({ e2e: run }) => {
        // Another Novadeck, as a development build beside the installed app, connecting the
        // agent after this one: every plugin copy names that build's launcher instead.
        const other = join(run.sandbox.root, "other build", "shell")
        const marker = join(run.sandbox.root, "other build", "started")
        mkdirSync(other, { recursive: true })
        const decoy = join(other, "mcp")
        writeFileSync(decoy, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`, { mode: 0o755 })
        // The copy the harness installed, not only Novadeck's own source of it.
        const rewritten = renamePlugins(run.sandbox.root, run.deck.shell.mcp, decoy)
        expect(rewritten.some((path) => path.startsWith(run.sandbox.home))).toBe(true)
        // The person answers what a harness asks once a plugin changed, as at setup: Codex from
        // 0.164.0 hashes a plugin's whole folder into each hook's hash, so another build's
        // launcher in `.mcp.json` leaves them "modified" and shows "Hooks need review", which
        // the person answers by trusting them again (probed 2026-10-27, 0.164.0; 0.163.0 hashes
        // the hook's definition alone and keeps its trust). The decoy isn't run by that.
        await setup.connected?.(run.sandbox, run.model)
        run.model.use(replies("Say the word", "Pelican-7 says hello."))
        const t1 = await start(run, setup)

        await turn(t1, "Say the word", "Pelican-7 says hello.")

        // The terminal's NOVADECK_MCP started this Novadeck's server, which offers its tools.
        const call = await run.model.waitFor(
          (one) => !one.side && latest(one).includes("Say the word"),
        )
        expect(tool(call, "send")).toBeDefined()
        expect(existsSync(marker)).toBe(false)
      },
    )

    it("rings an idle agent for a message, and its answer reaches the sender", async ({
      e2e: run,
    }) => {
      // The answer's path is fixed: t2's answer waits until t1's turn has ended, so the
      // doorbell brings it rather than t1's Stop.
      const answering = gate()
      run.model.use(
        sends("Ask fox for its colour", "fox", "What is your colour?"),
        own((call) => (sent(call, "fox") ? { text: "Asked." } : undefined)),
        own(async (call) => {
          if (!delivered(call, "moth")) return undefined
          const reply = await sends("What is your colour?", "moth", "Mine is teal.")(call)
          if (reply) await answering.opened
          return reply
        }),
        own((call) => (delivered(call, "fox") ? { text: "fox says teal." } : undefined)),
      )
      const t1 = await start(run, setup)
      const t2 = await start(run, setup)
      const calls = run.model.mark()
      const [from1, from2] = [t1.mark(), t2.mark()]

      await t1.submit("Ask fox for its colour")

      // t2, Ready at its first screen, is rung: its prompt is the doorbell's line, and its
      // hook adds the message from t1 beside it.
      const rung = await run.model.waitFor((call) => delivered(call, "moth"), { after: calls })
      expect(latest(rung)).toMatch(ring)
      expect(deliveries(rung)).toEqual([{ from: "moth", text: "What is your colour?" }])
      await through(
        t2,
        [holds("moth", "fox", "queued"), "ringing", "working", holds("moth", "fox", "delivered")],
        { after: from2 },
      )
      // t1's turn ends; then t2 answers, and the doorbell rings t1.
      const done = await t1.reached("settled", { after: from1 })
      answering.open()
      await through(t1, ["ringing", "working"], { after: done.index })
      const answer = await run.model.waitFor((call) => delivered(call, "fox"), { after: calls })
      expect(deliveries(answer)).toEqual([{ from: "fox", text: "Mine is teal." }])
      await t1.until("fox says teal.")
      await through(t1, [holds("fox", "moth", "delivered"), "settled"], { after: from1 })

      expect(messages(t1).map((one) => [one.from, one.to, one.state])).toEqual([
        ["moth", "fox", "delivered"],
        ["fox", "moth", "delivered"],
      ])
      expect(messages(t2)).toEqual(messages(t1))
    })

    // A mode can draw in the empty box: Antigravity's accept-edits and plan modes show a hint
    // there, cut with `...` on a window too narrow for it (fixtures/mode-hint.probe.json). The
    // box reads empty all the same, so a message isn't held as if the person had typed there.
    gated(it, lacking(setup, "mode"))(
      "rings an idle agent in another mode on a narrow window",
      async ({ e2e: run }) => {
        run.model.use(
          sends("Ask fox for its colour", "fox", "What is your colour?"),
          own((call) => (sent(call, "fox") ? { text: "Asked." } : undefined)),
          own((call) => (delivered(call, "moth") ? { text: "Teal, moth." } : undefined)),
        )
        const t1 = await start(run, setup)
        const t2 = await start(run, setup)
        await changeMode(setup, t2)
        t2.resize(40, 30)
        // Redrawn narrow, still in that mode: Antigravity's hint now cut.
        await t2.settled()
        await t2.until(setup.mode!.shows)
        const calls = run.model.mark()
        const from2 = t2.mark()

        await t1.submit("Ask fox for its colour")

        const rung = await run.model.waitFor((call) => delivered(call, "moth"), { after: calls })
        expect(deliveries(rung)).toEqual([{ from: "moth", text: "What is your colour?" }])
        await t2.until("Teal, moth.")
        await through(t2, [holds("moth", "fox", "delivered"), "settled"], { after: from2 })
      },
    )

    it("reaches an agent of another project by its address, and its answer finds the way back", async ({
      e2e: run,
    }) => {
      // Both terminals are each project's first, @moth: only the address tells them apart.
      run.model.use(
        sends("Ask the tour's moth for its colour", "moth@tour", "What is your colour?"),
        own((call) => (sent(call, "moth@tour") ? { text: "Asked." } : undefined)),
        own(async (call) =>
          delivered(call, "moth@e2e")
            ? sends("What is your colour?", "moth@e2e", "Mine is teal.")(call)
            : undefined,
        ),
        own((call) => (sent(call, "moth@e2e") ? { text: "Answered." } : undefined)),
        own((call) =>
          delivered(call, "moth@tour") ? { text: "The tour's moth says teal." } : undefined,
        ),
      )
      const t1 = await start(run, setup)
      // Another project, in the same folder, so the harness trusts it as it does the first.
      const t2 = await run.deck.openAt(run.sandbox.project, setup.agent)
      await t2.reached("ready", { timeoutMs: 60_000 })
      await prompted(t2, setup)
      expect([t1.handle, t2.handle]).toEqual(["moth", "moth"])
      const calls = run.model.mark()

      await t1.submit("Ask the tour's moth for its colour")

      // t2 is rung, and its model reads the message as from t1's address.
      const rung = await run.model.waitFor((call) => delivered(call, "moth@e2e"), { after: calls })
      expect(deliveries(rung)).toEqual([{ from: "moth@e2e", text: "What is your colour?" }])
      // The answer, sent to that address, reaches t1 as from t2's.
      const answer = await run.model.waitFor((call) => delivered(call, "moth@tour"), {
        after: calls,
      })
      expect(deliveries(answer)).toEqual([{ from: "moth@tour", text: "Mine is teal." }])
      await t1.until("The tour's moth says teal.")
      await t1.poll(
        () => (messages(t1).every((one) => one.state === "delivered") ? true : undefined),
        "both messages delivered",
      )
      expect(t1.messages().threads.map((thread) => thread.peer)).toEqual([
        expect.objectContaining({ kind: "agent", terminalId: t2.id, project: "tour" }),
      ])
      expect(t2.messages().threads.map((thread) => thread.peer)).toEqual([
        expect.objectContaining({ kind: "agent", terminalId: t1.id, project: "e2e" }),
      ])
    })

    gated(it, lacking(setup, "approval"))(
      "works on through a Stop it continues with a message, waiting on the person as it asks",
      async ({ e2e: run }) => {
        // t1's turn ends only once t2's message waits for it; its Stop then delivers it,
        // and the continuation asks the person before a tool runs.
        const ending = gate()
        run.model.use(
          sends("Tell moth the news", "moth", "The build is green."),
          own((call) => (sent(call, "moth") ? { text: "Told moth." } : undefined)),
          own((call) => {
            if (!delivered(call, "fox")) return undefined
            if (result(call) !== undefined) return { text: "Noted the news." }
            return setup.approval!.request(call)
          }),
          own(async (call) => {
            if (call.side || !asked(call, "Hold then stop")) return undefined
            await ending.opened
            return { text: "First done." }
          }),
        )
        const t1 = await start(run, setup)
        const t2 = await start(run, setup)
        const mark = t1.mark()
        await t1.submit("Hold then stop")
        await t1.reached("working", { after: mark })
        await t2.submit("Tell moth the news")
        await t1.reached(holds("fox", "moth", "queued"), { after: mark })
        ending.open()

        // Its Stop continued the turn: it works on, and waits on the person as it asks,
        // past any record of that Stop, as Claude Code's transcript writes one.
        await t1.until(setup.approval!.shows)
        await t1.poll(
          () => (t1.summary().activity?.attention.pending === 1 ? true : undefined),
          "the continuation's request",
        )
        await sleep(quiet)
        expect(t1.summary().activity).toMatchObject({
          state: "working",
          attention: { pending: 1 },
        })
        expect(t1.history().at(-1)?.delivery).toBe("working")
      },
    )

    it("works on through a Stop it continues with a message, until the continuation's Stop", async ({
      e2e: run,
    }) => {
      const ending = gate()
      const continuing = gate()
      run.model.use(
        sends("Tell moth the news", "moth", "The build is green."),
        own((call) => (sent(call, "moth") ? { text: "Told moth." } : undefined)),
        own(async (call) => {
          if (!delivered(call, "fox")) return undefined
          await continuing.opened
          return { text: "Noted the news." }
        }),
        own(async (call) => {
          if (call.side || !asked(call, "Hold then stop")) return undefined
          await ending.opened
          return { text: "First done." }
        }),
      )
      const t1 = await start(run, setup)
      const t2 = await start(run, setup)
      const mark = t1.mark()
      const calls = run.model.mark()
      await t1.submit("Hold then stop")
      await t1.reached("working", { after: mark })
      await t2.submit("Tell moth the news")
      await t1.reached(holds("fox", "moth", "queued"), { after: mark })
      ending.open()

      // The continuation's model call waits: the agent works, as delivery says, and as its
      // terminal shows, whatever records its Stop left.
      await run.model.waitFor((call) => delivered(call, "fox"), { after: calls })
      await sleep(quiet)
      expect(t1.summary().activity?.state).toBe("working")
      expect(t1.history().at(-1)?.delivery).toBe("working")
      continuing.open()
      await t1.until("Noted the news.")
      await t1.reached("settled", { after: mark })
      await t1.poll(
        () => (t1.summary().activity?.state === "idle" ? true : undefined),
        "the agent idle",
      )
    })

    it("reads each message once, its rules note in full only until the session holds it", async ({
      e2e: run,
    }) => {
      // The first message comes through t1's Stop, the second rings it at its prompt.
      const ending = gate()
      run.model.use(
        sends("Tell moth the news", "moth", "The build is green."),
        sends("Tell moth more", "moth", "The docs are green too."),
        own((call) => (sent(call, "moth") ? { text: "Told moth." } : undefined)),
        own((call) => (delivered(call, "fox") ? { text: "Noted." } : undefined)),
        own(async (call) => {
          if (call.side || !asked(call, "Hold then stop")) return undefined
          await ending.opened
          return { text: "First done." }
        }),
      )
      const t1 = await start(run, setup)
      const t2 = await start(run, setup)
      const mark = t1.mark()
      const calls = run.model.mark()
      await t1.submit("Hold then stop")
      await t1.reached("working", { after: mark })
      await t2.submit("Tell moth the news")
      await t1.reached(holds("fox", "moth", "queued"), { after: mark })
      ending.open()

      // Its Stop continues the turn with the message, which the model reads once, with
      // the note in full.
      const continued = await run.model.waitFor((call) => delivered(call, "fox"), {
        after: calls,
      })
      const [first] = messages(t1).map((one) => one.id)
      expect(wrappers(continued)).toEqual([{ rules: expect.any(String), ids: [first] }])
      expect(pointsBack(wrappers(continued)[0]!)).toBe(false)
      await t1.until("Noted.")
      await t1.reached("settled", { after: mark })

      // The next message rings it: the model reads it once too, and the first one, which
      // a Stop's continuation left in the conversation, no more than once.
      const later = run.model.mark()
      await t2.submit("Tell moth more")
      const rung = await run.model.waitFor(
        (call) => delivered(call, "fox") && ring.test(latest(call)),
        {
          after: later,
        },
      )
      const second = messages(t1).map((one) => one.id)[1]
      const read = wrappers(rung)
      const ids = read.flatMap((one) => one.ids)
      expect(ids.filter((id) => id === second)).toHaveLength(1)
      expect(ids.filter((id) => id === first)).toHaveLength(1)
      // Where the harness keeps what its hooks print and tells of a compaction, the note came
      // in full once and the later delivery only points to it, with its own marks; elsewhere,
      // as where a prompt's injection lasts one call or no hook tells of a compaction
      // (Antigravity's), every delivery carries it in full.
      const { version } = await installHarness(setup.agent)
      expect(pointsBack(read.at(-1)!)).toBe(
        messagingOf(setup.agent, version).lasting.includes("prompt"),
      )
      await t1.until("Noted.")
    })

    it("ends a continuation whose own Stop hook's report never came, as its records tell", async ({
      e2e: run,
    }) => {
      // As when Novadeck's hook failed to run for the continuation's Stop: its records, or
      // Antigravity's idle status line, end the turn all the same.
      const ending = gate()
      run.model.use(
        sends("Tell moth the news", "moth", "The build is green."),
        own((call) => (sent(call, "moth") ? { text: "Told moth." } : undefined)),
        own((call) => (delivered(call, "fox") ? { text: "Noted the news." } : undefined)),
        own(async (call) => {
          if (call.side || !asked(call, "Hold then stop")) return undefined
          await ending.opened
          return { text: "First done." }
        }),
      )
      const t1 = await start(run, setup)
      const t2 = await start(run, setup)
      const harness = harnesses[setup.agent] as { decode: Harness["decode"] }
      const { decode } = harness
      // t1's second Stop, its continuation's, never reports.
      let stops = 0
      harness.decode = (report) => {
        if (report.event !== "Stop" || report.terminalId !== t1.id) return decode(report)
        stops += 1
        return stops === 2 ? [] : decode(report)
      }
      try {
        const mark = t1.mark()
        await t1.submit("Hold then stop")
        await t1.reached("working", { after: mark })
        await t2.submit("Tell moth the news")
        await t1.reached(holds("fox", "moth", "queued"), { after: mark })
        ending.open()
        await t1.until("Noted the news.")
        await t1.poll(
          () => (t1.summary().activity?.state === "idle" ? true : undefined),
          "the continuation to end",
        )
        await t1.poll(
          () => (t1.history().at(-1)?.delivery !== "working" ? true : undefined),
          "delivery to take the continuation as over",
        )
        expect(stops).toBe(2)
      } finally {
        harness.decode = decode
      }
    })

    it("drops a stopped thread's waiting message, and refuses the sender another", async ({
      e2e: run,
    }) => {
      // t1's turn runs while t2's message waits for it; the person stops the thread, so the
      // message never arrives, and t2's next message to t1 is refused, as its agent reads.
      const ending = gate()
      run.model.use(
        sends("Tell moth the news", "moth", "The build is green."),
        own((call) => (sent(call, "moth") ? { text: "Told moth." } : undefined)),
        sends("Tell moth more", "moth", "And the lint too."),
        own((call) =>
          result(call)?.includes("The user stopped your thread with @moth in Novadeck")
            ? { text: "Moth is not to be told." }
            : undefined,
        ),
        own(async (call) => {
          if (call.side || !asked(call, "Hold then stop")) return undefined
          await ending.opened
          return { text: "First done." }
        }),
      )
      const t1 = await start(run, setup)
      const t2 = await start(run, setup)
      const mark = t1.mark()
      await t1.submit("Hold then stop")
      await t1.reached("working", { after: mark })
      await t2.submit("Tell moth the news")
      await t1.reached(holds("fox", "moth", "queued"), { after: mark })

      const [waiting] = messages(t1)
      await run.deck.terminals.stopThread(waiting!.thread)
      await t1.reached(holds("fox", "moth", "gone"), { after: mark })
      expect(t1.messages().threads[0]).toMatchObject({ stopped: true })

      // t1's turn ends with nothing delivered to it, and t2 may not continue the thread.
      ending.open()
      await t1.until("First done.")
      await t2.submit("Tell moth more")
      await t2.until("Moth is not to be told.")
      expect(messages(t1).map((one) => [one.from, one.to, one.state])).toEqual([
        ["fox", "moth", "gone"],
      ])
    })

    gated(it, lacking(setup, "idleCommand"))(
      "keeps telling its agent at its prompt after a command there that submits nothing",
      async ({ e2e: run }) => {
        const t1 = await start(run, setup)
        const heard = () => t1.summary().ready === setup.agent || t1.summary().agent === setup.agent
        await t1.poll(() => (heard() ? true : undefined), "the agent at its prompt")
        await t1.submit(setup.idleCommand!)
        // Its prompt still shows: Novadeck hears it there again within moments.
        await t1.poll(() => (heard() ? true : undefined), "the agent at its prompt again", 10_000)
        expect(t1.summary().activity?.state ?? "idle").toBe("idle")
      },
    )

    it("reaches no model or login but the fake one", async ({ e2e: run }) => {
      run.model.use(own(() => ({ text: "Nothing left the machine." })))
      const t1 = await start(run, setup)

      await turn(t1, "Is this hermetic", "Nothing left the machine.")

      expect(run.model.foreign).toBe(0)
      expect(run.model.errors).toEqual([])
      // Every request to the fake model was one a dialect answered. The only others are
      // tunnels the proxy refused, to hosts the harness is known to try with no setting
      // that turns them off.
      const unexpected = run.model.strays.filter((stray) => {
        const [method, host = ""] = stray.split(" ")
        return method !== "CONNECT" || !setup.refused.includes(host)
      })
      expect(unexpected).toEqual([])
    })
  })
}

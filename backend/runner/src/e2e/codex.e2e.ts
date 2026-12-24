import { execFileSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import { sideToggle } from "@novadeck/harness-codex/box"
import { isEmpty } from "@novadeck/tui-input/box"

import { harnesses } from "../harnesses/registry.js"
import { codex } from "./agents/codex.js"
import { poll, type DeckTerminal } from "./deck.js"
import { describe, e2e, expect, supported } from "./fixture.js"
import { asked, gate, latest, type Call } from "./model/script.js"
import {
  deliveries,
  delivered,
  holds,
  messages,
  own,
  replies,
  result,
  ring,
  sends,
  sent,
  start,
  through,
  turn,
  unrung,
} from "./scenarios.js"

// What only Codex needs beyond the shared scenarios (messaging.e2e.ts).

const it = e2e(codex)
const box = harnesses.codex.box!

/**
 * Whether macOS asks for less motion (Reduce motion), which Codex follows; never
 * elsewhere, nor where the setting can't be read.
 */
const reducedMotion = (): boolean => {
  if (process.platform !== "darwin") return false
  try {
    return (
      execFileSync("defaults", ["read", "com.apple.universalaccess", "reduceMotion"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim() === "1"
    )
  } catch {
    return false
  }
}

/** Ten rows in a row holding braille, as Codex draws its logo. */
const logo = /(?:^.*[⠀-⣿].*\n){10}/m

// What it shows of a `/side` conversation: over the whole screen, its footer, its keys spelled
// out in 0.159.3 (ctrl+/) and abbreviated in 0.161.0 (^/), Ctrl-C archiving it from 0.171.0;
// from 0.171.0 on a screen of 100 columns or more, its tab, in a sidebar beside the root's pane.
const side =
  /Side from main thread · (?:ctrl\+|\^|⌃)\/ to switch · (?:ctrl\+|\^|⌃)c to (?:close|archive)|│ Side chat\s+×/

/**
 * Whether the root's box has the focus, empty, as Codex's box profile reads it: the cursor in the
 * root's pane, never the sidebar's, and no side conversation over the whole screen. Its footer's
 * "^/ for side" may not show: a long folder (a Windows runner's temp path) pushes it out of a
 * 79-column pane (#1123, CI 2026-11-20).
 */
const rootInFocus = async (terminal: DeckTerminal): Promise<true | undefined> => {
  const screen = await terminal.screenText()
  if (!screen || box.overlay(screen)) return undefined
  const read = box.read(screen)
  return read && isEmpty(read) ? true : undefined
}

// How long a terminal is watched for a binding that mustn't change once a turn is done.
const quiet = 3000

// What its approval dialog says of the thread asking, for a spawned agent's: the id's last
// segment from 0.167.0, which agents spawned together don't share; from 0.174.0 its nickname, as
// spawn_agent's result gives it (seen in CI, 2026-12-04).
const thread = ({ agent_id, nickname }: Spawned) =>
  new RegExp(`Thread: (?:Agent \\(${agent_id.slice(-12)}\\)|${nickname}\\s*$)`, "m")

/** What spawn_agent answers the model. */
type Spawned = { readonly agent_id: string; readonly nickname: string }

/** Whether the call is of the spawned agent's own conversation, which its task began. */
const helper = (call: Call): boolean =>
  call.turns.some((one) => one.role === "user" && one.text.includes("Helper task"))

/**
 * The records of a spawned agent's own rollout, which Codex files beside its root's under
 * the agent's id (`rollout-<time>-<agent id>.jsonl`), as Novadeck follows it.
 */
const rollout = (
  home: string,
  agentId: string,
): readonly { type?: string; payload?: { type?: string } }[] => {
  const sessions = join(home, ".codex", "sessions")
  const files = readdirSync(sessions, { recursive: true, encoding: "utf8" }).filter((one) =>
    one.endsWith(`-${agentId}.jsonl`),
  )
  expect(files).toHaveLength(1)
  return readFileSync(join(sessions, files[0]!), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as { type?: string; payload?: { type?: string } })
}

describe.skipIf(!supported)("Codex", () => {
  // Wide and tall enough, Codex draws a logo on its first screen while its box is empty,
  // and erases it as anything lands there: the doorbell's test paste changes rows far
  // from its line, which it accepts only as text vanishing whole (dev-docs/agent-messaging.md,
  // "The doorbell").
  it("rings a Codex still at its first screen", async ({ e2e: run, skip }) => {
    run.model.use(
      sends("Ask fox for the code word", "fox", "What is the code word?"),
      own((call) => (sent(call, "fox") ? { text: "Asked." } : undefined)),
      own((call) => (delivered(call, "moth") ? { text: "Heron." } : undefined)),
    )
    const t1 = await start(run, codex)
    const t2 = await start(run, codex)
    // The case this covers: the logo shows as t2 is rung. On Windows Codex draws it on some
    // machines and not others (on GitHub's Windows Server 2025 runners, never; seen
    // 2026-10-09, 0.159.3): where it draws none, the case isn't there to test. Elsewhere it
    // draws none while a warning's banner shows, nor where macOS asks for less motion;
    // should it not, the failure says why.
    if (process.platform === "win32") {
      if (
        !(await t2.until(logo, 10_000).then(
          () => true,
          () => false,
        ))
      )
        skip("Codex drew no logo on this Windows machine, so there is no first screen to ring")
    } else
      await t2.until(logo).catch(async (error: unknown) => {
        if (reducedMotion())
          throw new Error(
            "Codex draws no logo where macOS asks for less motion: turn Reduce motion off (System Settings › Accessibility › Display)",
            { cause: error },
          )
        if (!/\d+ warnings?/.test(await t2.screen())) throw error
        t2.press("\x1bOQ")
        await new Promise((resolve) => setTimeout(resolve, 1000))
        throw new Error(`Codex drew no logo, warning:\n${await t2.screen()}`, { cause: error })
      })
    const calls = run.model.mark()
    const mark = t2.mark()

    await t1.submit("Ask fox for the code word")

    await through(t2, ["ringing", "working"], { after: mark })
    const rung = await run.model.waitFor((call) => delivered(call, "moth"), { after: calls })
    expect(latest(rung)).toMatch(ring)
    expect(deliveries(rung)).toEqual([{ from: "moth", text: "What is the code word?" }])
    await t2.until("Heron.")
    await through(t2, [holds("moth", "fox", "delivered"), "settled"], { after: mark })
    expect(messages(t2).map((one) => one.state)).toEqual(["delivered"])
  })

  // `/side` forks a thread, which Codex shows in place of the root's (from 0.171.0 on a screen of
  // 100 columns or more beside it), its title naming it. Up to 0.170.0 the thread is ephemeral
  // by default: it takes no writer lock, and its hooks name no transcript. From 0.171.0 Codex
  // keeps it, with a lock and a rollout whose first record says it is a side conversation, which
  // its `SessionStart` names (dev-docs/agent-messaging.md, "Per harness"). The person asks it
  // something on the side, then goes back to the root with Ctrl-/. The person's keys opening it leave the terminal Drafting, so nothing
  // rings the side conversation's box, and their next prompt in the root delivers.
  it("keeps its session bound through a /side conversation, and delivers at the root's next prompt", async ({
    e2e: run,
  }) => {
    run.model.use(
      replies("Remember the word heron", "Remembered."),
      replies("Ask on the side", "Answered on the side."),
      own((call) =>
        asked(call, "Back at the root") ? { text: "Back, with fox's news." } : undefined,
      ),
      sends("Tell moth the news", "moth", "The build is green."),
      own((call) => (sent(call, "moth") ? { text: "Told moth." } : undefined)),
    )
    const t1 = await start(run, codex)
    await turn(t1, "Remember the word heron", "Remembered.")
    const root = (await t1.detail()).sessionId
    expect(root).not.toBeNull()
    const t2 = await start(run, codex)
    const calls = run.model.mark()
    const mark = t1.mark()

    // The person opens a side conversation: its title names the fork, which no new root's lock
    // confirms (from 0.171.0 its lock comes with a side conversation's rollout), so the root
    // stays bound past the title's check.
    await t1.submit("/side")
    await t1.until(side)
    await t2.submit("Tell moth the news")
    await t2.until("Told moth.")
    await t1.reached(holds("fox", "moth", "queued"), { after: mark })
    await sleep(unrung)
    expect((await t1.detail()).sessionId).toBe(root)
    // Their keys left it Drafting: the message waits, never rung into the side box.
    const viewing = t1
      .history()
      .slice(mark)
      .map((one) => one.delivery)
    expect(viewing).toContain("drafting")
    expect(viewing).not.toContain("ringing")
    expect(viewing).not.toContain("unbound")
    expect(run.model.calls.slice(calls).filter((call) => latest(call).match(ring))).toEqual([])

    // The side conversation's first prompt starts its own session, which says `fork`: the
    // root stays bound, and its hooks get nothing.
    await t1.submit("Ask on the side")
    const aside = await run.model.waitFor((call) => !call.side && asked(call, "Ask on the side"), {
      after: calls,
    })
    expect(deliveries(aside)).toEqual([])
    await t1.until("Answered on the side.")
    await sleep(quiet)
    expect((await t1.detail()).sessionId).toBe(root)
    expect(t1.summary().agent).toBe("codex")
    expect(messages(t1).map((one) => one.state)).toEqual(["queued"])

    // Back at the root, the side conversation kept, the person's next prompt carries the message.
    t1.press(sideToggle())
    await poll(() => rootInFocus(t1), "the root's empty box in focus")
    await t1.submit("Back at the root")
    const back = await run.model.waitFor((call) => delivered(call, "fox"), { after: calls })
    expect(asked(back, "Back at the root")).toBe(true)
    expect(deliveries(back)).toEqual([{ from: "fox", text: "The build is green." }])
    // In the root's own conversation, which never held the side question.
    expect(
      back.turns.some((one) => one.role === "user" && one.text.includes("Remember the word heron")),
    ).toBe(true)
    expect(
      back.turns.some((one) => one.role === "user" && one.text.includes("Ask on the side")),
    ).toBe(false)
    await t1.until("Back, with fox's news.")
    await through(t1, [holds("fox", "moth", "delivered"), "settled"], { after: mark })
    expect((await t1.detail()).sessionId).toBe(root)
  })
  // A spawned agent runs on with the root idle, its activity still listing it (#325): a
  // message sent then rings the root at its empty box, delivered once, the agent held.
  // From 0.180.0 Codex takes `/new` while a turn runs: it shows the new thread's prompt at once, and
  // the old thread's turn runs on behind it, its hooks from the same process.
  it("leaves its session for the one /new starts while a turn runs", async ({ e2e: run }) => {
    const finishing = gate()
    run.model.use(
      own(async (call) => {
        if (!asked(call, "Hold the line")) return undefined
        await finishing.opened
        return { text: "Held it." }
      }),
      sends("Ask moth for the word", "moth", "Which word did you keep?"),
      own((call) => (sent(call, "moth") ? { text: "Asked." } : undefined)),
      own((call) => (delivered(call, "fox") ? { text: "None, I am new here." } : undefined)),
    )
    const t1 = await start(run, codex)
    const calls = run.model.mark()
    await t1.submit("Hold the line")
    await run.model.waitFor((call) => !call.side && asked(call, "Hold the line"), { after: calls })
    await t1.reached("working")
    const before = (await t1.detail()).sessionId
    expect(before).not.toBeNull()
    const mark = t1.mark()

    await t1.submit("/new")
    await t1.reached("ready", { after: mark })
    await t1.poll(
      async () => ((await t1.detail()).sessionId !== before ? true : undefined),
      "the session whose turn runs on to be left",
    )

    // The old turn ends unseen: nothing it reports brings its session back.
    finishing.open()
    await sleep(quiet)
    expect((await t1.detail()).sessionId).not.toBe(before)
    expect(t1.history().at(-1)?.delivery).toBe("ready")

    const t2 = await start(run, codex)
    await t2.submit("Ask moth for the word")
    const rung = await run.model.waitFor((call) => delivered(call, "fox"), { after: calls })
    expect(
      rung.turns.some((one) => one.role === "user" && one.text.includes("Hold the line")),
    ).toBe(false)
    await t1.until("None, I am new here.")
    const after = (await t1.detail()).sessionId
    expect(after).not.toBeNull()
    expect(after).not.toBe(before)
  })

  // A prompt pasted or sent from the chat right after `/new` beats the check of the title: the
  // new thread's `SessionStart`, a `startup` of the same process, tells instead.
  it("binds the session /new starts by a first prompt that comes at once", async ({ e2e: run }) => {
    const finishing = gate()
    const answering = gate()
    run.model.use(
      own(async (call) => {
        if (!asked(call, "Hold the line")) return undefined
        await finishing.opened
        return { text: "Held it." }
      }),
      own(async (call) => {
        if (!asked(call, "First words")) return undefined
        await answering.opened
        return { text: "Heard them." }
      }),
    )
    const t1 = await start(run, codex)
    const calls = run.model.mark()
    await t1.submit("Hold the line")
    await run.model.waitFor((call) => !call.side && asked(call, "Hold the line"), { after: calls })
    await t1.reached("working")
    const before = (await t1.detail()).sessionId

    await t1.submit("/new")
    await t1.submit("First words")
    await run.model.waitFor((call) => !call.side && asked(call, "First words"), { after: calls })
    const after = await t1.poll(async () => {
      const { sessionId } = await t1.detail()
      return sessionId !== null && sessionId !== before ? sessionId : undefined
    }, "the new session bound")
    finishing.open()
    await sleep(quiet)
    expect((await t1.detail()).sessionId).toBe(after)
    expect(t1.history().at(-1)?.delivery).toBe("working")
    const mark = t1.mark()
    answering.open()
    await t1.reached("settled", { after: mark })
    expect((await t1.detail()).sessionId).toBe(after)
  })

  it("never goes back to a session whose turn compacts behind two later ones", async ({
    e2e: run,
  }) => {
    const finishing = gate()
    let steps = 0
    run.model.use(
      own(async (call) => {
        if (!call.turns.some((one) => one.role === "user" && one.text.includes("Hold the line")))
          return undefined
        steps += 1
        if (steps === 1) await finishing.opened
        return steps < 4 ? codex.shell!.run(call, `echo step ${steps}`) : { text: "Held it." }
      }),
      replies("First words", "Heard them."),
    )
    // Every call of the old turn is over the limit, so it compacts between its steps.
    const t1 = await run.deck.open("codex -c model_auto_compact_token_limit=1")
    await t1.reached("ready", { timeoutMs: 60_000 })
    await t1.submit("Hold the line")
    await t1.reached("working")
    await t1.poll(() => (steps > 0 ? true : undefined), "the old turn's first call")
    let mark = t1.mark()
    await t1.submit("/new")
    await t1.reached("ready", { after: mark })
    mark = t1.mark()
    await t1.submit("First words")
    await t1.until("Heard them.")
    await t1.reached("settled", { after: mark })
    const second = (await t1.detail()).sessionId
    mark = t1.mark()
    await t1.submit("/new")
    await t1.reached("ready", { after: mark })
    finishing.open()
    await t1.poll(() => (steps >= 4 ? true : undefined), "the old turn to run on")
    await sleep(quiet)
    expect(second).not.toBeNull()
    expect((await t1.detail()).sessionId).toBeNull()
    expect(t1.history().at(-1)?.delivery).toBe("ready")
  })

  it("rings it while an agent it spawned runs on, delivering once", async ({ e2e: run }) => {
    const finishing = gate()
    const task = "Helper task: wait for the build"
    const owns = (call: Call) =>
      !call.side && call.turns.some((one) => one.role === "user" && one.text.includes(task))
    run.model.use(
      own(async (call) => {
        if (!owns(call)) return undefined
        await finishing.opened
        return { text: "Helper done." }
      }),
      own((call) => {
        const spawn = call.tools.find((offered) => offered.endsWith("spawn_agent"))
        if (!spawn || !asked(call, "Spawn a helper")) return undefined
        return { calls: [{ name: spawn, input: { message: task } }] }
      }),
      own((call) => (result(call)?.includes('"agent_id"') ? { text: "Spawned it." } : undefined)),
      sends("Tell moth the news", "moth", "The build is green."),
      own((call) => (sent(call, "moth") ? { text: "Told moth." } : undefined)),
      own((call) => (delivered(call, "fox") ? { text: "Noted the news." } : undefined)),
    )
    const t1 = await start(run, codex)
    const t2 = await start(run, codex)
    const calls = run.model.mark()

    await turn(t1, "Spawn a helper", "Spawned it.")
    await run.model.waitFor(owns, { after: calls })
    await t1.poll(
      () =>
        t1.summary().activity?.state === "idle" && t1.summary().activity?.subagents.length === 1
          ? true
          : undefined,
      "the root idle, its spawned agent listed",
    )
    const stopped = t1.mark()

    await t2.submit("Tell moth the news")
    await t2.until("Told moth.")
    const rung = await run.model.waitFor((call) => delivered(call, "fox"), { after: calls })
    expect(latest(rung)).toMatch(ring)
    expect(deliveries(rung)).toEqual([{ from: "fox", text: "The build is green." }])
    await t1.until("Noted the news.")
    await through(t1, ["ringing", "working", holds("fox", "moth", "delivered"), "settled"], {
      after: stopped,
    })

    // The agent ends; nothing more is delivered, nothing waits.
    finishing.open()
    await sleep(quiet)
    expect(run.model.calls.slice(calls).filter((call) => delivered(call, "fox"))).toHaveLength(1)
    expect(messages(t1).map((one) => one.state)).toEqual(["delivered"])
  })

  // A spawned agent's approval dialog shows in its root's screen, naming its thread. Esc on
  // it fires no hook (no Interrupt, no SubagentStop) and aborts only that agent's turn,
  // which only its own rollout records, `turn_aborted`; Novadeck follows that rollout while
  // the agent runs (dev-docs/agent-messaging.md, "What counts"). The root's turn has ended,
  // so nothing else would ever say the dialog is gone.
  it("never rings while a spawned agent's request waits, and rings once its rollout records Esc on it", async ({
    e2e: run,
  }) => {
    run.model.use(
      own((call) => {
        const spawn = call.tools.find((offered) => offered.endsWith("spawn_agent"))
        if (!spawn || !asked(call, "Spawn a helper")) return undefined
        return { calls: [{ name: spawn, input: { message: "Helper task: echo outside" } }] }
      }),
      own((call) => (result(call)?.includes('"agent_id"') ? { text: "Spawned it." } : undefined)),
      own((call) => (asked(call, "Helper task") ? codex.approval!.request(call) : undefined)),
      sends("Tell moth the news", "moth", "The build is green."),
      own((call) => (sent(call, "moth") ? { text: "Told moth." } : undefined)),
      own((call) => (delivered(call, "fox") ? { text: "Noted the news." } : undefined)),
    )
    const t1 = await start(run, codex)
    const t2 = await start(run, codex)
    const calls = run.model.mark()
    const mark = t1.mark()

    // The root spawns an agent and its turn ends; the agent's command asks, its dialog in
    // the root's screen, and Novadeck sees the request waiting.
    await turn(t1, "Spawn a helper", "Spawned it.")
    const spawned = await run.model.waitFor(
      (call) => !call.side && result(call)?.includes('"agent_id"') === true,
      { after: calls },
    )
    const agent = JSON.parse(result(spawned)!) as Spawned
    const agentId = agent.agent_id
    await t1.until(codex.approval!.shows)
    await t1.until(thread(agent))
    const waiting = await t1.poll(async () => {
      const detail = await t1.detail()
      return detail.requests.length > 0 ? detail : undefined
    }, "Novadeck to see the spawned agent's request")
    expect(waiting.requests).toHaveLength(1)
    expect(waiting.activity?.attention?.pending).toBe(1)
    const asking = waiting.requests[0]!.actor
    expect(waiting.actors.find((one) => one.ref === asking)?.role).toBe("subagent")
    expect(waiting.activity?.subagents.map((one) => one.id)).toEqual([asking])

    // t2's message waits for it, past the doorbell's settle window: t1 is never rung.
    await t2.submit("Tell moth the news")
    await t2.until("Told moth.")
    const queued = await t1.reached(holds("fox", "moth", "queued"), { after: mark })
    await sleep(unrung)
    expect(
      t1
        .history()
        .slice(queued.index)
        .map((one) => one.delivery),
    ).not.toContain("ringing")
    expect(messages(t1).map((one) => one.state)).toEqual(["queued"])
    expect((await t1.detail()).requests).toHaveLength(1)
    expect(run.model.calls.slice(calls).filter((call) => latest(call).match(ring))).toEqual([])
    await t1.until(thread(agent))

    // The person presses Esc on the dialog, never Enter: Codex aborts the agent's turn,
    // which its own rollout records, the dialog gone from the screen.
    const pressed = t1.mark()
    await t1.escape()
    const after = await t1.poll(async () => {
      const detail = await t1.detail()
      return detail.requests.length === 0 ? detail : undefined
    }, "Novadeck to take the spawned agent's request as settled")
    expect(after.activity?.attention?.pending ?? 0).toBe(0)
    // Its turn aborted, which ends it as its stop would: its thread stays open, and a
    // later turn of it would show it again.
    expect(after.activity?.subagents).toEqual([])
    expect(thread(agent).test(await t1.screen())).toBe(false)
    const records = rollout(run.sandbox.home, agentId)
    expect(
      records.some((one) => one.type === "event_msg" && one.payload?.type === "turn_aborted"),
    ).toBe(true)

    // Then t1 is rung, and its hook delivers.
    const rung = await run.model.waitFor((call) => delivered(call, "fox"), { after: calls })
    expect(latest(rung)).toMatch(ring)
    expect(deliveries(rung)).toEqual([{ from: "fox", text: "The build is green." }])
    await t1.until("Noted the news.")
    await through(t1, ["ringing", "working", holds("fox", "moth", "delivered"), "settled"], {
      after: pressed,
    })
    // The command never ran: no call of the agent's conversation ever looked at its result.
    expect(
      run.model.calls.slice(calls).filter((call) => helper(call) && result(call) !== undefined),
    ).toEqual([])
  })
})

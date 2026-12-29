import { setTimeout as sleep } from "node:timers/promises"

import { setups } from "./agents/index.js"
import type { DeckTerminal } from "./deck.js"
import { describe, e2e, expect, supported, type E2E } from "./fixture.js"
import { asked, text, tool } from "./model/script.js"
import { delivered, own, replies, result, sends, sent, start, turn, unrung } from "./scenarios.js"

// Claude Code's ← at an empty prompt opens its agents view and moves the conversation into its
// background service, which every terminal shares (terminals/binding/moved.ts). Claude Code's
// alone: no other harness runs a terminal's session elsewhere.

type Inside = {
  readonly records: ReadonlyMap<
    string,
    {
      readonly token: string
      readonly bound: {
        readonly binding: {
          readonly sessionId: string
          readonly instance: string | null
          readonly moved?: { readonly job: string }
        }
      } | null
    }
  >
}

const binding = (run: E2E, terminal: DeckTerminal) =>
  (run.deck.terminals as unknown as Inside).records.get(terminal.id)?.bound?.binding

/** ← at the empty prompt, then Enter on the session it moved, back in it. */
const leave = async (terminal: DeckTerminal): Promise<void> => {
  // The view takes ← only once the turn is over and its box is drawn again.
  await sleep(1_000)
  await terminal.confirm("enter to open", async () => {
    terminal.press("\x1b[D")
    await terminal.until("describe a task")
    await sleep(1_500)
  })
  await sleep(1_500)
}

/** Leaves Claude Code for the shell: twice Ctrl+C for the session's view, then for the agents'. */
const quit = async (run: E2E, terminal: DeckTerminal): Promise<void> => {
  for (let pressed = 0; pressed < 6 && binding(run, terminal) !== undefined; pressed += 1) {
    terminal.press("\x03")
    // eslint-disable-next-line no-await-in-loop -- Each press answers what the last one showed.
    await sleep(700)
  }
  await expect.poll(() => binding(run, terminal), { timeout: 10_000 }).toBeUndefined()
}

/** Starts Claude Code with none of Novadeck's variables, as another terminal app would. */
const bareClaude =
  process.platform === "win32"
    ? `(for /f "delims==" %v in ('set NOVADECK_') do @set "%v=") & claude`
    : "env $(env | sed -n 's/^\\(NOVADECK_[A-Z_]*\\)=.*/-u \\1/p') claude"

const setup = setups.find(({ agent }) => agent === "claude")!

describe.skipIf(!supported)(`${setup.name}'s sessions its agents view moved`, () => {
  const it = e2e(setup)

  // Fails once a release stops naming the moved session in its first process's file
  // (`parkedJobId`), the one link that needs no prompt: without it a moved agent's tools wait
  // for the person's next prompt or a ring.
  it("keep their terminal from the move on, before any prompt", async ({ e2e: run }) => {
    run.model.use(
      replies("Warm up", "Warmed up."),
      own(() => ({ text: "OK then." })),
    )
    const terminal = await start(run, setup)
    await turn(terminal, "Warm up", "Warmed up.")
    const before = binding(run, terminal)!.sessionId
    await leave(terminal)
    await expect.poll(() => binding(run, terminal)?.moved, { timeout: 15_000 }).toBeDefined()
    expect(binding(run, terminal)!.sessionId).not.toBe(before)
  })

  it("send and get messages as their own terminals, and are never shown a mark", async ({
    e2e: run,
  }) => {
    run.model.use(
      replies("Warm up", "Warmed up."),
      sends("Tell fox", "fox", "The build is green."),
      sends("Tell moth", "moth", "The tests are green."),
      own((call) => (sent(call, "fox") ? { text: "Told fox." } : undefined)),
      own((call) => (sent(call, "moth") ? { text: "Told moth." } : undefined)),
      own((call) => (delivered(call, "moth") ? { text: "Noted from moth." } : undefined)),
      own((call) => (delivered(call, "fox") ? { text: "Noted from fox." } : undefined)),
    )
    const one = await start(run, setup)
    const two = await start(run, setup)
    expect([one.handle, two.handle]).toEqual(["moth", "fox"])
    for (const terminal of [one, two]) {
      // eslint-disable-next-line no-await-in-loop -- The first to leave starts the service.
      await turn(terminal, "Warm up", "Warmed up.")
      // eslint-disable-next-line no-await-in-loop -- As above.
      await leave(terminal)
    }
    await expect
      .poll(() => [one, two].map((each) => binding(run, each)?.moved !== undefined), {
        timeout: 15_000,
      })
      .toEqual([true, true])
    // Each idle one is rung, and answers in the terminal it shows in.
    await one.submit("Tell fox")
    await two.until("Noted from moth.", 60_000)
    await two.submit("Tell moth")
    await one.until("Noted from fox.", 60_000)
    const calls = await run.model.waitFor((call) => delivered(call, "fox"), { after: 0 })
    expect(JSON.stringify(calls)).not.toContain("777;novadeck")
    expect(JSON.stringify(calls)).not.toContain("terminalSequence")
    for (const terminal of [one, two])
      // eslint-disable-next-line no-await-in-loop -- Each screen read on its own.
      expect(await terminal.screen()).not.toContain("novadeck;")
  })

  it("are found by the terminal that shows them where Claude Code's file says nothing", async ({
    e2e: run,
  }) => {
    run.model.use(
      replies("Warm up", "Warmed up."),
      own((call) => {
        const agents = tool(call, "agents")
        return agents && asked(call, "Who are you")
          ? { calls: [{ name: agents, input: {} }] }
          : undefined
      }),
      own((call) =>
        (result(call) ?? "").includes("You are @fox") ? { text: "I am fox." } : undefined,
      ),
      own(() => ({ text: "OK then." })),
    )
    // The service is the first terminal's, whose environment the second's session gets.
    const one = await start(run, setup)
    await turn(one, "Warm up", "Warmed up.")
    await leave(one)
    await expect.poll(() => binding(run, one)?.moved, { timeout: 15_000 }).toBeDefined()
    const two = await start(run, setup)
    const id = binding(run, one)!.sessionId
    // The same session in another terminal: only its mark tells the two apart.
    await turn(two, "Warm up", "Warmed up.")
    await quit(run, two)
    await quit(run, one)
    run.deck.terminals.write(
      { terminalId: two.id, data: `claude attach ${id.slice(0, 8)}\r` },
      "e2e",
    )
    await sleep(4_000)
    await two.submit("Who are you")
    await two.until("I am fox.", 30_000)
    expect(binding(run, two)?.sessionId).toBe(id)
  })

  it("run on as Novadeck restarts, are shown again, and keep their tools and messages", async ({
    e2e: run,
  }) => {
    run.model.use(
      replies("Warm up", "Warmed up."),
      replies("Since the move", "Said since the move."),
      sends("Tell moth", "moth", "The build is green."),
      sends("Tell fox", "fox", "The tests are green."),
      own((call) => (sent(call, "moth") ? { text: "Told moth." } : undefined)),
      own((call) => (sent(call, "fox") ? { text: "Told fox." } : undefined)),
      own((call) =>
        delivered(call, "fox")
          ? { text: text(call).includes("Said since the move.") ? "All of it." : "Not all." }
          : undefined,
      ),
      own((call) => (delivered(call, "moth") ? { text: "Noted from moth." } : undefined)),
    )
    const first = await start(run, setup)
    await turn(first, "Warm up", "Warmed up.")
    await leave(first)
    await first.submit("Since the move")
    await first.until("Said since the move.")
    const { sessionId, instance } = binding(run, first)!
    await run.deck.restart({ serves: true })
    // The session's own process is the one it was: nothing of Claude Code's was ended.
    expect(() => process.kill(Number(instance), 0)).not.toThrow()
    const shown = await run.deck.restore(first, { resume: "claude" })
    await shown.until("Said since the move.")
    const peer = await start(run, setup)
    // Its next prompt is a peer's ring, not the person's.
    await peer.submit("Tell moth")
    await shown.until("All of it.", 60_000)
    expect(binding(run, shown)).toMatchObject({ sessionId, instance })
    // Its tools, which it started before the restart, reach the runner that is there now.
    await shown.submit("Tell fox")
    await shown.until("Told fox.", 30_000)
    await peer.until("Noted from moth.", 60_000)
  })

  it("belong to their terminal in a service another terminal app started", async ({ e2e: run }) => {
    run.model.use(
      replies("Warm up", "Warmed up."),
      sends("Tell fox", "fox", "The build is green."),
      sends("Tell moth", "moth", "The tests are green."),
      own((call) => (sent(call, "fox") ? { text: "Told fox." } : undefined)),
      own((call) => (sent(call, "moth") ? { text: "Told moth." } : undefined)),
      own((call) => (delivered(call, "moth") ? { text: "Noted from moth." } : undefined)),
      own((call) => (delivered(call, "fox") ? { text: "Noted from fox." } : undefined)),
    )
    const one = await start(run, setup)
    const two = await start(run, setup)
    // The service is this one's, which starts it.
    const away = await run.deck.open(bareClaude)
    await away.until("for shortcuts", 30_000)
    await away.submit("Warm up")
    await away.until("Warmed up.")
    await leave(away)
    await turn(two, "Warm up", "Warmed up.")
    await leave(two)
    await expect.poll(() => binding(run, two)?.moved, { timeout: 15_000 }).toBeDefined()
    await one.submit("Tell fox")
    await two.until("Noted from moth.", 60_000)
    await two.submit("Tell moth")
    await one.until("Noted from fox.", 60_000)
    // The one that has nothing to do with Novadeck is no terminal's, and has none of its tools.
    expect(binding(run, away)).toBeUndefined()
  })

  it("are rung once the person is back in one, never into the view's own field", async ({
    e2e: run,
  }) => {
    run.model.use(
      replies("Warm up", "Warmed up."),
      sends("Tell fox", "fox", "The build is green."),
      own((call) => (sent(call, "fox") ? { text: "Told fox." } : undefined)),
      own((call) => (delivered(call, "moth") ? { text: "Noted from moth." } : undefined)),
    )
    const one = await start(run, setup)
    const two = await start(run, setup)
    await turn(two, "Warm up", "Warmed up.")
    await sleep(1_000)
    two.press("\x1b[D")
    await two.until("describe a task")
    await one.submit("Tell fox")
    await one.until("Told fox.")
    // What is typed into that field starts a session of its own.
    await sleep(unrung)
    expect(await two.screen()).toContain("describe a task")
    expect(await two.screen()).not.toContain("novadeck-doorbell")
    two.press("\x1b")
    await two.until("Noted from moth.", 60_000)
  })
})

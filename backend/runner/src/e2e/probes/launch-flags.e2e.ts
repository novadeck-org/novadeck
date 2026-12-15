// PROBE, and the scenario it grew into: which of the flags an agent was launched with a
// harness remembers when its session resumes, and that Novadeck brings back the rest.
// Per harness, two agents start with a permission mode: one is resumed bare, as
// `claude --resume <id>`, `codex resume <id>` or `agy --conversation <id>` did before this
// (what the harness itself remembers, probed), the other is restored by Novadeck after it
// restarts (its launch flags carried over). Runs only with NOVADECK_E2E_PROBES=1, by path;
// with PROBE_OUT set it writes $PROBE_OUT/<agent>.launch-flags.probe.json, the screens
// and launch words each step showed.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import type { AgentName } from "@novadeck/protocol"

import { harnesses } from "../../harnesses/registry.js"
import type { Record as TerminalRecord } from "../../terminals/record.js"
import type { SavedTerminal } from "../../terminals/saved-terminals.js"
import { setups } from "../agents/index.js"
import { describe, e2e, expect, supported } from "../fixture.js"
import { answers, own, prompted, replies, result, turn } from "../scenarios.js"

const out = process.env.PROBE_OUT

/** Whether the harness's `forgets` lists any of these launch words. */
const forgets = (agent: AgentName, words: readonly string[]): boolean =>
  (harnesses[agent].launch.forgets?.(words).length ?? 0) > 0

type Case = {
  /** The permission flags it starts with, as typed. */
  readonly typed: string
  /** What `launch.kept` makes of them. */
  readonly kept: readonly string[]
  /** A command that shows its permissions, typed once its prompt is up; none where the screen does. */
  readonly status?: string
  /** What its screen shows while the mode holds, or what `recorded` reads where it has one. */
  readonly shows: RegExp
  /**
   * What the harness's own record of the session says of the mode after its last turn, read
   * in place of the screen where the screen can't tell the modes apart; each resumed session
   * then takes a turn before it's read.
   */
  readonly recorded?: (home: string, session: string) => string | undefined
}

/**
 * The sandbox and approval policy of a Codex session's last turn, as its rollout's
 * `turn_context` records them (`read-only (never)`). Its `/status` can't tell them apart once
 * the shim gives the session Novadeck's worktrees folder to write: from 0.172.0 it names a
 * read-only and a workspace-write session alike, `Custom (workspace [<worktrees>], never)`
 * (probed 2026-11-27, 0.172.0).
 */
const codexPolicy = (home: string, session: string): string | undefined => {
  const sessions = join(home, ".codex", "sessions")
  const file = readdirSync(sessions, { recursive: true, encoding: "utf8" }).find((one) =>
    one.endsWith(`-${session}.jsonl`),
  )
  if (file === undefined) return undefined
  const contexts = readFileSync(join(sessions, file), "utf8")
    .split("\n")
    .filter((line) => line.includes('"turn_context"'))
    .map(
      (line) =>
        (
          JSON.parse(line) as {
            payload?: { approval_policy?: string; sandbox_policy?: { type?: string } }
          }
        ).payload,
    )
  const last = contexts.at(-1)
  return last && `${last.sandbox_policy?.type} (${last.approval_policy})`
}

const base: { readonly [agent in AgentName]: Case } = {
  claude: {
    typed: "--permission-mode plan",
    kept: ["--permission-mode", "plan"],
    shows: /plan mode on/i,
  },
  codex: {
    typed: "--ask-for-approval never --sandbox read-only",
    kept: ["--ask-for-approval", "never", "--sandbox", "read-only"],
    status: "/status",
    shows: /^read-only \(never\)$/,
    recorded: codexPolicy,
  },
  agy: {
    typed: "--mode plan",
    kept: ["--mode", "plan"],
    shows: /plan · /i,
  },
  opencode: {
    typed: "--agent plan",
    kept: ["--agent", "plan"],
    shows: /\bplan\b/i,
  },
  cursor: {
    typed: "--no-plan",
    kept: ["--no-plan"],
    shows: /./,
  },
  // pi has no permission mode or sandbox to carry: its model and thinking level are what a
  // resume gives back, and its footer says the level (`fake-sonnet • high`, probed 1.6.0).
  pi: {
    typed: "--thinking high",
    kept: ["--thinking", "high"],
    shows: /• high\b/,
  },
}

// PROBE_TYPED, PROBE_KEPT (JSON) and PROBE_SHOWS (a pattern) probe other flags than the default.
const cases = base

// The runner's records and saved rows, which only a probe reaches into.
type Inside = {
  records: Map<string, Pick<TerminalRecord, "agents">>
  saves: { saved: (id: string) => Pick<SavedTerminal, "agents"> | undefined }
}

for (const setup of setups) {
  const agent = setup.agent
  const probe: Case = {
    ...cases[agent],
    ...(process.env.PROBE_TYPED && { typed: process.env.PROBE_TYPED }),
    ...(process.env.PROBE_KEPT && { kept: JSON.parse(process.env.PROBE_KEPT) as string[] }),
    ...(process.env.PROBE_SHOWS && { shows: new RegExp(process.env.PROBE_SHOWS, "i") }),
  }
  describe.skipIf(!supported || process.env.NOVADECK_E2E_PROBES === undefined)(
    `probe: launch flags kept on resume in ${setup.name}`,
    () => {
      const it = e2e(setup)
      it("remembers what it remembers; Novadeck brings back the rest", async ({ e2e: run }) => {
        const found: Record<string, unknown> = {}
        const writeOut = (): void => {
          if (!out) return
          mkdirSync(out, { recursive: true })
          writeFileSync(
            join(out, `${agent}.launch-flags.probe.json`),
            JSON.stringify(found, null, 2),
          )
        }
        // The runner wired now: a restart replaces it.
        const inner = (): Inside => run.deck.terminals as unknown as Inside
        const launchOf = (id: string): readonly string[] | undefined =>
          (inner().records.get(id) ?? inner().saves.saved(id))?.agents[agent]?.launch
        // The screen once it shows the mode, or as it is after 5 s: a resumed opencode draws
        // its prompt before it sets the agent from the session's last message, about 250 ms
        // later (seen 2026-11-24, 1.19.6: 6 of 9 runs read Build on the prompt and failed).
        // 5 s stays under the doorbell's 6 s settle, so a mode that shows only later, after
        // Novadeck's first message could have gone out without it, still fails. How long it
        // took goes in `<label>Ms`.
        const shown = async (
          label: string,
          terminal: {
            screen: () => Promise<string>
            submit: (text: string) => Promise<void>
            escape: () => Promise<void>
          },
        ): Promise<string> => {
          if (probe.status) {
            await terminal.submit(probe.status)
            await new Promise((resolve) => setTimeout(resolve, 2500))
          }
          const since = Date.now()
          let text = await terminal.screen()
          while (!probe.recorded && !probe.shows.test(text) && Date.now() - since < 5_000) {
            // eslint-disable-next-line no-await-in-loop -- Each read waits for the screen to change.
            await new Promise((resolve) => setTimeout(resolve, 250))
            // eslint-disable-next-line no-await-in-loop -- As above.
            text = await terminal.screen()
          }
          found[`${label}Ms`] = Date.now() - since
          // Codex's `/status` from 0.174.0 is a panel of tabs that stays up, "esc close" on its
          // last row, where earlier versions wrote the report into the transcript: closed, so the
          // next prompt goes to the box (seen in the probes' CI, 2026-12-04).
          if (probe.status && /esc close\s*$/.test(text.trimEnd())) await terminal.escape()
          return text
        }

        // Claude Code's Bypass Permissions warning, accepted as a person's settings record it.
        if (agent === "claude") {
          const path = join(run.sandbox.home, ".claude", "settings.json")
          const settings = JSON.parse(readFileSync(path, "utf8")) as object
          writeFileSync(
            path,
            JSON.stringify({ ...settings, skipDangerousModePermissionPrompt: true }),
          )
        }
        run.model.use(
          replies("Remember the word heron", "Remembered."),
          replies("Carry on", "Carried on."),
        )
        const flagged = await run.deck.open(`${agent} ${probe.typed}`)
        await flagged.reached("ready", { timeoutMs: 60_000 })
        await prompted(flagged, setup)
        await turn(flagged, "Remember the word heron", "Remembered.")
        found.launched = await shown("launched", flagged)
        // What the relay read of its process, as its harness keeps it for a resume.
        await flagged.poll(
          () => (launchOf(flagged.id) ? true : undefined),
          "its launch flags to be reported",
          30_000,
        )
        expect(launchOf(flagged.id)).toEqual(probe.kept)
        found.keptWords = launchOf(flagged.id)

        const control = await run.deck.open(`${agent} ${probe.typed}`)
        await control.reached("ready", { timeoutMs: 60_000 })
        await prompted(control, setup)
        await turn(control, "Remember the word heron", "Remembered.")
        const controlSession = run.deck.terminals.reportedSession(control.id, agent)!
        if (probe.recorded) {
          found.launchedRecorded = probe.recorded(
            run.sandbox.home,
            run.deck.terminals.reportedSession(flagged.id, agent)!,
          )
          found.controlRecorded = probe.recorded(run.sandbox.home, controlSession)
        }

        await run.deck.restart()

        // The control's session resumed bare, as every resume was before: what the harness
        // remembers by itself.
        const bare = await run.deck.open(harnesses[agent].launch.resume!(controlSession).join(" "))
        await bare.reached("ready", { timeoutMs: 60_000 })
        await prompted(bare, setup)
        found.resumedBare = await shown("resumedBare", bare)
        found.bareCommand = harnesses[agent].launch.resume!(controlSession)
        if (probe.recorded) {
          await turn(bare, "Carry on", "Carried on.")
          found.bareRecorded = probe.recorded(run.sandbox.home, controlSession)
        }

        // The first one restored by Novadeck: its launch flags come with the resume.
        const restored = await run.deck.restore(flagged, { resume: agent })
        await restored.reached("ready", { timeoutMs: 60_000 })
        await prompted(restored, setup)
        found.restored = await shown("restored", restored)
        const flaggedSession = run.deck.terminals.reportedSession(flagged.id, agent)!
        if (probe.recorded) {
          await turn(restored, "Carry on", "Carried on.")
          found.restoredRecorded = probe.recorded(run.sandbox.home, flaggedSession)
        }
        writeOut()
        expect(probe.recorded ? found.restoredRecorded : found.restored).toMatch(probe.shows)
        // What the code relies on: a bare resume keeps the mode unless `forgets` lists it.
        expect(
          probe.shows.test(String(probe.recorded ? found.bareRecorded : found.resumedBare)),
        ).toBe(!forgets(agent, probe.kept))
        if (!probe.recorded) await turn(restored, "Carry on", "Carried on.")
        await restored
          .poll(
            () => (launchOf(restored.id)?.length ? true : undefined),
            "its launch flags to be reported again",
            15_000,
          )
          .catch((error: unknown) => {
            found.reportedAgain = JSON.stringify(inner().records.get(restored.id)?.agents)
            found.savedBefore = JSON.stringify(inner().saves.saved(flagged.id)?.agents)
            writeOut()
            throw error
          })
        expect(launchOf(restored.id)).toEqual(probe.kept)
        expect(run.deck.terminals.reportedSession(restored.id, agent)).toBe(flaggedSession)

        writeOut()
      })
    },
  )
}

// Whether a bare `codex resume` of a session launched with `--dangerously-bypass-hook-trust`
// stops at the "Hooks need review" screen, Novadeck's hooks being untrusted. Its answer decides
// whether that flag is given back (`forgets` in the Codex harness).
const codexSetup = setups.find((setup) => setup.agent === "codex")
if (codexSetup) {
  describe.skipIf(!supported || process.env.NOVADECK_E2E_PROBES === undefined)(
    "probe: hook trust bypass kept on resume in Codex",
    () => {
      const it = e2e.seeded({ hooksTrusted: false }, codexSetup)
      it("shows whether a bare resume asks to review the hooks", async ({ e2e: run }) => {
        run.model.use(replies("Remember the word heron", "Remembered."))
        const found: Record<string, unknown> = {}
        const bypassed = await run.deck.open("codex --dangerously-bypass-hook-trust")
        await prompted(bypassed, codexSetup)
        found.launchedAskedToReview = /Hooks need review/.test(await bypassed.screen())
        await bypassed.submit("Remember the word heron")
        await bypassed.until("Remembered.")
        await new Promise((resolve) => setTimeout(resolve, 6000))
        // Whether its hooks ran, so Novadeck knows the session.
        const session = run.deck.terminals.reportedSession(bypassed.id, "codex")
        found.session = session
        found.launchedScreen = await bypassed.screen()
        if (session) {
          await run.deck.restart()
          const bare = await run.deck.open(harnesses.codex.launch.resume!(session).join(" "))
          await new Promise((resolve) => setTimeout(resolve, 10_000))
          found.bareScreen = await bare.screen()
          found.bareAsksToReview = /Hooks need review/.test(String(found.bareScreen))
        }
        if (out) {
          mkdirSync(out, { recursive: true })
          writeFileSync(join(out, "codex.hook-trust.probe.json"), JSON.stringify(found, null, 2))
        }
        // A bare resume stops at the review exactly when `forgets` lists the flag.
        expect(found.session).toBeTruthy()
        expect(found.bareAsksToReview).toBe(forgets("codex", ["--dangerously-bypass-hook-trust"]))
      })
    },
  )
}

// Whether Antigravity's `--dangerously-skip-permissions` is remembered by a bare resume: its
// footer shows no such mode, so a tool call that needs approval tells, by whether the approval
// dialog appears. Its answer decides whether the flag is given back (`forgets`).
const agySetup = setups.find((setup) => setup.agent === "agy")
if (agySetup?.approval) {
  const { approval } = agySetup
  describe.skipIf(!supported || process.env.NOVADECK_E2E_PROBES === undefined)(
    "probe: skip permissions kept on resume in Antigravity",
    () => {
      const it = e2e(agySetup)
      it("shows whether a bare resume asks again", async ({ e2e: run }) => {
        run.model.use(
          replies("Remember the word heron", "Remembered."),
          answers("Make the file", (call) => approval.request(call)),
          own((call) => (result(call) !== undefined ? { text: "Made it." } : undefined)),
        )
        const found: Record<string, unknown> = {}
        const asks = async (terminal: {
          until: (text: string | RegExp, ms?: number) => Promise<string>
          submit: (text: string) => Promise<void>
        }): Promise<boolean> => {
          await terminal.submit("Make the file")
          return Promise.race([
            terminal.until(approval.shows, 40_000).then(() => true),
            terminal.until("Made it.", 40_000).then(() => false),
          ])
        }
        const skipping = await run.deck.open("agy --dangerously-skip-permissions")
        await skipping.reached("ready", { timeoutMs: 60_000 })
        await prompted(skipping, agySetup)
        await turn(skipping, "Remember the word heron", "Remembered.")
        found.launchedAsked = await asks(skipping)
        const session = run.deck.terminals.reportedSession(skipping.id, "agy")!
        expect(session).toBeTruthy()
        await run.deck.restart()
        const bare = await run.deck.open(harnesses.agy.launch.resume!(session).join(" "))
        await bare.reached("ready", { timeoutMs: 60_000 })
        await prompted(bare, agySetup)
        found.bareAsked = await asks(bare)
        // Control: without the flag the same call asks.
        const plain = await run.deck.open("agy")
        await plain.reached("ready", { timeoutMs: 60_000 })
        await prompted(plain, agySetup)
        found.plainAsked = await asks(plain)
        if (out) {
          mkdirSync(out, { recursive: true })
          writeFileSync(
            join(out, "agy.skip-permissions.probe.json"),
            JSON.stringify(found, null, 2),
          )
        }
        // A bare resume asks again exactly when `forgets` lists the flag; the control asks.
        expect(found.plainAsked).toBe(true)
        expect(found.bareAsked).toBe(forgets("agy", ["--dangerously-skip-permissions"]))
      })
    },
  )
}

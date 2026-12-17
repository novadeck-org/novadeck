// PROBE, not a test of Novadeck: what a Codex agent opened with folders or permissions of its own
// can write once Novadeck resumes it, and once the person forks it, through the shim, as Novadeck
// gives them: its resume line (`launch.resume` with the launch's kept flags), which the shim trims
// for a Codex of 0.178.0 or later (`keepsFrom`, `threadKeeps`). Each case launches, writes, closes,
// resumes, writes, closes, forks and writes; a write is a `touch` in the extra folder, the
// worktrees folder, the project and a stranger folder. With PROBE_CODEX_LAUNCH_BIN, the folder of
// another Codex, the launch runs that one, as a session saved before an update; its resume and
// fork run the pinned one. Runs only with NOVADECK_E2E_PROBES=1 and NOVADECK_E2E_AGENTS=codex, by
// path; writes $PROBE_OUT/codex-resume-keeps-<launch version>-<version>.json.
/* eslint-disable no-await-in-loop -- Each step runs after the one it continues. */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { resumeLine } from "@novadeck/harness-core/prompts"

import { harnesses } from "../../harnesses/registry.js"
import { worktreesRoot } from "../../worktrees/root.js"
import { setups } from "../agents/index.js"
import type { DeckTerminal } from "../deck.js"
import { describe, e2e, supported } from "../fixture.js"
import { answers, own, result } from "../scenarios.js"
import { probing, sleep } from "./support.js"

const outDir = process.env.PROBE_OUT ?? join(process.cwd(), "probe-out")
const setup = setups.find((each) => each.agent === "codex")!
const launchBin = process.env.PROBE_CODEX_LAUNCH_BIN

/** Every rollout under `dir`, oldest first. */
const rollouts = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, encoding: "utf8" })
        .filter((name) => name.endsWith(".jsonl"))
        .map((name) => join(dir, name))
        .toSorted()
    : []

describe.skipIf(!supported || !probing || !setup)(
  "probe: Codex resumed and forked as Novadeck does",
  () => {
    const it = e2e(setup)

    it("writes where its launch let it, once resumed and once forked", async ({ e2e: run }) => {
      const home = run.sandbox.env.CODEX_HOME!
      const folder = (name: string) => {
        const dir = join(run.sandbox.root, name)
        mkdirSync(dir, { recursive: true })
        return dir
      }
      const given = folder("given")
      const stranger = folder("stranger")
      const worktrees = worktreesRoot(run.sandbox.home)
      mkdirSync(worktrees, { recursive: true })
      const project = run.sandbox.project
      // Never asking, and the sandbox's /tmp not writable whole, so a write it may not do fails.
      const config = join(home, "config.toml")
      writeFileSync(
        config,
        `sandbox_mode = "workspace-write"\napproval_policy = "never"\n${readFileSync(config, "utf8")}\n[sandbox_workspace_write]\nexclude_slash_tmp = true\nexclude_tmpdir_env_var = true\n`,
      )
      const cases: { label: string; flags: string[] }[] = [
        { label: "add-dir", flags: ["--add-dir", given] },
        { label: "add-dir-sandbox", flags: ["--add-dir", given, "--sandbox", "workspace-write"] },
        { label: "read-only", flags: ["--sandbox", "read-only"] },
        { label: "bypass", flags: ["--dangerously-bypass-approvals-and-sandbox"] },
      ]
      const { launch } = harnesses.codex
      const record: Record<string, unknown> = {}
      let launchVersion = "?"
      let version = "?"
      const idOf = (prompt: string): string | undefined =>
        rollouts(join(home, "sessions"))
          .findLast((one) => readFileSync(one, "utf8").includes(prompt))
          ?.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/)?.[1]
      const contextOf = (prompt: string): unknown => {
        const file = rollouts(join(home, "sessions")).findLast((one) =>
          readFileSync(one, "utf8").includes(prompt),
        )
        const contexts = (file ? readFileSync(file, "utf8").split("\n") : [])
          .filter((line) => line.includes('"turn_context"'))
          .map((line) => JSON.parse(line) as { payload?: Record<string, unknown> })
        const last = contexts.at(-1)?.payload
        return last && { sandbox: last.sandbox_policy, approval: last.approval_policy }
      }
      const step = async (command: string, prompt: string): Promise<Record<string, unknown>> => {
        const tag = `${prompt.replaceAll(" ", "-")}-${Date.now()}`
        const targets = { given, worktrees, project, stranger }
        run.model.use(
          answers(prompt, () => ({
            calls: [
              {
                name: "exec_command",
                input: {
                  cmd: `${Object.values(targets)
                    .map((dir) => `touch ${join(dir, tag)}`)
                    .join("; ")}; echo touched`,
                  yield_time_ms: 2000,
                },
              },
            ],
          })),
          // A fork's conversation holds its parent's prompts too: only the latest counts.
          own((call) =>
            result(call) !== undefined &&
            call.turns
              .findLast((one) => one.role === "user" && /(?:Launch|Resume|Fork) \w/.test(one.text))
              ?.text.includes(prompt)
              ? { text: `Done ${prompt}.` }
              : undefined,
          ),
        )
        const t: DeckTerminal = await run.deck.open(command)
        const entry: Record<string, unknown> = { command }
        try {
          await t.until(/OpenAI Codex \(v/, 30_000)
          await sleep(3000)
          await t.until(/›/, 15_000)
        } catch {
          entry.started = false
          entry.screen = await t.screen()
          await run.deck.terminals.close({ terminalId: t.id })
          await sleep(2000)
          return entry
        }
        entry.started = true
        entry.version = /OpenAI Codex \(v([\w.-]+)\)/.exec(await t.screen())?.[1]
        entry.argv = t.summary().process?.argv
        await t.submit(prompt)
        await t.until(`Done ${prompt}.`, 60_000).catch(() => undefined)
        await sleep(500)
        entry.wrote = Object.fromEntries(
          Object.entries(targets).map(([name, dir]) => [name, existsSync(join(dir, tag))]),
        )
        entry.context = contextOf(prompt)
        entry.session = idOf(prompt)
        await run.deck.terminals.close({ terminalId: t.id })
        await sleep(2000)
        return entry
      }
      for (const { label, flags } of cases) {
        // The launch through the shim, or through it to another Codex where one is named: the shim
        // stays first on PATH, and finds that one next.
        const program = launchBin
          ? `PATH="$(dirname "$(command -v codex)")":${launchBin}:"$PATH" codex`
          : "codex"
        const first = await step(`${program} ${resumeLine(flags)}`, `Launch ${label}`)
        launchVersion = String(first.version ?? launchVersion)
        const session = first.session as string | undefined
        const entry: Record<string, unknown> = { flags, launch: first }
        if (session) {
          const line = resumeLine(launch.resume!(session, {}, launch.kept!(flags)))
          entry.resume = await step(line, `Resume ${label}`)
          version = String((entry.resume as { version?: string }).version ?? version)
          entry.fork = await step(`codex fork ${session}`, `Fork ${label}`)
        }
        record[label] = entry
        mkdirSync(outDir, { recursive: true })
        writeFileSync(
          join(outDir, `codex-resume-keeps-${launchBin ? "other" : "same"}.json`),
          JSON.stringify({ launchVersion, version, record }, null, 2),
        )
      }
      writeFileSync(
        join(outDir, `codex-resume-keeps-${launchVersion}-${version}.json`),
        JSON.stringify({ launchVersion, version, record }, null, 2),
      )
    })
  },
)

// PROBE, not a test of Novadeck: how a writable root given at launch, as Novadeck's shim gives
// the worktrees' folder (`-c sandbox_workspace_write.writable_roots=[…]`), or by `--add-dir`,
// meets what forks a session (`/side`, `codex fork`) and a resume, from 0.178.0, which keeps each
// thread's own permissions and folders and refuses launch overrides it can't confirm. Each case
// runs the real codex past the shim (`NOVADECK_SHIMS=` leaves it out), so its flags are the
// case's alone; records whether it started, where it could write, and what `/side` drew. Runs
// only with NOVADECK_E2E_PROBES=1, by path; writes $PROBE_OUT/codex-fork-roots-<version>.json.
/* eslint-disable no-await-in-loop -- Cases run in order, each after the one it resumes. */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { setups } from "../agents/index.js"
import { describe, e2e, supported } from "../fixture.js"
import { answers, own, result } from "../scenarios.js"
import { probing, sleep } from "./support.js"

const outDir = process.env.PROBE_OUT ?? join(process.cwd(), "probe-out")
const setup = setups.find((each) => each.agent === "codex")!

/** Every rollout under `dir`, newest last. */
const rollouts = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, encoding: "utf8" })
        .filter((name) => name.endsWith(".jsonl"))
        .map((name) => join(dir, name))
        .toSorted()
    : []

describe.skipIf(!supported || !probing || !setup)("probe: Codex's launch roots and forks", () => {
  const probe = (name: string, ownConfig: boolean, shimCases: boolean) =>
    e2e(setup)(name, async ({ e2e: run }) => {
      const home = run.sandbox.env.CODEX_HOME!
      const folder = (named: string) => {
        const dir = join(run.sandbox.root, named)
        mkdirSync(dir, { recursive: true })
        return dir
      }
      const given = folder("given")
      const other = folder("other")
      const stranger = folder("stranger")
      const config = join(home, "config.toml")
      if (ownConfig)
        writeFileSync(
          config,
          `sandbox_mode = "workspace-write"\napproval_policy = "never"\n${readFileSync(config, "utf8")}\n[sandbox_workspace_write]\nexclude_slash_tmp = true\nexclude_tmpdir_env_var = true\n`,
        )
      const roots = (dir: string) =>
        `-c 'sandbox_workspace_write.writable_roots=[${JSON.stringify(dir)}]'`
      const sessions: Record<string, string> = {}
      const record: Record<string, unknown> = {}
      const idOf = (prompt: string): string | undefined => {
        const file = rollouts(join(home, "sessions")).findLast((one) =>
          readFileSync(one, "utf8").includes(prompt),
        )
        return file?.match(
          /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/,
        )?.[1]
      }
      const rootsFile = `"$(cat "$(dirname "$(command -v codex)")/../plugins/codex/writable-roots.txt")"`
      const throughShim: {
        label: string
        words: () => string
        side: boolean
        through?: boolean
        busy?: boolean
      }[] = [
        { label: "shim", words: () => "", side: true, through: true },
        { label: "bypass-shim-roots", words: () => `-c ${rootsFile}`, side: true },
        { label: "bypass-plain", words: () => "", side: true },
        // Opened while a command of its turn runs, as the E2E's /side over an approval.
        { label: "shim-busy", words: () => "", side: true, through: true, busy: true },
        { label: "bypass-shim-roots-busy", words: () => `-c ${rootsFile}`, side: true, busy: true },
        { label: "bypass-plain-busy", words: () => "", side: true, busy: true },
      ]
      const ownCases: {
        label: string
        words: () => string
        side: boolean
        through?: boolean
        busy?: boolean
      }[] = [
        { label: "launch-roots", words: () => roots(given), side: true },
        { label: "launch-plain", words: () => "", side: true },
        { label: "launch-add-dir", words: () => `--add-dir=${given}`, side: true },
        {
          label: "resume-roots-bare",
          words: () => `resume ${sessions["launch-roots"]}`,
          side: true,
        },
        {
          label: "resume-add-dir-bare",
          words: () => `resume ${sessions["launch-add-dir"]}`,
          side: true,
        },
        {
          label: "resume-roots-other",
          words: () => `resume ${roots(other)} ${sessions["launch-roots"]}`,
          side: false,
        },
        {
          label: "resume-add-dir-roots",
          words: () => `resume ${roots(other)} --add-dir=${given} ${sessions["launch-add-dir"]}`,
          side: false,
        },
        { label: "fork-roots-bare", words: () => `fork ${sessions["launch-roots"]}`, side: true },
        {
          label: "fork-roots-again",
          words: () => `fork ${roots(given)} ${sessions["launch-roots"]}`,
          side: false,
        },
      ]
      for (const { label, words, side, through, busy } of shimCases ? throughShim : ownCases) {
        const prompt = `Write them ${label}`
        const tag = `${label}-${Date.now()}`
        const touch = (dir: string) => `touch ${join(dir, tag)}`
        run.model.use(
          answers(prompt, () => ({
            calls: [
              {
                name: "exec_command",
                input: {
                  cmd: `${touch(given)}; ${touch(other)}; ${touch(stranger)}; echo touched`,
                  yield_time_ms: 2000,
                },
              },
            ],
          })),
          answers(`Wait ${label}`, () => ({
            calls: [
              {
                name: "exec_command",
                input: { cmd: "sleep 12; echo slept", yield_time_ms: 30_000 },
              },
            ],
          })),
          own((call) => (result(call) !== undefined ? { text: `Done ${label}.` } : undefined)),
          () => ({ text: "Noted." }),
        )
        const command = through
          ? `codex ${words()}`
          : `NOVADECK_SHIMS= codex --no-daemon ${words()}`
        const t = await run.deck.open(command)
        let started = true
        try {
          await t.until(/OpenAI Codex \(v/, 30_000)
          await sleep(3000)
          await t.until(/›/, 10_000)
        } catch {
          started = false
        }
        const entry: Record<string, unknown> = { command, started }
        if (!started) entry.screen = await t.screen()
        else {
          await t.submit(prompt)
          await t.until(`Done ${label}.`, 60_000).catch(() => undefined)
          await sleep(500)
          entry.wrote = {
            given: existsSync(join(given, tag)),
            other: existsSync(join(other, tag)),
            stranger: existsSync(join(stranger, tag)),
          }
          sessions[label] = idOf(prompt) ?? ""
          entry.session = sessions[label]
          if (busy) {
            await t.submit(`Wait ${label}`)
            await sleep(3000)
          }
          if (side) {
            run.deck.terminals.write({ terminalId: t.id, data: "/side" }, "e2e")
            await sleep(1000)
            run.deck.terminals.write({ terminalId: t.id, data: "\r" }, "e2e")
            await sleep(5000)
            const shown = await t.screen()
            entry.side = /Failed to start side conversation|did not confirm/.test(shown)
              ? "failed"
              : /Side chat|Side from main thread|side conversation/i.test(shown)
                ? "opened"
                : "unknown"
            entry.sideScreen = shown
          }
        }
        record[label] = entry
        // Closed, so the next case's resume or fork finds its thread open nowhere else.
        await run.deck.terminals.close({ terminalId: t.id })
        await sleep(2000)
      }
      mkdirSync(outDir, { recursive: true })
      const version = process.env.NOVADECK_E2E_HARNESS === "latest" ? "latest" : "pinned"
      writeFileSync(
        join(outDir, `codex-fork-roots-${shimCases ? "shim" : "own"}-${version}.json`),
        JSON.stringify(record, null, 2),
      )
    })
  probe("forks, sides and resumes with roots given at launch", true, false)
  probe("sides through the shim, its config as the E2E's", false, true)
})

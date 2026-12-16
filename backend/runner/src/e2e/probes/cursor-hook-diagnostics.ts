// Shared capture for Grok Build hook integration: screen, inspect JSON, plugin hooks, hook reports.
import { execFile } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { promisify } from "node:util"

import type { Report } from "@novadeck/harness-core/report"

import type { HookAnswer } from "../../shell/reports.js"
import type { AgentSetup } from "../agents/agent.js"
import type { DeckTerminal } from "../deck.js"
import type { E2E } from "../fixture.js"
import { installHarness } from "../install.js"
import { openCommand, prompted } from "../scenarios.js"

const execFileAsync = promisify(execFile)

export type CursorHookDiagnosticRecord = {
  readonly harness: string
  readonly capturedAt: string
  readonly how: string
  readonly command: string
  readonly ready: { readonly reached: boolean; readonly error?: string }
  readonly prompt: { readonly reached: boolean; readonly error?: string }
  readonly summary: unknown
  readonly screenLines: readonly string[]
  /** Parsed from the TUI when inspect has no `hookLoadErrors` (common outside a live session). */
  readonly hookBanner: string | null
  readonly hookReports: readonly { readonly event: string; readonly payload: unknown }[]
  readonly inspect: unknown
  readonly inspectError?: string
  readonly pluginHooks: readonly { readonly path: string; readonly hooks: unknown }[]
  readonly pluginValidate: readonly { readonly path: string; readonly output: string; readonly error?: string }[]
  readonly env: { readonly NOVADECK_HOOK?: string }
}

type Inside = {
  reporting: { report: (report: Report, deadline?: number) => Promise<HookAnswer> }
  records: Map<
    string,
    {
      summary: unknown
      bound: unknown
      startupScreen?: unknown
    }
  >
}

const scrub = (run: E2E, value: string): string =>
  value
    .replaceAll(run.sandbox.root, "/home/user")
    .replaceAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<id>")

const hookBannerFrom = (lines: readonly string[]): string | null => {
  const line = lines.find((row) => /Hooks loaded with \d+ errors/i.test(row))
  return line?.trim() ?? null
}

const validatePlugins = async (
  agentBin: string,
  home: string,
  env: NodeJS.ProcessEnv,
): Promise<{ path: string; output: string; error?: string }[]> => {
  const plugins = join(home, ".grok", "installed-plugins")
  if (!existsSync(plugins)) return []
  const results: { path: string; output: string; error?: string }[] = []
  for (const folder of readdirSync(plugins, { withFileTypes: true })) {
    if (!folder.isDirectory()) continue
    const path = join(plugins, folder.name)
    try {
      const { stdout, stderr } = await execFileAsync(agentBin, ["plugin", "validate", path], {
        env,
        maxBuffer: 2 * 1024 * 1024,
        timeout: 30_000,
      })
      results.push({ path, output: `${stdout}${stderr}`.trim() })
    } catch (error) {
      const extra = error as { stdout?: string; stderr?: string }
      const output = `${extra.stdout ?? ""}${extra.stderr ?? ""}`.trim()
      results.push({
        path,
        output,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return results
}

const readPluginHooks = (home: string): { path: string; hooks: unknown }[] => {
  const plugins = join(home, ".grok", "installed-plugins")
  if (!existsSync(plugins)) return []
  const found: { path: string; hooks: unknown }[] = []
  for (const folder of readdirSync(plugins, { withFileTypes: true })) {
    if (!folder.isDirectory()) continue
    const path = join(plugins, folder.name, "hooks", "hooks.json")
    if (!existsSync(path)) continue
    try {
      found.push({ path, hooks: JSON.parse(readFileSync(path, "utf8")) as unknown })
    } catch {
      found.push({ path, hooks: { parseError: true } })
    }
  }
  return found
}

const runInspect = async (
  run: E2E,
  agentBin: string,
): Promise<{ inspect: unknown; error?: string }> => {
  try {
    const { stdout } = await execFileAsync(agentBin, ["inspect", "--json"], {
      cwd: run.sandbox.project,
      env: run.sandbox.env,
      maxBuffer: 8 * 1024 * 1024,
      timeout: 60_000,
    })
    return { inspect: JSON.parse(stdout) as unknown }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { inspect: null, error: message }
  }
}

export type CaptureCursorHookDiagnosticsOptions = {
  readonly setup: AgentSetup
  /** When set, no second terminal is opened (use after `deck.open` or a failed `start`). */
  readonly terminal?: DeckTerminal
  readonly watchMs?: number
  readonly readyTimeoutMs?: number
  readonly promptTimeoutMs?: number
  /** When false, skip waiting for ready/prompt (terminal already tried). */
  readonly waitForReady?: boolean
}

/**
 * Opens Grok Build with Novadeck's plugin connected, tries ready/prompt, and collects what
 * blocked hooks: terminal summary, screen, hook reports, `agent inspect --json`, and
 * installed `hooks.json` from the sandbox home.
 */
export const captureCursorHookDiagnostics = async (
  run: E2E,
  {
    setup,
    terminal: existing,
    watchMs = 12_000,
    readyTimeoutMs = 60_000,
    promptTimeoutMs = 15_000,
    waitForReady = existing === undefined,
  }: CaptureCursorHookDiagnosticsOptions,
): Promise<CursorHookDiagnosticRecord> => {
  const inside = run.deck.terminals as unknown as Inside
  const reports: { event: string; payload: Record<string, unknown> }[] = []
  const report = inside.reporting.report
  inside.reporting.report = async function (incoming, deadline) {
    reports.push({ event: incoming.event, payload: incoming.payload })
    return report.call(this, incoming, deadline)
  }

  const command = openCommand(setup)
  const terminal = existing ?? (await run.deck.open(command))
  const started = Date.now()
  let screenLines: string[] = []
  while (Date.now() - started < watchMs) {
    const shown = await terminal.screen()
    screenLines = shown.split("\n")
    await new Promise((resolve) => void setTimeout(resolve, 400))
  }

  let ready: CursorHookDiagnosticRecord["ready"] = { reached: false }
  let prompt: CursorHookDiagnosticRecord["prompt"] = { reached: false }
  if (waitForReady) {
    try {
      await terminal.reached("ready", { timeoutMs: readyTimeoutMs })
      ready = { reached: true }
    } catch (error) {
      ready = {
        reached: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }

    if (ready.reached) {
      try {
        await prompted(terminal, setup, promptTimeoutMs)
        prompt = { reached: true }
      } catch (error) {
        prompt = {
          reached: false,
          error: error instanceof Error ? error.message : String(error),
        }
      }
    }
  } else {
    ready = { reached: false, error: "not waited (caller already tried start)" }
  }

  const record = inside.records.get(terminal.id)
  const installed = await installHarness(setup.agent)
  const agentBin = join(installed.bin, setup.agent === "cursor" ? "agent" : setup.agent)
  const { inspect, error: inspectError } = await runInspect(run, agentBin)
  const pluginValidate = await validatePlugins(agentBin, run.sandbox.home, run.sandbox.env)

  return {
    harness: setup.agent,
    capturedAt: new Date().toISOString(),
    how: "Novadeck e2e with fake model: screen watch, ready/prompt, hook reports, agent inspect --json",
    command,
    ready,
    prompt,
    summary: record?.summary ?? null,
    screenLines,
    hookBanner: hookBannerFrom(screenLines),
    hookReports: reports.map(({ event, payload }) => ({
      event,
      payload: JSON.parse(scrub(run, JSON.stringify(payload))) as unknown,
    })),
    inspect: inspect === null ? null : JSON.parse(scrub(run, JSON.stringify(inspect))),
    ...(inspectError !== undefined && { inspectError }),
    pluginHooks: readPluginHooks(run.sandbox.home).map(({ path, hooks }) => ({
      path: scrub(run, path),
      hooks: JSON.parse(scrub(run, JSON.stringify(hooks))) as unknown,
    })),
    pluginValidate: pluginValidate.map(({ path, output, error }) => ({
      path: scrub(run, path),
      output: scrub(run, output),
      ...(error !== undefined && { error }),
    })),
    env: { NOVADECK_HOOK: run.sandbox.env.NOVADECK_HOOK },
  }
}

export const writeCursorHookDiagnostics = (
  outDir: string,
  setup: AgentSetup,
  record: CursorHookDiagnosticRecord,
): string => {
  mkdirSync(outDir, { recursive: true })
  const path = join(outDir, `${setup.agent}.hooks.diagnostics.json`)
  writeFileSync(path, JSON.stringify(record, null, 2))
  return path
}
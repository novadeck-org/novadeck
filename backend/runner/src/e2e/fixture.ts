import { readdirSync, readFileSync } from "node:fs"
import { rm } from "node:fs/promises"
import { join } from "node:path"

import { agentName } from "@novadeck/protocol"
import { relayPath } from "@novadeck/relay"
import { census, reap as reapAll } from "@novadeck/sandbox/reap"
import { tripwire } from "@novadeck/sandbox/tripwire"
import { Trees } from "@novadeck/terminal/pty"
import { beforeAll, type TestFunction } from "vitest"

import { harnesses } from "../harnesses/registry.js"
import { it as base } from "../test.js"
import { watchAddedFolders } from "./added-folders.js"
import type { AgentSetup, Seed } from "./agents/agent.js"
import { setups as every } from "./agents/index.js"
import { endClaudeService, endServices, services } from "./claude-service.js"
import { harnessLogins, loginStore } from "./credentials.js"
import { createDeck, type Deck, type DeckOptions } from "./deck.js"
import { installHarness } from "./install.js"
import { createE2ESandbox, keychainAsks, type Sandbox, unsuffixedClaudeItem } from "./keychain.js"
import { chat } from "./model/chat.js"
import { startFakeModel, type FakeModel } from "./model/server.js"
import { ownInstalled } from "./nova-cache.js"
import { unknownShapes } from "./shapes.js"
import { unsupported } from "./support.js"
import { startTrace, tracesAll, tracing } from "./trace.js"

export { describe, expect } from "../test.js"

/** The last steps of each Antigravity transcript under `root`, each cut short, for a log. */
const agyTranscripts = (root: string): string => {
  let found: string[]
  try {
    found = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((path) =>
      path.endsWith("transcript_full.jsonl"),
    )
  } catch (error) {
    return `Antigravity's transcripts: unlisted, ${error instanceof Error ? error.message : String(error)}`
  }
  const each = found.map((path) => {
    try {
      const lines = readFileSync(join(root, path), "utf8").trim().split("\n")
      const last = lines.slice(-8).map((line) => `  ${line.slice(0, 400)}`)
      return [`${path}, ${lines.length} steps, the last:`, ...last].join("\n")
    } catch (error) {
      return `${path}: unread, ${error instanceof Error ? error.message : String(error)}`
    }
  })
  return ["Antigravity's transcripts:", ...(each.length > 0 ? each : ["none"])].join("\n")
}

// Why the suite can't run here (see `unsupported`), or undefined where it can.
const refusal = unsupported(process.platform)

/**
 * Whether the suite can run here: Linux, Windows and macOS (see `unsupported`). On
 * Windows the sandbox moves the user's folders too (see `createSandbox`), where Claude
 * Code and Codex keep their credentials in files; on macOS Claude Code names its Keychain
 * items after the sandbox's folder and Codex keeps its login in a file. Antigravity keeps
 * its login in the Credential Manager or the Keychain under a fixed name, which no sandbox
 * hides, so a test refuses to start while that login is there (see `harnessLogins`). The
 * leftover-process check asks the system rather than /proc. A scenario file can skip on
 * it (`describe.skipIf(!supported)`); a test that runs anyway fails, saying why.
 */
export const supported = refusal === undefined

/**
 * The harnesses this run tests, from `NOVADECK_E2E_AGENTS`: their names, comma-separated
 * (`claude,codex`), or every harness when it is unset or empty. A name that isn't one
 * fails the run rather than leaving a harness untested.
 */
const chosen = ((): ReadonlySet<string> | undefined => {
  const names = (process.env.NOVADECK_E2E_AGENTS ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean)
  if (names.length === 0) return undefined
  const unknown = names.filter((name) => !agentName.safeParse(name).success)
  if (unknown.length > 0)
    throw new Error(
      `NOVADECK_E2E_AGENTS names no harness ${unknown.join(", ")}: use ${agentName.options.join(", ")}`,
    )
  return new Set(names)
})()

/** Whether this run tests the setup's harness (`NOVADECK_E2E_AGENTS`). */
export const selected = (setup: Pick<AgentSetup, "agent">): boolean =>
  chosen === undefined || chosen.has(setup.agent)

// The tree a stuck process left on Windows, read and ended through Novadeck's relay, as
// the e2e suite builds it.
const trees = new Trees(async () => relayPath)

/** Ends what still runs in the sandbox (see `reap`), its trees through the relay. */
const reap = (sandbox: Sandbox) => reapAll(sandbox, { trees })

export type E2E = {
  readonly model: FakeModel
  readonly sandbox: Sandbox
  readonly deck: Deck
}

// A setup's harness installed, or for Nova, which the runner downloads, nothing.
const installed = (setup: AgentSetup) =>
  setup.own ? Promise.resolve(ownInstalled) : installHarness(setup.agent)

/** The test `e2e` gives, its setups seeded as `seed` says. */
const fixture = (seed: Seed, setups: readonly AgentSetup[], handles?: DeckOptions["handles"]) => {
  const runs = setups.every(selected)
  beforeAll(async () => {
    if (supported && runs) await Promise.all(setups.map(installed))
  })
  const test = base.extend<{ e2e: E2E }>({
    e2e: async ({ resources, task, onTestFailed }, use) => {
      if (refusal !== undefined) throw new Error(refusal)
      // A login in Windows' Credential Manager or the macOS Keychain under a fixed name
      // would be the developer's own, which no sandbox hides: nothing starts while one is.
      const logins = harnessLogins(setups)
      if (logins.length > 0)
        throw new Error(
          `${loginStore} holds a login of a harness under test (${logins.join(", ")}), which the sandbox can't hide from it: sign that harness out, or leave it out with NOVADECK_E2E_AGENTS`,
        )
      // The chat completions dialect is the tour's opencode provider's, whichever harness runs.
      const model = await startFakeModel({
        dialects: [...setups.map((setup) => setup.dialect), chat],
      })
      resources.defer(() => model.close())
      // What the runner heard and did, written where CI keeps it should the test fail;
      // nothing is wrapped where no trace is asked for.
      if (tracing) {
        const trace = startTrace(task.fullName, model, () => task.result?.state === "fail")
        resources.defer(() => trace.stop())
        onTestFailed(() => trace.write())
        if (tracesAll) resources.defer(() => trace.write())
      }
      // Installed before the file's tests: these are the same installs, already done.
      const installs = await Promise.all(setups.map(installed))
      const sandbox = createE2ESandbox({
        proxy: model.proxy,
        bins: installs.map((one) => one.bin).filter(Boolean),
      })
      // Removed once its processes are reaped (the deferred below runs first). Windows lets go of
      // a process's files a moment after it ends, longer under a busy runner's virus scan: EPERM
      // or EBUSY until then, so the removal backs off for about 20 s, without blocking the loop.
      resources.defer(() =>
        rm(sandbox.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }),
      )
      // No agent is given a folder outside the sandbox to write in.
      const added = watchAddedFolders(sandbox.root)
      resources.defer(() => added.stop())
      // Whatever happens, nothing the test started outlives it. When the test ends early,
      // what this has to end is a leak too, and fails the test.
      resources.defer(async () => {
        const leftovers = await reap(sandbox)
        if (leftovers.length > 0)
          throw new Error(
            `process(es) outlived the deck in the sandbox, ended at teardown: ${leftovers.join(", ")}`,
          )
      })
      // The tripwire watches every harness's home, whichever a test runs.
      const changed = tripwire(
        sandbox,
        every.map((setup) => setup.watch),
      )
      let env = sandbox.env
      for (const [index, setup] of setups.entries())
        env = {
          ...env,
          // eslint-disable-next-line no-await-in-loop -- Each setup sees what the ones before added.
          ...(await setup.prepare({ ...sandbox, env }, model, installs[index]!, seed)),
        }
      const deck = await createDeck({
        data: join(sandbox.root, "data"),
        project: sandbox.project,
        env,
        model,
        ...(handles && { handles }),
        // A restart fails on any process the closed runner left in the sandbox.
        leftovers: () => reap(sandbox),
      })
      // A wait for a model call that never comes shows what the terminals were doing.
      model.explain(() => deck.report())
      let open = true
      const close = async () => {
        if (!open) return
        open = false
        await deck.close()
      }
      resources.defer(close)
      // Nova is no connection of the person's pi: it reports as it starts.
      for (const setup of setups.filter(({ own }) => !own))
        // eslint-disable-next-line no-await-in-loop -- One plugin command at a time, as the runner runs them.
        await deck.connect(setup.agent)
      for (const setup of setups)
        // eslint-disable-next-line no-await-in-loop -- As above.
        await setup.connected?.({ ...sandbox, env }, model, seed)

      await use({ model, sandbox: { ...sandbox, env }, deck })

      // Antigravity started plainly in a terminal it had left has come up in the conversation
      // it left, as its own, and run a turn at once (#1397's E2E run 46538209161, 1.5.20 on
      // Windows): where a test failed, what each of its transcripts ended with says which
      // conversation a process went on and what began its turn.
      if (task.result?.state === "fail" && setups.some((setup) => setup.agent === "agy"))
        console.log(agyTranscripts(sandbox.root))

      // Antigravity's agy.exe has twice outlived its deck on Windows with no word of why
      // (a recorded parent that has gone says only that it has): who its parent was, while
      // it ran, tells a program started apart from the shell from one its tree should have
      // held. Dropped once that is settled.
      const running = setups.some((setup) => setup.agent === "agy")
        ? await census(sandbox).catch((error: unknown) => [
            `census failed: ${error instanceof Error ? error.message : String(error)}`,
          ])
        : []
      // Checked once the deck has closed, so what a harness sends as it exits counts too,
      // while the fake model still listens.
      await close()
      // A check that throws, as the Keychain or ps may, is a problem of its own, and the
      // rest are still told.
      const unchecked: string[] = []
      const checked = async <T>(what: string, check: () => T | Promise<T>, none: T) => {
        try {
          return await check()
        } catch (error) {
          const why = error instanceof Error ? error.message : String(error)
          unchecked.push(`${what} couldn't be checked: ${why}`)
          return none
        }
      }
      // Claude Code's background service is the login's, not the deck's: the sandbox's ends as
      // a logout would end it, strictly (claude-service.ts), named apart from the leaks.
      const background = await checked(
        "Claude Code's background service",
        async () => {
          const named = await endClaudeService(
            harnesses.claude.home({
              env,
              home: sandbox.home,
              platform: process.platform,
              plugin: "",
            }),
            trees,
          )
          // On Windows, also the sandbox's own that no lock names (`services`).
          if (process.platform !== "win32") return named
          return [...named, ...(await endServices(services(await census(sandbox)), trees))]
        },
        [],
      )
      if (background.length > 0)
        console.info(
          `Claude Code's background service, ended as the sandbox's logout would (by design): ${background.join(", ")}`,
        )
      const leftovers = await checked("leftover processes", () => reap(sandbox), [])
      const changes = await checked("the developer's harness home", changed, [])
      const appeared = await checked(loginStore, () => harnessLogins(setups), [])
      const asks = await checked("the sandbox's Keychain log", () => keychainAsks(sandbox), [])
      // Every transcript the test's harnesses wrote, against their decoders' shape lists: a
      // shape neither list names is one a decoder drops without a word (as #482's was).
      const unknown = await checked(
        "the transcripts' shapes",
        () =>
          setups.flatMap((setup) =>
            unknownShapes(
              setup.agent,
              harnesses[setup.agent].home({
                env,
                home: sandbox.home,
                platform: process.platform,
                plugin: "",
              }),
            ),
          ),
        [],
      )
      const hosts = new Set(setups.flatMap((setup) => setup.hosts ?? []))
      const refused = new Set(setups.flatMap((setup) => setup.refused ?? []))
      const forgiveForeign = setups.every((setup) => setup.allowForeignCredentials === true)
      const problems = [
        ...(model.foreign > 0 && !forgiveForeign
          ? [`${model.foreign} request(s) carried a credential other than the fake one`]
          : []),
        ...model.strays
          .filter((stray) => {
            const [method, host = ""] = stray.split(" ")
            // Refused CONNECT tunnels the harness is known to try anyway (messaging.e2e.ts).
            if (method === "CONNECT" && refused.has(host)) return false
            return hosts.has(host)
          })
          .map((stray) => `a request tried the real API: ${stray}`),
        ...model.errors.map((error) => `the fake model failed on a request: ${error}`),
        // Reported here too when a wait failed with it: a test may have swallowed that.
        ...(model.rejection() ? [model.rejection()!] : []),
        ...changes.map((path) => `the developer's harness home changed: ${path}`),
        ...added.outside().map((launch) => `outside the sandbox, ${launch}`),
        ...appeared.map((target) => `a login appeared in ${loginStore}: ${target}`),
        ...asks
          .filter((service) => unsuffixedClaudeItem.test(service))
          .map(
            (service) =>
              `a harness asked the macOS Keychain for the person's own ${service}, which the sandbox refused`,
          ),
        ...unknown,
        ...leftovers.map((one) => `a process outlived the deck in the sandbox: ${one}`),
        ...(leftovers.length > 0 && running.length > 0
          ? [`the sandbox ran, before the deck closed: ${running.join("; ")}`]
          : []),
        ...unchecked,
      ]
      await model.close()
      if (problems.length > 0) throw new Error(problems.join("\n"))
    },
  })
  return test.skipIf(!runs)
}

/**
 * A test of real harnesses in Novadeck's terminals, against the fake model: each setup's
 * pinned harness installed, seeded in a fresh sandbox and connected to Novadeck. The
 * harnesses are installed once, before the file's tests, so a download counts against
 * the hook timeout rather than a test's. Once the test ends and its deck has closed, with
 * the fake model still listening for whatever a harness sends on its way out, the test
 * fails should any request have carried a real credential, tried a harness's real host or
 * tripped a dialect, should the developer's own harness homes have changed, should a transcript a
 * harness wrote hold a shape its decoder's lists don't name (`shapes.ts`), or should any
 * process have outlived the deck in the sandbox. Unless the run tests every one of the
 * setups' harnesses (`selected`), the tests are skipped and nothing is installed.
 *
 * Each harness starts as its setup seeds it by default, trusted and straight at its
 * prompt; `e2e.seeded(seed, ...setups)` seeds it otherwise (see `Seed`).
 */
export const e2e = Object.assign((...setups: AgentSetup[]) => fixture({}, setups), {
  /**
   * The same, with every setup seeded as `seed` says: `prepare` and `connected` take it,
   * and a setup whose harness has no such step ignores it.
   */
  seeded: (seed: Seed, ...setups: AgentSetup[]) => fixture(seed, setups),
  /**
   * The same, for a project that has only `moth` and `fox` to give and takes a closed
   * terminal's handle back after a millisecond, not an hour: the next terminal made after
   * one closes is given the closed one's handle, as it is in an hour.
   */
  recycling: (...setups: AgentSetup[]) =>
    fixture({}, setups, { words: ["moth", "fox"], cooldownMs: 1 }),
})

/**
 * The test `e2e` gave, unless `missing` says what the setup lacks for it (`lacking` in
 * scenarios.ts): then the test is skipped, its name saying why.
 */
export const gated =
  (test: ReturnType<typeof e2e>, missing: string | undefined) =>
  (name: string, body: TestFunction<{ e2e: E2E }>) =>
    missing === undefined ? test(name, body) : test.skip(`${name} (skipped: ${missing})`, body)

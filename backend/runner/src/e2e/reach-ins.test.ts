import { randomUUID } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { readScreen } from "@novadeck/emulator/headless"

import { Terminals } from "../terminals/manager.js"
import { describe, expect, it } from "../test.js"
import { ptyOptions } from "../testing/pty.js"
import type { Resources } from "../testing/resources.js"

// Some e2e tests and probes reach into the runner's `Terminals` through a cast, for what
// nothing a person does can reach: typecheck can't see past it, and only the nightly runs
// the probes (dev-docs/e2e-testing.md, "Probes and CI"). So each member they reach is looked for
// here on a real `Terminals`, and a rename or a move fails a pull request in a second. A caller that stops going
// through a member a probe wraps still passes.

const here = dirname(fileURLToPath(import.meta.url))

/**
 * The files that cast the deck's `Terminals` (`run.deck.terminals`, a `terminals` taken from
 * it, or the deck), each checked below.
 */
const reaching = [
  "chat.e2e.ts",
  "deck.ts",
  "detached.e2e.ts",
  "doorbell.e2e.ts",
  "listing.mixed.e2e.ts",
  "moved-session.e2e.ts",
  "person.e2e.ts",
  "priority.e2e.ts",
  "probes/agent-exit.e2e.ts",
  "probes/agy-stop-boundary.e2e.ts",
  "probes/codex-banner.e2e.ts",
  "probes/interrupt-held-reply.e2e.ts",
  "probes/launch-flags.e2e.ts",
  "probes/queued-box.e2e.ts",
  "probes/queued-doorbell.e2e.ts",
  "probes/startup-screens.e2e.ts",
  "probes/version.e2e.ts",
  "scope.e2e.ts",
  "transcripts.e2e.ts",
]

type Process = { write: unknown; onData: unknown; pid: unknown }
type Inside = {
  readonly records: Map<string, { bound: unknown; terminal: { pty: Process } }>
  readonly bindings: { applyFact: unknown }
  readonly trees: { end: unknown }
  readonly saves: { saved: unknown }
  readonly inbox: { happenings(id: string): unknown }
  readonly reporting: { report: unknown }
  readonly typing: { receipts: { expect: unknown; sent: unknown; putBack: unknown } }
  readonly messaging: {
    delivery(id: string): unknown
    ring: unknown
    ringFailed: unknown
    personPrompt: unknown
  }
  live(id: string): { terminal: { screen: Parameters<typeof readScreen>[0]; pty: Process } }
}

/** A runner's `Terminals` with one terminal running, as an e2e run's deck holds them. */
const running = async (resources: Resources) => {
  const terminals = new Terminals(ptyOptions)
  resources.defer(() => terminals.shutdown())
  const { id } = await terminals.create(
    { id: randomUUID(), sessionId: "session", cwd: process.cwd(), cols: 80, rows: 24 },
    "creator",
  )
  return { inside: terminals as unknown as Inside, id }
}

describe("the e2e reach-ins", () => {
  it("are all checked here", () => {
    const files = readdirSync(here, { recursive: true, encoding: "utf8" }).filter(
      (file) =>
        file.endsWith(".ts") &&
        file !== "reach-ins.test.ts" &&
        /\b(?:terminals|deck)\)?\s+as\s+(?:unknown|never|any)\b/.test(
          readFileSync(join(here, file), "utf8"),
        ),
    )
    expect(files.map((file) => file.replaceAll("\\", "/")).toSorted()).toEqual(reaching)
  })

  it("chat's: the receipts of the terminal's typing", async ({ resources }) => {
    const { inside } = await running(resources)
    const { expect: expected, sent, putBack } = inside.typing.receipts
    for (const member of [expected, sent, putBack]) expect(member).toBeTypeOf("function")
  })

  it("deck's: messaging's person prompt, for the probe that reads it", async ({ resources }) => {
    const { inside } = await running(resources)
    expect(inside.messaging.personPrompt).toBeTypeOf("function")
  })

  it("doorbell's: messaging's ring, a live terminal's screen and pty", async ({ resources }) => {
    const { inside, id } = await running(resources)
    expect(inside.messaging.ring).toBeTypeOf("function")
    expect(inside.messaging.ringFailed).toBeTypeOf("function")
    const { terminal } = inside.live(id)
    expect(terminal.screen.write).toBeTypeOf("function")
    expect(terminal.pty.write).toBeTypeOf("function")
  })

  it("listing's: the inbox's happenings of a terminal, as team reads them", async ({
    resources,
  }) => {
    const { inside, id } = await running(resources)
    expect(inside.inbox.happenings(id)).toEqual([])
  })

  it("person's: a live terminal's screen, as the reader reads it", async ({ resources }) => {
    const { inside, id } = await running(resources)
    expect(readScreen(inside.live(id).terminal.screen).rows).toHaveLength(24)
  })

  it("agy-stop-boundary's: records, reporting's report, messaging's delivery", async ({
    resources,
  }) => {
    const { inside, id } = await running(resources)
    const record = inside.records.get(id)!
    expect(record).toHaveProperty("bound", null)
    expect(record.terminal.pty.write).toBeTypeOf("function")
    expect(record.terminal.pty.onData).toBeTypeOf("function")
    // The probe wraps `report` on the instance and deletes its wrapper after, which leaves the
    // class's own only while that is where it lives.
    expect(inside.reporting.report).toBeTypeOf("function")
    expect(Object.hasOwn(inside.reporting, "report")).toBe(false)
    expect(inside.messaging.delivery(id)).toHaveProperty("box")
  })

  it("transcripts', version's and moved-session's: records, and a bound session's binding", async ({
    resources,
  }) => {
    const { inside, id } = await running(resources)
    expect(inside.records.get(id)).toHaveProperty("bound", null)
    expect(inside.reporting.report).toBeTypeOf("function")
  })

  it("launch-flags': records' agents and the saved row's", async ({ resources }) => {
    const { inside, id } = await running(resources)
    expect(inside.records.get(id)).toHaveProperty("agents")
    expect(inside.saves.saved).toBeTypeOf("function")
  })

  it("startup-screens': a record's prompts, expectation, binding and screen's buffer", async ({
    resources,
  }) => {
    const { inside, id } = await running(resources)
    const record = inside.records.get(id)!
    expect(record).toHaveProperty("prompts")
    expect(record).toHaveProperty("expecting", null)
    expect(record).toHaveProperty("bound", null)
    expect(record).toHaveProperty("terminal.screen.buffer.active.baseY")
  })

  it("agent-exit's: records, a live terminal's shell, and the trees it ends", async ({
    resources,
  }) => {
    const { inside, id } = await running(resources)
    // Undefined on Windows until the shell has drawn: that it's there is what counts.
    expect("pid" in inside.records.get(id)!.terminal.pty).toBe(true)
    expect(inside.trees.end).toBeTypeOf("function")
  })

  it("detached's: records, a bound session's binding and a live terminal's shell", async ({
    resources,
  }) => {
    const { inside, id } = await running(resources)
    const record = inside.records.get(id)!
    expect(record).toHaveProperty("bound", null)
    // Undefined on Windows until the shell has drawn: that it's there is what counts.
    expect("pid" in record.terminal.pty).toBe(true)
  })

  it("scope's: records and a live terminal's shell", async ({ resources }) => {
    const { inside, id } = await running(resources)
    // Undefined on Windows until the shell has drawn: that it's there is what counts.
    expect("pid" in inside.records.get(id)!.terminal.pty).toBe(true)
  })

  it("interrupt-held-reply's: the bindings' applyFact", async ({ resources }) => {
    const { inside } = await running(resources)
    expect(inside.bindings.applyFact).toBeTypeOf("function")
  })
})

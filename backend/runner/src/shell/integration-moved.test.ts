import { execFileSync, spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { doorbellLine } from "@novadeck/harness-core/prompts"
import {
  processListing,
  type Member,
  type ProcessTrees,
  type PtyOptions,
} from "@novadeck/terminal/pty"
import { nativeStandIn } from "@novadeck/terminal/testing"

import type { Messaging } from "../messaging/messaging.js"
import { Shipping } from "../shipping/service.js"
import type { Moved } from "../terminals/binding/moved.js"
import type { TerminalOptions } from "../terminals/options.js"
import type { Record } from "../terminals/record.js"
import { describe, expect } from "../test.js"
import {
  bash,
  create,
  fakeAgent,
  type Fixture,
  it as base,
  screen,
} from "./integration.test-support.js"
import { context, driver, standIn, type Told } from "./stand-ins.test-support.js"

// Claude Code's sessions in its background service (terminals/binding/moved.ts), whose hooks and
// tools name the terminal the service was started from, whichever one shows them.

type Moving = {
  readonly id: string
  readonly job: string
  readonly pid: string
  /** Its service was started outside Novadeck. */
  readonly outside?: true
}

/** The mark in a hook's output that the terminal showing the session gets, or nothing. */
const markIn = (printed: string): string =>
  printed === ""
    ? ""
    : ((JSON.parse(printed) as { terminalSequence?: string }).terminalSequence ?? "")

/** A force push in a repository of `home`'s, as Claude Code's hook names it. */
const forced = (home: string) => {
  const cwd = join(home, "repo")
  mkdirSync(cwd)
  const git = (...args: readonly string[]) =>
    execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args])
  git("init", "-q", "-b", "main")
  git("commit", "-q", "--allow-empty", "-m", "x")
  git("remote", "add", "origin", "https://github.com/r/app.git")
  return {
    cwd,
    tool_name: "Bash",
    tool_input: { command: "git push -f origin main" },
    permission_mode: "default",
  }
}

const gated = () =>
  new Shipping({
    enabled: () => true,
    owned: { ofTerminal: () => [], all: () => [] },
    notify: () => true,
  })

/** The environment of a service started outside Novadeck, but for the hook's launcher. */
const bare = { NOVADECK_TERMINAL_ID: "", NOVADECK_REPORT: "", NOVADECK_REPORT_TOKEN: "" }

/**
 * Windows' cmd.exe as Novadeck starts it, its command on its command line and no file of it: a
 * stand-in ConPTY that shows that line, over the process tree the relay would read.
 */
const cmdShell = (home: string) => {
  const conpty = nativeStandIn({ conpty: true })
  const reads: unknown[] = []
  const under: Member[] = []
  let line = ""
  // The manager checks that the shell is a program before the stand-in runs in its place.
  const program = join(home, "cmd.exe")
  writeFileSync(program, "#!/bin/sh\n", { mode: 0o755 })
  const native: NonNullable<PtyOptions["native"]> = (file, args, options) => {
    line = String(args)
    setTimeout(() => conpty.draw(line), 20)
    return conpty.spawn(file, args, options)
  }
  const trees: ProcessTrees = {
    read: async (root) => {
      reads.push(root)
      return [{ pid: Number(root), startedAt: 1, name: "cmd.exe" }, ...under]
    },
    end: async () => {},
  }
  const options: TerminalOptions = {
    shell: program,
    platform: "win32",
    pty: { native, platform: "win32", trees },
  }
  return {
    options,
    reads,
    line: () => line,
    draw: conpty.draw,
    runs: (member: Member) => void under.push(member),
  }
}

type Deck = Awaited<ReturnType<typeof decked>>

const it = base.extend<{ deck: Deck }>({
  deck: async ({ shell }, use) => {
    const processes: ReturnType<typeof spawn>[] = []
    await use(
      await decked(shell, () => {
        const child = spawn("sleep", ["600"], { stdio: "ignore" })
        processes.push(child)
        return String(child.pid)
      }),
    )
    for (const child of processes) child.kill()
  },
})

type Opened = {
  readonly agents: Record["agents"]
  readonly bound: {
    readonly binding: { readonly instance: string; readonly sessionId: string }
  } | null
}

const decked = async (shell: Parameters<typeof driver>[0], spawned: () => string) => {
  const bin = standIn(shell.home)
  const claudeHome = join(shell.home, ".claude")
  mkdirSync(join(claudeHome, "sessions"), { recursive: true })
  /** A session of the service's, with a folder and a process of its own. */
  const session = (): Moving => {
    const id = randomUUID()
    const job = join(claudeHome, "jobs", id.slice(0, 8))
    return { id, job, pid: spawned() }
  }
  const open = async <const N extends readonly string[]>(
    names: N,
    options: TerminalOptions = {},
  ) => {
    const manager = shell.manager({
      env: { HOME: shell.home, PS1: "$ ", PATH: `${bin}:${process.env.PATH}`, NAMES_PID: "1" },
      ...options,
    })
    const { start, step } = driver(shell, manager)
    const { records } = manager as unknown as { records: ReadonlyMap<string, Opened> }
    const bound = (id: string) => records.get(id)?.bound?.binding.sessionId
    const opened: string[] = []
    for (const name of names) {
      // eslint-disable-next-line no-await-in-loop -- Handles are given in this order.
      const { id } = await create(manager, shell)
      // eslint-disable-next-line no-await-in-loop -- As above.
      await start(id, "claude", name)
      // Its start hook waits for no answer, so it says it is ready before the runner has bound it.
      // eslint-disable-next-line no-await-in-loop -- As above.
      await expect.poll(() => bound(id)).toBe(name)
      opened.push(id)
    }
    const terminals = opened as unknown as { readonly [K in keyof N]: string }
    const pid = (id: string) => records.get(id)!.bound!.binding.instance
    return {
      manager,
      terminals,
      step,
      bound,
      pid,
      session,
      /** The session's hook, run with the first terminal's environment, as the service's are. */
      // eslint-disable-next-line no-await-in-loop -- One step after another.
      hook: (of: Moving, event: string, payload: object = {}) =>
        step(opened[0]!, {
          hook: event,
          payload: { session_id: of.id, cwd: shell.home, ...payload },
          env: { CLAUDE_JOB_DIR: of.job, CLAUDE_PID: of.pid, ...(of.outside && bare) },
        }),
      /** The session's tool call, its relay started from the same environment. */
      // eslint-disable-next-line no-await-in-loop -- One step after another.
      call: async (of: Moving, type: string, request: object) =>
        JSON.parse(
          await step(opened[0]!, {
            call: type,
            request,
            job: of.job,
          }),
        ) as Told,
      /** The hook, and the tool call, of a terminal's own session. */
      own: (id: string, event: string, payload: object = {}) => step(id, { hook: event, payload }),
      tool: async (id: string, type: string, request: object) =>
        JSON.parse(await step(id, { call: type, request })) as Told,
      /** The harness writes to the terminal what the hook handed it. */
      shows: (id: string, printed: string) => step(id, { print: markIn(printed) }),
      /** The harness's own file, once ← at the terminal's prompt moved it on as `next`. */
      parks: async (id: string, next: Moving, wrong: object = {}) => {
        const own = pid(id)
        const row = (await processListing()())!.find((each) => String(each.pid) === own)!
        writeFileSync(
          join(claudeHome, "sessions", `${own}.json`),
          JSON.stringify({
            pid: row.pid,
            sessionId: bound(id),
            procStart: row.started,
            parkedJobId: next.id.slice(0, 8),
            ...wrong,
          }),
        )
      },
      /** ← there moves its conversation to `next`, whose first hook tells of it a moment later. */
      async moves(id: string, next: Moving, payload: object = {}) {
        await this.parks(id, next)
        await this.hook(next, "SessionStart", { source: "fork", ...payload })
        await expect.poll(() => bound(id)).toBe(next.id)
      },
      /** The nonce of a ring just typed there, as the doorbell types it once its agent is idle. */
      rung: async (id: string) => {
        const { messaging } = manager as unknown as { messaging: Messaging }
        await expect.poll(() => messaging.ringable(id)).toBe(true)
        const nonce = randomUUID().slice(0, 6)
        expect(messaging.ring(id, nonce)).toBe(true)
        return nonce
      },
      // eslint-disable-next-line no-await-in-loop -- One step after another.
      /** The harness's own file of the process its service runs the session as. */
      runs: async (of: Moving) => {
        const row = (await processListing()())!.find((each) => String(each.pid) === of.pid)!
        writeFileSync(
          join(claudeHome, "sessions", `${of.pid}.json`),
          JSON.stringify({ pid: row.pid, procStart: row.started, jobId: of.id.slice(0, 8) }),
        )
      },
      record: (id: string) => records.get(id)!,
      moved: (manager as unknown as { moved: Moved }).moved,
      failed: (id: string, nonce: string) =>
        (manager as unknown as { messaging: Messaging }).messaging.ringFailed(id, nonce),
      end: (of: Moving) => process.kill(Number(of.pid)),
    }
  }
  return { open, session }
}

describe.skipIf(process.platform === "win32" || !existsSync(bash))(
  "a Claude Code session its background service runs",
  () => {
    it("takes over the terminal whose ← moved its conversation there", async ({ deck }) => {
      const rig = await deck.open(["a", "b"])
      const [first, second] = rig.terminals
      const moved = rig.session()
      await rig.moves(second, moved)
      expect([rig.bound(first), rig.bound(second)]).toEqual(["a", moved.id])
      // Its tools act as the terminal it shows in, not the one its environment names.
      expect((await rig.call(moved, "agents", {})).text).toMatch(/^You are @fox/)
      const sent = await rig.call(moved, "send", { to: "moth", text: "From the moved one." })
      expect(sent.ok).toBe(true)
      expect(context(await rig.own(first, "UserPromptSubmit", { prompt: "go" }))).toContain(
        'from="fox" agent="Claude Code"',
      )
    })

    it("keeps two moved terminals apart in what they send, get and list", async ({ deck }) => {
      const rig = await deck.open(["a", "b"])
      const [first, second] = rig.terminals
      const [one, two] = [rig.session(), rig.session()]
      await rig.moves(second, two)
      await rig.moves(first, one)
      expect([rig.bound(first), rig.bound(second)]).toEqual([one.id, two.id])
      expect((await rig.call(one, "agents", {})).text).toMatch(/^You are @moth/)
      expect((await rig.call(two, "agents", {})).text).toMatch(/^You are @fox/)
      await rig.call(one, "send", { to: "fox", text: "One to two." })
      await rig.call(two, "send", { to: "moth", text: "Two to one." })
      expect(context(await rig.hook(one, "UserPromptSubmit", { prompt: "go" }))).toContain(
        ">Two to one.</message>",
      )
      expect(context(await rig.hook(two, "UserPromptSubmit", { prompt: "go" }))).toContain(
        ">One to two.</message>",
      )
      // Each printed lease was acknowledged as its own terminal's.
      for (const id of [first, second])
        // eslint-disable-next-line no-await-in-loop -- One step after another.
        await expect
          .poll(() =>
            rig.manager
              .messages(id)
              .threads.flatMap(({ messages }) => messages.map(({ state }) => state)),
          )
          .toEqual(expect.arrayContaining(["delivered"]))
    })

    it("is refused the tools that act as a terminal while none is known to show it", async ({
      deck,
    }) => {
      const rig = await deck.open(["a", "b"])
      const lost = rig.session()
      await rig.hook(lost, "SessionStart", { source: "fork" })
      for (const [type, request] of [
        ["send", { to: "fox", text: "Hi." }],
        ["agents", {}],
        ["done", { text: "Done." }],
      ] as const)
        // eslint-disable-next-line no-await-in-loop -- One step after another.
        await expect(rig.call(lost, type, request)).resolves.toEqual(
          expect.objectContaining({
            ok: false,
            reason: expect.stringContaining("which terminal shows this background session"),
          }),
        )
      expect(rig.terminals.map(rig.bound)).toEqual(["a", "b"])
    })

    it("binds to the terminal whose ring its prompt answers, with the messages", async ({
      deck,
    }) => {
      const rig = await deck.open(["a", "b"])
      const [first, second] = rig.terminals
      const moved = rig.session()
      await rig.hook(moved, "SessionStart", { source: "fork" })
      await rig.tool(first, "send", { to: "fox", text: "Hello." })
      const nonce = await rig.rung(second)
      const answer = await rig.hook(moved, "UserPromptSubmit", {
        prompt: doorbellLine(nonce, ["moth"]),
      })
      expect(context(answer)).toContain(">Hello.</message>")
      expect([rig.bound(first), rig.bound(second)]).toEqual(["a", moved.id])
      await expect
        .poll(() => rig.manager.messages(second).threads[0]?.messages[0]?.state)
        .toBe("delivered")
    })

    it("is never bound by an old ring's line, as one submitted from another's history", async ({
      deck,
    }) => {
      const rig = await deck.open(["a", "b"])
      const [first, second] = rig.terminals
      const other = rig.session()
      await rig.hook(other, "UserPromptSubmit", { prompt: "go" })
      await rig.tool(first, "send", { to: "fox", text: "Hello." })
      const old = await rig.rung(second)
      rig.failed(second, old)
      const line = { prompt: doorbellLine(old, ["moth"]) }
      const printed = await rig.hook(other, "UserPromptSubmit", line)
      expect(printed).not.toContain("Hello.")
      expect(rig.bound(second)).toBe("b")
      // Should that terminal be the one showing it, its mark says so all the same.
      await rig.shows(second, printed)
      await expect.poll(() => rig.bound(second)).toBe(other.id)
    })

    it("binds to the terminal that shows its mark, once and only while it is new", async ({
      deck,
    }) => {
      const rig = await deck.open(["a", "b"])
      const [first, second] = rig.terminals
      const moved = rig.session()
      const printed = await rig.hook(moved, "UserPromptSubmit", { prompt: "go" })
      // eslint-disable-next-line no-await-in-loop -- One step after another.
      expect(markIn(printed).split(";").slice(0, 2)).toEqual(["\x1b]777", "novadeck"])
      await rig.shows(second, printed)
      await expect.poll(() => rig.bound(second)).toBe(moved.id)
      expect((await rig.call(moved, "agents", {})).text).toMatch(/^You are @fox/)
      // Drawn again elsewhere, as by a program that read it, it moves nothing; nor does one
      // never handed out.
      await rig.shows(first, printed)
      await rig.step(first, { print: "\x1b]777;novadeck;AAAAAAAAAAAAAAAA\x07" })
      await new Promise((resolve) => setTimeout(resolve, 400))
      expect([rig.bound(first), rig.bound(second)]).toEqual(["a", moved.id])
      // The person's screen never has it.
      expect(await screen(rig.manager, second)).not.toContain("novadeck;")
    })

    it("stays with its terminal while two show it, and follows once only the other does", async ({
      deck,
    }) => {
      const rig = await deck.open(["a", "b"])
      const [first, second] = rig.terminals
      const moved = rig.session()
      await rig.moves(first, moved)
      const both = await rig.hook(moved, "UserPromptSubmit", { prompt: "go" })
      await Promise.all([rig.shows(second, both), rig.shows(first, both)])
      await new Promise((resolve) => setTimeout(resolve, 400))
      expect([rig.bound(first), rig.bound(second)]).toEqual([moved.id, "b"])
      await rig.shows(second, await rig.hook(moved, "Stop"))
      await expect.poll(() => rig.bound(second)).toBe(moved.id)
      expect(rig.bound(first)).toBeUndefined()
    })

    it("gives its messages to whichever session the terminal shows next", async ({ deck }) => {
      const rig = await deck.open(["a", "b"])
      const [first, second] = rig.terminals
      const [one, two] = [rig.session(), rig.session()]
      await rig.moves(second, one)
      // The person picks another session in the agents view, and a message comes for the terminal.
      await rig.shows(second, await rig.hook(two, "UserPromptSubmit", { prompt: "go" }))
      await expect.poll(() => rig.bound(second)).toBe(two.id)
      await rig.hook(two, "Stop")
      await rig.tool(first, "send", { to: "fox", text: "Whoever is there." })
      // Back at the first, which the ring reaches before any hook of its own said so.
      const nonce = await rig.rung(second)
      const prompt = { prompt: doorbellLine(nonce, ["moth"]) }
      expect(context(await rig.hook(one, "UserPromptSubmit", prompt))).toContain(
        ">Whoever is there.</message>",
      )
      expect(rig.bound(second)).toBe(one.id)
      // Never twice.
      expect(await rig.hook(two, "UserPromptSubmit", { prompt: "go" })).not.toContain("Whoever")
    })

    it("leaves the terminals alone as a copy or a new session none shows", async ({ deck }) => {
      const rig = await deck.open(["a", "b"])
      const [copy, begun] = [rig.session(), rig.session()]
      for (const [session, source] of [
        [copy, "fork"],
        [begun, "startup"],
      ] as const) {
        // eslint-disable-next-line no-await-in-loop -- One step after another.
        await rig.hook(session, "SessionStart", { source })
        // eslint-disable-next-line no-await-in-loop -- One step after another.
        await rig.hook(session, "UserPromptSubmit", { prompt: "work alone" })
        // eslint-disable-next-line no-await-in-loop -- One step after another.
        await rig.hook(session, "Stop")
      }
      expect(rig.terminals.map(rig.bound)).toEqual(["a", "b"])
    })

    it("ends the rings of a terminal whose ring started a new session, saying why", async ({
      deck,
    }) => {
      const rig = await deck.open(["a", "b"])
      const [first, second] = rig.terminals
      const begun = rig.session()
      await rig.tool(first, "send", { to: "fox", text: "Hello." })
      const nonce = await rig.rung(second)
      await rig.hook(begun, "SessionStart", { source: "startup" })
      const answer = await rig.hook(begun, "UserPromptSubmit", {
        prompt: doorbellLine(nonce, ["moth"]),
      })
      expect(answer).not.toContain("Hello.")
      expect(rig.bound(second)).toBe("b")
      const listed = await rig.tool(first, "agents", {})
      expect(listed.text).toContain("can't be rung now: its terminal shows Claude Code's agents")
      const sent = await rig.tool(first, "send", { to: "fox", text: "Again." })
      expect(sent.text).toContain("it can't be rung now")
      // Its own next turn takes both: the line may still be in its box, so at that turn's end.
      await rig.own(second, "UserPromptSubmit", { prompt: "go" })
      expect(context(await rig.own(second, "Stop", { prompt_id: "p-1" }))).toMatch(
        /Hello\.[\s\S]*Again\./,
      )
      expect((await rig.tool(first, "agents", {})).text).not.toContain("can't be rung")
    })

    it("follows its terminal back to the session it had, at that one's prompt", async ({
      deck,
    }) => {
      const rig = await deck.open(["a", "b"])
      const second = rig.terminals[1]
      const moved = rig.session()
      await rig.moves(second, moved)
      expect(rig.bound(second)).toBe(moved.id)
      await rig.own(second, "UserPromptSubmit", { prompt: "back here" })
      expect(rig.bound(second)).toBe("b")
      // What the moved one still does, no longer shown, takes nothing back.
      await rig.hook(moved, "Stop")
      expect(rig.bound(second)).toBe("b")
    })

    it("outlives its service's restart, and a run nested in it changes nothing", async ({
      deck,
    }) => {
      const rig = await deck.open(["a", "b"])
      const second = rig.terminals[1]
      const moved = rig.session()
      await rig.moves(second, moved)
      const nested = { ...rig.session(), job: moved.job }
      expect(markIn(await rig.hook(nested, "UserPromptSubmit", { prompt: "nested" }))).toBe("")
      expect(rig.bound(second)).toBe(moved.id)
      const restarted = { ...moved, pid: rig.session().pid }
      rig.end(moved)
      await rig.hook(restarted, "UserPromptSubmit", { prompt: "go on" })
      expect(rig.pid(second)).toBe(moved.pid === restarted.pid ? "" : restarted.pid)
      expect((await rig.call(restarted, "agents", {})).text).toMatch(/^You are @fox/)
    })

    it("believes the harness's file only of the process and session it names", async ({ deck }) => {
      const rig = await deck.open(["a", "b"])
      const second = rig.terminals[1]
      for (const wrong of [
        { sessionId: "another" },
        { procStart: "1" },
        { pid: 1 },
        { parkedJobId: "ffffffff" },
      ]) {
        const moved = rig.session()
        // eslint-disable-next-line no-await-in-loop -- One step after another.
        await rig.parks(second, moved, wrong)
        // eslint-disable-next-line no-await-in-loop -- One step after another.
        await rig.hook(moved, "UserPromptSubmit", { prompt: "go" })
        expect(rig.bound(second)).toBe("b")
      }
    })

    // Windows lists no processes: the tree read from the one the file names says when it began.
    it.for([
      { began: "before the terminal's agent last reported", after: -1_000, follows: true },
      { began: "since, as one its pid was given to", after: 60_000, follows: false },
    ])(
      "is believed on Windows of a process that began $began: $follows",
      async (given, { deck }) => {
        const trees: ProcessTrees = {
          read: async (root) => [{ pid: Number(root), startedAt: Date.now() + given.after }],
          end: async () => {},
        }
        const rig = await deck.open(["a", "b"], { platform: "win32", pty: { trees } })
        const second = rig.terminals[1]
        const moved = rig.session()
        await rig.parks(second, moved, { procStart: "134080000000000000" })
        await rig.hook(moved, "SessionStart", { source: "fork" })
        if (given.follows) await expect.poll(() => rig.bound(second)).toBe(moved.id)
        else {
          await rig.hook(moved, "UserPromptSubmit", { prompt: "go" })
          expect(rig.bound(second)).toBe("b")
        }
      },
    )

    // What the next runner's shell runs for a terminal whose session moved: `runs`, whether the
    // service still runs it, and `saved`, whether it took a prompt since, so that it is saved.
    const back = async (
      { deck, shell }: { deck: Deck; shell: Fixture },
      { runs, saved }: { readonly runs: boolean; readonly saved: boolean },
      {
        options = {},
        shows = /claude args: .*prompt=/,
      }: { readonly options?: TerminalOptions; readonly shows?: RegExp } = {},
    ) => {
      const rig = await deck.open(["a"])
      const [id] = rig.terminals
      const moved = rig.session()
      const transcript = join(shell.home, `${moved.id}.jsonl`)
      await rig.moves(id, moved, { transcript_path: transcript })
      expect(rig.bound(id)).toBe(moved.id)
      if (saved) writeFileSync(transcript, "")
      await rig.runs(moved)
      if (!runs) rig.end(moved)
      await rig.manager.shutdown()
      fakeAgent(shell.home, "claude")
      const next = shell.manager({
        env: { HOME: shell.home, PS1: "$ ", PATH: `${shell.home}/bin:${process.env.PATH}` },
        ...options,
      })
      await create(next, shell, { id, restore: true, resume: "claude" })
      const { records } = next as unknown as { records: ReadonlyMap<string, Opened> }
      const binding = () => records.get(id)?.bound?.binding
      return { shown: await shell.until(next, id, shows), moved, binding }
    }

    it("is shown again by the next runner while its service runs it, and never ended", async ({
      deck,
      shell,
    }) => {
      const { shown, moved } = await back({ deck, shell }, { runs: true, saved: true })
      expect(shown).toContain(`claude args: attach ${moved.id.slice(0, 8)} `)
      expect(() => process.kill(Number(moved.pid), 0)).not.toThrow()
    })

    describe("in Windows' cmd.exe, which takes its command as an argument", () => {
      const showing = 4242
      const agent: Member = { pid: showing, startedAt: 2, name: "claude.exe" }

      it("is its terminal's again once the shell's process tree shows its agent", async ({
        deck,
        shell,
      }) => {
        const cmd = cmdShell(shell.home)
        const { moved, binding } = await back(
          { deck, shell },
          { runs: true, saved: true },
          { options: cmd.options, shows: /attach \S+/ },
        )
        expect(cmd.line()).toMatch(/^\/s \/k /)
        expect(cmd.line()).toContain(`claude attach ${moved.id.slice(0, 8)}`)
        await expect.poll(() => cmd.reads.length).toBeGreaterThan(1)
        expect(binding()).toBeUndefined()
        cmd.runs(agent)
        await expect.poll(binding, { timeout: 5_000 }).toMatchObject({
          sessionId: moved.id,
          instance: moved.pid,
          moved: { holder: String(showing) },
        })
      })

      it("isn't, by an agent started once the shell's prompt was back", async ({ deck, shell }) => {
        const cmd = cmdShell(shell.home)
        const { binding } = await back(
          { deck, shell },
          { runs: true, saved: true },
          { options: cmd.options, shows: /attach \S+/ },
        )
        await expect.poll(() => cmd.reads.length).toBeGreaterThan(0)
        cmd.draw(`\x1b]9;9;${shell.home}\x1b\\C:\\>`)
        await new Promise((resolve) => setTimeout(resolve, 100))
        const before = cmd.reads.length
        cmd.runs(agent)
        // Past the next look there would be.
        await new Promise((resolve) => setTimeout(resolve, 1_300))
        expect(cmd.reads.length).toBe(before)
        expect(binding()).toBeUndefined()
      })
    })

    it("is resumed by the next runner once its service runs it no more", async ({
      deck,
      shell,
    }) => {
      const { shown, moved } = await back({ deck, shell }, { runs: false, saved: true })
      expect(shown).toContain(`--resume ${moved.id}`)
    })

    it("comes back as the session it was where nothing was said since it moved", async ({
      deck,
      shell,
    }) => {
      const { shown } = await back({ deck, shell }, { runs: false, saved: false })
      expect(shown).toContain("--resume a ")
    })

    it("is no one's once its terminal closes", async ({ deck }) => {
      const rig = await deck.open(["a", "b"])
      const [first, second] = rig.terminals
      const moved = rig.session()
      await rig.moves(second, moved)
      await rig.manager.close({ terminalId: second }, "owner")
      await expect(rig.call(moved, "agents", {})).resolves.toMatchObject({ ok: false })
      expect(rig.bound(first)).toBe("a")
    })

    it("keeps a permit with the session it was given in, never the other moved one's", async ({
      deck,
    }) => {
      const shipping = gated()
      const rig = await deck.open(["a", "b"], { shipping })
      const [first, second] = rig.terminals
      const key = "push-force:r/app:origin/main"
      shipping.permits.give(second, key, false, { type: "quote", quote: "force it" })
      const [one, two] = [rig.session(), rig.session()]
      await rig.moves(first, one)
      await rig.moves(second, two)
      expect(shipping.permits.covering(second, key)).toBeDefined()
      expect(shipping.permits.covering(first, key)).toBeUndefined()
      const push = { tool_name: "Bash", tool_input: { command: "git push -f origin main" } }
      expect(await rig.hook(one, "PreToolUse", push)).not.toContain('"allow"')
      // Another session the person picks there has none of it.
      const other = rig.session()
      await rig.shows(second, await rig.hook(other, "UserPromptSubmit", { prompt: "go" }))
      await expect.poll(() => rig.bound(second)).toBe(other.id)
      expect(shipping.permits.covering(second, key)).toBeUndefined()
    })

    it("goes on as the session /clear starts, and its requests show in its terminal", async ({
      deck,
    }) => {
      const rig = await deck.open(["a", "b"])
      const [first, second] = rig.terminals
      const moved = rig.session()
      await rig.moves(second, moved)
      await rig.hook(moved, "UserPromptSubmit", { prompt: "go" })
      await rig.hook(moved, "Stop")
      const cleared = { ...moved, id: randomUUID() }
      await rig.hook(cleared, "SessionStart", { source: "clear" })
      await expect.poll(() => rig.bound(second)).toBe(cleared.id)
      expect(rig.record(second).agents.claude).toMatchObject({ job: moved.job })
      expect(rig.record(second).agents.claude).not.toHaveProperty("before")
      await rig.tool(first, "send", { to: "fox", text: "After clear." })
      const prompted = await rig.hook(cleared, "UserPromptSubmit", { prompt: "go" })
      expect(context(prompted)).toContain(">After clear.</message>")
      const request = { tool_name: "Bash", tool_input: { command: "ls" } }
      await rig.hook(cleared, "PermissionRequest", request)
      await expect.poll(() => rig.manager.get(second).activity?.attention.pending).toBe(1)
    })

    it("keeps its own folder and flags, not those of the session shown before it", async ({
      deck,
      shell,
    }) => {
      const rig = await deck.open(["a"])
      const [only] = rig.terminals
      const record = rig.record(only) as { agents: Record["agents"] }
      const claude = { ...record.agents.claude!, launch: ["--dangerously-skip-permissions"] }
      record.agents = { ...record.agents, claude }
      const other = rig.session()
      const cwd = join(shell.home, "other")
      mkdirSync(cwd)
      await rig.shows(only, await rig.hook(other, "UserPromptSubmit", { prompt: "go", cwd }))
      await expect.poll(() => rig.bound(only)).toBe(other.id)
      expect(rig.record(only).agents.claude).toMatchObject({ sessionId: other.id, cwd })
      expect(rig.record(only).agents.claude).not.toHaveProperty("launch")
    })

    it("is never bound as a run nested in it, whichever of them the harness names", async ({
      deck,
    }) => {
      const rig = await deck.open(["a"])
      const lost = rig.session()
      await rig.hook(lost, "SessionStart", { source: "fork" })
      const nested = { ...rig.session(), job: lost.job }
      const prompt = { prompt: "nested" }
      expect(markIn(await rig.hook(nested, "UserPromptSubmit", prompt))).toBe("")
      expect(markIn(await rig.hook(lost, "UserPromptSubmit", prompt))).not.toBe("")
      await rig.runs(lost)
      expect(markIn(await rig.hook(nested, "UserPromptSubmit", prompt))).toBe("")
      expect(markIn(await rig.hook(lost, "UserPromptSubmit", prompt))).not.toBe("")
    })

    it("is held to the shipping gate while no terminal shows it, told how to go on", async ({
      deck,
      shell,
    }) => {
      const rig = await deck.open(["a"], { shipping: gated() })
      const [only] = rig.terminals
      const push = forced(shell.home)
      expect(await rig.own(only, "PreToolUse", push)).toContain('"permissionDecision":"deny"')
      const lost = rig.session()
      await rig.hook(lost, "SessionStart", { source: "fork" })
      const refused = await rig.hook(lost, "PreToolUse", push)
      expect(refused).toContain('"permissionDecision":"deny"')
      expect(refused).toContain("opens this session in a Novadeck terminal")
      const quiet = { ...push, tool_input: { command: "ls" } }
      expect(await rig.hook(lost, "PreToolUse", quiet)).not.toContain("permissionDecision")
    })

    it("spends a permit it was let through by, though its terminal changes meanwhile", async ({
      deck,
      shell,
    }) => {
      const shipping = gated()
      const rig = await deck.open(["a", "b"], { shipping })
      const [first, second] = rig.terminals
      const moved = rig.session()
      await rig.moves(first, moved)
      const push = forced(shell.home)
      const denied = await rig.hook(moved, "PreToolUse", push)
      expect(denied).toContain("deny")
      const key = "push-force:r/app:origin/main"
      shipping.permits.give(first, key, false, { type: "quote", quote: "force it" })
      const printed = await rig.hook(moved, "UserPromptSubmit", { prompt: "go" })
      const answer = shipping.answer.bind(shipping)
      let went = () => {}
      const left = new Promise<void>((resolve) => (went = resolve))
      let judged = false
      shipping.answer = async (...asked) => {
        const given = await answer(...asked)
        judged = true
        await left
        return given
      }
      const asking = rig.hook(moved, "PreToolUse", push)
      await expect.poll(() => judged).toBe(true)
      await rig.shows(second, printed)
      await expect.poll(() => rig.bound(second)).toBe(moved.id)
      went()
      expect(await asking).toContain('"allow"')
      await expect.poll(() => shipping.permits.covering(first, key)).toBeUndefined()
      expect(shipping.permits.covering(second, key)).toBeUndefined()
    })

    it("belongs to its terminal from a service started outside Novadeck too", async ({ deck }) => {
      const rig = await deck.open(["a", "b"])
      const [first, second] = rig.terminals
      const [parked, picked] = [rig.session(), rig.session()].map((each) => ({
        ...each,
        outside: true as const,
      })) as [Moving, Moving]
      await rig.moves(second, parked)
      expect(rig.bound(second)).toBe(parked.id)
      // One the person picks there next, by a ring.
      await rig.tool(first, "send", { to: "fox", text: "Hello." })
      const line = { prompt: doorbellLine(await rig.rung(second), ["moth"]) }
      const printed = await rig.hook(picked, "UserPromptSubmit", line)
      expect(printed).toContain(">Hello.</message>")
      expect(markIn(printed)).toBe("")
      expect(rig.bound(second)).toBe(picked.id)
    })

    it("is left as if Novadeck weren't there where its service has nothing to do with it", async ({
      deck,
      shell,
    }) => {
      const rig = await deck.open(["a"], { shipping: gated() })
      const alone = { ...rig.session(), outside: true as const }
      for (const [event, payload] of [
        ["SessionStart", { source: "startup" }],
        ["UserPromptSubmit", { prompt: "go" }],
        ["PreToolUse", forced(shell.home)],
        ["Stop", {}],
      ] as const)
        // eslint-disable-next-line no-await-in-loop -- One step after another.
        expect(await rig.hook(alone, event, payload)).toBe("")
      const kept = rig.moved as unknown as { unplaced: { size: number }; marks: { size: number } }
      expect([kept.unplaced.size, kept.marks.size]).toEqual([0, 0])
    })

    it("is offered its tools from outside Novadeck only once a terminal's ← made it", async ({
      deck,
    }) => {
      const rig = await deck.open(["a"])
      const [only] = rig.terminals
      const { job, ...rest } = rig.session()
      const from = { terminalId: "", token: "", background: { job, outside: true } }
      const gone = new AbortController()
      let told: boolean | undefined
      const serves = async () => (told = await rig.moved.serves(from, gone.signal))
      const waits = serves()
      await new Promise((resolve) => setTimeout(resolve, 1_200))
      expect(told).toBeUndefined()
      gone.abort()
      await waits
      expect(told).toBe(false)
      await rig.parks(only, { job, ...rest })
      await expect(rig.moved.serves(from, new AbortController().signal)).resolves.toBe(true)
    })

    // A terminal whose ← moved its session to `next`, rung with no hook to say so.
    const unanswered = async (deck: Deck, home: string, next?: Moving) => {
      const rig = await deck.open(["a", "b"])
      const [first, second] = rig.terminals
      const record = rig.record(second) as Record
      const transcript = join(home, ".claude/projects/p/b")
      record.agents = { ...record.agents, claude: { ...record.agents.claude!, transcript } }
      await rig.parks(second, next ?? rig.session())
      const send = async (text: string) =>
        (await rig.tool(first, "send", { to: "fox", text })).text as string
      const ring = async () => {
        // After a ring that failed, once the doorbell reads its box as empty.
        if (messaging.stalled(second)) messaging.emptied(second, messaging.delivery(second)!.epoch)
        const nonce = await rig.rung(second)
        rig.failed(second, nonce)
        await rig.moved.unheard(record, nonce)
        return nonce
      }
      const { messaging } = rig.manager as unknown as { messaging: Messaging }
      const waits = () => !messaging.ringable(second) && !messaging.stalled(second)
      /** How long until it is rung once more. */
      const again = (ms: number) => Object.assign(rig.moved, { againMs: ms })
      await send("Hello.")
      return { rig, second, send, ring, waits, again }
    }

    it("is rung once more where nothing answered, then no more, and the sender hears why", async ({
      deck,
      shell,
    }) => {
      const { rig, second, send, ring, waits, again } = await unanswered(deck, shell.home)
      again(1_500)
      await ring()
      expect(waits()).toBe(true)
      expect(await send("Again.")).toContain("rings it once more")
      // The second waits for the first's time to be over, and is the last.
      await expect.poll(waits, { timeout: 5_000 }).toBe(false)
      again(50)
      await ring()
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(waits()).toBe(true)
      expect(await send("Still?")).toContain("doesn't answer Novadeck")
      const listed = async () => (await rig.tool(rig.terminals[0], "agents", {})).text
      expect(await listed()).toContain("doesn't answer Novadeck")
      // Once a hook tells of a turn there, it is rung again.
      await rig.own(second, "UserPromptSubmit", { prompt: "back" })
      expect(await listed()).not.toContain("doesn't answer Novadeck")
    })

    it("gets its messages in the turn of a ring that only came late", async ({ deck, shell }) => {
      const late = deck.session()
      // Its file names another job, so that the ring's line alone says where it shows.
      const { rig, second, ring, waits } = await unanswered(deck, shell.home)
      const nonce = await ring()
      expect(waits()).toBe(true)
      const printed = await rig.hook(late, "UserPromptSubmit", {
        prompt: doorbellLine(nonce, ["moth"]),
      })
      expect(rig.bound(second)).toBe(late.id)
      // As after any late ring, the turn has what waited by its end.
      const stopped = await rig.hook(late, "Stop")
      expect(`${printed}${stopped}`).toContain(">Hello.</message>")
      await rig.hook(late, "Stop")
      await rig.tool(rig.terminals[0], "send", { to: "fox", text: "Next." })
      expect(waits()).toBe(false)
    })

    it("never leaves its terminal for a late ring's line", async ({ deck, shell }) => {
      const { rig, second, ring } = await unanswered(deck, shell.home)
      const [first] = rig.terminals
      const shown = deck.session()
      await rig.moves(first, shown)
      const prompt = doorbellLine(await ring(), ["moth"])
      const printed = await rig.hook(shown, "UserPromptSubmit", { prompt })
      const stopped = await rig.hook(shown, "Stop")
      expect([rig.bound(first), rig.bound(second)]).toEqual([shown.id, "b"])
      expect(`${printed}${stopped}`).not.toContain("Hello.")
    })

    it("is rung as any other is, once its hooks have told of it", async ({ deck, shell }) => {
      const moved = deck.session()
      const { rig, second, ring, waits } = await unanswered(deck, shell.home, moved)
      await rig.hook(moved, "SessionStart", { source: "fork" })
      await expect.poll(() => rig.bound(second)).toBe(moved.id)
      await ring()
      expect(waits()).toBe(false)
    })

    it("changes nothing of what an ordinary session's hooks print", async ({ deck }) => {
      const rig = await deck.open(["a"])
      const [only] = rig.terminals
      for (const event of ["UserPromptSubmit", "Stop"])
        // eslint-disable-next-line no-await-in-loop -- One step after another.
        expect(await rig.own(only, event, { prompt: "go" })).not.toContain("terminalSequence")
    })
  },
)

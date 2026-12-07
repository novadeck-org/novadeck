import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { delimiter, dirname, join } from "node:path"

import type { Terminals } from "../terminals/index.js"
import { describe, expect } from "../test.js"
import {
  bash,
  screen,
  it,
  create,
  reporter,
  fakeAgent,
  fakeClaude,
  show,
  showStandIn,
  type Fixture,
} from "./integration.test-support.js"

// What the peers of a fresh terminal in the session are told of the others: an agent
// expected in one, not started yet, is listed so.
const expecting = async (shell: Fixture, manager: Terminals): Promise<string> => {
  showStandIn(shell.home)
  writeFileSync(join(shell.home, ".bashrc"), 'export PATH="$HOME/bin:$PATH"\n')
  const caller = await create(manager, shell)
  const [listed] = (await show(shell, manager, caller.id, [
    { request: {}, type: "agents" as "open" },
  ])) as { text?: string }[]
  return listed?.text ?? ""
}

describe.skipIf(process.platform === "win32" || !existsSync(bash))(
  "bash shell integration: startup and resume",
  () => {
    it("loads the person's own .bashrc and reports each prompt's directory", async ({ shell }) => {
      const directory = join(shell.home, "my dir ż")
      mkdirSync(directory)
      writeFileSync(join(shell.home, ".bashrc"), "FROM_BASHRC=loaded\n")
      const manager = shell.manager()
      const next = shell.watch(manager)
      const terminal = await create(manager, shell)
      manager.write(
        { terminalId: terminal.id, data: `cd '${directory}'; echo $FROM_BASHRC\r` },
        "owner",
      )
      const moved = await next((summary) => summary.cwd === directory)
      expect(moved.id).toBe(terminal.id)
      await shell.until(manager, terminal.id, "loaded")
      expect(shell.store.terminal(terminal.id)?.cwd).toBe(directory)
    })

    it("resumes the saved agent session at the first prompt, as if typed there", async ({
      shell,
    }) => {
      // Input while .bashrc runs would be read by it instead of the prompt; the person's own
      // prompt commands run first, as they would before a typed command.
      writeFileSync(
        join(shell.home, ".bashrc"),
        [
          'export PATH="$HOME/bin:$PATH"',
          'sleep 0.5; read -t 0.5 early; echo "rc read [$early]"',
          "PROMPT_COMMAND='export FROM_PROMPT=yes'",
          "HISTFILE=~/.bash_history",
        ].join("\n"),
      )
      fakeAgent(shell.home, "claude")
      const id = randomUUID()
      shell.saveSession(id, "claude", "abc-1")
      const manager = shell.manager()
      await create(manager, shell, { id, restore: true, resume: "claude" })
      const shown = await shell.until(
        manager,
        id,
        "claude args: --resume abc-1 prompt=[yes] resume=[]",
      )
      expect(shown).toContain("rc read []")
      // Nothing was typed: no command line shows, and none is kept in the history.
      expect(shown).not.toContain("$ claude")
      manager.write({ terminalId: id, data: "\rhistory\r" }, "owner")
      const after = await shell.until(manager, id, /history\r?\n[\s\S]*\$ /)
      expect(after).not.toMatch(/\d+ +claude/)
    })

    // A Claude Code session reports where its Bash tool `cd`ed (a compact's SessionStart), and
    // the terminal's folder follows; its own stays where it bound, which Claude Code keys
    // its project, memory and instructions by.
    it("resumes the agent where its session bound, not where its terminal was last", async ({
      shell,
    }) => {
      writeFileSync(join(shell.home, ".bashrc"), 'export PATH="$HOME/bin:$PATH"\n')
      const bin = join(shell.home, "bin")
      mkdirSync(bin, { recursive: true })
      // Each run counted, so a restart's shows apart from the first's.
      writeFileSync(
        join(bin, "claude"),
        '#!/bin/sh\nn=$(($(cat "$HOME/runs" 2>/dev/null || echo 0) + 1)); echo $n > "$HOME/runs"\necho "claude $n in [$PWD] $*"\nread line\n',
        { mode: 0o755 },
      )
      const project = join(shell.home, "project")
      const below = join(project, "data", "raw")
      mkdirSync(below, { recursive: true })
      const id = randomUUID()
      shell.store.saveTerminal({
        id,
        sessionId: shell.sessionId,
        cwd: below,
        handle: shell.store.giveHandle(shell.sessionId),
        naming: { person: null, opener: null, murmur: null, own: null, summary: null },
        openedBy: null,
        ledBy: null,
        command: null,
        lastProgram: null,
        work: null,
        agents: { claude: { sessionId: "abc-1", seq: 1, cwd: project } },
        promptedAt: null,
      })
      const manager = shell.manager()
      await create(manager, shell, { id, restore: true, resume: "claude" })
      await shell.until(manager, id, `claude 1 in [${project}] --resume abc-1`)

      // Restarted after its shell went elsewhere and ended, it resumes there again.
      const next = shell.watch(manager)
      manager.write({ terminalId: id, data: `\rcd '${below}'\r` }, "owner")
      await next((summary) => summary.id === id && summary.cwd === below)
      manager.write({ terminalId: id, data: "exit\r" }, "owner")
      await next((summary) => summary.id === id && summary.exit !== null)
      await manager.restart({ terminalId: id, cols: 100, rows: 20, resume: "claude" }, "owner")
      await shell.until(manager, id, `claude 2 in [${project}] --resume abc-1`)
    })

    it("resumes the agent where its terminal was last once its session's folder is gone", async ({
      shell,
    }) => {
      writeFileSync(join(shell.home, ".bashrc"), 'export PATH="$HOME/bin:$PATH"\n')
      const bin = join(shell.home, "bin")
      mkdirSync(bin, { recursive: true })
      // Each run counted, so a restart's shows apart from the first's.
      writeFileSync(
        join(bin, "claude"),
        '#!/bin/sh\nn=$(($(cat "$HOME/runs" 2>/dev/null || echo 0) + 1)); echo $n > "$HOME/runs"\necho "claude $n in [$PWD] $*"\nread line\n',
        { mode: 0o755 },
      )
      const last = join(shell.home, "last")
      mkdirSync(last)
      const id = randomUUID()
      shell.store.saveTerminal({
        id,
        sessionId: shell.sessionId,
        cwd: last,
        handle: shell.store.giveHandle(shell.sessionId),
        naming: { person: null, opener: null, murmur: null, own: null, summary: null },
        openedBy: null,
        ledBy: null,
        command: null,
        lastProgram: null,
        work: null,
        agents: { claude: { sessionId: "abc-1", seq: 1, cwd: join(shell.home, "gone") } },
        promptedAt: null,
      })
      const manager = shell.manager()
      await create(manager, shell, { id, restore: true, resume: "claude" })
      await shell.until(manager, id, `claude 1 in [${last}] --resume abc-1`)
    })

    it("starts a new terminal's command at the first prompt, as if typed there", async ({
      shell,
    }) => {
      writeFileSync(
        join(shell.home, ".bashrc"),
        [
          'export PATH="$HOME/bin:$PATH"',
          "PROMPT_COMMAND='export FROM_PROMPT=yes'",
          "HISTFILE=~/.bash_history",
          // The person's own, which the command sees as typed, not shadowed by Novadeck's.
          "file=USERFILE resume=USERRESUME",
        ].join("\n"),
      )
      fakeAgent(shell.home, "claude")
      const manager = shell.manager()
      const terminal = await create(manager, shell, {
        command: `claude --model 'big one' "$file" "$resume"`,
      })
      const shown = await shell.until(
        manager,
        terminal.id,
        "claude args: --model big one USERFILE USERRESUME prompt=[yes] resume=[]",
      )
      expect(shown).not.toContain("$ claude")
      expect(readdirSync(join(dirname(shell.plugins), "resume"))).toEqual([])
      // Nothing was typed, so the history keeps nothing of it.
      manager.write({ terminalId: terminal.id, data: "\rhistory\r" }, "owner")
      const after = await shell.until(manager, terminal.id, /history\r?\n[\s\S]*\$ /)
      expect(after).not.toMatch(/\d+ +claude/)
    })

    it("refuses to start a terminal whose shell can't run its command", async ({ shell }) => {
      const refused = expect.objectContaining({ code: "SPAWN_FAILED" })
      // Configured arguments, a shell Novadeck doesn't integrate, and no integration at all.
      for (const options of [
        { shellArgs: [] },
        { shell: "/bin/sh" },
        { shellFiles: Promise.resolve(undefined) },
      ]) {
        const manager = shell.manager(options)
        // eslint-disable-next-line no-await-in-loop -- Each manager is tried in turn.
        await expect(create(manager, shell, { command: "claude" })).rejects.toEqual(refused)
        expect(manager.list()).toEqual([])
      }
    })

    it("resumes nothing for an agent that reported no session there", async ({ shell }) => {
      writeFileSync(join(shell.home, ".bashrc"), 'export PATH="$HOME/bin:$PATH"\n')
      fakeAgent(shell.home, "codex")
      const id = randomUUID()
      shell.saveSession(id, "claude", "abc-1")
      const manager = shell.manager()
      await create(manager, shell, { id, restore: true, resume: "codex" })
      await shell.until(manager, id, "$ ")
      manager.write({ terminalId: id, data: "echo ready\r" }, "owner")
      const shown = await shell.until(manager, id, /ready\r?\n[\s\S]*\$ /)
      expect(shown).not.toContain("args:")
    })

    for (const how of ["close", "shutdown"] as const)
      it(`ends a resumed agent with its terminal, on ${how}`, async ({ shell }) => {
        // Left running, it would keep its session open, and the next resume would fail.
        const bin = join(shell.home, "bin")
        mkdirSync(bin)
        const pidFile = join(shell.home, "agent.pid")
        writeFileSync(join(bin, "codex"), `#!/bin/sh\necho $$ > '${pidFile}'\nexec sleep 1000\n`, {
          mode: 0o755,
        })
        writeFileSync(join(shell.home, ".bashrc"), 'export PATH="$HOME/bin:$PATH"\n')
        const id = randomUUID()
        shell.saveSession(id, "codex", "abc-1")
        const manager = shell.manager()
        await create(manager, shell, { id, restore: true, resume: "codex" })
        await expect.poll(() => existsSync(pidFile), { timeout: 10_000 }).toBe(true)
        const pid = Number(readFileSync(pidFile, "utf8"))
        const alive = () => {
          try {
            process.kill(pid, 0)
            return true
          } catch {
            return false
          }
        }
        expect(alive()).toBe(true)
        if (how === "close") await manager.close({ terminalId: id })
        else await manager.shutdown()
        await expect.poll(alive, { timeout: 5_000 }).toBe(false)
      })

    it("knows once a resumed agent exits, and takes the next agent started there", async ({
      shell,
    }) => {
      const session = randomUUID()
      fakeClaude(shell.home, shell.plugins, session)
      reporter(shell.home, [{ agent: "claude", sessionId: "brand-new", seq: 1, source: "startup" }])
      writeFileSync(join(shell.home, ".bashrc"), 'export PATH="$HOME/bin:$PATH"\n')
      const id = randomUUID()
      shell.saveSession(id, "claude", session)
      const manager = shell.manager()
      const next = shell.watch(manager)
      await create(manager, shell, { id, restore: true, resume: "claude" })
      await next((summary) => summary.id === id && summary.agent === "claude")
      // The shell took the command, and nothing is left waiting.
      expect(readdirSync(join(dirname(shell.plugins), "resume"))).toEqual([])
      manager.write({ terminalId: id, data: "\r" }, "owner")
      await next((summary) => summary.id === id && summary.agent === null)
      manager.write({ terminalId: id, data: "report\r" }, "owner")
      await expect.poll(() => manager.reportedSession(id, "claude")).toBe("brand-new")
    })

    it("cancels the resume when someone types before it runs", async ({ shell }) => {
      writeFileSync(join(shell.home, ".bashrc"), 'export PATH="$HOME/bin:$PATH"\nsleep 1\n')
      fakeAgent(shell.home, "claude")
      const id = randomUUID()
      shell.saveSession(id, "claude", "abc-1")
      const manager = shell.manager()
      await create(manager, shell, { id, restore: true, resume: "claude" })
      await new Promise((resolve) => setTimeout(resolve, 300))
      manager.write({ terminalId: id, data: "echo mine\r" }, "owner")
      await shell.until(manager, id, /mine\r?\n[\s\S]*\$ /)
      await new Promise((resolve) => setTimeout(resolve, 500))
      expect(await screen(manager, id)).not.toContain("args:")
      expect(readdirSync(join(dirname(shell.plugins), "resume"))).toEqual([])
      // No agent is expected there any more: its peers list none that has not started.
      expect(await expecting(shell, manager)).not.toContain("not started yet")
      // The session it would have resumed is free for another terminal.
      const other = randomUUID()
      shell.saveSession(other, "claude", "abc-1")
      await create(manager, shell, { id: other, restore: true, resume: "claude" })
      await shell.until(manager, other, "claude args: --resume abc-1")
    })

    it("expects no agent in a terminal restored without a session to resume", async ({ shell }) => {
      fakeAgent(shell.home, "claude")
      const id = randomUUID()
      const manager = shell.manager()
      await create(manager, shell, { id, restore: true, resume: "claude" })
      expect(await expecting(shell, manager)).not.toContain("not started yet")
    })

    it("keeps the resume through the mouse's scroll while the screen reports the mouse", async ({
      shell,
    }) => {
      // Something run before the resume turns mouse reporting on, as a fullscreen TUI does.
      writeFileSync(
        join(shell.home, ".bashrc"),
        `export PATH="$HOME/bin:$PATH"\nprintf '\\033[?1000h\\033[?1006hmouse on\\n'\nsleep 1\n`,
      )
      fakeAgent(shell.home, "claude")
      const id = randomUUID()
      shell.saveSession(id, "claude", "abc-1")
      const manager = shell.manager()
      await create(manager, shell, { id, restore: true, resume: "claude" })
      await shell.until(manager, id, "mouse on")
      // The wheel over it, up and down: the terminal's reports, not typing.
      manager.write({ terminalId: id, data: "\x1b[<64;10;5M\x1b[<65;10;5M" }, "owner")
      await shell.until(manager, id, "claude args: --resume abc-1")
    })

    it("shows the transcript when a shell without integration cannot resume", async ({ shell }) => {
      const id = randomUUID()
      const first = shell.manager({ shell: "/bin/sh" })
      await create(first, shell, { id })
      first.write({ terminalId: id, data: "echo before-reboot\r" }, "owner")
      await shell.until(first, id, /before-reboot\r?\n/)
      await first.shutdown()

      shell.saveSession(id, "claude", "abc-1")
      fakeAgent(shell.home, "claude")
      const second = shell.manager({
        shell: "/bin/sh",
        env: {
          HOME: shell.home,
          PS1: "$ ",
          PATH: `${join(shell.home, "bin")}:${process.env.PATH}`,
        },
      })
      await create(second, shell, { id, restore: true, resume: "claude" })
      const shown = await shell.until(second, id, "restored transcript")
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      expect(shown).toContain("before-reboot")
      expect(await screen(second, id)).not.toContain("args:")
    })

    it("resumes an agent that then reports its session from the foreground", async ({ shell }) => {
      const session = randomUUID()
      fakeClaude(shell.home, shell.plugins, session)
      writeFileSync(join(shell.home, ".bashrc"), 'export PATH="$HOME/bin:$PATH"\n')
      const id = randomUUID()
      shell.saveSession(id, "claude", session)
      const manager = shell.manager()
      const next = shell.watch(manager)
      await create(manager, shell, { id, restore: true, resume: "claude" })
      await next((summary) => summary.id === id && summary.agent === "claude")
      expect(manager.reportedSession(id, "claude")).toBe(session)
    })

    it("tells a resumed agent whose turn the stop cut short to carry on, once, and drops the saved flag", async ({
      shell,
    }) => {
      const session = randomUUID()
      fakeClaude(shell.home, shell.plugins, session)
      writeFileSync(join(shell.home, ".bashrc"), 'export PATH="$HOME/bin:$PATH"\n')
      const id = randomUUID()
      shell.saveSession(id, "claude", session, "running")
      const manager = shell.manager()
      const next = shell.watch(manager)
      await create(manager, shell, { id, restore: true, resume: "claude" })
      await next((summary) => summary.id === id && summary.agent === "claude")
      // The notice is no peer's conversation, so only the message store holds it.
      const told = () => shell.store.messages().filter(({ to }) => to.terminalId === id)
      await expect.poll(told).toMatchObject([
        {
          from: { kind: "novadeck" },
          text: expect.stringContaining("while your turn was running"),
        },
      ])
      // What it was doing is this run's own now: the saved flag went with the restore.
      await expect.poll(() => shell.store.terminal(id)?.agents.claude?.turn).toBeUndefined()
      expect(told()).toHaveLength(1)
    })

    it("tells a resumed agent nothing where it was not mid-turn, or the shell does not resume it", async ({
      shell,
    }) => {
      const session = randomUUID()
      fakeClaude(shell.home, shell.plugins, session)
      writeFileSync(join(shell.home, ".bashrc"), 'export PATH="$HOME/bin:$PATH"\n')
      const idle = randomUUID()
      shell.saveSession(idle, "claude", session)
      const manager = shell.manager()
      const next = shell.watch(manager)
      await create(manager, shell, { id: idle, restore: true, resume: "claude" })
      await next((summary) => summary.id === idle && summary.agent === "claude")
      // A terminal restored without a resume drops the flag it was saved with, telling no one.
      const plain = randomUUID()
      shell.saveSession(plain, "claude", randomUUID(), "waking")
      await create(manager, shell, { id: plain, restore: true })
      await expect.poll(() => shell.store.terminal(plain)?.agents.claude?.turn).toBeUndefined()
      await new Promise((resolve) => setTimeout(resolve, 500))
      expect(shell.store.messages()).toEqual([])
    })
  },
)

// A directory report the shell's integration didn't send is no sign its startup command ran:
// fish 4 sends its own at each prompt, as vte.sh does from bash's and zsh's on Fedora and GNOME,
// and some terminals' snippets do. Each stand-in here sends one at the first prompt, ahead of the
// integration's resume, then waits until the resume command's file is gone (as it was once the
// runner took the report for the prompt, and cancelled the startup), or one to two seconds by the
// shell's clock. Never by a count of sleeps: a spawn costs far more than 20 ms on a busy Mac, and a
// wait past the runner's startup delay ends the startup command as a never-loaded integration's.
const foreignReport = (wait: string) => ({
  report: String.raw`printf '\033]7;file://%s%s\033\\' "$(hostname)" "$PWD"`,
  wait,
})
const tries = String.raw`end=$((SECONDS + 2)); while [ -n "$NOVADECK_RESUME" ] && [ -f "$NOVADECK_RESUME" ] && [ $SECONDS -lt $end ]; do sleep 0.02; done`
const onPath = (program: string): string | undefined =>
  (process.env.PATH ?? "")
    .split(delimiter)
    .map((folder) => join(folder, program))
    .find((path) => existsSync(path))
const reporters: readonly {
  name: string
  shell: string | undefined
  file: (home: string) => [string, string]
}[] = [
  {
    name: "bash",
    shell: existsSync(bash) ? bash : undefined,
    file: (home) => {
      const { report, wait } = foreignReport(tries)
      return [
        join(home, ".bashrc"),
        `export PATH="$HOME/bin:$PATH"\n__foreign() { ${report}; ${wait}; }\nPROMPT_COMMAND=__foreign\n`,
      ]
    },
  },
  {
    name: "zsh",
    shell: onPath("zsh"),
    file: (home) => {
      const { report, wait } = foreignReport(tries)
      return [
        join(home, ".zshrc"),
        `export PATH="$HOME/bin:$PATH"\n__foreign() { ${report}; ${wait}; }\nprecmd_functions+=(__foreign)\n`,
      ]
    },
  },
  {
    name: "fish",
    shell: onPath("fish"),
    file: (home) => [
      join(home, ".config", "fish", "conf.d", "foreign.fish"),
      [
        `fish_add_path --global --prepend $HOME/bin`,
        "function __foreign --on-event fish_prompt",
        String.raw`    printf '\e]7;file://%s%s\e\\' (hostname) $PWD`,
        "    set -l end (math (date +%s) + 2)",
        '    while set -q NOVADECK_RESUME; and test -f "$NOVADECK_RESUME"; and test (date +%s) -lt $end',
        "        sleep 0.02",
        "    end",
        "end",
        "",
      ].join("\n"),
    ],
  },
]

describe.skipIf(process.platform === "win32")(
  "a directory report the shell's integration didn't send",
  () => {
    for (const { name, shell: program, file } of reporters)
      it.skipIf(program === undefined)(
        `leaves ${name}'s startup command to run`,
        async ({ shell }) => {
          const [path, content] = file(shell.home)
          mkdirSync(dirname(path), { recursive: true })
          writeFileSync(path, content)
          fakeAgent(shell.home, "claude")
          const id = randomUUID()
          shell.saveSession(id, "claude", "abc-1")
          const manager = shell.manager({
            shell: program as string,
            env: {
              HOME: shell.home,
              PS1: "$ ",
              PATH: process.env.PATH,
              XDG_CONFIG_HOME: join(shell.home, ".config"),
            },
          })
          await create(manager, shell, { id, restore: true, resume: "claude" })
          await shell.until(manager, id, "claude args: --resume abc-1")
        },
      )

    // Once the shell said it took the command, any report is its prompt again, whoever sends
    // it: a shell's hooks may lose the integration's (a plugin manager that resets them, or one
    // that replaces cmd's PROMPT). Here the command replaces them, and nothing is typed, as for an
    // agent that ends by itself: no key cancels the startup.
    it.skipIf(!existsSync(bash))(
      "takes a report for the prompt once the shell took its startup command",
      async ({ shell }) => {
        writeFileSync(
          join(shell.home, ".bashrc"),
          [
            'export PATH="$HOME/bin:$PATH"',
            String.raw`__foreign() { printf '\033]7;file://%s%s\033\\' "$HOSTNAME" "$PWD"; }`,
            "",
          ].join("\n"),
        )
        const directory = join(shell.home, "elsewhere")
        mkdirSync(directory)
        const manager = shell.manager()
        const next = shell.watch(manager)
        const terminal = await create(manager, shell, {
          command: `PROMPT_COMMAND=__foreign; cd '${directory}'`,
        })
        await next((summary) => summary.id === terminal.id && summary.cwd === directory)
      },
    )

    // A .bashrc that execs another shell, as some do to reach a newer one, leaves the
    // integration unloaded: nothing ever takes the command, and the terminal becomes a plain
    // shell once the startup's wait is over, as before.
    it.skipIf(!existsSync(bash))(
      "lets another's report end a startup command the shell never takes",
      async ({ shell }) => {
        writeFileSync(
          join(shell.home, ".bashrc"),
          [
            String.raw`__foreign() { printf '\033]7;file://%s%s\033\\' "$HOSTNAME" "$PWD"; }`,
            "export -f __foreign",
            "export PROMPT_COMMAND=__foreign",
            `exec ${bash} --norc`,
            "",
          ].join("\n"),
        )
        fakeAgent(shell.home, "claude")
        const id = randomUUID()
        shell.saveSession(id, "claude", "abc-1")
        const manager = shell.manager()
        await create(manager, shell, { id, restore: true, resume: "claude" })
        expect(manager.get(id).expecting).toBe("claude")
        const next = shell.watch(manager)
        await next((summary) => summary.id === id && !summary.expecting)
        expect(await screen(manager, id)).not.toContain("args:")
      },
      20_000,
    )
  },
)

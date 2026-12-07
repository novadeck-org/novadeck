import { spawnSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { hostname, tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { beforeAll, describe, expect, it, onTestFinished } from "vitest"

import { spawnPty } from "../pty/pty.js"
import { shellLaunch } from "./launch.js"
import { launchCode, osc7Directory, takenMark } from "./osc.js"
import { shellScriptPaths, shellScripts } from "./scripts.js"

const header = (comment: string, what: string) => `${comment} Acme ${what}.`

const onPath = (shell: string) =>
  spawnSync("sh", ["-c", `command -v ${shell}`], {
    encoding: "utf8",
  }).stdout?.trim()

// One bash for the check and the run, which gets only the launch's PATH.
const bash = onPath("bash")

describe("the shells' files", () => {
  it("are named after the prefix, with nothing of any other app's", () => {
    const files = shellScripts(shellScriptPaths("/data", "acme"), header)
    expect(files.map((file) => file.path)).toEqual([
      join("/data", "bash", "acme.bash"),
      join("/data", "zsh", ".zshenv"),
      join("/data", "zsh", ".zprofile"),
      join("/data", "zsh", ".zshrc"),
      join("/data", "fish", "acme.fish"),
      join("/data", "powershell", "acme.ps1"),
    ])
    for (const file of files) {
      expect(file.mode).toBe(0o600)
      expect(file.content).toMatch(/^# Acme shell integration for (bash|zsh|fish|PowerShell)\.\n/)
      expect(file.content).toMatch(/ACME_RESUME|ACME_ZDOTDIR/)
      expect(file.content).not.toMatch(/novadeck|codex|agent/i)
    }
  })

  it("wait for a scope before a startup command, and clear the word of it", () => {
    const scripts = shellScriptPaths("/data", "acme")
    const files = shellScripts(scripts, header)
    const named = (path: string) => files.find((file) => file.path === path)!.content
    for (const path of [scripts.bash, join("/data", "zsh", ".zshrc"), scripts.fish]) {
      const content = named(path)
      expect(content).toMatch(/__acme_scope.*ACME_SCOPE/)
      expect(content).toContain(".scope*")
      expect(content).toMatch(/(unset .*|set -e )ACME_SCOPE/)
      // Before the command is read, so removing its file while it waits still cancels it.
      expect(content.indexOf("while ")).toBeLessThan(content.indexOf("rm -f --"))
    }
    // PowerShell runs only on Windows, where it waits for the file its job's settling makes.
    const powershell = named(scripts.powershell)
    expect(powershell).toMatch(/Remove-Item Env:ACME_SCOPE/)
    expect(powershell).toMatch(/Test-Path -LiteralPath \$__acmeScope/)
    expect(powershell.indexOf("ACME_SCOPE")).toBeLessThan(powershell.indexOf("Get-Content"))
  })

  it("refuse a prefix that isn't a plain lowercase name", () => {
    for (const prefix of ["", "Acme", "acme-app", "1acme", "a b"]) {
      expect(() => shellScriptPaths("/data", prefix)).toThrow("A shell prefix is lowercase")
      const scripts = { ...shellScriptPaths("/data", "acme"), prefix }
      expect(() => shellScripts(scripts, header)).toThrow("A shell prefix is lowercase")
      expect(() => shellLaunch({ shell: "bash", scripts, env: {} })).toThrow(
        "A shell prefix is lowercase",
      )
    }
  })
})

// What the integration sends as it takes its startup command, whole.
const taken = `\u001b]${launchCode};${takenMark}\u001b\\`
// A sequence the shell's quoting broke shows as text: its ESC gone, or its terminator.
// eslint-disable-next-line no-control-regex -- ESC is what it looks for.
const broken = /(^|[^\u001b])\](6973|7);|\\e\]/

// The Linux job that runs these tests installs fish and sets this, so they can't skip there.
const fishRequired = process.env.NOVADECK_REQUIRE_FISH === "1"
const fish = spawnSync("sh", ["-c", "command -v fish"], {
  encoding: "utf8",
}).stdout?.trim()

describe.skipIf(process.platform === "win32" || (!fish && !fishRequired))("fish's file", () => {
  it("runs the startup command with bracketed paste off, and goes on as a shell", async () => {
    expect(fish, "the job sets NOVADECK_REQUIRE_FISH, so it must install fish").toBeTruthy()
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "terminal-shell-")))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
    const home = join(root, "home")
    mkdirSync(home)
    const scripts = shellScriptPaths(join(root, "shell"), "acme")
    for (const file of shellScripts(scripts, header)) {
      mkdirSync(dirname(file.path), { recursive: true })
      writeFileSync(file.path, file.content, { mode: file.mode })
    }
    const startup = {
      command: 'echo "started "(math 40 + 2)',
      file: join(root, "startup"),
    }
    writeFileSync(startup.file, startup.command)
    const launch = shellLaunch({
      shell: "fish",
      scripts,
      env: {
        HOME: home,
        PATH: "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin",
      },
      startup,
    })

    const pty = spawnPty({
      file: fish!,
      args: launch.args,
      cwd: root,
      env: launch.env,
      cols: 80,
      rows: 24,
    })
    let output = ""
    let typed = false
    const exited = new Promise<number | null>((resolve) => {
      pty.onExit(({ code }) => resolve(code))
      pty.onData((data) => {
        output += data
        // The prompt reported after the command: the person can type now.
        const started = output.indexOf("started 42")
        if (!typed && started !== -1 && output.indexOf("\u001b]7;", started) !== -1) {
          typed = true
          pty.write("echo usable (math 6 '*' 7); exit\r")
        }
      })
    })
    let ended = false
    onTestFinished(() => {
      if (!ended && pty.pid) process.kill(pty.pid, "SIGKILL")
    })

    expect(await exited).toBe(0)
    ended = true
    const started = output.indexOf("started 42")
    expect(started).toBeGreaterThan(-1)
    expect(output.match(/started 42/g)).toHaveLength(1)
    expect(existsSync(startup.file)).toBe(false)
    // It said it took the command, before running it, and every sequence it sent is whole.
    expect(output.split(taken)).toHaveLength(2)
    expect(output.indexOf(taken)).toBeLessThan(started)
    expect(output).not.toMatch(broken)
    // The prompt after it reports the directory.
    const report = output
      .slice(started)
      .split("\u001b]7;")[1]
      // eslint-disable-next-line no-control-regex -- Either terminator, ST or BEL.
      ?.split(/\u001b\\|\u0007/)[0]
    expect(osc7Directory(report ?? "", hostname())).toBe(root)
    // Off when the command ran, whatever fish had set before it, and back on after it.
    const off = output.lastIndexOf("\u001b[?2004l", started)
    expect(off).toBeGreaterThan(-1)
    expect(off).toBeGreaterThan(output.lastIndexOf("\u001b[?2004h", started))
    expect(output.indexOf("\u001b[?2004h", started)).toBeGreaterThan(started)
    // Still a shell.
    expect(output).toContain("usable 42")
  }, 30_000)
})

describe.skipIf(process.platform === "win32" || !bash)("bash's file", () => {
  it("runs the startup command once, keeps its folder first and reports the directory", () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "terminal-shell-")))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
    const home = join(root, "home")
    const cwd = join(root, "My Dir ż")
    const first = join(root, "first")
    for (const directory of [home, cwd, first]) mkdirSync(directory)
    // The person's own startup file puts another folder first.
    writeFileSync(join(home, ".bashrc"), 'PATH="/elsewhere:$PATH"\n')
    const scripts = shellScriptPaths(join(root, "shell"), "acme")
    for (const file of shellScripts(scripts, header)) {
      mkdirSync(dirname(file.path), { recursive: true })
      writeFileSync(file.path, file.content, { mode: file.mode })
    }
    const startup = {
      command: 'echo "started $((40 + 2))"',
      file: join(root, "startup"),
    }
    writeFileSync(startup.file, startup.command)

    const launch = shellLaunch({
      shell: "bash",
      scripts,
      env: { HOME: home, PATH: "/usr/bin:/bin" },
      pathFirst: first,
      startup,
    })
    const run = spawnSync(bash ?? "bash", [...launch.args, "-i"], {
      cwd,
      env: launch.env,
      input: 'printf "path=%s\\n" "$PATH"\nprintf "resume=%s\\n" "${ACME_RESUME-unset}"\nexit\n',
      encoding: "utf8",
      timeout: 15_000,
    })

    expect(run.stdout).toContain("started 42\n")
    expect(run.stdout.match(/started/g)).toHaveLength(1)
    expect(existsSync(startup.file)).toBe(false)
    // Back in front of what the person's file put first; the launch's own copy stays behind it.
    expect(run.stdout).toContain(`path=${first}:/elsewhere:${first}:/usr/bin:/bin\n`)
    expect(run.stdout).toContain("resume=unset\n")
    const reports = run.stdout
      .split("\u001b]7;")
      .slice(1)
      .map((report) => report.split("\u001b\\")[0])
    expect(reports.length).toBeGreaterThan(0)
    for (const data of reports) expect(osc7Directory(data ?? "", hostname())).toBe(cwd)
    // It said it took the command, once, before running it, and every sequence it sent is whole.
    expect(run.stdout.split(taken)).toHaveLength(2)
    expect(run.stdout.indexOf(taken)).toBeLessThan(run.stdout.indexOf("started 42"))
    expect(run.stdout).not.toMatch(broken)
  })
})

// The runner writes a startup command as UTF-8 without a BOM, which Windows PowerShell 5.1 reads
// in the system's code page unless told: accents in an agent's start line or a path it names
// came out garbled. Both PowerShells run where installed.
describe.runIf(process.platform === "win32")("PowerShell's startup command", () => {
  // A cold Windows PowerShell's first cmdlets (the script's Test-Path, Get-Content and
  // Remove-Item) took about a minute on CI's Windows: run them once first, so the case doesn't
  // pay it under its own time limit (as the plugins' hook tests do).
  beforeAll(() => {
    spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Test-Path ."], {
      stdio: "ignore",
      timeout: 170_000,
    })
  }, 180_000)

  for (const program of ["powershell.exe", "pwsh.exe"])
    it.skipIf(spawnSync(program, ["-NoProfile", "-Command", "exit 0"]).error !== undefined)(
      `is read as UTF-8 in ${program}, accents and all`,
      { timeout: 120_000 },
      () => {
        const root = realpathSync.native(mkdtempSync(join(tmpdir(), "terminal-shell-")))
        onTestFinished(() => rmSync(root, { recursive: true, force: true }))
        const scripts = shellScriptPaths(join(root, "shell"), "acme")
        for (const file of shellScripts(scripts, header)) {
          mkdirSync(dirname(file.path), { recursive: true })
          writeFileSync(file.path, file.content, { mode: file.mode })
        }
        const folder = join(root, "Équipe ż")
        mkdirSync(folder)
        const out = join(folder, "out.txt")
        const resume = join(root, "startup")
        writeFileSync(resume, `[IO.File]::WriteAllText('${out}', 'Étape : équipe, żółw')`)
        const run = spawnSync(
          program,
          ["-NoProfile", "-NonInteractive", "-Command", `. '${scripts.powershell}'`],
          {
            env: { ...process.env, ACME_RESUME: resume },
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
            timeout: 110_000,
          },
        )
        expect(run.error).toBeUndefined()
        expect(readFileSync(out, "utf8")).toBe("Étape : équipe, żółw")
      },
    )
})

// Run for real wherever the shell is, on a terminal, as each draws a first prompt only there:
// /proc is what it reads, and nothing sets the variable on any other system.
describe.skipIf(process.platform !== "linux")("a scope that doesn't come", () => {
  for (const [name, path] of [
    ["bash", bash],
    ["zsh", onPath("zsh")],
    ["fish", onPath("fish")],
  ] as const)
    it.skipIf(!path)(`leaves ${name} running its startup command, with no word of it`, async () => {
      const root = realpathSync.native(mkdtempSync(join(tmpdir(), "terminal-shell-")))
      onTestFinished(() => rmSync(root, { recursive: true, force: true }))
      const home = join(root, "home")
      mkdirSync(home)
      const scripts = shellScriptPaths(join(root, "shell"), "acme")
      for (const file of shellScripts(scripts, header)) {
        mkdirSync(dirname(file.path), { recursive: true })
        writeFileSync(file.path, file.content, { mode: file.mode })
      }
      const out = join(root, "out")
      const startup = {
        command: `echo "scope=[$ACME_SCOPE]" > '${out}'`,
        file: join(root, "startup"),
      }
      writeFileSync(startup.file, startup.command)
      const launch = shellLaunch({
        shell: name,
        scripts,
        env: {
          HOME: home,
          PATH: `${dirname(path!)}:/usr/bin:/bin`,
          TERM: "xterm-256color",
        },
        startup,
        scoped: true,
      })
      const began = performance.now()
      const pty = spawnPty({
        file: path!,
        args: launch.args,
        cwd: root,
        env: launch.env,
        cols: 80,
        rows: 24,
      })
      let ended = false
      onTestFinished(() => {
        if (!ended && pty.pid) process.kill(pty.pid, "SIGKILL")
      })
      let output = ""
      let typed = false
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () =>
            reject(
              new Error(
                `${name} never ended: ${JSON.stringify({
                  startupFileLeft: existsSync(startup.file),
                  commandWrote: existsSync(out),
                  drew: output.slice(-600),
                })}`,
              ),
            ),
          15_000,
        )
        pty.onExit(() => {
          ended = true
          clearTimeout(timer)
          resolve()
        })
        // The command has run, and the shell draws its prompt next: leave as a person would, as
        // `exit` in the command itself doesn't end fish 4.2.1, which carries on to its prompt.
        pty.onData((data) => {
          output += data
          if (typed || !existsSync(out)) return
          typed = true
          pty.write("exit\r")
        })
      })
      expect(readFileSync(out, "utf8")).toBe("scope=[]\n")
      // This shell is in no scope of that name, so it waited its whole time, and no more.
      const waited = performance.now() - began
      expect(waited).toBeGreaterThanOrEqual(200)
      expect(waited).toBeLessThan(10_000)
    })
})

// A startup command is a command like any other: one that reads a line, as a login or a question
// before an agent's screen does, gets the terminal as the shell gives its commands, echoing what's
// typed and ending a line at Enter. fish runs it from its prompt event, inside its line editor,
// which has turned both off for itself, so there the integration turns them on around it and back
// after. The prompt fish draws next says which modes its editor reads keys in.
describe.skipIf(process.platform === "win32")("a startup command that reads a line", () => {
  const pwsh = onPath("pwsh")
  // A cold PowerShell 7 took more than 15 s on CI's Linux to start at all: start it once first, so
  // its row doesn't pay that under its own limit (as Windows PowerShell's UTF-8 test does).
  beforeAll(() => {
    if (pwsh)
      spawnSync(pwsh, ["-NoProfile", "-NonInteractive", "-Command", "Test-Path ."], {
        stdio: "ignore",
        timeout: 170_000,
      })
  }, 180_000)

  for (const [name, path] of [
    ["bash", bash],
    ["zsh", onPath("zsh")],
    ["fish", fish || (fishRequired ? "fish" : undefined)],
    ["pwsh", pwsh],
  ] as const)
    // PowerShell's start, warm, still takes seconds of the limit on a busy runner.
    it.skipIf(!path)(
      `gets what's typed in ${name}, echoed, at Enter`,
      { timeout: name === "pwsh" ? 60_000 : 20_000 },
      async () => {
        const root = realpathSync.native(mkdtempSync(join(tmpdir(), "terminal-shell-")))
        onTestFinished(() => rmSync(root, { recursive: true, force: true }))
        const home = join(root, "home")
        mkdirSync(join(home, ".config", "fish", "functions"), { recursive: true })
        writeFileSync(
          join(home, ".config", "fish", "functions", "fish_prompt.fish"),
          [
            "function fish_prompt",
            "    if stty -a </dev/tty | string match -q -- '*-icanon*'",
            "        echo -n 'editing> '",
            "    else",
            "        echo -n 'lines> '",
            "    end",
            "end",
            "",
          ].join("\n"),
        )
        const scripts = shellScriptPaths(join(root, "shell"), "acme")
        for (const file of shellScripts(scripts, header)) {
          mkdirSync(dirname(file.path), { recursive: true })
          writeFileSync(file.path, file.content, { mode: file.mode })
        }
        const startup = {
          command: `sh -c 'echo ready; read line; echo "read [$line]"'`,
          file: join(root, "startup"),
        }
        writeFileSync(startup.file, startup.command)
        const launch = shellLaunch({
          shell: name,
          scripts,
          env: {
            HOME: home,
            PATH: `${dirname(path!)}:/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin`,
            TERM: "xterm-256color",
          },
          startup,
        })
        const pty = spawnPty({
          file: path!,
          args: launch.args,
          cwd: root,
          env: launch.env,
          cols: 80,
          rows: 24,
        })
        // The shell is ended here once it has drawn its prompt after the command, not by an `exit`
        // typed into its line editor, which the test doesn't need.
        let ended = false
        onTestFinished(() => {
          if (!ended && pty.pid) process.kill(pty.pid, "SIGKILL")
        })
        let output = ""
        // How many times the output so far asks, which a terminal answers once each, though the
        // question come split across two reads.
        const times = (asked: string) => output.split(asked).length - 1
        let typed = false
        let answered = { attributes: 0, cursor: 0 }
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(
            () =>
              reject(
                new Error(`${name} never read the line: ${JSON.stringify(output.slice(-600))}`),
              ),
            name === "pwsh" ? 50_000 : 15_000,
          )
          pty.onExit(() => {
            ended = true
            clearTimeout(timer)
            reject(new Error(`${name} ended: ${JSON.stringify(output.slice(-600))}`))
          })
          pty.onData((data) => {
            output += data
            // Answered as a terminal would: fish 4 asks what the terminal is (and waits two
            // seconds for nothing otherwise), and PowerShell's line editor where its cursor is,
            // reading what's typed meanwhile as the answer.
            const asked = {
              attributes: times("\u001b[0c") + times("\u001b[c"),
              cursor: times("\u001b[6n"),
            }
            const answers =
              "\u001b[?62;22c".repeat(asked.attributes - answered.attributes) +
              "\u001b[1;1R".repeat(asked.cursor - answered.cursor)
            if (answers) pty.write(answers)
            answered = asked
            if (!typed && output.includes("ready")) {
              typed = true
              pty.write("hello\r")
            }
            // Done once the shell reports its prompt after the command, and fish has drawn its own.
            const read = output.indexOf("read [hello]")
            const after = read === -1 ? "" : output.slice(read)
            const reported = after.includes("\u001b]7;") || after.includes("\u001b]9;9;")
            const drawn = name !== "fish" || /(editing|lines)> /.test(after)
            if (!reported || !drawn) return
            clearTimeout(timer)
            resolve()
          })
        })
        const ready = output.indexOf("ready")
        const read = output.indexOf("read [hello]")
        expect(read).toBeGreaterThan(ready)
        // The terminal echoed the line as it was typed, before the command read it.
        expect(output.slice(ready, read)).toContain("hello")
        // fish's editor reads keys its own way again once the command is done; other shells draw
        // neither prompt.
        expect({
          editing: output.includes("editing> "),
          lines: output.includes("lines> "),
        }).toEqual({ editing: name === "fish", lines: false })
      },
    )
})

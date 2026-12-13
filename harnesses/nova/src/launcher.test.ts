import { execFile } from "node:child_process"
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { promisify } from "node:util"

import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest"

import {
  novaLauncher,
  cmdLauncher,
  novaShim,
  posixLauncher,
  powershellTools,
  type NovaFiles,
} from "./launcher.js"

const run = promisify(execFile)

// What the runner says while Nova is switched off (backend/runner's harnesses/nova.ts).
const turnOn = "Turn on Nova in Preferences > Experimental."

// The fake pi prints its words, one a line, then what its environment says of Nova.
const fakePi = (platform: NodeJS.Platform): string =>
  platform === "win32"
    ? '@echo off\r\necho raw=%*\r\n:next\r\nif "%~1"=="" goto env\r\necho %~1\r\nshift\r\ngoto next\r\n:env\r\necho dir=%PI_CODING_AGENT_DIR%\r\necho mark=%NOVADECK_NOVA%\r\necho check=%PI_SKIP_VERSION_CHECK%\r\necho base=%NOVADECK_NOVA_BASE_URL%\r\necho key=%NOVADECK_NOVA_KEY%\r\necho other=%NOVADECK_OTHER%\r\n'
    : '#!/bin/sh\nfor a in "$@"; do echo "$a"; done\necho "dir=$PI_CODING_AGENT_DIR"\necho "mark=$NOVADECK_NOVA"\necho "check=$PI_SKIP_VERSION_CHECK"\necho "base=$NOVADECK_NOVA_BASE_URL"\necho "key=$NOVADECK_NOVA_KEY"\necho "other=$NOVADECK_OTHER"\n'

// `env` laid over `base` as Windows reads names, without case: its own `Path` would otherwise
// stand beside a given `PATH`, and the child take either.
const over = (base: NodeJS.ProcessEnv, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const given = new Set(Object.keys(env).map((name) => name.toUpperCase()))
  return {
    ...Object.fromEntries(Object.entries(base).filter(([name]) => !given.has(name.toUpperCase()))),
    ...env,
  }
}

describe("Nova launcher", () => {
  let root: string
  let pi: NovaFiles
  let launcher: string
  let step: (name: string) => void
  const windows = process.platform === "win32"

  beforeEach(async () => {
    step = stepTimes("NOVA_LAUNCH_STEPS")
    root = await mkdtemp(join(tmpdir(), "nova-"))
    const program = join(root, "data", "nova", "1.6.0-abc", windows ? "pi.cmd" : "pi")
    // A relay that answers as the runner does: refused where the folder `off` exists (switched
    // off), at once where the program is in place, else a fetch that puts it there, saying so on
    // stderr, or fails where the folder `offline` exists.
    const relay = join(root, windows ? "relay.cmd" : "relay")
    const folder = join(program, "..")
    await writeFile(
      relay,
      windows
        ? `@echo off\r\nif exist "${join(root, "off")}" (echo Novadeck couldn't get pi: ${turnOn.replace(">", "^>")} 1>&2 & exit /b 1)\r\nif exist "${join(root, "service")}" (echo NOVADECK_NOVA_BASE_URL=https://novadeck.dev/nova/v1& echo NOVADECK_NOVA_KEY=ndt_K-1& echo NOVADECK_OTHER=no)\r\nif exist "${program}" exit /b 0\r\nif exist "${join(root, "offline")}" (echo Novadeck couldn't get pi: offline 1>&2 & exit /b 1)\r\necho fetching %2 1>&2\r\nmkdir "${folder}"\r\ncopy /y "${join(root, "fake.cmd")}" "${program}" >nul\r\n`
        : `#!/bin/sh\n[ -d '${join(root, "off")}' ] && { echo "Novadeck couldn't get pi: ${turnOn}" >&2; exit 1; }\n[ -d '${join(root, "service")}' ] && printf 'NOVADECK_NOVA_BASE_URL=https://novadeck.dev/nova/v1\\nNOVADECK_NOVA_KEY=ndt_K-1\\nNOVADECK_OTHER=no\\n'\n[ -x '${program}' ] && exit 0\n[ -d '${join(root, "offline")}' ] && { echo "Novadeck couldn't get pi: offline" >&2; exit 1; }\necho "fetching $2" >&2\nmkdir -p '${folder}'\ncp '${join(root, "fake")}' '${program}'\nchmod 755 '${program}'\n`,
      { mode: 0o755 },
    )
    await writeFile(join(root, windows ? "fake.cmd" : "fake"), fakePi(process.platform), {
      mode: 0o755,
    })
    const extension = join(root, "shell", "plugins", "pi", "novadeck.mjs")
    await mkdir(join(extension, ".."), { recursive: true })
    await writeFile(extension, "export default () => {}\n")
    pi = { program, home: join(root, "data", "nova", "agent"), relay, extension }
    const file = novaLauncher(process.platform, pi)
    launcher = join(root, "shell", "nova", file.path)
    await mkdir(join(launcher, ".."), { recursive: true })
    await writeFile(launcher, windows ? file.content.replaceAll("\n", "\r\n") : file.content, {
      mode: file.mode ?? 0o644,
    })
    step("set up")
  })

  afterEach(() => rm(root, { recursive: true, force: true }))

  const launch = (args: readonly string[], env: NodeJS.ProcessEnv = {}) => {
    step(`launch ${args.join(" ") || "(none)"}`)
    const launched = windows
      ? // cmd by its full path: a test's own PATH may not hold it.
        run(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", launcher, ...args], {
          env: { ...over(process.env, env), NOVADECK_TERMINAL_ID: "t1" },
        })
      : run(launcher, args, {
          env: { PATH: "/usr/bin:/bin", NOVADECK_TERMINAL_ID: "t1", ...env },
        })
    return launched.finally(() => step("launched"))
  }

  // pi in place, as a fetch leaves it, with no launch to fetch it: a launch takes a Windows
  // runner 2 to 9 s (cmd, the relay's .cmd, pi's), and two in one test ran past its 20 s
  // (harness-nova-launcher-in-place-windows-timeout).
  const inPlace = async () => {
    await mkdir(join(pi.program, ".."), { recursive: true })
    await copyFile(join(root, windows ? "fake.cmd" : "fake"), pi.program)
    await chmod(pi.program, 0o755)
    step("pi in place")
  }

  const lines = (text: string) =>
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)

  it("fetches pi where it isn't in place, then starts it on its own agent folder", async () => {
    const { stdout, stderr } = await launch(["--model", "p/m", "fix it"])

    expect(stderr).toContain("fetching nova")
    const said = lines(stdout)
    // Windows' own launcher adds pi's powershell tools where it finds no bash; tested below.
    const words = said.filter((line) => !line.includes("="))
    expect(words.slice(0, 2)).toEqual(["-e", pi.extension])
    expect(words.slice(-3)).toEqual(["--model", "p/m", "fix it"])
    expect(said).toContain(`dir=${pi.home}`)
    expect(said).toContain("mark=1")
    expect(said).toContain("check=1")
  })

  it("gives pi the model service's variables the runner gave, and no other", async () => {
    await mkdir(join(root, "service"))

    const { stdout } = await launch(["go"])

    const said = lines(stdout)
    expect(said).toContain("base=https://novadeck.dev/nova/v1")
    expect(said).toContain("key=ndt_K-1")
    expect(said).toContain("other=")
  })

  it("leaves the variables a terminal has where the runner gives none, as the tour's", async () => {
    const { stdout } = await launch(["go"], {
      NOVADECK_NOVA_BASE_URL: "https://tour.test/v1",
      NOVADECK_NOVA_KEY: "ndt_run",
    })

    const said = lines(stdout)
    expect(said).toContain("base=https://tour.test/v1")
    expect(said).toContain("key=ndt_run")
  })

  it("starts pi in place without fetching it again", async () => {
    await inPlace()
    await mkdir(join(root, "offline"))

    const { stdout, stderr } = await launch(["again"])

    expect(stderr).not.toContain("fetching")
    expect(lines(stdout)).toContain("again")
  })

  it("stops with the fetch's reason, and starts nothing, where pi can't be fetched", async () => {
    await mkdir(join(root, "offline"))

    const failed = await launch([]).then(
      () => undefined,
      (error: { code?: number; stdout?: string; stderr?: string }) => error,
    )

    expect(failed?.code).toBe(1)
    expect(failed?.stderr).toContain("Novadeck couldn't get pi: offline")
    expect(lines(failed?.stdout ?? "")).toEqual([])
  })

  it("starts nothing while Nova is switched off, though it is in place", async () => {
    await inPlace()
    await mkdir(join(root, "off"))

    const failed = await launch(["go"]).then(
      () => undefined,
      (error: { code?: number; stdout?: string; stderr?: string }) => error,
    )

    expect(failed?.code).toBe(1)
    expect(failed?.stderr).toContain(`Novadeck couldn't get pi: ${turnOn}`)
    expect(lines(failed?.stdout ?? "")).toEqual([])
  })

  // Each launch of the .cmd launcher takes Windows CI 2-5 s (cmd, the relay's .cmd, `where`), so
  // one case launches once or twice: seven in a single test ran past the 20 s limit.
  describe.runIf(windows)("on Windows, with no bash of its own", () => {
    // Nowhere pi looks holds a bash: Program Files, then (x86), then PATH, which here holds
    // `where` alone (System32 may hold WSL's bash.exe, which pi would take, as the launcher does).
    let tools: string
    let none: NodeJS.ProcessEnv
    beforeEach(async () => {
      const empty = join(root, "nowhere")
      await mkdir(empty)
      tools = join(root, "tools")
      await mkdir(tools)
      await copyFile(`${process.env.SystemRoot}\\System32\\where.exe`, join(tools, "where.exe"))
      none = { ProgramFiles: empty, "ProgramFiles(x86)": empty, PATH: tools }
    })

    // Its command line as cmd gives it: a .cmd file splits its words at a comma too, pi.exe
    // doesn't. Its blanks run together: an empty %novadeck_tools% leaves two.
    const raw = (out: string) =>
      lines(out)
        .find((line) => line.startsWith("raw="))
        ?.replaceAll(/\s+/g, " ")
    const given = `novadeck.mjs" ${powershellTools.join(" ")} go`
    const plain = `novadeck.mjs" go`

    // WSL's launchers, in System32 and WindowsApps, which run commands in Linux: none of them.
    const wslPath = async () => {
      const system = join(root, "windows")
      const apps = join(root, "local")
      await mkdir(join(system, "System32"), { recursive: true })
      await mkdir(join(apps, "Microsoft", "WindowsApps"), { recursive: true })
      await writeFile(join(system, "System32", "bash.exe"), "")
      await writeFile(join(apps, "Microsoft", "WindowsApps", "bash.exe"), "")
      return [tools, join(system, "System32"), join(apps, "Microsoft", "WindowsApps")].join(";")
    }

    it("gives pi its powershell tools where nothing holds a bash", async () => {
      expect(raw((await launch(["go"], none)).stdout)?.endsWith(given)).toBe(true)
    })

    it("leaves them off where Git for Windows puts its bash", async () => {
      const git = join(root, "git")
      await mkdir(join(git, "Git", "bin"), { recursive: true })
      await writeFile(join(git, "Git", "bin", "bash.exe"), "")
      const out = raw((await launch(["go"], { ...none, ProgramFiles: git })).stdout)
      expect(out?.endsWith(plain)).toBe(true)
    })

    it("gives them where only WSL's launchers hold a bash", async () => {
      const out = raw((await launch(["go"], { ...none, PATH: await wslPath() })).stdout)
      expect(out?.endsWith(given)).toBe(true)
    })

    it("leaves them off where any other bash.exe is on PATH, WSL's launchers or not", async () => {
      await writeFile(join(tools, "bash.exe"), "")
      expect(raw((await launch(["go"], none)).stdout)?.endsWith(plain)).toBe(true)
      const wsl = { ...none, PATH: await wslPath() }
      expect(raw((await launch(["go"], wsl)).stdout)?.endsWith(plain)).toBe(true)
    })
  })
})

describe("Nova launcher's text", () => {
  const pi: NovaFiles = {
    program: "/data/nova/1.6.0-abc/pi/pi",
    home: "/data/nova/agent",
    relay: "/data/shell/novadeck-relay",
    extension: "/data/shell/plugins/pi/novadeck.mjs",
  }

  it("names its paths quoted for sh, and is executable", () => {
    const file = novaLauncher("linux", { ...pi, home: "/home/o'neil/agent" })
    expect(file).toMatchObject({ path: "nova", mode: 0o700 })
    expect(file.content).toContain(`PI_CODING_AGENT_DIR='/home/o'\\''neil/agent'`)
    // It asks the runner each time, which refuses while switched off, and takes the service's
    // two variables alone of what it prints.
    expect(posixLauncher(pi)).toContain(
      `\nnovadeck_service=$('/data/shell/novadeck-relay' fetch nova) || exit 1\n`,
    )
    expect(posixLauncher(pi)).toContain(
      `    NOVADECK_NOVA_BASE_URL=*|NOVADECK_NOVA_KEY=*) export "$novadeck_line" ;;\n`,
    )
  })

  it("on Windows takes the service's two variables alone, through a file it removes", () => {
    const cmd = cmdLauncher(pi)
    expect(cmd).toContain('fetch nova >"%novadeck_service%"\nif errorlevel 1 goto failed\n')
    expect(cmd).toContain('if "%~1"=="NOVADECK_NOVA_KEY" set "NOVADECK_NOVA_KEY=%~2"\n')
    expect(cmd.match(/del "%novadeck_service%"/g)).toHaveLength(2)
  })

  it("on Windows looks for bash where pi does before giving it powershell", () => {
    const cmd = cmdLauncher(pi)
    expect(novaLauncher("win32", pi)).toEqual({ path: "nova.cmd", content: cmd })
    const order = [
      `if exist "%ProgramFiles%\\Git\\bin\\bash.exe" goto tools`,
      `if exist "%ProgramFiles(x86)%\\Git\\bin\\bash.exe" goto tools`,
      `for /f "delims=" %%b in ('where $PATH:bash.exe 2^>nul') do for %%d in ("%%~dpb.") do`,
      `set "novadeck_tools=--tools -bash,+powershell"`,
    ].map((line) => cmd.indexOf(line))
    expect(order.every((at) => at > 0)).toBe(true)
    expect(order).toEqual(order.toSorted((a, b) => a - b))
    // No block holds a path: "(x86)" would end one.
    expect(cmd).not.toMatch(/\(\s*\r?\n/)
  })

  it("reads no variable in a Windows path that holds a %", () => {
    const cmd = cmdLauncher({
      ...pi,
      program: "C:\\Users\\a%b%\\pi.exe",
      relay: "C:\\Users\\a%b%\\relay.exe",
    })
    expect(cmd).toContain(`set "novadeck_program=C:\\Users\\a%%b%%\\pi.exe"`)
    // `call` reads its line twice.
    expect(cmd).toContain(`call "C:\\Users\\a%%%%b%%%%\\relay.exe" fetch nova`)
  })
})

// Each step's time since the test began, beside this process's CPU, printed under `label` only
// when the test fails: on a loaded Windows runner a launch here has run past its timeout where it
// takes 2 to 3 s (harness-nova-shim-windows-timeout, harness-nova-launcher-in-place-windows-timeout),
// and the steps say whether the time went to work or waiting.
const stepTimes = (label: string) => {
  const began = performance.now()
  const cpu = process.cpuUsage()
  const steps: string[] = []
  const step = (name: string): void => {
    const used = process.cpuUsage(cpu)
    steps.push(
      `${name} at ${Math.round(performance.now() - began)} ms, cpu ${Math.round((used.user + used.system) / 1000)} ms`,
    )
  }
  onTestFinished(({ task }) => {
    if (task.result?.state !== "fail") return
    step("failure")
    console.error(label, steps.join("; "))
  })
  return step
}

describe("nova, in the shims' folder", () => {
  const windows = process.platform === "win32"
  let root: string
  let step: (name: string) => void

  beforeEach(async () => {
    step = stepTimes("NOVA_SHIM_STEPS")
    root = await mkdtemp(join(tmpdir(), "nova-shim-"))
    step("folder made")
  })
  afterEach(() => rm(root, { recursive: true, force: true }))

  // `nova` in `bin`, a launcher that says it ran, and another program named nova in `other`.
  const setup = async () => {
    const bin = join(root, "bin")
    const other = join(root, "other")
    await mkdir(bin)
    await mkdir(other)
    const launcher = join(root, windows ? "launcher.cmd" : "launcher")
    const on = join(root, "on")
    await writeFile(
      launcher,
      windows ? "@echo off\r\necho launcher %*\r\n" : '#!/bin/sh\necho launcher "$@"\n',
      { mode: 0o755 },
    )
    const file = novaShim(process.platform, { launcher, on })
    const nova = join(bin, file.path)
    await writeFile(nova, windows ? file.content.replaceAll("\n", "\r\n") : file.content, {
      mode: file.mode ?? 0o644,
    })
    step("shim written")
    const theirs = join(other, windows ? "nova.cmd" : "nova")
    // The system's own folders after the test's, as a real PATH has them: Windows' `where`
    // gives up on a PATH that names a folder that isn't there.
    const system = windows ? (process.env.PATH ?? "").split(delimiter) : ["/usr/bin", "/bin"]
    // This test's own record: a run that outlives its timed-out test mustn't write into the next
    // test's, its retry's among them.
    const mark = step
    const novaRun = async (args: readonly string[], path: string) => {
      mark("nova started")
      try {
        return await (windows
          ? promisify(execFile)(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", nova, ...args], {
              env: { ...over(process.env, { PATH: path }) },
            })
          : promisify(execFile)(nova, args, { env: { PATH: path } }))
      } finally {
        mark("nova ended")
      }
    }
    return { bin, other, on, theirs, system, start: novaRun }
  }

  it("starts Nova's launcher while Nova is on", async () => {
    const { bin, on, system, start } = await setup()
    await writeFile(on, "")
    const { stdout } = await start(["open", "a.txt"], [bin, ...system].join(delimiter))
    expect(stdout.trim()).toBe("launcher open a.txt")
  })

  it("runs another nova on PATH while Nova is off, as it would run", async () => {
    const { bin, other, theirs, system, start } = await setup()
    await writeFile(
      theirs,
      windows ? "@echo off\r\necho theirs %*\r\n" : '#!/bin/sh\necho theirs "$@"\n',
      { mode: 0o755 },
    )
    const { stdout } = await start(["list"], [bin, other, ...system].join(delimiter))
    expect(stdout.trim()).toBe("theirs list")
  })

  it("says how to turn Nova on where no other nova is there", async () => {
    const { bin, system, start } = await setup()
    const failed = await start([], [bin, ...system].join(delimiter)).then(
      () => undefined,
      (error: { code?: number; stderr?: string }) => error,
    )
    expect(failed?.code).toBe(1)
    expect(failed?.stderr?.trim()).toBe(turnOn)
  })

  it("is a script with its paths quoted, never another Novadeck's nova", () => {
    const file = novaShim("linux", { launcher: "/a b/pi", on: "/a b/on" })
    expect(file).toMatchObject({ path: "nova", mode: 0o700 })
    expect(file.content).toContain(`[ -f '/a b/on' ] && exec '/a b/pi' "$@"`)
    expect(file.content).toContain('grep -qi "novadeck shim for nova"')
    expect(novaShim("win32", { launcher: "C:\\a\\nova.cmd", on: "C:\\a\\on" })).toMatchObject({
      path: "nova.cmd",
    })
  })
})

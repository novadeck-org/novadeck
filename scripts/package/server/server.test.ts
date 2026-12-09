import { spawnSync } from "node:child_process"
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { afterEach } from "vitest"

import { context, describe, expect, it } from "../../test"
import {
  architectures,
  bundleTarget,
  nodeArchive,
  ptyFiles,
  readNodePin,
  renderInstaller,
  tarballName,
} from "./server"

const pin = readFileSync(
  fileURLToPath(new URL("../../../backend/runner/node.json", import.meta.url)),
  "utf8",
)
const launcher = fileURLToPath(new URL("./novadeck-server.sh", import.meta.url))

describe("the server tarball", () => {
  it("is named by its version and architecture, as the installer downloads it", () => {
    expect(tarballName("1.18.22", "x64")).toBe("novadeck-server-1.18.22-linux-x64.tar.gz")
    expect(tarballName("1.18.22", "arm64")).toBe("novadeck-server-1.18.22-linux-arm64.tar.gz")
  })

  it("takes node-pty's prebuild for its own architecture alone", () => {
    expect(ptyFiles("arm64")).toContain("prebuilds/linux-arm64")
    expect(ptyFiles("arm64").filter((file) => file.startsWith("prebuilds/"))).toHaveLength(1)
  })

  it("renders the installer with its repository and version", () => {
    const rendered = renderInstaller(
      "repository='@REPOSITORY@'\nversion='@VERSION@'\n",
      "owner/repo",
      "1.2.3",
    )

    expect(rendered).toBe("repository='owner/repo'\nversion='1.2.3'\n")
  })
})

describe("the pinned Node", () => {
  it("names a version and a SHA-256 for every architecture", () => {
    const read = readNodePin(pin)

    expect(read.version).toMatch(/^\d+\.\d+\.\d+$/)
    for (const arch of architectures) expect(read.sha256[arch]).toMatch(/^[0-9a-f]{64}$/)
  })

  it("is downloaded from nodejs.org's own folder for that version", () => {
    const read = readNodePin(pin)

    expect(nodeArchive(read, "arm64")).toEqual({
      name: `node-v${read.version}-linux-arm64.tar.xz`,
      url: `https://nodejs.org/dist/v${read.version}/node-v${read.version}-linux-arm64.tar.xz`,
    })
  })

  it("is what the runner is bundled for, so no newer syntax passes through", () => {
    expect(bundleTarget(readNodePin(pin))).toBe(`node${readNodePin(pin).version}`)
  })

  it("refuses a pin without a checksum for each architecture", () => {
    expect(() => readNodePin('{"version": "24.22.2", "sha256": {"x64": "00"}}')).toThrow(
      "no SHA-256 for linux-x64",
    )
  })
})

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

// An installed release whose Node prints what it was started with, behind the `current`
// link and the command in ~/.local/bin, as install-server.sh lays them out.
const installed = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "novadeck-server-launcher-")))
  folders.push(root)
  const home = join(root, "home")
  const server = join(home, ".local/share/novadeck-server")
  const release = join(server, "1.2.3")
  mkdirSync(join(release, "bin"), { recursive: true })
  mkdirSync(join(release, "node/bin"), { recursive: true })
  mkdirSync(join(home, ".local/bin"), { recursive: true })
  mkdirSync(join(home, ".config/novadeck-server"), { recursive: true })
  copyFileSync(launcher, join(release, "bin/novadeck-server"))
  chmodSync(join(release, "bin/novadeck-server"), 0o755)
  writeFileSync(join(release, "VERSION"), "1.2.3\n")
  const node = join(release, "node/bin/node")
  writeFileSync(
    node,
    `#!/bin/sh
printf 'cwd=%s\\n' "$(pwd)"
printf 'args=%s\\n' "$*"
env | grep -E '^(NOVADECK_|PORT=)' | sort
`,
  )
  chmodSync(node, 0o755)
  writeFileSync(join(release, "install-server.sh"), 'printf "installer %s\\n" "$*"\n')
  symlinkSync("1.2.3", join(server, "current"))
  const command = join(home, ".local/bin/novadeck-server")
  symlinkSync(join(server, "current/bin/novadeck-server"), command)
  const settings = join(home, ".config/novadeck-server/env")
  const run = (args: readonly string[], extra: Record<string, string> = {}) =>
    spawnSync(command, args, {
      env: { HOME: home, PATH: "/usr/bin:/bin", ...extra },
      encoding: "utf8",
    })
  return { home, server, settings, run }
}

describe.runIf(process.platform === "linux")("novadeck-server", () => {
  context("starting", () => {
    it("runs the runner with this release's parts, named through current", () => {
      const { server, run } = installed()
      const current = join(server, "current")

      const { stdout } = run([])

      expect(stdout).toContain(`args=${current}/lib/cli.js\n`)
      expect(stdout).toContain(`NOVADECK_RELAY=${current}/relay/novadeck-relay\n`)
      expect(stdout).toContain(`NOVADECK_WEB=${current}/web\n`)
      expect(stdout).toContain(`NOVADECK_TOUR=${current}/tour\n`)
      // Its version, which its runner.json names.
      expect(stdout).toContain("NOVADECK_VERSION=1.2.3\n")
      // Its command, which its page names as where to make a sign-in code.
      expect(stdout).toContain("NOVADECK_COMMAND=novadeck-server\n")
    })

    it("keeps its data apart from a desktop app's, and runs in that folder", () => {
      const { server, run } = installed()

      const { stdout } = run(["start"])

      expect(stdout).toContain(`NOVADECK_DATABASE=${server}/data/workspace.sqlite\n`)
      expect(stdout).toContain(`cwd=${server}/data\n`)
    })

    it("reads the settings file, under what the environment sets", () => {
      const { settings, run } = installed()
      writeFileSync(
        settings,
        [
          "# a comment",
          "",
          "NOVADECK_TOKEN=from-the-file",
          'NOVADECK_PUBLIC_URL="https://vps.example"',
          "PORT=9000",
          "not a setting",
        ].join("\n"),
      )

      const { stdout } = run([], { PORT: "9100" })

      expect(stdout).toContain("NOVADECK_TOKEN=from-the-file\n")
      expect(stdout).toContain("NOVADECK_PUBLIC_URL=https://vps.example\n")
      expect(stdout).toContain("PORT=9100\n")
    })

    it("reads the file NOVADECK_SERVER_ENV names instead", () => {
      const { home, run } = installed()
      writeFileSync(join(home, "other.env"), "NOVADECK_RUNNER_NAME=elsewhere\n")

      const { stdout } = run([], { NOVADECK_SERVER_ENV: join(home, "other.env") })

      expect(stdout).toContain("NOVADECK_RUNNER_NAME=elsewhere\n")
    })

    it("runs no line of the settings file as a command", () => {
      const { home, settings, run } = installed()
      writeFileSync(settings, `NOVADECK_RUNNER_NAME=$(touch ${home}/ran)\n`)

      const { stdout } = run([])

      expect(stdout).toContain(`NOVADECK_RUNNER_NAME=$(touch ${home}/ran)\n`)
      expect(() => readFileSync(join(home, "ran"))).toThrow()
    })
  })

  context("its other commands", () => {
    it("asks the runner for a sign-in link", () => {
      const { server, run } = installed()

      expect(run(["sign-in"]).stdout).toContain(
        `args=${join(server, "current")}/lib/cli.js sign-in\n`,
      )
    })

    it("hands the sign-ins to the runner", () => {
      const { server, run } = installed()

      expect(run(["sign-ins"]).stdout).toContain(
        `args=${join(server, "current")}/lib/cli.js sign-ins\n`,
      )
    })

    it("hands a sign-out to the runner, with the device's name", () => {
      const { server, run } = installed()

      expect(run(["sign-out", "Firefox on Android"]).stdout).toContain(
        `args=${join(server, "current")}/lib/cli.js sign-out Firefox on Android\n`,
      )
    })

    it("hands the tunnel's commands to the runner", () => {
      const { server, run } = installed()

      expect(run(["tunnel", "invite"]).stdout).toContain(
        `args=${join(server, "current")}/lib/cli.js tunnel invite\n`,
      )
    })

    it("updates and uninstalls through the release's own installer", () => {
      const { run } = installed()

      expect(run(["update"]).stdout).toBe("installer --update\n")
      expect(run(["uninstall"]).stdout).toBe("installer --uninstall\n")
    })

    it("prints its version", () => {
      expect(installed().run(["version"]).stdout).toBe("1.2.3\n")
    })

    it("refuses a command it doesn't have", () => {
      const { status, stderr } = installed().run(["restart"])

      expect(status).toBe(2)
      expect(stderr).toContain("no command restart")
    })
  })
})

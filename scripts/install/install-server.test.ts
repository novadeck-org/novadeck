import { spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { afterEach } from "vitest"

import { renderInstaller } from "../package/server/server"
import { context, describe, expect, it } from "../test"

const script = readFileSync(fileURLToPath(new URL("./install-server.sh", import.meta.url)), "utf8")

// The installer is for Linux; the tests stand in for the machine with shims ahead of the
// system's own tools on the PATH: systemd, logind, the architecture and the C library.
const linux = process.platform === "linux"

const shim = (folder: string, name: string, body: string) => {
  const path = join(folder, name)
  writeFileSync(path, `#!/bin/sh\n${body}\n`)
  chmodSync(path, 0o755)
}

const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex")

const rigs: string[] = []
afterEach(() => {
  for (const rig of rigs.splice(0)) rmSync(rig, { recursive: true, force: true })
})

type Rig = ReturnType<typeof makeRig>

const makeRig = () => {
  const root = mkdtempSync(join(tmpdir(), "novadeck-install-server-"))
  rigs.push(root)
  const home = join(root, "home")
  const shims = join(root, "shims")
  const releases = join(root, "releases")
  const api = join(root, "api")
  const log = join(root, "systemctl.log")
  const polled = join(root, "polled.log")
  for (const folder of [home, shims, releases, api]) mkdirSync(folder, { recursive: true })

  // systemd's user manager, which records what it's asked; FAKE_SYSTEMD=none has none, and
  // the service runs when FAKE_ACTIVE=yes.
  shim(
    shims,
    "systemctl",
    `[ "\${FAKE_SYSTEMD:-}" = none ] && exit 1
printf '%s\\n' "$*" >> "${log}"
case "$*" in *is-active*) [ "\${FAKE_ACTIVE:-no}" = yes ]; exit ;; esac
exit 0`,
  )
  shim(shims, "loginctl", `printf '%s\\n' "\${FAKE_LINGER:-yes}"`)
  shim(
    shims,
    "uname",
    `case "$1" in -s) echo "\${FAKE_KERNEL:-Linux}" ;; -m) echo "\${FAKE_MACHINE:-x86_64}" ;; *) echo Linux ;; esac`,
  )
  shim(
    shims,
    "getconf",
    `[ "\${FAKE_GLIBC:-2.39}" = none ] && exit 1
echo "glibc \${FAKE_GLIBC:-2.39}"`,
  )
  // The server answers at once wherever it's asked, which is recorded; everything else goes to
  // the real curl.
  shim(
    shims,
    "curl",
    `for arg; do case "$arg" in http://*/api/status) printf '%s\\n' "$arg" >> "${polled}"; exit 0 ;; esac; done
exec /usr/bin/curl "$@"`,
  )
  shim(shims, "sleep", "exit 0")

  const environment = (extra: Record<string, string> = {}) => ({
    HOME: home,
    PATH: `${shims}:/usr/bin:/bin`,
    NOVADECK_INSTALL_RELEASES_URL: `file://${releases}`,
    NOVADECK_INSTALL_API_URL: `file://${api}`,
    ...extra,
  })

  return {
    root,
    home,
    releases,
    api,
    log,
    polled,
    data: join(home, ".local/share/novadeck-server"),
    settings: join(home, ".config/novadeck-server/env"),
    unit: join(home, ".config/systemd/user/novadeck-server.service"),
    command: join(home, ".local/bin/novadeck-server"),
    environment,
  }
}

// A server tarball as the release builds it, of the parts the installer reads: its version,
// a command that answers sign-in with a link, and a Node that runs.
const tarball = (rig: Rig, version: string, arch = "x64", folder = rig.root) => {
  const name = `novadeck-server-${version}-linux-${arch}`
  const stage = join(rig.root, "stage", name)
  mkdirSync(join(stage, "bin"), { recursive: true })
  mkdirSync(join(stage, "node/bin"), { recursive: true })
  writeFileSync(join(stage, "VERSION"), `${version}\n`)
  shim(
    join(stage, "bin"),
    "novadeck-server",
    `case "$1" in sign-in) echo "A sign-in link for ${version}."; echo "https://vps.example/#sign-in=AAAA-BBBB" ;; esac`,
  )
  shim(join(stage, "node/bin"), "node", "echo v26.13.1")
  writeFileSync(join(stage, "install-server.sh"), renderInstaller(script, "owner/repo", version))
  mkdirSync(folder, { recursive: true })
  const path = join(folder, `${name}.tar.gz`)
  const packed = spawnSync("tar", ["-czf", path, "-C", join(rig.root, "stage"), name])
  expect(packed.status).toBe(0)
  rmSync(join(rig.root, "stage"), { recursive: true })
  return path
}

// A release as GitHub serves it: its tarballs and checksums, its rendered installer, and, when
// it is the newest stable one, the same installer under latest/.
const release = (rig: Rig, version: string, { latest = true, arches = ["x64"] } = {}) => {
  const folder = join(rig.releases, "download", `v${version}`)
  const paths = arches.map((arch) => tarball(rig, version, arch, folder))
  writeFileSync(
    join(folder, "SHA256SUMS"),
    paths.map((path) => `${sha256(path)}  ${path.split("/").pop()}\n`).join(""),
  )
  const installer = renderInstaller(script, "owner/repo", version)
  writeFileSync(join(folder, "install-server.sh"), installer)
  if (latest) {
    mkdirSync(join(rig.releases, "latest/download"), { recursive: true })
    writeFileSync(join(rig.releases, "latest/download/install-server.sh"), installer)
  }
  return { folder, installer }
}

const run = (
  rig: Rig,
  args: readonly string[],
  { extra = {}, source = script }: { extra?: Record<string, string>; source?: string } = {},
) => {
  // In a session of its own, with no terminal to ask on, as in CI.
  const result = spawnSync("setsid", ["-w", "sh", "-s", "--", ...args], {
    input: source,
    env: rig.environment(extra),
    cwd: rig.root,
    encoding: "utf8",
  })
  return { status: result.status, out: result.stdout, err: result.stderr }
}

// As `run`, but leaving the event loop free, for a server in this process to answer it.
const runAsync = (rig: Rig, args: readonly string[], extra: Record<string, string> = {}) =>
  new Promise<{ status: number | null; out: string; err: string }>((resolve) => {
    const child = spawn("setsid", ["-w", "sh", "-s", "--", ...args], {
      env: rig.environment(extra),
      cwd: rig.root,
    })
    let out = ""
    let err = ""
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")))
    child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString("utf8")))
    child.on("close", (status) => resolve({ status, out, err }))
    child.stdin.end(script)
  })

// GitHub answering every request with `status`, as under a rate limit or an outage.
const answering = async (status: number) => {
  const server = createServer((_request, response) => response.writeHead(status).end())
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  if (address === null || typeof address === "string") throw new Error("no port")
  return { url: `http://127.0.0.1:${address.port}`, close: () => server.close() }
}

const releasesIn = (rig: Rig) =>
  readdirSync(rig.data)
    .filter((name) => /^\d/.test(name))
    .toSorted()

describe.runIf(linux)("install-server.sh", () => {
  context("installing a tarball for the first time", () => {
    it("unpacks it as its version, behind a current link and a command", () => {
      const rig = makeRig()
      const from = tarball(rig, "1.2.3")

      const { status, out } = run(rig, ["--from", from, "--public-url", "https://vps.example/"])

      expect(status).toBe(0)
      expect(readlinkSync(join(rig.data, "current"))).toBe("1.2.3")
      expect(readFileSync(join(rig.data, "1.2.3/VERSION"), "utf8")).toBe("1.2.3\n")
      expect(readlinkSync(rig.command)).toBe(join(rig.data, "current/bin/novadeck-server"))
      expect(existsSync(join(rig.data, "data"))).toBe(true)
      expect(out).toContain("checksum not checked")
    })

    it("writes the settings once, readable by this account alone, with a new token", () => {
      const rig = makeRig()
      run(rig, ["--from", tarball(rig, "1.2.3"), "--public-url", "https://vps.example/"])

      const settings = readFileSync(rig.settings, "utf8")
      expect(statSync(rig.settings).mode & 0o777).toBe(0o600)
      expect(settings).toMatch(/^NOVADECK_TOKEN=[0-9a-f]{64}$/m)
      expect(settings).toMatch(/^NOVADECK_PUBLIC_URL=https:\/\/vps\.example$/m)
      expect(settings).toMatch(/^PORT=8787$/m)
    })

    it("takes the port it is given", () => {
      const rig = makeRig()
      run(rig, [
        "--from",
        tarball(rig, "1.2.3"),
        "--public-url",
        "https://a.example",
        "--port",
        "9000",
      ])

      expect(readFileSync(rig.settings, "utf8")).toMatch(/^PORT=9000$/m)
    })

    it("defaults the public URL to this computer when nothing can be asked", () => {
      const rig = makeRig()
      run(rig, ["--from", tarball(rig, "1.2.3")])

      expect(readFileSync(rig.settings, "utf8")).toMatch(
        /^NOVADECK_PUBLIC_URL=http:\/\/127\.0\.0\.1:8787$/m,
      )
    })

    it("installs and restarts a user service that runs the current release", () => {
      const rig = makeRig()
      run(rig, ["--from", tarball(rig, "1.2.3"), "--public-url", "https://vps.example"])

      expect(readFileSync(rig.unit, "utf8")).toContain(
        `ExecStart="${join(rig.data, "current/bin/novadeck-server")}" start`,
      )
      // The settings and data it was installed with, whatever the user manager's XDG folders.
      expect(readFileSync(rig.unit, "utf8")).toContain(
        `Environment="NOVADECK_SERVER_ENV=${rig.settings}"`,
      )
      expect(readFileSync(rig.settings, "utf8")).toContain(
        `NOVADECK_DATABASE=${join(rig.data, "data/workspace.sqlite")}\n`,
      )
      expect(readFileSync(rig.log, "utf8").split("\n")).toEqual(
        expect.arrayContaining([
          "--user daemon-reload",
          "--user enable novadeck-server.service",
          "--user restart novadeck-server.service",
        ]),
      )
    })

    it("ends with the server's sign-in link", () => {
      const rig = makeRig()
      const { out } = run(rig, [
        "--from",
        tarball(rig, "1.2.3"),
        "--public-url",
        "https://vps.example",
      ])

      expect(out).toContain("https://vps.example/#sign-in=AAAA-BBBB")
    })

    it("says how to keep it running after logout while linger is off", () => {
      const rig = makeRig()
      const { out } = run(
        rig,
        ["--from", tarball(rig, "1.2.3"), "--public-url", "https://a.example"],
        {
          extra: { FAKE_LINGER: "no" },
        },
      )

      expect(out).toContain("loginctl enable-linger")
    })

    it("says https is off for an http address", () => {
      const rig = makeRig()
      const { out } = run(rig, [
        "--from",
        tarball(rig, "1.2.3"),
        "--public-url",
        "http://10.0.0.2:8787",
      ])

      expect(out).toContain("https is off")
    })

    it("installs without a service where there is no systemd user manager, and says how to start", () => {
      const rig = makeRig()
      const { status, out } = run(
        rig,
        ["--from", tarball(rig, "1.2.3"), "--public-url", "https://a.example"],
        { extra: { FAKE_SYSTEMD: "none" } },
      )

      expect(status).toBe(0)
      expect(existsSync(rig.unit)).toBe(false)
      expect(out).toContain("novadeck-server start")
      expect(out).not.toContain("#sign-in=")
    })

    it("says a server started by hand runs the release before until it is restarted", () => {
      const rig = makeRig()
      const extra = { FAKE_SYSTEMD: "none" }
      run(rig, ["--from", tarball(rig, "1.2.3"), "--public-url", "https://a.example"], { extra })

      const { out } = run(rig, ["--from", tarball(rig, "1.2.4")], { extra })

      expect(out).toContain("runs 1.2.3 until then")
    })

    it("installs only, with --no-start", () => {
      const rig = makeRig()
      const { status } = run(rig, [
        "--from",
        tarball(rig, "1.2.3"),
        "--no-start",
        "--public-url",
        "https://a.example",
      ])

      expect(status).toBe(0)
      expect(existsSync(rig.unit)).toBe(false)
      expect(existsSync(rig.log)).toBe(false)
    })

    it("checks a tarball against a SHA256SUMS beside it", () => {
      const rig = makeRig()
      const from = tarball(rig, "1.2.3")
      writeFileSync(join(rig.root, "SHA256SUMS"), `${"0".repeat(64)}  ${from.split("/").pop()}\n`)

      const { status, err } = run(rig, ["--from", from, "--public-url", "https://a.example"])

      expect(status).toBe(1)
      expect(err).toContain("does not match its checksum")
      expect(existsSync(rig.data)).toBe(false)
    })
  })

  context("the channel", () => {
    it("is stable when the release can't be looked up", () => {
      const rig = makeRig()
      run(rig, ["--from", tarball(rig, "1.2.3"), "--public-url", "https://a.example"])

      expect(readFileSync(join(rig.data, "channel"), "utf8")).toBe("stable\n")
    })

    it("is prerelease when the installed release is one", () => {
      const rig = makeRig()
      mkdirSync(join(rig.api, "releases/tags"), { recursive: true })
      writeFileSync(
        join(rig.api, "releases/tags/v1.2.3"),
        '{"tag_name": "v1.2.3", "prerelease": true}',
      )

      run(rig, ["--from", tarball(rig, "1.2.3"), "--public-url", "https://a.example"])

      expect(readFileSync(join(rig.data, "channel"), "utf8")).toBe("prerelease\n")
    })

    it("is as given, and kept by later runs", () => {
      const rig = makeRig()
      run(rig, [
        "--from",
        tarball(rig, "1.2.3"),
        "--channel",
        "prerelease",
        "--public-url",
        "https://a.example",
      ])
      run(rig, ["--from", tarball(rig, "1.2.4")])

      expect(readFileSync(join(rig.data, "channel"), "utf8")).toBe("prerelease\n")
    })

    it("refuses a name that isn't one", () => {
      const rig = makeRig()
      const { status, err } = run(rig, ["--channel", "nightly"])

      expect(status).toBe(1)
      expect(err).toContain("stable or prerelease")
    })
  })

  context("running again", () => {
    it("moves to the new release, keeping the settings, the data and the release before", () => {
      const rig = makeRig()
      run(rig, ["--from", tarball(rig, "1.2.3"), "--public-url", "https://vps.example"])
      const settings = readFileSync(rig.settings, "utf8")
      writeFileSync(join(rig.data, "data/workspace.sqlite"), "the person's data")

      const { status, out } = run(rig, ["--from", tarball(rig, "1.2.4")])

      expect(status).toBe(0)
      expect(readlinkSync(join(rig.data, "current"))).toBe("1.2.4")
      expect(readFileSync(rig.settings, "utf8")).toBe(settings)
      expect(readFileSync(join(rig.data, "data/workspace.sqlite"), "utf8")).toBe(
        "the person's data",
      )
      expect(releasesIn(rig)).toEqual(["1.2.3", "1.2.4"])
      expect(out).toContain("stay signed in")
      expect(out).not.toContain("#sign-in=")
    })

    it("removes releases older than the one before", () => {
      const rig = makeRig()
      for (const version of ["1.2.3", "1.2.4", "1.2.5"])
        run(rig, ["--from", tarball(rig, version), "--public-url", "https://a.example"])

      expect(releasesIn(rig)).toEqual(["1.2.4", "1.2.5"])
    })

    it("reinstalls the release it runs", () => {
      const rig = makeRig()
      const from = tarball(rig, "1.2.3")
      run(rig, ["--from", from, "--public-url", "https://a.example"])
      rmSync(join(rig.data, "1.2.3/bin/novadeck-server"))

      const { status } = run(rig, ["--from", from])

      expect(status).toBe(0)
      expect(existsSync(join(rig.data, "1.2.3/bin/novadeck-server"))).toBe(true)
      expect(releasesIn(rig)).toEqual(["1.2.3"])
    })

    it("keeps the release before when the one it runs is reinstalled", () => {
      const rig = makeRig()
      run(rig, ["--from", tarball(rig, "1.2.3"), "--public-url", "https://a.example"])
      const from = tarball(rig, "1.2.4")
      run(rig, ["--from", from])

      run(rig, ["--from", from])

      expect(releasesIn(rig)).toEqual(["1.2.3", "1.2.4"])
    })

    it("takes a new port when one is given", () => {
      const rig = makeRig()
      run(rig, ["--from", tarball(rig, "1.2.3"), "--public-url", "https://a.example"])

      run(rig, ["--from", tarball(rig, "1.2.3"), "--port", "9100"])

      expect(readFileSync(rig.settings, "utf8")).toMatch(/^PORT=9100$/m)
      expect(readFileSync(rig.polled, "utf8")).toContain("http://127.0.0.1:9100/api/status")
    })

    it("waits for the server where its settings say it listens, read as the server reads them", () => {
      const rig = makeRig()
      run(rig, ["--from", tarball(rig, "1.2.3"), "--public-url", "https://a.example"])
      writeFileSync(rig.settings, 'HOST=100.64.0.1\nPORT="9200"\n')

      const { status } = run(rig, ["--from", tarball(rig, "1.2.4")])

      expect(status).toBe(0)
      expect(readFileSync(rig.polled, "utf8")).toContain("http://100.64.0.1:9200/api/status")
    })

    it("restarts a running server last when run in a Novadeck terminal, which may be one of its own", () => {
      const rig = makeRig()
      run(rig, ["--from", tarball(rig, "1.2.3"), "--public-url", "https://a.example"])
      rmSync(rig.log)

      const { status, out } = run(rig, ["--from", tarball(rig, "1.2.4")], {
        extra: { NOVADECK_TERMINAL_ID: "t-1", FAKE_ACTIVE: "yes" },
      })

      expect(status).toBe(0)
      expect(readlinkSync(join(rig.data, "current"))).toBe("1.2.4")
      const calls = readFileSync(rig.log, "utf8").trim().split("\n")
      expect(calls.at(-1)).toBe("--user restart --no-block novadeck-server.service")
      expect(calls).not.toContain("--user restart novadeck-server.service")
      expect(out).toContain("server's on 1.2.4")
    })

    it("changes only the public URL when one is given", () => {
      const rig = makeRig()
      run(rig, ["--from", tarball(rig, "1.2.3"), "--public-url", "https://old.example"])
      const token = /^NOVADECK_TOKEN=.*$/m.exec(readFileSync(rig.settings, "utf8"))![0]

      run(rig, ["--from", tarball(rig, "1.2.3"), "--public-url", "https://new.example"])

      const settings = readFileSync(rig.settings, "utf8")
      expect(settings).toContain(token)
      expect(settings).toMatch(/^NOVADECK_PUBLIC_URL=https:\/\/new\.example$/m)
      expect(settings).not.toContain("old.example")
      expect(statSync(rig.settings).mode & 0o777).toBe(0o600)
    })
  })

  context("downloading a release", () => {
    it("downloads this release's tarball for the architecture and checks it", () => {
      const rig = makeRig()
      const { installer } = release(rig, "2.0.0", { arches: ["x64", "arm64"] })

      const { status, out } = run(rig, ["--public-url", "https://a.example"], {
        source: installer,
        extra: { FAKE_MACHINE: "aarch64" },
      })

      expect(status).toBe(0)
      expect(out).toContain("novadeck-server-2.0.0-linux-arm64.tar.gz")
      expect(out).toContain("checksum matches SHA256SUMS")
      expect(readlinkSync(join(rig.data, "current"))).toBe("2.0.0")
    })

    it("refuses a download that doesn't match its checksum", () => {
      const rig = makeRig()
      const { folder, installer } = release(rig, "2.0.0")
      writeFileSync(join(folder, "novadeck-server-2.0.0-linux-x64.tar.gz"), "tampered")

      const { status, err } = run(rig, ["--public-url", "https://a.example"], { source: installer })

      expect(status).toBe(1)
      expect(err).toContain("does not match its checksum")
      expect(existsSync(rig.data)).toBe(false)
    })

    it("refuses a tarball whose version isn't one", () => {
      const rig = makeRig()
      const { status, err } = run(rig, [
        "--from",
        tarball(rig, ".."),
        "--public-url",
        "https://a.example",
      ])

      expect(status).toBe(1)
      expect(err).toContain("names no version")
    })

    it("needs --from when the copy names no release", () => {
      const rig = makeRig()
      const { status, err } = run(rig, ["--public-url", "https://a.example"])

      expect(status).toBe(1)
      expect(err).toContain("give --from")
    })
  })

  context("this computer", () => {
    it("refuses an architecture the server isn't built for", () => {
      const rig = makeRig()
      const { status, err } = run(rig, ["--from", tarball(rig, "1.2.3")], {
        extra: { FAKE_MACHINE: "riscv64" },
      })

      expect(status).toBe(1)
      expect(err).toContain("x86_64 and arm64")
    })

    it("refuses a system without glibc, as Alpine", () => {
      const rig = makeRig()
      const { status, err } = run(rig, ["--from", tarball(rig, "1.2.3")], {
        extra: { FAKE_GLIBC: "none" },
      })

      expect(status).toBe(1)
      expect(err).toContain("no glibc")
    })

    it("refuses a glibc older than 2.28", () => {
      const rig = makeRig()
      const { status, err } = run(rig, ["--from", tarball(rig, "1.2.3")], {
        extra: { FAKE_GLIBC: "2.27" },
      })

      expect(status).toBe(1)
      expect(err).toContain("has 2.27")
    })

    it("refuses a public URL that isn't http or https", () => {
      const rig = makeRig()
      const { status, err } = run(rig, [
        "--from",
        tarball(rig, "1.2.3"),
        "--public-url",
        "vps.example",
      ])

      expect(status).toBe(1)
      expect(err).toContain("must start with https://")
    })
  })

  context("--check", () => {
    const installed = (rig: Rig, version: string, channel = "stable") => {
      run(rig, [
        "--from",
        tarball(rig, version),
        "--channel",
        channel,
        "--public-url",
        "https://a.example",
      ])
    }

    it("says the newest stable release, and changes nothing", () => {
      const rig = makeRig()
      installed(rig, "1.2.3")
      release(rig, "1.10.0")

      const { status, out } = run(rig, ["--check"])

      expect(status).toBe(0)
      expect(out).toBe("installed=1.2.3\nchannel=stable\nnewest=1.10.0\n")
      expect(readlinkSync(join(rig.data, "current"))).toBe("1.2.3")
    })

    it("says the newest release with the server on the prerelease channel", () => {
      const rig = makeRig()
      installed(rig, "1.2.3", "prerelease")
      release(rig, "1.2.4", { latest: false })
      writeFileSync(
        join(rig.api, "releases"),
        '[{"tag_name": "v1.2.5", "prerelease": true}, {"tag_name": "v1.2.4", "prerelease": true}]',
      )

      expect(run(rig, ["--check"]).out).toBe("installed=1.2.3\nchannel=prerelease\nnewest=1.2.4\n")
    })

    it("says no-server when the newest stable release shipped without the server", () => {
      const rig = makeRig()
      installed(rig, "1.2.3")

      const { status, out, err } = run(rig, ["--check"])

      expect(status).toBe(1)
      expect(out).toBe("installed=1.2.3\nchannel=stable\nfailed=no-server\n")
      expect(err).toContain("shipped without the server")
    })

    it("says unreachable when GitHub can't be reached, apart from a release without the server", () => {
      const rig = makeRig()
      installed(rig, "1.2.3")

      // Nothing listens on port 9 here, so the connection is refused.
      const { status, out, err } = run(rig, ["--check"], {
        extra: { NOVADECK_INSTALL_RELEASES_URL: "http://127.0.0.1:9/releases" },
      })

      expect(status).toBe(1)
      expect(out).toContain("failed=unreachable\n")
      expect(err).toContain("GitHub can't be reached")
    })
  })

  context("--check, with GitHub refusing", () => {
    it("says unreachable, not a release without the server, when GitHub refuses for now", async () => {
      const rig = makeRig()
      run(rig, ["--from", tarball(rig, "1.2.3"), "--public-url", "https://a.example"])
      const github = await answering(403)

      try {
        const { status, out, err } = await runAsync(rig, ["--check"], {
          NOVADECK_INSTALL_RELEASES_URL: `${github.url}/releases`,
        })

        expect(status).toBe(1)
        expect(out).toContain("failed=unreachable\n")
        expect(err).toContain("GitHub answered 403")
        expect(err).not.toContain("shipped without the server")
      } finally {
        github.close()
      }
    })

    it("says no-server for GitHub's 404, a release without the installer", async () => {
      const rig = makeRig()
      run(rig, ["--from", tarball(rig, "1.2.3"), "--public-url", "https://a.example"])
      const github = await answering(404)

      try {
        const { out } = await runAsync(rig, ["--check"], {
          NOVADECK_INSTALL_RELEASES_URL: `${github.url}/releases`,
        })

        expect(out).toContain("failed=no-server\n")
      } finally {
        github.close()
      }
    })
  })

  context("--update", () => {
    const installed = (rig: Rig, version: string, channel = "stable") => {
      run(rig, [
        "--from",
        tarball(rig, version),
        "--channel",
        channel,
        "--public-url",
        "https://a.example",
      ])
    }

    it("installs the newest stable release when it is newer", () => {
      const rig = makeRig()
      installed(rig, "1.2.3")
      release(rig, "1.10.0")

      const { status, out } = run(rig, ["--update"])

      expect(status).toBe(0)
      expect(out).toContain("newest 1.10.0")
      expect(readlinkSync(join(rig.data, "current"))).toBe("1.10.0")
      expect(readFileSync(join(rig.data, "channel"), "utf8")).toBe("stable\n")
    })

    it("stays when the newest release is this one or older", () => {
      const rig = makeRig()
      installed(rig, "1.2.3")
      release(rig, "1.2.3")

      const { status, out } = run(rig, ["--update"])

      expect(status).toBe(0)
      expect(out).toContain("up to date")
      expect(readlinkSync(join(rig.data, "current"))).toBe("1.2.3")
    })

    it("follows the newest release of all on the prerelease channel", () => {
      const rig = makeRig()
      installed(rig, "1.2.3", "prerelease")
      release(rig, "1.2.4", { latest: false })
      writeFileSync(
        join(rig.api, "releases"),
        '[{"tag_name": "v1.2.4", "prerelease": true}, {"tag_name": "v1.2.3", "prerelease": false}]',
      )

      const { status } = run(rig, ["--update"])

      expect(status).toBe(0)
      expect(readlinkSync(join(rig.data, "current"))).toBe("1.2.4")
      expect(readFileSync(join(rig.data, "channel"), "utf8")).toBe("prerelease\n")
    })

    it("skips prereleases that shipped without the server", () => {
      const rig = makeRig()
      installed(rig, "1.2.3", "prerelease")
      release(rig, "1.2.4", { latest: false })
      writeFileSync(
        join(rig.api, "releases"),
        '[{"tag_name": "v1.2.5", "prerelease": true}, {"tag_name": "v1.2.4", "prerelease": true}]',
      )

      const { status } = run(rig, ["--update"])

      expect(status).toBe(0)
      expect(readlinkSync(join(rig.data, "current"))).toBe("1.2.4")
    })

    it("stays, and says why, when the newest stable release shipped without the server", () => {
      const rig = makeRig()
      installed(rig, "1.2.3")

      const { status, err } = run(rig, ["--update"])

      expect(status).toBe(1)
      expect(err).toContain("shipped without the server")
      expect(readlinkSync(join(rig.data, "current"))).toBe("1.2.3")
    })

    it("tells the runner each step and how it ended, in the file NOVADECK_UPDATE_STATUS names", () => {
      const rig = makeRig()
      installed(rig, "1.2.3")
      release(rig, "1.10.0")
      const status = join(rig.root, "update")

      const { status: code } = run(rig, ["--update"], { extra: { NOVADECK_UPDATE_STATUS: status } })

      expect(code).toBe(0)
      const lines = readFileSync(status, "utf8").split("\n")
      expect(lines).toContain("phase=done")
      expect(lines).toContain("from=1.2.3")
      expect(lines).toContain("to=1.10.0")
      expect(lines).toContain("words=The server runs 1.10.0.")
      expect(lines.find((line) => line.startsWith("at="))).toMatch(/^at=\d{10}$/)
    })

    it("tells the runner a failure in words, with where it was going", () => {
      const rig = makeRig()
      installed(rig, "1.2.3")
      const { folder } = release(rig, "1.10.0")
      writeFileSync(
        join(folder, "SHA256SUMS"),
        `${"0".repeat(64)}  novadeck-server-1.10.0-linux-x64.tar.gz\n`,
      )
      const status = join(rig.root, "update")

      const { status: code } = run(rig, ["--update"], { extra: { NOVADECK_UPDATE_STATUS: status } })

      expect(code).toBe(1)
      const lines = readFileSync(status, "utf8").split("\n")
      expect(lines).toContain("phase=failed")
      expect(lines).toContain("to=1.10.0")
      expect(lines.find((line) => line.startsWith("words="))).toContain(
        "does not match its checksum",
      )
      expect(readlinkSync(join(rig.data, "current"))).toBe("1.2.3")
    })

    it("names the version the runner that started it runs as where it came from", () => {
      const rig = makeRig()
      installed(rig, "1.2.3")
      release(rig, "1.10.0")
      const status = join(rig.root, "update")

      run(rig, ["--update"], {
        extra: { NOVADECK_UPDATE_STATUS: status, NOVADECK_UPDATE_FROM: "1.2.0" },
      })

      expect(readFileSync(status, "utf8")).toContain("from=1.2.0\n")
    })

    it("names no release it went to when it never found one", () => {
      const rig = makeRig()
      installed(rig, "1.2.3")
      const status = join(rig.root, "update")

      run(rig, ["--update"], { extra: { NOVADECK_UPDATE_STATUS: status } })

      const text = readFileSync(status, "utf8")
      expect(text).toContain("phase=failed\n")
      expect(text).not.toContain("to=")
    })

    it("tells the runner when it found nothing newer", () => {
      const rig = makeRig()
      installed(rig, "1.2.3")
      release(rig, "1.2.3")
      const status = join(rig.root, "update")

      run(rig, ["--update"], { extra: { NOVADECK_UPDATE_STATUS: status } })

      expect(readFileSync(status, "utf8")).toContain("phase=current\n")
    })

    it("says to install first when nothing is installed", () => {
      const rig = makeRig()
      const { status, err } = run(rig, ["--update"])

      expect(status).toBe(1)
      expect(err).toContain("install it first")
    })
  })

  context("--uninstall", () => {
    it("removes the releases, the service and the command, and keeps the data and settings", () => {
      const rig = makeRig()
      run(rig, ["--from", tarball(rig, "1.2.3"), "--public-url", "https://a.example"])
      run(rig, ["--from", tarball(rig, "1.2.4")])
      writeFileSync(join(rig.data, "data/workspace.sqlite"), "the person's data")

      const { status, out } = run(rig, ["--uninstall"])

      expect(status).toBe(0)
      expect(readdirSync(rig.data)).toEqual(["data"])
      expect(existsSync(rig.unit)).toBe(false)
      expect(existsSync(rig.command)).toBe(false)
      expect(existsSync(rig.settings)).toBe(true)
      // Stopped last, as the stop ends this run when it runs in one of the server's terminals.
      const calls = readFileSync(rig.log, "utf8").trim().split("\n")
      expect(calls).toContain("--user disable novadeck-server.service")
      expect(calls.at(-1)).toBe("--user stop --no-block novadeck-server.service")
      expect(out).toContain("kept your data")
    })

    it("leaves a novadeck-server command that isn't this install's", () => {
      const rig = makeRig()
      mkdirSync(join(rig.home, ".local/bin"), { recursive: true })
      symlinkSync("/opt/elsewhere/novadeck-server", rig.command)

      run(rig, ["--uninstall"])

      expect(lstatSync(rig.command).isSymbolicLink()).toBe(true)
    })
  })
})

import { spawnSync } from "node:child_process"
import { createHash, generateKeyPairSync, type KeyObject } from "node:crypto"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { afterEach } from "vitest"

import { describe, expect, it } from "../test"
import { refusal } from "./publish.ts"
import { jobsOf, scriptsOf, type Job } from "./workflow.ts"

const root = resolve(import.meta.dirname, "../..")
const workflows = join(root, ".github/workflows")
// Every workflow, and every action of this repository's own.
const files = [workflows, join(root, ".github/actions")].flatMap((folder) =>
  readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => join(folder, name)),
)
const release = readFileSync(join(workflows, "release.yml"), "utf8")
const job = (id: string): Job => jobsOf(release).find((found) => found.id === id)!

describe("a workflow's text, as read here", () => {
  it("gives each job its steps, and each step its script as it would run", () => {
    const jobs = jobsOf(
      [
        "name: Example",
        "jobs:",
        "  # A comment between jobs.",
        "  first:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - name: Check Out",
        "        uses: actions/checkout@v7",
        "      # A comment between steps.",
        "      - name: Build",
        "        env:",
        "          run: not-a-script",
        "        run: |",
        "          set -euo pipefail",
        "",
        "          if true; then",
        "            echo built",
        "          fi",
        "      - run: echo one line",
        "  second:",
        "    uses: ./.github/workflows/other.yml",
        "",
      ].join("\n"),
    )
    expect(jobs.map((found) => found.id)).toEqual(["first", "second"])
    expect(jobs[0]!.steps).toMatchObject([
      { name: "Check Out", uses: "actions/checkout@v7" },
      { name: "Build", run: "set -euo pipefail\n\nif true; then\n  echo built\nfi" },
      { run: "echo one line" },
    ])
    expect(jobs[0]!.steps[1]).not.toHaveProperty("uses")
    expect(jobs[1]!.steps).toEqual([])
  })

  it("finds every script, in a block or on a line", () => {
    expect(
      scriptsOf(
        [
          "steps:",
          "  - run: |",
          "      echo a",
          "      echo b",
          "  - name: Two",
          "    run: echo c",
        ].join("\n"),
      ),
    ).toEqual(["echo a\necho b", "echo c"])
    // Every workflow here is read: none of its scripts is lost to a shape this doesn't know.
    for (const file of files) {
      const text = readFileSync(file, "utf8")
      expect(scriptsOf(text).length, file).toBe(text.match(/^\s*(?:- )?run:/gm)?.length ?? 0)
    }
    expect(jobsOf(release).map((found) => found.id)).toEqual(
      expect.arrayContaining(["prepare", "web-build", "web-sign", "web-publish", "package"]),
    )
    expect(job("web-sign").steps.length).toBeGreaterThan(0)
  })
})

// Whether a text names a secret in an expression, up to the expression's own end.
const named = (text: string): boolean => /\$\{\{(?:(?!\}\}).)*\bsecrets\b/s.test(text)

describe("a secret in a workflow", () => {
  // GitHub writes a script to a file before it runs it, with every `${{ }}` already filled in: a
  // secret written into one is on the runner's disk, and in the script's own text. A step's
  // `env:` hands it to the script's process alone.
  it("reaches a script through its step's environment, never written into the script", () => {
    for (const file of files)
      for (const script of scriptsOf(readFileSync(file, "utf8")))
        expect(named(script), `${file}: ${script.slice(0, 80)}`).toBe(false)
  })

  it("is found in an expression however it is written there", () => {
    for (const script of [
      "echo ${{ secrets.KEY }}",
      "echo ${{secrets.KEY}}",
      "echo ${{ format('{0}', secrets.KEY) }}",
      "echo ${{ fromJSON('{}') || secrets.KEY }}",
      "echo ${{ secrets['KEY'] }}",
      "echo ${{ toJSON(secrets) }}",
      "echo ${{\n  secrets.KEY }}",
    ])
      expect(named(script), script).toBe(true)
    for (const script of [
      'echo "$KEY"',
      "echo secrets.KEY",
      "echo ${{ vars.secrets_off }} secrets",
    ])
      expect(named(script), script).toBe(false)
  })

  // Every script is one this reads: a step written on one line, in braces, would be missed.
  it("has no script in a form the check doesn't read", () => {
    for (const file of files)
      for (const line of readFileSync(file, "utf8").split("\n"))
        if (/^\s*(?:- )?[A-Za-z_-]+:/.test(line) || /^\s*- \{/.test(line))
          expect(/^\s*(?:- )?\{.*\brun\s*:/.test(line), `${file}: ${line}`).toBe(false)
  })

  // Only as a key's whole value (a step's `env:` or `with:`, a called workflow's `secrets:`).
  it("is named only as a value of its own, never inside a line of text", () => {
    for (const file of files)
      for (const line of readFileSync(file, "utf8").split("\n"))
        if (named(line))
          expect(line, file).toMatch(/^\s+[A-Za-z_][A-Za-z0-9_-]*: \$\{\{ [^{}]* \}\}$/)
  })
})

describe("the job that signs a release's page", () => {
  it("runs no action: only its own scripts, with the tools of the runner's image", () => {
    const sign = job("web-sign")
    expect(sign.text).not.toMatch(/^\s*(?:- )?uses:/m)
    expect(sign.steps.every((step) => step.run !== undefined && step.uses === undefined)).toBe(true)
    // No checkout or install by another name either.
    for (const step of sign.steps)
      expect(step.run, step.name).not.toMatch(/\b(?:git clone|git fetch|npm|pnpm|npx|curl|wget)\b/)
  })

  it("is the only place the signing key or its environment is named", () => {
    for (const file of files) {
      const text = readFileSync(file, "utf8")
      // Other jobs may have environments of their own (the phone app's, below), never this one.
      const elsewhere =
        file === join(workflows, "release.yml") ? text.replace(job("web-sign").text, "") : text
      expect(elsewhere, file).not.toContain("secrets.WEB_BUILD_SIGNING_KEY")
      expect(elsewhere, file).not.toMatch(/^\s*environment:\s*web-signing\s*$/m)
    }
    const sign = job("web-sign")
    expect(sign.text).toMatch(/^ {4}environment: web-signing$/m)
    // Not the job's own environment, which every step would have.
    const steps = sign.text.slice(sign.text.search(/^ {4}steps:$/m))
    expect(sign.text.replace(steps, "")).not.toContain("secrets")
    // In one step's environment, and so no other step's.
    const holding = sign.steps.filter((step) => step.text.includes("secrets."))
    expect(holding.map((step) => step.name)).toEqual(["Sign"])
    expect(holding[0]!.text).toContain(
      "          WEB_BUILD_SIGNING_KEY: ${{ secrets.WEB_BUILD_SIGNING_KEY }}",
    )
    // Off until the repository says so, so the environment is never made by a run.
    expect(sign.text).toContain("vars.WEB_BUILD_SIGNING == 'true'")
  })

  it("hands the key to openssl alone, on stdin, in an empty environment", () => {
    const script = job("web-sign").steps.find((step) => step.name === "Sign")!.run!
    const lines = script.split("\n").map((line) => line.trim())
    // Out of the step's environment before any command runs: held in the shell alone.
    expect(lines.slice(0, 3)).toEqual([
      "set -euo pipefail",
      'key="${WEB_BUILD_SIGNING_KEY:-}"',
      "unset WEB_BUILD_SIGNING_KEY",
    ])
    expect(lines.slice(3).some((line) => /\$\{?WEB_BUILD_SIGNING_KEY/.test(line))).toBe(false)
    // Then printed by the shell's own printf into openssl's stdin, and let go.
    expect(lines.filter((line) => /\$\{?key\b|unset key/.test(line))).toEqual([
      'if [[ -z "$key" ]]; then',
      `if ! printf '%s\\n' "$key" | env -i /usr/bin/openssl pkey -pubout -out "$work/public.pem" 2> /dev/null; then`,
      `printf '%s\\n' "$key" |`,
      "unset key",
    ])
    expect(script).not.toMatch(/set -[a-z]*x|\bexport\b|declare -x/)
    for (const line of lines.filter((found) => /\bopenssl\b/.test(found)))
      if (!line.startsWith("#") && !line.includes("::error::"))
        expect(line, line).toContain("env -i /usr/bin/openssl")
  })
})

describe("the job that signs the phone app", () => {
  const names = [
    "ANDROID_KEYSTORE",
    "ANDROID_KEYSTORE_PASSWORD",
    "ANDROID_KEY_ALIAS",
    "ANDROID_KEY_PASSWORD",
  ]

  it("is off until the repository says so, and the only place its key or environment is named", () => {
    const android = job("android")
    expect(android.text.match(/^\s*environment:.*$/gm)).toEqual([
      "    environment: android-signing",
    ])
    expect(android.text).toContain(
      "if: needs.prepare.outputs.package == 'true' && vars.ANDROID_RELEASE_SIGNING == 'true'",
    )
    for (const file of files) {
      const text = readFileSync(file, "utf8")
      const elsewhere =
        file === join(workflows, "release.yml") ? text.replace(android.text, "") : text
      expect(elsewhere, file).not.toMatch(/\bsecrets\.ANDROID_/)
      expect(elsewhere, file).not.toMatch(/environment: android-signing/)
    }
  })

  it("hands the keystore to one step and its passwords to the build alone", () => {
    const android = job("android")
    const steps = android.text.slice(android.text.search(/^ {4}steps:$/m))
    expect(android.text.replace(steps, "")).not.toContain("secrets")
    const holding = android.steps.filter((step) => step.text.includes("secrets."))
    expect(holding.map((step) => step.name)).toEqual(["Write Keystore", "Build App"])
    const [write, build] = holding.map((step) => step.text)
    expect(write).toContain("          ANDROID_KEYSTORE: ${{ secrets.ANDROID_KEYSTORE }}")
    expect(write).not.toMatch(/secrets\.ANDROID_KEY_|ANDROID_KEYSTORE_PASSWORD/)
    for (const name of names.slice(1))
      expect(build).toContain(`          NOVADECK_${name}: \${{ secrets.${name} }}`)
    expect(build).not.toContain("secrets.ANDROID_KEYSTORE }}")
  })

  it("removes the keystore whatever happened, right after the build", () => {
    const android = job("android")
    const at = android.steps.findIndex((step) => step.name === "Remove Keystore")
    expect(android.steps[at - 1]!.name).toBe("Build App")
    expect(android.steps[at]!.text).toContain("        if: always()")
    expect(android.steps[at]!.run).toBe('rm -rf "$RUNNER_TEMP/android-signing"')
  })

  // A cache could bring a poisoned build in, or carry the key out. So it holds only files Gradle
  // checks as it uses them, never what Gradle compiled, and it is saved before the key is written.
  it("downloads and caches only before the key is there, and signs offline", () => {
    const { steps } = job("android")
    const key = steps.findIndex((step) => step.name === "Write Keystore")
    const [restore, unsigned, save] = steps.slice(key - 3, key)
    expect([restore!.name, unsigned!.name, save!.name]).toEqual([
      "Restore Android Downloads",
      "Build Unsigned",
      "Save Android Downloads",
    ])
    expect(steps.filter((step) => step.text.includes("actions/cache"))).toEqual([restore, save])
    expect(restore!.text).toContain(
      [
        "          path: &android-downloads |",
        "            ~/.gradle/caches/modules-2/files-*",
        "            ~/.gradle/caches/modules-2/metadata-*",
        "          key: ",
      ].join("\n"),
    )
    expect(save!.text).toContain("          path: *android-downloads\n")
    const build = steps.find((step) => step.name === "Build App")!
    expect(build.run).toContain(" --offline ")
    for (const step of [unsigned!, build])
      expect(step.run, step.name).toContain("--dependency-verification=strict")
  })

  it("has Gradle check every dependency but the sources and docs an IDE reads", () => {
    const checks = readFileSync(
      join(root, "apps/mobile/android/gradle/verification-metadata.xml"),
      "utf8",
    )
    expect(checks).toContain("<verify-metadata>true</verify-metadata>")
    expect(checks.match(/<trust .*$/gm)).toEqual([
      '<trust file=".*-(javadoc|sources)[.]jar" regex="true" reason="Read by IDEs, never run"/>',
    ])
  })

  // A replaced key would sign an update no installed phone takes: the check holds the APK to
  // the certificate the repository pins, and fails with no pin rather than check less.
  it("holds the APK to the release's pinned certificate", () => {
    const check = job("android").steps.find((step) => step.name === "Check APK")!
    expect(check.text).toContain("          CERT_SHA256: ${{ vars.ANDROID_RELEASE_CERT_SHA256 }}")
    const lines = check.run!.split("\n")
    expect(lines.slice(0, 2)).toEqual(["set -euo pipefail", 'if [[ -z "${CERT_SHA256:-}" ]]; then'])
    expect(lines.at(-1)).toMatch(
      /^apps\/mobile\/scripts\/check-release-apk\.sh .* "\$CERT_SHA256"$/,
    )
  })

  it("holds Publish back when the APK fails, and only then", () => {
    const publish = job("release")
    expect(publish.text).toContain("needs: [prepare, package, server, android]")
    expect(publish.text).toContain(
      "(needs.android.result == 'skipped' || needs.android.result == 'success')",
    )
  })
})

describe("the jobs that upload the iPhone app", () => {
  const signing = [
    "IOS_DISTRIBUTION_CERTIFICATE",
    "IOS_DISTRIBUTION_CERTIFICATE_PASSWORD",
    "IOS_APP_STORE_PROFILE",
  ]
  const key = ["APP_STORE_CONNECT_KEY", "APP_STORE_CONNECT_KEY_ID", "APP_STORE_CONNECT_ISSUER_ID"]

  it("are off until the repository says so, and the only place their keys or environment are named", () => {
    for (const id of ["ios-plan", "ios"]) {
      const each = job(id)
      expect(each.text.match(/^\s*environment:.*$/gm), id).toEqual(["    environment: ios-signing"])
      expect(each.text, id).toContain("vars.IOS_RELEASE_TESTFLIGHT == 'true'")
    }
    for (const file of files) {
      const text = readFileSync(file, "utf8")
      const elsewhere =
        file === join(workflows, "release.yml")
          ? text.replace(job("ios-plan").text, "").replace(job("ios").text, "")
          : text
      expect(elsewhere, file).not.toMatch(/\bsecrets\.(?:IOS_|APP_STORE_CONNECT_)/)
      expect(elsewhere, file).not.toMatch(/environment: ios-signing/)
    }
  })

  it("hand the key alone to the plan's one step, and the certificate, profile and key to the build's one step", () => {
    for (const [id, step, names] of [
      ["ios-plan", "Plan Upload", key],
      ["ios", "Set Up Signing", [...signing, ...key]],
    ] as const) {
      const each = job(id)
      const steps = each.text.slice(each.text.search(/^ {4}steps:$/m))
      expect(each.text.replace(steps, ""), id).not.toContain("secrets")
      const holding = each.steps.filter((found) => found.text.includes("secrets."))
      expect(
        holding.map((found) => found.name),
        id,
      ).toEqual([step])
      for (const name of names) expect(holding[0]!.text).toContain(`\${{ secrets.${name} }}`)
      expect(holding[0]!.text.match(/secrets\./g), id).toHaveLength(names.length)
    }
  })

  it("remove the keychain, the profiles and the key whatever happened", () => {
    const ios = job("ios")
    const remove = ios.steps.find((step) => step.name === "Remove Signing Credentials")!
    expect(remove.text).toContain("        if: always()")
    expect(remove.run).toContain('security delete-keychain "$SIGNING/signing.keychain-db"')
    expect(remove.run).toContain('rm -rf "$SIGNING"')
    expect(ios.text).not.toMatch(/actions\/cache/)
  })

  it("upload once Publish has tagged the release, and never hold Publish back", () => {
    const plan = job("ios-plan")
    expect(plan.text).toContain("needs: [prepare, release]")
    expect(plan.text).toContain("needs.release.result == 'success'")
    const ios = job("ios")
    expect(ios.text).toContain("needs: [prepare, release, ios-plan]")
    expect(ios.text).toContain("needs.ios-plan.result == 'success'")
    expect(ios.text).toContain("needs.ios-plan.outputs.upload == 'true'")
    for (const each of [plan, ios])
      expect(each.text).toContain("ref: ${{ needs.prepare.outputs.source_sha }}")
    expect(job("release").text).not.toMatch(/needs\.ios\b|^ {4}needs:.*\bios/m)
  })
})

// The job's own scripts, as release.yml holds them, run here with a key made for the test: the
// path a release's signature takes, to the 64 bytes a browser verifies.
describe.runIf(process.platform === "linux")("the signing job's scripts, run", () => {
  const folders: string[] = []
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
  })

  const source = { version: "1.2.3", commit: "0123456789abcdef".repeat(2) + "01234567" }
  const built = (stated = source): string => {
    const temp = mkdtempSync(join(tmpdir(), "novadeck-web-sign-"))
    folders.push(temp)
    mkdirSync(join(temp, "web-build"))
    const manifest = '{"files":[]}\n'
    writeFileSync(join(temp, "web-build/build.manifest"), manifest)
    writeFileSync(
      join(temp, "web-build/build.statement"),
      `novadeck-web-build/1\n${JSON.stringify({
        ...stated,
        manifest: createHash("sha256").update(manifest).digest("hex"),
      })}\n`,
    )
    return temp
  }
  const run = (step: string, temp: string, env: Record<string, string>) => {
    const script = job("web-sign").steps.find((found) => found.name === step)!.run!
    const output = join(temp, `output-${step.replaceAll(" ", "-")}`)
    writeFileSync(output, "")
    const result = spawnSync("bash", ["-e", "-c", script], {
      encoding: "utf8",
      env: { PATH: process.env.PATH!, RUNNER_TEMP: temp, GITHUB_OUTPUT: output, ...env },
    })
    const outputs = Object.fromEntries(
      readFileSync(output, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
    )
    return { status: result.status, said: result.stdout + result.stderr, outputs }
  }
  const pem = (key: KeyObject, type: "sec1" | "pkcs8"): string =>
    key.export({ type, format: "pem" }) as string
  const stated = { VERSION: source.version, COMMIT: source.commit }

  it("signs only the statement of this run's version, commit and manifest", () => {
    const temp = built()
    expect(run("Check What Is Signed", temp, stated)).toMatchObject({ status: 0 })
    for (const other of [
      { ...stated, VERSION: "1.2.4" },
      { ...stated, COMMIT: "f".repeat(40) },
      { ...stated, COMMIT: "" },
      { ...stated, VERSION: '1.2.3","x":"' },
    ]) {
      const refused = run("Check What Is Signed", temp, other)
      expect(refused.status, JSON.stringify(other)).toBe(1)
      expect(refused.said).toContain("::error::")
    }
    // A statement that says the same in another form isn't the one this run would write.
    const text = readFileSync(join(temp, "web-build/build.statement"), "utf8")
    writeFileSync(
      join(temp, "web-build/build.statement"),
      text.replace('{"version":', '{ "version":'),
    )
    expect(run("Check What Is Signed", temp, stated).status).toBe(1)
    writeFileSync(join(temp, "web-build/build.statement"), text)
    writeFileSync(join(temp, "web-build/build.manifest"), '{"files":[] }\n')
    expect(run("Check What Is Signed", temp, stated).said).toContain("build.manifest's hash")
  })

  it("makes a signature a browser verifies, whichever form the key is kept in", async () => {
    for (const type of ["sec1", "pkcs8"] as const) {
      // Many, as a DER integer is shorter than 32 bytes about once in 128.
      for (let round = 0; round < 40; round += 1) {
        const temp = built({ ...source, version: `1.2.${round}` })
        const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
        const signed = run("Sign", temp, { WEB_BUILD_SIGNING_KEY: pem(privateKey, type) })
        expect(signed.status, signed.said).toBe(0)
        const signature = Buffer.from(signed.outputs.signature!, "base64")
        expect(signature.byteLength).toBe(64)
        const statement = readFileSync(join(temp, "web-build/build.statement"))
        expect(signed.outputs.public_key).toMatch(/^[0-9a-f]+$/)
        const spki = Buffer.from(signed.outputs.public_key!, "hex")
        // eslint-disable-next-line no-await-in-loop -- Each key's signature in turn.
        expect(await refusal(statement, signature, spki)).toBeUndefined()
        // GitHub masks each line of a secret, and hands on no output that holds one: a key's
        // last PEM line is base64 of part of its public point, so the public half in base64
        // would never arrive. No line of the key is in what the step says or hands on.
        const body = pem(privateKey, type)
          .split("\n")
          .filter((line) => line !== "" && !line.startsWith("-----"))
        expect(body.length).toBeGreaterThan(1)
        for (const line of body) {
          expect(signed.said).not.toContain(line)
          for (const value of Object.values(signed.outputs)) expect(value).not.toContain(line)
        }
        // The private part is in nothing the step leaves behind.
        const secret = body[0]!
        for (const name of readdirSync(join(temp, "web-sign")))
          expect(readFileSync(join(temp, "web-sign", name), "latin1")).not.toContain(secret)
        // eslint-disable-next-line no-await-in-loop -- As above.
        expect(await refusal(Buffer.from("another statement\n"), signature, spki)).toBe(
          "The signature isn't that key's over this build's statement.",
        )
      }
    }
  }, 120_000)

  // Every program the step runs, openssl apart, is stood in for by one that writes down the
  // environment it was started with: the key is in none, not even `env`'s own.
  it("starts no program with the key in its environment", () => {
    const temp = built()
    const bin = join(temp, "bin")
    const record = join(temp, "record")
    mkdirSync(bin)
    mkdirSync(record)
    const tools = ["env", "mkdir", "sed", "tr", "wc", "od", "base64"]
    for (const tool of tools) {
      const real = spawnSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf8" })
      writeFileSync(
        join(bin, tool),
        `#!/bin/bash\n/usr/bin/env > "$RECORD/${tool}.$$.$RANDOM"\nexec ${real.stdout.trim()} "$@"\n`,
        { mode: 0o755 },
      )
    }
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
    const key = pem(privateKey, "pkcs8")
    const signed = run("Sign", temp, {
      WEB_BUILD_SIGNING_KEY: key,
      PATH: `${bin}:${process.env.PATH!}`,
      RECORD: record,
    })
    expect(signed.status, signed.said).toBe(0)
    const started = readdirSync(record)
    for (const tool of tools)
      expect(
        started.some((name) => name.startsWith(`${tool}.`)),
        tool,
      ).toBe(true)
    for (const name of started) {
      const environment = readFileSync(join(record, name), "utf8")
      expect(environment, name).toContain("RUNNER_TEMP=")
      expect(environment, name).not.toContain("WEB_BUILD_SIGNING_KEY")
      for (const line of key.split("\n").filter((found) => found !== ""))
        expect(environment, name).not.toContain(line)
    }
  })

  it("fails, saying why, with no key or one of another kind", () => {
    const temp = built()
    const none = run("Sign", temp, { WEB_BUILD_SIGNING_KEY: "" })
    expect(none.status).toBe(1)
    expect(none.said).toContain("holds no WEB_BUILD_SIGNING_KEY")
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "secp384r1" })
    const other = run("Sign", temp, { WEB_BUILD_SIGNING_KEY: pem(privateKey, "pkcs8") })
    expect(other.status).toBe(1)
    expect(other.said).toContain("isn't an ECDSA P-256 key")
    expect(other.outputs).toEqual({})
    // Not a key at all, or one with something before it: said, not left to openssl's own words.
    for (const pasted of ["not a key", `  ${pem(privateKey, "pkcs8")}`]) {
      const refused = run("Sign", temp, { WEB_BUILD_SIGNING_KEY: pasted })
      expect(refused.status).toBe(1)
      expect(refused.said).toContain("::error::The secret isn't a private key openssl reads")
      expect(refused.outputs).toEqual({})
    }
  })
})

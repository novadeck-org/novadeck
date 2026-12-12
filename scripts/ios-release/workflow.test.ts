import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, it } from "../test"

// The iPhone app's release lane as release.yml has it (dev-docs/release-signing.md, "The iPhone
// app"), and the Release archive mobile-ios.yml builds for every pull request to the iOS project.

const workflows = join(import.meta.dirname, "../../.github/workflows")
const text = (name: string): string =>
  readFileSync(join(workflows, name), "utf8").replaceAll("\r\n", "\n")
/** Without its comments, which name what they explain. */
const uncommented = (yaml: string): string => yaml.replace(/^\s*#.*\n/gm, "")

type Step = { readonly name: string; readonly text: string }
type Job = { readonly text: string; readonly steps: readonly Step[] }

/** A job of a workflow, two spaces in, with its steps: `- ` items six spaces in. */
const job = (name: string, id: string): Job => {
  const lines = uncommented(text(name)).split("\n")
  const start = lines.indexOf(`  ${id}:`)
  if (start === -1) throw new Error(`${name} has no job ${id}`)
  const end = lines.findIndex((line, at) => at > start && /^ {2}[\w-]+:\s*$/.test(line))
  const own = lines.slice(start, end === -1 ? lines.length : end)
  const starts = own.flatMap((line, at) => (line.startsWith("      - ") ? [at] : []))
  const steps = starts.map((at, index) => {
    const step = own.slice(at, starts[index + 1] ?? own.length).join("\n")
    return { name: /^ {6}- name: (.+)$/m.exec(step)?.[1] ?? "", text: step }
  })
  return { text: own.join("\n"), steps }
}

const ios = job("release.yml", "ios")
const secrets = [
  "IOS_DISTRIBUTION_CERTIFICATE",
  "IOS_DISTRIBUTION_CERTIFICATE_PASSWORD",
  "IOS_APP_STORE_PROFILE",
  "APP_STORE_CONNECT_KEY",
  "APP_STORE_CONNECT_KEY_ID",
  "APP_STORE_CONNECT_ISSUER_ID",
]

describe("the release's iOS job", () => {
  it("is off until the repository says so, and runs in the ios-signing environment alone", () => {
    expect(ios.text).toContain(
      "if: needs.prepare.outputs.package == 'true' && vars.IOS_RELEASE_TESTFLIGHT == 'true'",
    )
    expect(ios.text).toMatch(/^ {4}environment: ios-signing$/m)
    for (const file of readdirSync(workflows)) {
      const all = uncommented(text(file))
      const other = file === "release.yml" ? all.replace(ios.text, "") : all
      expect(other, file).not.toContain("ios-signing")
      for (const secret of secrets) expect(other, file).not.toContain(`secrets.${secret}`)
    }
  })

  it("builds on the image and Xcode the pull requests' iOS checks build on", () => {
    const simulator = job("mobile-ios.yml", "build")
    for (const pinned of [/^ {4}runs-on: (.+)$/m, /^ {6}XCODE: (.+)$/m])
      expect(pinned.exec(ios.text)?.[1]).toBe(pinned.exec(simulator.text)?.[1])
  })

  it("hands its secrets to one step, and takes what that step leaves away whatever happens", () => {
    const holding = ios.steps.filter((step) => step.text.includes("secrets."))
    expect(holding.map((step) => step.name)).toEqual(["Set Up Signing"])
    for (const secret of secrets) expect(holding[0]!.text).toContain(`secrets.${secret} }}`)
    const steps = ios.text.slice(ios.text.search(/^ {4}steps:$/m))
    expect(ios.text.replace(steps, "")).not.toContain("secrets")
    const remove = ios.steps.find((step) => step.name === "Remove Signing Credentials")
    expect(remove?.text).toMatch(/^ {8}if: always\(\)$/m)
    expect(remove?.text).toContain('security delete-keychain "$SIGNING/signing.keychain-db"')
    expect(remove?.text).toContain('rm -rf "$SIGNING"')
  })

  it("checks the app it exported before it uploads, and uploads nothing App Store Connect has", () => {
    const names = ios.steps.map((step) => step.name)
    const at = (name: string): number => names.indexOf(name)
    expect(at("Check App Store Connect")).toBeLessThan(at("Archive"))
    expect(at("Export")).toBeLessThan(at("Check App"))
    expect(at("Check App")).toBeLessThan(at("Upload to TestFlight"))
    for (const name of ["Build Shell", "Archive", "Export", "Check App", "Upload to TestFlight"])
      expect(ios.steps[at(name)]!.text, name).toContain(
        "if: steps.uploaded.outputs.uploaded == 'false'",
      )
    expect(ios.steps[at("Check App")]!.text).toContain('--app "$RUNNER_TEMP/ipa/Payload/App.app"')
    expect(ios.steps[at("Check App")]!.text).not.toContain("--entitlements")
  })

  it("holds Publish until its upload succeeded, or it was skipped", () => {
    const publish = job("release.yml", "release")
    expect(publish.text).toMatch(/^ {4}needs: \[.*\bios\b.*\]$/m)
    expect(publish.text).toContain(
      "(needs.ios.result == 'success' || needs.ios.result == 'skipped')",
    )
  })
})

describe("a pull request's Release archive", () => {
  const simulator = job("mobile-ios.yml", "build")
  const step = (name: string): string =>
    simulator.steps.find((each) => each.name === name)?.text ?? ""

  it("is the release's build with no signature", () => {
    expect(step("Archive Release")).toContain("-configuration Release")
    expect(step("Archive Release")).toContain("CODE_SIGNING_ALLOWED=NO")
  })

  it("runs the release's checks, on the entitlements Xcode wrote for it", () => {
    expect(step("Check Release Archive")).toContain("node scripts/ios-release/main.ts check")
    expect(step("Check Release Archive")).toContain('--entitlements "$entitlements"')
  })
})

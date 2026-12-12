import { readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, it } from "../test"

// The iPhone app's release lane as release.yml has it (dev-docs/release-signing.md, "The iPhone
// app"), and the Release archive mobile-ios.yml builds for every pull request to the iOS project.
// Where its credentials may go, and that it runs after Publish, web-sign's workflow.test.ts pins
// beside the Android job's.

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

describe("the release's iOS job", () => {
  it("builds on the image and Xcode the pull requests' iOS checks build on", () => {
    const simulator = job("mobile-ios.yml", "build")
    for (const pinned of [/^ {4}runs-on: (.+)$/m, /^ {6}XCODE: (.+)$/m])
      expect(pinned.exec(ios.text)?.[1]).toBe(pinned.exec(simulator.text)?.[1])
  })

  it("checks the app it exported before it uploads, and uploads nothing App Store Connect has", () => {
    const names = ios.steps.map((step) => step.name)
    const at = (name: string): number => names.indexOf(name)
    expect(at("Check App Store Connect")).toBeLessThan(at("Archive"))
    expect(at("Export")).toBeLessThan(at("Check App"))
    expect(at("Check App")).toBeLessThan(at("Upload to TestFlight"))
    for (const name of ["Archive", "Export", "Check App", "Upload to TestFlight"])
      expect(ios.steps[at(name)]!.text, name).toContain(
        "if: steps.uploaded.outputs.uploaded == 'false'",
      )
    expect(ios.steps[at("Check App")]!.text).toContain('--app "$RUNNER_TEMP/ipa/Payload/App.app"')
    expect(ios.steps[at("Check App")]!.text).not.toContain("--entitlements")
  })

  it("runs the dependencies' code before any credential is on the runner", () => {
    const names = ios.steps.map((step) => step.name)
    expect(names.indexOf("Build Shell")).toBeGreaterThan(-1)
    expect(names.indexOf("Build Shell")).toBeLessThan(names.indexOf("Set Up Signing"))
    for (const step of ios.steps.slice(names.indexOf("Set Up Signing")))
      expect(step.text, step.name).not.toMatch(/\b(?:pnpm|npm|npx)\b/)
  })
})

// A release that leaves the app as it was uploads nothing, and that is decided on Linux.
describe("the release's iOS plan", () => {
  const plan = job("release.yml", "ios-plan")
  const step = (name: string): string => plan.steps.find((each) => each.name === name)?.text ?? ""

  it("runs on Linux, with the history and tags it compares", () => {
    expect(plan.text).toMatch(/^ {4}runs-on: ubuntu-latest$/m)
    expect(step("Check Out Source")).toContain("fetch-depth: 0")
    expect(plan.text).toMatch(/^ {6}upload: \$\{\{ steps\.plan\.outputs\.upload \}\}$/m)
    expect(step("Plan Upload")).toContain("node scripts/ios-release/main.ts plan")
  })

  it("installs no package beside the key: it runs Node on the repository's own scripts", () => {
    for (const each of plan.steps) {
      expect(each.text, each.name).not.toMatch(/\b(?:pnpm|npm|npx) /)
      expect(each.text, each.name).not.toMatch(/^ {10}cache: true$/m)
    }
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

  it("runs the release's checks, on the entitlements file the Release configuration names", () => {
    const check = step("Check Release Archive")
    expect(check).toContain("node scripts/ios-release/main.ts check")
    expect(check).toContain("-configuration Release")
    expect(check).toContain('--entitlements "apps/mobile/ios/App/$file"')
  })
})

import { readFileSync } from "node:fs"

import { describe, expect, it } from "../test"
import {
  filesOf,
  novaBody,
  novaFiles,
  parseSums,
  pinnedVersion,
  repositoryOf,
  rewriteDemo,
  rewritePin,
  rewriteTest,
  sizeText,
  type NovaRelease,
} from "./nova"

const read = (path: string) =>
  // Files are read as GitHub's API answers them, with LF, though a Windows checkout has CRLF.
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n")

const pin = read(novaFiles.pin)
const old = pinnedVersion(pin)

const release: NovaRelease = {
  version: "9.9.9",
  builds: Object.fromEntries(
    filesOf(pin).map((file, at) => [
      file,
      { sha256: String(at).repeat(64), size: 50_000_000 + at },
    ]),
  ),
  licence: {
    url: `https://raw.githubusercontent.com/${repositoryOf(pin)}/${"c".repeat(40)}/LICENSE`,
    sha256: "d".repeat(64),
    size: 1070,
  },
}

describe("Nova's bump to a pi release", () => {
  it("reads what Nova pins", () => {
    expect(old).toMatch(/^\d+\.\d+\.\d+$/)
    expect(repositoryOf(pin)).toMatch(/^[\w-]+\/[\w-]+$/)
    expect(filesOf(pin)).toContain("pi-linux-x64.tar.gz")
  })

  it("moves the version, every archive's sum and size, and the licence", () => {
    const next = rewritePin(pin, release, "2026-12-24")
    expect(pinnedVersion(next)).toBe("9.9.9")
    expect(next).toContain(`/releases/download/v9.9.9/"`)
    expect(next).toContain("Read 2026-12-24 from")
    expect(next).toContain("release v9.9.9, which the pi e2e ran then")
    filesOf(pin).forEach((file, at) => {
      expect(next).toContain(
        `file: "${file}",\n      sha256: "${String(at).repeat(64)}",\n      size: ${sizeText(50_000_000 + at)},`,
      )
    })
    expect(next).toContain(
      `url: "${release.licence.url}",\n    sha256: "${"d".repeat(64)}",\n    size: 1070,`,
    )
    expect(next).not.toContain(`v${old}`)
  })

  it("fails rather than leave an archive the release lacks at its old sum", () => {
    const [first] = filesOf(pin)
    const lacking = { ...release, builds: { ...release.builds, [first!]: undefined! } }
    expect(() => rewritePin(pin, lacking, "2026-12-24")).toThrow(/has no/)
  })

  it("moves the tests' build folders and the demo's download", () => {
    for (const path of [novaFiles.pinTest, novaFiles.installTest]) {
      const next = rewriteTest(read(path), old, "9.9.9")
      expect(next).toContain("`9.9.9-${build.sha256.slice(0, 12)}`")
      expect(next).not.toContain(`\`${old}-\${`)
    }
    const demo = rewriteDemo(read(novaFiles.demo), old, "9.9.9", 59_100_001)
    expect(demo).toContain("// pi 9.9.9's Linux archive")
    expect(demo).toContain("const size = 59_100_001\n")
  })

  it("reads a release's SHA256SUMS", () => {
    expect(
      parseSums(`${"a".repeat(64)}  pi-linux-x64.tar.gz\n${"b".repeat(64)} *pi-windows-x64.zip\n`),
    ).toEqual({ "pi-linux-x64.tar.gz": "a".repeat(64), "pi-windows-x64.zip": "b".repeat(64) })
  })

  it("is written as the repository's pull requests are", () => {
    const body = novaBody({
      old,
      version: "9.9.9",
      repository: "earendil-works/pi",
      commit: "c".repeat(40),
      pull: "#20",
      linuxSize: 59_026_468,
    })
    expect(body.match(/^## (What|Why|Impact)$/gm)).toEqual(["## What", "## Why", "## Impact"])
    expect(body).toContain("Experimental: none")
    expect(body).toContain("(59.0 MB on Linux x64)")
  })
})

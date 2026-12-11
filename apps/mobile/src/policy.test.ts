// @vitest-environment node
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { build } from "vite"
import { afterAll, beforeAll } from "vitest"

import { devPolicy } from "../vite.config"
import { describe, expect, it } from "./test"

// The shell's page reaches no network: it has nothing to fetch, and a page that can't connect
// can't send what it knows anywhere. The policy is a line of index.html, held here in the
// source and in what a build makes of it.

const folder = join(import.meta.dirname, "..")

/** The directives of a page's policy, by name. */
const policyOf = (html: string): Record<string, string> => {
  const content = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1]
  if (!content) throw new Error("The page has no policy")
  return Object.fromEntries(
    content.split(";").map((directive) => {
      const [name = "", ...sources] = directive.trim().split(/\s+/)
      return [name, sources.join(" ")]
    }),
  )
}

const strict = {
  "default-src": "'none'",
  "script-src": "'self'",
  "style-src": "'self'",
  "img-src": "'self'",
  "font-src": "'self'",
  "connect-src": "'none'",
  "form-action": "'none'",
  "base-uri": "'none'",
}

describe("the shell page's policy", () => {
  it("lets the page connect to nothing", () => {
    const policy = policyOf(readFileSync(join(folder, "index.html"), "utf8"))
    expect(policy["connect-src"]).toBe("'none'")
    expect(policy).toEqual(strict)
  })

  it("is loosened for Vite's own socket and styles only while serving", () => {
    const served = policyOf(devPolicy(readFileSync(join(folder, "index.html"), "utf8")))
    expect(served).toEqual({
      ...strict,
      "connect-src": "'self' ws://127.0.0.1:*",
      "style-src": "'self' 'unsafe-inline'",
    })
  })
})

describe("the built shell", () => {
  let out: string
  let html: string

  beforeAll(async () => {
    out = mkdtempSync(join(tmpdir(), "novadeck-mobile-"))
    await build({
      root: folder,
      configFile: join(folder, "vite.config.ts"),
      logLevel: "silent",
      build: { outDir: out, emptyOutDir: true },
    })
    html = readFileSync(join(out, "index.html"), "utf8")
  }, 120_000)

  afterAll(() => rmSync(out, { recursive: true, force: true }))

  it("keeps the policy as written", () => {
    expect(policyOf(html)).toEqual(strict)
  })

  it("holds nothing the policy would refuse: no inline script or style, no address but its own files", () => {
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/)
    expect(html).not.toMatch(/<style\b|\sstyle=/)
    const addresses = [...html.matchAll(/\b(?:src|href)="([^"]+)"/g)].map(([, address]) => address)
    expect(addresses.length).toBeGreaterThan(0)
    expect(addresses.filter((address) => !address?.startsWith("./assets/"))).toEqual([])
  })

  it("leaves out the made-up list that stands in for native code in a browser", () => {
    const scripts = readdirSync(join(out, "assets")).filter((file) => file.endsWith(".js"))
    expect(scripts.length).toBeGreaterThan(0)
    for (const file of scripts)
      expect(readFileSync(join(out, "assets", file), "utf8")).not.toContain("Old desktop")
  })
})

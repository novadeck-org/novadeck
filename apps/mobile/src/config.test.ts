// @vitest-environment node
import { readFileSync } from "node:fs"
import { join } from "node:path"

import config from "../capacitor.config"
import { describe, expect, it } from "./test"

const manifest = JSON.parse(
  readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8"),
) as {
  readonly dependencies: Readonly<Record<string, string>>
  readonly devDependencies: Readonly<Record<string, string>>
}

describe("the app's configuration", () => {
  it("is the app the owner named", () => {
    expect(config.appId).toBe("dev.novadeck.app")
    expect(config.appName).toBe("Novadeck")
  })

  it("loads the shell from the binary alone, and lets its web view navigate nowhere", () => {
    expect(config.webDir).toBe("dist")
    expect(config.server).toBeUndefined()
    expect(JSON.stringify(config)).not.toMatch(/allowNavigation|"url"|cleartext/)
  })

  it("logs no bridge call, on either platform", () => {
    expect(config.loggingBehavior).toBe("none")
    expect(config.android?.loggingBehavior).toBeUndefined()
    expect(config.ios?.loggingBehavior).toBeUndefined()
  })

  // Capacitor turns web view debugging on for a debuggable build only, unless the config says
  // otherwise. On Android the switch is the whole process's, so it would open a computer's page too.
  it("leaves web view debugging to the build: on in a debug build, off in a release", () => {
    expect(JSON.stringify(config)).not.toMatch(/webContentsDebuggingEnabled/)
  })

  it("keeps the shell's web view to the app's own domains on iOS", () => {
    expect(config.ios?.limitsNavigationsToAppBoundDomains).toBe(true)
  })
})

describe("the package", () => {
  it("pins Capacitor exactly, every part at one version", () => {
    const capacitor = Object.entries({
      ...manifest.dependencies,
      ...manifest.devDependencies,
    }).filter(([name]) => name.startsWith("@capacitor/"))
    expect(capacitor.map(([name]) => name)).toContain("@capacitor/core")
    for (const [name, version] of capacitor) expect(`${name}@${version}`).toMatch(/@9\.\d+\.\d+$/)
    expect(new Set(capacitor.map(([, version]) => version)).size).toBe(1)
  })
})

import { spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { afterEach } from "vitest"

import { architectures, binaries, partial } from "../scripts/mac-architectures"
import { describe, expect, it } from "./test"

const script = fileURLToPath(new URL("../scripts/mac-architectures.ts", import.meta.url))
const x86_64 = 0x01000007
const arm64 = 0x0100000c

/** A Mach-O file for one architecture, as far as its header goes. */
const thin = (cpu: number): Uint8Array => {
  const file = new DataView(new ArrayBuffer(32))
  file.setUint32(0, 0xfeedfacf, true)
  file.setUint32(4, cpu, true)
  return new Uint8Array(file.buffer)
}

/** A universal file's header, naming each architecture. */
const fat = (cpus: number[], wide = false): Uint8Array => {
  const entry = wide ? 32 : 20
  const file = new DataView(new ArrayBuffer(8 + cpus.length * entry))
  file.setUint32(0, wide ? 0xcafebabf : 0xcafebabe)
  file.setUint32(4, cpus.length)
  cpus.forEach((cpu, index) => file.setUint32(8 + index * entry, cpu))
  return new Uint8Array(file.buffer)
}

describe("a file's architectures", () => {
  it("reads the one a thin Mach-O file is for", () => {
    expect(architectures(thin(x86_64))).toEqual(["x86_64"])
    expect(architectures(thin(arm64))).toEqual(["arm64"])
  })

  it("reads each one a universal file holds, with 32-bit or 64-bit offsets", () => {
    expect(architectures(fat([x86_64, arm64]))).toEqual(["x86_64", "arm64"])
    expect(architectures(fat([x86_64, arm64], true))).toEqual(["x86_64", "arm64"])
    expect(architectures(fat([x86_64]))).toEqual(["x86_64"])
  })

  it("names an architecture it doesn't know by its number", () => {
    expect(architectures(thin(99))).toEqual(["cpu 99"])
  })

  it("takes no other file for a binary", () => {
    expect(architectures(new TextEncoder().encode("#!/bin/sh\nexit 0\n"))).toBeUndefined()
    expect(architectures(new Uint8Array(0))).toBeUndefined()
    // A Java class file starts as a universal file does, then holds its version (here Java 8's).
    const java = new DataView(new ArrayBuffer(64))
    java.setUint32(0, 0xcafebabe)
    java.setUint32(4, 52)
    expect(architectures(new Uint8Array(java.buffer))).toBeUndefined()
    // A universal header cut short of the architectures it counts.
    expect(architectures(fat([x86_64, arm64]).subarray(0, 20))).toBeUndefined()
  })
})

describe("a universal app's binaries", () => {
  const folders: string[] = []
  const bundle = (files: Record<string, Uint8Array>): string => {
    const root = mkdtempSync(join(tmpdir(), "novadeck-architectures-"))
    folders.push(root)
    for (const [path, bytes] of Object.entries(files)) {
      mkdirSync(join(root, path, ".."), { recursive: true })
      writeFileSync(join(root, path), bytes)
    }
    return root
  }
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
  })

  it("passes when each holds both architectures, whatever else the app holds", () => {
    const root = bundle({
      "Contents/MacOS/novadeck": fat([x86_64, arm64]),
      "Contents/Resources/relay/novadeck-relay": fat([arm64, x86_64]),
      "Contents/Resources/app.asar": new TextEncoder().encode("not a binary"),
      "Contents/Info.plist": new Uint8Array(0),
    })
    expect(partial(root)).toEqual([])
  })

  it("names each one for a single architecture, with what it holds", () => {
    const pty = "Contents/Resources/app.asar.unpacked/node_modules/node-pty/prebuilds"
    const root = bundle({
      "Contents/MacOS/novadeck": fat([x86_64, arm64]),
      [`${pty}/darwin-x64/pty.node`]: thin(x86_64),
      [`${pty}/darwin-x64/spawn-helper`]: thin(x86_64),
      [`${pty}/darwin-arm64/pty.node`]: thin(arm64),
      "Contents/Frameworks/Some.framework/Some": fat([x86_64]),
    })
    expect(partial(root).map(({ path, holds }) => [path.replaceAll("\\", "/"), holds])).toEqual([
      ["Contents/Frameworks/Some.framework/Some", ["x86_64"]],
      [`${pty}/darwin-arm64/pty.node`, ["arm64"]],
      [`${pty}/darwin-x64/pty.node`, ["x86_64"]],
      [`${pty}/darwin-x64/spawn-helper`, ["x86_64"]],
    ])
  })

  it("finds none where there is no binary, which the check takes for the wrong folder", () => {
    const root = bundle({ "Contents/Info.plist": new TextEncoder().encode("<plist/>") })
    expect(binaries(root)).toEqual([])
    const run = spawnSync(process.execPath, [script, root], { encoding: "utf8" })
    expect(run.status).toBe(1)
    expect(run.stderr).toContain("No binary was found")
  })

  it("fails as a command on a binary for one architecture, and passes without one", () => {
    const root = bundle({ "Contents/MacOS/novadeck": fat([x86_64, arm64]) })
    const passed = spawnSync(process.execPath, [script, root], { encoding: "utf8" })
    expect(passed.stderr).toBe("")
    expect(passed.status).toBe(0)
    expect(passed.stdout).toContain("Each of the 1 binaries")
    writeFileSync(join(root, "Contents/MacOS/helper"), thin(x86_64))
    const failed = spawnSync(process.execPath, [script, root], { encoding: "utf8" })
    expect(failed.status).toBe(1)
    expect(failed.stderr).toMatch(/helper holds x86_64 alone/)
  })

  it.skipIf(process.platform === "win32")("reads a linked file once, where it is", () => {
    const root = bundle({ "Contents/Frameworks/A.framework/Versions/A/A": thin(x86_64) })
    chmodSync(join(root, "Contents/Frameworks/A.framework/Versions/A/A"), 0o755)
    symlinkSync("Versions/A/A", join(root, "Contents/Frameworks/A.framework/A"))
    symlinkSync("A", join(root, "Contents/Frameworks/A.framework/Versions/Current"))
    expect(partial(root).map(({ path }) => path)).toEqual([
      "Contents/Frameworks/A.framework/Versions/A/A",
    ])
  })
})

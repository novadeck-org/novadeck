import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { chmod, mkdir, rename, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import {
  type CargoMetadata,
  libraryNotices,
  libraryNoticesFile,
  linkedCrates,
  readCrate,
  toolchainPackages,
  uniqueCrates,
} from "@novadeck/build-kit/cargo-notices"
import { noticesFile, noticesText, unlicensed } from "@novadeck/build-kit/third-party-notices"

import { cmdShimName, pwshShimName, relayName } from "../index.js"

// The relay's build, with Rust as rust-toolchain.toml names it:
//
//   node scripts/build.ts                 builds dist/novadeck-relay[.exe], and on Windows
//                                         dist/novadeck-cmd.exe and novadeck-pwsh.exe beside it,
//                                         with the licences of what they link beside them
//                                         (THIRD_PARTY_NOTICES.txt, RUST_LIBRARY_NOTICES.html)
//   node scripts/build.ts --test          runs its tests
//   node scripts/build.ts --lint          runs clippy, in CI for every platform it ships for
//   node scripts/build.ts --format        formats its Rust; --format-check checks it
//
// NOVADECK_RELAY_UNIVERSAL=1 on macOS builds both architectures into one binary, as the
// universal app needs.

const root = fileURLToPath(new URL("..", import.meta.url))

const run = (command: string, args: readonly string[]): void => {
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit" })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed`)
}

const has = (command: string): boolean =>
  !spawnSync(command, ["--version"], { stdio: "ignore" }).error

// Rust as rust-toolchain.toml names it, put in place once: not every rustup installs it
// by itself when cargo first runs.
let rust = false
const pinnedRust = (): void => {
  if (rust) return
  if (!has("cargo")) {
    throw new Error("Building Novadeck needs Rust: install it from https://rustup.rs.")
  }
  rust = true
  if (has("rustup")) run("rustup", ["toolchain", "install", "--no-self-update"])
}

// On Linux, the Rust target the relay is built for: linked statically against musl, so
// one binary runs on any distribution, however old its C library, as a server's may be.
const linuxTriple = (): string =>
  `${process.arch === "arm64" ? "aarch64" : "x86_64"}-unknown-linux-musl`

// Apple silicon runs only signed code, and stripping or merging architectures can leave a
// binary's own signature broken, so on macOS it is signed again, ad hoc, as the unsigned
// app is. Returns its bytes.
const signed = (path: string): Buffer => {
  if (process.platform === "darwin") run("codesign", ["--force", "--sign", "-", path])
  return readFileSync(path)
}

// The Rust targets `compile` builds for: musl on Linux, both chips for a universal macOS
// build, else the toolchain's own.
const targets = (): string[] => {
  if (process.platform === "linux" && has("rustup")) return [linuxTriple()]
  if (process.platform === "darwin" && process.env.NOVADECK_RELAY_UNIVERSAL === "1")
    return ["aarch64-apple-darwin", "x86_64-apple-darwin"]
  const host = /^host: (\S+)$/m.exec(outputOf("rustc", ["-vV"]))?.[1]
  if (host === undefined) throw new Error("rustc -vV names no host")
  return [host]
}

// A command's output, failing as `run` does.
const outputOf = (command: string, args: readonly string[]): string => {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed:\n${result.stderr}`)
  return result.stdout
}

// The licences of what the binaries link, beside them: the crates each target links (cargo
// metadata, filtered for it), and what the toolchain links in, the standard library with its
// own notices file. A crate without its licence's text fails the build, as a bundle's does.
const notices = (triples: readonly string[]): void => {
  const crates = uniqueCrates(
    triples.flatMap((triple) =>
      linkedCrates(
        JSON.parse(
          outputOf("cargo", [
            "metadata",
            "--locked",
            "--format-version",
            "1",
            "--filter-platform",
            triple,
          ]),
        ) as CargoMetadata,
      ),
    ),
  ).map(readCrate)
  const missing = unlicensed(crates)
  if (missing.length > 0)
    throw new Error(
      `These crates ship no licence text; hold each one's in tools/build-kit/licences (\`held\`): ${missing.map((one) => `${one.name}@${one.version}`).join(", ")}`,
    )
  const version = /^rustc (\S+)/.exec(outputOf("rustc", ["-V"]))?.[1] ?? ""
  const library = libraryNotices(outputOf("rustc", ["--print", "sysroot"]).trim())
  const found = existsSync(library)
  // A distribution's own Rust may not ship it; a release's build, with rustup, always does.
  if (!found) {
    if (process.env.CI) throw new Error(`The toolchain has no ${library}`)
    console.warn(`The toolchain has no ${library}: the relay's notices leave it out.`)
    rmSync(join(root, "dist", libraryNoticesFile), { force: true })
  } else copyFileSync(library, join(root, "dist", libraryNoticesFile))
  const text = noticesText([...crates, ...toolchainPackages(version, triples, found)])
  writeFileSync(join(root, "dist", noticesFile), text)
}

// The relay for this platform: statically linked on Linux, signed on macOS, and for both
// chips there with NOVADECK_RELAY_UNIVERSAL=1.
const compile = (): Buffer => {
  const cargo = (...args: string[]) => run("cargo", ["build", "--release", "--locked", ...args])
  // Without rustup, as with a distribution's own cargo, it links as that cargo does.
  if (process.platform === "linux" && has("rustup")) {
    const triple = linuxTriple()
    run("rustup", ["target", "add", triple])
    cargo("--target", triple)
    return readFileSync(join(root, "target", triple, "release", relayName))
  }
  if (process.platform !== "darwin" || process.env.NOVADECK_RELAY_UNIVERSAL !== "1") {
    cargo()
    return signed(join(root, "target", "release", relayName))
  }
  const triples = ["aarch64-apple-darwin", "x86_64-apple-darwin"]
  run("rustup", ["target", "add", ...triples])
  for (const triple of triples) cargo("--target", triple)
  const merged = join(root, "target", relayName)
  run("lipo", [
    "-create",
    "-output",
    merged,
    ...triples.map((triple) => join(root, "target", triple, "release", relayName)),
  ])
  return signed(merged)
}

// Replaced whole, so a runner reading it meanwhile sees the old binary or the new one.
const place = async (name: string, data: Uint8Array): Promise<void> => {
  const output = join(root, "dist", name)
  await mkdir(join(root, "dist"), { recursive: true })
  const temporary = `${output}.${process.pid}.tmp`
  await writeFile(temporary, data, { mode: 0o755 })
  await rename(temporary, output)
  await chmod(output, 0o755)
}

// The platforms clippy checks in CI, as each compiles code of its own.
const lintTriples = ["x86_64-unknown-linux-gnu", "aarch64-apple-darwin", "x86_64-pc-windows-msvc"]

const clippy = (...triple: string[]) =>
  run("cargo", [
    "clippy",
    "--locked",
    "--release",
    "--all-targets",
    ...triple,
    "--",
    "-D",
    "warnings",
  ])

// Clippy for this platform, or in CI for every platform the relay ships for: checking
// needs no linker, so one runner checks them all.
const lint = (): void => {
  if (!process.env.CI) return clippy()
  run("rustup", ["target", "add", ...lintTriples])
  for (const triple of lintTriples) clippy("--target", triple)
}

export const main = async (args: readonly string[]): Promise<void> => {
  const [mode] = args
  pinnedRust()
  if (mode === "--test") return run("cargo", ["test", "--locked"])
  if (mode === "--lint") return lint()
  if (mode === "--format") return run("cargo", ["fmt"])
  if (mode === "--format-check") return run("cargo", ["fmt", "--check"])
  await place(relayName, compile())
  notices(targets())
  // The cmd.exe and PowerShell pass-throughs are built by the same cargo run, on Windows alone.
  if (process.platform === "win32") {
    await Promise.all(
      [cmdShimName, pwshShimName].map((name) =>
        place(name, readFileSync(join(root, "target", "release", name))),
      ),
    )
  }
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}

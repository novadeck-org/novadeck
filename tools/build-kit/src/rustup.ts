import { spawnSync } from "node:child_process"
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

const staleMs = 10 * 60_000

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

// Whether the process that took the lock is gone, or took it too long ago to still hold it.
const abandoned = (path: string): boolean => {
  try {
    const pid = Number(readFileSync(path, "utf8"))
    return (pid > 0 && !alive(pid)) || Date.now() - statSync(path).mtimeMs > staleMs
  } catch {
    return false
  }
}

/** Runs `work` while no other process holds the lock file at `path`. */
export const locked = <T>(path: string, work: () => T): T => {
  for (;;) {
    try {
      writeFileSync(path, String(process.pid), { flag: "wx" })
      break
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException
      // Windows answers EPERM while another process is deleting the file.
      if (code !== "EEXIST" && !(process.platform === "win32" && code === "EPERM")) throw error
      if (abandoned(path)) rmSync(path, { force: true })
      else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200)
    }
  }
  try {
    return work()
  } finally {
    rmSync(path, { force: true })
  }
}

// rustup doesn't hold one install back for another: two at once, as when Turborepo builds
// both our Rust packages, fail on each other's files. So one at a time, on one machine.
const alone = <T>(work: () => T): T => {
  const home = process.env.RUSTUP_HOME || join(homedir(), ".rustup")
  mkdirSync(home, { recursive: true })
  return locked(join(home, "novadeck-install.lock"), work)
}

const has = (command: string, cwd: string): boolean =>
  !spawnSync(command, ["--version"], { cwd, stdio: "ignore" }).error

const rustup = (cwd: string, args: readonly string[]): void => {
  const result = spawnSync("rustup", args, { cwd, stdio: "inherit" })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`rustup ${args.join(" ")} failed`)
}

/**
 * Puts the Rust that `root`'s rust-toolchain.toml names in place: not every rustup installs it
 * by itself when cargo first runs. Looking for cargo is inside the lock, as it can install too.
 */
export const installRust = (root: string): void =>
  alone(() => {
    if (!has("cargo", root)) {
      throw new Error("Building Novadeck needs Rust: install it from https://rustup.rs.")
    }
    if (has("rustup", root)) rustup(root, ["toolchain", "install", "--no-self-update"])
  })

/** Adds what that Rust needs to build for `targets`. */
export const addRustTargets = (root: string, targets: readonly string[]): void =>
  alone(() => rustup(root, ["target", "add", ...targets]))

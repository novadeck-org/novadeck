// From the repository root: node apps/desktop/scripts/computer-smoke.mjs [x11|GNOME|KDE|wlroots]
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

import { computerUsePath } from "@novadeck/computer-use"
import { buildSync } from "esbuild"

import installElectron from "./electron-binary.ts"

const here = join(import.meta.dirname, "computer-smoke")
const linux = process.platform === "linux"
const desktop = linux ? (process.argv[2] ?? "x11") : process.platform
if (linux && !["x11", "GNOME", "KDE", "wlroots"].includes(desktop)) {
  throw new Error("Choose x11, GNOME, KDE or wlroots. Each runs in a private desktop.")
}

console.log(`Building the helper for ${desktop}.`)
execFileSync(
  process.execPath,
  [resolve(here, "../../../../backend/computer-use/scripts/build.ts")],
  {
    stdio: "inherit",
  },
)
await installElectron()
const electron = createRequire(import.meta.url)("electron")
const scratch = mkdtempSync(join(tmpdir(), "novadeck-computer-"))
const output = process.env.COMPUTER_SMOKE_OUTPUT || mkdtempSync(join(tmpdir(), "novadeck-results-"))
mkdirSync(output, { recursive: true })
console.log(`Smoke test files in ${output}`)
try {
  const main = join(scratch, "main.cjs")
  buildSync({
    entryPoints: {
      main: join(here, "window.mjs"),
      source: join(here, "source.mjs"),
      "guard-drops": join(here, "../../src/preload/guard-drops.ts"),
    },
    bundle: true,
    platform: "node",
    external: ["electron"],
    outdir: scratch,
    outExtension: { ".js": ".cjs" },
  })
  const args = [
    `--user-data-dir=${join(scratch, "profile")}`,
    main,
    computerUsePath,
    desktop,
    output,
  ]
  if (linux) {
    // Drop the caller's display, session bus and home before starting anything graphical.
    const runtime = join(scratch, "run")
    mkdirSync(runtime, { mode: 0o700 })
    execFileSync(
      "/usr/bin/dbus-run-session",
      ["--", "bash", join(here, "linux.sh"), desktop, output, electron, ...args],
      {
        env: {
          HOME: scratch,
          XDG_RUNTIME_DIR: runtime,
          LANG: "C.UTF-8",
          PATH: "/usr/bin:/bin:/usr/libexec",
        },
        stdio: "inherit",
      },
    )
  } else {
    execFileSync(electron, args, { stdio: "inherit" })
  }
} finally {
  // The session bus exits before the document portal unmounts its private FUSE directory.
  if (desktop === "GNOME" || desktop === "KDE") await delay(1000)
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
}

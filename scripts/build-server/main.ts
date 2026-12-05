import { spawnSync } from "node:child_process"

import { buildServedPage, runnerWeb } from "./web.ts"

// `pnpm build:server`: the runner, and the page it serves at `/` in its `dist/web`, where it
// looks unless `NOVADECK_WEB` names another folder. It serves the page only while the person's
// Experimental Machines switch is on. Start it with `pnpm --filter @novadeck/runner start`.
const packages = spawnSync(
  "pnpm",
  [
    "exec",
    "turbo",
    "run",
    "build",
    "--filter=@novadeck/runner...",
    "--filter=@novadeck/desktop^...",
  ],
  { stdio: "inherit", shell: process.platform === "win32" },
)
if (packages.status !== 0) process.exit(packages.status ?? 1)
buildServedPage(runnerWeb)
console.log(`The runner's page is in ${runnerWeb}.`)

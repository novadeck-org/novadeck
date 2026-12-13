import { spawnSync } from "node:child_process"

import { runnerWeb, servedPage } from "./web.ts"

// `pnpm build:server`: the runner, and the page it serves at `/` in its `dist/web`, where it
// looks unless `NOVADECK_WEB` names another folder, with the files that say what the page's
// build holds beside that folder. It serves the page only while the person's Experimental
// Machines switch is on. Start it with `pnpm --filter @novadeck/runner start`.
//
// `NOVADECK_WEB_BUILD` names a build made already (a release's, built once for every package):
// the page is taken from it as it is, and the packages only the page is built from are left alone.
const from = process.env.NOVADECK_WEB_BUILD
const packages = spawnSync(
  "pnpm",
  [
    "exec",
    "turbo",
    "run",
    "build",
    "--filter=@novadeck/runner...",
    ...(from ? [] : ["--filter=@novadeck/desktop^..."]),
  ],
  { stdio: "inherit", shell: process.platform === "win32" },
)
if (packages.status !== 0) process.exit(packages.status ?? 1)
servedPage(runnerWeb, from)
console.log(`The runner's page is in ${runnerWeb}.`)

import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"

import { describe, expect, it } from "../test"

// The desktop app runs the runner in Electron's utility process, on the Node Electron bundles.
// backend/runner/node.json pins that Node for everything else that runs the runner: the
// server's tarball, and CI's runner tests and E2E (.github/actions/setup, `node: runner`). So a
// new Electron fails here until the pin moves with it, to the official build of its Node.
const pinned = (
  JSON.parse(
    readFileSync(
      fileURLToPath(new URL("../../../../backend/runner/node.json", import.meta.url)),
      "utf8",
    ),
  ) as { version: string }
).version

/** The Node the pinned Electron bundles, as it reports itself when run as Node. */
const electronNode = (): string => {
  const electron = createRequire(import.meta.url)("electron") as string
  const result = spawnSync(electron, ["-p", "process.versions.node"], {
    encoding: "utf8",
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    timeout: 30_000,
  })
  if (result.status !== 0)
    throw new Error(`Electron didn't run as Node: ${result.stderr}${result.error?.message ?? ""}`)
  return result.stdout.trim()
}

describe("the runner's Node", () => {
  it("is the Node the pinned Electron bundles", () => {
    expect(pinned, "backend/runner/node.json pins another Node than Electron's").toBe(
      electronNode(),
    )
  })
})

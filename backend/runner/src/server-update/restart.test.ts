import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { ServerState } from "@novadeck/protocol"
import { connectRunner } from "@novadeck/runner-client"
import { websocket } from "@novadeck/wire/client"
import { vi } from "vitest"

import { startServer } from "../server.js"
import { describe, expect, it } from "../test.js"

const token = "novadeck-server-update-tests-only-not-a-production-credential"

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })

// A server install is Linux's (a systemd user service); the install's command here is a script.
describe.skipIf(process.platform === "win32")("a server's update across its restart", () => {
  it("is followed by a frontend on through the restart, to how it ended", async ({ resources }) => {
    const home = await mkdtemp(join(tmpdir(), "novadeck-server-restart-"))
    resources.defer(() => rm(home, { recursive: true, force: true }))
    const database = join(home, "data", "workspace.sqlite")
    // The install's command: 1.3.0 is the newest, and an update started apart writes its first
    // step to the status file it is given, as the installer would, then leaves the rest.
    const command = join(home, "novadeck-server")
    await writeFile(
      command,
      `#!/bin/sh
case "$2" in
  --check) printf 'channel=stable\\nnewest=1.3.0\\n' ;;
  --running) exit 3 ;;
  --detached) printf 'phase=downloading\\nat=%s\\nfrom=%s\\nto=1.3.0\\n' "$(date +%s)" "$NOVADECK_UPDATE_FROM" > "$NOVADECK_UPDATE_STATUS" ;;
esac
`,
    )
    await chmod(command, 0o755)
    const port = await freePort()
    const start = (version: string) =>
      startServer({
        port,
        token,
        database,
        server: { home, command, service: true, version },
      })

    let server = await start("1.2.3")
    const client = await connectRunner(websocket(`ws://127.0.0.1:${port}/api/rpc`, { token }), {
      retryDelay: () => 20,
    })
    resources.defer(() => client.close())
    const seen: ServerState[] = []
    void (async () => {
      for await (const state of client.server.watch()) if (state !== null) seen.push(state)
    })()
    await vi.waitFor(() => expect(seen.at(-1)?.available).toBe(true), { timeout: 10_000 })

    await expect(client.server.update()).resolves.toEqual({ ok: true })
    await vi.waitFor(() => expect(seen.at(-1)?.update.phase).toBe("downloading"), {
      timeout: 10_000,
    })

    // The installer restarts the service: this runner ends, the new release's starts, and the
    // installer's last word comes after.
    await server.close()
    await writeFile(
      join(home, "update"),
      `phase=done\nat=${Math.floor(Date.now() / 1000)}\nfrom=1.2.3\nto=1.3.0\n`,
    )
    server = await start("1.3.0")
    resources.defer(() => server.close())

    await vi.waitFor(
      () =>
        expect(seen.at(-1)).toMatchObject({
          version: "1.3.0",
          update: { phase: "idle" },
          last: { from: "1.2.3", to: "1.3.0", ok: true },
        }),
      { timeout: 15_000, interval: 50 },
    )
  })
})

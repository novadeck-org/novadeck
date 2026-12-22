import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { vi } from "vitest"

import { inviteMs } from "../links/links.js"
import { describe, expect, it } from "../test.js"
import { poolRelay } from "../testing/relay.js"
import { WorkspaceStore } from "../workspaces/store.js"
import { LinkRelays } from "./link-relays.js"
import { loadLink } from "./link.js"

describe("this computer's place on a relay, for links", () => {
  it("is held while an invite is good and a moment more, then given up", async ({ resources }) => {
    const folder = mkdtempSync(join(tmpdir(), "novadeck-link-relays-"))
    resources.defer(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }))
    const store = new WorkspaceStore(join(folder, "workspace.sqlite"))
    resources.defer(() => store.close())
    const relay = await poolRelay(resources, "v1", { wildcard: true })
    const relays = new LinkRelays({
      queries: store.queries,
      main: {
        chosen: () => ({ relay: relay.url, secret: null }),
        keys: () => {
          throw new Error("Only a relay with one address shares the phones' keys.")
        },
        onChange: () => () => {},
        serving: () => undefined,
        address: () => Promise.reject(new Error("The phones' tunnel is off.")),
      },
      links: () => ({ verify: () => false, arrived: () => {}, comes: () => false }),
      tunnel: {
        runnerId: randomUUID(),
        devices: { verify: () => undefined },
        sessions: () => undefined,
        link: () => loadLink(),
        snapshotBytes: 1024,
      },
    })
    resources.defer(() => relays.close())
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true })
    resources.defer(() => void vi.useRealTimers())
    relays.start()
    await relays.address()
    expect(relay.hosted()).toBe(1)
    // A second invite starts its own hold.
    await relays.address()
    await vi.advanceTimersByTimeAsync(inviteMs + 60_000)
    expect(relay.hosted()).toBe(1)
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    await expect.poll(() => relay.hosted()).toBe(0)
  })
})

import { defineConfig } from "vitest/config"

// oxlint-disable-next-line no-restricted-imports -- CI's retry policy is the workspace's, not the adapter's.
import { retryOnCi } from "../../scripts/flakes/retry/vitest"

const config = defineConfig({
  test: {
    // The runner's limits (see backend/runner/vitest.config.ts): a cold worker on a
    // fresh Windows runner is slow to start; a genuine hang still fails. On Windows each
    // launch runs scripts through cmd, which beside the other packages' tests can stall for seconds.
    testTimeout: process.platform === "win32" ? 60_000 : 20_000,
    hookTimeout: 20_000,
  },
})

export default retryOnCi(config)

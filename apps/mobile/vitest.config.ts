import { defineConfig } from "vitest/config"

import { retryOnCi } from "../../scripts/flakes/retry/vitest"

const config = defineConfig({
  test: {
    restoreMocks: true,
    environment: "jsdom",
    include: ["src/**/*.test.ts"],
    // A file's first render in jsdom is cold-start work, slow on Windows CI.
    testTimeout: 20_000,
  },
})

export default retryOnCi(config)

import { resolve } from "node:path"

import { describe, expect, it } from "vitest"

import { runnerWeb, servedEnvironment } from "./web.ts"

describe("the page a runner serves, as built", () => {
  it("is built for a runner to serve, with no runner or token of its own", () => {
    expect(
      servedEnvironment({
        PATH: "/bin",
        VITE_NOVADECK_RUNNER_URL: "ws://127.0.0.1:8787/api/rpc",
        VITE_NOVADECK_RUNNER_TOKEN: "secret",
        VITE_NOVADECK_SERVED: "false",
        EMPTY: undefined,
      }),
    ).toEqual({ PATH: "/bin", VITE_NOVADECK_SERVED: "true" })
  })

  it("goes where the runner looks for it", () => {
    expect(runnerWeb).toBe(resolve(import.meta.dirname, "../../backend/runner/dist/web"))
  })
})

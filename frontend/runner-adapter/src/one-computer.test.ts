import type { Runner } from "@novadeck/runner-client"

import { runnerBackend, type RunnerApi } from "./backend"
import { describe, expect, it } from "./test"
import { channel } from "./testing/channel"
import { scriptedRunner } from "./testing/scripted"

// A page that reaches its one computer only, as a phone's over the tunnel
// (architecture/tunnel-design.md, §6): it offers no linking of other machines.

// A scripted runner that links machines (`machines.list`, revision 35 on).
const linking = (): { api: RunnerApi } & Omit<ReturnType<typeof scriptedRunner>, "api"> => {
  const { api, ...rest } = scriptedRunner({ shown: [] })
  const machines = {
    list: async () => [],
    watch: () => channel<never>().iterator,
  } as unknown as Runner["machines"]
  return {
    ...rest,
    api: {
      ...api,
      machines,
      supports: (path: Parameters<RunnerApi["supports"]>[0]) =>
        path === "machines.list" || api.supports(path),
    } as RunnerApi,
  }
}

describe("the machines this computer links to", () => {
  it("are offered where the runner links", () => {
    const { api, listing, options } = linking()
    expect(runnerBackend(api, listing, options).backend.machineLinks).toBeDefined()
  })

  it("aren't offered on a page that reaches its one computer only", () => {
    const { api, listing, options } = linking()
    const { backend } = runnerBackend(api, listing, { ...options, machineLinks: false })
    expect(backend.machineLinks).toBeUndefined()
  })
})

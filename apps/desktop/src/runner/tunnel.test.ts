import { resolve } from "node:path"

import { describe, expect, it } from "../test"
import { tunnelOverrides } from "./tunnel"

describe("the tunnel's dev overrides", () => {
  it("takes a relay and a built library from the environment, the library's path resolved", () => {
    expect(
      tunnelOverrides({
        NOVADECK_TUNNEL_URL: "http://localhost:8787",
        NOVADECK_LINK_CLIENT: "client/novadeck-link",
      }),
    ).toEqual({ relay: "http://localhost:8787", link: resolve("client/novadeck-link") })
  })

  it("sets nothing where neither is set, or set empty, as in a released app", () => {
    expect(tunnelOverrides({})).toEqual({})
    expect(tunnelOverrides({ NOVADECK_TUNNEL_URL: "", NOVADECK_LINK_CLIENT: "" })).toEqual({})
  })
})

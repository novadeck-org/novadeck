import { describe, expect, it } from "../../test"
import { deviceUrl } from "./device-url.js"

describe("a machine's device address", () => {
  it("is the link address's host with the device path", () => {
    expect(deviceUrl("wss://vps.example.com/api/link")).toBe("wss://vps.example.com/api/rpc")
    expect(deviceUrl("ws://192.168.1.5:4000/api/link")).toBe("ws://192.168.1.5:4000/api/rpc")
  })

  it("keeps a path prefix", () => {
    expect(deviceUrl("wss://example.com/novadeck/api/link")).toBe(
      "wss://example.com/novadeck/api/rpc",
    )
  })

  it("is none for an address that isn't a link's", () => {
    expect(deviceUrl("https://example.com/api/link")).toBeNull()
    expect(deviceUrl("wss://example.com/other")).toBeNull()
    expect(deviceUrl("not a url")).toBeNull()
  })
})

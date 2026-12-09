import { WireError } from "@novadeck/wire"
import { vi } from "vitest"

import { describe, expect, it } from "../test"
import { CodeRefused, httpCommand, httpSignIn, httpSignOut, SignInClosed } from "./http"

// Signing the page in and out of its own runner over HTTP, for the cookie.

const page = "https://vps.example.com/"

const answering = (status: number, body?: unknown) =>
  vi.fn<typeof fetch>(
    async () => new Response(body === undefined ? null : JSON.stringify(body), { status }),
  )

describe("the command the page's runner is run by", () => {
  it("reads it from /api/status beside the page", async () => {
    const fetcher = answering(200, { status: "ready", command: "novadeck-server" })
    expect(await httpCommand(page, fetcher)()).toBe("novadeck-server")
    expect(String(fetcher.mock.calls[0]![0])).toBe("https://vps.example.com/api/status")
  })

  it("is none where the runner says none, refuses, answers no JSON, or doesn't answer", async () => {
    expect(await httpCommand(page, answering(200, { status: "ready" }))()).toBeNull()
    expect(await httpCommand(page, answering(200, { status: "ready", command: 7 }))()).toBeNull()
    expect(await httpCommand(page, answering(404, { command: "novadeck-server" }))()).toBeNull()
    expect(
      await httpCommand(
        page,
        vi.fn<typeof fetch>(async () => new Response("<html>")),
      )(),
    ).toBeNull()
    expect(
      await httpCommand(
        page,
        vi.fn<typeof fetch>(async () => {
          throw new TypeError("Failed to fetch")
        }),
      )(),
    ).toBeNull()
  })
})

describe("signing the page in", () => {
  it("posts the code and the browser's name beside the page, and gives the device's id", async () => {
    const fetcher = answering(200, { device: { id: "d".repeat(22), name: "Firefox on Linux" } })
    expect(await httpSignIn(page, fetcher)("K7QM-2D9X-PR4T-HV8N", "Firefox on Linux")).toBe(
      "d".repeat(22),
    )
    const [url, init] = fetcher.mock.calls[0]!
    expect(String(url)).toBe("https://vps.example.com/sign-in")
    expect(init?.method).toBe("POST")
    expect(init?.credentials).toBe("same-origin")
    expect(JSON.parse(String(init?.body))).toEqual({
      code: "K7QM-2D9X-PR4T-HV8N",
      name: "Firefox on Linux",
    })
  })

  it("says a code the runner refused was refused", async () => {
    const refusals = [
      [401, "code"],
      [400, "input"],
    ] as const
    await Promise.all(
      refusals.map(([status, error]) =>
        expect(httpSignIn(page, answering(status, { error }))("K7QM", "Phone")).rejects.toThrow(
          CodeRefused,
        ),
      ),
    )
  })

  it("says why a runner takes no sign-in now (Machines off there, no room), the code still good", async () => {
    const refusals = [
      [403, "off"],
      [409, "full"],
    ] as const
    const answers = await Promise.all(
      refusals.map(([status, error]) =>
        httpSignIn(page, answering(status, { error }))("K7QM", "Phone").catch(
          (thrown: unknown) => thrown,
        ),
      ),
    )
    expect(answers.map((each) => each instanceof SignInClosed && each.reason)).toEqual([
      "off",
      "full",
    ])
    // A page from an origin it doesn't take: not a closed sign-in.
    await expect(
      httpSignIn(page, answering(403, { error: "origin" }))("K7QM", "Phone"),
    ).rejects.toBeInstanceOf(WireError)
  })

  it("gives up waiting on a runner that never answers", async () => {
    const fetcher = answering(200, {})
    await httpSignIn(page, fetcher)("K7QM", "Phone")
    expect(fetcher.mock.calls[0]![1]?.signal).toBeInstanceOf(AbortSignal)
  })

  it("says the runner can't be reached where it doesn't answer, or fails", async () => {
    const down = vi.fn<typeof fetch>(async () => {
      throw new TypeError("Failed to fetch")
    })
    await expect(httpSignIn(page, down)("K7QM", "Phone")).rejects.toBeInstanceOf(WireError)
    await expect(httpSignIn(page, answering(502))("K7QM", "Phone")).rejects.toBeInstanceOf(
      WireError,
    )
  })
})

describe("signing the page out", () => {
  it("posts beside the page, and takes a sign-out with no sign-in left as done", async () => {
    const fetcher = answering(204)
    await httpSignOut(page, fetcher)()
    expect(String(fetcher.mock.calls[0]![0])).toBe("https://vps.example.com/sign-out")
    await expect(httpSignOut(page, answering(401))()).resolves.toBeUndefined()
  })

  it("says so where it isn't signed out: no answer, or another refusal", async () => {
    const down = vi.fn<typeof fetch>(async () => {
      throw new TypeError("Failed to fetch")
    })
    await expect(httpSignOut(page, down)()).rejects.toBeInstanceOf(WireError)
    await expect(httpSignOut(page, answering(403, { error: "origin" }))()).rejects.toBeInstanceOf(
      WireError,
    )
    await expect(httpSignOut(page, answering(503))()).rejects.toBeInstanceOf(WireError)
  })
})

import type { Account } from "./account.js"
import { createApp } from "./app.js"
import { describe, expect, it } from "./test.js"

const page = "https://vps.example.com"

// The listener's sign-in routes over a fake account that takes any code.
const setUp = () => {
  const signedOut: (string | undefined)[] = []
  const account: Account = {
    signsIn: (origin) => origin === page,
    signIn: (code, name) =>
      code === "good"
        ? {
            device: { id: "d".repeat(22), name, createdAt: 1, lastSeenAt: null, connected: false },
            credential: "ndd_x",
          }
        : { refused: "code" },
    signOut: (_header, origin) => {
      signedOut.push(origin)
      return true
    },
    cookie: (credential) => `c=${credential}`,
    clearCookie: () => "c=",
  }
  return { app: createApp({ account }), signedOut }
}

describe("signing a page in on the listener", () => {
  it("refuses a body larger than a sign-in's before reading it all, said length or not", async () => {
    const { app } = setUp()
    let pulled = 0
    const endless = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        pulled += 1
        if (pulled > 10_000) controller.close()
        else controller.enqueue(new Uint8Array(1024))
      },
    })
    const response = await app.request("/sign-in", {
      method: "POST",
      headers: { origin: page, "content-type": "application/json" },
      body: endless,
      duplex: "half",
    } as RequestInit)
    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({ error: "input" })
    expect(pulled).toBeLessThan(100)
    const said = await app.request("/sign-in", {
      method: "POST",
      headers: { origin: page, "content-type": "application/json", "content-length": "99999" },
      body: "x".repeat(99_999),
    })
    expect(said.status).toBe(400)
  })

  it("signs in from the page with a code, and out with the page's origin", async () => {
    const { app, signedOut } = setUp()
    const post = (path: string, body?: unknown, origin = page) =>
      app.request(path, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      })
    const signed = await post("/sign-in", { code: "good", name: "Phone" })
    expect(signed.status).toBe(200)
    expect(signed.headers.get("set-cookie")).toBe("c=ndd_x")
    expect(signed.headers.get("cache-control")).toBe("no-store")
    expect((await post("/sign-in", { code: "bad", name: "Phone" })).status).toBe(401)
    expect((await post("/sign-in", { code: "good", name: "" })).status).toBe(400)
    expect(
      (await post("/sign-in", { code: "good", name: "Phone" }, "https://evil.example.com")).status,
    ).toBe(403)
    expect((await post("/sign-out")).status).toBe(204)
    expect(signedOut).toEqual([page])
  })
})

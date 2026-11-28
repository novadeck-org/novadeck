import { describe, expect, it } from "vitest"

import { NovaTickets, requestTicket, serviceEndpoint, unreachable } from "./ticket.js"

const answering = (status: number, body: unknown, asked: string[] = []): typeof fetch =>
  ((url: string) => {
    asked.push(url)
    return Promise.resolve(
      new Response(typeof body === "string" ? body : JSON.stringify(body), { status }),
    )
  }) as unknown as typeof fetch

describe("a ticket for Novadeck's model service", () => {
  it("is read from the service's answer", async () => {
    await expect(
      requestTicket("http://x/nova/v1", answering(200, { ticket: "abc_DEF-1", expiresAt: "t" })),
    ).resolves.toEqual({ ok: true, ticket: { ticket: "abc_DEF-1", expiresAt: "t" } })
  })

  it("passes on the service's own sentence for a refusal, and none for nonsense", async () => {
    await expect(
      requestTicket("http://x", answering(429, { error: "No free runs today." })),
    ).resolves.toEqual({ ok: false, said: "No free runs today." })
    await expect(
      requestTicket("http://x", answering(200, { ticket: "bad ticket!" })),
    ).resolves.toEqual({ ok: false })
    const down = (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch
    await expect(requestTicket("http://x", down)).resolves.toEqual({ ok: false })
  })

  it("is asked of the website unless the environment names another service", () => {
    expect(serviceEndpoint({})).toBe("https://novadeck.dev/nova/v1")
    expect(serviceEndpoint({ NOVADECK_NOVA_ENDPOINT: "http://127.0.0.1:9/nova/v1/" })).toBe(
      "http://127.0.0.1:9/nova/v1",
    )
  })
})

describe("the ticket the runner's Novas share", () => {
  const ends = "2026-11-26T12:00:00.000Z"
  const before = (minutes: number) => Date.parse(ends) - minutes * 60_000

  it("is asked for once, then kept for the Novas after it until near its end", async () => {
    const asked: string[] = []
    let now = before(120)
    const tickets = new NovaTickets({
      endpoint: "http://x/nova/v1",
      request: answering(200, { ticket: "T1", expiresAt: ends }, asked),
      now: () => now,
    })
    const env = { NOVADECK_NOVA_BASE_URL: "http://x/nova/v1", NOVADECK_NOVA_KEY: "T1" }
    await expect(tickets.service()).resolves.toEqual({ ok: true, env })
    now = before(20)
    await expect(tickets.service()).resolves.toEqual({ ok: true, env })
    expect(asked).toHaveLength(1)
    // Within its last quarter hour a new one is asked for, so a session has time on it.
    now = before(10)
    await tickets.service()
    expect(asked).toHaveLength(2)
  })

  it("is replaced by a tour's where a tour asks, which the Novas after it share", async () => {
    let nth = 0
    const kinds: unknown[] = []
    const request = ((_: string, init: RequestInit) => {
      kinds.push(JSON.parse(String(init.body)))
      return Promise.resolve(
        new Response(JSON.stringify({ ticket: `T${(nth += 1)}`, expiresAt: ends })),
      )
    }) as unknown as typeof fetch
    const tickets = new NovaTickets({ endpoint: "http://x", request, now: () => before(120) })
    const key = async (tour?: boolean) => {
      const given = await tickets.service(tour === undefined ? {} : { tour })
      return given.ok ? given.env.NOVADECK_NOVA_KEY : undefined
    }
    expect(await key()).toBe("T1")
    expect(await key(true)).toBe("T2")
    expect(await key()).toBe("T2")
    expect(kinds).toEqual([{ kind: "nova" }, { kind: "tour" }])
  })

  it("keeps the tour's ticket where a Nova's asked before it lands after it", async () => {
    const answers: ((ticket: string) => void)[] = []
    const request = (() =>
      new Promise<Response>((settle) => {
        answers.push((ticket) => settle(new Response(JSON.stringify({ ticket, expiresAt: ends }))))
      })) as unknown as typeof fetch
    const tickets = new NovaTickets({ endpoint: "http://x", request, now: () => before(120) })
    const nova = tickets.service()
    const tour = tickets.service({ tour: true })
    answers[1]!("tour1")
    await tour
    answers[0]!("nova1")
    await nova
    const after = await tickets.service()
    expect(after.ok && after.env.NOVADECK_NOVA_KEY).toBe("tour1")
  })

  it("has a Nova starting while a tour's is asked for wait for it, spending no other", async () => {
    const asked: string[] = []
    const tickets = new NovaTickets({
      endpoint: "http://x",
      request: answering(200, { ticket: "T1", expiresAt: ends }, asked),
      now: () => before(120),
    })
    const [tour, nova] = await Promise.all([tickets.service({ tour: true }), tickets.service()])
    expect(asked).toHaveLength(1)
    expect(nova.ok && nova.env.NOVADECK_NOVA_KEY).toBe("T1")
    expect(tour.ok && tour.env.NOVADECK_NOVA_KEY).toBe("T1")
  })

  it("never hands a tour the Nova ticket still being asked for", async () => {
    let nth = 0
    const request = ((_: string, init: RequestInit) =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            ticket: `${(JSON.parse(String(init.body)) as { kind: string }).kind}${(nth += 1)}`,
            expiresAt: ends,
          }),
        ),
      )) as unknown as typeof fetch
    const tickets = new NovaTickets({ endpoint: "http://x", request, now: () => before(120) })
    const [nova, tour] = await Promise.all([tickets.service(), tickets.service({ tour: true })])
    expect(nova.ok && nova.env.NOVADECK_NOVA_KEY).toBe("nova1")
    expect(tour.ok && tour.env.NOVADECK_NOVA_KEY).toBe("tour2")
  })

  it("shares one request between Novas starting at once", async () => {
    const asked: string[] = []
    const tickets = new NovaTickets({
      endpoint: "http://x",
      request: answering(200, { ticket: "T1" }, asked),
    })
    await Promise.all([tickets.service(), tickets.service(), tickets.service()])
    expect(asked).toHaveLength(1)
  })

  it("keeps no refusal: says why, and the next start asks again", async () => {
    const asked: string[] = []
    const tickets = new NovaTickets({
      endpoint: "http://x",
      request: answering(429, { error: "You've used today's free runs." }, asked),
    })
    await expect(tickets.service()).resolves.toEqual({
      ok: false,
      reason: "You've used today's free runs.",
    })
    const down = new NovaTickets({
      endpoint: "http://x",
      request: (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch,
    })
    await expect(down.service()).resolves.toEqual({ ok: false, reason: unreachable })
    await tickets.service()
    expect(asked).toHaveLength(2)
  })
})
